// Отправка: сообщения, правки, удаления, отклики, «прочитано» и «печатает». И судьба отправленного, о которой мост рассказывает потом.
// Номер сообщения в самом сервисе получается из номера сообщения CRM: повтор после обрыва или сбоя уходит с ним же, и второго у клиента не будет.
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { tr } from '@crm/shared/i18n';
import type { BridgeDoor } from '@crm/shared/upgrade/bridges';
import { tellAdmins } from '../../core/accounts.ts';
import type { Act } from '../../core/channel-acts.ts';
import { ChannelError, outOfTime, setStatus, timeFor, type Outgoing, type OutgoingFile, type Sent } from '../../core/channels.ts';
import type { Db, Sql } from '../../db.ts';
import { pulseOf } from '../bridges/state.ts';
import { atomic } from '../engine/run.ts';
import { BridgeError, manage, pushEvents } from './bridge.ts';
import { grumble, needDoor, NO_BRIDGE, OWN, userOf, type Wire } from './kit.ts';
import { fileUrl, sameFile } from './media.ts';
import { netFor, type Net, type Refused } from './nets/index.ts';
import { ahead, findNumber, pauseAll, setState, type Num } from './numbers.ts';
import { findByNick, type Person } from './people.ts';
import { loadRoom, type Room } from './rooms.ts';
import { isPersonal, PERSONAL } from './skip.ts';

const idOf = (net: Net, id: string, part = 0): string => OWN + net.txn(id, part);
/** Длиннее этого подпись к файлу уходит отдельным сообщением: под снимком её свернут. */
const CAPTION = 1024;
const DONE = ['sent', 'delivered', 'read'];

// ——— Куда ———

