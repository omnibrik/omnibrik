// «Запросы»: первое сообщение нового человека у некоторых сетей попадает туда и может не прийти сюда. Здесь всё, чем CRM это исправляет: какие аккаунты это касается, сигнал и «Забрать переписку».
// Сам мост о таких сообщениях говорит только временем: BridgePulse.requests. Чужих имён и чатов здесь не бывает.
import { setTimeout as sleep } from 'node:timers/promises';
import { tr, type Phrase } from '@crm/shared/i18n';
import { nickOf, type PulledChat, type PullPlace } from '@crm/shared/messengers';
import type { Access } from '@crm/shared/rights';
import { beats, BRIDGE_REQUESTS, type BridgePulse } from '@crm/shared/upgrade/bridges';
import { doorPeople, openAccounts } from '../../core/accounts.ts';
import { AppError, bad, conflict, missing } from '../../core/errors.ts';
import { notify } from '../../core/events.ts';
import type { Db, Sql } from '../../db.ts';
import { doorOf, pulseOf } from '../bridges/state.ts';
import { atomic } from '../engine/run.ts';
import { BridgeError, manage } from './bridge.ts';
import { userOf } from './kit.ts';
import type { Net } from './nets/index.ts';
import { ahead, allNumbers, isGoing, missedIn, numbersChanged, pauseAll, type Arrived, type Num, type Requests } from './numbers.ts';
import { findByNick } from './people.ts';
import { asking } from './rooms.ts';
import { SLOWER } from './send.ts';
import { isPersonal, PERSONAL } from './skip.ts';

/** Аккаунты с «Запросами», открытые этому сотруднику. */
export async function pullPlaces(sql: Sql, a: Access): Promise<PullPlace[]> {
  const list = (await allNumbers(sql)).filter((n) => n.net.requests && n.own && n.state !== 'new');
  if (!list.length) return [];
  const open = new Set((await openAccounts(sql, a)).map((x) => `${x.channel} ${x.account}`));
  return list.filter((n) => open.has(`${n.channel} ${n.account}`)).map((n) => ({ id: n.id, channel: n.channel, name: n.name, missed: missedIn(n) }));
}
/** Человек открыл «Запросы» на телефоне и посмотрел: сигнал больше не нужен. false: его уже и не было. */
export const looked = (sql: Sql, id: string): Promise<boolean> => atomic(sql, async (tx) => {
  const was = await tx`update messenger_accounts set requests = requests - 'lost' where account_id = ${id} and requests ? 'lost' returning 1`;
  if (was.length) await numbersChanged(tx);
  return was.length > 0;
});

// ——— Сверка отметок ———

/**
 * Миллисекунд. wait: столько ждём сообщение после отметки. before, after: настолько раньше и позже отметки оно бывает написано. next: то же для нового сообщения в уже знакомом чате, вживую отметка шла через секунду за ним.
 * every: чаще не предупреждаем. fresh: первые минуты после запуска мост рассказывает о старом, и отметкам не верим. file: столько мост может качать файл из первого сообщения, чат к тому времени уже заведён.
 * Меняют это только проверки.
 */
export const marking = { wait: 60_000, before: 60_000, after: 5000, next: 2000, every: 600_000, fresh: 120_000, file: 600_000 };
/**
 * Сообщение непринятого запроса дошло, или чат из «Запросов» мы сами не взяли: одна отметка этим объяснена. Звонок сюда не попадает: текст перед ним мог пропасть навсегда.
 * next: чат уже был, и сообщение могло прийти само, без отметки.
 */
export const noteCame = (db: Db, accountId: string, at: Date, next = false): Promise<unknown> => db`update messenger_accounts set requests = jsonb_set(requests, '{came}', (case when jsonb_array_length(coalesce(requests -> 'came', '[]')) >= ${BRIDGE_REQUESTS * 2} then (requests -> 'came') - 0 else coalesce(requests -> 'came', '[]') end) || ${db.json([{ at: at.toISOString(), ...(next ? { next } : {}) }])}) where account_id = ${accountId}`;

