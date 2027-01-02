// Диалоги с клиентами: кто какие видит и что в них показать.
import { veiled } from '@crm/shared/choose';
import { isCovered, isEmpty, type FieldDef, type RowData } from '@crm/shared/fields';
import { told, tr, type Phrase } from '@crm/shared/i18n';
import type { MailMark } from '@crm/shared/mail';
import { nickOf } from '@crm/shared/messengers';
import { netOf } from '@crm/shared/upgrade/bridges';
import type { PhoneRule } from '@crm/shared/phones';
import { emptyDef, textRefs } from '@crm/shared/process';
import { can, inboxScope, isAdmin, reachOf, upOf } from '@crm/shared/rights';
import { cutText, fileWords, safeLink, type ActKind, type ClientMessage, type ClientRow, type ContactView, type DialogCard, type FirstWay, type InboxSettings, type MessageLink } from '@crm/shared/talk';
import { scopeSql, type SessionUser } from '../../core/access.ts';
import { chooseDoor, doorSql, isClosed, isShut, lostKeys, opensTo, pausedText, writerOf, type Account } from '../../core/accounts.ts';
import { actInTime, editsDone, editsOver } from '../../core/channel-acts.ts';
import { refusal, type How, type Place } from '../../core/channel-rules.ts';
import { DOWN, findRows, firstChannels, getChannel, isUnsure, loadInbox, plainAddress, whyText, type Channel } from '../../core/channels.ts';
import { bad, forbidden, missing, nowhere } from '../../core/errors.ts';
import { loadPhoneRule } from '../../core/phones.ts';
import type { Db, Fragment } from '../../db.ts';
import { labelsFor, openBase, openRow, pick, titleField, titleOf } from '../bases/common.ts';
import { fileSeers } from '../bases/files.ts';
import { addressCover, addressLike, type AddressCover } from '../guard/address.ts';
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
  // Почтовый ящик или номер бывает открыт не всем, даже если «Входящие» человек видит целиком.
  const door = doorSql(db, u.access);
  if (scope === 'all') return door;
  const reach = scope === 'team' ? reachOf(u.access) : [];
  return {
    where: db`((d.assignee_id = ${u.id} or (d.assignee_id is null and (d.team_id is null or d.team_id = any(${upOf(u.access)}::uuid[])))
      or d.team_id = any(${reach}::uuid[]) or exists (select 1 from users x where x.id = d.assignee_id and x.team_id = any(${reach}::uuid[]))) and ${door.where})` as unknown as Fragment,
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
interface Way {
  channel: string;
  account: string;
}
const wayKey = (w: Way): string => JSON.stringify([w.channel, w.account]);
/** Наши номера, которые без названия не различить: у мессенджера их несколько. Официальный и обычный WhatsApp для человека называются одинаково, поэтому считаются вместе. */
export async function doorNames(db: Db): Promise<Map<string, string>> {
  const list = await db<(Way & { name: string })[]>`select channel, account, name from channel_accounts a where archived_at is null or exists (select 1 from contacts c where c.channel = a.channel and c.account = a.account)`;
  const groups = Map.groupBy(list.filter((a) => getChannel(a.channel)), (a) => tr(getChannel(a.channel)!.name));
  return new Map([...groups.values()].filter((g) => g.length > 1).flat().map((a) => [wayKey(a), a.name]));
}
/** Откуда пишет клиент: каналы диалога и названия наших номеров там, где без них не понять. */
export function waysOf(ways: Way[], names: Map<string, string>): Pick<DialogCard, 'channels' | 'doors'> {
  const doors = ways.flatMap((w) => { const name = names.get(wayKey(w)); return name === undefined ? [] : [{ channel: w.channel, name }]; });
  return { channels: [...new Set(ways.map((w) => w.channel))], ...(doors.length ? { doors } : {}) };
}
/** Столбец ways для waysOf. Таблица d. */
export const waysSql = (db: Db): { column: Fragment } => ({ column: db`(select coalesce(json_agg(distinct jsonb_build_object('channel', c.channel, 'account', c.account)), '[]') from contacts c where c.dialog_id = d.id) as ways` as unknown as Fragment });
type Card = Omit<DialogCard, 'unread' | 'marked' | 'failed' | 'unsure' | 'until'>;
/** title: как клиент назван в своей карточке. В мессенджере он бывает «Мария», а ищут его по фамилии. */
export const toCard = (d: DialogRow, ways: Pick<DialogCard, 'channels' | 'doors'>, cover: AddressCover, title?: string): Card => ({
  id: d.id, no: d.no, name: title ?? cover.dialog(d), ...ways, assigneeId: d.assignee_id, teamId: d.team_id, closed: d.status === 'closed', waitingSince: d.waiting_since?.toISOString() ?? null,
  lastAt: d.last_at.toISOString(), lastText: d.last_text, lastOut: d.last_out,
});

/** Адреса клиента и можно ли сюда сейчас написать. how: кто собирается писать. */
export async function contactsOf(db: Db, dialogId: string, how: How = {}): Promise<ContactView[]> {
  const list = await db<(Place & { id: string; address: string; name: string; label: string; phone: string | null; account_id: string | null; account_name: string | null; paused_at: Date | null; paused_why: Phrase | null })[]>`select c.id, c.channel, c.account, c.address, c.name, c.label, c.phone, c.last_in_at, c.until, a.id as account_id, a.name as account_name, a.paused_at, a.paused_why
    from contacts c left join channel_accounts a on a.channel = c.channel and a.account = c.account where c.dialog_id = ${dialogId} order by c.last_in_at desc nulls last, c.created_at`;
  const names = await doorNames(db);
  const out: ContactView[] = [];
  for (const c of list) {
    const sends = !!getChannel(c.channel)?.send;
    const no = sends ? await refusal(db, c, how) : null;
    const hint = sends && !no ? await getChannel(c.channel)?.hint?.(db, c.id) : null;
    const why = sends && !no ? pausedText(c) : null;
    const [held] = why === null ? [] : await db<{ n: number }[]>`select count(*) as n from client_messages m join contacts x on x.id = m.contact_id where m.status = 'queued' and x.channel = ${c.channel} and x.account = ${c.account}`;
    out.push({ id: c.id, channel: c.channel, address: c.address, name: c.name, label: c.label, phone: c.phone ?? '', account: c.account_name ?? '', ...(names.has(wayKey(c)) ? { several: true } : {}), sends, until: c.until?.toISOString() ?? null, closed: no?.text ?? null, ...(hint ? { hint } : {}), ...(why !== null ? { paused: { id: c.account_id!, name: c.account_name ?? '', why, waiting: Number(held.n) } } : {}), template: !!no?.template });
  }
  return out;
}

interface Written {
  incoming: boolean;
  kind: 'text' | 'call';
  text: string;
  status: string;
  at: Date;
  user_id: string | null;
  external_id: string | null;
  removed_at: Date | null;
  channel: string;
  assignee_id: string | null;
  meta: Record<string, unknown>;
  /** Сколько правок уже дошло: editsDone. Не спросили: предел проверит queueAct. */
  edits?: number;
}
/** Что сотруднику можно сделать с сообщением. Свои слова правит только автор, лишнее убирает и тот, кто ведёт диалог, если писал процесс. */
export function mayWith(u: SessionUser, m: Written): ActKind[] {
  if (m.kind !== 'text' || m.removed_at) return [];
  const channel = getChannel(m.channel);
  if (m.incoming) return m.external_id && actInTime(channel, 'react', m.at) ? ['react'] : [];
  const own = m.user_id === u.id || (!!m.user_id && isAdmin(u.access));
  const clears = own || (!m.user_id && (m.assignee_id === u.id || isAdmin(u.access)));
  const here = !['queued', 'sending', 'failed'].includes(m.status);
  return [
    ...(own && here && m.external_id && m.text && !m.meta.template && actInTime(channel, 'edit', m.at) && !editsOver(channel, m.edits ?? 0) ? ['edit' as const] : []),
    // То, что ещё не ушло или уже не уйдёт, убирается у себя: каналу знать об этом незачем.
    ...(clears && (['queued', 'failed'].includes(m.status) || (here && m.external_id && actInTime(channel, 'remove', m.at))) ? ['remove' as const] : []),
  ];
}

/** Столько сообщений можно открыть за раз, когда идём к давнему. Дальше открывается только место вокруг него. */
const FAR = 1000;
/** Сколько сообщений от before (или от конца) до сообщения to, вместе с ним. */
async function reach(db: Db, dialogId: string, to: string, before: string | undefined): Promise<number> {
  const [r] = await db<{ n: number }[]>`select count(m.id)::int as n from client_messages x join client_messages m on m.dialog_id = x.dialog_id and (m.at, m.id) >= (x.at, x.id) ${before ? db`and (m.at, m.id) < (select at, id from client_messages where id = ${before})` : db``} where x.id = ${to} and x.dialog_id = ${dialogId}`;
  return r.n;
}
/** Перед найденным сообщением показываем ещё немного: иначе не понять, о чём речь. */
const LEAD = 15;
export interface MessagesPage {
  messages: ClientMessage[];
  /** Раньше есть ещё. */
  more: boolean;
  /** Это давнее место переписки: между ним и концом есть сообщения, которых здесь нет. */
  newer?: boolean;
}
interface MessagesAsk {
  /** Только сообщения этой заявки. Остальная переписка с клиентом тому, кто видит лишь заявку, не открывается. */
  requestId?: string;
  before?: string;
  /** Те, что были сразу после этого. */
  after?: string;
  /** Дойти до этого сообщения. */
  to?: string;
  /** Писать клиенту этот человек не может, менять сообщения тоже. */
  locked?: boolean;
}
export async function messagesOf(db: Db, u: SessionUser, dialogId: string, o: MessagesAsk = {}): Promise<MessagesPage> {
  const n = o.to ? await reach(db, dialogId, o.to, o.before) : 0;
  if (o.to && n + LEAD > FAR) {
    const [then, since] = [await pageOf(db, u, dialogId, { ...o, before: o.to, to: undefined }, LEAD), await pageOf(db, u, dialogId, { ...o, before: undefined, to: undefined, after: o.to }, PAGE - LEAD, true)];
    return { messages: [...then.messages, ...since.messages], more: then.more, newer: since.more };
  }
  if (!o.after) return pageOf(db, u, dialogId, o, Math.max(PAGE, n && n + LEAD));
  const page = await pageOf(db, u, dialogId, o, PAGE);
  return { messages: page.messages, more: true, newer: page.more };
}
/** Слова самой системы стоят в сообщении первой строкой: «видно только в телефоне», «переслано», «контакт». Каждый читает их на своём языке, а подпись клиента ниже остаётся как есть. */
const shownText = (text: string, meta: { hidden?: unknown; words?: Phrase } | null): string => (meta?.words?.text ? [told(meta.words), ...text.split('\n').slice(1)].join('\n') : text);
/** То же в цитате. К ответу на историю или к чужой публикации человек мог добавить и свои слова: цитируем их, а не «Ответ на вашу историю». */
const quotedText = (text: string, meta: { link?: unknown; words?: Phrase } | null): string => (meta?.link && meta.words ? text.split('\n').slice(1).join('\n').trim() : '') || shownText(text, meta);
/** На что сообщение ссылается. Адрес пришёл от чужого сервиса, поэтому ведём только на обычную страницу. */
const linkOf = (x: unknown, tagged: boolean): { link?: MessageLink } => {
  const { url, name, note } = (x ?? {}) as { url?: unknown; name?: Phrase; note?: Phrase };
  const to = typeof url === 'string' && /^https?:/i.test(url) ? safeLink(url) : null;
  return to && name ? { link: { url: to, name: told(name), ...(note ? { note: told(note) } : {}), ...(tagged ? { tagged: true } : {}) } } : {};
};
/** Одна страница по порядку. own: вместе с самим сообщением after. more: в эту сторону есть ещё. */
async function pageOf(db: Db, u: SessionUser, dialogId: string, o: MessagesAsk, size: number, own = false): Promise<{ messages: ClientMessage[]; more: boolean }> {
  const after = o.after ? db`and (m.at, m.id) ${own ? db`>=` : db`>`} (select at, id from client_messages where id = ${o.after})` : db``;
  const list = await db`select m.*, c.channel, d.assignee_id, ${editsDone(db)} as edits, q.incoming as quoted_in, q.text as quoted_text, q.meta as quoted_meta,
      case when q.text = '' and q.removed_at is null then (select json_agg(json_build_object('name', f.name, 'mime', f.mime) order by x.position) from client_files x join files f on f.id = x.file_id where x.message_id = q.id) end as quoted_files, a.kind as act_kind, a.status as act_status, a.error as act_error, a.why as act_why, x.name as door, x.status as door_status
      from client_messages m join contacts c on c.id = m.contact_id join dialogs d on d.id = m.dialog_id left join client_messages q on q.id = m.reply_to left join channel_accounts x on x.channel = c.channel and x.account = c.account
      left join lateral (select kind, status, error, why from client_acts where message_id = m.id and kind <> 'read' and status <> 'done' order by id desc limit 1) a on true
    where m.dialog_id = ${dialogId} ${o.requestId ? db`and m.request_id = ${o.requestId}` : db``} ${o.before ? db`and (m.at, m.id) < (select at, id from client_messages where id = ${o.before})` : db``} ${after}
    order by ${o.after ? db`m.at, m.id` : db`m.at desc, m.id desc`} limit ${size + 1}`;
  const page = o.after ? list.slice(0, size) : list.slice(0, size).reverse();
  const files = await filesOf(db, 'client_files', page.map((m) => m.id));
  // Ответ ждёт, пока починят подключение. Как его чинить, нужно знать только тому, кому открыты настройки.
  const fixes = can(u.access, 'settings');
  const whyOf = (m: Record<string, unknown>) => (m.error !== null && m.status === 'queued' && m.door_status === 'error' && !fixes ? told(DOWN(String(m.door))) : whyText(m as { why: Phrase | null; error: string | null }));
  return {
    more: list.length > size,
    messages: page.map((m) => ({
      id: m.id, contactId: m.contact_id, channel: m.channel, incoming: m.incoming, kind: m.kind, text: shownText(m.text, m.meta), files: (files.get(m.id) ?? []).filter((f) => f.id !== m.call?.recording), call: m.call, userId: m.user_id, ...(m.meta.byPhone ? { byPhone: true } : {}), ...(m.meta.hidden === 'phone' || m.meta.hidden === 'timer' ? { hidden: m.meta.hidden } : {}), ...(m.status === 'failed' && isUnsure(m as never) ? { unsure: true } : {}),
      requestId: m.request_id, replyTo: m.reply_to ? { id: m.reply_to, incoming: m.quoted_in, text: cutText(quotedText(String(m.quoted_text), m.quoted_meta) || fileWords(m.quoted_files ?? []), 200) } : null, status: m.status, error: whyOf(m), at: m.at.toISOString(),
      editedAt: m.edited_at?.toISOString() ?? null, removed: !!m.removed_at, reactions: { client: m.react_in, ours: m.react_out }, act: m.act_kind ? { kind: m.act_kind, error: m.act_status === 'failed' ? (whyText({ why: m.act_why, error: m.act_error }) ?? '') : null } : null, may: o.locked ? [] : mayWith(u, m as never), ...markOf(m as never), ...linkOf(m.meta.link, !!m.meta.words),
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

/** Названия карточек, которые открыты сотруднику. Закрытых и безымянных здесь нет. Программе по ключу карточки открывает отдельное право, поэтому она видит имя из мессенджера. */
export async function titlesOf(db: Db, u: SessionUser, rowIds: (string | null)[]): Promise<Map<string, string>> {
  const ids = [...new Set(rowIds.filter((id) => id !== null))];
  const out = new Map<string, string>();
  if (!ids.length || u.key) return out;
  const bases = await db<{ base_id: string }[]>`select distinct base_id from rows where id = any(${ids}::uuid[]) and deleted_at is null`;
  for (const { base_id } of bases) {
    const s = await openBase(db, u, base_id, 'view').catch(() => null);
    const field = s && titleField(s.base.titleField, s.fields);
    if (!s || !field) continue;
    const rows = await db<{ id: string; no: number; data: RowData }[]>`select r.id, r.no, r.data from rows r where r.id = any(${ids}::uuid[]) and r.base_id = ${base_id} and r.deleted_at is null and ${scopeSql(db, u.access, s.grant.view)}`;
    for (const r of rows) if (!isEmpty(r.data[field.id])) out.set(r.id, titleOf(s, r));
  }
  return out;
}
/** Условие поиска по названию карточки. Закрытое поле по части не подбирают. null: искать не в чем. */
export async function titleSql(db: Db, u: SessionUser, like: string): Promise<{ where: Fragment } | null> {
  const { baseId } = await loadInbox(db);
  const s = baseId && !u.key ? await openBase(db, u, baseId, 'view').catch(() => null) : null;
  const f = s && titleField(s.base.titleField, s.fields);
  if (!s || !f || isCovered(f) || f.type === 'formula') return null;
  return { where: db`exists (select 1 from rows r where r.id = d.row_id and r.base_id = ${baseId} and r.deleted_at is null and ${scopeSql(db, u.access, s.grant.view)} and r.data ->> ${f.id} ilike ${like})` as unknown as Fragment };
}

/** Похожие строки, которые сотрудник и так видит. */
export async function similarRows(db: Db, u: SessionUser, contacts: Pick<ContactView, 'channel' | 'address' | 'phone'>[]): Promise<{ id: string; title: string }[]> {
  const settings = await loadInbox(db);
  const ids = new Set<string>();
  for (const c of contacts) {
    const kind = getChannel(c.channel)?.address;
    if (kind && kind !== 'id') for (const id of await findRows(db, settings, { [kind]: c.address })) ids.add(id);
    // Телефон назвал сам канал, но таких строк две: выбирает человек.
    if (c.phone && kind !== 'phone') for (const id of await findRows(db, settings, { phone: c.phone })) ids.add(id);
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
  put(settings.phoneField, of('phone') ?? (contacts.find((c) => c.phone)?.phone || undefined));
  put(settings.emailField, of('email'));
  put(settings.nickField, of('nick'));
  const title = s.fields.find((f) => f.id === s.base.titleField) ?? s.fields.find((f) => f.type === 'text');
  // Безымянный диалог называется телефоном или почтой. Если они скрыты, в поле имени их увидели бы целиком.
  if ((title?.type === 'text' || title?.type === 'long') && (await addressCover(db, u)).name(d.name) === d.name) put(title.id, d.name);
  return { baseId: s.base.id, data };
}

// ——— Заявка и её диалог ———

interface FirstAddress extends FirstWay {
  fieldId: string;
  /** Как показать адрес, если в канале он внутренний номер. */
  label: string;
}
/** Куда можно написать первым по строке клиента. У канала с внутренними номерами адрес пока телефон или ник: настоящий он вернёт сам. */
function firstAddresses(channels: Channel[], settings: Pick<InboxSettings, 'baseId' | 'phoneField' | 'emailField' | 'nickField'>, baseId: string, data: RowData, rule: PhoneRule | null): FirstAddress[] {
  if (baseId !== settings.baseId) return [];
  const fields = { phone: settings.phoneField, email: settings.emailField, nick: settings.nickField };
  return channels.flatMap((c) => (c.address === 'id' ? [c.firstBy ?? []].flat() : [c.address]).flatMap((kind, _i, kinds) => {
    const fieldId = fields[kind];
    const raw = fieldId ? data[fieldId] : undefined;
    if (!fieldId || isEmpty(raw)) return [];
    // Поле ника одно на все мессенджеры. Простое @имя подходит каждому, ссылка instagram.com/… только Instagram, t.me/… только Телеграму, а имя проверяем по правилам самой сети.
    const net = kind === 'nick' ? netOf(c.id) : null;
    const nick = net && nickOf(String(raw), net);
    // В поле ника бывает и прочерк: там, где человека найдут и по телефону, мешать он не должен.
    if (kind === 'nick' && (net ? !nick : kinds.length > 1 && !nickOf(String(raw)))) return [];
    const plain = nick ?? plainAddress(kind, String(raw), rule, true);
    if (!plain) return [];
    const inner = c.address === 'id';
    return [{ channel: c.id, address: inner ? `${kind}:${plain}` : plain, account: '', accountName: '', template: c.replyHours !== undefined, fieldId, label: !inner ? '' : kind === 'nick' ? `@${plain}` : `+${plain}` }];
  }));
}
/** Есть ли у подключения всё, без чего канал не работает. Файл настройки приносит его без ключей. */
export const isFilled = (c: Channel | undefined, a: Pick<Account, 'secret'>): boolean => (!!a.secret && !lostKeys(a)) || !c?.connect?.fields.some((f) => f.secret && f.required);
/** Диалог, который уже есть. shared: его читают и те, кому закрытое подключение не открыто. */
interface Known {
  dialogId: string;
  shared?: boolean;
}
/** Каждый номер, с которого этот человек может написать первым, отдельной строкой. Свои ящики почта выбирает сама. Когда диалог уже есть, неработающий номер вместо прежнего не предлагаем. */
async function throughAccounts(db: Db, list: FirstAddress[], u: SessionUser, known: Known | null): Promise<FirstAddress[]> {
  const rows = list.length ? await db<Account[]>`select a.* from channel_accounts a where archived_at is null and paused_at is null ${known ? db`and status is distinct from 'error'` : db``} and channel = any(${[...new Set(list.map((x) => x.channel))]})
    and not exists (select 1 from contacts c where c.dialog_id = ${known?.dialogId ?? null} and c.channel = a.channel and c.account = a.account) order by created_at` : [];
  const waits = new Map<string, string>();
  for (const a of rows) { const why = await getChannel(a.channel)?.firstWait?.(db, a.account); if (why) waits.set(a.id, why); }
  return list.flatMap((x) => {
    const c = getChannel(x.channel)!;
    if (!c.connect && !c.oneByOne) return known ? [] : [x];
    return rows.filter((a) => a.channel === x.channel && opensTo(a, u.access) && (!c.oneByOne || a.first) && isFilled(c, a) && !(known?.shared && isClosed(a))).map((a) => ({ ...x, account: a.account, accountName: a.name, ...(waits.has(a.id) ? { wait: waits.get(a.id) } : {}) }));
  });
}
/** С какого подключения начнёт процесс: команды заявки, а нет такого, открытого всем. */
async function accountFor(db: Db, channel: string, o: { userId: string | null; requestId: string | null }): Promise<string> {
  const c = getChannel(channel)!;
  if (c.account) return c.account(db, o);
  const list = await db<Account[]>`select * from channel_accounts where archived_at is null and channel = ${channel} order by created_at`;
  if (!list.length) return '';
  const [r] = o.requestId ? await db<{ team_id: string | null }[]>`select team_id from requests where id = ${o.requestId}` : [];
  const found = chooseDoor(list.filter((a) => isFilled(c, a)), await writerOf(db, { userId: o.userId, teamId: r?.team_id ?? null }));
  if (!found) throw nowhere(tr('Ни одно подключение канала «{name}» вам не открыто', { name: tr(c.name) }));
  return found.account;
}
async function contactFields(db: Db, baseId: string): Promise<Pick<InboxSettings, 'baseId' | 'phoneField' | 'emailField' | 'nickField'>> {
  const fields = await db<{ id: string; type: string }[]>`select id, type from fields where base_id = ${baseId} and type in ('phone', 'email') and archived_at is null order by position, created_at`;
  const first = (type: string) => fields.find((f) => f.type === type)?.id ?? null;
  return { baseId, phoneField: first('phone'), emailField: first('email'), nickField: null };
}
/** Без сотрудника адрес ищет процесс, с сотрудником: экран, где он пишет клиенту сам. known: диалог уже есть, и предложить стоит только другие наши номера. */
export async function firstFor(db: Db, rowId: string | null, u?: SessionUser, known: Known | null = null, template?: string): Promise<FirstAddress[]> {
  if (!rowId) return [];
  const [r] = await db<{ base_id: string; data: RowData }[]>`select base_id, data from rows where id = ${rowId} and deleted_at is null`;
  if (!r) return [];
  const settings = await loadInbox(db);
  // Процесс пишет и тому, кто записан не в базе клиентов, а в своей: подписчику, участнику рассылки. Адрес берётся из поля с почтой или телефоном.
  const place = u || r.base_id === settings.baseId ? settings : await contactFields(db, r.base_id);
  const list = firstAddresses(await firstChannels(db, { robot: !u || !!u.key, plain: !u, template }), place, r.base_id, r.data, await loadPhoneRule(db));
  if (!u || !list.length) return list;
  // Закрытое от сотрудника поле не показываем и писать на него не предлагаем. Если у телефона скрыта только часть, писать можно, а номера он не увидит.
  const s = await openRow(db, u, rowId, 'view').catch(() => null);
  return s ? throughAccounts(db, list.filter((x) => s.fields.some((f) => f.id === x.fieldId)), u, known) : [];
}

/** Есть ли в этих диалогах кому отправить. Клиент мог только звонить, а рассылку примет не каждый канал. */
async function sendable(db: Db, ids: string[], how: How): Promise<Set<string>> {
  const list = ids.length ? await db<(Place & { dialog_id: string })[]>`select id, dialog_id, channel, account, last_in_at, until from contacts where dialog_id = any(${ids}::uuid[])` : [];
  const out = new Set<string>();
  for (const c of list) if (!out.has(c.dialog_id) && !(await refusal(db, c, how))) out.add(c.dialog_id);
  return out;
}
interface Wanted {
  userId?: string | null;
  requestId?: string | null;
  /** Диалог нужен, чтобы написать. Если в прежнем писать некуда, к нему добавляется адрес из строки. */
  send?: boolean;
  /** Кто и как пишет: рассылка и процесс не во всякий канал попадут. */
  how?: How;
}
/** Диалог клиента этой строки: прежний или новый по адресу из неё. null: писать некуда. */
export async function dialogForRow(tx: Db, rowId: string, o: Wanted): Promise<string | null> {
  const all = await tx<{ id: string }[]>`select id from dialogs where row_id = ${rowId} order by last_at desc`;
  const open = o.send ? await sendable(tx, all.map((d) => d.id), o.how ?? {}) : null;
  const known = open ? all.find((d) => open.has(d.id)) : all[0];
  if (known) return known.id;
  const [to] = await firstFor(tx, rowId, undefined, null, typeof o.how?.template === 'string' ? o.how.template : undefined);
  if (!to) return all[0]?.id ?? null;
  return (await openAddress(tx, rowId, to, { userId: o.userId ?? null, requestId: o.requestId ?? null, into: all[0]?.id ?? null })).dialogId;
}
/** Адрес из строки клиента становится адресом диалога. into: диалог этого клиента, который уже есть. */
export async function openAddress(tx: Db, rowId: string, to: FirstAddress, o: { userId: string | null; requestId: string | null; into: string | null }): Promise<{ dialogId: string; contactId: string }> {
  const account = to.account || (await accountFor(tx, to.channel, o));
  await tx`select pg_advisory_xact_lock(hashtextextended(${JSON.stringify([to.channel, account, to.address])}, 1))`;
  // Клиент мог писать сам: тогда у него в канале уже есть свой внутренний номер, а телефон или ник канал назвал.
  // @имя ещё не человек: его мог забрать другой, а CRM об этом не узнала. Диалог, который уже связан с чужой карточкой, по одному имени не берём.
  const sure = tx`c.address = ${to.address} or coalesce(c.phone = ${to.address.startsWith('phone:') ? to.address.slice(6) : null}, false)`;
  const [contact] = await tx<{ id: string; dialog_id: string; sure: boolean }[]>`select c.id, c.dialog_id, ${sure} or coalesce(d.row_id = ${rowId}, false) as sure from contacts c join dialogs d on d.id = c.dialog_id where c.channel = ${to.channel} and c.account = ${account}
    and (${sure} or (lower(c.label) = ${to.address.startsWith('nick:') ? `@${to.address.slice(5).toLowerCase()}` : null} and coalesce(d.row_id, ${rowId}) = ${rowId})) order by c.address = ${to.address} desc, sure desc, c.last_in_at desc nulls last limit 1`;
  if (contact) {
    await tx`update dialogs set row_id = coalesce(row_id, ${rowId}) where id = ${contact.dialog_id}`;
    if (contact.sure) return { dialogId: contact.dialog_id, contactId: contact.id };
    // Чьё это имя сейчас, скажет сервис: пишем по имени в том же диалоге. Человек тот же: адреса сойдутся. Другой: у него будет свой диалог, см. partNick в core/channels.ts. Ответы по-прежнему идут на прежний адрес: его время новее.
    const [c] = await tx<{ id: string }[]>`insert into contacts (dialog_id, channel, account, address, label, apart, last_in_at, until) select dialog_id, channel, account, ${to.address}, ${to.label}, apart, coalesce(last_in_at, 'epoch') - interval '1 millisecond', until from contacts where id = ${contact.id} returning id`;
    return { dialogId: contact.dialog_id, contactId: c.id };
  }
  // Подключение открыто не всем: его переписка не должна оказаться в общем диалоге этого клиента.
  const apart = await isShut(tx, to.channel, account);
  const [d] = o.into && !apart ? [{ id: o.into }] : await tx<{ id: string }[]>`insert into dialogs (name, row_id, assignee_id, assigned_at) values (${to.label || to.address}, ${rowId}, ${o.userId}, ${o.userId ? tx`now()` : null}) returning id`;
  const [c] = await tx<{ id: string }[]>`insert into contacts (dialog_id, channel, account, address, label, apart) values (${d.id}, ${to.channel}, ${account}, ${to.address}, ${to.label}, ${apart}) returning id`;
  return { dialogId: d.id, contactId: c.id };
}
/** Диалог заявки. Если его ещё не было, находит диалог клиента или начинает новый по адресу из строки. null: писать некуда. */
export async function dialogForRequest(tx: Db, requestId: string, o: Omit<Wanted, 'requestId'> & { dialogId: string | null; rowId: string | null; /** Заявка пишет многим клиентам: её собственным этот диалог не становится. */ many?: boolean }): Promise<string | null> {
  if (o.dialogId && (!o.send || (await sendable(tx, [o.dialogId], o.how ?? {})).size)) return o.dialogId;
  // Заявка началась со звонка: клиента показывает сам диалог.
  const rowId = (o.dialogId && (await tx<{ row_id: string | null }[]>`select row_id from dialogs where id = ${o.dialogId}`)[0]?.row_id) || o.rowId;
  if (!rowId) return o.dialogId;
  const dialogId = await dialogForRow(tx, rowId, { userId: o.userId ?? null, requestId, send: o.send, how: o.how });
  if (!dialogId) return o.dialogId;
  if (!o.many && !o.dialogId) await tx`update requests set dialog_id = ${dialogId} where id = ${requestId}`;
  return dialogId;
}

// ——— Заготовки ———

/** Клиент ещё не представился, и диалог назван его телефоном, ником или номером в канале. Обращаться так к человеку нельзя, а телефон бывает и скрыт. */
async function nameless(db: Db, d: { id?: string; name: string }): Promise<boolean> {
  const name = d.name.trim();
  if (!name || addressLike(name) || (await addressCover(db)).name(name) !== name) return true;
  const known = d.id ? await db<{ address: string; label: string; phone: string | null }[]>`select address, label, phone from contacts where dialog_id = ${d.id}` : [];
  return known.some((c) => [c.address, c.label, c.phone].includes(name));
}
/** Подставляет в заготовку значения глазами сотрудника. Скрытое от него поле клиенту не уйдёт. gaps: сотрудник ещё увидит текст, и вместо неизвестного имени в нём остаётся место. */
export async function fillTemplate(db: Db, u: SessionUser, d: { id?: string; name: string; row_id: string | null }, text: string, gaps = false): Promise<string> {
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
  if (refs.includes('name') && (await nameless(db, d))) {
    if (!gaps) throw bad('Как зовут клиента, неизвестно, а в заготовке стоит его имя. Вставьте заготовку в ответ и впишите обращение сами');
    // Фигурные скобки не дадут отправить такой текст, пока в нём не вписано обращение.
    out.set('name', `{{${tr('имя клиента')}}}`);
  }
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
