// Шаг «Запрос в сервис». Сам запрос идёт вне транзакций и вне общей очереди событий: медленный сервис никого не задерживает.
import { randomBytes } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { BlockList, isIP } from 'node:net';
import { networkInterfaces } from 'node:os';
import { coverValue, isMasked, isSecretRef, type Json, type RowData } from '@crm/shared/fields';
import { live, tr } from '@crm/shared/i18n';
import { textRefs, type HttpStep } from '@crm/shared/process';
import type { ExitAsk } from '@crm/shared/sandbox';
import { locate } from '@crm/shared/tree';
import { config } from '../../config.ts';
import { AppError, bad } from '../../core/errors.ts';
import { example, needOutside, outside, Waits, type Exit } from '../../core/outside.ts';
import { openSecret } from '../../core/security.ts';
import { openRefs } from '../../core/vault.ts';
import type { Db, Sql } from '../../db.ts';
import { loadDef } from './defs.ts';
import { atomic, Run, type Token } from './run.ts';
import { forService } from './sight.ts';
import type { Typed } from './values.ts';

const TIMEOUT = 15_000;
const MAX_ANSWER = 1024 * 1024;
const MAX_AT_ONCE = 10;

// ——— Отправка с защитой от внутренних адресов ———

const blocked = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24],
  ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) blocked.addSubnet(net, bits, 'ipv4');
// Из IPv6 открыты только обычные адреса интернета, а из них закрыты те, внутри которых спрятан IPv4.
const open6 = new BlockList();
open6.addSubnet('2000::', 3, 'ipv6');
for (const [net, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]] as const) blocked.addSubnet(net, bits, 'ipv6');

/** Внутренняя сеть, сам сервер и служебные адреса. */
export function isInternal(ip: string): boolean {
  const kind = isIP(ip);
  if (!kind) return true;
  if (Object.values(networkInterfaces()).some((list) => list?.some((x) => x.address.toLowerCase() === ip.toLowerCase()))) return true;
  return kind === 4 ? blocked.check(ip, 'ipv4') : !open6.check(ip, 'ipv6') || blocked.check(ip, 'ipv6');
}
/** Тесты подменяют эти функции, чтобы проверить обмен с местным сервером. */
export const network = {
  isInternal,
  resolve: async (host: string): Promise<{ address: string; family: number }[]> => lookup(host, { all: true, verbatim: true }),
};

export interface HttpCall {
  method: string;
  url: string;
  headers: { name: string; value: string }[] | Record<string, string>;
  body?: string | null;
}
const OWN_HEADERS = ['host', 'connection', 'content-length', 'transfer-encoding', 'upgrade', 'te', 'trailer', 'keep-alive', 'proxy-authorization', 'accept-encoding'];
const CODES: Record<string, string> = live({
  ENOTFOUND: 'адрес сервиса не найден', EAI_AGAIN: 'адрес сервиса не найден', ECONNREFUSED: 'сервис не принимает соединения', ECONNRESET: 'сервис оборвал соединение',
  ETIMEDOUT: 'сервис не отвечает', EHOSTUNREACH: 'сервис недоступен', ENETUNREACH: 'сервис недоступен', CERT_HAS_EXPIRED: 'у сервиса просрочен сертификат', DEPTH_ZERO_SELF_SIGNED_CERT: 'у сервиса недоверенный сертификат',
});