async function numberFor(sql: Sql, net: Net, account: string): Promise<Num> {
  const n = await findNumber(sql, account);
  if (!n || n.archived_at || !n.own) throw new ChannelError(net.words.empty(), { fatal: true });
  return n;
}
/** Тот, кому пишем: чат, если он уже был, телефон и @имя, если они известны. */
interface Whom {
  chat: string;
  phone: string;
  nick: string;
}
const create = (door: BridgeDoor, n: Num, whom: string): Promise<Wire> => manage(door, 'POST', `/create_dm/${encodeURIComponent(whom)}`, userOf(n.id), { body: {}, wait: 40_000 });
/** Почему чат не открылся, если это знаем мы: сервис назвал человека ещё до чата, а чат не взяла сама CRM. */
async function whyNot(sql: Sql, n: Num, who: Whom): Promise<ChannelError> {
  const [p] = who.phone || who.nick ? await sql<{ id: string; bot: boolean }[]>`select id, bot from messenger_people where id ~ ${n.net.ghost.source} and ((${who.phone} <> '' and phone = ${who.phone}) or (${who.nick} <> '' and lower(nick) = ${who.nick.toLowerCase()})) limit 1` : [];
  const chat = who.chat || (p ? n.net.chatOf(p.id) : '');
  const no = (p ? p.bot : n.net.botNick?.test(who.nick)) ? tr('Это бот, а не человек: с ботами CRM не переписывается') : chat && (await isPersonal(sql, n.id, { ...who, chat })) ? tr(PERSONAL) : null;
  // Повторять поиск самим нельзя (Net.search), и совет написать с телефона верен, только если потом сообщение не уйдёт и отсюда.
  return new ChannelError(no ?? n.net.words.notOpened(), { fatal: no !== null || !!n.net.search });
}
/** Мост поставили заново, и по номеру чата он человека уже не знает. Ищем его по @имени и по телефону: найденный должен быть тем же самым, имя мог забрать другой. */
async function findAgain(door: BridgeDoor, n: Num, who: Whom): Promise<Wire | null> {
  for (const x of n.net.also?.(who) ?? []) {
    const r = await manage(door, 'GET', `/resolve_identifier/${encodeURIComponent(x)}`, userOf(n.id), { wait: 20_000 }).catch((e: unknown) => { if (e instanceof BridgeError && e.code === SLOWER) throw e; return null; });
    if (r && n.net.chatOf(String(r.mxid ?? '')) === who.chat) return create(door, n, n.net.whom(who.chat));
  }
  return null;
}
/** Мост просит спрашивать реже: у поиска по телефону свой предел. */
export const SLOWER = 'M_LIMIT_EXCEEDED';
/** Новый чат у моста: пишем первыми или мост о чате забыл, потому что его поставили заново. */
async function openChat(sql: Sql, door: BridgeDoor, n: Num, whom: string, who: Whom): Promise<Room> {
  const fail = async (e: unknown): Promise<never> => {
    if (e instanceof BridgeError && e.code === 'M_NOT_FOUND') throw new ChannelError(n.net.words.noPerson(who.nick ? 'nick' : 'phone'), { fatal: true });
    const { search, words } = n.net;
    // Молчал мост или сам сервис, не понять: искать ещё раз решает человек.
    if (e instanceof BridgeError && !e.status && !(search && e.code === 'TIMEOUT')) throw new ChannelError(tr(NO_BRIDGE));
    if (e instanceof BridgeError && e.code === SLOWER && search) {
      const until = await pauseAll(sql, n, Math.max(search.quiet, e.after), search.worse);
      throw new ChannelError(words.quiet?.why(until) ?? words.waits(), { retryAfter: Math.ceil((until.getTime() - Date.now()) / 1000) });
    }
    if (e instanceof BridgeError && e.code === SLOWER) throw new ChannelError(tr('Сервис просит искать людей реже. CRM попробует ещё раз сама'), e.after ? { retryAfter: e.after + 1 } : {});
    throw await whyNot(sql, n, who);
  };
  let target = whom;
  if (n.net.search && who.nick && !who.chat) {
    const chat = await findByNick(n.net, door, n.id, who.nick).catch(fail);
    if (chat === null) throw new ChannelError(n.net.words.noPerson('nick'), { fatal: true });
    if (!chat) throw new ChannelError(n.net.words.notOpened(), { fatal: true });
    // О запретах мост при открытии чата не спрашивает.
    if (await isPersonal(sql, n.id, { chat, nick: who.nick })) throw new ChannelError(tr(PERSONAL), { fatal: true });
    target = n.net.whom(chat);
  }
  const r = await create(door, n, target).catch(async (e: unknown) => {
    if (!who.chat || !n.net.also || !(e instanceof BridgeError) || !e.status || e.code === SLOWER) return fail(e);
    const again = await findAgain(door, n, who).catch(fail);
    if (!again) throw new ChannelError(n.net.words.closed?.() ?? n.net.words.notOpened(), { fatal: true });
    return again;
  });
  const room = await loadRoom(sql, String(r.dm_room_mxid ?? ''));
  if (!room || room.account_id !== n.id) throw new ChannelError((await whyNot(sql, n, who)).message, { fatal: true });
  // «ours»: чат открыли мы, и сообщения от клиента в нём не ждут.
  await sql`update messenger_rooms set state = (state - 'lost') || '{"ours": true}' where id = ${room.id}`;
  return room;
}
/** id: сообщение CRM, которое отправляем. */
async function roomFor(sql: Sql, door: BridgeDoor, n: Num, address: string, id: string): Promise<Room> {
  const [, by, who = ''] = /^(phone|nick):(.+)$/.exec(address) ?? [];
  const [digits, nick] = [by === 'phone' ? who : '', by === 'nick' ? who.toLowerCase() : ''];
  const [r] = await sql<{ id: string; lost: boolean; begun: boolean }[]>`select r.id, r.state ? 'lost' as lost, exists (select 1 from messenger_events e where e.message_id = ${id} and e.room_id = r.id) as begun from messenger_rooms r left join messenger_people p on p.id = r.peer where r.account_id = ${n.id} and (r.chat = ${(digits && n.net.chatOfPhone(digits)) || address} or (${digits} <> '' and p.phone = ${digits}) or (${nick} <> '' and lower(p.nick) = ${nick})) order by r.created_at desc limit 1`;
  const room = r && (await loadRoom(sql, r.id));
  if (room?.personal || (!room && (await isPersonal(sql, n.id, { chat: address, phone: digits, nick })))) throw new ChannelError(tr(PERSONAL), { fatal: true });
  // Сервис попросил не писать незнакомым: отвечаем только там, где уже говорили.
  const known = async (x: Room | null | undefined) => { if (ahead(n.cold_until) && !(x && (await hasTalk(sql, x.id)))) throw new ChannelError(n.net.words.cold?.why(n.cold_until) ?? n.net.words.notOpened(), { fatal: true }); };
  await known(room);
  // @имя мог забрать другой человек, а CRM об этом не узнала. Чьё оно сейчас, знает только сервис: чат, который здесь помнят под этим именем, берём сразу, только если сообщение уже начали туда отправлять.
  if (room && !r.lost && (!nick || r.begun)) return room;
  if (by) {
    const now = await openChat(sql, door, n, n.net.whom(address), { chat: '', phone: digits, nick });
    await known(now);
    return now;
  }
  // Карточки человека может уже не быть, а телефон из неё остался в переписке.
  const [c] = room ? [] : await sql<{ phone: string | null }[]>`select phone from contacts where channel = ${n.channel} and account = ${n.account} and address = ${address}`;
  return openChat(sql, door, n, n.net.whom(address), { chat: address, phone: room?.person.phone || (c?.phone ?? ''), nick: room?.person.nick ?? '' });
}
/** Здесь уже говорили: писал сам человек, или наше сообщение до него дошло. */
const hasTalk = async (sql: Sql, room: string): Promise<boolean> => (await sql`select 1 from messenger_events where room_id = ${room} and type = 'message' and (not here or status = any(${DONE})) limit 1`).length > 0;
/** С чего начинается сообщение из файла и текста. Решаем один раз, при первой попытке: потом его же первая часть уже дошла или клиент ответил, а номер части это и номер сообщения в сервисе. Другой порядок отправил бы текст второй раз, а файл ни разу. */
async function textFirst(sql: Sql, m: Outgoing, room: Room): Promise<boolean> {
  const [was] = await sql<{ kind: string }[]>`select kind from messenger_events where message_id = ${m.id} and here and type = 'message' order by part limit 1`;
  return was ? was.kind === 'm.text' : !(await hasTalk(sql, room.id));
}

