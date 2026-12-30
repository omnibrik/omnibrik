// Что код модуля может попросить у системы. Он работает в песочнице, а сюда приходят только имя обращения и JSON: каждое проверяется здесь.
import { createHash, createHmac, randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Json } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { hostFits } from '@crm/shared/plugin';
import { loadUser } from '../../core/access.ts';
import { AppError, bad, forbidden, missing } from '../../core/errors.ts';
import { getOperation, runOperation, type Caller, type Effect, type Operation } from '../../core/operations.ts';
import { outside } from '../../core/outside.ts';
import type { Sql } from '../../db.ts';
import { safeFetch } from '../connections/net.ts';
import { keyRights, viaOf } from './rights.ts';
import { needHost } from './schema.ts';
import { secretOf, type Live } from './store.ts';

/** Размеры одного сообщения. Остальные пределы задают в правилах модулей: PLUGIN_LIMITS. */
const LIMITS = { answer: 1024 * 1024, later: 20, value: 64 * 1024 };
const MB = 1024 * 1024;
/** Модуль не меняет сами правила: ни права людей и вход, ни обновление CRM, ни адреса, куда уходят данные. */
const CLOSED: Effect[] = ['access', 'upkeep', 'send'];

/** Личное и скрытое решают правила модулей, и отказ объяснит общий договор операций. */
export const closed = (op: Pick<Operation, 'effect' | 'extra'>): boolean => (!!op.effect && CLOSED.includes(op.effect)) || (!!op.extra && !['personal', 'secrets'].includes(op.extra));

export function needAllowed(id: string): void {
  const op = getOperation(id);
  if (op && closed(op)) throw forbidden(tr('Операцию «{id}» модулю не выполнить: это решает только человек', { id }));
}
/** Операция от имени модуля или смотрящего. Всё, что дальше, делает общий договор операций. */
export async function callAs(app: FastifyInstance, caller: Caller, id: string, input: unknown, once?: string): Promise<Json> {
  needAllowed(id);
  const op = getOperation(id);
  if (op?.extra === 'secrets' && !caller.rights.extras.includes('secrets')) throw forbidden(tr('Открывать секреты и скрытые значения этому модулю не разрешили. Это решает администратор на странице модуля, «Доступ»'));
  const r = await runOperation(app, caller, id, input, {
    ...(once && op && op.kind !== 'read' && !op.own ? { once } : {}),
    check: async (_tx, _out, effects) => {
      if (effects.some((e) => CLOSED.includes(e))) throw forbidden(tr('Операцию «{id}» с такими значениями модулю не выполнить: это решает только человек', { id }));
    },
  });
  return r.output as Json;
}
export async function callerOf(sql: Sql, p: Live): Promise<Caller> {
  const user = p.userId ? await loadUser(sql, p.userId) : null;
  if (!user) throw forbidden(tr('Модуль «{name}» выключен', { name: p.name }));
  return { user, rights: keyRights(p), via: viaOf(p) };
}

export interface Later {
  fn: string;
  input: Json;
  after: number;
}
export interface Host {
  answer: (method: string, args: string) => Promise<string>;
  /** Метка на месте каждого секрета. Случайная, поэтому угадать её заранее нельзя. */
  marks: Record<string, string>;
  later: Later[];
  calls: () => number;
}

const name = z.string().min(1).max(200);
const fetchOptions = z.strictObject({
  method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']).default('GET'), headers: z.record(z.string().max(200), z.string().max(20_000)).default({}), body: z.string().max(2_000_000).optional(),
  /** Тело или ответ это не текст: картинка, запись звонка. Тогда они передаются в base64. */
  base64: z.boolean().default(false), as: z.enum(['text', 'base64']).default('text'),
});
const mac = z.strictObject({ algo: z.enum(['sha256', 'sha512', 'sha1', 'md5']).default('sha256'), as: z.enum(['hex', 'base64']).default('hex') });
const read = <T extends z.ZodType>(schema: T, value: unknown, what: string): z.output<T> => {
  const r = schema.safeParse(value);
  if (!r.success) throw bad(`${what}: ${r.error.issues[0]?.path.join('.') || ''} ${tr(r.error.issues[0]?.message ?? '')}`.trim());
  return r.data;
};

