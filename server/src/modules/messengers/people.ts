// Люди: собеседники и контакты телефона. После входа мост присылает их сотнями и мелкими запросами, поэтому здесь по одной записи на запрос, без журнала и лишних чтений.
// Вместе с ними он называет и посторонних: всех, кто есть в группах. Их карточки живут не дольше десяти минут: forgetIdle.
import type { BridgeDoor } from '@crm/shared/upgrade/bridges';
import { changeAddress } from '../../core/channels.ts';
import type { Db, Sql } from '../../db.ts';
import { atomic } from '../engine/run.ts';
import { hiddenLabel } from '../guard/address.ts';
import { manage } from './bridge.ts';
import { tail, userOf, type Wire } from './kit.ts';
import type { Net } from './nets/index.ts';

const IDS = 'com.beeper.bridge.identifiers';
const BOT = 'com.beeper.bridge.is_network_bot';
/** Остальное мост пишет для себя, а CRM оно не нужно. */
const KEPT = ['displayname', IDS, BOT];

export const labelOf = (id: string): string => hiddenLabel(tail(id));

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
  return { name: net.person(p?.profile).name, phone, nick, label: nick ? `@${nick}` : phone ? `+${phone}` : labelOf(chat) };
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
      nick = ${key === IDS ? sql`excluded.nick` : sql`messenger_people.nick`}, bot = ${key === BOT ? sql`excluded.bot` : sql`messenger_people.bot`}, updated_at = now()`;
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
  // Имя могли назвать заново, а телефон мост повторяет, только когда он сменился.
  if ((await sql`select 1 from messenger_people where id = ${id} and profile ? ${IDS}`).length) return;
  const r = await manage(door, 'GET', `/resolve_identifier/${encodeURIComponent(id)}`, userOf(accountId), { wait: 3000 }).catch(() => null);
  if (!r) return;
  if (typeof r.name === 'string') await takeProfile(sql, net, id, 'displayname', r.name);
  if (Array.isArray(r.identifiers)) await takeProfile(sql, net, id, IDS, r.identifiers);
}

// ——— Кого забываем ———

const alone = (db: Db) => db`not exists (select 1 from messenger_rooms r where r.peer = p.id)`;
/** Вместе с последним номером сети уходят и контакты его телефона. Те, с кем переписывались, остаются подписью к переписке. */
export const forgetPeople = async (db: Db, net: Net): Promise<void> => void (await db`delete from messenger_people p where p.id ~ ${net.ghost.source} and ${alone(db)}`);
/** Администраторы группы, которую не взяли: мост рассказал о них только ради неё. Остальных её участников он не называет, их уберёт forgetIdle. */
export const forgetStrangers = async (db: Db, ids: string[]): Promise<void> => void (ids.length && (await db`delete from messenger_people p where p.id = any(${ids}) and not p.contact and p.updated_at > now() - interval '1 minute' and ${alone(db)}`));

/** Уборка идёт раз в минуту, поэтому срок на минуту короче обещанных десяти. Совсем не хранить нельзя: о новом клиенте мост рассказывает раньше, чем открывает его чат. */
const IDLE = '9 minutes';
/** Второй чат человека из «Личного» узнаём по телефону в его карточке: без неё чат не вернуть. */
async function personalPeers(db: Db, net: Net): Promise<string[]> {
  return (await db<{ chat: string }[]>`select s.chat from messenger_skip s join channel_accounts a on a.id = s.account_id where a.channel = ${net.channel} and s.kind = 'personal' and s.chat <> ''`).map((x) => net.peerOf(x.chat));
}
const idle = (db: Db, net: Net, kept: string[]) => db`p.seen_at < now() - ${IDLE}::interval and not p.contact and p.id ~ ${net.ghost.source} and p.id <> all(${kept}) and ${alone(db)}`;
/** Контакты телефона глазами моста. Чужих людей из групп в этом списке нет. */
async function keepContacts(sql: Sql, net: Net, list: Wire[]): Promise<void> {
  const people = list.flatMap((x) => (typeof x.mxid === 'string' && net.ghost.test(x.mxid) ? [{ id: x.mxid, profile: { displayname: String(x.name ?? '').slice(0, 200), [IDS]: Array.isArray(x.identifiers) ? x.identifiers.filter((i: unknown) => typeof i === 'string').slice(0, 10) : [] } }] : []))
    .map((x) => ({ ...x, phone: net.person(x.profile).phone || null, nick: net.person(x.profile).nick || null }));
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
  await sql`delete from messenger_people p where ${idle(sql, net, kept)}`;
}