// ——— Что ———

interface Part {
  content: Wire;
  kind: string;
}
const SHOWS = { image: /^image\/(jpeg|png|webp)$/, video: /^video\/(mp4|3gpp)$/ };
const SOUND = /^audio\/(mpeg|mp4|aac|amr)$/;
/** Длина голосового в миллисекундах. null: внутри не Opus, и как голосовое сервис его не примет. */
export function opusLength(b: Buffer): number | null {
  if (b.subarray(0, 4).toString('latin1') !== 'OggS' || b.subarray(0, 200).indexOf('OpusHead') < 0) return null;
  const last = b.lastIndexOf('OggS');
  return last + 14 > b.length ? 0 : Math.max(0, Math.round(Number(b.readBigInt64LE(last + 6)) / 48));
}
/** Описание звука и видео в файле MP4. null: это не MP4, или файл обрезан. */
function moovOf(b: Buffer): Buffer | null {
  if (b.subarray(4, 8).toString('latin1') !== 'ftyp') return null;
  for (let at = 0; at + 16 <= b.length;) {
    const short = b.readUInt32BE(at);
    const size = short === 1 ? Number(b.readBigUInt64BE(at + 8)) : short || b.length - at;
    if (b.subarray(at + 4, at + 8).toString('latin1') === 'moov') return b.subarray(at, at + size);
    if (size < 8) return null;
    at += size;
  }
  return null;
}
/** То же для MP4. null: внутри не один только AAC. 0: длину файл не назвал, так бывает, когда его пишет браузер. */
export function aacLength(b: Buffer): number | null {
  const m = moovOf(b);
  if (!m || m.indexOf('mp4a') < 0 || m.indexOf('vide') >= 0) return null;
  const at = m.indexOf('mvhd');
  if (at < 0 || at + 36 > m.length) return 0;
  const [scale, length] = m[at + 4] === 1 ? [m.readUInt32BE(at + 24), Number(m.readBigUInt64BE(at + 28))] : [m.readUInt32BE(at + 16), m.readUInt32BE(at + 20)];
  // Все единицы: «длина неизвестна».
  return !scale || length >= 0xffffffff ? 0 : Math.round((length / scale) * 1000);
}
async function bytesOf(f: OutgoingFile): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const x of f.open()) parts.push(x as Buffer);
  return Buffer.concat(parts);
}
async function filePart(net: Net, f: OutgoingFile): Promise<Part> {
  const mime = f.mime.split(';')[0].trim().toLowerCase().replace('audio/x-m4a', 'audio/mp4');
  const voice = mime === (net.voiceMime ?? 'audio/ogg') && f.size < 20_000_000 ? (net.voiceMime ? aacLength : opusLength)(await bytesOf(f)) : null;
  const shows = net.shows ?? SHOWS;
  // Звук, который сервис голосовым не сочтёт, там уходит документом: так его и называем.
  const kind = voice !== null ? 'm.audio' : shows.image.test(mime) ? 'm.image' : shows.video.test(mime) ? 'm.video' : !net.voiceMime && SOUND.test(mime) ? 'm.audio' : 'm.file';
  return {
    kind,
    content: {
      msgtype: kind, body: f.name, filename: f.name, url: fileUrl(f.id), info: { mimetype: voice === null || net.voiceMime ? mime : 'audio/ogg; codecs=opus', size: f.size, ...(voice ? { duration: voice } : {}) },
      ...(voice === null ? {} : { 'org.matrix.msc3245.voice': {}, 'org.matrix.msc1767.audio': { duration: voice } }),
    },
  };
}
const textPart = (text: string): Part => ({ kind: 'm.text', content: { msgtype: 'm.text', body: text } });
/** fresh: с этим человеком ещё не говорили, textFirst. */
async function partsOf(net: Net, m: Outgoing, fresh: boolean): Promise<Part[]> {
  const files: Part[] = [];
  for (const f of m.files) files.push(await filePart(net, f));
  if (net.bare) {
    // Подписи к файлу у сервиса нет. А самым первым сообщением он принимает только текст: файл в чат, которого ещё нет, не уйдёт.
    if (fresh && m.files.length && !m.text) throw new ChannelError(tr('Первым сообщением этому человеку можно отправить только текст. Напишите пару слов, а файл отправьте следом'), { fatal: true });
    return !m.text ? files : fresh ? [textPart(m.text), ...files] : [...files, textPart(m.text)];
  }
  // Короткий текст едет подписью к первому файлу. Под звуком подписей не бывает.
  if (m.text && files[0] && files[0].kind !== 'm.audio' && m.text.length <= CAPTION) files[0].content.body = m.text;
  else if (m.text) files.unshift(textPart(m.text));
  return files;
}

