// Чаты, которые не берём: группы, статусы, каналы, чат с собой, служебные собеседники и «Личное», которое выбрал человек.
// О каждом помнит и мост: иначе ради каждого сообщения группы он снова спрашивал бы о ней у сервиса.
import { locale, mark, tr } from '@crm/shared/i18n';
import { nickOf, type AddedPersonal, type AddPersonal, type PersonalChat, type PhoneContact } from '@crm/shared/messengers';
import { phoneKey } from '@crm/shared/phones';
import type { BridgeDoor } from '@crm/shared/upgrade/bridges';
import type { SessionUser } from '../../core/access.ts';
import { forgetContact } from '../../core/channel-acts.ts';
import { bad, conflict, forbidden } from '../../core/errors.ts';
import { audit, emit } from '../../core/events.ts';
import { loadPhoneRule } from '../../core/phones.ts';
import type { Db, Sql } from '../../db.ts';
import { doorOf } from '../bridges/state.ts';
import { atomic } from '../engine/run.ts';
import { addressCover, HIDDEN_NAME, type AddressCover } from '../guard/address.ts';
import { dialogsSql } from '../talk/dialogs.ts';
import { command } from './bridge.ts';
import { grumble } from './kit.ts';
import { channels, type Kind, type Net } from './nets/index.ts';
import type { Num } from './numbers.ts';
import { bookOf, labelOf, type Contact } from './people.ts';

/** Один человек бывает записан под телефоном, под @именем и под внутренним номером, поэтому ищем и по чату, и по всему, что о нём известно. */
export const isPersonal = async (db: Db, accountId: string, x: { chat: string; phone?: string; nick?: string }): Promise<boolean> =>
  (await db`select 1 from messenger_skip where account_id = ${accountId} and ((chat <> '' and chat = ${x.chat}) or (phone <> '' and phone = ${x.phone ?? ''}) or (nick <> '' and nick = ${(x.nick ?? '').toLowerCase()})) limit 1`).length > 0;
export const keepOut = async (db: Db, accountId: string, chat: string, kind: Kind): Promise<void> => void (await db`insert into messenger_skip (account_id, kind, chat) values (${accountId}, ${kind}, ${chat}) on conflict do nothing`);

/** Собеседник оказался ботом, а чат с ним уже взяли: мост узнаёт об этом не всегда сразу. Чат закрывается, и от него не остаётся ничего. Человеку решать здесь нечего, поэтому и не сообщаем. */
export async function shutBot(sql: Sql, net: Net, door: BridgeDoor, id: string): Promise<void> {
  const rooms = await sql<{ id: string; chat: string; account_id: string; account: string; own: string }[]>`select r.id, r.chat, r.account_id, a.account, m.own from messenger_rooms r join messenger_people p on p.id = r.peer and p.bot join channel_accounts a on a.id = r.account_id join messenger_accounts m on m.account_id = a.id where r.peer = ${id}`;
  for (const r of rooms) {
    const kind = net.unwanted({ chat: r.chat, own: r.own, direct: true, phone: '', bot: true });
    if (!kind) continue;
    await atomic(sql, async (tx) => {
      await keepOut(tx, r.account_id, r.chat, kind);
      for (const c of await tx<{ id: string }[]>`select id from contacts where channel = ${net.channel} and account = ${r.account} and address = ${r.chat}`) await forgetContact(tx, c.id);
      await tx`delete from messenger_rooms where id = ${r.id}`;
    });
    await teach(net, door, 'deny', [r.chat], r.own);
  }
}

/** Мост запоминает запрет. Не запомнил: запрет стоит и у нас, а мост узнает о нём при следующем запуске. */
export async function teach(net: Net, door: BridgeDoor, word: 'deny' | 'allow', chats: string[], own: string, wait = 0): Promise<void> {
  if (own) for (const chat of chats) await command(door, `filter ${word} ${chat} ${own}`, chat, wait).catch((e) => grumble(net, tr('команда не дошла'), e));
}
export const chatsOut = async (db: Db, accountId: string): Promise<string[]> => (await db<{ chat: string }[]>`select chat from messenger_skip where account_id = ${accountId} and chat <> ''`).map((x) => x.chat);

// ——— «Личное» ———

