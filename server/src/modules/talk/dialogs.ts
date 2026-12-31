// Диалоги с клиентами: кто какие видит и что в них показать.
import { veiled } from '@crm/shared/choose';
import { isEmpty, type FieldDef, type RowData } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import type { MailMark } from '@crm/shared/mail';
import type { PhoneRule } from '@crm/shared/phones';
import { emptyDef, textRefs } from '@crm/shared/process';
import { inboxScope, reachOf, upOf } from '@crm/shared/rights';
import { type ClientMessage, type ClientRow, type ContactView, type DialogCard, type InboxSettings } from '@crm/shared/talk';
import type { SessionUser } from '../../core/access.ts';
import { findRows, firstChannels, getChannel, loadInbox, plainAddress, type Channel } from '../../core/channels.ts';
import { bad, forbidden, missing } from '../../core/errors.ts';
import { loadPhoneRule } from '../../core/phones.ts';
import type { Db, Fragment } from '../../db.ts';
import { labelsFor, openBase, openRow, pick, titleOf } from '../bases/common.ts';
import { fileSeers } from '../bases/files.ts';
import type { AddressCover } from '../guard/address.ts';
import { boxSql } from '../mail/boxes.ts';
import { requestSight } from '../engine/read.ts';
import { loadWorkdays } from '../engine/time.ts';
import { Values } from '../engine/values.ts';
import { filesOf } from './discuss.ts';

export const PAGE = 60;

/**
 * Какие диалоги открыты сотруднику. own: свои и ничьи, team: ещё и своей команды, all: все.
 * Ничей диалог, отданный команде, видит только она. Условие в объекте: сам по себе await выполнил бы его как запрос.
 */
export function dialogsSql(db: Db, u: SessionUser): { where: Fragment } {
  const scope = inboxScope(u.access);
  if (scope === 'none') return { where: db`false` as unknown as Fragment };
  // Почтовый ящик бывает открыт не всем, даже если «Входящие» человек видит целиком.
  const box = boxSql(db, u.access);
  if (scope === 'all') return box;
  const reach = scope === 'team' ? reachOf(u.access) : [];
  return {
    where: db`((d.assignee_id = ${u.id} or (d.assignee_id is null and (d.team_id is null or d.team_id = any(${upOf(u.access)}::uuid[])))
      or d.team_id = any(${reach}::uuid[]) or exists (select 1 from users x where x.id = d.assignee_id and x.team_id = any(${reach}::uuid[]))) and ${box.where})` as unknown as Fragment,
  };
}
/** Тема письма и отметки о нём. Остальное лежит в самом письме: GET /mail/letters/:id. */
const markOf = (m: { channel: string; meta: { mail?: Partial<MailMark> } }): { mail?: MailMark } => {
  const x = m.channel === 'mail' ? m.meta.mail : undefined;
  return x && (x.subject || x.full || x.doubt) ? { mail: { subject: x.subject ?? '', full: !!x.full, doubt: !!x.doubt } } : {};
};

export interface DialogRow {
  id: string;
  no: number;
  name: string;
  row_id: string | null;
  assignee_id: string | null;
  team_id: string | null;
  status: 'open' | 'closed';
  waiting_since: Date | null;
  last_at: Date;
  last_text: string;
  last_out: boolean;
}
export async function openDialog(db: Db, u: SessionUser, id: string, lock = false): Promise<DialogRow> {
  const [d] = await db<DialogRow[]>`select d.* from dialogs d where d.id = ${id} and ${dialogsSql(db, u).where} ${lock ? db`for update of d` : db``}`;
  if (!d) throw missing('Такого диалога нет, или его ведёт другой сотрудник');
  return d;
}
export const toCard = (d: DialogRow, channels: string[], cover: AddressCover): DialogCard => ({
  id: d.id, no: d.no, name: cover.name(d.name), channels, assigneeId: d.assignee_id, teamId: d.team_id, closed: d.status === 'closed', waitingSince: d.waiting_since?.toISOString() ?? null,
  lastAt: d.last_at.toISOString(), lastText: d.last_text, lastOut: d.last_out,
});

export async function contactsOf(db: Db, dialogId: string): Promise<ContactView[]> {
  const list = await db`select id, channel, address, name from contacts where dialog_id = ${dialogId} order by last_in_at desc nulls last, created_at`;
  return list.map((c) => ({ id: c.id, channel: c.channel, address: c.address, name: c.name, sends: !!getChannel(c.channel)?.send }));
}

