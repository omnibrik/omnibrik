// Подключения каналов: номера и аккаунты компании. Кому открыты, через какое писать и что делать, когда подключение не работает.
// Новый канал своей таблицы не заводит: его подключения лежат в channel_accounts. Почта держит свою, но кому что открыто, у всех решает этот файл.
import { phrase, recall, told, type Phrase } from '@crm/shared/i18n';
import { isAdmin, reachOf, upOf, type Access } from '@crm/shared/rights';
import type { AccountRules } from '@crm/shared/talk';
import type { Db, Fragment } from '../db.ts';
import { missing } from './errors.ts';
import { emit, notify } from './events.ts';
import { openSecret, readable } from './security.ts';

// ——— Кому открыто ———

export interface Door {
  role_ids: string[];
  team_ids: string[];
}
/** Оба списка пустые: открыто всем, у кого есть «Входящие». */
export const isOpen = (d: Door): boolean => !d.role_ids.length && !d.team_ids.length;
export const isClosed = (d: Door): boolean => !isOpen(d);
const sameSet = (a: string[], b: string[]): boolean => new Set(a).size === new Set(b).size && a.every((x) => b.includes(x));
export const sameDoor = (a: Door, b: Door): boolean => sameSet(a.role_ids, b.role_ids) && sameSet(a.team_ids, b.team_ids);
/** Открыто всем или отдано роли либо команде этого человека. Руководителю видно и то, что отдали его командам. */
export const opensTo = (d: Door, a: Access): boolean => {
  const teams = [...upOf(a), ...reachOf(a)];
  return isAdmin(a) || isOpen(d) || a.roles.some((r) => d.role_ids.includes(r.roleId)) || d.team_ids.some((t) => teams.includes(t));
};

const tables = new Map<string, string>();
/** Канал держит подключения в своей таблице. В ней нужны колонки id (он же contacts.account), role_ids и team_ids. */
export const keepsDoors = (channel: string, table: string): void => void tables.set(channel, table);
const named = new Map<string, string>();
/** У канала несколько ботов в своей таблице, но без прав на каждого: нужны колонки id (он же contacts.account) и name. */
export const keepsNames = (channel: string, table: string): void => void named.set(channel, table);
/** Наши номера, ящики и боты, открытые этому человеку, вместе с отключёнными: переписка через них осталась. */
export async function openAccounts(db: Db, a: Access): Promise<{ channel: string; account: string; name: string }[]> {
  let all = db`select channel, account, name, role_ids, team_ids from channel_accounts` as unknown as Fragment;
  for (const [channel, table] of tables) all = db`${all} union all select ${channel}::text, id::text, name, role_ids, team_ids from ${db(table)}` as unknown as Fragment;
  for (const [channel, table] of named) all = db`${all} union all select ${channel}::text, id::text, name, '{}'::uuid[], '{}'::uuid[] from ${db(table)}` as unknown as Fragment;
  const list = await db<(Door & { channel: string; account: string; name: string })[]>`select * from (${all}) x order by name`;
  return list.filter((x) => opensTo(x, a)).map(({ channel, account, name }) => ({ channel, account, name }));
}
/** Права всех подключений разом. Условие в объекте: сам по себе await выполнил бы его как запрос. */
function doors(db: Db): { all: Fragment } {
  let all = db`select channel, account, role_ids, team_ids from channel_accounts` as unknown as Fragment;
  for (const [channel, table] of tables) all = db`${all} union all select ${channel}::text, id::text, role_ids, team_ids from ${db(table)}` as unknown as Fragment;
  return { all };
}
/** Условие для списка диалогов (таблица d): переписки чужого подключения не видно. Диалог, который ведёт сам сотрудник, открыт всегда. */
export function doorSql(db: Db, a: Access): { where: Fragment } {
  if (isAdmin(a)) return { where: db`true` as unknown as Fragment };
  const roles = a.roles.map((r) => r.roleId).filter(Boolean);
  const teams = [...upOf(a), ...reachOf(a)];
  return {
    where: db`(d.assignee_id = ${a.userId} or not exists (select 1 from contacts mc join (${doors(db).all}) x on x.channel = mc.channel and x.account = mc.account where mc.dialog_id = d.id
      and (x.role_ids <> '{}' or x.team_ids <> '{}') and not (x.role_ids && ${roles}::uuid[] or x.team_ids && ${teams}::uuid[])))` as unknown as Fragment,
  };
}
async function doorOf(db: Db, channel: string, account: string): Promise<Door | null> {
  const own = tables.get(channel);
  const [d] = own ? await db<Door[]>`select role_ids, team_ids from ${db(own)} where id::text = ${account}` : await db<Door[]>`select role_ids, team_ids from channel_accounts where channel = ${channel} and account = ${account}`;
  return d ?? null;
}
/** Открыто не всем: такая переписка сама ни с чем не сводится, иначе её увидели бы посторонние. */
export async function isShut(db: Db, channel: string, account: string): Promise<boolean> {
  const d = await doorOf(db, channel, account);
  return !!d && isClosed(d);
}
/** Кому можно отдать диалог этого подключения и о нём сообщить. null: открыто всем. */
export async function doorPeople(db: Db, channel: string, account: string): Promise<Set<string> | null> {
  const d = await doorOf(db, channel, account);
  if (!d || isOpen(d)) return null;
  const list = await db<{ id: string }[]>`with recursive inside as (select id, lead_id from teams where id = any(${d.team_ids}::uuid[]) union select t.id, t.lead_id from teams t join inside i on t.parent_id = i.id)
    select u.id from users u where u.status = 'active' and (u.team_id in (select id from inside) or u.id in (select lead_id from inside) or exists (select 1 from user_roles r where r.user_id = u.id and r.role_id = any(${d.role_ids}::uuid[])))`;
  return new Set(list.map((u) => u.id));
}
/**
 * Роли и команды, в которых переписку кто-то увидит: у самой роли есть «Входящие» либо они есть у человека по другой его роли. Администраторы не в счёт: они видят всё.
 * Отданное команде видят и те, кто в командах под ней, а руководителю видно и то, что отдали командам под ним: как в opensTo.
 */