/** Кого не берём. Известно бывает что-то одно: номер чата, телефон или @имя. */
interface Target {
  chat: string;
  phone: string;
  /** Без «@», строчными. */
  nick: string;
  name: string;
}
type Place = Pick<Num, 'id' | 'name' | 'account' | 'net' | 'own'>;
interface Talk {
  id: string;
  dialog_id: string;
  name: string;
  label: string;
  phone: string | null;
}
/** Переписка с этим человеком, которая уже здесь. */
const talksOf = (db: Db, a: Place, t: Target) => db<Talk[]>`select id, dialog_id, name, label, phone from contacts where channel = ${a.net.channel} and account = ${a.account} and (address = ${t.chat} or (${t.phone} <> '' and (phone = ${t.phone} or address = ${`phone:${t.phone}`}))
  or (${t.nick} <> '' and (address = ${`nick:${t.nick}`} or address in (select r.chat from messenger_rooms r join messenger_people p on p.id = r.peer where r.account_id = ${a.id} and lower(p.nick) = ${t.nick}))))`;
/** Какие из этих переписок открыты человеку. lock: между проверкой и стиранием диалог не передадут другому. */
const openTo = async (db: Db, u: SessionUser, ids: string[], lock = false): Promise<Set<string>> =>
  new Set((await db<{ id: string }[]>`select d.id from dialogs d where d.id = any(${ids}::uuid[]) and ${dialogsSql(db, u).where} order by d.id ${lock ? db`for update of d` : db``}`).map((d) => d.id));
/** Чат в «Личном»: подходит и по номеру чата, и по телефону, и по @имени. c: таблица contacts. */
const skipped = (db: Db) => db`exists (select 1 from messenger_skip s where s.account_id::text = c.account and ((s.chat <> '' and s.chat = c.address) or (s.phone <> '' and (s.phone = c.phone or 'phone:' || s.phone = c.address)) or (s.nick <> '' and 'nick:' || s.nick = c.address)))`;
export const PERSONAL = mark('Этот чат убрали в «Личное»: ответ сюда не придёт. Напишите с телефона или попросите администратора вернуть чат');
/** Ответить сюда нельзя, и новых слов отсюда не будет. */
export const isShutChat = async (db: Db, contactId: string): Promise<boolean> => (await db`select 1 from contacts c where c.id = ${contactId} and c.channel = any(${channels()}) and ${skipped(db)}`).length > 0;
/** Переписку оставили, а отвечать на неё здесь уже не будут: из «Без ответа» диалог уходит. Другие адреса этого клиента ждут по-прежнему. */
async function stopWaiting(tx: Db, ids: string[]): Promise<void> {
  const list = await tx<{ id: string }[]>`update dialogs d set waiting_since = (select min(m.at) from client_messages m join contacts c on c.id = m.contact_id where m.dialog_id = d.id and m.incoming and m.removed_at is null and m.created_at >= d.waiting_since and not (c.channel = any(${channels()}) and ${skipped(tx)}))
    where d.id = any(${ids}::uuid[]) returning d.id`;
  for (const { id } of list) await emit(tx, 'push', { userIds: 'all', topic: `inbox:${id}` });
}
/** Записывает и возвращает чаты, о которых ещё не знает мост. wipe: стереть и то, что уже пришло. Стёртого не вернуть, поэтому закрытая от человека переписка останавливает всё целиком. */
async function add(tx: Db, a: Place, list: Target[], o: { wipe: boolean; u: SessionUser }): Promise<{ added: number; chats: string[] }> {
  const chats: string[] = [];
  let added = 0;
  for (const t of list) {
    const [made] = await tx`insert into messenger_skip (account_id, kind, chat, phone, nick, name, user_id) values (${a.id}, 'personal', ${t.chat}, ${t.phone}, ${t.nick}, ${t.name}, ${o.u.id}) on conflict do nothing returning 1 as ok`;
    if (made) added++;
    if (t.chat) chats.push(t.chat);
    const rooms = await tx<{ id: string; chat: string }[]>`select r.id, r.chat from messenger_rooms r left join messenger_people p on p.id = r.peer where r.account_id = ${a.id} and (r.chat = ${t.chat} or (${t.phone} <> '' and p.phone = ${t.phone}) or (${t.nick} <> '' and lower(p.nick) = ${t.nick}))`;
    for (const r of rooms) {
      if (r.chat !== t.chat) {
        await keepOut(tx, a.id, r.chat, 'personal');
        chats.push(r.chat);
      }
    }
    const talks = await talksOf(tx, a, t);
    const dialogs = [...new Set(talks.map((c) => c.dialog_id))];
    if (!o.wipe) await stopWaiting(tx, dialogs);
    else {
      if ((await openTo(tx, o.u, dialogs, true)).size < dialogs.length) throw forbidden('Здесь есть переписка, которая вам не открыта. Стереть её может тот, кому она видна, или администратор');
      for (const c of talks) await forgetContact(tx, c.id);
      // Имени клиента здесь нет: его как раз стирали. По названию номера видно, откуда была переписка.
      for (const id of dialogs) await audit(tx, { userId: o.u.id, action: 'erase', entity: 'dialog', entityId: id, title: a.name });
      await tx`delete from messenger_events where room_id = any(${rooms.map((r) => r.id)})`;
    }
  }
  return { added, chats: [...new Set(chats)] };
}
type Who = Pick<Target, 'phone' | 'nick'>;
/** Кого вписали: телефон, а где сеть знает @имена, то и имя. field: поле формы, у которого показать ошибку. */
export async function peopleIn(db: Db, net: Net, list: string[], field: string): Promise<Who[]> {
  const rule = await loadPhoneRule(db);
  return list.map((x) => x.trim()).filter(Boolean).map((raw): Who => {
    const nick = net.nicks ? nickOf(raw, net.id) : null;
    if (nick) return { phone: '', nick };
    if (net.nicks === 'only') { const no = tr('«{text}» не похоже на @имя. Его видно на странице этого человека в самом приложении', { text: raw.slice(0, 40) }); throw bad(no, { [field]: no }); }
    const digits = phoneKey(raw, rule);
    if (!/^[1-9]\d{6,14}$/.test(digits)) {
      if (net.nicks) { const no = tr('«{text}» не похоже ни на @имя, ни на телефон. Телефон впишите целиком, с кодом страны', { text: raw.slice(0, 40) }); throw bad(no, { [field]: no }); }
      throw bad(tr('Номер «{phone}» не похож на телефон', { phone: raw.slice(0, 40) }), { [field]: tr('Впишите номер целиком, с кодом страны: {phone}', { phone: raw.slice(0, 40) }) });
    }
    return { phone: digits, nick: '' };
  });
}
const target = (net: Net, x: Who, name = ''): Target => ({ ...x, chat: x.phone && net.chatOfPhone(x.phone), name });
/** Те, кого вписали до входа: их сообщения не попадут в CRM с первой минуты. */
export const addPeople = async (tx: Db, a: Place, list: Who[], u: SessionUser): Promise<void> => void (await add(tx, a, list.map((x) => target(a.net, x)), { wipe: false, u }));

