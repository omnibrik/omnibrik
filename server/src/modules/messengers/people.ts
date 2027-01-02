// Люди: собеседники и контакты телефона. После входа мост присылает их сотнями и мелкими запросами, поэтому здесь по одной записи на запрос, без журнала и лишних чтений.
// Вместе с ними он называет и посторонних: всех, кто есть в группах. Их карточки живут не дольше десяти минут: forgetIdle. От ботов остаётся только признак.
import type { BridgeDoor } from '@crm/shared/upgrade/bridges';
import { changeAddress } from '../../core/channels.ts';
import type { Db, Fragment, Sql } from '../../db.ts';
import { atomic } from '../engine/run.ts';
import { hiddenLabel, namelessLabel } from '../guard/address.ts';
import { manage } from './bridge.ts';
import { tail, userOf, type Wire } from './kit.ts';
import type { Net } from './nets/index.ts';

const IDS = 'com.beeper.bridge.identifiers';
export const BOT = 'com.beeper.bridge.is_network_bot';
/** Остальное мост пишет для себя, а CRM оно не нужно. */
const KEPT = ['displayname', IDS, BOT];

/** Подпись тому, о ком не известно ничего, кроме внутреннего номера. */
export const labelOf = (net: Net, id: string): string => (net.unnamed === 'name' ? namelessLabel : hiddenLabel)(tail(id));

export interface Person {
  name: string;
  /** Цифрами. Пусто: сервис его не назвал. */
  phone: string;
  /** Без «@». */
  nick: string;
  /** Как показать адрес: сам он внутренний номер чата. */
  label: string;
}
interface Card {
  profile: Record<string, unknown> | null;
  phone: string | null;
  nick: string | null;
}
export const personOf = (net: Net, chat: string, p: Card | undefined): Person => {
  const phone = p?.phone ?? net.phoneOf(chat);
  const nick = p?.nick ?? '';
  return { name: net.person(p?.profile).name, phone, nick, label: nick ? `@${nick}` : phone ? `+${phone}` : labelOf(net, chat) };
};
export async function loadPerson(db: Db, net: Net, id: string, chat: string): Promise<Person> {
  const [p] = await db<Card[]>`select profile, phone, nick from messenger_people where id = ${id}`;
  return personOf(net, chat, p);
}
export const profileOf = async (db: Db, id: string): Promise<Record<string, unknown>> => (await db<{ profile: Record<string, unknown> }[]>`select profile from messenger_people where id = ${id}`)[0]?.profile ?? {};

/** Мост рассказал о человеке. Если с ним уже переписываются, в диалоге появится новое имя или телефон. */
export async function takeProfile(sql: Sql, net: Net, id: string, key: string, value: unknown): Promise<void> {
  if (!KEPT.includes(key)) return;
  const said = net.person({ [key]: value });
  const phone = said.phone || net.phoneOf(net.chatOf(id)) || null;
  await sql`insert into messenger_people (id, profile, phone, nick, bot) values (${id}, ${sql.json({ [key]: value ?? null } as never)}, ${phone}, ${said.nick || null}, ${said.bot})
    on conflict (id) do update set profile = messenger_people.profile || excluded.profile, phone = coalesce(excluded.phone, messenger_people.phone),
      nick = ${key === IDS ? sql`excluded.nick` : sql`messenger_people.nick`}, bot = ${key === BOT ? sql`excluded.bot` : sql`messenger_people.bot`}, seen_at = least(messenger_people.seen_at, now()), updated_at = now()`;
  if (key === IDS && said.nick) await takeNick(sql, net, id, said.nick);
  await relabel(sql, net, id);
}
/** @имя у сети одно на всех: раз оно у этого человека, у прежнего владельца его больше нет. Иначе в списке было бы двое с одним именем, а сообщение по нему ушло бы не тому. */
async function takeNick(sql: Sql, net: Net, id: string, nick: string): Promise<void> {
  for (const x of await sql<{ id: string }[]>`update messenger_people set nick = null where lower(nick) = ${nick.toLowerCase()} and id <> ${id} and id ~ ${net.ghost.source} returning id`) await relabel(sql, net, x.id);
}
/** С человеком переписываются: в диалоге появится то, что о нём известно сейчас. */
async function relabel(sql: Sql, net: Net, id: string): Promise<void> {
  const rooms = await sql<{ chat: string; account: string }[]>`select r.chat, a.account from messenger_rooms r join channel_accounts a on a.id = r.account_id where r.peer = ${id}`;
  for (const r of rooms) {
    await atomic(sql, async (tx) => {
      const p = await loadPerson(tx, net, id, r.chat);
      await changeAddress(tx, { channel: net.channel, account: r.account, from: r.chat, to: r.chat, label: p.label, name: p.name, ...(p.phone ? { phone: `+${p.phone}` } : {}) });
    });
  }
}
/** Человек написал, а карточки нет: она была и стёрлась, и второй раз мост сам о нём не расскажет. Отвечает он из своей базы, сеть об этом не спрашивает. Не ответил: чат всё равно берём. */
export async function needPerson(sql: Sql, net: Net, door: BridgeDoor, accountId: string, chat: string): Promise<void> {
  const id = net.peerOf(chat);
  const [known] = await sql<{ bot: boolean; told: boolean; full: boolean }[]>`select bot, profile ? ${BOT} as told, profile ? ${IDS} as full from messenger_people where id = ${id}`;
  // Бота не берём, и имя его не нужно. Имя человека могли назвать заново, а телефон мост повторяет, только когда он сменился.
  if (known?.bot || known?.full) return;
  const r = await manage(door, 'GET', `/resolve_identifier/${encodeURIComponent(id)}`, userOf(accountId), { wait: 3000 }).catch(() => null);
  if (!r) return;
  if (typeof r.name === 'string') await takeProfile(sql, net, id, 'displayname', r.name);
  if (Array.isArray(r.identifiers)) await takeProfile(sql, net, id, IDS, r.identifiers);
  // Признака бота в ответе нет. Не знаем его и сами, потому что CRM вернули из копии: решает @имя, а телефона у ботов не бывает.
  const said = net.person({ [IDS]: r.identifiers });
  if (!known?.told && !said.phone && net.botNick?.test(said.nick)) await takeProfile(sql, net, id, BOT, true);
}