/** requestId: только сообщения этой заявки. Остальная переписка с клиентом тому, кто видит лишь заявку, не открывается. */
export async function messagesOf(db: Db, dialogId: string, o: { requestId?: string; before?: string } = {}): Promise<{ messages: ClientMessage[]; more: boolean }> {
  const list = await db`select m.*, c.channel, q.incoming as quoted_in, q.text as quoted_text from client_messages m join contacts c on c.id = m.contact_id left join client_messages q on q.id = m.reply_to
    where m.dialog_id = ${dialogId} ${o.requestId ? db`and m.request_id = ${o.requestId}` : db``} ${o.before ? db`and (m.at, m.id) < (select at, id from client_messages where id = ${o.before})` : db``}
    order by m.at desc, m.id desc limit ${PAGE + 1}`;
  const page = list.slice(0, PAGE).reverse();
  const files = await filesOf(db, 'client_files', page.map((m) => m.id));
  return {
    more: list.length > PAGE,
    messages: page.map((m) => ({
      id: m.id, contactId: m.contact_id, channel: m.channel, incoming: m.incoming, kind: m.kind, text: m.text, files: (files.get(m.id) ?? []).filter((f) => f.id !== m.call?.recording), call: m.call, userId: m.user_id,
      requestId: m.request_id, replyTo: m.reply_to ? { id: m.reply_to, incoming: m.quoted_in, text: String(m.quoted_text).slice(0, 200) } : null, status: m.status, error: m.error, at: m.at.toISOString(), ...markOf(m as never),
    })),
  };
}

/** Строка клиента глазами сотрудника. Закрытая строка называется только номером. */
export async function rowOf(db: Db, u: SessionUser, rowId: string | null): Promise<ClientRow | null> {
  if (!rowId) return null;
  const [r] = await db`select no, base_id from rows where id = ${rowId} and deleted_at is null`;
  if (!r) return null;
  const s = await openRow(db, u, rowId, 'view').catch(() => null);
  if (!s) return { id: rowId, baseId: r.base_id, title: tr('№ {no}', { no: r.no }), fields: [], data: {}, labels: {} };
  return { id: rowId, baseId: r.base_id, title: titleOf(s, s.row), fields: veiled(s.fields), data: pick(s.row.data, s.fields), labels: await labelsFor(db, u, s.fields, [s.row.data]) };
}

/** Похожие строки, которые сотрудник и так видит. */
export async function similarRows(db: Db, u: SessionUser, contacts: ContactView[]): Promise<{ id: string; title: string }[]> {
  const settings = await loadInbox(db);
  const ids = new Set<string>();
  for (const c of contacts) {
    const kind = getChannel(c.channel)?.address;
    if (kind && kind !== 'id') for (const id of await findRows(db, settings, { [kind]: c.address })) ids.add(id);
  }
  const out: { id: string; title: string }[] = [];
  for (const id of ids) {
    const s = await openRow(db, u, id, 'view').catch(() => null);
    if (s) out.push({ id, title: titleOf(s, s.row) });
  }
  return out;
}

/** Чем заполнить новую строку клиента. null: база не выбрана или создавать строки нельзя. */
export async function newRow(db: Db, u: SessionUser, d: DialogRow, contacts: ContactView[]): Promise<{ baseId: string; data: RowData } | null> {
  const settings = await loadInbox(db);
  const s = settings.baseId ? await openBase(db, u, settings.baseId, 'create').catch(() => null) : null;
  if (!s) return null;
  const data: RowData = {};
  const put = (id: string | null, value: string | undefined) => {
    if (id && value && s.writable.has(id) && !(id in data)) data[id] = value;
  };
  const of = (kind: string) => contacts.find((c) => getChannel(c.channel)?.address === kind)?.address;
  put(settings.phoneField, of('phone'));
  put(settings.emailField, of('email'));
  put(settings.nickField, of('nick'));
  const title = s.fields.find((f) => f.id === s.base.titleField) ?? s.fields.find((f) => f.type === 'text');
  if (title?.type === 'text' || title?.type === 'long') put(title.id, d.name);
  return { baseId: s.base.id, data };
}

// ——— Заявка и её диалог ———

