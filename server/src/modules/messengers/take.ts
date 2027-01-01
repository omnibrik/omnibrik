// Приём: что прислал мост и чем это становится во «Входящих». Каждый запрос это одна транзакция: упала она, мост повторит, и ничего не потеряется и не удвоится.
import { randomBytes } from 'node:crypto';
import type { Json } from '@crm/shared/fields';
import { phrase, told, tr, type Phrase } from '@crm/shared/i18n';
import { numberRules } from '@crm/shared/messengers';
import type { Call } from '@crm/shared/talk';
import type { BridgeDoor } from '@crm/shared/upgrade/bridges';
import { receiveAct } from '../../core/channel-acts.ts';
import { changeAddress, receive, setStatus } from '../../core/channels.ts';
import type { Db, Sql } from '../../db.ts';
import { pulseOf } from '../bridges/state.ts';
import { atomic } from '../engine/run.ts';
import { mapLink } from '../telegram/files.ts';
import { CHANNEL, isPerson, NET, phoneOfChat, userOf, type Wire } from './kit.ts';
import { sameFile, takeFile } from './media.ts';
import { loadPerson, personOf, type Person } from './people.ts';

export const newEvent = (): string => `$${randomBytes(18).toString('base64url')}`;

export interface Room {
  id: string;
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
  const [r] = await db`select r.id, r.account_id, r.chat, r.peer, a.account, a.data, p.profile, p.phone, (a.archived_at is not null or coalesce(n.state, 'new') = 'new') as off, exists (select 1 from messenger_skip s where s.account_id = r.account_id and (s.chat = r.chat or (s.phone <> '' and s.phone = p.phone))) as personal
    from messenger_rooms r join channel_accounts a on a.id = r.account_id left join messenger_accounts n on n.account_id = a.id left join messenger_people p on p.id = r.peer where r.id = ${id}`;
  return r ? { id: r.id, account_id: r.account_id, account: r.account, chat: r.chat, peer: r.peer, data: r.data, person: personOf(r.chat, r as never), personal: r.personal, off: r.off, quiet: r.personal || r.off } : null;
}

// ——— Содержимое ———

