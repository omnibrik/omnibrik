// Запуск работы модуля: функция его кода, подписанный запрос к серверу разработчика или инструмент MCP. Здесь же очередь, повторы, журнал и самоотключение.
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Obj } from '@crm/shared/config/doc';
import type { Json } from '@crm/shared/fields';
import { lang, phrase, tr } from '@crm/shared/i18n';
import { say, type Handler, type RunKind } from '@crm/shared/plugin';
import type { ScheduleStart } from '@crm/shared/process';
import { config } from '../../config.ts';
import type { SessionUser } from '../../core/access.ts';
import { loadChoices } from '../../core/choices.ts';
import { AppError, bad } from '../../core/errors.ts';
import { notify } from '../../core/events.ts';
import { companyLang } from '../../core/lang.ts';
import { outside } from '../../core/outside.ts';
import { openSecret } from '../../core/security.ts';
import type { Db, Sql } from '../../db.ts';
import { sign } from '../api/hooks.ts';
import { clean, safeFetch } from '../connections/net.ts';
import { callTool } from '../connections/mcp.ts';
import { loadConnection } from '../connections/store.ts';
import type { ModuleLimits } from '../engine/code/limits.ts';
import { runModule } from '../engine/code/sandbox.ts';
import { afterRun, loadWorkdays, nextRun } from '../engine/time.ts';
import { openHost, type Later } from './host.ts';

import { announce, pluginById, plugins, refreshPlugins, settingsOf, type Live } from './store.ts';

/** Паузы перед повтором, с. Дальше через каждый час. */
const PAUSES = [10, 60, 300, 1800];
/** Виды работы без человека: здесь сбой это любая ошибка. */
const ALONE: RunKind[] = ['event', 'schedule', 'hook', 'later', 'channel'];

export interface Work {
  kind: RunKind;
  title: string;
  handler: Handler;
  input: Json;
  /** Кто нажал. null: никто, работа шла сама. */
  user?: SessionUser | null;
  /** Номер запуска: по нему повтор не сделает то же второй раз. */
  id?: string;
}
export interface Done {
  id: string;
  value: Json;
  /** Сервер разработчика ответил 202: результат пришлёт позже. */
  later?: boolean;
  /** own: это сказал сам автор, и текст можно показать человеку. broken: сломан код модуля, а не чужой сервис. */
  error: { text: string; own: boolean; broken: boolean } | null;
  log: string[];
  ms: number;
  calls: number;
}

/** Место в этой минуте. Счёт ведёт база, поэтому предел один на все процессы сервера. */
async function take(db: Db, p: Live): Promise<boolean> {
  const [n] = await db<{ hits: number }[]>`update plugins set hits = case when minute = date_trunc('minute', now()) then hits + 1 else 1 end, minute = date_trunc('minute', now()) where id = ${p.id} returning hits`;
  return (n?.hits ?? 0) <= p.rules.limits.rate;
}
/** Пределы песочницы. Запас обращений нужен для crm.store, crm.log и подписей: они ни в calls, ни в fetches не входят. */
export const boxLimits = ({ limits: x }: Pick<Live['rules'], 'limits'>): ModuleLimits => ({ cpu: x.cpu * 1000, wall: x.wall * 1000, asks: x.calls + x.fetches + 300, memory: x.memory * 1024 * 1024, atOnce: x.atOnce });