/** Отправляет запрос и возвращает ответ с любым кодом. Ничего не пишет в базу. Ошибки не содержат адреса и заголовков: в них бывают секреты. */
export async function sendHttp(call: HttpCall): Promise<{ status: number; text: string; retryAfter?: string }> {
  // Сюда в пробной копии попадает только то, что не прошло через outside().
  needOutside();
  let url: URL;
  try {
    url = new URL(call.url);
  } catch {
    throw bad('Неверный адрес сервиса');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw bad('Адрес сервиса должен начинаться с https://');
  if (url.username || url.password) throw bad('Логин и пароль в адресе не поддерживаются, передайте их в заголовке');
  const headers: Record<string, string> = { accept: 'application/json, text/plain, */*', 'user-agent': 'CRM', 'accept-encoding': 'identity' };
  for (const { name, value } of Array.isArray(call.headers) ? call.headers : Object.entries(call.headers).map(([name, value]) => ({ name, value }))) {
    const key = name.trim().toLowerCase();
    if (!key) continue;
    if (!/^[a-z0-9!#$%&'*+.^_`|~-]+$/.test(key) || OWN_HEADERS.includes(key)) throw bad(tr('Заголовок «{name}» передать нельзя', { name: name.trim() }));
    if (/[^\t\x20-\x7e\x80-\xff]/.test(value)) throw bad(tr('В заголовке «{name}» недопустимые символы', { name: name.trim() }));
    headers[key] = value.trim();
  }
  const body = call.method === 'GET' || !call.body ? null : Buffer.from(call.body, 'utf8');
  if (body) {
    headers['content-type'] ??= /^\s*[[{]/.test(call.body!) ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8';
    headers['content-length'] = String(body.length);
  }
  const host = url.hostname.replace(/^\[|\]$/g, '');

  const late = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      late.abort();
      reject(bad('Сервис не ответил за 15 секунд'));
    }, TIMEOUT);
  });
  const talk = async (): Promise<{ status: number; text: string; retryAfter?: string }> => {
    const found = isIP(host) ? [{ address: host, family: isIP(host) }] : await network.resolve(host);
    // Имя с несколькими адресами отклоняется, если хотя бы один из них внутренний.
    if (!found.length || found.some((x) => network.isInternal(x.address))) throw bad('Адрес ведёт во внутреннюю сеть, запросы туда запрещены');
    const { address, family } = found.find((x) => x.family === 4) ?? found[0];
    return new Promise((resolve, reject) => {
      const lib = url.protocol === 'https:' ? https : http;
      // Подключаемся к проверенному адресу, а не к имени: второй ответ DNS мог бы увести внутрь сети.
      const req = lib.request({
        host: address, family, port: url.port || (url.protocol === 'https:' ? 443 : 80), path: url.pathname + url.search, method: call.method,
        headers: { ...headers, host: url.host }, agent: false, signal: late.signal, ...(url.protocol === 'https:' && !isIP(host) ? { servername: host } : {}),
      });
      req.on('error', reject);
      req.on('response', (res) => {
        const parts: Buffer[] = [];
        let size = 0;
        res.on('error', reject);
        res.on('data', (part: Buffer) => {
          size += part.length;
          if (size > MAX_ANSWER) {
            reject(bad('Ответ сервиса больше 1 МБ'));
            req.destroy();
          } else parts.push(part);
        });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(parts).toString('utf8'), ...(res.headers['retry-after'] ? { retryAfter: res.headers['retry-after'] } : {}) }));
      });
      req.end(body ?? undefined);
    });
  };
  try {
    const work = talk();
    work.catch(() => {});
    return await Promise.race([work, deadline]);
  } catch (e) {
    if (e instanceof AppError) throw e;
    const code = String((e as { code?: string }).code ?? '');
    throw bad(tr('Не удалось связаться с сервисом: {why}', { why: CODES[code] ?? (code ? tr('ошибка {code}', { code }) : tr('неизвестная ошибка')) }));
  } finally {
    clearTimeout(timer);
  }
}

// ——— Подготовка запроса ———

