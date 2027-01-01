// Люди: собеседники и контакты телефона. После входа мост присылает их сотнями и мелкими запросами, поэтому здесь по одной записи на запрос, без журнала и лишних чтений.
import { changeAddress } from '../../core/channels.ts';
import type { Db, Sql } from '../../db.ts';
import { atomic } from '../engine/run.ts';
import { hiddenLabel } from '../guard/address.ts';
import { CHANNEL, phoneOfChat, tail } from './kit.ts';

const IDS = 'com.beeper.bridge.identifiers';
/** Остальное мост пишет для себя, а CRM оно не нужно. */
const KEPT = ['displayname', IDS];

export const labelOf = (id: string): string => hiddenLabel(tail(id));
/** Мост пишет «-», когда имени нет, а телефон со звёздочками сервис ставит вместо него: это подпись, не имя. */
export const nameIn = (profile: Record<string, unknown> | null | undefined): string => { const name = String(profile?.displayname ?? '').trim(); return name === '-' || name.includes('∙') ? '' : name; };
const phoneIn = (ids: unknown): string | null => {
  const tel = Array.isArray(ids) ? ids.find((x): x is string => typeof x === 'string' && /^tel:\+?\d{5,20}$/.test(x)) : undefined;
  return tel ? tel.replace(/\D/g, '') : null;
};

export interface Person {
  name: string;
  /** Цифрами. Пусто: сервис его не назвал. */
  phone: string;
  /** Как показать адрес: сам он внутренний номер чата. */
  label: string;
}
export const personOf = (chat: string, p: { profile: Record<string, unknown> | null; phone: string | null } | undefined): Person => {
  const phone = p?.phone ?? phoneOfChat(chat);
  return { name: nameIn(p?.profile), phone, label: phone ? `+${phone}` : labelOf(chat) };
};
export async function loadPerson(db: Db, id: string, chat: string): Promise<Person> {
  const [p] = await db<{ profile: Record<string, unknown>; phone: string | null }[]>`select profile, phone from messenger_people where id = ${id}`;
  return personOf(chat, p);
}
export const profileOf = async (db: Db, id: string): Promise<Record<string, unknown>> => (await db<{ profile: Record<string, unknown> }[]>`select profile from messenger_people where id = ${id}`)[0]?.profile ?? {};

/** Мост рассказал о человеке. Если с ним уже переписываются, в диалоге появится новое имя или телефон. */
export async function takeProfile(sql: Sql, id: string, key: string, value: unknown): Promise<void> {
  if (!KEPT.includes(key)) return;
  const phone = (key === IDS ? phoneIn(value) : null) ?? /^@whatsapp_(\d{5,20}):/.exec(id)?.[1] ?? null;
  await sql`insert into messenger_people (id, profile, phone) values (${id}, ${sql.json({ [key]: value ?? null } as never)}, ${phone})
    on conflict (id) do update set profile = messenger_people.profile || excluded.profile, phone = coalesce(excluded.phone, messenger_people.phone), updated_at = now()`;
  const rooms = await sql<{ chat: string; account: string }[]>`select r.chat, a.account from messenger_rooms r join channel_accounts a on a.id = r.account_id where r.peer = ${id}`;
  for (const r of rooms) {
    await atomic(sql, async (tx) => {
      const p = await loadPerson(tx, id, r.chat);
      await changeAddress(tx, { channel: CHANNEL, account: r.account, from: r.chat, to: r.chat, label: p.label, name: p.name, ...(p.phone ? { phone: `+${p.phone}` } : {}) });
    });
  }
}
/** Вместе с последним номером уходят и контакты его телефона. Те, с кем переписывались, остаются подписью к переписке. */
export const forgetPeople = async (db: Db): Promise<void> => void (await db`delete from messenger_people p where not exists (select 1 from messenger_rooms r where r.peer = p.id)`);
/** Администраторы группы, которую не взяли: мост рассказал о них только ради неё. */
export const forgetStrangers = async (db: Db, ids: string[]): Promise<void> => void (ids.length && (await db`delete from messenger_people p where p.id = any(${ids}) and p.updated_at > now() - interval '1 minute' and not exists (select 1 from messenger_rooms r where r.peer = p.id)`));