export async function inboxReaders(db: Db): Promise<string[]> {
  const list = await db<{ id: string }[]>`with recursive
    open as (select g.role_id as id from grants g join roles r on r.id = g.role_id where g.object = 'inbox' and g.rights ->> 'scope' <> 'none' and not r.is_admin),
    people as (select u.id, u.team_id from users u where u.status = 'active' and exists (select 1 from user_roles ur where ur.user_id = u.id and ur.role_id in (select id from open))),
    above as (select id, parent_id from teams where id in (select team_id from people) union select t.id, t.parent_id from teams t join above a on t.id = a.parent_id),
    under as (select id from teams where lead_id in (select id from people) and archived_at is null union select t.id from teams t join under u on t.parent_id = u.id where t.archived_at is null)
    select id from open union select ur.role_id from user_roles ur join people p on p.id = ur.user_id join roles r on r.id = ur.role_id where not r.is_admin union select id from above union select id from under`;
  return list.map((x) => x.id);
}

// ——— С какого писать ———

interface Writer {
  roles: string[];
  /** Команда и все, в которые она входит. */
  teams: string[];
}
/** У процесса нет роли, поэтому он смотрит только на команду заявки. */
export async function writerOf(db: Db, o: { userId?: string | null; teamId?: string | null }): Promise<Writer> {
  const roles = o.userId ? (await db<{ role_id: string }[]>`select role_id from user_roles where user_id = ${o.userId}`).map((r) => r.role_id) : [];
  const [team] = o.userId && !o.teamId ? await db<{ team_id: string | null }[]>`select team_id from users where id = ${o.userId}` : [];
  const teams = (await db<{ id: string }[]>`with recursive above as (select id, parent_id from teams where id = ${o.teamId ?? team?.team_id ?? null} union select t.id, t.parent_id from teams t join above on t.id = above.parent_id) select id from above`).map((t) => t.id);
  return { roles, teams };
}
/** Сначала отданное команде или роли пишущего, потом открытое всем, а среди них то, что назвали предпочтительным. */
export const chooseDoor = <T extends Door & { id: string }>(list: T[], w: Writer, prefer: string | null = null): T | undefined =>
  list.find((d) => d.team_ids.some((t) => w.teams.includes(t))) ?? list.find((d) => d.role_ids.some((r) => w.roles.includes(r))) ?? list.find((d) => isOpen(d) && d.id === prefer) ?? list.find(isOpen);