interface Job {
  method: string;
  url: string;
  headers: { name: string; value: string }[];
  body: string;
  secret: string | null;
  /** Метка на месте секрета. Случайная, чтобы человек не мог вписать её в поле формы и получить секрет в ответе. */
  marker: string;
  /** Секреты из строк и заявки: метка и ссылка на значение. Само значение подставляется при отправке. */
  hidden?: Record<string, string>;
  started?: boolean;
}
const isJson = (text: string) => /^\s*[[{]/.test(text);

/** Ставит значение в JSON-шаблон: внутри кавычек как часть строки, снаружи как готовое значение. */
export function fillJson(template: string, get: (ref: string) => Json, marker: string): string {
  let quoted = false;
  let out = '';
  let from = 0;
  for (const m of template.matchAll(/\{\{([^{}]+)\}\}/g)) {
    const before = template.slice(from, m.index);
    for (let i = 0; i < before.length; i++) {
      if (quoted && before[i] === '\\') i++;
      else if (before[i] === '"') quoted = !quoted;
    }
    const ref = m[1].trim();
    const value = ref === 'secret' ? marker : get(ref);
    out += before + (quoted ? JSON.stringify(value === null ? '' : typeof value === 'string' ? value : typeof value === 'object' ? JSON.stringify(value) : String(value)).slice(1, -1) : JSON.stringify(value));
    from = m.index + m[0].length;
  }
  return out + template.slice(from);
}

/** Значение, каким его разрешено отдать другому сервису, модулю или ИИ. Чего отдавать нельзя, того в запросе нет. */
export function outward(t: Typed): Typed {
  const field = forService(t.field);
  if (field === t.field) return t;
  // Не полностью открытое уходит точками или не уходит совсем: сервису «заполнено» ни к чему.
  return field && !field.shut && !(field.type === 'secret') ? { ...t, field, value: isMasked(field) ? (coverValue(field, t.value) as Json) : t.value } : { ...t, value: undefined };
}

/** Собирает запрос из настроек шага и ставит его в очередь отправки. */
export async function queueHttp(run: Run, token: Token, step: HttpStep): Promise<void> {
  const values = new Map<string, Json>();
  const hidden: Record<string, string> = {};
  for (const ref of textRefs([step.url, step.body, ...step.headers.map((h) => h.value)].join('\n'))) {
    if (ref === 'secret') continue;
    const t = outward(run.values.look(ref));
    if (isSecretRef(t.value)) {
      const own = `secret-${randomBytes(12).toString('hex')}`;
      hidden[own] = t.value.secret;
      values.set(ref, own);
    } else values.set(ref, await run.values.plain(t, true));
  }
  const get = (ref: string) => values.get(ref) ?? null;
  const text = (ref: string) => {
    const v = get(ref);
    return v === null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
  };
  const marker = `secret-${randomBytes(12).toString('hex')}`;
  const fill = (template: string, wrap: (s: string) => string) => template.replace(/\{\{([^{}]+)\}\}/g, (_, ref: string) => (ref.trim() === 'secret' ? marker : wrap(text(ref.trim()))));
  const host = /^[a-z]+:\/\/([^/?#]*)/i.exec(step.url)?.[1] ?? '';
  if ((step.secret || Object.keys(hidden).length) && host.includes('{{')) throw bad('Секрет нельзя отправлять на адрес, который берётся из заявки. Напишите адрес сервиса полностью');
  const body = isJson(step.body) ? fillJson(step.body, get, marker) : fill(step.body, (s) => s);
  if (isJson(step.body) && step.method !== 'GET') {
    try {
      JSON.parse(body);
    } catch {
      throw bad('Тело запроса начинается как JSON, но записано с ошибкой');
    }
  }
  const job: Job = {
    method: step.method, url: fill(step.url, encodeURIComponent), headers: step.headers.map((h) => ({ name: h.name, value: fill(h.value, (s) => s.replace(/[\r\n]+/g, ' ')) })), body, secret: step.secret, marker, ...(Object.keys(hidden).length ? { hidden } : {}),
  };
  token.wait = 'http';
  await run.timer(token, 'http', new Date(), { ...job });
}

// ——— Отправка и запись ответа ———

/** Значение по пути вида data.items.0.rate. */
export function pickPath(json: unknown, path: string): Json | undefined {
  let v = json;
  for (const key of path.trim().split('.')) {
    if (typeof v !== 'object' || v === null || !Object.hasOwn(v, key)) return undefined;
    v = (v as Record<string, unknown>)[key];
  }
  return v as Json;
}

/** Обратное к pickPath: ответ сервиса, в котором по этим путям лежат эти значения. */
export function placePaths(values: Record<string, Json>): Json {
  const root = {} as Record<string, unknown>;
  for (const [path, value] of Object.entries(values)) {
    const keys = path.trim().split('.');
    let at: Record<string, unknown> = root;
    keys.forEach((key, i) => {
      if (i === keys.length - 1) at[key] = value;
      else at = (at[key] = typeof at[key] === 'object' && at[key] !== null ? at[key] : /^\d+$/.test(keys[i + 1]) ? [] : {}) as Record<string, unknown>;
    });
  }
  return root as Json;
}
/** Чего шаг ждёт от сервиса: для списка «Что было бы отправлено» в пробной копии. */
export const asksOf = (save: HttpStep['save']): ExitAsk[] => save.map((s) => ({ id: s.path, name: s.field.name, example: example(s.field) }));
export const fakeAnswer = (values: Record<string, Json>): { status: number; text: string; retryAfter?: string } => ({ status: 200, text: JSON.stringify(placePaths(values)) });

/** Описание запроса для пробной копии. Вместо секретов точки. */
async function shown(sql: Sql, id: number, job: Job): Promise<Exit> {
  const [t] = await sql<{ request_id: string; step_id: string; process_id: string; version: number }[]>`select t.request_id, t.step_id, r.process_id, r.version from timers t join requests r on r.id = t.request_id where t.id = ${id}`;
  const step = locate((await loadDef(sql, t.process_id, t.version)).steps, t.step_id)?.step as HttpStep | undefined;
  const hide = (s: string) => [job.marker, ...Object.keys(job.hidden ?? {})].reduce((x, mark) => x.replaceAll(mark, '•••'), s);
  return {
    kind: 'http', to: `${job.method} ${hide(job.url)}`, title: step?.title ?? '', body: [...job.headers.map((h) => `${h.name}: ${hide(h.value)}`), ...(job.body && job.method !== 'GET' ? [...(job.headers.length ? [''] : []), hide(job.body)] : [])].join('\n'),
    requestId: t.request_id, timer: id, place: `${t.process_id}/${t.step_id}`, ask: asksOf(step?.kind === 'http' ? step.save : []),
  };
}

async function record(run: Run, token: Token, step: HttpStep, answer: { status: number; text: string }): Promise<void> {
  const { status, text } = answer;
  if (status >= 300 && status < 400) throw bad('Сервис ответил перенаправлением на другой адрес. Укажите в шаге конечный адрес');
  if (status < 200 || status >= 400) throw bad(tr('Сервис ответил ошибкой {status}', { status }));
  if (step.save.length) {
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw bad('Ответ сервиса не похож на JSON, взять из него значения нельзя');
    }
    const next: RowData = {};
    for (const { path, field } of [...step.save].sort((a, b) => Number(b.field.type === 'currency') - Number(a.field.type === 'currency'))) {
      const raw = pickPath(json, path);
      const value: Typed = { value: typeof raw === 'object' && raw !== null && field.type !== 'multi' ? JSON.stringify(raw) : raw };
      const ready = await run.values.convert(value, field, { ...run.data, ...next });
      if (ready === undefined && field.required) throw bad(tr('В ответе сервиса нет значения «{name}» ({path})', { name: field.name, path }));
      next[field.id] = ready ?? null;
    }
    run.setData(next);
  }
  run.steps[step.id] = { status: 'done', code: status };
  await run.log('http', config.sandbox ? tr('Пробная копия: запрос не отправлялся, ответ вымышленный') : tr('Сервис ответил: {status}', { status }), { stepId: step.id });
  await run.leave(token);
}

async function finish(db: Db, timerId: number, answer: { status: number; text: string } | { error: string }): Promise<void> {
  const [t] = await db<{ request_id: string; item_id: number | null; step_id: string; visit: number }[]>`select request_id, item_id, step_id, visit from timers where id = ${timerId}`;
  if (!t) return;
  const run = await Run.resume(db, t);
  const [mine] = await db`update timers set done_at = now(), payload = payload - 'headers' - 'body' - 'url' where id = ${timerId} and done_at is null returning id`;
  const token = run?.token(t.step_id, t.visit);
  if (!mine || !run?.open || token?.wait !== 'http') return;
  const step = run.step(t.step_id) as HttpStep;
  let error = 'error' in answer ? answer.error : null;
  if (!('error' in answer)) {
    try {
      if (step.onError === 'stop') await run.guard(token, () => record(run, token, step, answer));
      else await run.trial(() => record(run, token, step, answer));
    } catch (e) {
      if (!(e instanceof AppError)) throw e;
      error = e.message;
    }
  }
  if (error !== null) {
    // После отката точки сохранения метка в памяти уже другая.
    const live = run.state.tokens.find((x) => x.id === token.id)!;
    if (step.onError === 'stop') await run.fail(live, error);
    else {
      run.steps[step.id] = { status: 'failed' };
      await run.log('note', tr('Запрос в сервис не удался, заявка идёт дальше. Причина: {error}', { error }), { stepId: step.id });
      await run.leave(live);
    }
  }
  await run.go();
}

const busy = new Map<number, Promise<void>>();
/** Ждёт все начатые запросы: нужна тестам и остановке сервера. */
export const httpIdle = async (): Promise<void> => void (await Promise.all(busy.values()));

async function perform(sql: Sql, id: number): Promise<void> {
  const [old] = await sql<{ payload: Job }[]>`
    with x as (select id, payload from timers where id = ${id} and done_at is null and fire_at <= now() for update skip locked)
    update timers t set fire_at = now() + interval '1 minute', payload = t.payload || '{"started": true}' from x where t.id = x.id returning x.payload`;
  if (!old) return;
  const job = old.payload;
  let answer: { status: number; text: string } | { error: string };
  if (job.started && job.method !== 'GET') {
    // Сервер остановился посреди запроса. Повторить сам он не может: сервис мог уже провести платёж.
    answer = { error: tr('Связь прервалась во время запроса, и неизвестно, получил ли его сервис. Проверьте это и нажмите «Повторить»') };
  } else {
    try {
      let secret = '';
      if (job.secret) {
        const [s] = await sql<{ value: Buffer }[]>`select value from secrets where name = ${job.secret}`;
        if (!s) throw bad(tr('Секрета «{secret}» нет в настройках', { secret: job.secret }));
        secret = openSecret(s.value);
      }
      const opened = await openRefs(sql, Object.values(job.hidden ?? {}));
      const marks: [string, string][] = [[job.marker, secret], ...Object.entries(job.hidden ?? {}).map(([mark, id]): [string, string] => [mark, opened.get(id) ?? ''])];
      const put = (text: string, wrap: (s: string) => string) => marks.reduce((t, [mark, value]) => t.replaceAll(mark, () => wrap(value)), text);
      const inUrl = (s: string) => encodeURIComponent(s).replaceAll('%3A', ':');
      const inJson = (s: string) => JSON.stringify(s).slice(1, -1);
      const got = await outside(sql, () => shown(sql, id, job), () => sendHttp({
        method: job.method, url: put(job.url, inUrl), headers: job.headers.map((h) => ({ name: h.name, value: put(h.value, (s) => s) })), body: put(job.body, isJson(job.body) ? inJson : (s) => s),
      }), fakeAnswer);
      // Сервис может прислать секрет обратно, а ответ попадёт в поля заявки.
      let { text } = got;
      if (secret) for (const s of new Set([secret, inJson(secret), inUrl(secret)])) text = text.replaceAll(s, '•••');
      // Короткое значение вроде «1» встретилось бы в ответе само по себе и испортило бы его.
      for (const value of opened.values()) if (value.length >= 4) for (const s of new Set([value, inJson(value), inUrl(value)])) text = text.replaceAll(s, '•••');
      answer = { status: got.status, text };
    } catch (e) {
      if (e instanceof Waits) return;
      if (!(e instanceof AppError)) console.error(tr('Запрос в сервис:'), (e as Error).name);
      answer = { error: e instanceof AppError ? e.message : tr('Не удалось отправить запрос. Проверьте секрет в настройках') };
    }
  }
  await atomic(sql, (tx) => finish(tx, id, answer));
}

/** Запускает ожидающие запросы и сразу отпускает очередь событий. */
export async function httpTick(sql: Sql): Promise<void> {
  const room = MAX_AT_ONCE - busy.size;
  if (room <= 0) return;
  const due = await sql<{ id: number }[]>`select id from timers where kind = 'http' and done_at is null and fire_at <= now() and id <> all(${[...busy.keys()]}::bigint[]) order by fire_at limit ${room}`;
  for (const { id } of due) {
    const work = perform(sql, id)
      .catch((e) => console.error(tr('Запрос в сервис:'), e))
      .finally(() => busy.delete(id));
    busy.set(id, work);
  }
}
