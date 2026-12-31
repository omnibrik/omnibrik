// Ящики: кто с каким работает, чьи письма видит и с какого писать.
import type { MailboxView, MailSender, MailServer, MailSettings } from '@crm/shared/mail';
import type { Json, RowData } from '@crm/shared/fields';
import { phrase, tr, type Phrase } from '@crm/shared/i18n';
import { isAdmin, reachOf, upOf, type Access as Rights } from '@crm/shared/rights';
import { bad, missing, nowhere } from '../../core/errors.ts';
import { notify } from '../../core/events.ts';
import { openSecret } from '../../core/security.ts';
import type { Db, Fragment } from '../../db.ts';
import { mailOf } from './meta.ts';
import type { Access } from './net.ts';

export interface Mailbox {
  id: string;
  name: string;
  address: string;
  sender: string;
  login: string;
  secret: Buffer | null;
  smtp: MailServer;
  imap: MailServer | null;
  checker: string;
  role_ids: string[];
  team_ids: string[];
  hourly: number;
  status: MailboxView['status'];
  error: string | null;
  checked_at: Date | null;
  uid_validity: string | null;
  last_uid: number | null;
  read_at: Date | null;
  fails: number;
  archived_at: Date | null;
}

export async function loadBox(db: Db, id: string, lock = false): Promise<Mailbox> {
  const [b] = await db<Mailbox[]>`select * from mailboxes where id = ${id} and archived_at is null ${lock ? db`for update` : db``}`;
  if (!b) throw missing('Такого почтового ящика больше нет');
  return b;
}
export function accessOf(b: Mailbox): Access {
  if (!b.secret) throw bad(tr('Ящику «{name}» ещё не вписали пароль', { name: b.name }));
  return { address: b.address, login: b.login, password: openSecret(b.secret) };
}

export async function loadMail(db: Db): Promise<MailSettings> {
  const [s] = await db<{ value: Partial<MailSettings> }[]>`select value from settings where key = 'mail'`;
  return { systemBoxId: null, details: false, ...s?.value };
}
/** Ящик для кодов входа и уведомлений. null: не выбран или не готов. */
export async function systemBox(db: Db): Promise<Mailbox | null> {
  const { systemBoxId } = await loadMail(db);
  const [b] = systemBoxId ? await db<Mailbox[]>`select * from mailboxes where id = ${systemBoxId} and archived_at is null and secret is not null` : [];
  return b ?? null;
}

// ——— Кому открыт ———

const isOpen = (b: Pick<Mailbox, 'role_ids' | 'team_ids'>) => !b.role_ids.length && !b.team_ids.length;
export const isClosed = (b: Pick<Mailbox, 'role_ids' | 'team_ids'>): boolean => !isOpen(b);
/** Ящик открыт всем или отдан роли либо команде этого человека. Руководителю видны и ящики его команд. */
const mine = (b: Pick<Mailbox, 'role_ids' | 'team_ids'>, a: Rights): boolean => {
  const teams = [...upOf(a), ...reachOf(a)];
  return isAdmin(a) || isOpen(b) || a.roles.some((r) => b.role_ids.includes(r.roleId)) || b.team_ids.some((t) => teams.includes(t));
};
/** Условие для списка диалогов: писем чужого ящика не видно. Диалог, который ведёт сам сотрудник, открыт всегда. */
export function boxSql(db: Db, a: Rights): { where: Fragment } {
  if (isAdmin(a)) return { where: db`true` as unknown as Fragment };
  const roles = a.roles.map((r) => r.roleId).filter(Boolean);
  const teams = [...upOf(a), ...reachOf(a)];
  return {
    where: db`(d.assignee_id = ${a.userId} or not exists (select 1 from contacts mc join mailboxes mb on mb.id::text = mc.account where mc.dialog_id = d.id and mc.channel = 'mail'
      and (mb.role_ids <> '{}' or mb.team_ids <> '{}') and not (mb.role_ids && ${roles}::uuid[] or mb.team_ids && ${teams}::uuid[])))` as unknown as Fragment,
  };
}
/** Кому можно отдать письмо из этого ящика и о нём сообщить. null: ящик открыт всем. */
export async function boxPeople(db: Db, account: string): Promise<Set<string> | null> {
  const [b] = await db<Pick<Mailbox, 'role_ids' | 'team_ids'>[]>`select role_ids, team_ids from mailboxes where id::text = ${account}`;
  if (!b || isOpen(b)) return null;
  const list = await db<{ id: string }[]>`with recursive inside as (select id, lead_id from teams where id = any(${b.team_ids}::uuid[]) union select t.id, t.lead_id from teams t join inside i on t.parent_id = i.id)
    select u.id from users u where u.status = 'active' and (u.team_id in (select id from inside) or u.id in (select lead_id from inside) or exists (select 1 from user_roles r where r.user_id = u.id and r.role_id = any(${b.role_ids}::uuid[])))`;
  return new Set(list.map((u) => u.id));
}

