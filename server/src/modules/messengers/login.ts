// Вход номера и выход. Какой шаг следующий, решает мост: показать код, спросить пароль, подождать подтверждения на телефоне. Шаги хранит база: экран может спросить любой процесс.
// Код и ожидание держит тот процесс, у которого сокет: run. Ответ человека отправляет тот, который принял его запрос: answer. Потом ждёт снова первый.
// Пароли и коды живут в переменных одного запроса: в базу, в журнал и в сообщения между процессами они не попадают.
import { setTimeout as sleep } from 'node:timers/promises';
import { phrase, tr, type Phrase } from '@crm/shared/i18n';
import type { LoginAnswer, LoginField, LoginStep } from '@crm/shared/messengers';
import { LOGIN_GOING } from '@crm/shared/messengers';
import type { BridgeDoor } from '@crm/shared/upgrade/bridges';
import { accountFailed, accountsChanged, accountWorks, isClosed, sameDoor, takeOver, wakeQueue, type Account } from '../../core/accounts.ts';
import { tell } from '../../core/bus.ts';
import { bad, conflict } from '../../core/errors.ts';
import { companyZone } from '../../core/lang.ts';
import type { Db, Sql } from '../../db.ts';
import { bridgesFile, doorOf, pulseOf } from '../bridges/state.ts';
import { atomic } from '../engine/run.ts';
import { BridgeError, command, isReady, manage } from './bridge.ts';
import { grumble, userOf, type Wire } from './kit.ts';
import type { Asked, Moved, Net, Waited } from './nets/index.ts';
import { findNumber, isGoing, isHeld, numbersChanged, ownIn, tellNeeds, type Login, type Num } from './numbers.ts';
import { forgetBook } from './people.ts';
import { chatsOut, teach } from './skip.ts';

/** Коды кончились, а телефон не пришёл. До 0.2612.0 мосты называли это другим словом, LOGIN_TIMEOUT. */
const TIMED_OUT = /\.LOGIN_TIME(D_)?OUT$/;
/** «Назад»: ожидание оборвали мы сами, следующий шаг получит тот запрос, который об этом попросил. */
const STEP_BACK = /\.LOGIN_STEP_CANCELLED$/;
/** Ключ доступа мост просит только у тех, кто назвал его своим умением. Остальным он сразу отвечает этим отказом. */
const CANNOT = /\.MISSING_CLIENT_CAPABILITY$/;
/** Мост этот вход забыл: его перезапустили или вход уже закончен. */
const FORGOTTEN = /^M_NOT_FOUND$|\.LOGIN_(LOST|ALREADY_FINISHED)$/;
/** Мост думает над ответом человека дольше: процесс, который его отправил, уже не дождётся. */
const SENDING = 75_000;
const LATE = phrase('Время входа вышло. Начните заново');
const CUT = phrase('Вход прервался: программу моста в это время перезапустили или остановили. Когда она заработает, покажите код ещё раз');
/** Посреди входа за мост взялась служба: сменили ключи, нажали «Перезапустить». Прощается мост безымянной ошибкой, и без этой проверки виноватым вышел бы сам мессенджер. */
const isCut = (e: Entry): boolean => { const job = bridgesFile()?.job; return job?.net === e.net.id && Date.parse(job.startedAt) >= Date.parse(e.startedAt); };

interface Entry {
  sql: Sql;
  net: Net;
  door: BridgeDoor;
  /** Чей вход: channel_accounts.id и мгновение, когда его начали. */
  id: string;
  startedAt: string;
}
type At = NonNullable<Login['at']>;
type Next = Partial<Login> & { step: LoginStep };
const running = new Map<string, { net: Net; startedAt: string; stop: AbortController }>();