interface FirstAddress {
  channel: string;
  address: string;
  fieldId: string;
}
/** Куда можно написать первым по строке клиента. */
function firstAddresses(channels: Channel[], settings: Pick<InboxSettings, 'baseId' | 'phoneField' | 'emailField' | 'nickField'>, baseId: string, data: RowData, rule: PhoneRule | null): FirstAddress[] {
  if (baseId !== settings.baseId) return [];
  const fields = { phone: settings.phoneField, email: settings.emailField, nick: settings.nickField, id: null };
  return channels.flatMap((c) => {
    const fieldId = fields[c.address];
    const raw = fieldId ? data[fieldId] : undefined;
    return fieldId && !isEmpty(raw) ? [{ channel: c.id, address: plainAddress(c.address, String(raw), rule, true), fieldId }] : [];
  });
}
async function contactFields(db: Db, baseId: string): Promise<Pick<InboxSettings, 'baseId' | 'phoneField' | 'emailField' | 'nickField'>> {
  const fields = await db<{ id: string; type: string }[]>`select id, type from fields where base_id = ${baseId} and type in ('phone', 'email') and archived_at is null order by position, created_at`;
  const first = (type: string) => fields.find((f) => f.type === type)?.id ?? null;
  return { baseId, phoneField: first('phone'), emailField: first('email'), nickField: null };
}
/** Без сотрудника адрес ищет процесс, с сотрудником: экран, где он пишет клиенту сам. */
export async function firstFor(db: Db, rowId: string | null, u?: SessionUser): Promise<FirstAddress[]> {
  if (!rowId) return [];
  const [r] = await db<{ base_id: string; data: RowData }[]>`select base_id, data from rows where id = ${rowId} and deleted_at is null`;
  if (!r) return [];
  const settings = await loadInbox(db);
  // Процесс пишет и тому, кто записан не в базе клиентов, а в своей: подписчику, участнику рассылки. Адрес берётся из поля с почтой или телефоном.
  const place = u || r.base_id === settings.baseId ? settings : await contactFields(db, r.base_id);
  const list = firstAddresses(await firstChannels(db), place, r.base_id, r.data, await loadPhoneRule(db));
  if (!u || !list.length) return list;
  // Закрытое от сотрудника поле не показываем и писать на него не предлагаем. Если у телефона скрыта только часть, писать можно, а номера он не увидит.
  const s = await openRow(db, u, rowId, 'view').catch(() => null);
  return s ? list.filter((x) => s.fields.some((f) => f.id === x.fieldId)) : [];
}

/** Есть ли в этих диалогах кому отправить. Клиент мог только звонить, а написать в ответ на звонок нельзя. */
async function sendable(db: Db, ids: string[]): Promise<Set<string>> {
  const list = ids.length ? await db<{ dialog_id: string; channel: string }[]>`select dialog_id, channel from contacts where dialog_id = any(${ids}::uuid[])` : [];
  return new Set(list.filter((c) => getChannel(c.channel)?.send).map((c) => c.dialog_id));
}
interface Wanted {
  first?: { channel: string; address: string };
  userId?: string | null;
  requestId?: string | null;
  /** Диалог нужен, чтобы написать. Если в прежнем писать некуда, к нему добавляется адрес из строки. */
  send?: boolean;
}
/** Диалог клиента этой строки: прежний или новый по адресу из неё. null: писать некуда. */
export async function dialogForRow(tx: Db, rowId: string, o: Wanted): Promise<string | null> {
  const all = await tx<{ id: string }[]>`select id from dialogs where row_id = ${rowId} order by last_at desc`;
  const open = o.send ? await sendable(tx, all.map((d) => d.id)) : null;
  const known = open ? all.find((d) => open.has(d.id)) : all[0];
  if (known) return known.id;
  const list = await firstFor(tx, rowId);
  const to = o.first ? list.find((x) => x.channel === o.first!.channel && x.address === o.first!.address) : list[0];
  if (!to) return all[0]?.id ?? null;
  const account = (await getChannel(to.channel)?.account?.(tx, { userId: o.userId ?? null, requestId: o.requestId ?? null })) ?? '';
  await tx`select pg_advisory_xact_lock(hashtextextended(${JSON.stringify([to.channel, account, to.address])}, 1))`;
  const [contact] = await tx<{ dialog_id: string }[]>`select dialog_id from contacts where channel = ${to.channel} and account = ${account} and address = ${to.address}`;
  if (contact) {
    await tx`update dialogs set row_id = coalesce(row_id, ${rowId}) where id = ${contact.dialog_id}`;
    return contact.dialog_id;
  }
  const [d] = all.length ? all : await tx<{ id: string }[]>`insert into dialogs (name, row_id, assignee_id, assigned_at) values (${to.address}, ${rowId}, ${o.userId ?? null}, ${o.userId ? tx`now()` : null}) returning id`;
  await tx`insert into contacts (dialog_id, channel, account, address) values (${d.id}, ${to.channel}, ${account}, ${to.address})`;
  return d.id;
}
/** Диалог заявки. Если его ещё не было, находит диалог клиента или начинает новый по адресу из строки. null: писать некуда. */
export async function dialogForRequest(tx: Db, requestId: string, o: Omit<Wanted, 'requestId'> & { dialogId: string | null; rowId: string | null; /** Заявка пишет многим клиентам: её собственным этот диалог не становится. */ many?: boolean }): Promise<string | null> {
  if (o.dialogId && (!o.send || (await sendable(tx, [o.dialogId])).size)) return o.dialogId;
  // Заявка началась со звонка: клиента показывает сам диалог.
  const rowId = (o.dialogId && (await tx<{ row_id: string | null }[]>`select row_id from dialogs where id = ${o.dialogId}`)[0]?.row_id) || o.rowId;
  if (!rowId) return o.dialogId;
  const dialogId = await dialogForRow(tx, rowId, { ...(o.first ? { first: o.first } : {}), userId: o.userId ?? null, requestId, send: o.send });
  if (!dialogId) return o.dialogId;
  if (!o.many && !o.dialogId) await tx`update requests set dialog_id = ${dialogId} where id = ${requestId}`;
  return dialogId;
}

