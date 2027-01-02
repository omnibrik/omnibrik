// Приём: что прислал мост и чем это становится во «Входящих». Каждый запрос это одна транзакция: упала она, мост повторит, и ничего не потеряется и не удвоится.
import type { Json } from '@crm/shared/fields';
import { phrase, told, tr, type Phrase } from '@crm/shared/i18n';
import { numberFields, numberRules, type NumberRules } from '@crm/shared/messengers';
import type { Call } from '@crm/shared/talk';
import type { BridgeDoor } from '@crm/shared/upgrade/bridges';
import { tellAdmins } from '../../core/accounts.ts';
import { receiveAct } from '../../core/channel-acts.ts';
import { changeAddress, receive, setStatus } from '../../core/channels.ts';
import type { Db, Sql } from '../../db.ts';
import { atomic } from '../engine/run.ts';
import { mapLink } from '../telegram/files.ts';
import { isPerson, userOf, type Wire } from './kit.ts';
import { sameFile, takeFile } from './media.ts';
import type { Between, Link, Net, Plain, Ring } from './nets/index.ts';
import { loadPerson } from './people.ts';
import { noteCame } from './requests.ts';
import { CREATED, loadRoom, newEvent, type Room } from './rooms.ts';
import { borderOf, claim } from './send.ts';

// ——— Содержимое ———