/** То, что у входа общее на всех его шагах. */
const base = (l: Login): Pick<Login, 'by' | 'startedAt' | 'open' | 'lost'> => ({ by: l.by, startedAt: l.startedAt, ...(l.open ? { open: l.open } : {}), ...(l.lost ? { lost: l.lost } : {}) });
/** Следующий шаг. key: с какого шага уходим, его уже мог сменить ответ человека. false: вход остановили, начали заново или он ушёл дальше, продолжать нечего. */
async function step(e: Entry, x: Next, key?: string): Promise<boolean> {
  return atomic(e.sql, async (tx) => {
    const [m] = await tx<{ login: Login | null }[]>`select login from messenger_accounts where account_id = ${e.id} for update`;
    if (m?.login?.startedAt !== e.startedAt || !isGoing(m.login) || (key !== undefined && (m.login.at?.key ?? '') !== key)) return false;
    // Прежний код с этого шага уже не нужен.
    const login: Login = { ...base(m.login), ...x };
    await tx`update messenger_accounts set login = ${tx.json(login as never)} where account_id = ${e.id}`;
    await numbersChanged(tx);
    return true;
  });
}

// ——— Что просит мост ———

const KINDS: Record<string, { kind: LoginField['kind']; name: Phrase }> = {
  password: { kind: 'password', name: phrase('Пароль') },
  '2fa_code': { kind: 'code', name: phrase('Код') },
  phone_number: { kind: 'phone', name: phrase('Телефон') },
  email: { kind: 'text', name: phrase('Почта') },
  username: { kind: 'text', name: phrase('Имя пользователя') },
  select: { kind: 'select', name: phrase('Выберите') },
};
/** Шаг user_input. Слова моста английские, поэтому поля называем по их виду, а точные слова даёт сеть. null: такого поля экран не умеет. */
function formOf(net: Net, x: Wire): Asked | null {
  const p = (x.user_input ?? {}) as Wire;
  const list = (Array.isArray(p.fields) ? p.fields : []) as Wire[];
  const fields = list.flatMap((f) => (Object.hasOwn(KINDS, String(f.type)) ? [{ id: String(f.id), ...KINDS[String(f.type)], ...(f.type === 'select' ? { options: ((f.options ?? []) as unknown[]).map((o) => ({ id: String(o), name: String(o) })) } : {}) }] : []));
  if (!fields.length || fields.length < list.length) return null;
  const asks: Asked = { title: phrase('Остался ещё один шаг'), fields, ...(p.can_cancel === true ? { back: true } : {}) };
  return net.form?.(x, asks) ?? asks;
}
function waitOf(net: Net, x: Wire): Waited {
  const d = x.display_and_wait as Wire;
  const waits: Waited = { text: phrase('Подтвердите вход на телефоне'), ...(d.data ? { code: String(d.data).slice(0, 40) } : {}), ...(d.can_cancel === true ? { back: true } : {}) };
  return net.wait?.(x, waits) ?? waits;
}
/** Чего хочет мост. null: того, чего CRM не умеет. */
type Want = { do: 'done'; own: string } | { do: 'qr'; at: At; data: string } | { do: 'wait'; at: At; wait: Waited } | { do: 'form'; at: At; form: Asked };
function read(net: Net, x: Wire): Want | null {
  // Номер аккаунта во всех сетях это цифры.
  if (x.type === 'complete') return { do: 'done', own: String(x.complete?.user_login_id ?? '').replace(/\D/g, '') };
  const at: At = { id: String(x.login_id ?? ''), step: String(x.step_id ?? ''), key: String(x.txn_id ?? '') };
  const show = x.display_and_wait as Wire | undefined;
  if (x.type === 'display_and_wait' && show?.type === 'qr') return { do: 'qr', at, data: String(show.data) };
  if (x.type === 'display_and_wait' && ['code', 'emoji', 'nothing'].includes(show?.type)) return { do: 'wait', at, wait: waitOf(net, x) };
  const form = x.type === 'user_input' ? formOf(net, x) : null;
  return form && { do: 'form', at, form };
}
const go = (e: Entry, at: At, end: string, o: { body?: unknown; wait: number; signal?: AbortSignal }): Promise<Wire> =>
  manage(e.door, 'POST', `/login/step/${encodeURIComponent(at.id)}/${encodeURIComponent(at.step)}/${end}`, userOf(e.id), { ...o, ...(at.key ? { query: { txn_id: at.key } } : {}) });
