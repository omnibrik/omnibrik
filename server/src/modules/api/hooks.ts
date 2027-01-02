// Исходящие веб-хуки по https://www.standardwebhooks.com: событие → тело для каждого получателя → подпись, отправка, повторы.
// События пишут триггеры таблиц (711_hooks.sql) в свою очередь. Отправка идёт вне транзакций и никого не задерживает.
import { createHmac, randomBytes } from 'node:crypto';
import { testFilter, type Found } from '@crm/shared/cast';
import { kindOf, SYSTEM_FIELDS, type FieldDef, type Filter, type Json, type RowData } from '@crm/shared/fields';
import { phrase, tr } from '@crm/shared/i18n';
import { convertMinor } from '@crm/shared/money';
import type { HookEvent } from '@crm/shared/operations';
import { commonShow, ruled, seenField, seeOf, showOutside } from '@crm/shared/sight';
import { config } from '../../config.ts';
import { AppError } from '../../core/errors.ts';
import { notify } from '../../core/events.ts';
import { companyToday, companyZone } from '../../core/lang.ts';
import { outside } from '../../core/outside.ts';
import { rateNow } from '../../core/rates.ts';
import { loadFields, loadLabels, rowTitle } from '../../core/rows.ts';
import { openSecret, readable } from '../../core/security.ts';
import type { Db, Sql } from '../../db.ts';
import { loadDef } from '../engine/defs.ts';
import { fakeAnswer, sendHttp } from '../engine/http.ts';
import { savepoint } from '../engine/run.ts';
import { PICK_TABLES } from '../engine/values.ts';
import { addressCover } from '../guard/address.ts';
import { loadRules } from '../health/rules.ts';
import { numberOpenTo } from '../processes/shut.ts';
import { humanValues, whoIs } from './names.ts';

export interface HookRow {
  id: string;
  name: string;
  url: string;
  events: HookEvent[];
  base_ids: string[] | null;
  process_ids: string[] | null;
  filter: Filter | null;
  details: boolean;
  fields: string[];
  personal: boolean;
  active: boolean;
  stopped: string | null;
  secret: Buffer;
  old_secret: Buffer | null;
  old_until: Date | null;
  fails: number;
  failing_since: Date | null;
  rest_until: Date | null;
  last_ok_at: Date | null;
  created_by: string | null;
  created_at: Date;
}
interface EventRow {
  id: number;
  event: HookEvent;
  object_id: string;
  base_id: string | null;
  process_id: string | null;
  user_id: string | null;
  data: Record<string, Json>;
  at: Date;
}

// ——— Подпись ———

export const newSecret = (): string => `whsec_${randomBytes(32).toString('base64')}`;
/** Подписывается ровно то, что уходит: номер сообщения, время попытки и тело. */
export function sign(secret: string, id: string, timestamp: number, body: string): string {
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  return `v1,${createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest('base64')}`;
}
const messageId = (deliveryId: string) => `msg_${deliveryId.replaceAll('-', '')}`;

// ——— Тело ———

const link = (path: string) => `${config.publicUrl}${path}`;

/** Значения выбранных полей. Личные уходят, только если это отмечено отдельно. */
async function chosen(db: Db, hook: HookRow, fields: FieldDef[], data: RowData): Promise<Record<string, unknown>> {
  // Поля выбирает тот, кто настраивает веб-хук, а не автор процесса. Поэтому закрытое автором уходит, только если он сам открыл его другим сервисам.
  const list = fields.filter((f) => hook.fields.includes(f.id) && (hook.personal || !f.personal)).flatMap((f) => { const see = seeOf(f); return see ? (seenField(f, showOutside(see, 'service') ?? commonShow(see), false) ?? []) : [f]; });
  const labels = await loadLabels(db, list, [data]);
  const names = await whoIs({ sql: db }, list.filter((f) => kindOf(f) === 'user' || kindOf(f) === 'team').map((f) => data[f.id] as string));
  const picks = new Map<string, string>();
  for (const f of list) {
    if (!f.pick || typeof data[f.id] !== 'string') continue;
    const [x] = await db<{ name: string }[]>`select name from ${db(PICK_TABLES[f.pick])} where id::text = ${data[f.id] as string}`;
    if (x) picks.set(data[f.id] as string, x.name);
  }
  return humanValues(list, data, (id) => picks.get(id) ?? names.get(id) ?? labels[id] ?? '');
}

