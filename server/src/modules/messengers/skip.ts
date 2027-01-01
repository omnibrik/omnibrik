// Чаты, которые не берём: группы, статусы, каналы, чат с собой, служебные собеседники и «Личное», которое выбрал человек.
// О каждом помнит и мост: иначе ради каждого сообщения группы он снова спрашивал бы о ней у сервиса.
import { mark, tr } from '@crm/shared/i18n';
import type { AddPersonal, PersonalChat, PhoneContact } from '@crm/shared/messengers';
import { phoneKey } from '@crm/shared/phones';
import type { BridgeDoor } from '@crm/shared/upgrade/bridges';
import { forgetContact } from '../../core/channel-acts.ts';
import { bad } from '../../core/errors.ts';
import { emit } from '../../core/events.ts';
import { loadPhoneRule } from '../../core/phones.ts';
import type { Db, Sql } from '../../db.ts';
import { atomic } from '../engine/run.ts';
import { HIDDEN_NAME, type AddressCover } from '../guard/address.ts';
import { command } from './bridge.ts';
import { CHANNEL, chatOfPhone, grumble, phoneOfChat } from './kit.ts';
import { labelOf, nameIn } from './people.ts';

type Kind = 'personal' | 'group' | 'status' | 'channel' | 'self' | 'service';
const SERVERS: Record<string, Kind> = { 'g.us': 'group', broadcast: 'status', newsletter: 'channel', bot: 'service' };
/** Объявления самого сервиса и его помощник. */
const SERVICE = ['0', '16505361212', '13135550002'].map(chatOfPhone);
const PEOPLE = ['s.whatsapp.net', 'lid', 'hosted', 'hosted.lid'];

export interface Wanted {
  chat: string;
  /** Номер компании цифрами. */
  own: string;
  direct: boolean;
  /** Телефон собеседника цифрами, если сервис его назвал. */
  phone: string;
}
/** null: чат берём. Непонятное не берём: лучше пропустить, чем впустить группу. */
export function unwanted(x: Wanted): Kind | null {
  const server = x.chat.split('@')[1] ?? '';
  if (Object.hasOwn(SERVERS, server)) return SERVERS[server];
  if (SERVICE.includes(x.chat)) return 'service';
  if (!x.direct) return 'group';
  if (!PEOPLE.includes(server)) return 'service';
  return x.phone === x.own || phoneOfChat(x.chat) === x.own ? 'self' : null;
}
/** Один человек бывает записан под телефоном и под скрытым номером, поэтому ищем и по чату, и по телефону. */
export const isPersonal = async (db: Db, accountId: string, chat: string, phone: string): Promise<boolean> =>
  (await db`select 1 from messenger_skip where account_id = ${accountId} and (chat = ${chat} or (phone <> '' and phone = ${phone})) limit 1`).length > 0;
export const keepOut = async (db: Db, accountId: string, chat: string, kind: Kind): Promise<void> => void (await db`insert into messenger_skip (account_id, kind, chat) values (${accountId}, ${kind}, ${chat}) on conflict do nothing`);

/** Мост запоминает запрет. Не запомнил: запрет стоит и у нас, а мост узнает о нём при следующем запуске. */
export async function teach(door: BridgeDoor, word: 'deny' | 'allow', chats: string[], own: string, wait = 0): Promise<void> {
  if (own) for (const chat of chats) await command(door, `filter ${word} ${chat} ${own}`, wait).catch((e) => grumble(tr('команда не дошла'), e));
}
export const chatsOut = async (db: Db, accountId: string): Promise<string[]> => (await db<{ chat: string }[]>`select chat from messenger_skip where account_id = ${accountId} and chat <> ''`).map((x) => x.chat);

// ——— «Личное» ———