/** Вход больше не нужен: код перестаёт действовать и на мосте. */
const cancel = (e: Entry, at: At | undefined): Promise<unknown> => (at?.id ? manage(e.door, 'POST', `/login/cancel/${encodeURIComponent(at.id)}`, userOf(e.id)).catch(() => {}) : Promise.resolve());
const leave = (e: Entry, own = 'all'): Promise<unknown> => manage(e.door, 'POST', `/logout/${encodeURIComponent(own || 'all')}`, userOf(e.id), { wait: 40_000 }).catch((x) => grumble(e.net, tr('лишний номер не вышел'), x));
/** Чем закончился вход, если мост ответил ошибкой. asked: человек уже отвечал или подтверждал, и «коды закончились» ему ничего не скажут. begun: первый ответ моста уже был. */
function failOf(e: Entry, x: unknown, asked: boolean, begun = asked): Next {
  const code = x instanceof BridgeError ? x.code : '';
  if (!code) grumble(e.net, tr('вход не закончился'), x);
  if (CANNOT.test(code)) return { step: e.net.strange };
  if (isCut(e)) return { step: 'failed', why: CUT };
  // Мост забыл этот вход или держал его дольше положенного: для человека это одно и то же.
  const over = TIMED_OUT.test(code) || (asked && (FORGOTTEN.test(code) || (code === 'M_UNKNOWN' && Date.parse(e.startedAt) + e.net.loginLife - 30_000 < Date.now())));
  if (over) return asked ? { step: 'expired', why: LATE } : { step: 'expired' };
  return { step: 'failed', ...(x instanceof BridgeError && !x.status ? e.net.words.silent(code, begun) : e.net.words.refused(code)) };
}

// ——— Чаты с кодами входа ———

/** Так мост отвечает, когда запрет стоял ещё до нашей просьбы: он есть в самой настройке. */
const CLOSED = /\bis already on the deny list\b/;
/** А так, когда закрыл чат только сейчас. */
const ADDED = /^Added /;
/** Сокет закрывается: ответов моста здесь больше не будет, ждать нечего. Остановка входа человеком это не то же самое. */
const SHUT = 'shut';
/** Проверки одной сети идут по очереди: закрой чат первый вход, второй услышал бы «уже закрыт» и поверил бы. Ведёт их один процесс, тот, у которого сокет. */
const checking = new Map<string, Promise<unknown>>();
/**
 * Чаты, куда приходят коды входа в сам аккаунт, должны быть закрыты настройкой моста ещё до входа: иначе первый же код увидели бы сотрудники. Прямо об этом мост не расскажет, поэтому просим закрыть и смотрим на ответ.
 * Закрыл только сейчас: в настройке запрета нет, и после перезапуска мост его забудет. Такому мосту не верим, пока он не запустится заново. null: всё закрыто.
 */
async function unsafe(e: Entry, signal: AbortSignal): Promise<Next | null> {
  const { never, id: net } = e.net;
  if (!never) return null;
  const mine = (checking.get(net) ?? Promise.resolve()).then(() => verify(e, never, signal));
  checking.set(net, mine.catch(() => {}));
  return mine;
}
async function verify(e: Entry, never: NonNullable<Net['never']>, signal: AbortSignal): Promise<Next | null> {
  // В какой бы аккаунт ни входили: мост у сети один.
  const [{ open }] = await e.sql<{ open: string | null }[]>`select max(login ->> 'open') as open from messenger_accounts where net = ${e.net.id}`;
  const no: Next = { step: 'failed', why: never.open };
  if (open && !(Date.parse((await pulseOf(e.net.id))?.startedAt ?? '') > Date.parse(open))) return no;
  // Человек может остановить вход на полпути, но ответы всё равно дослушиваем: второй раз мост правды уже не скажет.
  const shut = new AbortController();
  const stop = () => { if (signal.reason === SHUT) shut.abort(); };
  signal.addEventListener('abort', stop);
  stop();
  const said = await Promise.all(never.chats.map((chat) => command(e.door, `filter deny ${chat}`, chat, patience.deny, shut.signal).catch(() => null)));
  signal.removeEventListener('abort', stop);
  if (said.every((x) => x !== null && CLOSED.test(x))) return null;
  if (!said.some((x) => x !== null && ADDED.test(x))) return { step: 'failed', why: never.silent };
  // Сразу, а не вместе с шагом: остановленный вход шага уже не запишет.
  const at = new Date().toISOString();
  await e.sql`update messenger_accounts set login = login || ${e.sql.json({ open: at })} where account_id = ${e.id} and login is not null`;
  return { ...no, open: at };
}