/** Значения client.*, которые есть только у письма. */
export async function letterValues(db: Db, account: string, meta: Record<string, Json>): Promise<RowData> {
  const [b] = await db<{ address: string }[]>`select address from mailboxes where id::text = ${account}`;
  return { subject: mailOf(meta).subject ?? '', ...(b ? { box: b.address } : {}) };
}

// ——— С какого писать ———

/** Все ящики, а mine: можно ли этому человеку писать с ящика. */
export async function sendersFor(db: Db, a: Rights): Promise<(MailSender & { mine: boolean })[]> {
  const list = await db<Mailbox[]>`select * from mailboxes where archived_at is null order by created_at`;
  return list.map((b) => ({ id: b.id, name: b.name, address: b.address, reads: !!b.imap, mine: mine(b, a) }));
}
/**
 * Ящик, если его не выбрали: сначала отданный роли или команде пишущего, потом открытый всем, потом тот, с которого пишет сама система.
 * У процесса нет роли, поэтому он смотрит только на команду заявки.
 */
export async function pickBox(db: Db, o: { userId?: string | null; teamId?: string | null }): Promise<Mailbox> {
  const list = await db<Mailbox[]>`select * from mailboxes where archived_at is null and secret is not null order by created_at`;
  const roles = o.userId ? (await db<{ role_id: string }[]>`select role_id from user_roles where user_id = ${o.userId}`).map((r) => r.role_id) : [];
  const [team] = o.userId && !o.teamId ? await db<{ team_id: string | null }[]>`select team_id from users where id = ${o.userId}` : [];
  const up = (await db<{ id: string }[]>`with recursive above as (select id, parent_id from teams where id = ${o.teamId ?? team?.team_id ?? null} union select t.id, t.parent_id from teams t join above on t.id = above.parent_id) select id from above`).map((t) => t.id);
  const { systemBoxId } = await loadMail(db);
  const found = list.find((b) => b.team_ids.some((t) => up.includes(t))) ?? list.find((b) => b.role_ids.some((r) => roles.includes(r)))
    ?? list.find((b) => isOpen(b) && b.id === systemBoxId) ?? list.find(isOpen);
  if (!found) throw nowhere(list.length ? 'Ни один почтовый ящик вам не открыт. Доступ даёт администратор в «Настройках», «Почта»' : 'Почта ещё не подключена. Ящик добавляет администратор в «Настройках», «Почта»');
  return found;
}

export async function listBoxes(db: Db): Promise<MailboxView[]> {
  const list = await db<(Mailbox & { sent: number })[]>`select b.*, (select count(*) from mail_sent s where s.mailbox_id = b.id and s.at > now() - interval '1 hour') as sent from mailboxes b where b.archived_at is null order by b.created_at`;
  return list.map((b) => ({
    id: b.id, name: b.name, address: b.address, sender: b.sender, login: b.login, hasPassword: !!b.secret, smtp: b.smtp, imap: b.imap, checker: b.checker, roleIds: b.role_ids, teamIds: b.team_ids, hourly: b.hourly,
    status: b.status, error: b.error, checkedAt: b.checked_at?.toISOString() ?? null, readAt: b.read_at?.toISOString() ?? null, sentHour: b.sent,
  }));
}

/** Не чаще одного непрочитанного уведомления об одном и том же. */
export async function tellAdmins(db: Db, text: Phrase): Promise<void> {
  const admins = await db<{ id: string }[]>`select distinct u.id from users u join user_roles ur on ur.user_id = u.id join roles r on r.id = ur.role_id where r.is_admin and u.status = 'active' and u.kind = 'person'
    and not exists (select 1 from notifications n where n.user_id = u.id and n.link = '/settings/mail' and n.read_at is null and n.phrase = ${db.json(text as never)})`;
  await notify(db, admins.map((u) => u.id), text, '/settings/mail', 'error');
}
/** Ящик сломался: администраторы узнают один раз, а не на каждом письме. */
export async function boxFailed(db: Db, b: Pick<Mailbox, 'id' | 'name'>, text: string): Promise<void> {
  const [fresh] = await db`update mailboxes set status = 'error', error = ${text} where id = ${b.id} and status <> 'error' returning 1 as ok`;
  if (!fresh) return void (await db`update mailboxes set error = ${text} where id = ${b.id}`);
  await tellAdmins(db, phrase('Почтовый ящик «{name}» не работает. {error}', { name: b.name, error: text }));
}
