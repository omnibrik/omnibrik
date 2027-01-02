// Сервер для моста: только те запросы, которые мост действительно делает. Слушает сокет, порта нет. Путь к сокету назвала служба.
// Держит его один процесс: остальные ждут у замка в базе и подхватят, если этот остановится.
import { timingSafeEqual } from 'node:crypto';
import { chmodSync, rmSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { tr } from '@crm/shared/i18n';
import { LOGIN_GOING } from '@crm/shared/messengers';
import { beats, type BridgeDoor } from '@crm/shared/upgrade/bridges';
import { config } from '../../config.ts';
import { hold, type Hold } from '../../core/bus.ts';
import { AppError, faultOf } from '../../core/errors.ts';
import type { Db, Sql } from '../../db.ts';
import { doorOf, pulseOf } from '../bridges/state.ts';
import { atomic } from '../engine/run.ts';
import { answered } from './bridge.ts';
import { absent, accountOf, ADMIN, ADMIN_ROOM, DOMAIN, grumble, isPerson, later, MAX_FILE, refused, userOf, WireError, type Wire } from './kit.ts';
import { loginTick, stopLogins } from './login.ts';
import { download, dropMedia, fileUrl, upload } from './media.ts';
import { NETS, type Net } from './nets/index.ts';
import { askStates, takeState, tellNeeds, watchWaits } from './numbers.ts';
import { BOT, forgetIdle, forgetStrangers, needPerson, profileOf, takeProfile } from './people.ts';
import { noteCame, watchRequests } from './requests.ts';
import { takeFates } from './send.ts';
import { CREATED, loadRoom, newEvent, type Room } from './rooms.ts';
import { isPersonal, keepOut, shutBot, teach } from './skip.ts';
import { isPast, takeEvent, takeJoin, takeMove, takeRead, takeTyping, watchCalls, watchRooms } from './take.ts';

const MAX_JSON = 2 * 1024 * 1024;
/** Комната моста: «!чат.номер:crm.local». */
const ROOM = /^!(.+)\.(\d+):crm\.local$/;
/** Кем может назваться мост этой сети. */
const isOurs = (net: Net, user: string): boolean => user === net.bot || user === ADMIN || isPerson(net, user) || accountOf(user) !== null || !!net.crowd?.test(user);

interface Ask {
  sql: Sql;
  net: Net;
  door: BridgeDoor;
  /** То, что стоит в адресе на месте звёздочек. */
  p: string[];
  q: URLSearchParams;
  /** От чьего имени. */
  user: string;
  body: () => Promise<Wire>;
  req: IncomingMessage;
  res: ServerResponse;
}
type Act = (a: Ask) => unknown | Promise<unknown>;

// ——— Комнаты ———

/** Чей это номер. off: его отключили или из него вышли. null: CRM такого не знает. */
const ownerOf = async (db: Db, net: Net, own: string): Promise<{ id: string; off: boolean } | null> =>
  (await db<{ id: string; off: boolean }[]>`select a.id, (a.archived_at is not null or m.state = 'new') as off from messenger_accounts m join channel_accounts a on a.id = m.account_id where m.net = ${net.id} and m.own = ${own} and m.own <> '' order by a.archived_at is null desc limit 1`)[0] ?? null;
/** Кто-то прямо сейчас входит, и чей будет номер, станет ясно через секунды. До этого не отказываем и не выбрасываем: мост повторит. Ответа на вход не дождались, а он мог удаться: так же, пока не вышел его срок. */
const entering = async (a: Ask): Promise<boolean> => (await a.sql`select 1 from messenger_accounts where net = ${a.net.id} and (login ->> 'step' = any(${[...LOGIN_GOING]}) or (login ->> 'late' = 'true' and (login ->> 'startedAt')::timestamptz > ${new Date(Date.now() - a.net.loginLife)})) limit 1`).length > 0;
/** Подключение, которому отдать чат. null: отдавать некому. Вход мог закончиться между двумя вопросами к базе, поэтому об отказе спрашиваем её ещё раз. */
async function takerOf(a: Ask, own: string): Promise<string | null> {
  for (let last = false; ; last = true) {
    const owner = await ownerOf(a.sql, a.net, own);
    if (owner && !owner.off) return owner.id;
    if (last) return null;
    if (await entering(a)) throw later();
  }
}
/** Время по здешним часам: с ним сравнивают, что написали раньше чата, а что потом, а база бывает и на другом сервере. */
const addRoom = (a: Ask, id: string, accountId: string, chat: string, state: Wire = {}) => a.sql`insert into messenger_rooms (id, account_id, chat, peer, state, created_at) values (${id}, ${accountId}, ${chat}, ${a.net.peerOf(chat)}, ${a.sql.json(state as never)}, ${new Date()}) on conflict (id) do nothing`;
/** Собеседник этого чата: телефон и @имя, если сервис их назвал. Карточка могла уже стереться, тогда её напомнит мост. */
async function knownAs(a: Ask, accountId: string, chat: string): Promise<{ phone: string; nick: string; bot: boolean }> {
  await needPerson(a.sql, a.net, a.door, accountId, chat);
  const [p] = await a.sql<{ phone: string | null; nick: string | null; bot: boolean }[]>`select phone, nick, bot from messenger_people where id = ${a.net.peerOf(chat)}`;
  return { phone: a.net.phoneOf(chat) || (p?.phone ?? ''), nick: p?.nick ?? '', bot: !!p?.bot };
}

/** Комната для события. Её может не быть: CRM восстановили из копии, а мост о чате помнит. Тогда она заводится заново, если такой чат мы берём. */
async function roomAt(a: Ask, id: string): Promise<Room> {
  const { net } = a;
  let room = await loadRoom(a.sql, id);
  // Чужая комната: её завёл мост другой сети.
  if (room && room.net !== net) throw absent('Room not found');
  if (!room) {
    const [, chat, own] = ROOM.exec(id) ?? [];
    const taker = own && !net.unwanted({ chat, own, direct: true, phone: '' }) ? await takerOf(a, own) : null;
    if (!taker) throw absent('Room not found');
    const who = await knownAs(a, taker, chat);
    if (net.unwanted({ chat, own, direct: true, ...who }) || (await isPersonal(a.sql, taker, { chat, ...who }))) throw absent('Room not found');
    await addRoom(a, id, taker, chat);
    room = (await loadRoom(a.sql, id))!;
  }
  // Номер одного подключения не пишет в чаты другого. Но он может как раз переходить в новое подключение вместе со своими чатами.
  const alien = (r: Room): boolean => !!accountOf(a.user) && a.user !== userOf(r.account_id);
  if (alien(room) || room.off) {
    if (await entering(a)) throw later();
    room = (await loadRoom(a.sql, id)) ?? room;
  }
  if (alien(room)) throw refused();
  return room;
}
/** Кого мост назвал вместе с чатом. Приглашённых настоящий мост не присылает, их заводит он сам, зато у администраторов группы здесь свои права. */
const namedIn = (net: Net, b: Wire): string[] => [...new Set([b.invite, b['com.beeper.initial_members'], Object.keys(b.power_level_content_override?.users ?? {})].flatMap((x) => (Array.isArray(x) ? x.map(String) : [])))].filter((x) => isPerson(net, x));
async function create(a: Ask): Promise<Wire> {
  const { net } = a;
  const b = await a.body();
  const id = String(b['com.beeper.local_room_id'] ?? '');
  const state = (Array.isArray(b.initial_state) ? b.initial_state : []) as Wire[];
  const channel = state.find((x) => x.type === 'm.bridge')?.content?.channel as Wire | undefined;
  const [, inId, ownInId] = ROOM.exec(id) ?? [];
  const chat = String(channel?.id ?? inId ?? '');
  const own = String(channel?.['fi.mau.receiver'] ?? ownInId ?? '');
  if (!inId || !chat) throw refused();
  const had = await loadRoom(a.sql, id);
  const first = factsIn(a, b, state);
  if (had && !had.quiet) {
    // Программу поставили заново или вернули из прежних данных, и чат она заводит снова. Верно то, что она говорит о нём сейчас: запрос могли уже принять. Своя метка «открыли мы» остаётся.
    await a.sql`update messenger_rooms set state = (state - 'lost') || ${a.sql.json(first as never)} where id = ${id}`;
    return { room_id: id };
  }
  const taker = await takerOf(a, own);
  if (!taker) throw refused();
  const direct = b.is_direct === true;
  let kind = net.unwanted({ chat, own, direct, phone: '' });
  if (!kind) {
    const who = await knownAs(a, taker, chat);
    kind = net.unwanted({ chat, own, direct, ...who }) ?? ((await isPersonal(a.sql, taker, { chat, ...who })) ? 'personal' : null);
  }
  if (kind) {
    await keepOut(a.sql, taker, chat, kind);
    // Мост сказал, что в «Запросах» что-то появилось, и это оно: искать нечего.
    if (net.requests && channel?.['com.beeper.message_request'] === true) await noteCame(a.sql, taker, new Date());
    // Снимок группы и её участников мост присылает ещё до этого запроса: не оставляем и их.
    for (const s of state) if (s.type === 'm.room.avatar') await dropMedia(a.sql, s.content?.url);
    if (kind === 'group') await forgetStrangers(a.sql, namedIn(net, b));
    // Сначала мост запоминает запрет, потом получает отказ.
    await teach(net, a.door, 'deny', [chat], own, 2000);
    throw refused();
  }
  await addRoom(a, id, taker, chat, first);
  return { room_id: id };
}
/** С чем чат заводят. */
function factsIn(a: Ask, b: Wire, state: Wire[]): Wire {
  const first: Wire = { [CREATED]: fact(a.user, { creator: a.user, room_version: '10' }), [key('m.room.power_levels')]: fact(a.user, b.power_level_content_override ?? {}), [key('m.room.join_rules')]: fact(a.user, { join_rule: 'invite' }) };
  for (const s of state) if (keeps(String(s.type))) first[key(String(s.type), String(s.state_key ?? ''))] = fact(a.user, plainFact(String(s.type), s.content ?? {}));
  for (const u of [a.user, ...((Array.isArray(b.invite) ? b.invite : []) as unknown[]).map(String)]) first[key('m.room.member', u)] = fact(a.user, { membership: u === a.user ? 'join' : 'invite' });
  return first;
}

/** Что мост записал о чате и может спросить снова. Имён, снимков и описаний здесь нет: имя человека лежит в его профиле, остальное CRM не нужно. */
const keeps = (type: string): boolean => !['m.room.name', 'm.room.avatar', 'm.room.topic'].includes(type);
/** Имя и снимок собеседника мост повторяет и в описании самого чата. Оставляем то, по чему чат узнают, и признак «Запроса». */
const CHANNEL = ['id', 'fi.mau.receiver', 'com.beeper.message_request'];
function plainFact(type: string, content: Wire): Wire {
  if (type === 'm.room.member') return { membership: content.membership };
  if (type !== 'm.bridge' && type !== 'uk.half-shot.bridge') return content;
  const channel = (content.channel ?? {}) as Wire;
  return { channel: Object.fromEntries(CHANNEL.filter((k) => channel[k] !== undefined).map((k) => [k, channel[k]])) };
}
const key = (type: string, state = ''): string => `${type} ${state}`;
const fact = (sender: string, content: Wire): Wire => ({ sender, content, id: newEvent(), ts: Date.now() });
const shown = (room: string, k: string, x: Wire): Wire => { const at = k.indexOf(' '); return { type: k.slice(0, at), state_key: k.slice(at + 1), sender: x.sender, content: x.content, event_id: x.id, origin_server_ts: x.ts, room_id: room }; };
async function setFact(a: Ask, room: Room, type: string, state: string, content: Wire): Promise<Wire> {
  const x = fact(a.user, plainFact(type, content));
  if (keeps(type)) await a.sql`update messenger_rooms set state = state || ${a.sql.json({ [key(type, state)]: x } as never)} where id = ${room.id}`;
  return { event_id: x.id };
}
const factsOf = async (a: Ask, room: Room): Promise<Wire> => (await a.sql<{ state: Wire }[]>`select state from messenger_rooms where id = ${room.id}`)[0]?.state ?? {};
const factsLike = async (a: Ask, id: string, type: string): Promise<Wire[]> => { const room = await roomAt(a, id); return Object.entries(await factsOf(a, room)).filter(([k]) => k.startsWith(`${type} `) || (!type && k.includes(' '))).map(([k, x]) => shown(room.id, k, x as Wire)); };

// ——— Лента ———

async function put(a: Ask, type: string, txn: string, content: Wire, redacts?: string): Promise<Wire> {
  if (a.p[0] === ADMIN_ROOM) {
    answered(a.door, String(content.body ?? ''));
    return { event_id: newEvent() };
  }
  const { net } = a;
  const ts = Number(a.q.get('ts'));
  const at = ts > 0 ? new Date(ts) : new Date();
  let room = await roomAt(a, a.p[0]);
  // В этом чате было только старое, и карточка собеседника уже стёрлась. Теперь пишут по-настоящему: без имени не понять и того, не из «Личного» ли он.
  if (net.past && !room.known && !isPast(room, at)) {
    await needPerson(a.sql, net, a.door, room.account_id, room.chat);
    room = (await loadRoom(a.sql, room.id)) ?? room;
  }
  const event_id = room.quiet ? newEvent() : await takeEvent(a.sql, a.door, room, { user: a.user, type, txn, content, at, ...(redacts ? { redacts } : {}) });
  if (room.quiet && room.asks && net.requests && isPerson(net, a.user)) await noteCame(a.sql, room.account_id, at, at > room.made);
  // Файл старого или уже записанного сообщения никому не нужен. То, что сообщение взяло, остаётся.
  if (room.quiet || net.past) await dropMedia(a.sql, content.url);
  // Уменьшенную копию CRM делает сама, а картинок к ссылкам не хранит.
  if (content.info?.thumbnail_url) await dropMedia(a.sql, content.info.thumbnail_url);
  for (const x of (Array.isArray(content['com.beeper.linkpreviews']) ? content['com.beeper.linkpreviews'] : []) as Wire[]) await dropMedia(a.sql, x?.['og:image']);
  return { event_id };
}
/** Прежнее событие собирается из переписки: второй копии текста у нас нет. */
async function oldEvent(a: Ask): Promise<Wire> {
  const room = await roomAt(a, a.p[0]);
  const [e] = await a.sql`select e.*, m.text, m.removed_at, (select f.id from client_files x join files f on f.id = x.file_id where x.message_id = m.id order by x.position limit 1) as file from messenger_events e left join client_messages m on m.id = e.message_id where e.id = ${a.p[1]} and e.room_id = ${room.id}`;
  if (!e) throw absent('Event not found');
  const content = e.type === 'message' ? { msgtype: /^m\./.test(e.kind) ? e.kind : e.kind ? 'm.notice' : 'm.text', body: e.text ?? '', ...(e.file ? { url: fileUrl(e.file, e.here) } : {}) } : {};
  return { type: { message: 'm.room.message', edit: 'm.room.message', react: 'm.reaction', remove: 'm.room.redaction', other: 'm.room.message' }[e.type as string], event_id: e.id, room_id: room.id, sender: e.sender, origin_server_ts: (e.at as Date).getTime(), content, ...(e.removed_at ? { unsigned: { redacted_because: {} } } : {}) };
}
async function seen(a: Ask, event: string): Promise<void> {
  const room = await roomAt(a, a.p[0]);
  // Прочли мы сами, на телефоне: у «Входящих» свои отметки.
  if (isPerson(a.net, a.user) && !room.quiet) await takeRead(a.sql, room, event);
}

// ——— Все запросы, которые мы знаем ———

const C = '/_matrix/client/v3';
interface Route {
  method: string;
  parts: string[];
  act: Act;
  /** Чат или сообщение: не записалось оно, и мост, считай, говорит в пустоту. */
  talks: boolean;
}
const routes: Route[] = [];
const on = (method: string, path: string | string[], act: Act, talks = false): void => { for (const p of [path].flat()) routes.push({ method, parts: p.split('/').slice(1), act, talks }); };
const mine = (a: Ask): void => { if (a.p[0] !== a.user) throw refused('Not your profile'); };

on('GET', '/_matrix/client/versions', () => ({ versions: ['v1.1', 'v1.2', 'v1.3', 'v1.4'], unstable_features: { 'uk.tcpip.msc4133.stable': true } }));
on('GET', `${C}/account/whoami`, (a) => ({ user_id: a.user, is_guest: false }));
on('GET', `${C}/capabilities`, () => ({ capabilities: { 'm.room_versions': { default: '10', available: { 10: 'stable' } } } }));
on('GET', ['/_matrix/client/v1/media/config', '/_matrix/media/v3/config'], () => ({ 'm.upload.size': MAX_FILE }));
// Люди. После входа таких запросов тысячи: имя и телефон записываются, на остальное ответ готов без базы.
on('POST', `${C}/register`, async (a) => {
  const id = `@${String((await a.body()).username ?? '')}:${DOMAIN}`;
  if (!isOurs(a.net, id)) throw new WireError(400, 'M_EXCLUSIVE', 'Not in the bridge namespace');
  return { user_id: id };
});
on('GET', `${C}/profile/*`, (a) => profileOf(a.sql, a.p[0]));
on('GET', `${C}/profile/*/*`, async (a) => {
  const value = a.p[1] === 'displayname' ? (await profileOf(a.sql, a.p[0])).displayname : undefined;
  if (value === undefined) throw absent('No such field');
  return { displayname: value };
});
on('PUT', `${C}/profile/*/*`, async (a) => {
  mine(a);
  const value = (await a.body())[a.p[1]];
  if (a.p[1] === 'avatar_url') await dropMedia(a.sql, value);
  else if (isPerson(a.net, a.user)) {
    await takeProfile(a.sql, a.net, a.user, a.p[1], value);
    if (a.p[1] === BOT && value === true) await shutBot(a.sql, a.net, a.door, a.user);
  }
});
on('DELETE', `${C}/profile/*/*`, async (a) => { mine(a); if (isPerson(a.net, a.user)) await takeProfile(a.sql, a.net, a.user, a.p[1], null); });

on('POST', `${C}/createRoom`, create, true);
on('POST', [`${C}/join/*`, `${C}/rooms/*/join`], async (a) => {
  if (a.p[0] !== ADMIN_ROOM) await setFact(a, await roomAt(a, a.p[0]), 'm.room.member', a.user, { membership: 'join' });
  return { room_id: a.p[0] };
});
const member = (membership: string, self: boolean): Act => async (a) => void (await setFact(a, await roomAt(a, a.p[0]), 'm.room.member', self ? a.user : String((await a.body()).user_id ?? ''), { membership }));
on('POST', `${C}/rooms/*/invite`, member('invite', false));
on('POST', `${C}/rooms/*/leave`, member('leave', true));
on('POST', `${C}/rooms/*/kick`, member('leave', false));
on('GET', `${C}/joined_rooms`, async (a) => ({ joined_rooms: (await a.sql<{ id: string }[]>`select id from messenger_rooms where state -> ${key('m.room.member', a.user)} -> 'content' ->> 'membership' = 'join'`).map((x) => x.id) }));
on('GET', `${C}/rooms/*/state`, (a) => (a.p[0] === ADMIN_ROOM ? [] : factsLike(a, a.p[0], '')));
on('GET', [`${C}/rooms/*/state/*`, `${C}/rooms/*/state/*/*`], async (a) => {
  const room = await roomAt(a, a.p[0]);
  const k = key(a.p[1], a.p[2]);
  const x = (await factsOf(a, room))[k] as Wire | undefined;
  if (!x) throw absent('No such state');
  return a.q.get('format') === 'event' ? shown(room.id, k, x) : x.content;
});
on('PUT', [`${C}/rooms/*/state/*`, `${C}/rooms/*/state/*/*`], async (a) => {
  const [id, type, state = ''] = a.p;
  const room = await roomAt(a, id);
  const content = await a.body();
  if (type === 'm.room.avatar') await dropMedia(a.sql, content.url);
  if (type === 'm.bridge') await takeMove(a.sql, room, String(content.channel?.id ?? ''));
  const answer = await setFact(a, room, type, state, content);
  if (type === 'm.room.tombstone') { const into = await loadRoom(a.sql, String(content.replacement_room ?? '')); if (into?.net === a.net) await takeJoin(a.sql, room, into); }
  return answer;
});
on('GET', `${C}/rooms/*/members`, async (a) => ({ chunk: await factsLike(a, a.p[0], 'm.room.member') }));
on('GET', `${C}/rooms/*/joined_members`, async (a) => ({ joined: Object.fromEntries((await factsLike(a, a.p[0], 'm.room.member')).filter((x) => x.content.membership === 'join').map((x) => [x.state_key, {}])) }));

on('PUT', `${C}/rooms/*/send/*/*`, async (a) => put(a, a.p[1], `send ${a.p[2]}`, await a.body()), true);
on('PUT', `${C}/rooms/*/redact/*/*`, async (a) => put(a, 'm.room.redaction', `redact ${a.p[2]}`, await a.body(), a.p[1]), true);
on('GET', `${C}/rooms/*/event/*`, oldEvent);
on('POST', `${C}/rooms/*/read_markers`, async (a) => { const b = await a.body(); await seen(a, String(b['m.read'] ?? b['m.fully_read'] ?? '')); });
on('POST', `${C}/rooms/*/receipt/*/*`, (a) => seen(a, a.p[2]));
on('PUT', `${C}/rooms/*/typing/*`, async (a) => {
  const room = await roomAt(a, a.p[0]);
  if (isPerson(a.net, a.user) && !room.quiet && (await a.body()).typing === true) await takeTyping(a.sql, room);
});
// Пометки самого номера: «непрочитано», закрепление. CRM ведёт свои, поэтому чужие только принимаем.
on('PUT', `${C}/user/*/rooms/*/account_data/*`, () => ({}));
on('GET', `${C}/user/*/rooms/*/tags`, () => ({ tags: {} }));
on('PUT', `${C}/user/*/rooms/*/tags/*`, () => ({}));
on('DELETE', `${C}/user/*/rooms/*/tags/*`, () => ({}));

on('POST', '/_matrix/media/v3/upload', async (a) => ({ content_uri: await upload(a.sql, a.req, a.q.get('filename') ?? '') }));
on('GET', ['/_matrix/client/v1/media/download/*/*', '/_matrix/media/v3/download/*/*'], (a) => download(a.sql, a.net, a.p[1], a.res));
// Что мост рассказывает о связи и о судьбе отправленного.
on('POST', '/_crm/state', async (a) => takeState(a.sql, a.net, a.door, await a.body()));
on('POST', '/_crm/sent', async (a) => { const b = await a.body(); await takeFates(a.sql, (Array.isArray(b.checkpoints) ? b.checkpoints : []) as Wire[]); });

// ——— Приём запросов ———

function find(method: string, parts: string[]): (Route & { p: string[] }) | null {
  const r = routes.find((x) => x.method === method && x.parts.length === parts.length && x.parts.every((p, i) => p === '*' || p === parts[i]));
  return r ? { ...r, p: parts.filter((_, i) => r.parts[i] === '*') } : null;
}
async function jsonOf(req: IncomingMessage): Promise<Wire> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const x of req) { size += (x as Buffer).length; if (size > MAX_JSON) throw new WireError(413, 'M_TOO_LARGE'); parts.push(x as Buffer); }
  if (!size) return {};
  // Нулевой знак в тексте база не хранит. Убираем его из готовых строк: в самом JSON те же шесть знаков человек мог написать и словами.
  try { const x = JSON.parse(Buffer.concat(parts).toString(), (_, v: unknown) => (typeof v === 'string' ? v.replaceAll('\0', '') : v)) as unknown; if (x && typeof x === 'object') return x as Wire; } catch { /* ответ ниже */ }
  throw new WireError(400, 'M_NOT_JSON');
}
const same = (given: string, ours: string): boolean => { const [a, b] = [Buffer.from(given), Buffer.from(ours)]; return a.length === b.length && timingSafeEqual(a, b); };
/** Сбой у нас или нет базы: мост повторит. То, что не исправит и повтор, он должен пропустить, иначе встанет весь чат. */
const answerTo = (net: Net, e: unknown): WireError => {
  if (e instanceof WireError) return e;
  grumble(net, tr('запрос моста не выполнен'), e);
  return (e instanceof AppError && e.status < 500) || /^22/.test(String((e as { code?: unknown }).code ?? '')) ? new WireError(400, 'M_UNKNOWN') : later();
};
/** Адрес незнакомого запроса без чужих данных: остаются только служебные слова. */
const plain = (parts: string[]): string => `/${parts.map((x) => (/^[a-z_]+\d?(\.[a-z_]+)*$/i.test(x) && x.length < 40 ? x : '*')).join('/')}`;