interface Target {
  chat: string;
  phone: string;
  name: string;
}
interface Talk {
  id: string;
  dialog_id: string;
  name: string;
  label: string;
  phone: string | null;
}
/** Переписка с этим человеком, которая уже здесь. */
const talksOf = (db: Db, account: string, t: Target) => db<Talk[]>`select id, dialog_id, name, label, phone from contacts where channel = ${CHANNEL} and account = ${account} and (address = ${t.chat} or (${t.phone} <> '' and (phone = ${t.phone} or address = ${`phone:${t.phone}`})))`;
/** Чат в «Личном»: подходит и по номеру чата, и по телефону. c: таблица contacts. */
const skipped = (db: Db) => db`exists (select 1 from messenger_skip s where s.account_id::text = c.account and (s.chat = c.address or (s.phone <> '' and (s.phone = c.phone or 'phone:' || s.phone = c.address))))`;
export const PERSONAL = mark('Этот чат убрали в «Личное»: ответ сюда не придёт. Напишите с телефона или попросите администратора вернуть чат');
/** Ответить сюда нельзя, и новых слов отсюда не будет. */
export const isShutChat = async (db: Db, contactId: string): Promise<boolean> => (await db`select 1 from contacts c where c.id = ${contactId} and c.channel = ${CHANNEL} and ${skipped(db)}`).length > 0;
/** Переписку оставили, а отвечать на неё здесь уже не будут: из «Без ответа» диалог уходит. Другие адреса этого клиента ждут по-прежнему. */
async function stopWaiting(tx: Db, ids: string[]): Promise<void> {
  const list = await tx<{ id: string }[]>`update dialogs d set waiting_since = (select min(m.at) from client_messages m join contacts c on c.id = m.contact_id where m.dialog_id = d.id and m.incoming and m.removed_at is null and m.created_at >= d.waiting_since and not (c.channel = ${CHANNEL} and ${skipped(tx)}))
    where d.id = any(${ids}::uuid[]) returning d.id`;
  for (const { id } of list) await emit(tx, 'push', { userIds: 'all', topic: `inbox:${id}` });
}
/** Записывает и возвращает чаты, о которых ещё не знает мост. wipe: стереть и то, что уже пришло. */
async function add(tx: Db, a: { id: string; account: string }, list: Target[], o: { wipe: boolean; userId: string }): Promise<{ added: number; chats: string[] }> {
  const chats: string[] = [];
  let added = 0;
  for (const t of list) {
    const [made] = await tx`insert into messenger_skip (account_id, kind, chat, phone, name, user_id) values (${a.id}, 'personal', ${t.chat}, ${t.phone}, ${t.name}, ${o.userId}) on conflict do nothing returning 1 as ok`;
    if (made) added++;
    chats.push(t.chat);
    const rooms = await tx<{ id: string; chat: string }[]>`select r.id, r.chat from messenger_rooms r left join messenger_people p on p.id = r.peer where r.account_id = ${a.id} and (r.chat = ${t.chat} or (${t.phone} <> '' and p.phone = ${t.phone}))`;
    for (const r of rooms) {
      if (r.chat !== t.chat) {
        await keepOut(tx, a.id, r.chat, 'personal');
        chats.push(r.chat);
      }
    }
    const talks = await talksOf(tx, a.account, t);
    if (!o.wipe) await stopWaiting(tx, [...new Set(talks.map((c) => c.dialog_id))]);
    else {
      for (const c of talks) await forgetContact(tx, c.id);
      await tx`delete from messenger_events where room_id = any(${rooms.map((r) => r.id)})`;
    }
  }
  return { added, chats: [...new Set(chats)] };
}
/** Телефоны цифрами. field: поле формы, у которого показать ошибку. */
export async function phonesOf(db: Db, list: string[], field: string): Promise<string[]> {
  const rule = await loadPhoneRule(db);
  return list.map((x) => x.trim()).filter(Boolean).map((raw) => {
    const digits = phoneKey(raw, rule);
    if (!/^[1-9]\d{6,14}$/.test(digits)) throw bad(tr('Номер «{phone}» не похож на телефон', { phone: raw.slice(0, 40) }), { [field]: tr('Впишите номер целиком, с кодом страны: {phone}', { phone: raw.slice(0, 40) }) });
    return digits;
  });
}
const byPhone = (phone: string, name = ''): Target => ({ chat: chatOfPhone(phone), phone, name });
/** Телефоны, которые вписали до входа: чужие сообщения не попадут в CRM с первой минуты. */
export const addPhones = async (tx: Db, a: { id: string; account: string }, phones: string[], userId: string): Promise<void> => void (await add(tx, a, phones.map((p) => byPhone(p)), { wipe: false, userId }));