// ——— Ход ———

/** Ведёт вход, пока на экране код или ожидание. from: шаг, который мост назвал в ответ на слова человека. */
async function run(e: Entry, signal: AbortSignal, from?: Login): Promise<void> {
  const { net } = e;
  /** Что отменить, если вход закончится здесь. */
  let at: At | null = from?.at ?? null;
  let key = from?.at?.key;
  let asked = from?.step === 'wait';
  let until = 0;
  let n = 1;
  const wait = async (now: At, calm: boolean): Promise<Wire> => go(e, now, 'display_and_wait', { body: {}, wait: calm ? Math.max(1000, Date.parse(e.startedAt) + net.loginLife - Date.now()) : 240_000, signal });
  try {
    const no = from ? null : await unsafe(e, signal);
    if (signal.aborted) return;
    if (no) return void (await step(e, no, key));
    let x = from ? await wait(from.at!, asked) : await manage(e.door, 'POST', `/login/start/${net.flow}`, userOf(e.id), { body: {}, wait: patience.start, signal });
    for (;; n++) {
      const want = read(net, x);
      at = want?.do === 'done' ? null : { id: String(x.login_id ?? ''), step: '', key: '' };
      if (!want) return void (await step(e, { step: net.strange }, key));
      if (want.do === 'done') return await finish(e, want.own);
      if (want.do === 'form') {
        // Дальше ждём человека, и держать для этого нечего.
        if (await step(e, { step: 'form', at: want.at, form: want.form }, key)) at = null;
        return;
      }
      asked = want.do === 'wait';
      if (want.do === 'wait') {
        if (!(await step(e, { step: 'wait', at: want.at, wait: want.wait }, key))) return;
      } else {
        // Сервис сменил код раньше срока: по счёту он тот же, и срок у него прежний.
        if (Date.now() < until - 1500) n--;
        else until = Date.now() + (net.lives[n - 1] ?? 20_000);
        const count = net.lives.length ? { n, of: net.lives.length, until: new Date(until).toISOString() } : {};
        if (!(await step(e, { step: 'qr', at: want.at, ...count, data: want.data }, key))) return;
      }
      key = want.at.key;
      x = await wait(want.at, asked);
    }
  } catch (x) {
    if (signal.aborted) return;
    if (x instanceof BridgeError && STEP_BACK.test(x.code)) { at = null; return; }
    const end = failOf(e, x, asked, key !== undefined);
    if (end.step === 'expired') at = null;
    await step(e, end, key);
  } finally {
    if (at) await cancel(e, at);
  }
}