async function take(line: Line, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const { sql, net, door } = line;
  let found: ReturnType<typeof find> = null;
  const give = (code: number, body: unknown) => {
    if (res.headersSent) return void res.destroy();
    const b = Buffer.from(JSON.stringify(body));
    res.writeHead(code, { 'content-type': 'application/json', 'content-length': b.length }).end(b);
  };
  try {
    // Без ключа спрашивает присмотр за мостом: слышит ли CRM. Если слышит, но не записывает, мосту лучше остановиться и подождать: иначе его повторы кончатся.
    if (!same((req.headers.authorization ?? '').replace(/^Bearer /, ''), door.asToken)) throw (await line.hears()) ? new WireError(401, 'M_UNKNOWN_TOKEN') : later();
    const url = new URL(req.url ?? '/', 'http://crm');
    const parts = url.pathname.split('/').slice(1).map((x) => { try { return decodeURIComponent(x); } catch { return x; } });
    found = find(req.method ?? '', parts);
    if (!found) {
      console.error(tr('Мост {net}: {what}', { net: net.id, what: tr('незнакомый запрос') }), req.method, plain(parts));
      throw new WireError(404, 'M_UNRECOGNIZED');
    }
    const user = url.searchParams.get('user_id') || net.bot;
    if (!isOurs(net, user)) throw new WireError(403, 'M_EXCLUSIVE', 'User is not in the bridge namespace');
    let read: Promise<Wire> | null = null;
    const answer = await found.act({ sql, net, door, p: found.p, q: url.searchParams, user, req, res, body: () => (read ??= jsonOf(req)) });
    if (found.talks) line.deaf = false;
    if (!res.headersSent) give(200, answer ?? {});
  } catch (e) {
    const x = answerTo(net, e);
    // «Позже», которое мы сказали сами, не сбой.
    if (found?.talks) line.deaf = x.status === 503 && !(e instanceof WireError);
    give(x.status, { errcode: x.code, error: x.message });
  }
  if (!req.readableEnded) req.resume();
}

