// Отправка: сообщения, правки, удаления, отклики, «прочитано» и «печатает». И судьба отправленного, о которой мост рассказывает потом.
// Номер сообщения в самом сервисе получается из номера сообщения CRM: повтор после обрыва или сбоя уходит с ним же, и второго у клиента не будет.
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { tr } from '@crm/shared/i18n';
import type { BridgeDoor } from '@crm/shared/upgrade/bridges';
import type { Act } from '../../core/channel-acts.ts';
import { ChannelError, outOfTime, setStatus, timeFor, type Outgoing, type OutgoingFile, type Sent } from '../../core/channels.ts';
import type { Db, Sql } from '../../db.ts';
import { atomic } from '../engine/run.ts';
import { BridgeError, manage, pushEvents } from './bridge.ts';
import { CHANNEL, chatOfPhone, grumble, needDoor, NO_BRIDGE, OWN, userOf, type Wire } from './kit.ts';
import { fileUrl } from './media.ts';
import { findNumber, type Num } from './numbers.ts';
import type { Person } from './people.ts';
import { isPersonal, PERSONAL } from './skip.ts';
import { loadRoom, type Room } from './take.ts';

const idOf = (id: string, part = 0): string => `${OWN}3EB0${createHash('sha256').update(`${id}:${part}`).digest('hex').slice(0, 18).toUpperCase()}`;
/** Длиннее этого подпись к файлу уходит отдельным сообщением: под снимком её свернут. */
const CAPTION = 1024;
const DONE = ['sent', 'delivered', 'read'];

// ——— Куда ———

async function numberFor(sql: Sql, account: string): Promise<Num> {
  const n = await findNumber(sql, account);
  if (!n || n.archived_at || !n.phone) throw new ChannelError(tr('Номер ещё не подключён'), { fatal: true });
  return n;
}
/** Новый чат у моста: пишем первыми или мост о чате забыл, потому что его поставили заново. */
async function openChat(sql: Sql, door: BridgeDoor, n: Num, whom: string): Promise<Room> {
  const r = await manage(door, 'POST', `/create_dm/${encodeURIComponent(whom)}`, userOf(n.id), { body: {}, wait: 40_000 }).catch((e: unknown) => {
    if (e instanceof BridgeError && e.code === 'M_NOT_FOUND') throw new ChannelError(tr('Этого номера нет в WhatsApp'), { fatal: true });
    if (e instanceof BridgeError && !e.status) throw new ChannelError(tr(NO_BRIDGE));
    throw new ChannelError(tr('WhatsApp не открыл новый чат. Напишите этому человеку с телефона'));
  });
  const room = await loadRoom(sql, String(r.dm_room_mxid ?? ''));
  if (!room || room.account_id !== n.id) throw new ChannelError(tr('WhatsApp не открыл новый чат. Напишите этому человеку с телефона'), { fatal: true });
  await sql`update messenger_rooms set state = state - 'lost' where id = ${room.id}`;
  return room;
}
async function roomFor(sql: Sql, door: BridgeDoor, n: Num, address: string): Promise<Room> {
  const digits = address.startsWith('phone:') ? address.slice(6) : '';
  const [r] = await sql<{ id: string; lost: boolean }[]>`select r.id, r.state ? 'lost' as lost from messenger_rooms r left join messenger_people p on p.id = r.peer where r.account_id = ${n.id} and (r.chat = ${digits ? chatOfPhone(digits) : address} or (${digits !== ''} and p.phone = ${digits})) order by r.created_at desc limit 1`;
  const room = r && (await loadRoom(sql, r.id));
  if (room?.personal || (!room && (await isPersonal(sql, n.id, address, digits)))) throw new ChannelError(tr(PERSONAL), { fatal: true });
  return room && !r.lost ? room : openChat(sql, door, n, digits ? `+${digits}` : address.endsWith('@s.whatsapp.net') ? `+${address.split('@')[0]}` : address);
}

// ——— Что ———