/** known: с этими людьми уже переписывались, а что делать с перепиской, не сказано. Тогда ничего не меняется. */
export async function addPersonal(sql: Sql, a: { id: string; account: string }, x: AddPersonal, userId: string): Promise<{ added: number; chats: string[]; known?: Talk[] }> {
  const phones = await phonesOf(sql, x.phones ?? [], 'phones');
  return atomic(sql, async (tx) => {
    const people = await tx<{ id: string; profile: Record<string, unknown>; phone: string | null; chat: string | null }[]>`select p.*, (select r.chat from messenger_rooms r where r.peer = p.id and r.account_id = ${a.id} limit 1) as chat from messenger_people p where p.id = any(${x.contacts ?? []})`;
    const known = new Map((await tx<{ phone: string; profile: Record<string, unknown> }[]>`select phone, profile from messenger_people where phone = any(${phones})`).map((p) => [p.phone, nameIn(p.profile)]));
    const picked = people.map((p): Target => (p.phone ? byPhone(p.phone, nameIn(p.profile)) : { chat: p.chat ?? lidOf(p.id), phone: '', name: nameIn(p.profile) || labelOf(p.id) })).filter((t) => t.chat);
    const list = [...phones.map((p) => byPhone(p, known.get(p))), ...picked];
    if (x.wipe === undefined) {
      const talks = (await Promise.all(list.map((t) => talksOf(tx, a.account, t)))).flat();
      if (talks.length) return { added: 0, chats: [], known: talks };
    }
    return add(tx, a, list, { wipe: !!x.wipe, userId });
  });
}
const lidOf = (id: string): string => { const m = /^@whatsapp_lid-(\d+):/.exec(id); return m ? `${m[1]}@lid` : ''; };
/** «Убрать из CRM и больше не брать» из самого диалога: все его чаты этого канала. */
export async function addDialog(tx: Db, a: { id: string; account: string }, chat: string, o: { wipe: boolean; userId: string }): Promise<{ added: number; chats: string[] }> {
  const [p] = await tx<{ id: string; profile: Record<string, unknown>; phone: string | null }[]>`select p.* from messenger_rooms r join messenger_people p on p.id = r.peer where r.account_id = ${a.id} and r.chat = ${chat} limit 1`;
  const phone = p?.phone ?? phoneOfChat(chat);
  return add(tx, a, [{ chat, phone, name: nameIn(p?.profile) || (phone ? '' : labelOf(chat)) }], o);
}

/** Имя и телефон глазами того, кто смотрит: право на настройки не открывает телефоны, закрытые его роли. */
const seenBy = (cover: AddressCover, x: { name: string; phone: string }): { name: string; phone: string } => { const { name, phone } = cover.contact({ channel: CHANNEL, address: '', label: '', ...x }); return { name, phone }; };
/** Строка без имени и телефона: второй чат того же человека. Отдельно её не показываем. */
export const personalOf = async (db: Db, accountId: string, cover: AddressCover): Promise<PersonalChat[]> =>
  (await db<{ id: string; name: string; phone: string; at: Date; by: string | null }[]>`select s.id, s.name, s.phone, s.created_at as at, u.name as by from messenger_skip s left join users u on u.id = s.user_id
    where s.account_id = ${accountId} and s.kind = 'personal' and (s.name <> '' or s.phone <> '') order by s.created_at desc, s.id desc`).map((x) => ({ id: x.id, ...seenBy(cover, { name: x.name, phone: x.phone && `+${x.phone}` }), at: x.at.toISOString(), by: x.by }));
