// Журнал сообщений других сервисов: что пришло, что с этим стало и почему. Само сообщение лежит запечатанным и недолго.
import type { HookMessage } from '@crm/shared/hook';
import { phrase, tr, type Phrase } from '@crm/shared/i18n';
import { emit, notify } from '../../../core/events.ts';
import { openSecret, readable, sealSecret } from '../../../core/security.ts';
import type { Db, Sql } from '../../../db.ts';
import { loadRules } from '../../health/rules.ts';
import { editorsOf } from '../people.ts';

/** Сообщение длиннее хранить дорого: оно обрабатывается, но повторить его из журнала нельзя. */
export const KEEP = 128 * 1024;
/** Столько последних сообщений процесса хранятся целиком и столько записей вообще. */
const BODIES = 200;
const ENTRIES = 1000;

export type LogState = 'taken' | 'skipped' | 'repeat' | 'failed' | 'refused';
export interface LogEntry {
  /** Запись, которую повторяют из журнала. */
  id?: number;
  /** Какой эту запись видел тот, кто повторяет: LOG_MARK. */
  mark?: string;
  message: HookMessage | null;
  digest: Buffer | null;
  size: number;
}
/** Меняется, когда по записи появились новые заявки или другой итог. */
export const LOG_MARK = (db: Db) => db`state || ':' || at::text || ':' || cardinality(request_ids)`;
interface Outcome extends LogEntry {
  state: LogState;
  why: Phrase | null;
  detail: Phrase | null;
  requests?: string[];
  /** Не всё из сообщения попало в заявку. */
  partly?: boolean;
}
const sealed = (m: HookMessage | null): Buffer | null => {
  const text = m && JSON.stringify(m);
  return text && Buffer.byteLength(text) <= KEEP ? sealSecret(text) : null;
};
export const openMessage = (body: Uint8Array | null): HookMessage | null => (body && readable(body) ? (JSON.parse(openSecret(body)) as HookMessage) : null);

export async function writeLog(db: Db, p: { id: string; name: string; kindId: string; version: number }, o: Outcome): Promise<void> {
  const set = { state: o.state, why: o.why && db.json(o.why as never), detail: o.detail && db.json(o.detail as never), version: p.version, at: new Date(), partly: !!o.partly };
  const requests = o.requests ?? [];
  // Сервис шлёт отвергнутое сообщение снова и снова: в журнале это одна запись, а когда его примут, она же и станет принятой.
  const [same] = o.id ? [{ id: o.id }] : o.digest ? await db<{ id: number }[]>`select id from hook_log where process_id = ${p.id} and digest = ${o.digest} and state in ('failed', 'refused') order by id desc limit 1 for update` : [];
  if (same) await db`update hook_log set ${db(set)}, request_ids = ${o.id ? db`request_ids || ` : db``} ${requests}::uuid[], times = times + ${o.id ? 0 : 1} where id = ${same.id}`;
  else {
    const body = o.state === 'refused' ? null : sealed(o.message);
    await db`insert into hook_log ${db({ ...set, request_ids: requests, process_id: p.id, digest: o.digest, size: o.size, body })}`;
    // Каждая новая запись вытесняет не больше одной старой, поэтому журнал не растёт и не чистится рывками.
    if (body) await db`update hook_log set body = null, detail = null where id = (select id from hook_log where process_id = ${p.id} and body is not null order by id desc offset ${BODIES} limit 1)`;
  }
  const topic = `hook:${p.id}`;
  if (o.state === 'failed' && !same) {
    const [near] = await db`select 1 from hook_log where process_id = ${p.id} and state = 'failed' and at > now() - interval '1 day' offset 1 limit 1`;
    // Об ошибке узнают раз в день: сломанная настройка отвергает каждое сообщение.
    if (!near) await notify(db, await editorsOf(db, p), phrase('Процесс «{name}» не принял сообщение другого сервиса. {why}', { name: p.name, why: o.why ?? tr('Причина в журнале сообщений') }), `/processes/${p.id}`, 'error');
  }
  await emit(db, 'push', { userIds: 'all', topic });
}

let cleaned = 0;
/** Раз в час убирает старое. Срок тот же, что у отправленных веб-хуков: «Сервер и хранение». */
export async function hookTick(sql: Sql): Promise<void> {
  if (Date.now() - cleaned < 3_600_000) return;
  cleaned = Date.now();
  const days = (await loadRules(sql)).keep.hooks;
  await sql`delete from hook_log where id in (select id from hook_log where at < now() - make_interval(days => ${days}) limit 5000)`;
  await sql`delete from hook_log l using (select process_id, min(id) as last from (select id, process_id, row_number() over (partition by process_id order by id desc) as n from hook_log) x where n = ${ENTRIES} group by process_id) old where l.process_id = old.process_id and l.id < old.last`;
  await sql`delete from hook_samples where coalesce(at, waits_until) < now() - make_interval(days => ${days})`;
}
export const forgetHookClean = (): void => void (cleaned = 0);