// ——— Подключения в общей таблице ———

export interface Account extends Door {
  id: string;
  channel: string;
  /** То же, что contacts.account и Outgoing.account. */
  account: string;
  name: string;
  data: Record<string, string>;
  secret: Buffer | null;
  first: boolean;
  first_daily: number;
  robots: boolean;
  per_minute: number;
  reads: AccountRules['reads'];
  status: 'new' | 'ok' | 'error';
  error: string | null;
  /** error до перевода. */
  why: Phrase | null;
  /** К какому полю или шагу мастера это относится. */
  error_at: string | null;
  checked_at: Date | null;
  paused_at: Date | null;
  paused_why: Phrase | null;
  archived_at: Date | null;
}
/** Вместе с отключёнными. null: такого подключения не заводили. */
export async function findAccount(db: Db, channel: string, account: string): Promise<Account | null> {
  const [a] = await db<Account[]>`select * from channel_accounts where channel = ${channel} and account = ${account}`;
  return a ?? null;
}
export async function loadAccount(db: Db, id: string, lock = false): Promise<Account> {
  const [a] = await db<Account[]>`select * from channel_accounts where id = ${id} and archived_at is null ${lock ? db`for update` : db``}`;
  if (!a) throw missing('Такого подключения больше нет');
  return a;
}
/** Ключи записаны, но прочитать их нечем: копию восстановили с другим файлом secret.key. Помогут только ключи, вписанные заново. */
export const lostKeys = (a: Pick<Account, 'secret'>): boolean => !!a.secret && !readable(a.secret);
/** Ключи подключения. Отдавать их можно только самому сервису: ни в ответ, ни в журнал, ни в текст ошибки. То, что не прочитать, считается невписанным. */
export const secretsOf = (a: Pick<Account, 'secret'>): Record<string, string> => (a.secret && readable(a.secret) ? (JSON.parse(openSecret(a.secret)) as Record<string, string>) : {});

/** Тот же аккаунт подключили заново, и узнали об этом уже при проверке: переписка прежнего, отключённого подключения переходит к новому. Кому открыть подключение, выбирали до этого, не зная о ней. */
export async function takeOver(tx: Db, into: Account, from: Account): Promise<void> {
  await tx`update contacts c set account = ${into.account} where channel = ${from.channel} and account = ${from.account} and not exists (select 1 from contacts x where x.channel = c.channel and x.account = ${into.account} and x.address = c.address)`;
  // Прежняя переписка была открыта не всем: новое подключение само её никому другому не открывает, даже если в нём выбрали других. Открыть её может только человек, глядя на подключение.
  if (isClosed(from)) await tx`update channel_accounts set role_ids = ${from.role_ids}, team_ids = ${from.team_ids} where id = ${into.id}`;
  if (!(await tx`select 1 from contacts where channel = ${from.channel} and account = ${from.account} limit 1`).length) await tx`delete from channel_accounts where id = ${from.id} and archived_at is not null`;
}

/** Свободное название: у подключений они не повторяются. */
export async function freeName(tx: Db, wanted: string): Promise<string> {
  const base = wanted.trim().slice(0, 70);
  for (let n = 1; ; n++) {
    const name = n === 1 ? base : `${base} ${n}`;
    if (!(await tx`select 1 from channel_accounts where archived_at is null and lower(name) = lower(${name})`).length) return name;
  }
}
/** Подключение модуля известно только по переписке. Запись появляется, когда для него впервые нужно что-то запомнить. */
export async function ensureAccount(tx: Db, channel: string, account: string, name: string): Promise<Account> {
  await tx`select pg_advisory_xact_lock(hashtextextended('channel_accounts', 1010))`;
  const old = await findAccount(tx, channel, account);
  if (old) return old;
  const [made] = await tx<Account[]>`insert into channel_accounts (channel, account, name, status) values (${channel}, ${account}, ${await freeName(tx, name)}, 'ok') returning *`;
  return made;
}