/**
 * Человек по @имени там, где чат по имени не открыть: Net.search. Поиск приносит и похожих, поэтому берём только того, чьё имя совпало целиком. Бот это или нет, он не говорит.
 * null: такого нет. Пусто: он есть, но внутреннего номера у него ещё нет, и чат с ним не открыть.
 */
export async function findByNick(net: Net, door: BridgeDoor, accountId: string, nick: string): Promise<string | null> {
  const r = await manage(door, 'POST', '/search_users', userOf(accountId), { body: { query: nick }, wait: 30_000 });
  const who = (Array.isArray(r.results) ? (r.results as Wire[]) : []).find((x) => net.person({ [IDS]: x.identifiers }).nick.toLowerCase() === nick.toLowerCase());
  return who ? net.chatOf(String(who.mxid ?? '')) : null;
}

// ——— Кого забываем ———

/** С этим человеком не переписываются. Там, где мост сам отдаёт старые чаты (Net.past), чат ещё не переписка: в CRM из него могло не попасть ничего, и имя тогда тоже не храним. */
const alone = (db: Db, net?: Net) => db`not exists (select 1 from messenger_rooms r where r.peer = p.id ${net?.past ? db`and exists (select 1 from contacts c join channel_accounts a on a.channel = c.channel and a.account = c.account where a.id = r.account_id and c.address = r.chat)` : db``})`;
/**
 * Стирает карточки. Кто бот, мост говорит один раз: забудь мы это, и его письма, иногда с кодами, попали бы к сотрудникам. Поэтому от бота остаётся признак без имени и @имени.
 * То же с человеком, чьё @имя кончается как у бота: иначе без карточки его приняли бы за бота.
 */
async function wipe(db: Db, net: Net, which: Fragment): Promise<void> {
  await db`update messenger_people p set profile = jsonb_build_object(${BOT}::text, p.bot), phone = null, nick = null, seen_at = 'infinity' where ${which} and (p.bot ${net.botNick ? db`or (p.profile ? ${BOT} and p.nick ~* ${net.botNick.source})` : db``})`;
  await db`delete from messenger_people p where ${which} and p.seen_at <> 'infinity'`;
}
/** Вместе с последним номером сети уходят и контакты его телефона. Те, с кем переписывались, остаются подписью к переписке. */
export const forgetPeople = (db: Db, net: Net): Promise<void> => wipe(db, net, db`p.id ~ ${net.ghost.source} and ${alone(db, net)}`);
/** Администраторы группы, которую не взяли: мост рассказал о них только ради неё. Остальных её участников он не называет, их уберёт forgetIdle. */
export const forgetStrangers = async (db: Db, ids: string[]): Promise<void> => void (ids.length && (await db`delete from messenger_people p where p.id = any(${ids}) and not p.contact and p.updated_at > now() - interval '1 minute' and ${alone(db)}`));