// ——— Отправка ———

interface Push {
  id: string;
  type: string;
  content: Wire;
  redacts?: string;
}
/** Когда аккаунту можно отправить следующее: Net.pace. Ведёт это один процесс, тот, который отправляет. */
const turns = new Map<string, number>();
async function waitTurn(n: Num): Promise<void> {
  const { pace } = n.net;
  if (!pace) return;
  const at = Math.max(Date.now(), turns.get(n.id) ?? 0);
  turns.set(n.id, at + pace);
  await sleep(at - Date.now());
}
/** Соединиться с мостом не вышло: события он точно не видел. */
const UNHEARD = ['ECONNREFUSED', 'ENOENT'];
/** Отдаёт мосту то, что ещё не ушло. Каждая попытка это новая посылка с тем же номером сообщения. at остаётся прежним, пока неизвестно, чем кончилась прошлая попытка: по нему узнают её след. */
async function push(sql: Sql, door: BridgeDoor, n: Num, room: string, e: Push): Promise<void> {
  await waitTurn(n);
  const [row] = await sql<{ tries: number; at: Date }[]>`update messenger_events set at = case when unsure or (status in ('wait', 'bridge') and error is null) then at else ${new Date()} end, tries = tries + 1, status = 'wait', error = null where id = ${e.id} and status <> all(${DONE}) returning tries, at`;
  if (!row) return;
  try {
    await pushEvents(door, `${e.id}-${row.tries}`, [{ type: e.type, event_id: e.id, room_id: room, sender: userOf(n.id), origin_server_ts: row.at.getTime(), content: e.content, ...(e.redacts ? { redacts: e.redacts } : {}) }]);
  } catch (x) {
    await sql`update messenger_events set status = 'failed', error = 'NO_BRIDGE', unsure = unsure or ${!(x instanceof BridgeError && UNHEARD.includes(x.code))} where id = ${e.id} and status = 'wait'`;
    if (!(x instanceof BridgeError)) throw x;
    throw new ChannelError(tr(NO_BRIDGE));
  }
}
export async function send(sql: Sql, net: Net, m: Outgoing): Promise<Sent> {
  const door = await needDoor(net);
  const n = await numberFor(sql, net, m.account);
  const room = await roomFor(sql, door, n, m.address, m.id);
  const parts = await partsOf(net, m, !!net.bare && !!m.files.length && (await textFirst(sql, m, room)));
  // Цитата только из этого же чата: иначе клиент получил бы слова постороннего человека.
  const [quoted] = m.replyTo ? await sql`select 1 from messenger_events where id = ${m.replyTo} and room_id = ${room.id} and type = 'message'` : [];
  // У документа и звука без подписей сервис потерял бы и цитату: она стоит на тексте, если он есть.
  if (quoted) (net.bare ? (parts.find((p) => p.kind === 'm.text') ?? parts[0]) : parts[0]).content['m.relates_to'] = { 'm.in_reply_to': { event_id: m.replyTo } };
  // Таймер у чата один на всех: исчезнет и наше сообщение.
  const timer = !!net.timed && ((await sql<{ timer: boolean }[]>`select timer from messenger_events where room_id = ${room.id} and type = 'message' order by at desc limit 1`)[0]?.timer ?? false);
  // Строки всех частей появляются до отправки: по ним видно, что дошло всё, а не только начало.
  for (const [part, p] of parts.entries()) await sql`insert into messenger_events ${sql({ id: idOf(net, m.id, part), room_id: room.id, sender: userOf(n.id), type: 'message', kind: p.kind, out: true, here: true, message_id: m.id, part, timer, status: 'wait', at: new Date() })} on conflict (id) do update set room_id = excluded.room_id`;
  for (const [part, p] of parts.entries()) {
    if (m.signal?.aborted) throw outOfTime();
    await push(sql, door, n, room.id, { id: idOf(net, m.id, part), type: 'm.room.message', content: p.content });
  }
  const all = await wholeOf(sql, m.id);
  const person: Person = room.person;
  return {
    externalId: (await firstOf(sql, m.id)) ?? idOf(net, m.id), ...(all && all.status !== 'failed' ? { status: all.status } : { later: Math.max(2, Math.ceil(timeFor(m.files) / 60_000)) }),
    ...(room.chat === m.address ? {} : { address: room.chat, label: person.label, name: person.name, ...(person.phone ? { phone: `+${person.phone}` } : {}) }),
  };
}

