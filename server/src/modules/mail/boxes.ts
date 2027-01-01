// Ящики: кто с каким работает, чьи письма видит и с какого писать.
import type { MailboxView, MailSender, MailServer, MailSettings } from '@crm/shared/mail';
import type { Json, RowData } from '@crm/shared/fields';
import { phrase, tr } from '@crm/shared/i18n';
import type { Access as Rights } from '@crm/shared/rights';
import { chooseDoor, keepsDoors, opensTo, tellAdmins, writerOf } from '../../core/accounts.ts';
import { bad, missing, nowhere } from '../../core/errors.ts';
import { openSecret } from '../../core/security.ts';
import type { Db } from '../../db.ts';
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

// Кому открыт ящик, решает общий код подключений: там же права номеров и аккаунтов других каналов.
keepsDoors('mail', 'mailboxes');

/** Значения client.*, которые есть только у письма. */
export async function letterValues(db: Db, account: string, meta: Record<string, Json>): Promise<RowData> {
  const [b] = await db<{ address: string }[]>`select address from mailboxes where id::text = ${account}`;
  return { subject: mailOf(meta).subject ?? '', ...(b ? { box: b.address } : {}) };
}

// ——— С какого писать ———

/** Все ящики, а mine: можно ли этому человеку писать с ящика. */
export async function sendersFor(db: Db, a: Rights): Promise<(MailSender & { mine: boolean })[]> {
  const list = await db<Mailbox[]>`select * from mailboxes where archived_at is null order by created_at`;
  return list.map((b) => ({ id: b.id, name: b.name, address: b.address, reads: !!b.imap, mine: opensTo(b, a) }));
}
/**
 * Ящик, если его не выбрали: сначала отданный роли или команде пишущего, потом открытый всем, потом тот, с которого пишет сама система.
 * У процесса нет роли, поэтому он смотрит только на команду заявки.
 */
export async function pickBox(db: Db, o: { userId?: string | null; teamId?: string | null }): Promise<Mailbox> {
  const list = await db<Mailbox[]>`select * from mailboxes where archived_at is null and secret is not null order by created_at`;
  const { systemBoxId } = await loadMail(db);
  const found = chooseDoor(list, await writerOf(db, o), systemBoxId);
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

/** Ящик сломался: администраторы узнают один раз, а не на каждом письме. */
export async function boxFailed(db: Db, b: Pick<Mailbox, 'id' | 'name'>, text: string): Promise<void> {
  const [fresh] = await db`update mailboxes set status = 'error', error = ${text} where id = ${b.id} and status <> 'error' returning 1 as ok`;
  if (!fresh) return void (await db`update mailboxes set error = ${text} where id = ${b.id}`);
  await tellAdmins(db, phrase('Почтовый ящик «{name}» не работает. {error}', { name: b.name, error: text }), '/settings/mail');
}