interface Said {
  text: string;
  file: string | null;
  /** Слова CRM, а не человека, до перевода: каждый прочитает их на своём языке. В text они стоят первой строкой. */
  words?: Phrase;
  /** Само содержимое видно только в телефоне, и words вместо него. */
  hidden?: true;
  /** На что сообщение ссылается. */
  link?: Link;
  call?: Partial<Call>;
}
const withWords = (words: Phrase | undefined, text: string, file: string | null = null): Said => (words ? { text: [told(words), text].filter(Boolean).join('\n'), file, words } : { text, file });
const hidden = (words: Phrase, caption = ''): Said => ({ ...withWords(words, caption), hidden: true });
const EXT = /\.[a-z0-9]{1,5}$/i;
/** Имя, которое дал файлу сам мост, по-английски и ничего не говорит. Настоящее имя документа остаётся. */
const nameOf = (net: Net, type: string, c: Wire, mime: string, called?: string) => (was: string): string => {
  const given = String(c.filename ?? '');
  if (given && called === undefined && !net.given.test(given)) return was;
  const ext = EXT.exec(given)?.[0] ?? { 'image/webp': '.webp', 'image/jpeg': '.jpg', 'audio/ogg': '.ogg', 'audio/mp4': '.m4a', 'video/mp4': '.mp4' }[mime] ?? '';
  return `${called ?? (type === 'm.sticker' ? tr('Стикер') : c['org.matrix.msc3245.voice'] ? tr('Голосовое') : c.msgtype === 'm.image' ? tr('Фото') : c.msgtype === 'm.video' ? tr('Видео') : c.msgtype === 'm.audio' ? tr('Аудио') : tr('Файл'))}${ext}`;
};
function placeText(c: Wire): string {
  const [first = '', ...rest] = String(c.body ?? '').replace(/^(Live location|Location): /, '').split('\n');
  const m = /^geo:(-?[\d.]+),(-?[\d.]+)/.exec(String(c.geo_uri ?? ''));
  const words = [first, ...rest].map((x) => x.trim()).filter((x) => x && !/^https?:\/\//.test(x) && !/^-?[\d.]+°/.test(x) && !/^Live updates/.test(x));
  return [words.join(', ') || tr('Место на карте'), m ? mapLink({ latitude: Number(m[1]), longitude: Number(m[2]) }) : ''].filter(Boolean).join('\n');
}
/**
 * prefix: слово, с которого начинаются команды мосту. Мост сам вписывает его в приглашения в группу, а увидеть его не должен никто.
 * who: чьё это сообщение. again: это правка. Файл при ней прежний, и если его здесь уже нет, это ничего не меняет.
 */
async function contentOf(tx: Db, net: Net, door: BridgeDoor, type: string, given: Wire, calls: NumberRules['calls'], who: Between, again = false): Promise<Said | null> {
  const act = given['com.beeper.action_message'];
  // О конце звонка одни сети говорят вторым событием, а другие не говорят вовсе: ответили на него с телефона или нет, CRM не знает и пропущенным не называет.
  if (act?.type === 'call') return calls === 'off' ? null : { text: '', file: null, call: net.hangup ? { state: 'ringing', missed: false } : { state: 'ended', missed: calls === 'wait', unsure: calls === 'wait' } };
  // «Включил таймер», «передал историю»: это о самом чате, а не слова человека.
  if (act) return null;
  if (String(given.body ?? '').includes(door.prefix)) return hidden(net.words.only);
  const plain = net.plain?.(type, given, who) ?? { c: given };
  const said = await wordsOf(tx, net, door, type, plain, calls, who, again);
  return said && plain.link ? { ...said, link: plain.link } : said;
}
/** То же после того, как слова моста убраны. */
async function wordsOf(tx: Db, net: Net, door: BridgeDoor, type: string, { c, tag, file: called, mime }: Plain, calls: NumberRules['calls'], who: Between, again: boolean): Promise<Said | null> {
  const body = String(c.body ?? '');
  // Слова самого моста: вместо них то, что из них следует. null: показывать нечего.
  const notice = net.notice(type, c);
  if (notice === null) return null;
  if (notice && 'hidden' in notice) return hidden(notice.hidden, notice.caption);
  if (notice) return 'words' in notice ? withWords(tag ? phrase('{a}. {b}', { a: tag, b: notice.words }) : notice.words, notice.more ?? '') : withWords(tag, notice.text);
  // Пересланное мост заворачивает: своими словами сверху и настоящим сообщением внутри.
  const inner = c['org.matrix.msc4553.forwarded']?.content as Wire | undefined;
  if (inner?.msgtype) return contentOf(tx, net, door, type, { ...inner, 'org.matrix.msc3245.voice': inner['org.matrix.msc3245.voice'] ?? c['org.matrix.msc3245.voice'] }, calls, who, again);
  const poll = c['org.matrix.msc3381.poll.start'];
  if (poll) return withWords(tag, [tr('Опрос: {text}', { text: String(poll.question?.['org.matrix.msc1767.text'] ?? '') }), ...net.choices(c).map((x) => `• ${x}`)].join('\n'));
  if (c.msgtype === 'm.location') return withWords(tag, placeText(c));
  if (c.url === undefined) return body.trim() || tag ? withWords(tag, body) : null;
  const caption = c.filename && c.filename !== body && type !== 'm.sticker' ? body : '';
  const f = await takeFile(tx, c.url, nameOf(net, type, c, mime ?? String(c.info?.mimetype ?? '').split(';')[0], called), mime);
  if (f || again) return withWords(tag, caption, f?.id);
  return net.words.lost ? hidden(net.words.lost, caption) : withWords(tag, [tr('Файл из сообщения не скачался. Попросите клиента прислать его ещё раз.'), caption].filter(Boolean).join('\n'));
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
  /** Исчезнет само: срок вышел, и текст стирается и здесь. */
  timer: boolean;
  message_id: string | null;
  part: number;
  /** Номер, под которым это сообщение знает переписка: у сообщения из нескольких частей он один. */
  whole: string | null;
}
const eventAt = async (tx: Db, room: string, id: unknown): Promise<Old | null> =>
  id ? ((await tx<Old[]>`select e.id, e.room_id, e.type, e.kind, e.out, e.target, e.sender, e.timer, e.message_id, e.part, m.external_id as whole from messenger_events e left join client_messages m on m.id = e.message_id where e.id = ${String(id)} and e.room_id = ${room}`)[0] ?? null) : null;

/** Написано раньше, чем подключили аккаунт: такое не записываем нигде, даже если мост принёс его сам. */
export const isPast = (room: Room, at: Date): boolean => !!room.net.past && !!room.from && at < room.from;
/** Записывает событие и всё, что из него следует. Повтор с тем же номером запроса отвечает прежним id. */
export async function takeEvent(sql: Sql, door: BridgeDoor, room: Room, e: Came): Promise<string> {
  const { net } = room;
  const c = e.content;
  const out = !isPerson(net, e.user) && e.user === userOf(room.account_id);
  const link = c['m.relates_to'] as Wire | undefined;
  const talks = e.type === 'm.room.message' || e.type === 'm.sticker';
  const type = e.redacts ? 'remove' : e.type === 'm.reaction' ? 'react' : !talks ? 'other' : link?.rel_type === 'm.replace' ? 'edit' : 'message';
  const target = type === 'message' || type === 'other' ? null : String(e.redacts ?? link?.event_id ?? '') || null;
  const ring = type === 'message' ? (net.rings?.(e.type, c) ?? null) : null;
  const call = !!ring || c['com.beeper.action_message']?.type === 'call';
  // У отклика здесь сам знак: снимут последний, и покажем прежний. Свой эмодзи сервис называет адресом картинки, вместо него общий знак.
  const sign = String(link?.key ?? '');
  const kind = type === 'react' ? (sign.startsWith('mxc://') ? '⭐' : sign.slice(0, 40)) : call ? CALL : e.type === 'm.sticker' ? 'm.sticker' : String(c.msgtype ?? '').slice(0, 40);
  const timer = !!net.timed && Number(c['com.beeper.disappearing_timer']?.timer) > 0;
  /** Дошло сообщение из непринятого запроса: одна отметка моста этим объяснена. next: чат уже был, см. noteCame. */
  let came: 'first' | 'next' | null = null;
  const event = await atomic(sql, async (tx) => {
    came = null;
    const id = newEvent();
    // Время записи по здешним часам: с ним сравнивают запуск моста, а база бывает и на другом сервере.
    const [fresh] = await tx`insert into messenger_events ${tx({ id, room_id: room.id, sender: e.user, type, kind, out, target, timer, txn: e.txn, at: e.at, created_at: new Date() })} on conflict (sender, txn) where txn is not null do nothing returning 1 as ok`;
    if (!fresh) return (await tx<{ id: string }[]>`select id from messenger_events where sender = ${e.user} and txn = ${e.txn}`)[0].id;
    const place = { channel: net.channel, account: room.account, address: room.chat };
    const rules = rulesOf(room);
    // Сам мост пишет только о себе. Удаляет он то, у чего вышел срок.
    if (type !== 'remove' && !out && !isPerson(net, e.user)) return id;
    if (type === 'message') {
      if (isPast(room, e.at)) return id;
      if (ring) {
        // Звонили мы сами, с телефона: в переписке об этом не пишем.
        if (!out && rules.calls !== 'off') await takeRing(tx, room, id, e, ring, rules.calls === 'wait');
        return id;
      }
      const over = net.hangup?.(c);
      if (over) {
        // Звонили мы сами, с телефона: в переписке об этом не пишем.
        if (!out && rules.calls !== 'off') await endCall(tx, room, id, e, { seconds: over.seconds, missed: !over.seconds && rules.calls === 'wait' }, await openCall(tx, room, id, e));
        return id;
      }
      const said = await contentOf(tx, net, door, e.type, c, out ? 'off' : rules.calls, betweenOf(room, out));
      if (!said) return id;
      if (net.blind && out && (await claim(tx, room, id, { at: e.at, kind, text: said.text, file: said.file }))) return id;
      if (!said.call && (net.past ? await givenAgain(tx, room, id, e, out, kind, said) : await sameBefore(tx, room, id, e, kind, said))) return id;
      await dropBehind(tx, room, e.at);
      const quoted = await eventAt(tx, room.id, link?.['m.in_reply_to']?.event_id);
      const p = room.person;
      const r = await receive(tx, {
        ...place, label: p.label, name: p.name, text: said.text, files: said.file ? [said.file] : [], externalId: id, at: e.at, out, auto: out && (await isAuto(tx, room, e.at, said.text)), ...(said.call ? { call: said.call } : {}),
        ...(quoted?.whole ? { replyTo: [quoted.whole] } : {}), ...(p.phone ? { confirmed: { phone: `+${p.phone}` } } : {}), meta: { ...(out ? { byPhone: true } : {}), ...(said.hidden ? { hidden: 'phone' } : {}), ...(said.words ? { words: { ...said.words } } : {}), ...(said.link ? { link: { ...said.link } } : {}) } as unknown as Record<string, Json>,
      });
      await tx`update messenger_events set message_id = ${r.messageId} where id = ${id}`;
      if (net.requests && room.asks && !out) came = (await isNext(tx, room, id, e.at)) ? 'next' : 'first';
      return id;
    }
    const about = await eventAt(tx, room.id, target);
    if (!about) return id;
    if (type === 'edit') {
      // Текст у сообщения из нескольких частей живёт в первой, а там, где подписей к файлам нет, в своей.
      if (!about.whole || (about.part && !(net.bare && about.kind === 'm.text'))) return id;
      const fresh = (c['m.new_content'] ?? c) as Wire;
      const said = await contentOf(tx, net, door, e.type, fresh, 'off', betweenOf(room, out), true);
      if (!said) return id;
      const reveal = about.kind === 'm.notice' && !about.out;
      await receiveAct(tx, { ...place, kind: 'edit', externalId: about.whole, text: said.text, at: e.at, out, ...(reveal ? { reveal, files: said.file ? [said.file] : [] } : {}) });
      if (reveal) await tx`update messenger_events set kind = ${String(fresh.msgtype ?? '').slice(0, 40)} where id = ${about.id}`;
    } else if (type === 'react') {
      if (about.whole) await receiveAct(tx, { ...place, kind: 'react', externalId: about.whole, text: kind, at: e.at, out });
    } else if (type === 'remove') await takeBack(tx, room, about, e, rules.vanish);
    return id;
  });
  if (came) await noteCame(sql, room.account_id, e.at, came === 'next');
  return event;
}
/** Чат CRM уже знала, и написали в него потом: такое приходит с номером чата, и отметка о «Запросах» ему не нужна. Написанное до того, как чат завели, принесла догрузка, а её мост начинает по отметке. Часы сервиса могут и спешить, поэтому самое первое в новом чате считаем принесённым. */
const isNext = async (tx: Db, room: Room, id: string, at: Date): Promise<boolean> =>
  at > room.made && (room.made.getTime() < Date.now() - FIRST || (await tx`select 1 from messenger_events where room_id = ${room.id} and type = 'message' and id <> ${id} limit 1`).length > 0);

/** Приветствие и «мы закрыты» телефон отправляет сам, почти сразу, а мост приносит их как обычный ответ с телефона. Человек за пять секунд не успеет прочитать вопрос и набрать ответ. */
const AUTO = 5000;
/**
 * Ответил телефон, а не человек: клиент по-прежнему ждёт. Считаем от первых слов, на которые ещё не ответили: автоответов бывает два подряд, а клиент пишет и тогда, когда ему уже набирают ответ.
 * Те же слова второй раз, пока клиент ждёт, тоже говорит телефон: он отвечает так на каждое сообщение.
 * Написанное до того, как чат появился в CRM, мост взял из старой переписки («Забрать переписку»): спешить там было некуда, и это ответ. CLOCKS: первое сообщение нового человека тоже чуть старше своего чата.
 */
async function isAuto(tx: Db, room: Room, at: Date, text: string): Promise<boolean> {
  if (room.net.past && at.getTime() < room.made.getTime() - CLOCKS) return false;
  const [x] = await tx<{ at: Date | null; again: boolean | null }[]>`select min(m.at) filter (where m.incoming) as at, bool_or(not m.incoming and m.meta ? 'byPhone' and m.text <> '' and m.text = ${text}) as again
    from contacts c join dialogs d on d.id = c.dialog_id join client_messages m on m.dialog_id = d.id and m.contact_id = c.id and m.created_at >= d.waiting_since where c.channel = ${room.net.channel} and c.account = ${room.account} and c.address = ${room.chat}`;
  return !!x.again || (!!x.at && at.getTime() - x.at.getTime() < AUTO);
}
const betweenOf = (room: Room, out: boolean): Between => ({ out, mine: room.mine.toLowerCase(), theirs: room.person.nick.toLowerCase() });
/** Вид события о начале звонка: по нему находят запись, которую дополнит его конец. */
const CALL = 'call';
/** Таймер, которого в настройке номера нет, решает сам сервис: исчезнувшее там стирается и здесь. */
const rulesOf = (room: Room): NumberRules => { const rules = numberRules(room.data); return numberFields(room.net.id).includes('vanish') ? rules : { ...rules, vanish: 'wipe' }; };
const callOf = (tx: Db, room: Room, externalId: string, at: Date, call: Partial<Call>) =>
  receive(tx, { channel: room.net.channel, account: room.account, address: room.chat, label: room.person.label, name: room.person.name, externalId, at, call, ...(room.person.phone ? { confirmed: { phone: `+${room.person.phone}` } } : {}) });
/** Последний звонок этого чата, о конце которого не знаем. alone: второго события о нём ещё не было. */
const openCall = async (tx: Db, room: Room, id: string, e: Came): Promise<{ id: string; at: Date; created_at: Date; alone: boolean } | undefined> => (await tx<{ id: string; at: Date; created_at: Date; alone: boolean }[]>`select x.id, x.at, x.created_at, not exists (select 1 from messenger_events y where y.message_id = m.id and y.id <> x.id) as alone
  from messenger_events x join client_messages m on m.id = x.message_id and m.external_id = x.id where x.room_id = ${room.id} and x.sender = ${e.user} and x.kind = ${CALL} and x.id <> ${id} and m.kind = 'call'
    and (m.call ->> 'state' <> 'ended' or m.call ->> 'unsure' = 'true') and x.created_at > ${new Date(Date.now() - 86_400_000)} order by x.at desc limit 1`)[0];
/** Звонок закончился: дополняет запись о его начале. Начала не видели, потому что мост тогда стоял: звонок записывается целиком. */
async function endCall(tx: Db, room: Room, id: string, e: Came, call: Pick<Call, 'seconds' | 'missed' | 'unsure'>, first?: { id: string; at: Date }): Promise<void> {
  const r = await callOf(tx, room, first?.id ?? id, first?.at ?? e.at, { state: 'ended', unsure: false, ...call });
  await tx`update messenger_events set message_id = ${r.messageId} where id = ${id}`;
}
/** Звонок, о котором сервис сказал обычными словами: Net.rings. waits: пропущенный ждёт ответа. */
async function takeRing(tx: Db, room: Room, id: string, e: Came, ring: Ring, waits: boolean): Promise<void> {
  // После нового входа мост присылает последние события заново.
  const border = await borderOf(room);
  if (border && (await tx`select 1 from messenger_events x where x.room_id = ${room.id} and x.kind = ${CALL} and not x.out and x.id <> ${id} and x.at = ${e.at} and x.created_at < ${border} limit 1`).length) return;
  await dropBehind(tx, room, e.at);
  if (ring === 'start') {
    const r = await callOf(tx, room, id, e.at, { state: 'ringing', missed: false });
    return void (await tx`update messenger_events set message_id = ${r.messageId} where id = ${id}`);
  }
  const open = await openCall(tx, room, id, e);
  if (ring !== 'odd') return endCall(tx, room, id, e, { seconds: 0, missed: ring === 'missed' && waits }, open);
  // Слова незнакомы: начало это или конец, не понять. Событий о звонке два, поэтому второе дополняет первое, а тревога одна. Лучше лишний раз перезвонить.
  await endCall(tx, room, id, e, { seconds: 0, missed: waits, unsure: true }, open?.alone && open.created_at.getTime() > Date.now() - OVER ? open : undefined);
  const { odd } = room.net.words;
  if (!odd || (await tx`select 1 from messenger_accounts where net = ${room.net.id} and requests ? 'odd' limit 1`).length) return;
  await tx`update messenger_accounts set requests = requests || ${tx.json({ odd: new Date().toISOString() })} where account_id = ${room.account_id}`;
  await tellAdmins(tx, odd());
}
/** Второе событие приходит в конце разговора. Нет его столько: говорят, и тревожить незачем. */
const TALKS = 3 * 60_000;
/** А столько уже не говорят: чем закончилось, неизвестно, и лучше перезвонить. */
const OVER = 60 * 60_000;
/** Раз в минуту у того, кто держит сокет: звонки, о конце которых сервис ещё не сказал. */
export async function watchCalls(sql: Sql, net: Net): Promise<void> {
  if (!net.hangup && !net.rings) return;
  const now = Date.now();
  const list = await sql<{ id: string; room_id: string; at: Date; created_at: Date; state: Call['state'] }[]>`select x.id, x.room_id, x.at, x.created_at, m.call ->> 'state' as state from messenger_events x join messenger_rooms r on r.id = x.room_id join channel_accounts a on a.id = r.account_id join client_messages m on m.id = x.message_id
    where x.kind = ${CALL} and x.created_at between ${new Date(now - 7 * 86_400_000)} and ${new Date(now - TALKS)} and a.channel = ${net.channel} and m.call ->> 'state' <> 'ended' order by x.created_at limit 200`;
  for (const x of list) {
    const over = x.created_at.getTime() < now - OVER;
    const room = over || x.state === 'ringing' ? await loadRoom(sql, x.room_id) : null;
    if (room) await atomic(sql, (tx) => callOf(tx, room, x.id, x.at, over ? { state: 'ended', missed: rulesOf(room).calls === 'wait', unsure: true } : { state: 'talk' }));
  }
}
/** Запись вместо первого сообщения, которое до CRM не дошло. */
const BEHIND = 'behind';
/** Чат мост заводит раньше, чем скачает из сообщения файл, а большое видео качается минутами. */
const FIRST = 10 * 60_000;
/** Первое сообщение всё-таки пришло, оно только долго скачивалось: запись вместо него уже неправда. Написали позже, чем появился чат: то первое так и осталось в телефоне. */
async function dropBehind(tx: Db, room: Room, at: Date): Promise<void> {
  const [x] = await tx<{ id: string; message_id: string | null }[]>`delete from messenger_events where room_id = ${room.id} and kind = ${BEHIND} and at > ${new Date(at.getTime() - CLOCKS)} returning id, message_id`;
  if (x?.message_id) await tx`delete from client_messages where id = ${x.message_id}`;
}
/** Насколько часы сервиса расходятся с нашими. */
const CLOCKS = 30_000;
/**
 * Раз в минуту там же: чат от нового человека появился, а сообщения в нём нет, потому что мост слишком долго стоял. Прочитать его можно только в телефоне, и сотрудник должен об этом узнать.
 * Смотрим только чаты, которые мост открывал сам, ради сообщения. Чат, который CRM вспомнила после восстановления из копии, заводится и от «прочитано», и от «печатает».
 */
export async function watchRooms(sql: Sql, net: Net): Promise<void> {
  const { behind } = net.words;
  if (!behind) return;
  const list = await sql<{ id: string; at: Date }[]>`select r.id, r.created_at as at from messenger_rooms r join channel_accounts a on a.id = r.account_id where a.channel = ${net.channel} and a.archived_at is null and not r.state ? 'ours' and r.state ? ${CREATED}
    and r.created_at between now() - interval '1 day' and ${new Date(Date.now() - FIRST)} and not exists (select 1 from messenger_events e where e.room_id = r.id) limit 100`;
  for (const x of list) {
    const room = await loadRoom(sql, x.id);
    if (!room || room.quiet) continue;
    await atomic(sql, async (tx) => {
      await tx`select 1 from messenger_rooms where id = ${x.id} for update`;
      if ((await tx`select 1 from messenger_events where room_id = ${x.id} limit 1`).length) return;
      const id = newEvent();
      const said = hidden(behind);
      const r = await receive(tx, { channel: net.channel, account: room.account, address: room.chat, label: room.person.label, name: room.person.name, text: said.text, externalId: id, at: x.at, meta: { hidden: 'phone', words: { ...behind } } as unknown as Record<string, Json>, ...(room.person.phone ? { confirmed: { phone: `+${room.person.phone}` } } : {}) });
      await tx`insert into messenger_events ${tx({ id, room_id: x.id, sender: room.peer, type: 'message', kind: BEHIND, out: false, message_id: r.messageId, at: x.at, created_at: new Date() })}`;
    });
  }
}

/**
 * Мост упал между нашей записью и своей: сервис отдал ему то же сообщение ещё раз, и оно пришло с новым номером посылки. Номера самого сервиса мост не называет, поэтому узнаём по времени, виду, тексту и файлу.
 * Ищем только среди записанного до нынешнего запуска моста: работающий мост повторы отсекает сам, а снимков альбома или «да» с одной и той же секундой бывает сколько угодно. Уже узнанное второй раз не подходит.
 */
async function sameBefore(tx: Db, room: Room, id: string, e: Came, kind: string, said: Said): Promise<boolean> {
  const since = await borderOf(room);
  if (!since) return false;
  const list = await tx<{ id: string; file: string | null }[]>`select m.id, (select f.file_id from client_files f where f.message_id = m.id order by f.position limit 1) as file from messenger_events x join client_messages m on m.id = x.message_id
    where x.room_id = ${room.id} and x.sender = ${e.user} and x.type = 'message' and not x.here and x.at = ${e.at} and x.kind = ${kind} and m.text = ${said.text} and x.created_at < ${since}
      and not exists (select 1 from messenger_events y where y.message_id = m.id and y.type = 'message' and y.created_at >= ${since}) order by x.created_at`;
  for (const old of list) {
    if (!(await sameFile(tx, old.file, said.file))) continue;
    await tx`update messenger_events set message_id = ${old.id} where id = ${id}`;
    return true;
  }
  return false;
}
/**
 * То же там, где после каждого входа мост присылает последние сообщения заново и под новыми номерами: Net.past. Время сервис отдаёт до тысячной доли секунды, поэтому второе с тем же временем и видом это оно и есть, даже если его с тех пор исправили или файл пережали.
 * Прежнее сообщение получает новый номер: старого мост уже не знает, и ни ответить на него, ни исправить его было бы нельзя. true: записывать нечего.
 */
async function givenAgain(tx: Db, room: Room, id: string, e: Came, out: boolean, kind: string, said: Said): Promise<boolean> {
  const since = await borderOf(room);
  if (!since) return false;
  const list = await tx<{ event: string; id: string; text: string; file: string | null }[]>`select x.id as event, m.id, m.text, (select f.file_id from client_files f where f.message_id = m.id order by f.position limit 1) as file from messenger_events x join client_messages m on m.id = x.message_id
    where x.room_id = ${room.id} and x.out = ${out} and x.type = 'message' and not x.here and x.at = ${e.at} and x.kind = ${kind} and x.created_at < ${since} order by x.created_at`;
  let old = list.find((x) => x.text === said.text && !x.file === !said.file);
  for (const x of list) if (said.file && x.text === said.text && (await sameFile(tx, x.file, said.file))) { old = x; break; }
  old ??= said.file ? undefined : list.find((x) => !x.file);
  if (old) {
    await tx`update messenger_events set type = 'other', message_id = null where id = ${old.event}`;
    await tx`update messenger_events set message_id = ${old.id} where id = ${id}`;
    await tx`update client_messages set external_id = ${id} where id = ${old.id}`;
    // Исправили, пока аккаунт был не здесь.
    if (old.text !== said.text) await receiveAct(tx, { channel: room.net.channel, account: room.account, address: room.chat, kind: 'edit', externalId: id, text: said.text, out });
    return true;
  }
  if (!out) return false;
  // Отправленное из CRM: время у него наше, поэтому ищем рядом.
  if (await claim(tx, room, id, { at: e.at, kind, text: said.text, file: said.file }, since)) return true;
  // Своё, написанное до последнего известного здесь сообщения, но не узнанное: записать его второй раз хуже, чем не записать.
  const [last] = await tx<{ at: Date | null }[]>`select max(at) as at from messenger_events where room_id = ${room.id} and type = 'message' and message_id is not null and id <> ${id} and created_at < ${since} and (not here or status in ('sent', 'delivered', 'read'))`;
  return !!last?.at && e.at <= last.at;
}

async function takeBack(tx: Db, room: Room, about: Old, e: Came, vanish: 'wipe' | 'keep'): Promise<void> {
  const { net } = room;
  const place = { channel: net.channel, account: room.account, address: room.chat };
  if (about.type === 'react') {
    // Отклик заменили другим: прежний убирает сам мост, и снимать новый вместе с ним нельзя. Бывает их и несколько: сняли последний, виден прежний.
    const [left] = await tx<{ kind: string }[]>`select x.kind from messenger_events x where x.target = ${about.target} and x.sender = ${about.sender} and x.type = 'react' and x.id <> ${about.id} and x.status is distinct from 'failed'
      and not exists (select 1 from messenger_events r where r.target = x.id and r.type = 'remove') order by x.created_at desc limit 1`;
    // Знак не записан: такие отклики приходили до этой версии.
    const message = left?.kind === '' ? null : await eventAt(tx, room.id, about.target);
    if (message?.whole) await receiveAct(tx, { ...place, kind: 'react', externalId: message.whole, text: left?.kind ?? '', at: e.at, out: about.out });
    return;
  }
  if (!about.whole || !about.message_id) return;
  const gone = !isPerson(net, e.user) && e.user !== userOf(room.account_id);
  // Срок вышел по таймеру клиента: убирает сам мост, а не человек. Там, где об исчезновении говорит сам сервис, его выдаёт отметка на сообщении.
  if (gone && vanish === 'keep') return;
  // Из нескольких частей исчезла одна: сообщение остаётся, пока не исчезнут все.
  const [left] = await tx`select 1 from messenger_events p where p.message_id = ${about.message_id} and p.type = 'message' and p.here and p.id <> ${about.id} and not exists (select 1 from messenger_events r where r.target = p.id and r.type = 'remove') limit 1`;
  if (!left) await receiveAct(tx, { ...place, kind: 'remove', externalId: about.whole, at: e.at, out: gone ? about.out : e.user === userOf(room.account_id), wipe: gone || about.timer });
}

export const takeTyping = (sql: Sql, room: Room): Promise<unknown> => atomic(sql, (tx) => receiveAct(tx, { channel: room.net.channel, account: room.account, address: room.chat, kind: 'typing' }));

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
    await setStatus(tx, { channel: room.net.channel, account: room.account, id: last.message_id, status: 'read', before: true });
  });
}