// ——— Судьба ———

type Fate = 'bridge' | 'sent' | 'delivered' | 'read' | 'failed';
const ORDER = ['failed', 'wait', 'bridge', 'sent', 'delivered', 'read'];
/** Что стало с сообщением целиком: самое слабое из его частей. null: ещё в пути. */
async function wholeOf(db: Db, messageId: string): Promise<{ status: 'sent' | 'delivered' | 'read' | 'failed'; error: string | null; parts: number; first: string } | null> {
  const list = await db<{ id: string; status: Fate | 'wait'; error: string | null }[]>`select id, status, error from messenger_events where message_id = ${messageId} and here and type = 'message' order by part`;
  const weak = [...list].sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status))[0];
  return !weak || weak.status === 'wait' || weak.status === 'bridge' ? null : { status: weak.status, error: weak.error, parts: list.length, first: list[0].id };
}
/** Под каким номером сообщение известно мосту: после сбоя он бывает новым, см. claim. */
const firstOf = async (db: Db, messageId: string): Promise<string | undefined> => (await db<{ id: string }[]>`select id from messenger_events where message_id = ${messageId} and here and type = 'message' order by part limit 1`)[0]?.id;
/** Мост такого чата не знает: его поставили заново или вернули из прежних данных. */
const LOST = /not a portal/i;
/** Сколько раз отдаём мосту одно сообщение сами, пока сервис просит подождать. Дальше решает человек. */
const AGAIN = 3;
/** Пометка в messenger_events.error, которой человек не видит: сервис попросил подождать столько секунд, и повторим мы сами. */
const PAUSE = /^AGAIN:(\d+)$/;