/** Уборка идёт раз в минуту, поэтому срок на минуту короче обещанных десяти. Совсем не хранить нельзя: о новом клиенте мост рассказывает раньше, чем открывает его чат. */
const IDLE = '9 minutes';
/** Второй чат человека из «Личного» узнаём по телефону в его карточке: без неё чат не вернуть. */
async function personalPeers(db: Db, net: Net): Promise<string[]> {
  return (await db<{ chat: string }[]>`select s.chat from messenger_skip s join channel_accounts a on a.id = s.account_id where a.channel = ${net.channel} and s.kind = 'personal' and s.chat <> ''`).map((x) => net.peerOf(x.chat));
}
const idle = (db: Db, net: Net, kept: string[]) => db`p.seen_at < now() - ${IDLE}::interval and not p.contact and p.id ~ ${net.ghost.source} and p.id <> all(${kept}) and ${alone(db, net)}`;
/** Контакт телефона: карточка того же вида, что и в базе. */
export interface Contact {
  id: string;
  profile: Record<string, unknown>;
  phone: string | null;
  nick: string | null;
}
/** Контакты телефона глазами моста. Чужих людей из групп в этом списке нет. */
const contactsIn = (net: Net, list: Wire[]): Contact[] => list.flatMap((x) => (typeof x.mxid === 'string' && net.ghost.test(x.mxid) ? [{ id: x.mxid, profile: { displayname: String(x.name ?? '').slice(0, 200), [IDS]: Array.isArray(x.identifiers) ? x.identifiers.filter((i: unknown) => typeof i === 'string').slice(0, 10) : [] } }] : []))
  .map((x) => ({ ...x, phone: net.person(x.profile).phone || null, nick: net.person(x.profile).nick || null }));
/** Столько помним ответ моста о контактах: сеть он спрашивает не чаще. */
const BOOK = 10 * 60_000;
const books = new Map<string, { list: Contact[]; gone: NodeJS.Timeout }>();
/** Контакты телефона у сети, которая хранит их сама. В базу они не попадают: лежат в памяти, пока человек выбирает «Личное». null: мост не ответил. */
export async function bookOf(net: Net, door: BridgeDoor | null, accountId: string): Promise<Contact[] | null> {
  const had = books.get(accountId);
  if (had) return had.list;
  const r = door && (await manage(door, 'GET', '/contacts', userOf(accountId), { wait: 30_000 }).catch(() => null));
  if (!Array.isArray(r?.contacts)) return null;
  const list = contactsIn(net, r.contacts as Wire[]);
  clearTimeout(books.get(accountId)?.gone);
  books.set(accountId, { list, gone: setTimeout(() => books.delete(accountId), BOOK).unref() });
  return list;
}
/** Вошли или вышли: контакты уже не те. */
export const forgetBook = (accountId: string): void => { clearTimeout(books.get(accountId)?.gone); books.delete(accountId); };
async function keepContacts(sql: Sql, net: Net, list: Wire[]): Promise<void> {
  const people = contactsIn(net, list);
  if (!people.length) return;
  await atomic(sql, async (tx) => {
    // Карточку могли стереть, пока мост не отвечал: она возвращается отсюда.
    await tx`insert into messenger_people (id, profile, phone, nick, contact) select x.id, x.profile, x.phone, x.nick, true from jsonb_to_recordset(${tx.json(people as never)}) as x(id text, profile jsonb, phone text, nick text) on conflict (id) do update set contact = true`;
    // Один человек записан у моста и под телефоном, и под скрытым номером, а в списке он один раз.
    await tx`update messenger_people p set contact = true where not p.contact and p.phone = any(${people.flatMap((x) => x.phone ?? [])}) and p.id ~ ${net.ghost.source}`;
  });
}
/**
 * Раз в минуту у того, кто держит сокет: стирает карточки людей, с которыми нет чата. Контакты телефона, если сеть хранит их здесь, остаются: кто из людей контакт, знает мост.
 * seen: чьи контакты уже сверены. Мост не ответил: чужих стираем всё равно, а контакты вернутся с первым же его ответом.
 */
export async function forgetIdle(sql: Sql, net: Net, door: BridgeDoor, seen: Set<string>): Promise<void> {
  const kept = await personalPeers(sql, net);
  if (net.contacts === 'here') {
    const due = (await sql`select 1 from messenger_people p where ${idle(sql, net, kept)} limit 1`).length > 0;
    for (const { id, on } of await sql<{ id: string; on: boolean }[]>`select a.id, m.state = 'on' as on from messenger_accounts m join channel_accounts a on a.id = m.account_id where m.net = ${net.id} and m.own <> '' and a.archived_at is null`) {
      if (on && seen.has(id) && !due) continue;
      const r = on ? await manage(door, 'GET', '/contacts', userOf(id), { wait: 10_000 }).catch(() => null) : null;
      if (!Array.isArray(r?.contacts)) seen.delete(id);
      else {
        await keepContacts(sql, net, r.contacts as Wire[]);
        seen.add(id);
      }
    }
  }
  await wipe(sql, net, idle(sql, net, kept));
}