interface Said {
  text: string;
  file: string | null;
  /** Само содержимое видно только в телефоне, а это слова вместо него, до перевода: каждый прочитает их на своём языке. В text они стоят первой строкой. */
  hidden?: Phrase;
  call?: Partial<Call>;
}
const hidden = (words: Phrase, caption = ''): Said => ({ text: [told(words), caption].filter(Boolean).join('\n'), file: null, hidden: words });
const ONLY_THERE = phrase('Сообщение, которое видно только в WhatsApp');
const EXT = /\.[a-z0-9]{1,5}$/i;
/** Имя, которое дал файлу сам мост, по-английски и ничего не говорит. Настоящее имя документа остаётся. */
const nameOf = (type: string, c: Wire, mime: string) => (was: string): string => {
  const given = String(c.filename ?? '');
  if (given && !/^(image|video|audio|file)(\.[a-z0-9]+)?$/i.test(given)) return was;
  const ext = EXT.exec(given)?.[0] ?? { 'image/webp': '.webp', 'image/jpeg': '.jpg', 'audio/ogg': '.ogg', 'video/mp4': '.mp4' }[mime] ?? '';
  return `${type === 'm.sticker' ? tr('Стикер') : c['org.matrix.msc3245.voice'] ? tr('Голосовое') : c.msgtype === 'm.image' ? tr('Фото') : c.msgtype === 'm.video' ? tr('Видео') : c.msgtype === 'm.audio' ? tr('Аудио') : tr('Файл')}${ext}`;
};
/** Английские слова моста человеку не показываем: вместо них то, что из них следует. null: показывать нечего. */
function noticeOf(c: Wire): Said | null {
  const body = String(c.body ?? '');
  // Дальше приходят сами снимки, каждый своим сообщением.
  if (/^Sent an album/.test(body)) return null;
  if (c['fi.mau.whatsapp.undecryptable'] && /^Decrypting/.test(body)) return hidden(phrase('Сообщение ещё не открылось. Оно появится здесь само или останется только в телефоне'));
  const caption = /^(Failed to bridge|Old )/.test(body) ? body.split('\n\n').slice(1).join('\n\n').trim() : '';
  return hidden(/^Failed to bridge/.test(body) ? phrase('Вложение, которое видно только в WhatsApp: оно слишком большое или не скачалось') : ONLY_THERE, caption);
}
function placeText(c: Wire): string {
  const [first = '', ...rest] = String(c.body ?? '').replace(/^(Live location|Location): /, '').split('\n');
  const m = /^geo:(-?[\d.]+),(-?[\d.]+)/.exec(String(c.geo_uri ?? ''));
  const words = [first, ...rest].map((x) => x.trim()).filter((x) => x && !/^https?:\/\//.test(x) && !/^-?[\d.]+°/.test(x) && !/^Live updates/.test(x));
  return [words.join(', ') || tr('Место на карте'), m ? mapLink({ latitude: Number(m[1]), longitude: Number(m[2]) }) : ''].filter(Boolean).join('\n');
}
/** prefix: слово, с которого начинаются команды мосту. Мост сам вписывает его в приглашения в группу, а увидеть его не должен никто. */
async function contentOf(tx: Db, door: BridgeDoor, type: string, c: Wire, calls: 'wait' | 'note' | 'off'): Promise<Said | null> {
  const said = (text: string): Said => ({ text, file: null });
  const act = c['com.beeper.action_message'];
  if (act?.type === 'call') return calls === 'off' ? null : { text: '', file: null, call: { state: 'ended', missed: calls === 'wait' } };
  // «Включил таймер», «передал историю»: это о самом чате, а не слова человека.
  if (act) return null;
  const body = String(c.body ?? '');
  if (body.includes(door.prefix) || c['fi.mau.whatsapp.invite']) return hidden(ONLY_THERE);
  if (type !== 'm.sticker' && c.msgtype === 'm.notice') return noticeOf(c);
  // Пересланное мост заворачивает: своими словами сверху и настоящим сообщением внутри.
  const inner = c['org.matrix.msc4553.forwarded']?.content as Wire | undefined;
  if (inner?.msgtype) return contentOf(tx, door, type, { ...inner, 'org.matrix.msc3245.voice': inner['org.matrix.msc3245.voice'] ?? c['org.matrix.msc3245.voice'] }, calls);
  const poll = c['org.matrix.msc3381.poll.start'];
  if (poll) return said([tr('Опрос: {text}', { text: String(poll.question?.['org.matrix.msc1767.text'] ?? '') }), ...((c['fi.mau.whatsapp.poll']?.option_names ?? []) as unknown[]).map((x) => `• ${String(x)}`)].join('\n'));
  if (c.msgtype === 'm.location') return said(placeText(c));
  if (c.url === undefined) return body.trim() ? said(body) : null;
  const caption = c.filename && c.filename !== body && type !== 'm.sticker' ? body : '';
  const f = await takeFile(tx, c.url, nameOf(type, c, String(c.info?.mimetype ?? '').split(';')[0]));
  if (f) return { text: caption, file: f.id };
  return said([tr('Файл из сообщения не скачался. Попросите клиента прислать его ещё раз.'), caption].filter(Boolean).join('\n'));
}

// ——— События ———

export interface Came {
  user: string;
  type: string;
  txn: string;
  content: Wire;
  at: Date;
  /** Что удаляют. */
  redacts?: string;
}
interface Old {
  id: string;
  room_id: string;
  type: string;
  kind: string;
  out: boolean;
  target: string | null;
  sender: string;
  message_id: string | null;
  part: number;
  /** Номер, под которым это сообщение знает переписка: у сообщения из нескольких частей он один. */
  whole: string | null;
}
const eventAt = async (tx: Db, room: string, id: unknown): Promise<Old | null> =>
  id ? ((await tx<Old[]>`select e.id, e.room_id, e.type, e.kind, e.out, e.target, e.sender, e.message_id, e.part, m.external_id as whole from messenger_events e left join client_messages m on m.id = e.message_id where e.id = ${String(id)} and e.room_id = ${room}`)[0] ?? null) : null;

/** Записывает событие и всё, что из него следует. Повтор с тем же номером запроса отвечает прежним id. */
export async function takeEvent(sql: Sql, door: BridgeDoor, room: Room, e: Came): Promise<string> {
  const c = e.content;
  const out = !isPerson(e.user) && e.user === userOf(room.account_id);
  const link = c['m.relates_to'] as Wire | undefined;
  const talks = e.type === 'm.room.message' || e.type === 'm.sticker';
  const type = e.redacts ? 'remove' : e.type === 'm.reaction' ? 'react' : !talks ? 'other' : link?.rel_type === 'm.replace' ? 'edit' : 'message';
  const target = type === 'message' || type === 'other' ? null : String(e.redacts ?? link?.event_id ?? '') || null;
  const kind = type === 'react' ? '' : e.type === 'm.sticker' ? 'm.sticker' : String(c.msgtype ?? '').slice(0, 40);
  return atomic(sql, async (tx) => {
    const id = newEvent();
    // Время записи по здешним часам: с ним сравнивают запуск моста, а база бывает и на другом сервере.
    const [fresh] = await tx`insert into messenger_events ${tx({ id, room_id: room.id, sender: e.user, type, kind, out, target, txn: e.txn, at: e.at, created_at: new Date() })} on conflict (sender, txn) where txn is not null do nothing returning 1 as ok`;
    if (!fresh) return (await tx<{ id: string }[]>`select id from messenger_events where sender = ${e.user} and txn = ${e.txn}`)[0].id;
    const place = { channel: CHANNEL, account: room.account, address: room.chat };
    const rules = numberRules(room.data);
    // Сам мост пишет только о себе. Удаляет он то, у чего вышел срок.
    if (type !== 'remove' && !out && !isPerson(e.user)) return id;
    if (type === 'message') {
      const said = await contentOf(tx, door, e.type, c, out ? 'off' : rules.calls);
      if (!said) return id;
      const twin = said.call ? null : await sameBefore(tx, room.id, e, kind, said);
      if (twin) {
        await tx`update messenger_events set message_id = ${twin} where id = ${id}`;
        return id;
      }
      const quoted = await eventAt(tx, room.id, link?.['m.in_reply_to']?.event_id);
      const p = room.person;
      const r = await receive(tx, {
        ...place, label: p.label, name: p.name, text: said.text, files: said.file ? [said.file] : [], externalId: id, at: e.at, out, ...(said.call ? { call: said.call } : {}),
        ...(quoted?.whole ? { replyTo: [quoted.whole] } : {}), ...(p.phone ? { confirmed: { phone: `+${p.phone}` } } : {}), meta: { ...(out ? { byPhone: true } : {}), ...(said.hidden ? { hidden: 'phone', words: { ...said.hidden } } : {}) } as Record<string, Json>,
      });
      await tx`update messenger_events set message_id = ${r.messageId} where id = ${id}`;
      return id;
    }
    const about = await eventAt(tx, room.id, target);
    if (!about) return id;
    if (type === 'edit') {
      // Текст у сообщения из нескольких частей живёт в первой.
      if (!about.whole || about.part) return id;
      const fresh = (c['m.new_content'] ?? c) as Wire;
      const said = await contentOf(tx, door, e.type, fresh, 'off');
      if (!said) return id;
      const reveal = about.kind === 'm.notice' && !about.out;
      await receiveAct(tx, { ...place, kind: 'edit', externalId: about.whole, text: said.text, at: e.at, out, ...(reveal ? { reveal, files: said.file ? [said.file] : [] } : {}) });
      if (reveal) await tx`update messenger_events set kind = ${String(fresh.msgtype ?? '').slice(0, 40)} where id = ${about.id}`;
    } else if (type === 'react') {
      if (about.whole) await receiveAct(tx, { ...place, kind: 'react', externalId: about.whole, text: String(link?.key ?? ''), at: e.at, out });
    } else if (type === 'remove') await takeBack(tx, room, about, e, rules.vanish);
    return id;
  });
}

/**
 * Мост упал между нашей записью и своей: сервис отдал ему то же сообщение ещё раз, и оно пришло с новым номером посылки. Номера самого сервиса мост не называет, поэтому узнаём по времени, виду, тексту и файлу.
 * Ищем только среди записанного до нынешнего запуска моста: работающий мост повторы отсекает сам, а снимков альбома или «да» с одной и той же секундой бывает сколько угодно. Уже узнанное второй раз не подходит.
 */
async function sameBefore(tx: Db, room: string, e: Came, kind: string, said: Said): Promise<string | null> {
  const pulse = await pulseOf(NET);
  if (!pulse) return null;
  const since = new Date(pulse.startedAt);
  const list = await tx<{ id: string; file: string | null }[]>`select m.id, (select f.file_id from client_files f where f.message_id = m.id order by f.position limit 1) as file from messenger_events x join client_messages m on m.id = x.message_id
    where x.room_id = ${room} and x.sender = ${e.user} and x.type = 'message' and not x.here and x.at = ${e.at} and x.kind = ${kind} and m.text = ${said.text} and x.created_at < ${since}
      and not exists (select 1 from messenger_events y where y.message_id = m.id and y.type = 'message' and y.created_at >= ${since}) order by x.created_at`;
  for (const old of list) if (await sameFile(tx, old.file, said.file)) return old.id;
  return null;
}

async function takeBack(tx: Db, room: Room, about: Old, e: Came, vanish: 'wipe' | 'keep'): Promise<void> {
  const place = { channel: CHANNEL, account: room.account, address: room.chat };
  if (about.type === 'react') {
    // Отклик заменили другим: прежний убирает сам мост, и снимать новый вместе с ним нельзя.
    const [newer] = await tx`select 1 from messenger_events x join messenger_events o on o.id = ${about.id} where x.target = o.target and x.sender = o.sender and x.type = 'react' and x.id <> o.id and x.created_at > o.created_at
      and not exists (select 1 from messenger_events r where r.target = x.id and r.type = 'remove') limit 1`;
    const message = newer ? null : await eventAt(tx, room.id, about.target);
    if (message?.whole) await receiveAct(tx, { ...place, kind: 'react', externalId: message.whole, text: '', at: e.at, out: about.out });
    return;
  }
  if (!about.whole || !about.message_id) return;
  const gone = !isPerson(e.user) && e.user !== userOf(room.account_id);
  // Срок вышел по таймеру клиента: убирает сам мост, а не человек.
  if (gone && vanish === 'keep') return;
  // Из нескольких частей исчезла одна: сообщение остаётся, пока не исчезнут все.
  const [left] = await tx`select 1 from messenger_events p where p.message_id = ${about.message_id} and p.type = 'message' and p.here and p.id <> ${about.id} and not exists (select 1 from messenger_events r where r.target = p.id and r.type = 'remove') limit 1`;
  if (!left) await receiveAct(tx, { ...place, kind: 'remove', externalId: about.whole, at: e.at, out: gone ? about.out : e.user === userOf(room.account_id), wipe: gone });
}

export const takeTyping = (sql: Sql, room: Room): Promise<unknown> => atomic(sql, (tx) => receiveAct(tx, { channel: CHANNEL, account: room.account, address: room.chat, kind: 'typing' }));

/** Собеседник прочитал: отметка относится и ко всем прежним нашим сообщениям. */
export async function takeRead(sql: Sql, room: Room, id: string): Promise<void> {
  await atomic(sql, async (tx) => {
    // Назвали наше сообщение: значит, оно дошло, что бы мост о нём ни говорил.
    const [at] = await tx<{ at: Date }[]>`update messenger_events set status = case when here and type = 'message' then 'read' else status end where id = ${id} and room_id = ${room.id} returning at`;
    // Отметка бывает и о собственном сообщении клиента: прочитано наше последнее до него. То, что ещё ждёт отправки или не дошло, клиент прочитать не мог.
    const [last] = at ? await tx<{ message_id: string; at: Date }[]>`select e.message_id, e.at from messenger_events e where e.room_id = ${room.id} and e.type = 'message' and e.out and e.message_id is not null and e.at <= ${at.at}
      and not exists (select 1 from messenger_events p where p.message_id = e.message_id and p.type = 'message' and p.here and p.status in ('wait', 'failed')) order by e.at desc, e.part desc limit 1` : [];
    if (!last) return;
    await tx`update messenger_events set status = 'read' where room_id = ${room.id} and here and type = 'message' and at <= ${last.at} and status in ('bridge', 'sent', 'delivered')`;
    await setStatus(tx, { channel: CHANNEL, account: room.account, id: last.message_id, status: 'read', before: true });
  });
}

/** Сервис перевёл собеседника на другой номер: телефон на скрытый или наоборот. Комната у моста прежняя, и переписка тоже. */
export async function takeMove(sql: Sql, room: Room, chat: string, peer: string): Promise<void> {
  if (!chat || chat === room.chat) return;
  await atomic(sql, async (tx) => {
    await tx`update messenger_rooms set chat = ${chat}, peer = ${peer} where id = ${room.id}`;
    // Чат из «Личного» остаётся там и под новым номером. Если телефон теперь известен, дальше его узнают и по телефону.
    const phone = phoneOfChat(chat) || room.person.phone;
    await tx`update messenger_skip s set chat = ${chat}, phone = case when s.phone = '' and not exists (select 1 from messenger_skip x where x.account_id = s.account_id and x.phone = ${phone}) then ${phone} else s.phone end
      where s.account_id = ${room.account_id} and s.chat = ${room.chat} and not exists (select 1 from messenger_skip x where x.account_id = s.account_id and x.chat = ${chat})`;
    // Телефон уже знали: скрытый номер не должен его стереть.
    if (room.person.phone) await tx`insert into messenger_people (id, profile, phone) select ${peer}, coalesce((select profile from messenger_people where id = ${room.peer}), '{}'), ${room.person.phone} on conflict (id) do update set phone = coalesce(messenger_people.phone, excluded.phone), profile = excluded.profile || messenger_people.profile`;
    const p = await loadPerson(tx, peer, chat);
    await changeAddress(tx, { channel: CHANNEL, account: room.account, from: room.chat, to: chat, label: p.label, name: p.name, ...(p.phone ? { phone: `+${p.phone}` } : {}) });
  });
}
/** У одного человека было два чата, и мост свёл их в один: прежняя комната закрыта, вместо неё другая. */
export async function takeJoin(sql: Sql, room: Room, into: Room): Promise<void> {
  if (room.id === into.id || room.account_id !== into.account_id) return;
  await atomic(sql, async (tx) => {
    await tx`update messenger_events set room_id = ${into.id} where room_id = ${room.id}`;
    await changeAddress(tx, { channel: CHANNEL, account: room.account, from: room.chat, to: into.chat });
    await tx`delete from messenger_rooms where id = ${room.id}`;
  });
}