/** Отказ касается всего аккаунта: какого и какой. */
type Blow = { account: string; no: Refused };
async function takeFate(tx: Db, id: string, said: Fate, info: string): Promise<Blow | null> {
  // Отметки о частях одного сообщения приходят разом: по очереди, иначе каждая сочла бы другую ещё не дошедшей.
  await tx`select 1 from client_messages where id = (select message_id from messenger_events where id = ${id} and here) for update`;
  const [e] = await tx<{ type: string; status: Fate | 'wait'; tries: number; unsure: boolean; message_id: string | null; room_id: string; account_id: string; channel: string; account: string }[]>`select e.type, e.status, e.tries, e.unsure, e.message_id, e.room_id, r.account_id, a.channel, a.account from messenger_events e join messenger_rooms r on r.id = e.room_id join channel_accounts a on a.id = r.account_id where e.id = ${id} and e.here for update of e`;
  // Отметки приходят и вразнобой: назад статус не идёт, а отказ после доставки ничего не значит.
  if (!e || (said === 'failed' ? DONE.includes(e.status) : ORDER.indexOf(said) <= ORDER.indexOf(e.status))) return null;
  const no = said === 'failed' ? netFor(e.channel)!.fail(info) : null;
  const to: Fate = no?.done ? 'sent' : said;
  const again = no?.again !== undefined && e.tries < AGAIN ? no.again : null;
  // Дошла прошлая попытка, но под каким номером, мост не знает. Просьба подождать о ней ничего не говорит: что было неизвестно, то и осталось.
  const unsure = said === 'bridge' ? e.unsure : !!no && !LOST.test(info) && (!!no.done || !!no.unsure || (e.unsure && (no.again !== undefined || no.quiet !== undefined)));
  // Часть, которую отправим ещё раз сами, не отказ: иначе сообщение из нескольких частей сочли бы неушедшим раньше времени.
  await tx`update messenger_events set status = ${again !== null && e.type === 'message' ? 'wait' : to}, error = ${no?.done ? null : again !== null ? `AGAIN:${again}` : (no?.why ?? null)}, unsure = ${unsure} where id = ${id}`;
  const blow = no?.cold || no?.code || no?.quiet !== undefined ? { account: e.account_id, no } : null;
  if (e.type !== 'message' || !e.message_id) return blow;
  if (to === 'failed' && LOST.test(info) && e.tries < 2) {
    // Чат откроется заново, и сообщение уйдёт само: человеку делать нечего.
    await tx`update messenger_rooms set state = state || '{"lost": true}' where id = ${e.room_id}`;
    await tx`update client_messages set status = 'queued', next_at = now() where id = ${e.message_id} and status = 'sending'`;
    return null;
  }
  // Сервис сам назвал срок, и он короткий: на экране сообщение пока отправляется.
  if (again !== null) {
    await tx`update client_messages set status = 'queued', next_at = now() + make_interval(secs => ${again + 1}) where id = ${e.message_id} and status = 'sending'`;
    return blow;
  }
  const all = await wholeOf(tx, e.message_id);
  if (!all) return blow;
  const text = all.status === 'failed' ? (all.parts > 1 ? tr('Дошло не всё. {text}', { text: all.error ?? '' }) : (all.error ?? '')) : undefined;
  await setStatus(tx, { channel: e.channel, account: e.account, id: e.message_id, externalId: all.first, status: all.status, ...(text === undefined ? {} : { error: text, part: all.parts > 1 }) });
  return blow;
}
/** Сервис ограничил сам аккаунт. Записываем после судьбы сообщения: у неё свои замки. */
async function takeBlow(sql: Sql, { account, no }: Blow): Promise<void> {
  const n = await findNumber(sql, account);
  if (!n) return;
  if (no.code && n.net.codes[no.code]) await setState(sql, n.id, n.net.codes[no.code].state, no.code);
  // Просили подождать весь аккаунт: ждут и остальные его сообщения, и отметки, см. holds.
  const { cold } = n.net.words;
  if (no.quiet !== undefined) await pauseAll(sql, n, no.quiet, no.worse);
  if (!no.cold || !cold) return;
  await atomic(sql, async (tx) => {
    const [was] = await tx<{ cold: boolean }[]>`select coalesce(cold_until > now(), false) as cold from messenger_accounts where account_id = ${n.id} for update`;
    await tx`update messenger_accounts set cold_until = now() + interval '1 day' where account_id = ${n.id}`;
    // Пока срок идёт, об этом уже сказали.
    if (!was?.cold) await tellAdmins(tx, cold.tell(n.name));
  });
}
/** Мост рассказывает об отправленном: разобрал, отдал сервису, доставлено. О чужих событиях молчим. */
export async function takeFates(sql: Sql, list: Wire[]): Promise<void> {
  for (const x of list) {
    const to = x.status === 'DELIVERED' ? 'delivered' : x.status === 'SUCCESS' ? (x.step === 'REMOTE' ? 'sent' : 'bridge') : x.status === 'WILL_RETRY' ? null : 'failed';
    const blow = to && (await atomic(sql, (tx) => takeFate(tx, String(x.event_id ?? ''), to, `${String(x.status)} ${String(x.info ?? '')}`)));
    if (blow) await takeBlow(sql, blow);
  }
}

/** Записанное до этого мига мост может прислать ещё раз, под новыми номерами: его перезапустили, или в аккаунт вошли заново и старое он отдаёт сначала. null: такого не было. */
export async function borderOf(room: Room): Promise<Date | null> {
  const started = (await pulseOf(room.net.id))?.startedAt;
  const last = Math.max(started ? Date.parse(started) : 0, room.net.past ? (room.entered?.getTime() ?? 0) : 0);
  return last ? new Date(last) : null;
}
/** Насколько часы сервиса и наши могут разойтись вместе со временем первой попытки. */
const NEAR = 10 * 60_000;
/**
 * Связь оборвалась, когда сервис сообщение уже взял, а мост об этом ещё не записал. Потом оно приходит как новое, написанное с телефона, под номером, который знает только мост. В переписке оно одно и то же:
 * узнаём его по чату, виду, тексту и времени и отдаём прежнему сообщению новый номер, иначе ни исправить, ни удалить его было бы нельзя. true: узнали, записывать нечего.
 * Ищем только среди тех, чья судьба и правда неизвестна: ответа не было, или мост с тех пор перезапустили. Отказал сам сервис или сообщение отправляется прямо сейчас: значит, это другое, с телефона.
 * again: в аккаунт вошли заново, и мост присылает то, что было до этого мига, ещё раз. Тогда ищем и среди дошедшего, ближайшее по времени первым.
 */