/** known: с этими людьми уже переписывались, а что делать с перепиской, не сказано. Тогда ничего не меняется. */
export async function addPersonal(sql: Sql, a: Place, x: AddPersonal, u: SessionUser): Promise<AddedPersonal & { chats: string[] }> {
  const { net } = a;
  const named = [...(await peopleIn(sql, net, x.phones ?? [], 'phones')), ...(await peopleIn(sql, net, x.nicks ?? [], 'nicks'))];
  const nameOf = (p: Contact): string => net.person(p.profile).name;
  // Контакты лежат у моста: в базе этих людей нет, а номер чата вписанного человека знает только он. Контактов нет вовсе: ищем среди тех, кто уже писал.
  const book = net.contacts === 'bridge' ? ((await bookOf(net, await doorOf(net.id), a.id)) ?? []) : null;
  return atomic(sql, async (tx) => {
    const people = book ? book.filter((p) => x.contacts?.includes(p.id)).map((p) => ({ ...p, chat: null })) : await tx<(Contact & { chat: string | null })[]>`select p.*, (select r.chat from messenger_rooms r where r.peer = p.id and r.account_id = ${a.id} limit 1) as chat from messenger_people p where p.id = any(${x.contacts ?? []}) and p.id ~ ${net.ghost.source}`;
    const cards = book ?? await tx<Contact[]>`select id, profile, phone, nick from messenger_people where id ~ ${net.ghost.source} and (phone = any(${named.flatMap((t) => t.phone || [])}) or lower(nick) = any(${named.flatMap((t) => t.nick || [])}))`;
    const known = (t: Who): Target => { const p = cards.find((c) => (t.phone ? c.phone === t.phone : c.nick?.toLowerCase() === t.nick)); return { ...target(net, t, p ? nameOf(p) : ''), ...(p && net.contacts !== 'here' ? { chat: net.chatOf(p.id) } : {}) }; };
    const picked = people.map((p): Target => (p.phone && net.chatOfPhone(p.phone) ? target(net, { phone: p.phone, nick: '' }, nameOf(p))
      : { chat: p.chat ?? net.chatOf(p.id), phone: p.phone ?? '', nick: '', name: nameOf(p) || labelOf(net, p.id) })).filter((t) => t.chat);
    const list = [...named.map(known), ...picked];
    if (x.wipe === undefined) {
      const talks = (await Promise.all(list.map(async (t, i) => (await talksOf(tx, a, t)).map((c) => ({ c, t, typed: i < named.length }))))).flat();
      if (talks.length) {
        const [open, cover] = [await openTo(tx, u, talks.map((k) => k.c.dialog_id)), await addressCover(tx, u)];
        const plus = (phone: string | null) => (phone ? `+${phone}` : '');
        return { added: 0, chats: [], known: talks.map(({ c, t, typed }) => {
          if (open.has(c.dialog_id)) { const { name, label, phone } = cover.contact({ ...c, channel: net.channel, address: '', phone: plus(c.phone) }); return { name: name || label, phone }; }
          // Закрытая переписка имени не выдаёт: в ответ только то, что человек вписал сам или выбрал из контактов телефона.
          return typed ? { name: '', phone: plus(t.phone), ...(t.nick ? { nick: t.nick } : {}) } : seenBy(cover, net, { name: t.name, phone: plus(t.phone), nick: null });
        }) };
      }
    }
    return add(tx, a, list, { wipe: !!x.wipe, u });
  });
}
/** «Убрать из CRM и больше не брать» из самого диалога: все его чаты этого канала. address: чат, а если писали первыми и чата ещё нет, то phone:цифры или nick:имя. */
export async function addDialog(tx: Db, a: Place, address: string, o: { wipe: boolean; u: SessionUser }): Promise<{ added: number; chats: string[] }> {
  const { net } = a;
  const [, by, who = ''] = /^(phone|nick):(.+)$/.exec(address) ?? [];
  if (by) return add(tx, a, [target(net, by === 'phone' ? { phone: who, nick: '' } : { phone: '', nick: who.toLowerCase() })], o);
  const [p] = await tx<Contact[]>`select p.* from messenger_rooms r join messenger_people p on p.id = r.peer where r.account_id = ${a.id} and r.chat = ${address} limit 1`;
  const phone = p?.phone ?? net.phoneOf(address);
  return add(tx, a, [{ chat: address, phone, nick: '', name: net.person(p?.profile).name || (phone ? '' : labelOf(net, address)) }], o);
}