/** Ответ человека на шаг form или «назад». Отправляет его тот процесс, который принял запрос. */
export async function answer(e: Omit<Entry, 'startedAt'>, by: string, a: LoginAnswer): Promise<void> {
  const gone = () => conflict(tr('Этот шаг уже прошёл'));
  const was = await atomic(e.sql, async (tx) => {
    const [m] = await tx<{ login: Login | null }[]>`select login from messenger_accounts where account_id = ${e.id} for update`;
    const l = m?.login;
    const asks = l?.step === 'form' ? l.form : l?.step === 'wait' ? l.wait : undefined;
    if (!l?.at || !asks || l.by !== by || l.at.key !== a.key || (a.back ? !asks.back : l.step !== 'form')) throw gone();
    const values: Record<string, string> = {};
    if (!a.back) {
      for (const f of l.form!.fields) {
        const x = a.values?.[f.id] ?? '';
        // Пустой ответ мосту не отправляем: от него он обрывает весь вход.
        if (!x.trim() || (f.options && !f.options.some((o) => o.id === x))) throw bad(tr('Заполните поле'), { [f.id]: tr('Заполните поле') });
        values[f.id] = x;
      }
    }
    // Второй щелчок увидит уже этот шаг и пароль дважды не отправит.
    await tx`update messenger_accounts set login = ${tx.json({ ...base(l), step: 'sending', at: l.at, sentAt: new Date().toISOString() } satisfies Login as never)} where account_id = ${e.id}`;
    await numbersChanged(tx);
    return { at: l.at, startedAt: l.startedAt, values };
  });
  const entry: Entry = { ...e, startedAt: was.startedAt };
  let want: Want | null;
  let next: At = was.at;
  try {
    const x = await (a.back ? go(entry, was.at, 'cancel', { wait: 60_000 }) : go(entry, was.at, 'user_input', { body: was.values, wait: 60_000 }));
    want = read(e.net, x);
    next = { id: String(x.login_id ?? was.at.id), step: '', key: '' };
  } catch (x) {
    await step(entry, failOf(entry, x, true), was.at.key);
    await cancel(entry, was.at);
    // Ответа нет, а мост мог и успеть войти: лишнего аккаунта в нём быть не должно.
    if (!(x instanceof BridgeError) || !x.status) await leave(entry);
    return;
  }
  if (want?.do === 'done') return finish(entry, want.own);
  const said: Next = !want ? { step: e.net.strange } : want.do === 'form' ? { step: 'form', at: want.at, form: want.form } : want.do === 'wait' ? { step: 'wait', at: want.at, wait: want.wait, hand: true } : { step: 'qr', at: want.at, data: want.data, hand: true };
  // Остановили, пока мост думал, или он просит то, чего CRM не умеет: вход ему больше не нужен.
  if (!(await step(entry, said, was.at.key)) || !want) return void (await cancel(entry, next));
  if (said.hand) await tell(e.sql, 'messengers');
}