/** Снова брать. Возвращает чаты, запрет на которые снят. null: такой записи нет. */
export async function takeBack(tx: Db, accountId: string, id: string): Promise<string[] | null> {
  const [s] = await tx<{ chat: string; phone: string }[]>`delete from messenger_skip where id = ${id} and account_id = ${accountId} and kind = 'personal' returning chat, phone`;
  if (!s) return null;
  const more = s.phone ? await tx<{ chat: string }[]>`delete from messenger_skip s using messenger_rooms r, messenger_people p where s.account_id = ${accountId} and s.kind = 'personal' and s.phone = '' and s.name = '' and r.account_id = s.account_id and r.chat = s.chat and p.id = r.peer and p.phone = ${s.phone} returning s.chat` : [];
  // Чат, которого ещё не брали, комнаты не имеет: о нём известно только из запрета.
  const lost = s.phone ? await tx<{ chat: string }[]>`delete from messenger_skip s where s.account_id = ${accountId} and s.kind = 'personal' and s.phone = '' and s.name = '' and exists (select 1 from messenger_people p where p.phone = ${s.phone} and p.id = '@whatsapp_lid-' || split_part(s.chat, '@', 1) || ':crm.local') returning s.chat` : [];
  return [...new Set([s, ...more, ...lost].map((x) => x.chat).filter(Boolean))];
}

/** Контакты телефона: из них выбирают «Личное». Своих чатов у большинства ещё нет. */
export async function findContacts(db: Db, a: { id: string; account: string }, text: string, cover: AddressCover): Promise<PhoneContact[]> {
  const q = text.trim();
  if (q.length < 2) return [];
  const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
  // По номеру ищем, только если вписали номер: в имени тоже бывают цифры.
  const digits = /^[+\d\s().-]+$/.test(q) ? q.replace(/\D/g, '').replace(/^(00|0)/, '') : '';
  // Закрытый телефон по частям не подбирают: находится только номер, вписанный целиком.
  const byName = cover.any ? db`(p.profile ->> 'displayname' ilike ${like} and p.profile ->> 'displayname' !~ ${HIDDEN_NAME})` : db`p.profile ->> 'displayname' ilike ${like}`;
  const byNumber = digits.length < 2 ? db`false` : cover.any ? db`p.phone = ${digits}` : db`p.phone like ${`%${digits}%`}`;
  const list = await db<{ id: string; profile: Record<string, unknown>; phone: string | null; personal: boolean; inbox: boolean }[]>`select * from (select distinct on (coalesce(p.phone, p.id)) p.id, p.profile, p.phone,
      exists (select 1 from messenger_skip s where s.account_id = ${a.id} and ((s.phone <> '' and s.phone = p.phone) or s.chat = r.chat)) as personal,
      exists (select 1 from contacts c join messenger_rooms x on x.chat = c.address and x.account_id = ${a.id} join messenger_people y on y.id = x.peer where c.channel = ${CHANNEL} and c.account = ${a.account} and (y.id = p.id or y.phone = p.phone)) as inbox
    from messenger_people p left join messenger_rooms r on r.peer = p.id and r.account_id = ${a.id}
    where ${byName} or ${byNumber} order by coalesce(p.phone, p.id), r.chat nulls last, p.id) q order by q.profile ->> 'displayname' limit 50`;
  return list.map((p) => ({ id: p.id, ...seenBy(cover, { name: nameIn(p.profile) || (p.phone ? '' : labelOf(p.id)), phone: p.phone ? `+${p.phone}` : '' }), personal: p.personal, inbox: p.inbox }));
}
