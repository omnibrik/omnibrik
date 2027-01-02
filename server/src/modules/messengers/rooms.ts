// Чат у моста это комната. Здесь всё, что о ней нужно приёму и отправке: чья она, кто собеседник и берём ли мы его.
import { randomBytes } from 'node:crypto';
import type { Db } from '../../db.ts';
import { netFor, type Net } from './nets/index.ts';
import { personOf, type Person } from './people.ts';

/** Запись о создании чата в messenger_rooms.state: она есть, только если его открыл мост. */
export const CREATED = 'm.room.create ';
export const newEvent = (): string => `$${randomBytes(18).toString('base64url')}`;

/** Чат ещё лежит в «Запросах». state: messenger_rooms.state. */
export const asking = (db: Db) => db`coalesce((select bool_or(x.value #>> '{content,channel,com.beeper.message_request}' = 'true') from jsonb_each(r.state) x where x.key like 'm.bridge %'), false)`;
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
  /** @имя нашего аккаунта без «@». Пусто: сеть его не даёт. */
  mine: string;
  /** Это ещё запрос на переписку: мы на него не ответили и его не приняли. Признак ставит и снимает сам мост. */
  asks: boolean;
  /** Мост о собеседнике уже рассказывал. Нет: карточка стёрлась, и напомнить о нём нужно попросить. */
  known: boolean;
  /** Написанное раньше не берём: messenger_accounts.take_from. */
  from: Date | null;
  /** Когда начался нынешний вход в аккаунт: после него мост присылает последние сообщения заново. */
  entered: Date | null;
  /** Когда CRM узнала об этом чате. */
  made: Date;
  /** Чат в «Личном». */
  personal: boolean;
  /** Номер отключён или из него вышли. */
  off: boolean;
  /** То или другое: мосту отвечаем «принято», но не пишем ничего. */
  quiet: boolean;
}
export async function loadRoom(db: Db, id: string): Promise<Room | null> {
  const [r] = await db`select r.id, r.account_id, r.chat, r.peer, r.created_at as made, a.channel, a.account, a.data, p.profile, p.phone, p.nick, coalesce(n.nick, '') as mine, ${asking(db)} as asks, p.id is not null as known, n.take_from as "from", (n.login ->> 'startedAt')::timestamptz as entered, (a.archived_at is not null or coalesce(n.state, 'new') = 'new') as off, exists (select 1 from messenger_skip s where s.account_id = r.account_id and (s.chat = r.chat or (s.phone <> '' and s.phone = p.phone) or (s.nick <> '' and s.nick = lower(p.nick)))) as personal
    from messenger_rooms r join channel_accounts a on a.id = r.account_id left join messenger_accounts n on n.account_id = a.id left join messenger_people p on p.id = r.peer where r.id = ${id}`;
  const net = r ? netFor(r.channel) : null;
  return net ? { id: r.id, net, account_id: r.account_id, account: r.account, chat: r.chat, peer: r.peer, data: r.data, person: personOf(net, r.chat, r as never), mine: r.mine, asks: r.asks, known: r.known, from: r.from, entered: r.entered, made: r.made, personal: r.personal, off: r.off, quiet: r.personal || r.off } : null;
}