interface Side {
  id: string;
  requests: Requests;
}
const ms = (at: string | undefined): number => Date.parse(at ?? '') || 0;
/** База хранит ключи в своём порядке, поэтому сравниваем по одному. Без этого строка переписывалась бы каждые три секунды, пока потеря не закрыта, и вместе с ней обновлялись бы страницы у всех. */
const sameSum = (a: Requests, b: Requests): boolean => a.seen === b.seen && JSON.stringify([a.lost ?? [], a.late ?? [], (a.came ?? []).map((x) => x.at)]) === JSON.stringify([b.lost ?? [], b.late ?? [], (b.came ?? []).map((x) => x.at)]);
/** Могло ли сообщение прийти по этой отметке. */
const fits = (x: Arrived, m: string): boolean => ms(x.at) >= ms(m) - (x.next ? marking.next : marking.before) && ms(x.at) <= ms(m) + (x.next ? 0 : marking.after);
const uniq = (list: string[]): string[] => [...new Set(list)].sort((a, b) => ms(a) - ms(b));
/** Что ещё нужно знать, чтобы судить об отметках. */
interface Around {
  /** Когда эта CRM открыла сокет. Отметки, которые поставили без неё, ждут дольше: мост повторяет с паузами, и каждая вдвое длиннее прошлой. 0: стояла всегда. */
  opened: number;
  /** Когда завели чаты с «Запросами», в которых ещё нет ни одного сообщения: наверное, качается файл. */
  empty: number[];
}
/** О какой отметке судить рано. Ответ «нет» окончательный: дальше она дошедшая или потерянная. */
function early(m: string, now: number, { opened, empty }: Around): boolean {
  const at = ms(m);
  if (at < opened && now < opened + Math.min(opened - at, marking.file) + marking.wait) return true;
  // Чат мост заводит вслед за отметкой. Секунда на то, что отметку записал присмотр, а чат мы.
  return empty.some((x) => x >= at - 1000 && x <= at + (at < opened ? marking.file : marking.wait) && now < x + marking.file);
}
/**
 * Сверяет отметки моста с тем, что дошло. Чья отметка, он не говорит: аккаунтов несколько, и подойти может сообщение любого. Одно сообщение закрывает одну отметку, ближайшую по времени. Пришло с опозданием: закрывает потерянную.
 * tell: пора предупредить людей. null: менять нечего.
 */
function reckon(sides: Side[], pulse: BridgePulse, now: number, around: Around): { next: Side[]; tell: boolean } | null {
  const marks = pulse.requests ?? [];
  const ripe = marks.filter((m) => ms(m) <= now - marking.wait && sides.some((s) => ms(s.requests.seen) < ms(m)));
  const came = sides.flatMap((s) => (s.requests.came ?? []).map((x) => ({ x, s, used: false })));
  const lost = new Set(sides.flatMap((s) => s.requests.lost ?? []));
  const open = uniq([...lost, ...sides.flatMap((s) => s.requests.late ?? []), ...ripe]);
  /** О них судить ещё рано, но своё сообщение у них никто забрать не должен. */
  const soon = marks.filter((m) => ms(m) > now - marking.wait);
  const found = new Set<string>();
  const near = [...open, ...soon].flatMap((m) => came.filter((c) => fits(c.x, m)).map((c) => ({ m, c, far: Math.abs(ms(c.x.at) - ms(m)) }))).sort((a, b) => a.far - b.far);
  const kept = new Set<unknown>();
  for (const { m, c } of near) {
    if (c.used || found.has(m) || kept.has(m) || kept.has(c)) continue;
    if (soon.includes(m)) kept.add(m).add(c);
    else { c.used = true; found.add(m); }
  }
  for (const m of open) if (!lost.has(m) && ms(m) < ms(pulse.startedAt) + marking.fresh) found.add(m);
  const late = new Set(open.filter((m) => !found.has(m) && !lost.has(m) && early(m, now, around)));
  const told = Math.max(...sides.map((s) => ms(s.requests.toldAt)));
  const next = sides.map(({ id, requests: r }): Side => {
    const mine = uniq([...(r.lost ?? []), ...(r.late ?? []), ...ripe.filter((m) => ms(m) > ms(r.seen))]).filter((m) => !found.has(m)).slice(-BRIDGE_REQUESTS);
    const [all, wait] = [mine.filter((m) => !late.has(m)), mine.filter((m) => late.has(m))];
    const seen = ripe.findLast((m) => ms(m) > ms(r.seen)) ?? r.seen;
    // Отметка о дошедшем сообщении может ещё лежать у присмотра: он пишет их раз в 15 секунд.
    const left = came.filter((c) => c.s.id === id && !c.used && (kept.has(c) || ms(c.x.at) > now - marking.wait - marking.before - 60_000)).map((c) => c.x);
    const { lost: _lost, late: _late, came: _came, ...rest } = r;
    return { id, requests: { ...rest, ...(seen === undefined ? {} : { seen }), ...(all.length ? { lost: all } : {}), ...(wait.length ? { late: wait } : {}), ...(left.length ? { came: left } : {}) } };
  });
  const tell = told < now - marking.every && next.some((s) => (s.requests.lost ?? []).some((m) => ms(m) > told));
  return tell || next.some((s, i) => !sameSum(s.requests, sides[i].requests)) ? { next, tell } : null;
}
/** Кому открыты эти аккаунты и кто их подключил: «Запросы» видно только на телефоне, а он у сотрудника бывает не всегда. Остальных администраторов тревожим, только когда больше некому. */
async function readers(db: Db, list: Pick<Num, 'channel' | 'account' | 'agreed_by'>[]): Promise<string[]> {
  const all = await db<{ id: string; admin: boolean }[]>`select u.id, bool_or(r.is_admin) as admin from users u join user_roles ur on ur.user_id = u.id join roles r on r.id = ur.role_id left join grants g on g.role_id = r.id and g.object = 'inbox'
    where u.status = 'active' and u.kind = 'person' and (r.is_admin or g.rights ->> 'scope' <> 'none') group by u.id`;
  const doors = await Promise.all(list.map((n) => doorPeople(db, n.channel, n.account)));
  const open = all.filter((u) => list.some((n) => n.agreed_by === u.id) || (!u.admin && doors.some((d) => !d || d.has(u.id))));
  return (open.length ? open : all.filter((u) => u.admin)).map((u) => u.id);
}
const warn = async (db: Db, list: Num[], text: Phrase): Promise<void> => notify(db, await readers(db, list), text, '/inbox', 'client');
/** Чаты из «Запросов», которые мост завёл, а сообщений в них пока нет. Известный чат со старой перепиской сюда не попадает: что мост его принёс, записано. */
const emptyRooms = async (db: Db, net: Net): Promise<number[]> => (await db<{ at: Date }[]>`select r.created_at as at from messenger_rooms r join channel_accounts a on a.id = r.account_id where a.channel = ${net.channel} and r.created_at > ${new Date(Date.now() - marking.file)} and not r.state ? 'ours' and ${asking(db)} and not exists (select 1 from messenger_events e where e.room_id = r.id)`).map((x) => x.at.getTime());
/**
 * У того, кто держит сокет: похоже ли, что первое сообщение нового человека потерялось, и не прерывалась ли связь. Сам мост таких сообщений не ищет, увидеть их можно только в телефоне.
 * opened: когда открыли сокет, см. Around.
 */