// ——— Заготовки ———

/** Подставляет в заготовку значения глазами сотрудника. Скрытое от него поле клиенту не уйдёт. */
export async function fillTemplate(db: Db, u: SessionUser, d: { name: string; row_id: string | null }, text: string): Promise<string> {
  const refs = textRefs(text);
  const needsRow = refs.some((r) => r.startsWith('client.'));
  if (needsRow && !d.row_id) throw bad('В заготовке есть данные клиента, а диалог с его строкой ещё не связан. Сначала свяжите');
  const s = needsRow ? await openRow(db, u, d.row_id!, 'view').catch(() => null) : null;
  const fields = new Map<string, FieldDef>();
  for (const ref of refs) {
    if (ref === 'name' || ref === 'me') continue;
    const f = ref.startsWith('client.') ? s?.fields.find((x) => x.id === ref.slice(7)) : undefined;
    // Скрытое поле неотличимо от удалённого.
    if (!f) throw forbidden('Заготовка не отправлена: в ней есть поле клиента, которое вам не открыто или удалено');
    fields.set(ref, f);
  }
  const values = new Values({ db, def: emptyDef(), no: null, starterId: u.id, teamId: u.teamId, createdAt: new Date(), rowId: d.row_id, data: {}, steps: {}, me: { id: u.id, teamId: u.teamId }, workdays: await loadWorkdays(db) });
  const out = new Map([['name', d.name], ['me', u.name]]);
  for (const [ref, field] of fields) out.set(ref, await values.text({ field, value: s!.row.data[field.id], data: s!.row.data }));
  for (const ref of refs) if (!out.get(ref)) throw bad(tr('Заготовка не заполнена до конца: у клиента пусто поле «{name}»', { name: fields.get(ref)?.name ?? ref }));
  return text.replace(/\{\{([^{}]+)\}\}/g, (_, ref: string) => out.get(ref.trim()) ?? '');
}

/** Может ли сотрудник прочитать это сообщение: через «Входящие» или через заявку. */
export async function seesMessage(db: Db, u: SessionUser, m: { dialog_id: string; request_id: string | null }): Promise<{ dialog: boolean; works: boolean } | null> {
  const [d] = await db`select 1 from dialogs d where d.id = ${m.dialog_id} and ${dialogsSql(db, u).where}`;
  const sight = m.request_id ? await requestSight(db, u, m.request_id) : null;
  return d || sight ? { dialog: !!d, works: !!sight?.works } : null;
}
fileSeers.push(async (db, u, id) => {
  const list = await db<{ dialog_id: string; request_id: string | null }[]>`select m.dialog_id, m.request_id from client_files f join client_messages m on m.id = f.message_id where f.file_id = ${id} limit 20`;
  for (const m of list) if (await seesMessage(db, u, m)) return true;
  return false;
});