/** Имя и телефон глазами того, кто смотрит: право на настройки не открывает телефоны, закрытые его роли. */
const seenBy = (cover: AddressCover, net: Net, x: { name: string; phone: string; nick: string | null }): { name: string; phone: string; nick?: string } => { const { name, phone } = cover.contact({ channel: net.channel, address: '', label: '', name: x.name, phone: x.phone }); return { name, phone, ...(x.nick ? { nick: x.nick } : {}) }; };
/** Строка без имени, телефона и @имени: второй чат того же человека. Отдельно её не показываем. */
export const personalOf = async (db: Db, a: Place, cover: AddressCover): Promise<PersonalChat[]> =>
  (await db<{ id: string; name: string; phone: string; nick: string; at: Date; by: string | null }[]>`select s.id, s.name, s.phone, s.nick, s.created_at as at, u.name as by from messenger_skip s left join users u on u.id = s.user_id
    where s.account_id = ${a.id} and s.kind = 'personal' and (s.name <> '' or s.phone <> '' or s.nick <> '') order by s.created_at desc, s.id desc`).map((x) => ({ id: x.id, ...seenBy(cover, a.net, { ...x, phone: x.phone && `+${x.phone}` }), at: x.at.toISOString(), by: x.by }));
/** Снова брать. Возвращает чаты, запрет на которые снят. null: такой записи нет. */
export async function takeBack(tx: Db, a: Place, id: string): Promise<string[] | null> {
  const [s] = await tx<{ chat: string; phone: string; nick: string }[]>`delete from messenger_skip where id = ${id} and account_id = ${a.id} and kind = 'personal' returning chat, phone, nick`;
  if (!s) return null;
  // Другие чаты того же человека: телефон или @имя стоит в его карточке, а комнаты у чата, которого ещё не брали, нет.
  const rest = s.phone || s.nick ? await tx<{ id: string; chat: string }[]>`select id, chat from messenger_skip where account_id = ${a.id} and kind = 'personal' and phone = '' and nick = '' and name = ''` : [];
  const same = new Set((await tx<{ id: string }[]>`select id from messenger_people where id = any(${rest.map((x) => a.net.peerOf(x.chat))}) and ((${s.phone} <> '' and phone = ${s.phone}) or (${s.nick} <> '' and lower(nick) = ${s.nick}))`).map((x) => x.id));
  const more = rest.filter((x) => same.has(a.net.peerOf(x.chat)));
  await tx`delete from messenger_skip where id = any(${more.map((x) => x.id)})`;
  return [...new Set([s, ...more].map((x) => x.chat).filter(Boolean))];
}