export async function watchRequests(sql: Sql, net: Net, opened = 0): Promise<void> {
  const words = net.words.requests;
  const pulse = net.requests && words ? await pulseOf(net.id) : null;
  if (!words || !beats(pulse)) return;
  const mine = (list: Num[]): Num[] => list.filter((n) => n.own && n.state !== 'new' && !isGoing(n.login));
  const due = async (db: Db, list: Num[]) => ({ gap: list.filter((n) => n.state === 'on' && n.requests.pause !== pulse.startedAt), sums: list.length ? reckon(list, pulse, Date.now(), { opened, empty: await emptyRooms(db, net) }) : null });
  const { gap, sums } = await due(sql, mine(await allNumbers(sql, net)));
  if (!gap.length && !sums) return;
  await atomic(sql, async (tx) => {
    await tx`select 1 from messenger_accounts where net = ${net.id} order by account_id for update`;
    const list = mine(await allNumbers(tx, net));
    const now = await due(tx, list);
    // Мост запускали заново или связи долго не было: сколько бы человек ни написало, сам он принесёт не больше одного. О первом запуске говорить нечего.
    for (const n of now.gap) {
      await tx`update messenger_accounts set requests = requests || ${tx.json({ pause: pulse.startedAt })} where account_id = ${n.id}`;
      if (n.requests.pause !== undefined) await warn(tx, [n], words.pause(n.name));
    }
    if (!now.sums) return;
    const { next, tell } = now.sums;
    const at = new Date().toISOString();
    for (const { id, requests: { pause: _pause, ...r } } of next) await tx`update messenger_accounts set requests = (requests - array['lost', 'late', 'came']) || ${tx.json({ ...r, ...(tell ? { toldAt: at } : {}) } as never)} where account_id = ${id}`;
    if (tell) {
      const hit = list.filter((n) => next.find((s) => s.id === n.id)?.requests.lost?.length);
      await warn(tx, hit, words.lost(hit.length === 1 ? hit[0].name : null));
    }
    await numbersChanged(tx);
  });
}

// ——— «Забрать переписку» ———