interface Part {
  content: Wire;
  kind: string;
}
const KINDS: [kind: string, mimes: RegExp][] = [['m.image', /^image\/(jpeg|png|webp)$/], ['m.video', /^video\/(mp4|3gpp)$/], ['m.audio', /^audio\/(mpeg|mp4|aac|amr)$/]];
/** Длина голосового в миллисекундах. null: внутри не Opus, и как голосовое сервис его не примет. */
export function opusLength(b: Buffer): number | null {
  if (b.subarray(0, 4).toString('latin1') !== 'OggS' || b.subarray(0, 200).indexOf('OpusHead') < 0) return null;
  const last = b.lastIndexOf('OggS');
  return last + 14 > b.length ? 0 : Math.max(0, Math.round(Number(b.readBigInt64LE(last + 6)) / 48));
}
async function bytesOf(f: OutgoingFile): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const x of f.open()) parts.push(x as Buffer);
  return Buffer.concat(parts);
}
async function filePart(f: OutgoingFile, caption: string): Promise<Part> {
  const mime = f.mime.split(';')[0].trim().toLowerCase();
  const voice = mime === 'audio/ogg' && f.size < 20_000_000 ? opusLength(await bytesOf(f)) : null;
  const kind = voice !== null ? 'm.audio' : (KINDS.find(([, x]) => x.test(mime))?.[0] ?? 'm.file');
  return {
    kind,
    content: {
      msgtype: kind, body: caption || f.name, filename: f.name, url: fileUrl(f.id), info: { mimetype: voice === null ? mime : 'audio/ogg; codecs=opus', size: f.size, ...(voice ? { duration: voice } : {}) },
      ...(voice === null ? {} : { 'org.matrix.msc3245.voice': {}, 'org.matrix.msc1767.audio': { duration: voice } }),
    },
  };
}
const textPart = (text: string): Part => ({ kind: 'm.text', content: { msgtype: 'm.text', body: text } });
async function partsOf(m: Outgoing): Promise<Part[]> {
  const files: Part[] = [];
  for (const f of m.files) files.push(await filePart(f, ''));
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
/** Отдаёт мосту то, что ещё не ушло. Каждая попытка это новая посылка с тем же номером сообщения. */
async function push(sql: Sql, door: BridgeDoor, n: Num, room: string, e: Push): Promise<void> {
  const [row] = await sql<{ tries: number; at: Date }[]>`update messenger_events set tries = tries + 1, status = 'wait', error = null where id = ${e.id} and status <> all(${DONE}) returning tries, at`;
  if (!row) return;
  try {
    await pushEvents(door, `${e.id}-${row.tries}`, [{ type: e.type, event_id: e.id, room_id: room, sender: userOf(n.id), origin_server_ts: row.at.getTime(), content: e.content, ...(e.redacts ? { redacts: e.redacts } : {}) }]);
  } catch (x) {
    await sql`update messenger_events set status = 'failed', error = 'NO_BRIDGE' where id = ${e.id} and status = 'wait'`;
    if (!(x instanceof BridgeError)) throw x;
    throw new ChannelError(tr(NO_BRIDGE));
  }
}
export async function send(sql: Sql, m: Outgoing): Promise<Sent> {
  const door = await needDoor();
  const n = await numberFor(sql, m.account);
  const room = await roomFor(sql, door, n, m.address);
  const parts = await partsOf(m);
  // Цитата только из этого же чата: иначе клиент получил бы слова постороннего человека.
  const [quoted] = m.replyTo ? await sql`select 1 from messenger_events where id = ${m.replyTo} and room_id = ${room.id} and type = 'message'` : [];
  if (quoted) parts[0].content['m.relates_to'] = { 'm.in_reply_to': { event_id: m.replyTo } };
  // Строки всех частей появляются до отправки: по ним видно, что дошло всё, а не только начало.
  for (const [part, p] of parts.entries()) await sql`insert into messenger_events ${sql({ id: idOf(m.id, part), room_id: room.id, sender: userOf(n.id), type: 'message', kind: p.kind, out: true, here: true, message_id: m.id, part, status: 'wait', at: new Date() })} on conflict (id) do update set room_id = excluded.room_id`;
  for (const [part, p] of parts.entries()) {
    if (m.signal?.aborted) throw outOfTime();
    await push(sql, door, n, room.id, { id: idOf(m.id, part), type: 'm.room.message', content: p.content });
  }
  const all = await wholeOf(sql, m.id);
  const person: Person = room.person;
  return {
    externalId: idOf(m.id), ...(all && all.status !== 'failed' ? { status: all.status } : { later: Math.max(2, Math.ceil(timeFor(m.files) / 60_000)) }),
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
/** Мост объясняет отказ по-английски и для разработчиков. Здесь то, что из этого следует для человека. */
const WHY: [RegExp, () => string][] = [
  [/restricted your account/i, () => tr('WhatsApp временно не даёт этому номеру писать новым людям. Тем, кто уже писал, отвечать можно')],
  [/rate.?limit/i, () => tr('WhatsApp просит писать реже. Подождите несколько минут и нажмите «Повторить»')],
  [/not connected|not logged in|disconnected/i, () => tr('Номер в эту минуту был не на связи. Нажмите «Повторить»')],
  [/no response|time.?out|deadline/i, () => tr('WhatsApp не ответил, и неизвестно, дошло ли сообщение. Нажмите «Повторить»: если оно дошло, второго у клиента не будет')],
  [/too large/i, () => tr('Файл слишком большой для WhatsApp')],
  [/convert|unsupported|media/i, () => tr('WhatsApp не принял этот файл. Отправьте его в другом виде, например PDF или JPEG')],
  [/permission/i, () => tr('WhatsApp не разрешил это действие. Возможно, клиент заблокировал номер')],
];
const whyFrom = (info: string): string => WHY.find(([x]) => x.test(info))?.[1]() ?? tr('WhatsApp не принял сообщение. Подождите минуту и нажмите «Повторить»');
/** Мост такого чата не знает: его поставили заново или вернули из прежних данных. */
const LOST = /not a portal/i;

async function takeFate(tx: Db, id: string, to: Fate, info: string): Promise<void> {
  // Отметки о частях одного сообщения приходят разом: по очереди, иначе каждая сочла бы другую ещё не дошедшей.
  await tx`select 1 from client_messages where id = (select message_id from messenger_events where id = ${id} and here) for update`;
  const [e] = await tx<{ type: string; status: Fate | 'wait'; tries: number; message_id: string | null; room_id: string; account: string }[]>`select e.type, e.status, e.tries, e.message_id, e.room_id, a.account from messenger_events e join messenger_rooms r on r.id = e.room_id join channel_accounts a on a.id = r.account_id where e.id = ${id} and e.here for update of e`;
  // Отметки приходят и вразнобой: назад статус не идёт, а отказ после доставки ничего не значит.
  if (!e || (to === 'failed' ? DONE.includes(e.status) : ORDER.indexOf(to) <= ORDER.indexOf(e.status))) return;
  const error = to === 'failed' ? whyFrom(info) : null;
  await tx`update messenger_events set status = ${to}, error = ${error} where id = ${id}`;
  if (e.type !== 'message' || !e.message_id) return;
  if (to === 'failed' && LOST.test(info) && e.tries < 2) {
    // Чат откроется заново, и сообщение уйдёт само: человеку делать нечего.
    await tx`update messenger_rooms set state = state || '{"lost": true}' where id = ${e.room_id}`;
    await tx`update client_messages set status = 'queued', next_at = now() where id = ${e.message_id} and status = 'sending'`;
    return;
  }
  const all = await wholeOf(tx, e.message_id);
  if (!all) return;
  const text = all.status === 'failed' ? (all.parts > 1 ? tr('Дошло не всё. {text}', { text: all.error ?? '' }) : (all.error ?? '')) : undefined;
  await setStatus(tx, { channel: CHANNEL, account: e.account, id: e.message_id, externalId: all.first, status: all.status, ...(text === undefined ? {} : { error: text, part: all.parts > 1 }) });
}
/** Мост рассказывает об отправленном: разобрал, отдал сервису, доставлено. О чужих событиях молчим. */
export async function takeFates(sql: Sql, _door: BridgeDoor, list: Wire[]): Promise<void> {
  for (const x of list) {
    const to = x.status === 'DELIVERED' ? 'delivered' : x.status === 'SUCCESS' ? (x.step === 'REMOTE' ? 'sent' : 'bridge') : x.status === 'WILL_RETRY' ? null : 'failed';
    if (to) await atomic(sql, (tx) => takeFate(tx, String(x.event_id ?? ''), to, `${String(x.status)} ${String(x.info ?? '')}`));
  }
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

export async function act(sql: Sql, x: Act): Promise<void> {
  const door = await needDoor();
  const n = await numberFor(sql, x.account);
  const [r] = await sql<{ id: string }[]>`select id from messenger_rooms where account_id = ${n.id} and chat = ${x.address} order by created_at desc limit 1`;
  const room = r && (await loadRoom(sql, r.id));
  if (!room || room.quiet) { if (x.kind === 'typing' || x.kind === 'read') return; throw new ChannelError(tr('Этого чата у номера больше нет'), { fatal: true }); }
  const user = userOf(n.id);
  if (x.kind === 'typing') return showTyping(door, room.id, user);
  const target = x.externalId!;
  if (x.kind === 'read') return void (await pushEvents(door, `read-${x.id}`, [], [{ type: 'm.receipt', room_id: room.id, content: { [target]: { 'm.read': { [user]: { ts: Date.now() } } } } }]).catch((e) => { grumble(tr('отметка не дошла'), e); throw new ChannelError(tr(NO_BRIDGE)); }));
  const todo = await plan(sql, x, target);
  for (const e of todo) {
    await sql`insert into messenger_events ${sql({ id: e.id, room_id: room.id, sender: user, type: x.kind, out: true, here: true, target: e.redacts ?? target, status: 'wait', at: new Date() })} on conflict (id) do nothing`;
    await push(sql, door, n, room.id, e);
  }
  await settled(sql, todo.map((e) => e.id));
}
/** Из чего состоит действие. Удаление сообщения с несколькими файлами это удаление каждой его части. */
async function plan(sql: Sql, x: Act, target: string): Promise<Push[]> {
  if (x.kind === 'edit') {
    const [e] = await sql<{ kind: string; name: string | null; mime: string | null }[]>`select e.kind, f.name, f.mime from messenger_events e left join client_files c on c.message_id = e.message_id and c.position = (select min(position) from client_files where message_id = e.message_id) left join files f on f.id = c.file_id where e.id = ${target}`;
    const media = e && e.kind !== 'm.text' && e.name ? { msgtype: e.kind, filename: e.name, info: { mimetype: e.mime } } : { msgtype: 'm.text' };
    return [{ id: idOf(x.id), type: 'm.room.message', content: { ...media, body: `* ${x.text}`, 'm.new_content': { ...media, body: x.text }, 'm.relates_to': { rel_type: 'm.replace', event_id: target } } }];
  }
  const gone = sql`not exists (select 1 from messenger_events r where r.target = e.id and r.type = 'remove' and (r.status is null or r.status = any(${DONE})))`;
  // Номер просьбы берём от самой части, а не от места в списке: при повторе уже удалённых в нём нет, и чужой номер значил бы «уже сделано».
  const remove = (list: { id: string; part: number }[]): Push[] => list.map((e) => ({ id: idOf(x.id, e.part), type: 'm.room.redaction', content: { redacts: e.id }, redacts: e.id }));
  if (x.kind === 'remove') return remove(await sql<{ id: string; part: number }[]>`select e.id, e.part from messenger_events e where e.message_id = ${x.messageId} and e.type = 'message' and ${gone} order by e.part`);
  if (x.text) return [{ id: idOf(x.id), type: 'm.reaction', content: { 'm.relates_to': { rel_type: 'm.annotation', event_id: target, key: x.text } } }];
  // Снимаем последний свой отклик, даже если его поставили с телефона: на сообщении он один.
  return remove(await sql<{ id: string; part: number }[]>`select e.id, e.part from messenger_events e where e.target = ${target} and e.type = 'react' and e.out and ${gone} order by e.created_at desc limit 1`);
}
/** Сколько ждать ответа сервиса о правке и удалении, в миллисекундах. Меняют это только проверки. */
export const patience = { act: 60_000 };
/** Ждёт, что ответит сервис: правка и удаление видны в переписке, только когда они случились и у клиента. */
async function settled(sql: Sql, ids: string[]): Promise<void> {
  for (const until = Date.now() + patience.act; ids.length; await sleep(300)) {
    const list = await sql<{ status: string; error: string | null }[]>`select status, error from messenger_events where id = any(${ids})`;
    const bad = list.find((e) => e.status === 'failed');
    if (bad) throw new ChannelError(bad.error ?? tr(NO_BRIDGE), { fatal: true });
    if (list.every((e) => DONE.includes(e.status))) return;
    if (Date.now() > until) throw new ChannelError(tr('WhatsApp не ответил. CRM попробует ещё раз'));
  }
}