/** Подходит ли строка под условие. Сравнивается то же, что и в фильтре базы. */
function fits(filter: Filter, fields: FieldDef[], e: EventRow, row: { no: number; author: string | null; created: Date; updated: Date }): boolean {
  const data = (e.data.row ?? {}) as RowData;
  const system: Record<string, Json> = { '@no': row.no, '@owner': e.data.owner ?? null, '@team': e.data.team ?? null, '@author': row.author, '@created': row.created.toISOString(), '@updated': row.updated.toISOString() };
  const get = (id: string): Found => (id in system ? { value: system[id], field: SYSTEM_FIELDS.find((f) => f.id === id) } : { value: data[id], field: fields.find((f) => f.id === id), data });
  const look = (ref: string): Found => (ref === 'today' ? { value: companyToday(), field: { id: ref, name: '', type: 'date' } } : ref === 'now' ? { value: new Date().toISOString(), field: { id: ref, name: '', type: 'datetime' } } : { value: undefined });
  // Нет курса: сравнить суммы нельзя, и условие не выполнено, как и в фильтре базы.
  return testFilter(filter, get, look, { timezone: companyZone(), exchange: (amount, from, to) => { const rate = rateNow(from, to); return rate ? convertMinor(amount, from, to, rate) : NaN; } });
}