/** Сколько ждём первого сообщения в чате, который открыли, и в том, который мост уже знал, как часто можно искать и сколько раз за сутки: каждый поиск это запросы к сервису от имени аккаунта. Меняют это только проверки. */
export const pulling = { wait: 30_000, known: 5000, every: 10_000, daily: 20 };
const wait = (text: string) => new AppError(429, 'wait', text);
/** Место в очереди на поиск. Записываем до поиска: предел считает попытки, а не удачи. */
async function takeTurn(sql: Sql, id: string): Promise<void> {
  const why = await atomic(sql, async (tx) => {
    const [m] = await tx<{ pulled: Date[] }[]>`select pulled from messenger_accounts where account_id = ${id} for update`;
    const last = (m?.pulled ?? []).filter((x) => x.getTime() > Date.now() - 86_400_000);
    const left = (last.at(-1)?.getTime() ?? 0) + pulling.every - Date.now();
    if (left > 0) return wait(tr('Подождите {n} {n|секунду|секунды|секунд} и попробуйте снова: частый поиск сервис принял бы за рассылку', { n: Math.ceil(left / 1000) }));
    if (last.length >= pulling.daily) return wait(tr('За сутки уже искали {n} {n|раз|раза|раз}, больше нельзя: сервис принял бы это за рассылку. Посмотрите «Запросы» на телефоне', { n: last.length }));
    await tx`update messenger_accounts set pulled = ${[...last, new Date()]} where account_id = ${id}`;
    return null;
  });
  if (why) throw why;
}
/** Диалог этого человека, если его чат уже здесь. */
const dialogOf = async (db: Db, n: Num, chat: string): Promise<string | null> => (await db<{ id: string }[]>`select dialog_id as id from contacts where channel = ${n.channel} and account = ${n.account} and address = ${chat}`)[0]?.id ?? null;
/**
 * Открывает чат с человеком по @имени: мост вместе с чатом отдаёт и последние сообщения, дальше они идут обычным приёмом. Собеседник об этом не узнаёт, и запрос остаётся непринятым.
 * Это тот же путь, что «написать первым», только без сообщения. many: сотруднику открыт не один такой аккаунт, и искать он мог не в том.
 */
export async function pullChat(sql: Sql, n: Num, text: string, many = false): Promise<PulledChat> {
  const { net } = n;
  const nick = nickOf(text, net.id);
  if (!nick) { const no = tr('Впишите @имя человека: оно есть на его странице в приложении'); throw bad(no, { nick: no }); }
  const door = await doorOf(net.id);
  if (!door || n.state !== 'on') throw conflict(net.words.waits());
  if (ahead(n.quiet_until)) throw conflict(net.words.quiet?.why(n.quiet_until) ?? net.words.waits());
  if (await isPersonal(sql, n.id, { chat: '', nick })) throw conflict(tr(PERSONAL));
  const [here] = await sql<{ chat: string }[]>`select r.chat from messenger_rooms r join messenger_people p on p.id = r.peer where r.account_id = ${n.id} and lower(p.nick) = ${nick} limit 1`;
  const old = here && (await dialogOf(sql, n, here.chat));
  if (old) return { dialogId: old, known: true };
  await takeTurn(sql, n.id);
  const failed = async (e: unknown): Promise<never> => {
    const code = e instanceof BridgeError ? e.code : '';
    if (code === SLOWER && net.search) {
      // Просьба относится ко всему аккаунту: ответы сотрудников подождут вместе с поиском.
      const until = await pauseAll(sql, n, Math.max(net.search.quiet, (e as BridgeError).after), net.search.worse);
      throw wait(net.words.quiet?.why(until) ?? net.words.waits());
    }
    throw code === 'M_NOT_FOUND' ? missing(net.words.noPerson('nick')) : conflict(net.words.notOpened());
  };
  const chat = await findByNick(net, door, n.id, nick).catch(failed);
  if (chat === null) throw missing(net.words.noPerson('nick'));
  if (!chat) throw conflict(net.words.notOpened());
  // О запретах мост при открытии чата не спрашивает.
  if (await isPersonal(sql, n.id, { chat, nick })) throw conflict(tr(PERSONAL));
  const had = await dialogOf(sql, n, chat);
  if (had) return { dialogId: had, known: true };
  // Чат у моста уже есть, а диалога нет: раньше в нём было только старое. Заново его мост не читает, поэтому долго ждать нечего.
  const [known] = await sql`select 1 from messenger_rooms where account_id = ${n.id} and chat = ${chat} limit 1`;
  const made = await manage(door, 'POST', `/create_dm/${encodeURIComponent(net.whom(chat))}`, userOf(n.id), { body: {}, wait: 40_000 }).catch(failed);
  // Открыли его мы: сообщения, которое «не дошло», в нём искать не нужно.
  await sql`update messenger_rooms set state = state || '{"ours": true}' where id = ${String(made.dm_room_mxid ?? '')} and account_id = ${n.id}`;
  const none = [tr('Переписки с этим человеком нет, или она началась раньше, чем подключили аккаунт'), ...(many ? [tr('Проверьте, в какой аккаунт писали, и выберите его выше')] : [])].join('. ');
  for (const end = Date.now() + (known ? pulling.known : pulling.wait); ; await sleep(250)) {
    const dialogId = await dialogOf(sql, n, chat);
    if (dialogId) return { dialogId };
    if (Date.now() > end) throw missing(known ? tr('Этот чат CRM уже знает, но новых сообщений в нём не видит. Откройте «Запросы» на телефоне и ответьте оттуда: дальше переписка пойдёт сюда') : none);
  }
}