// ——— Работает ли ———

const PAGE = '/settings/channels';
/** Не чаще одного непрочитанного уведомления об одном и том же. */
export async function tellAdmins(db: Db, text: Phrase, link = PAGE): Promise<void> {
  const admins = await db<{ id: string }[]>`select distinct u.id from users u join user_roles ur on ur.user_id = u.id join roles r on r.id = ur.role_id where r.is_admin and u.status = 'active' and u.kind = 'person'
    and not exists (select 1 from notifications n where n.user_id = u.id and n.link = ${link} and n.read_at is null and n.phrase = ${db.json(text as never)})`;
  await notify(db, admins.map((u) => u.id), text, link, 'error');
}
export const accountsChanged = (db: Db) => emit(db, 'push', { userIds: 'all', topic: 'channels' });
/** Канал зовёт, когда связь с сервисом есть. */
export async function accountWorks(db: Db, a: Pick<Account, 'id'>): Promise<void> {
  const [fresh] = await db`update channel_accounts set status = 'ok', error = null, checked_at = now() where id = ${a.id} and (status <> 'ok' or checked_at is null) returning 1 as ok`;
  if (fresh) await accountsChanged(db);
}
/** Подключение сломалось: администраторы узнают один раз, а не на каждом сообщении. text: простыми словами и без ключей. at: какое поле или шаг мастера исправлять. */
export async function accountFailed(db: Db, a: Pick<Account, 'id' | 'name'>, text: string, at: string | null = null): Promise<void> {
  const said = recall(text);
  const why: Phrase = typeof said === 'string' ? { text: said } : said;
  const [fresh] = await db`update channel_accounts set status = 'error', error = ${text}, why = ${db.json(why as never)}, error_at = ${at}, checked_at = now() where id = ${a.id} and status <> 'error' returning 1 as ok`;
  if (!fresh) return void (await db`update channel_accounts set error = ${text}, why = ${db.json(why as never)}, error_at = ${at} where id = ${a.id}`);
  await tellAdmins(db, phrase('Подключение «{name}» не работает. {error}', { name: a.name, error: why }));
  await accountsChanged(db);
}
/** Останавливает отправку. Сообщения остаются в очереди, приём продолжается. Снимает паузу только человек. */
export async function pauseAccount(db: Db, a: Pick<Account, 'id' | 'name'>, why: Phrase, tell = true): Promise<void> {
  const [fresh] = await db`update channel_accounts set paused_at = now(), paused_why = ${db.json(why as never)} where id = ${a.id} and paused_at is null returning 1 as ok`;
  if (!fresh) return;
  if (tell) await tellAdmins(db, phrase('Отправка через «{name}» остановлена. {why}', { name: a.name, why }));
  await accountsChanged(db);
  await emit(db, 'push', { userIds: 'all', topic: 'inbox' });
}
/** Человек проверил и снова разрешил отправку. То, что ждало, уходит сразу. */
export async function resumeAccount(db: Db, a: Pick<Account, 'id' | 'channel' | 'account'>): Promise<void> {
  await db`update channel_accounts set paused_at = null, paused_why = null where id = ${a.id}`;
  await wakeQueue(db, a);
  await accountsChanged(db);
  await emit(db, 'push', { userIds: 'all', topic: 'inbox' });
}
/** Причина ожидания пропала: очередь подключения проверяется сейчас, а не через положенную паузу. */
export async function wakeQueue(db: Db, a: Pick<Account, 'channel' | 'account'>): Promise<void> {
  const mine = db`select id from contacts where channel = ${a.channel} and account = ${a.account}`;
  await db`update client_messages set next_at = now(), error = null where status = 'queued' and contact_id in (${mine})`;
  await db`update client_acts set next_at = now(), error = null where status = 'queued' and contact_id in (${mine})`;
}
export const pausedText = (a: Pick<Account, 'paused_at' | 'paused_why'>): string | null => (a.paused_at ? told(a.paused_why ?? '') : null);