export function openHost(app: FastifyInstance, p: Live, run: { id: string }): Host {
  const sql: Sql = app.sql;
  const { limits } = p.rules;
  const marks: Record<string, string> = {};
  for (const s of p.file.settings) if (s.kind === 'secret') marks[s.id] = `secret-${randomBytes(12).toString('hex')}`;
  const later: Later[] = [];
  let calls = 0;
  let fetches = 0;
  let caller: Promise<Caller> | null = null;

  /** Ставит секреты на место меток. used: какие значения ушли, чтобы не пустить их обратно в код. */
  async function open(text: string, to: URL, used: Set<string>): Promise<string> {
    let out = text;
    for (const [id, mark] of Object.entries(marks)) {
      if (!out.includes(mark)) continue;
      const only = p.file.settings.find((s) => s.id === id)?.host;
      if (only && !hostFits(only, to)) throw bad(tr('Секрет «{name}» можно отправить только на {host}', { name: id, host: only }));
      const value = await secretOf(sql, p, id);
      if (value === null) throw bad(tr('Секрет «{name}» ещё не заполнен в настройках модуля', { name: id }));
      used.add(value);
      out = out.replaceAll(mark, () => value);
    }
    return out;
  }
  const hide = (text: string, used: Set<string>): string => {
    let out = text;
    for (const v of used) if (v.length >= 4) for (const x of new Set([v, encodeURIComponent(v), JSON.stringify(v).slice(1, -1), Buffer.from(v).toString('base64')])) out = out.replaceAll(x, '•••');
    return out;
  };

  const methods: Record<string, (args: unknown[]) => Promise<unknown>> = {
    async call([id, input]) {
      if (++calls > limits.calls) throw bad(tr('За один запуск можно вызвать не больше {n} операций. Разделите работу через crm.later', { n: limits.calls }));
      caller ??= callerOf(sql, p);
      const op = read(name, id, 'crm.call');
      // Повторённый запуск с теми же действиями не создаст второй такой же строки: ответ первого раза хранится сутки.
      const once = `${run.id}:${calls}:${createHash('sha256').update(JSON.stringify([op, input ?? null])).digest('base64url').slice(0, 16)}`;
      return callAs(app, await caller, op, input, once);
    },
    async fetch([address, options]) {
      if (++fetches > limits.fetches) throw bad(tr('За один запуск можно отправить не больше {n} запросов. Разделите работу через crm.later', { n: limits.fetches }));
      const o = read(fetchOptions, options ?? {}, 'crm.fetch');
      const raw = read(z.string().max(8000), address, 'crm.fetch');
      const shown = needHost(p.approved.hosts, raw);
      const used = new Set<string>();
      return outside(sql, { kind: 'module', to: `${o.method} ${raw}`, title: p.name, body: o.body, ask: [{ id: 'body', name: tr('Ответ сервиса'), example: '{}' }] }, async () => {
        const url = needHost(p.approved.hosts, await open(raw, shown, used));
        if (url.host !== shown.host) throw bad('Секрет не может быть частью имени сервера');
        const headers: Record<string, string> = {};
        for (const [k, v] of Object.entries(o.headers)) {
          headers[k] = await open(v, url, used);
          if (!/^[\w!#$%&'*+.^`|~-]+$/.test(k) || /[^\t\x20-\x7e\x80-\xff]/.test(headers[k])) throw bad(tr('Заголовок «{name}»: в нём бывают только латинские буквы, цифры и обычные знаки', { name: k }));
        }
        const body = o.method === 'GET' || o.body === undefined ? undefined : o.base64 ? Buffer.from(o.body, 'base64') : await open(o.body, url, used);
        let res: Response;
        let bytes: Buffer;
        try {
          res = await safeFetch(url, { method: o.method, headers, body: body as BodyInit | undefined, signal: AbortSignal.timeout(limits.wait * 1000) });
          bytes = Buffer.from(await res.arrayBuffer());
        } catch (e) {
          if (e instanceof AppError) throw e;
          throw bad(['TimeoutError', 'AbortError'].includes((e as Error).name) ? tr('Сервис {host} не ответил за {n} секунд', { host: url.host, n: limits.wait }) : tr('Не удалось связаться с сервисом {host}', { host: url.host }));
        }
        if (bytes.length > LIMITS.answer) throw bad('Ответ сервиса больше 1 МБ');
        const text = o.as === 'base64' ? bytes.toString('base64') : hide(bytes.toString('utf8'), used);
        return { status: res.status, headers: Object.fromEntries([...res.headers].filter(([k]) => k !== 'set-cookie').map(([k, v]) => [k, hide(v, used)])), text };
      }, (v) => ({ status: 200, headers: {}, text: String(v.body ?? '{}') }));
    },
    async sign([id, data, options]) {
      const o = read(mac, options ?? {}, 'crm.secrets.sign');
      const value = await secretOf(sql, p, read(name, id, 'crm.secrets.sign'));
      if (value === null) throw bad(tr('Секрет «{name}» ещё не заполнен в настройках модуля', { name: String(id) }));
      return createHmac(o.algo, value).update(read(z.string().max(2_000_000), data, 'crm.secrets.sign')).digest(o.as);
    },
    async hash([data, options]) {
      const o = read(mac, options ?? {}, 'crm.hash');
      return createHash(o.algo).update(read(z.string().max(2_000_000), data, 'crm.hash')).digest(o.as);
    },
    async 'store.get'([key]) {
      const [x] = await sql<{ value: Json }[]>`select value from plugin_store where plugin_id = ${p.id} and key = ${read(name, key, 'crm.store')}`;
      return x?.value ?? null;
    },
    async 'store.set'([key, value]) {
      const k = read(name, key, 'crm.store');
      const text = JSON.stringify(value ?? null);
      const size = Buffer.byteLength(text);
      if (size > LIMITS.value) throw bad('Значение в crm.store больше 64 КБ');
      await sql.begin(async (tx) => {
        await tx`select pg_advisory_xact_lock(hashtextextended(${`plugin-store:${p.id}`}, 0))`;
        const [now] = await tx<{ n: number; size: number }[]>`select count(*) as n, coalesce(sum(size), 0) as size from plugin_store where plugin_id = ${p.id} and key <> ${k}`;
        // Короткая запись тоже занимает место, поэтому число записей растёт вместе с пределом.
        if (Number(now.n) >= limits.store * 200 || Number(now.size) + size > limits.store * MB) throw bad(tr('Хранилище модуля заполнено: не больше {n} значений и {size} МБ. Большое держите в своей базе', { n: limits.store * 200, size: limits.store }));
        await tx`insert into plugin_store (plugin_id, key, value, size) values (${p.id}, ${k}, ${text}::text::jsonb, ${size}) on conflict (plugin_id, key) do update set value = excluded.value, size = excluded.size, at = now()`;
      });
      return null;
    },
    async 'store.remove'([key]) {
      await sql`delete from plugin_store where plugin_id = ${p.id} and key = ${read(name, key, 'crm.store')}`;
      return null;
    },
    async 'store.list'([prefix]) {
      const start = read(z.string().max(200), prefix ?? '', 'crm.store');
      return (await sql<{ key: string }[]>`select key from plugin_store where plugin_id = ${p.id} and starts_with(key, ${start}) order by key`).map((x) => x.key);
    },
    async later([fn, input, options]) {
      const o = read(z.strictObject({ after: z.number().min(0).max(30 * 86_400).default(0) }), options ?? {}, 'crm.later');
      if (later.length >= LIMITS.later) throw bad(tr('За один запуск можно отложить не больше {n} дел', { n: LIMITS.later }));
      if (Buffer.byteLength(JSON.stringify(input ?? null)) > 256 * 1024) throw bad('Данные для crm.later больше 256 КБ. Большое кладите в crm.store или свою базу');
      later.push({ fn: read(name, fn, 'crm.later'), input: (input ?? null) as Json, after: o.after });
      return null;
    },
  };

  return {
    marks, later, calls: () => calls + fetches,
    async answer(method, args) {
      try {
        const fn = Object.hasOwn(methods, method) ? methods[method] : null;
        if (!fn) throw missing(tr('Такого обращения нет: {name}', { name: method }));
        return JSON.stringify({ value: (await fn(JSON.parse(args) as unknown[])) ?? null });
      } catch (e) {
        if (!(e instanceof AppError)) throw e;
        return JSON.stringify({ error: { message: tr(e.message), code: e.code, ...(e.fields ? { fields: e.fields } : {}) } });
      }
    },
  };
}

