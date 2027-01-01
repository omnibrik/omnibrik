// Чат у моста это комната. Здесь всё, что о ней нужно приёму и отправке: чья она, кто собеседник и берём ли мы его.
import { randomBytes } from 'node:crypto';
import type { Db } from '../../db.ts';
import { netFor, type Net } from './nets/index.ts';
import { personOf, type Person } from './people.ts';

/** Запись о создании чата в messenger_rooms.state: она есть, только если его открыл мост. */
export const CREATED = 'm.room.create ';
export const newEvent = (): string => `$${randomBytes(18).toString('base64url')}`;

export interface Room {
  id: string;
  net: Net;
  account_id: string;
  /** То же, что contacts.account. */
  account: string;
  /** То же, что contacts.address. */
  chat: string;
  peer: string;
  data: Record<string, string>;
  person: Person;
  /** Чат в «Личном». */
  personal: boolean;
  /** Номер отключён или из него вышли. */
  off: boolean;
  /** То или другое: мосту отвечаем «принято», но не пишем ничего. */
  quiet: boolean;
}
export async function loadRoom(db: Db, id: string): Promise<Room | null> {
  const [r] = await db`select r.id, r.account_id, r.chat, r.peer, a.channel, a.account, a.data, p.profile, p.phone, p.nick, (a.archived_at is not null or coalesce(n.state, 'new') = 'new') as off, exists (select 1 from messenger_skip s where s.account_id = r.account_id and (s.chat = r.chat or (s.phone <> '' and s.phone = p.phone) or (s.nick <> '' and s.nick = lower(p.nick)))) as personal
    from messenger_rooms r join channel_accounts a on a.id = r.account_id left join messenger_accounts n on n.account_id = a.id left join messenger_people p on p.id = r.peer where r.id = ${id}`;
  const net = r ? netFor(r.channel) : null;
  return net ? { id: r.id, net, account_id: r.account_id, account: r.account, chat: r.chat, peer: r.peer, data: r.data, person: personOf(net, r.chat, r as never), personal: r.personal, off: r.off, quiet: r.personal || r.off } : null;
}