/** Сервис перевёл собеседника на другой номер: телефон на скрытый или наоборот. Комната у моста прежняя, и переписка тоже. */
export async function takeMove(sql: Sql, room: Room, chat: string): Promise<void> {
  if (!chat || chat === room.chat) return;
  const { net } = room;
  const peer = net.peerOf(chat);
  await atomic(sql, async (tx) => {
    await tx`update messenger_rooms set chat = ${chat}, peer = ${peer} where id = ${room.id}`;
    // Чат из «Личного» остаётся там и под новым номером. Если телефон теперь известен, дальше его узнают и по телефону.
    const phone = net.phoneOf(chat) || room.person.phone;
    await tx`update messenger_skip s set chat = ${chat}, phone = case when s.phone = '' and not exists (select 1 from messenger_skip x where x.account_id = s.account_id and x.phone = ${phone}) then ${phone} else s.phone end
      where s.account_id = ${room.account_id} and s.chat = ${room.chat} and not exists (select 1 from messenger_skip x where x.account_id = s.account_id and x.chat = ${chat})`;
    // Телефон уже знали: скрытый номер не должен его стереть.
    if (room.person.phone) await tx`insert into messenger_people (id, profile, phone) select ${peer}, coalesce((select profile from messenger_people where id = ${room.peer}), '{}'), ${room.person.phone} on conflict (id) do update set phone = coalesce(messenger_people.phone, excluded.phone), profile = excluded.profile || messenger_people.profile`;
    const p = await loadPerson(tx, net, peer, chat);
    await changeAddress(tx, { channel: net.channel, account: room.account, from: room.chat, to: chat, label: p.label, name: p.name, ...(p.phone ? { phone: `+${p.phone}` } : {}) });
  });
}
/** У одного человека было два чата, и мост свёл их в один: прежняя комната закрыта, вместо неё другая. */
export async function takeJoin(sql: Sql, room: Room, into: Room): Promise<void> {
  if (room.id === into.id || room.account_id !== into.account_id) return;
  await atomic(sql, async (tx) => {
    await tx`update messenger_events set room_id = ${into.id} where room_id = ${room.id}`;
    await changeAddress(tx, { channel: room.net.channel, account: room.account, from: room.chat, to: into.chat });
    await tx`delete from messenger_rooms where id = ${room.id}`;
  });
}