// ——— Кто слушает ———

class Line {
  readonly sql: Sql;
  readonly net: Net;
  readonly door: BridgeDoor;
  private duty: Hold;
  private server: Server | null = null;
  /** Номер файла сокета на диске. null: файла у него не бывает. */
  private file: number | null = null;
  private timer: NodeJS.Timeout | null = null;
  working: Promise<void> | null = null;
  private again = false;
  /** Когда открыли сокет: до этого мост говорил в пустоту. */
  private opened = 0;
  /** Когда в последний раз спрашивали мост о связи и когда убирали. */
  private asked = 0;
  private swept = 0;
  private cleaned = 0;
  /** Уборка спрашивает мост о контактах, и ждать его ответа начатому входу незачем: она идёт сама по себе. */
  cleaning: Promise<void> | null = null;
  /** Чьи контакты телефона уже сверены с мостом: people.ts, forgetIdle. */
  private books = new Set<string>();
  closed = false;
  /** Последний чат или сообщение от моста записать не вышло, и с тех пор не записалось ни одно. */
  deaf = false;
  constructor(sql: Sql, net: Net, door: BridgeDoor, duty: Hold) {
    this.sql = sql;
    this.net = net;
    this.door = door;
    this.duty = duty;
  }
  /**
   * Ответ присмотру за мостом. Пока мост работает, правду говорит последнее сообщение. Остановился: новых сообщений уже не будет, поэтому пробуем записать сами, и если вышло, мосту пора возвращаться.
   */
  async hears(): Promise<boolean> {
    if (!this.deaf) return true;
    if (beats(await pulseOf(this.net.id))) return false;
    this.deaf = !(await this.sql`update messenger_accounts set heard_at = heard_at where net = ${this.net.id}`.then(() => true, () => false));
    return !this.deaf;
  }
  async open(): Promise<void> {
    const { crm } = this.door;
    // Именованный канал Windows бывает только в проверках: файла у него нет.
    const file = !crm.startsWith('\\\\.\\pipe\\');
    if (file) rmSync(crm, { force: true });
    const server = createServer({ keepAliveTimeout: 60_000, requestTimeout: 15 * 60_000 }, (req, res) => void take(this, req, res).catch((e) => grumble(this.net, tr('запрос моста не выполнен'), e)));
    await new Promise<void>((done, fail) => { server.once('error', fail); server.listen({ path: crm, exclusive: true }, done); });
    server.on('error', (e) => grumble(this.net, tr('сокет закрылся'), e));
    if (file) {
      chmodSync(crm, 0o660);
      this.file = statSync(crm).ino;
    }
    this.server = server;
    this.opened = Date.now();
    this.duty.gone.addEventListener('abort', () => void this.close());
    this.timer = setInterval(() => void this.work(), 3000).unref();
  }
  /** Дела, которые ведёт тот, кто держит сокет: входы, связь номеров, запреты для службы, уборка. Позвали во время работы: она повторится. */
  work(): Promise<void> {
    if (this.working) { this.again = true; return this.working; }
    this.working = (async () => {
      do {
        this.again = false;
        await this.round().catch((e) => { if (!this.closed) grumble(this.net, tr('дела номеров'), e); });
      } while (this.again && !this.closed);
    })().finally(() => { this.working = null; });
    return this.working;
  }
  private async round(): Promise<void> {
    if (this.closed) return;
    const { sql, net } = this;
    const door = await doorOf(net.id);
    if (!door || door.crm !== this.door.crm || door.asToken !== this.door.asToken) return void (await this.close());
    // Файл сокета стёрли, подменили или закрыли правами, например уборкой или общим chmod на сервере: мост до нас уже не дойдёт. Открываем заново.
    const s = this.file === null ? null : statSync(this.door.crm, { throwIfNoEntry: false });
    if (s !== null && (s?.ino !== this.file || (s.mode & 0o660) !== 0o660)) {
      console.error(tr('Мост {net}: {what}', { net: net.id, what: tr('файл сокета пропал или закрыт правами, открываем его заново') }));
      return void (await this.close());
    }
    await loginTick(sql, net, this.door);
    await watchRequests(sql, net, this.opened);
    // Мост только что запустили: служба ждёт, вернулись ли номера, и от этого зависит, останется ли новая версия.
    const started = Date.parse((await pulseOf(net.id))?.startedAt ?? '');
    if (Date.now() - this.asked > (Date.now() - started < 120_000 ? 10_000 : 60_000)) {
      this.asked = Date.now();
      await askStates(sql, net, this.door);
      await watchWaits(sql, net);
      await watchCalls(sql, net);
      await watchRooms(sql, net);
      await tellNeeds(sql, net);
    }
    if (!this.cleaning && Date.now() - this.cleaned > 60_000) {
      this.cleaned = Date.now();
      this.cleaning = forgetIdle(sql, net, this.door, this.books).catch((e) => { if (!this.closed) grumble(net, tr('дела номеров'), e); }).finally(() => { this.cleaning = null; });
    }
    if (Date.now() - this.swept > 3_600_000) {
      this.swept = Date.now();
      await sweep(sql);
    }
  }
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    if (linesOf(this.sql).get(this.net.id) === this) linesOf(this.sql).delete(this.net.id);
    if (this.timer) clearInterval(this.timer);
    stopLogins(this.net);
    const { server } = this;
    if (server) {
      const done = new Promise((ok) => server.close(ok));
      // Недоделанное мост повторит: транзакции либо записаны целиком, либо нет.
      server.closeAllConnections();
      await done;
    }
    await this.duty.release().catch(() => {});
  }
}
/** Повтор запроса через неделю уже не придёт, а забытые номера посылок только копятся. */
export async function sweep(sql: Sql): Promise<void> {
  await atomic(sql, async (tx) => {
    await tx`update messenger_events set txn = null where txn is not null and created_at < now() - interval '7 days'`;
    // Один и тот же стикер или снимок мост второй раз не присылает, а называет прежний: пока файл стоит в переписке, помним, что он от моста.
    await tx`delete from messenger_media m using files f where f.id = m.id and m.created_at < now() - interval '1 day' and f.used_at is null`;
  });
}