export async function claim(tx: Db, room: Room, id: string, x: { at: Date; kind: string; text: string; file: string | null }, again?: Date): Promise<boolean> {
  const since = await borderOf(room);
  const list = await tx<{ id: string; message_id: string; status: string; part: number; text: string; file: string | null }[]>`select e.id, e.message_id, e.status, e.part, m.text, case when e.kind <> 'm.text' then (select f.file_id::text from client_files f where f.message_id = m.id order by f.position limit 1 offset (select count(*) from messenger_events p where p.message_id = m.id and p.here and p.type = 'message' and p.kind <> 'm.text' and p.part < e.part)) end as file
    from messenger_events e join client_messages m on m.id = e.message_id where e.room_id = ${room.id} and e.here and e.type = 'message' and e.kind = ${x.kind} and m.removed_at is null
      and e.at between ${new Date(x.at.getTime() - NEAR)} and ${new Date(x.at.getTime() + NEAR)}
      and ${again ? tx`e.status = any(${DONE}) and e.created_at < ${again}` : tx`(e.unsure or (e.status in ('wait', 'bridge') and e.tries > 0 and e.error is null and e.at < ${since}))`} order by ${again ? tx`abs(extract(epoch from e.at - ${x.at}::timestamptz))` : tx`e.at`}, e.part`;
  for (const old of list) {
    const { file } = old;
    const words = x.kind === 'm.text' ? x.text.trim() === old.text.trim() : !x.text.trim() || x.text.trim() === old.text.trim();
    // Снимки и видео сервис пережимает, и побайтно они не совпадут.
    if (!words || !file !== !x.file || (file && !['m.image', 'm.video'].includes(x.kind) && !(await sameFile(tx, file, x.file)))) continue;
    await tx`update messenger_events set type = 'other', message_id = null, status = 'sent', error = null, unsure = false where id = ${old.id}`;
    await tx`update messenger_events set here = true, message_id = ${old.message_id}, part = ${old.part}, status = ${DONE.includes(old.status) ? old.status : 'sent'} where id = ${id}`;
    const all = await wholeOf(tx, old.message_id);
    if (all) await setStatus(tx, { channel: room.net.channel, account: room.account, id: old.message_id, externalId: all.first, status: all.status, ...(all.error ? { error: all.error } : {}) });
    else if (!old.part) await tx`update client_messages set external_id = ${id} where id = ${old.message_id}`;
    return true;
  }
  return false;
}

// ——— После отправки ———

const typed = new Map<string, NodeJS.Timeout>();
/** «Печатает» само не гаснет: через несколько секунд без новых нажатий говорим, что перестали. */
async function showTyping(door: BridgeDoor, room: string, user: string): Promise<void> {
  const say = (user_ids: string[]) => pushEvents(door, `typing-${randomUUID()}`, [], [{ type: 'm.typing', room_id: room, content: { user_ids } }]);
  clearTimeout(typed.get(room));
  typed.set(room, setTimeout(() => { typed.delete(room); void say([]).catch(() => {}); }, 6000).unref());
  await say([user]);
}
export const forgetTyping = (): void => { for (const t of typed.values()) clearTimeout(t); typed.clear(); };