/** Вошли. Номер записывается вместе со всем, что от него зависит: пока он не записан, мост ждёт с первыми чатами. */
async function finish(e: Entry, own: string): Promise<void> {
  const { sql, net, door, id, startedAt } = e;
  const mine = own && net.self ? ownIn(await manage(door, 'GET', '/whoami', userOf(id), { wait: 5000 }).catch((): Wire => ({})), own) : undefined;
  const self = net.self ? net.self(mine ?? {}) : { phone: own, name: '', nick: '' };
  const end = await atomic(sql, async (tx): Promise<'on' | 'no' | 'gone'> => {
    // Один и тот же номер могут подключать сразу в двух местах.
    await tx`select pg_advisory_xact_lock(hashtextextended(${`messengers:${net.id}:${own}`}, 1010))`;
    await tx`select 1 from messenger_accounts where account_id = ${id} for update`;
    const n = await findNumber(tx, id);
    if (!own || !n || n.archived_at || n.login?.startedAt !== startedAt || !isGoing(n.login)) return 'gone';
    const close = (x: Next) => tx.json({ by: n.login!.by, startedAt, ...x } as never);
    const refuse = async (x: Next): Promise<'no'> => {
      await tx`update messenger_accounts set login = ${close(x)} where account_id = ${id}`;
      await numbersChanged(tx);
      return 'no';
    };
    if (n.own && n.own !== own) return refuse({ step: 'other', why: net.words.other({ own: n.own, phone: n.phone, nick: n.nick, name: n.title }, { own, ...self }) });
    const taken = await net.taken?.(tx, own);
    if (taken) return refuse({ step: 'failed', why: taken });
    const moved: Phrase[] = [];
    let held: Held | null = null;
    const twins = await tx<Account[]>`select a.* from channel_accounts a join messenger_accounts m on m.account_id = a.id where a.channel = ${net.channel} and m.net = ${net.id} and m.own = ${own} and a.id <> ${id} order by a.created_at for update of a`;
    const [mineNow] = await tx<Account[]>`select * from channel_accounts where id = ${id} for update`;
    for (const twin of twins) {
      held = (await moveHere(tx, net, twin, mineNow)) ?? held;
      const how: Moved = isClosed(twin) ? (sameDoor(twin, mineNow) ? 'same' : 'kept') : isClosed(mineNow) ? 'less' : 'all';
      moved.push(net.words.moved(twin.name, how));
    }
    // Вошли заново после перерыва: что писали за это время, CRM уже не узнает, и человеку нужно об этом сказать.
    const gap = n.login.lost ? net.words.gap?.(moment(n.login.lost), moment(new Date().toISOString())) : undefined;
    const why = moved.at(-1) ?? gap;
    await tx`update messenger_accounts set own = ${own}, phone = ${self.phone}, nick = ${self.nick}, name = ${self.name}, state = ${held?.state ?? 'on'}, error = ${held?.error ?? null}, since = ${held?.since ?? new Date()}, heard_at = ${new Date()}, login = ${close({ step: 'done', ...(why ? { why } : {}) })} where account_id = ${id}`;
    if (held) await accountFailed(tx, mineNow, net.words.why(held.state, held.error)!);
    else {
      await accountWorks(tx, mineNow);
      await wakeQueue(tx, mineNow);
    }
    await accountsChanged(tx);
    await numbersChanged(tx);
    return 'on';
  });
  // Вошли, пока человек нажимал «Остановить», или не тем номером: мост его держать не должен.
  if (end !== 'on') return void (await leave(e, own));
  forgetBook(id);
  await teach(net, door, 'deny', await chatsOut(sql, id), own);
  await tellNeeds(sql, net);
}
/** Мгновение по часам компании: каждый прочтёт его на своём языке. */
const moment = (at: string): Phrase => ({ text: '', at, format: { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', timeZone: companyZone() } });
/** Ограничение, о котором мост не знает: оно относится к самому аккаунту и переходит вместе с ним. */
type Held = Pick<Num, 'state' | 'error' | 'since'>;
/** Тот же номер уже был здесь под другим подключением: переписка переходит сюда, и клиенты остаются в своих диалогах. Сроки, о которых просил сервис, переходят тоже: просил он аккаунт, а не подключение. */
async function moveHere(tx: Db, net: Net, twin: Account, mine: Account): Promise<Held | null> {
  const [was] = await tx<Held[]>`select state, error, since from messenger_accounts where account_id = ${twin.id}`;
  await tx`update messenger_accounts m set cold_until = greatest(m.cold_until, t.cold_until), quiet_until = greatest(m.quiet_until, t.quiet_until) from messenger_accounts t where m.account_id = ${mine.id} and t.account_id = ${twin.id}`;
  if (!twin.archived_at) await tx`update channel_accounts set archived_at = now(), status = 'new', error = null, checked_at = null, paused_at = null, paused_why = null where id = ${twin.id}`;
  await tx`update messenger_accounts set own = '', phone = '', nick = '', name = '', state = 'new', error = null, login = null, cold_until = null, quiet_until = null where account_id = ${twin.id}`;
  await tx`update messenger_rooms set account_id = ${mine.id} where account_id = ${twin.id}`;
  await tx`update messenger_skip s set account_id = ${mine.id} where account_id = ${twin.id} and not exists (select 1 from messenger_skip x where x.account_id = ${mine.id} and ((x.chat <> '' and x.chat = s.chat) or (x.phone <> '' and x.phone = s.phone) or (x.nick <> '' and x.nick = s.nick)))`;
  await wakeQueue(tx, twin);
  await takeOver(tx, mine, { ...twin, archived_at: new Date() });
  return isHeld({ net, ...was }) ? was : null;
}

/** Человек остановил вход или закрыл окно. Код на экране гасит тот, кто держит сокет, а на остальных шагах вход никто не ведёт: отменяем его отсюда. */
export async function stopLogin(sql: Sql, net: Net, id: string): Promise<void> {
  const was = await atomic(sql, async (tx) => {
    const [m] = await tx<{ login: Login | null }[]>`select login from messenger_accounts where account_id = ${id} for update`;
    if (!isGoing(m?.login)) return null;
    await tx`update messenger_accounts set login = ${tx.json({ ...base(m.login), step: 'canceled' } satisfies Login as never)} where account_id = ${id}`;
    await numbersChanged(tx);
    await tell(tx, 'messengers');
    return m.login;
  });
  if (!was?.at || was.step === 'qr') return;
  const door = await doorOf(net.id);
  if (door) await cancel({ sql, net, door, id, startedAt: was.startedAt }, was.at);
}

/** Раз в секунду у того, кто держит сокет: новые входы начинает, остановленные бросает. */
export async function loginTick(sql: Sql, net: Net, door: BridgeDoor): Promise<void> {
  const list = await sql<{ id: string; login: Login }[]>`select account_id as id, login from messenger_accounts where net = ${net.id} and login ->> 'step' = any(${[...LOGIN_GOING]})`;
  for (const [id, r] of running) if (r.net === net && !list.some((x) => x.id === id && x.login.startedAt === r.startedAt)) r.stop.abort();
  for (const { id, login: l } of list) {
    const e: Entry = { sql, net, door, id, startedAt: l.startedAt };
    const going = running.get(id);
    const over = Date.parse(l.startedAt) + net.loginLife < Date.now();
    if (!over && (going || l.step === 'form' || (l.step === 'sending' && Date.parse(l.sentAt ?? '') > Date.now() - SENDING))) continue;
    if (!over && (l.step === 'starting' || l.hand)) {
      const stop = new AbortController();
      running.set(id, { net, startedAt: l.startedAt, stop });
      void run(e, stop.signal, l.hand && l).catch((x) => grumble(net, tr('вход не закончился'), x)).finally(() => running.delete(id));
      continue;
    }
    // Срок вышел, или вход вёл процесс, которого уже нет, и ответ моста получить некому. Код могли успеть снять: на экране «коды кончились», и номера в мосте быть не должно.
    going?.stop.abort();
    const asked = l.step === 'form' || l.step === 'wait' || l.step === 'sending';
    if (!(await step(e, { step: 'expired', ...(asked ? { why: LATE } : {}) }))) continue;
    await cancel(e, l.at);
    // Пока человек вписывает пароль, войти мост не мог.
    if (l.step !== 'form') await leave(e);
  }
}
/** net: сокет этой сети закрывается, дальше её входы поведёт другой процесс. */
export const stopLogins = (net: Net): void => { for (const r of running.values()) if (r.net === net) r.stop.abort(SHUT); };
/** Ждёт начатые входы: нужно остановке сервера и проверкам. */
export const loginsIdle = async (): Promise<void> => { while (running.size) await sleep(20); };

/**
 * Выход из номера. Мост отвечает «готово», даже если сервис о выходе не узнал: правду видит только присмотр за мостом, и его файл обновляется раз в 15 секунд.
 * false: вышли не до конца или это неизвестно, и человеку нужно посмотреть в телефоне.
 */
export async function leaveNumber(sql: Sql, net: Net, id: string): Promise<boolean> {
  // Сначала состояние: рассказ моста о выходе не должен напугать администраторов.
  await atomic(sql, async (tx) => {
    await tx`update messenger_accounts set state = 'new', error = null, since = now(), login = null where account_id = ${id}`;
    await numbersChanged(tx);
  });
  forgetBook(id);
  const door = await doorOf(net.id);
  if (!door || !(await isReady(door))) return false;
  const began = Date.now();
  try {
    await manage(door, 'POST', '/logout/all', userOf(id), { wait: 40_000 });
  } catch (e) {
    grumble(net, tr('номер не вышел'), e);
    return false;
  }
  const answered = Date.now();
  for (; Date.now() < answered + patience.pulse; await sleep(500)) {
    const pulse = await pulseOf(net.id);
    if (!pulse || Date.parse(pulse.at) < answered) continue;
    return !pulse.signs.logout || Date.parse(pulse.signs.logout) < began - 1000;
  }
  return false;
}
/** Сколько ждать первого шага входа, подтверждения запретов и свежего рассказа присмотра, в миллисекундах. Меняют это только проверки. */
export const patience = { start: 45_000, deny: 20_000, pulse: 20_000 };