/** Тело события для одного получателя. null: событие ему не подходит или объекта уже нет. */
async function build(db: Db, hook: HookRow, e: EventRow): Promise<Record<string, unknown> | null> {
  const { details } = hook;
  const id = e.object_id;
  const person = async (userId: string | null) => (userId ? { id: userId, name: (await whoIs({ sql: db }, [userId])).get(userId) ?? '' } : null);
  const who = async () => ({ by: details ? await person(e.user_id) : e.user_id });
  if (e.event.startsWith('row.')) {
    const [r] = await db`select r.no, r.created_by, r.created_at, r.updated_at, b.name, b.title_field from rows r join bases b on b.id = r.base_id where r.id = ${id}`;
    if (!r) return null;
    const fields = hook.filter || details || hook.fields.length ? await loadFields(db, e.base_id!) : [];
    if (hook.filter && !fits(hook.filter, fields, e, { no: r.no, author: r.created_by, created: r.created_at, updated: r.updated_at })) return null;
    const data = (e.data.row ?? {}) as RowData;
    const open = fields.filter((f) => hook.personal || !f.personal);
    return {
      id, base: e.base_id, url: link(`/bases/${e.base_id}?row=${id}`), ...(await who()),
      ...(details ? { no: r.no, title: rowTitle({ titleField: open.some((f) => f.id === r.title_field) ? r.title_field : null, fields: open }, { no: r.no, data }), baseName: r.name, ...(e.event === 'row.changed' ? { changed: open.filter((f) => ((e.data.changed ?? []) as string[]).includes(f.id)).map((f) => f.name) } : {}) } : {}),
      ...(hook.fields.length ? { fields: await chosen(db, hook, fields, data) } : {}),
    };
  }
  if (e.event.startsWith('request.')) {
    const [r] = await db`select r.no, r.title, r.status, r.result, r.version, r.data, r.starter_id, p.name from requests r join processes p on p.id = r.process_id where r.id = ${id}`;
    if (!r) return null;
    return {
      id, process: e.process_id, url: link(`/requests/${id}`), ...(await who()), ...(e.data.task ? { task: e.data.task } : {}),
      ...(details ? { no: r.no, title: r.title, processName: r.name, status: e.data.status ?? r.status, result: r.result, starter: await person(r.starter_id), ...(e.event === 'request.stuck' ? { reason: e.data.reason ?? null } : {}) } : {}),
      ...(hook.fields.length ? { fields: await chosen(db, hook, ruled(await loadDef(db, e.process_id!, r.version)).fields, r.data) } : {}),
    };
  }
  if (e.event.startsWith('task.')) {
    const [t] = await db`select t.kind, t.title, t.request_id, t.assignee_id, t.external, t.comment, t.due_at, r.no, r.title as request_title from tasks t join requests r on r.id = t.request_id where t.id = ${id}`;
    if (!t) return null;
    return {
      id, request: t.request_id, process: e.process_id, url: link(`/tasks/${id}`), ...(await who()), ...(e.event === 'task.done' ? { status: e.data.status } : {}),
      ...(details ? { kind: t.kind, title: t.title, requestNo: t.no, requestTitle: t.request_title, assignee: t.external ? { id: null, name: t.external } : await person(t.assignee_id), dueAt: t.due_at?.toISOString() ?? null, ...(e.event === 'task.done' ? { comment: t.comment } : {}) } : {}),
    };
  }
  if (e.event === 'message.received') {
    const [m] = await db`select m.kind, m.text, m.call, m.request_id, c.channel, c.account, c.name, c.address, c.label, coalesce(c.phone, '') as phone from client_messages m join contacts c on c.id = m.contact_id where m.id = ${id}`;
    // Номер закрыли или подключили уже после веб-хука: его сообщения тому, кто веб-хук настроил, не открыты.
    if (!m || !(await numberOpenTo(db, hook.created_by, m.channel, m.account))) return null;
    const seen = (await addressCover(db)).contact({ channel: m.channel, address: m.address, name: m.name, label: m.label, phone: m.phone });
    return { id, dialog: e.data.dialog, url: link(`/inbox/${e.data.dialog}`), ...(details ? { kind: m.kind, channel: m.channel, name: seen.name, address: seen.label || seen.address, phone: seen.phone || null, text: m.text, request: m.request_id, ...(m.call ? { call: { state: m.call.state, seconds: m.call.seconds, missed: m.call.missed } } : {}) } : {}) };
  }
  const [u] = await db`select u.name, u.kind, t.name as team from users u left join teams t on t.id = u.team_id where u.id = ${id}`;
  // Агенты это не люди: о них не сообщаем.
  if (!u || u.kind !== 'person') return null;
  return { id, url: link(`/people?user=${id}`), ...(details ? { name: u.name, team: u.team } : {}) };
}

const waits = (h: HookRow, e: EventRow) =>
  h.events.includes(e.event) && (!e.base_id || !h.base_ids || h.base_ids.includes(e.base_id)) && (!e.process_id || !h.process_ids || h.process_ids.includes(e.process_id));

/** Раскладывает события по получателям. Возвращает, сколько событий разобрано. */
async function gather(sql: Sql): Promise<number> {
  return (await sql.begin(async (tx) => {
    const list = await tx<EventRow[]>`delete from webhook_events where id in (select id from webhook_events order by id limit 200 for update skip locked) returning *`;
    if (!list.length) return 0;
    const hooks = await tx<HookRow[]>`select * from webhooks where active and archived_at is null`;
    for (const e of list.toSorted((a, b) => a.id - b.id)) {
      for (const h of hooks.filter((x) => waits(x, e))) {
        // Одно неудачное событие не должно остановить остальные.
        await savepoint(tx, async (sp) => {
          const data = await build(sp, h, e);
          if (data) await sp`insert into webhook_deliveries (hook_id, event, body) values (${h.id}, ${e.event}, ${JSON.stringify({ type: e.event, timestamp: e.at.toISOString(), data })})`;
        }).catch((x) => console.error(tr('Веб-хук {id}, событие {event}:', { id: h.id, event: e.event }), x));
      }
    }
    return list.length;
  })) as number;
}

// ——— Отправка ———