/** База этого процесса → его сокеты: у каждой сети свой, и замок у каждой свой. Ключом служат настройки соединения: у маршрутов и у остановки сервера оно обёрнуто, а настройки у обёртки те же (core/inside.ts). */
const lines = new Map<object, Map<string, Line>>();
const linesOf = ({ options }: Sql): Map<string, Line> => lines.get(options) ?? lines.set(options, new Map()).get(options)!;
/** Почему сокет не открылся в прошлый раз: об одном и том же второй раз молчим. */
const refusals = new WeakMap<Sql, Map<string, string>>();
/** Раз в секунду у дежурного процесса: мост поставили, а сокет никто не держит. Кто взял замок, держит сокет сам, даже если дежурит уже другой. Мост одной сети не задерживает остальные. */
export async function messengersTick(sql: Sql): Promise<void> {
  await Promise.all(NETS.map((net) => lineTick(sql, net)));
}
async function lineTick(sql: Sql, net: Net): Promise<void> {
  const line = linesOf(sql).get(net.id);
  if (line) return line.work();
  const door = config.sandbox ? null : await doorOf(net.id);
  if (!door) return;
  const duty = await hold(sql, `messengers:${net.id}`);
  if (!duty) return;
  const mine = new Line(sql, net, door, duty);
  const known = refusals.get(sql) ?? refusals.set(sql, new Map()).get(sql)!;
  try {
    await mine.open();
  } catch (e) {
    await mine.close();
    // Папку сокета заводит служба: пока её нет, пробуем снова.
    if (faultOf(e) !== known.get(net.id)) grumble(net, tr('сокет не открылся'), e);
    known.set(net.id, faultOf(e));
    return;
  }
  known.delete(net.id);
  // Замок отобрали, пока сокет открывался.
  if (mine.closed) return;
  linesOf(sql).set(net.id, mine);
  await mine.work();
}
const allLines = (): Line[] => [...lines.values()].flatMap((x) => [...x.values()]);
/** Другой процесс попросил не ждать секунды: начали вход, ответили на его шаг, остановили его или поменяли запреты. */
export const nudge = (): void => { for (const line of allLines()) void line.work(); };
/** Сервер останавливается: начатое заканчивается, остальное мост повторит следующему. */
export async function closeLines(sql: Sql): Promise<void> {
  await Promise.all([...linesOf(sql).values()].map(async (line) => {
    await line.close();
    await line.working;
    await line.cleaning;
  }));
  lines.delete(sql.options);
}