/** То же, когда контакты лежат у моста. Ищем среди того, что этому человеку видно, поэтому закрытое по частям не подобрать. */
async function findInBook(db: Db, a: Place, q: string, digits: string, cover: AddressCover): Promise<PhoneContact[]> {
  if (!a.own) return [];
  const book = await bookOf(a.net, await doorOf(a.net.id), a.id);
  if (!book) throw conflict('Контакты телефона сейчас не получить. Проверьте, что аккаунт работает, и попробуйте ещё раз');
  const [low, nick] = [q.toLowerCase(), q.replace(/^@/, '').toLowerCase()];
  const fits = (p: Contact, seen: { name: string }): boolean => seen.name.toLowerCase().includes(low) || (nick.length > 1 && !!p.nick?.toLowerCase().includes(nick)) || (digits.length > 1 && !!p.phone && (cover.any ? p.phone === digits : p.phone.includes(digits)));
  const found = book.map((p) => ({ p, chat: a.net.chatOf(p.id), seen: seenBy(cover, a.net, { name: a.net.person(p.profile).name || (p.phone || p.nick ? '' : labelOf(a.net, p.id)), phone: p.phone ? `+${p.phone}` : '', nick: p.nick }) })).filter((x) => fits(x.p, x.seen))
    .toSorted((x, y) => x.seen.name.localeCompare(y.seen.name, locale())).slice(0, 50);
  const chats = found.map((x) => x.chat);
  const out = await db<{ chat: string; phone: string; nick: string }[]>`select chat, phone, nick from messenger_skip where account_id = ${a.id} and kind = 'personal'`;
  const here = new Set((await db<{ address: string }[]>`select address from contacts where channel = ${a.net.channel} and account = ${a.account} and address = any(${chats})`).map((x) => x.address));
  return found.map(({ p, chat, seen }) => ({ id: p.id, ...seen, personal: out.some((s) => (s.chat && s.chat === chat) || (s.phone && s.phone === p.phone) || (s.nick && s.nick === p.nick?.toLowerCase())), inbox: here.has(chat) }));
}
/** Контакты телефона: из них выбирают «Личное». Своих чатов у большинства ещё нет. */
export async function findContacts(db: Db, a: Place, text: string, cover: AddressCover): Promise<PhoneContact[]> {
  const q = text.trim();
  if (q.length < 2 || a.net.contacts === 'none') return [];
  const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
  // По номеру ищем, только если вписали номер: в имени тоже бывают цифры.
  const digits = /^[+\d\s().-]+$/.test(q) ? q.replace(/\D/g, '').replace(/^(00|0)/, '') : '';
  if (a.net.contacts === 'bridge') return findInBook(db, a, q, digits, cover);
  // Закрытый телефон по частям не подбирают: находится только номер, вписанный целиком.
  const byName = cover.any ? db`(p.profile ->> 'displayname' ilike ${like} and p.profile ->> 'displayname' !~ ${HIDDEN_NAME})` : db`p.profile ->> 'displayname' ilike ${like}`;
  const byNumber = digits.length < 2 ? db`false` : cover.any ? db`p.phone = ${digits}` : db`p.phone like ${`%${digits}%`}`;
  const list = await db<{ id: string; profile: Record<string, unknown>; phone: string | null; nick: string | null; personal: boolean; inbox: boolean }[]>`select * from (select distinct on (coalesce(p.phone, p.id)) p.id, p.profile, p.phone, p.nick,
      exists (select 1 from messenger_skip s where s.account_id = ${a.id} and ((s.phone <> '' and s.phone = p.phone) or (s.nick <> '' and s.nick = lower(p.nick)) or s.chat = r.chat)) as personal,
      exists (select 1 from contacts c join messenger_rooms x on x.chat = c.address and x.account_id = ${a.id} join messenger_people y on y.id = x.peer where c.channel = ${a.net.channel} and c.account = ${a.account} and (y.id = p.id or y.phone = p.phone)) as inbox
    from messenger_people p left join messenger_rooms r on r.peer = p.id and r.account_id = ${a.id}
    where p.id ~ ${a.net.ghost.source} and (${byName} or ${byNumber}) order by coalesce(p.phone, p.id), r.chat nulls last, p.id) q order by q.profile ->> 'displayname' limit 50`;
  return list.map((p) => ({ id: p.id, ...seenBy(cover, a.net, { name: a.net.person(p.profile).name || (p.phone ? '' : labelOf(a.net, p.id)), phone: p.phone ? `+${p.phone}` : '', nick: p.nick }), personal: p.personal, inbox: p.inbox }));
}