/** Паузы между попытками в секундах, вместе около суток. */
export const PAUSES = [5, 60, 300, 1800, 7200, 18_000, 28_800, 28_800];
const AT_ONCE = 16;
/** Один медленный получатель не занимает всё. */
const PER_HOOK = 2;
const DAY = 86_400_000;

async function stop(db: Db, h: HookRow, reason: string): Promise<void> {
  const off = await db`update webhooks set active = false, stopped = ${reason} where id = ${h.id} and active returning 1`;
  if (!off.length) return;
  await db`update webhook_deliveries set state = 'failed', error = ${tr('Веб-хук выключен')} where hook_id = ${h.id} and state = 'waiting'`;
  const people = await db<{ id: string }[]>`select u.id from users u where u.status = 'active' and u.kind = 'person' and (u.id = ${h.created_by} or exists (select 1 from user_roles ur join roles r on r.id = ur.role_id where ur.user_id = u.id and r.is_admin))`;
  await notify(db, people.map((p) => p.id), phrase('Веб-хук «{name}» выключен. {reason}', { name: h.name, reason }), '/settings/api/hooks', 'error');
}

/** Прежние секреты, которые ещё подходят. Их может быть несколько: пробела внутри секрета не бывает. */
export const oldSecrets = (h: HookRow): string[] => (h.old_secret && h.old_until && h.old_until > new Date() && readable(h.old_secret) ? openSecret(h.old_secret).split(' ') : []);

async function deliver(sql: Sql, id: string): Promise<void> {
  const [d] = await sql<{ id: string; hook_id: string; body: string; attempts: number }[]>`with x as (select id from webhook_deliveries where id = ${id} and state = 'waiting' and next_at <= now() for update skip locked)
    update webhook_deliveries d set state = 'sending', attempts = attempts + 1, next_at = now() + interval '1 minute' from x where d.id = x.id returning d.id, d.hook_id, d.body, d.attempts`;
  if (!d) return;
  const [h] = await sql<HookRow[]>`select * from webhooks where id = ${d.hook_id}`;
  let status: number | null = null;
  let error: string | null = null;
  let wait = 0;
  try {
    const at = Math.floor(Date.now() / 1000);
    const secrets = [openSecret(h.secret), ...oldSecrets(h)];
    const msg = messageId(d.id);
    const r = await outside(sql, { kind: 'hook', to: h.url, title: h.name, body: d.body }, () => sendHttp({
      method: 'POST', url: h.url, body: d.body,
      headers: { 'content-type': 'application/json; charset=utf-8', 'user-agent': 'CRM-Webhooks/1', 'webhook-id': msg, 'webhook-timestamp': String(at), 'webhook-signature': secrets.map((s) => sign(s, msg, at, d.body)).join(' ') },
    }), fakeAnswer);
    status = r.status;
    if (r.retryAfter) wait = Math.max(0, Math.min(86_400, /^\d+$/.test(r.retryAfter) ? Number(r.retryAfter) : (Date.parse(r.retryAfter) - Date.now()) / 1000 || 0));
    if (status >= 300 && status < 400) error = tr('Получатель перенаправляет на другой адрес. Укажите конечный адрес');
    else if (status < 200 || status >= 400) error = [tr('Получатель ответил ошибкой {status}', { status: String(status) }), r.text.replace(/\s+/g, ' ').trim().slice(0, 300)].filter(Boolean).join(': ');
  } catch (e) {
    if (!(e instanceof AppError)) console.error(tr('Веб-хук:'), (e as Error).name);
    error = e instanceof AppError ? tr(e.message) : tr('Не удалось отправить запрос');
  }
  await sql.begin(async (tx) => {
    if (!error) {
      await tx`update webhook_deliveries set state = 'ok', status = ${status}, error = null, sent_at = now() where id = ${id}`;
      await tx`update webhooks set fails = 0, failing_since = null, rest_until = null, last_ok_at = now() where id = ${h.id}`;
      return;
    }
    // Небольшой разброс, чтобы повторы не приходили получателю все в одну секунду.
    const pause = PAUSES[d.attempts - 1] === undefined ? null : Math.max(wait, PAUSES[d.attempts - 1] * (0.9 + Math.random() * 0.2));
    await tx`update webhook_deliveries set state = ${pause === null ? 'failed' : 'waiting'}, status = ${status}, error = ${error}, sent_at = now(), next_at = now() + make_interval(secs => ${pause ?? 0}) where id = ${id}`;
    // Молчит, перегружен или просит подождать: остальные события ему тоже придержим, пробуя изредка.
    const down = status === null || status >= 500 || status === 429;
    const [now] = await tx<HookRow[]>`update webhooks set fails = fails + 1, failing_since = coalesce(failing_since, now()),
      rest_until = ${down ? tx`now() + make_interval(secs => greatest(${wait}::float8, least(300, 2 ^ least(fails, 9))))` : tx`rest_until`} where id = ${h.id} returning *`;
    if (status === 410) await stop(tx, now, tr('Получатель ответил, что больше не ждёт событий (410)'));
    else if (now.failing_since && Date.now() - now.failing_since.getTime() > DAY) await stop(tx, now, tr('Получатель не отвечает больше суток. Проверьте адрес и включите веб-хук снова'));
  });
}