export async function act(sql: Sql, net: Net, x: Act): Promise<void> {
  const door = await needDoor(net);
  const n = await numberFor(sql, net, x.account);
  const [r] = await sql<{ id: string }[]>`select id from messenger_rooms where account_id = ${n.id} and chat = ${x.address} order by created_at desc limit 1`;
  const room = r && (await loadRoom(sql, r.id));
  if (!room || room.quiet) { if (x.kind === 'typing' || x.kind === 'read') return; throw new ChannelError(net.words.noChat(), { fatal: true }); }
  // Пока на запрос не ответили, человек не должен видеть, что его читают. Ответ покажет это сам.
  if (room.asks && (x.kind === 'typing' || x.kind === 'read')) return;
  const user = userOf(n.id);
  if (x.kind === 'typing') return showTyping(door, room.id, user);
  const target = x.externalId!;
  if (x.kind === 'read') return void (await pushEvents(door, `read-${x.id}`, [], [{ type: 'm.receipt', room_id: room.id, content: { [target]: { 'm.read': { [user]: { ts: Date.now() } } } } }]).catch((e) => { grumble(net, tr('отметка не дошла'), e); throw new ChannelError(tr(NO_BRIDGE)); }));
  const todo = await plan(sql, net, x, target);
  for (const e of todo) {
    await sql`insert into messenger_events ${sql({ id: e.id, room_id: room.id, sender: user, type: x.kind, kind: x.kind === 'react' ? x.text.slice(0, 40) : '', out: true, here: true, target: e.redacts ?? target, status: 'wait', at: new Date() })} on conflict (id) do nothing`;
    await push(sql, door, n, room.id, e);
  }
  await settled(sql, net, todo.map((e) => e.id));
}
/** Из чего состоит действие. Удаление сообщения с несколькими файлами это удаление каждой его части. */
async function plan(sql: Sql, net: Net, x: Act, target: string): Promise<Push[]> {
  if (x.kind === 'edit') {
    // Подписей к файлам нет: текст ушёл отдельным сообщением, и правят его, а не файл, под номером которого всё сообщение известно переписке.
    const [own] = net.bare ? await sql<{ id: string }[]>`select id from messenger_events where message_id = ${x.messageId} and type = 'message' and kind = 'm.text' order by part limit 1` : [];
    if (own) target = own.id;
    const [e] = await sql<{ kind: string; here: boolean; file: string | null; name: string | null; mime: string | null }[]>`select e.kind, e.here, f.id as file, f.name, f.mime from messenger_events e left join client_files c on c.message_id = e.message_id and c.position = (select min(position) from client_files where message_id = e.message_id) left join files f on f.id = c.file_id where e.id = ${target}`;
    const media = e && e.kind !== 'm.text' && e.name ? { msgtype: e.kind, filename: e.name, info: { mimetype: e.mime }, ...(net.whole ? { url: fileUrl(e.file!, e.here) } : {}) } : { msgtype: 'm.text' };
    return [{ id: idOf(net, x.id), type: 'm.room.message', content: { ...media, body: `* ${x.text}`, 'm.new_content': { ...media, body: x.text }, 'm.relates_to': { rel_type: 'm.replace', event_id: target } } }];
  }
  const gone = sql`not exists (select 1 from messenger_events r where r.target = e.id and r.type = 'remove' and (r.status is null or r.status = any(${DONE})))`;
  // Номер просьбы берём от самой части, а не от места в списке: при повторе уже удалённых в нём нет, и чужой номер значил бы «уже сделано».
  const remove = (list: { id: string; part: number }[]): Push[] => list.map((e) => ({ id: idOf(net, x.id, e.part), type: 'm.room.redaction', content: { redacts: e.id }, redacts: e.id }));
  if (x.kind === 'remove') return remove(await sql<{ id: string; part: number }[]>`select e.id, e.part from messenger_events e where e.message_id = ${x.messageId} and e.type = 'message' and ${gone} order by e.part`);
  if (x.text) return [{ id: idOf(net, x.id), type: 'm.reaction', content: { 'm.relates_to': { rel_type: 'm.annotation', event_id: target, key: x.text } } }];
  // Снимаем последний свой отклик, даже если его поставили с телефона: на сообщении он один.
  return remove(await sql<{ id: string; part: number }[]>`select e.id, e.part from messenger_events e where e.target = ${target} and e.type = 'react' and e.out and ${gone} order by e.created_at desc limit 1`);
}
/** Сколько ждать ответа сервиса о правке и удалении, в миллисекундах. Меняют это только проверки. */
export const patience = { act: 60_000 };
/** Ждёт, что ответит сервис: правка и удаление видны в переписке, только когда они случились и у клиента. */
async function settled(sql: Sql, net: Net, ids: string[]): Promise<void> {
  for (const until = Date.now() + patience.act; ids.length; await sleep(300)) {
    const list = await sql<{ status: string; error: string | null }[]>`select status, error from messenger_events where id = any(${ids})`;
    const bad = list.find((e) => e.status === 'failed');
    const pause = PAUSE.exec(bad?.error ?? '')?.[1];
    if (pause) throw new ChannelError(tr('Сервис просит подождать. CRM повторит сама'), { retryAfter: Number(pause) + 1 });
    if (bad) throw new ChannelError(bad.error ?? tr(NO_BRIDGE), { fatal: true });
    if (list.every((e) => DONE.includes(e.status))) return;
    if (Date.now() > until) throw new ChannelError(net.words.mute());
  }
}