/** Подписанный запрос к программе разработчика: по тем же правилам, что веб-хуки (standardwebhooks.com). */
async function callService(sql: Sql, p: Live, path: string, work: Work, id: string): Promise<{ value: Json; later: boolean }> {
  const url = new URL(path, p.file.service!.url);
  const body = JSON.stringify({ type: work.kind, module: p.code, version: p.version, id, timestamp: new Date().toISOString(), lang: lang(), settings: settingsOf(p), user: work.user ? { id: work.user.id, name: work.user.name } : null, data: work.input });
  const { wait } = p.rules.limits;
  return outside(sql, { kind: 'module', to: `POST ${url.href}`, title: p.name, body }, async () => {
    const at = Math.floor(Date.now() / 1000);
    const secret = openSecret(p.signSecret);
    let res: Response;
    let text: string;
    try {
      res = await safeFetch(url, {
        method: 'POST', body, signal: AbortSignal.timeout(wait * 1000),
        headers: { 'content-type': 'application/json; charset=utf-8', 'user-agent': 'CRM-Modules/1', 'webhook-id': id, 'webhook-timestamp': String(at), 'webhook-signature': sign(secret, id, at, body) },
      });
      text = await res.text();
    } catch (e) {
      if (e instanceof AppError) throw e;
      throw bad(['TimeoutError', 'AbortError'].includes((e as Error).name) ? tr('Программа модуля не ответила за {n} секунд', { n: wait }) : tr('Не удалось связаться с программой модуля'));
    }
    if (res.status === 202) return { value: null, later: true };
    let json: unknown = null;
    if (/^\s*[[{]/.test(text)) {
      try {
        json = JSON.parse(text);
      } catch {
        // Не JSON: ниже это станет понятной ошибкой или просто пустым ответом.
      }
    }
    if (res.status < 200 || res.status >= 300) {
      // Программа сама объясняет, что не так: { "error": "Товара нет" }.
      const said = (json as { error?: unknown } | null)?.error;
      const why = typeof said === 'string' ? said : '';
      throw new AppError(why && res.status < 500 ? 422 : 502, why && res.status < 500 ? 'said' : 'service', why ? clean(why, [secret]) : tr('Программа модуля ответила ошибкой {status}', { status: String(res.status) }));
    }
    return { value: (json ?? {}) as Json, later: false };
  }, () => ({ value: {}, later: false }));
}

const connectionOf = (p: Live): string => {
  const id = p.settings['@mcp'];
  if (typeof id !== 'string') throw bad(tr('Сервис модуля «{name}» ещё не подключён', { name: p.name }));
  return id;
};

/** Выполняет работу прямо сейчас. Ошибка модуля это обычный ответ, а не исключение; исключение только одно: слишком часто или очередь полна. */
export async function execute(app: FastifyInstance, p: Live, work: Work): Promise<Done> {
  const sql: Sql = app.sql;
  const id = work.id ?? randomUUID();
  const { handler } = work;
  if (p.state !== 'on') throw bad(tr('Модуль «{name}» выключен. Включить его можно в «Настройках», «Модули»', { name: p.name }));
  if (!(await take(sql, p))) throw new AppError(429, 'limit', tr('Модуль «{name}» работает слишком часто. Подождите минуту', { name: p.name }));
  const started = performance.now();
  if ('fn' in handler) {
    const host = openHost(app, p, { id });
    const about = {
      settings: settingsOf(p), ...p.own, module: { id: p.code, version: p.version }, run: { id, kind: work.kind }, user: work.user ? { id: work.user.id, name: work.user.name } : null, lang: lang(), companyLang: companyLang(), url: config.publicUrl, sandbox: config.sandbox, marks: host.marks,
    };
    const r = await runModule(`module:${p.id}`, { code: p.file.code, fn: handler.fn, input: JSON.stringify(work.input ?? null), about: JSON.stringify(about), limits: boxLimits(p.rules) }, host.answer);
    if (!r.error && host.later.length) await putLater(sql, p, host.later);
    const error = r.error && { own: r.error.own, broken: !r.error.own && !r.error.crm, text: r.error.line && !r.error.own && !r.error.crm ? tr('{text} (строка {line})', { text: r.error.text, line: String(r.error.line) }) : r.error.text };
    return { id, value: r.value, error, log: r.log, ms: r.ms, calls: host.calls() };
  }
  const base = { id, log: [], calls: 1 };
  const ms = () => Math.round(performance.now() - started);
  try {
    if ('url' in handler) {
      const r = await callService(sql, p, handler.url, work, id);
      return { ...base, ...r, error: null, ms: ms() };
    }
    const c = await loadConnection(sql, connectionOf(p));
    const r = await outside(sql, { kind: 'tool', to: `${c.name}: ${handler.tool}`, title: p.name, body: JSON.stringify(work.input) }, () => callTool(sql, c, handler.tool, (work.input ?? {}) as Obj, 60), () => ({ data: {}, text: '' }));
    return { ...base, value: r.data, error: null, ms: ms() };
  } catch (e) {
    if (!(e instanceof AppError)) throw e;
    return { ...base, value: null, error: { text: tr(e.message), own: e.code === 'said', broken: false }, ms: ms() };
  }
}

// ——— Журнал и самоотключение ———

const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max)}…` : s);
/** Запись о работе, которая шла не через очередь. Удачные показы страниц в журнал не попадают: их тысячи. */
export async function note(sql: Sql, p: Live, work: Work, r: Done): Promise<void> {
  if (r.error || r.log.length || work.kind !== 'page') {
    await sql`insert into plugin_runs (id, plugin_id, kind, title, handler, state, attempts, done_at, ms, calls, error, log, user_id)
      values (${r.id}, ${p.id}, ${work.kind}, ${cut(work.title, 200)}, ${sql.json(work.handler as never)}, ${r.error ? 'failed' : 'ok'}, 1, now(), ${r.ms}, ${r.calls}, ${r.error && cut(r.error.text, 2000)}, ${r.log}, ${work.user?.id ?? null}) on conflict (id) do nothing`;
  }
  await strike(sql, p, work.kind, r);
}

export async function adminIds(db: Db): Promise<string[]> {
  return (await db<{ id: string }[]>`select distinct u.id from users u join user_roles ur on ur.user_id = u.id join roles r on r.id = ur.role_id where r.is_admin and u.status = 'active' and u.kind = 'person'`).map((u) => u.id);
}
/** Кто выключает модуль: install.ts. Здесь только причина, чтобы файлы не ссылались друг на друга по кругу. */
export const switches: { off: (tx: Db, p: Live, reason: string) => Promise<void> } = { off: async () => {} };

async function strike(sql: Sql, p: Live, kind: RunKind, r: Done): Promise<void> {
  // «Компания не найдена» по кнопке это ответ человеку, а не поломка.
  const failed = r.error && (ALONE.includes(kind) || !r.error.own);
  if (!failed) {
    if (!r.error) await sql`update plugins set fails = 0, failing_since = null where id = ${p.id} and fails > 0`;
    return;
  }
  const [n] = await sql<{ fails: number; failing_since: Date }[]>`update plugins set fails = fails + 1, failing_since = coalesce(failing_since, now()) where id = ${p.id} and state = 'on' returning fails, failing_since`;
  const { strikes, patience } = p.rules.limits;
  // Сломан сам код: выключаем сразу. Не отвечает чужой сервис: ждём, вдруг оживёт.
  if (!n || !strikes || n.fails < strikes || (!r.error!.broken && Date.now() - n.failing_since.getTime() < patience * 60_000)) return;
  await sql.begin(async (tx) => {
    const reason = tr('{n} ошибок подряд. Последняя: {text}', { n: n.fails, text: cut(r.error!.text, 300) });
    const off = await tx`update plugins set state = 'off', stopped = ${reason}, fails = 0, failing_since = null where id = ${p.id} and state = 'on' returning 1`;
    if (!off.length) return;
    await switches.off(tx, p, reason);
    await notify(tx, await adminIds(tx), phrase('Модуль «{name}» выключен: {reason}', { name: p.name, reason }), `/settings/modules/${p.code}`, 'error');
    await announce(tx);
  });
  await refreshPlugins(sql);
}

// ——— Очередь ———

export async function putLater(db: Db, p: Live, list: Later[]): Promise<void> {
  await db`insert into plugin_runs ${db(list.map((x) => ({ plugin_id: p.id, kind: 'later', title: x.fn, handler: db.json({ fn: x.fn }), input: db.json(x.input as never), next_at: new Date(Date.now() + x.after * 1000) })))}`;
}
export async function enqueue(db: Db, p: Live, work: Pick<Work, 'kind' | 'title' | 'handler' | 'input'>): Promise<void> {
  await db`insert into plugin_runs (plugin_id, kind, title, handler, input) values (${p.id}, ${work.kind}, ${cut(work.title, 200)}, ${db.json(work.handler as never)}, ${db.json(work.input as never)})`;
}

const AT_ONCE = 8;
const busy = new Map<string, Promise<void>>();
let pumping: Promise<void> | null = null;
let stopping = false;
let cleaned = 0;

/** Дольше самого долгого запуска, с: раньше этого срока начатую работу никто не сочтёт потерянной. */
export const lostAfter = (): number => Math.max(60, ...plugins().map((p) => p.rules.limits.wall)) + 120;

async function perform(app: FastifyInstance, id: string): Promise<void> {
  const sql: Sql = app.sql;
  const [x] = await sql<{ id: string; plugin_id: string; kind: RunKind; title: string; handler: Handler; input: Json; attempts: number }[]>`with x as (select id from plugin_runs where id = ${id} and state = 'waiting' and next_at <= now() for update skip locked)
    update plugin_runs r set state = 'running', attempts = attempts + 1, next_at = now() + make_interval(secs => ${lostAfter()}) from x where r.id = x.id returning r.id, r.plugin_id, r.kind, r.title, r.handler, r.input, r.attempts`;
  if (!x) return;
  const p = pluginById(x.plugin_id);
  if (!p || p.state !== 'on') return void (await sql`update plugin_runs set state = 'waiting', attempts = attempts - 1, next_at = now() + interval '1 minute' where id = ${id}`);
  let r: Done;
  try {
    r = await execute(app, p, { kind: x.kind, title: x.title, handler: x.handler, input: x.input, id: x.id });
  } catch (e) {
    if (!(e instanceof AppError)) throw e;
    // Слишком часто или песочница занята: это не ошибка модуля.
    return void (await sql`update plugin_runs set state = 'waiting', attempts = attempts - 1, next_at = ${e.code === 'limit' ? sql`date_trunc('minute', now()) + interval '1 minute'` : sql`now() + interval '3 seconds'`} where id = ${id}`);
  }
  const pause = r.error && x.attempts <= p.rules.limits.retries ? (PAUSES[x.attempts - 1] ?? 3600) : undefined;
  await sql`update plugin_runs set state = ${r.error ? (pause === undefined ? 'failed' : 'waiting') : 'ok'}, next_at = now() + make_interval(secs => ${pause ?? 0}), done_at = now(), ms = ${r.ms}, calls = ${r.calls}, error = ${r.error && cut(r.error.text, 2000)}, log = ${r.log},
    input = ${r.error ? sql`input` : sql`'{}'`} where id = ${id}`;
  await strike(sql, p, x.kind, r);
}

async function start(app: FastifyInstance): Promise<void> {
  const room = AT_ONCE - busy.size;
  if (room <= 0) return;
  const share = plugins().filter((p) => p.state === 'on');
  const due = await app.sql<{ id: string }[]>`select r.id from unnest(${share.map((p) => p.id)}::uuid[], ${share.map((p) => p.rules.limits.atOnce)}::int[]) as p(id, most)
      cross join lateral (select count(*) as n from plugin_runs where plugin_id = p.id and state = 'running') s
      cross join lateral (select id, next_at from plugin_runs where plugin_id = p.id and state = 'waiting' and next_at <= now() order by next_at, id limit greatest(0, p.most - s.n)) r
    order by r.next_at limit ${room}`;
  for (const { id } of due) {
    if (busy.has(id)) continue;
    const work = perform(app, id).catch((e) => console.error(tr('Модуль:'), e)).finally(() => {
      busy.delete(id);
      void pump(app);
    });
    busy.set(id, work);
  }
}
function pump(app: FastifyInstance): Promise<void> {
  if (stopping) return Promise.resolve();
  return (pumping ??= start(app).catch((e) => console.error(tr('Очередь модулей:'), e)).finally(() => (pumping = null)));
}
/** Ждёт начатое: нужно тестам и остановке сервера. */
export const runsIdle = async (): Promise<void> => {
  while (busy.size || pumping) await Promise.all([pumping, ...busy.values()]);
};
export const closeRuns = async (): Promise<void> => {
  stopping = true;
  await runsIdle();
};

export const scheduleOf = (s: Omit<ScheduleStart, 'kind'>): ScheduleStart => ({ ...s, kind: 'schedule' });
/** Раз в секунду: расписания, потерянные запуски, уборка. Саму работу начинает и сразу отпускает общую очередь событий. */
export async function pluginTick(app: FastifyInstance): Promise<void> {
  stopping = false;
  const sql: Sql = app.sql;
  const [due] = await sql`select 1 from plugin_schedule where next_at <= now() limit 1`;
  if (due) {
    await sql.begin(async (tx) => {
      const list = await tx<{ plugin_id: string; name: string; next_at: Date }[]>`select plugin_id, name, next_at from plugin_schedule where next_at <= now() order by next_at limit 50 for update skip locked`;
      const work = await loadWorkdays(tx);
      for (const x of list) {
        const p = pluginById(x.plugin_id);
        const s = p?.file.schedule.find((y) => y.id === x.name);
        if (!p || !s || p.state !== 'on') {
          await tx`delete from plugin_schedule where plugin_id = ${x.plugin_id} and name = ${x.name}`;
          continue;
        }
        const next = nextRun(scheduleOf(s), afterRun(x.next_at), work);
        // Прошлый запуск ещё в очереди: второй такой же не нужен.
        const [old] = await tx`select 1 from plugin_runs where plugin_id = ${p.id} and kind = 'schedule' and title = ${s.id} and state in ('waiting', 'running') limit 1`;
        if (!old) await enqueue(tx, p, { kind: 'schedule', title: s.id, handler: s.run, input: { at: new Date().toISOString() } });
        await tx`update plugin_schedule set next_at = ${next} where plugin_id = ${p.id} and name = ${x.name}`;
      }
    });
  }
  // Сервер остановился посреди работы: она начнётся заново, а сделанное в ней второй раз не повторится.
  await sql`update plugin_runs set state = 'waiting' where state = 'running' and next_at < now() and id <> all(${[...busy.keys()]}::uuid[])`;
  if (Date.now() - cleaned > 3_600_000) {
    cleaned = Date.now();
    const { moduleKeepOk, moduleKeepLog } = await loadChoices(sql);
    await sql`delete from plugin_runs where id in (select id from plugin_runs where state in ('ok', 'failed') and created_at < now() - make_interval(days => case when state = 'ok' and log = '{}' then ${moduleKeepOk}::int else ${moduleKeepLog}::int end) limit 10000)`;
  }
  void pump(app);
}

export const titleOf = (p: Live, id: string): string => say([...p.file.buttons, ...p.file.steps, ...p.file.hooks, ...p.file.panels, ...p.file.channels].find((x) => x.id === id)?.name) || id;