const busy = new Map<string, Promise<void>>();
let gathering: Promise<void> | null = null;
let cleaned = 0;
let stopping = false;
/** Ждёт начатое: нужно тестам. */
export const hooksIdle = async (): Promise<void> => {
  await gathering;
  while (busy.size || pumping) await Promise.all([pumping, ...busy.values()]);
};
/** Остановка сервера: начатое заканчивается, новое не берётся. */
export const closeHooks = async (): Promise<void> => {
  stopping = true;
  await hooksIdle();
};

let pumping: Promise<void> | null = null;
/** Берёт то, что пора отправить. Место освободилось: сразу берёт следующее, не дожидаясь новой секунды. */
function pump(sql: Sql): Promise<void> {
  if (stopping) return Promise.resolve();
  return (pumping ??= start(sql).catch((e) => console.error(tr('Очередь веб-хуков:'), e)).finally(() => (pumping = null)));
}
/** Начинает работу и сразу отпускает общую очередь событий. */
export async function hooksTick(sql: Sql): Promise<void> {
  stopping = false;
  gathering ??= (async () => {
    while ((await gather(sql)) === 200);
  })().then(() => void pump(sql), (e) => console.error(tr('События веб-хуков:'), e)).finally(() => (gathering = null));
  if (Date.now() - cleaned > 3_600_000) {
    cleaned = Date.now();
    await sql`delete from webhook_deliveries where id in (select id from webhook_deliveries where created_at < now() - make_interval(days => ${(await loadRules(sql)).keep.hooks}) limit 5000)`;
  }
  // Сервер остановился посреди отправки. Повторить безопасно: webhook-id у повтора тот же.
  await sql`update webhook_deliveries set state = 'waiting' where state = 'sending' and next_at < now() and id <> all(${[...busy.keys()]}::uuid[])`;
  void pump(sql);
}
async function start(sql: Sql): Promise<void> {
  const room = AT_ONCE - busy.size;
  if (room <= 0) return;
  const due = await sql<{ id: string }[]>`select d.id from webhooks h
      cross join lateral (select count(*) as n from webhook_deliveries where hook_id = h.id and state = 'sending') s
      cross join lateral (select id, next_at from webhook_deliveries where hook_id = h.id and state = 'waiting' and next_at <= now() order by next_at limit greatest(0, (case when h.fails > 0 then 1 else ${PER_HOOK} end) - s.n)) d
    where h.active and h.archived_at is null and (h.rest_until is null or h.rest_until <= now()) order by d.next_at limit ${room}`;
  for (const { id } of due) {
    if (busy.has(id)) continue;
    const work = deliver(sql, id).catch((e) => console.error(tr('Веб-хук:'), e)).finally(() => {
      busy.delete(id);
      void pump(sql);
    });
    busy.set(id, work);
  }
}
