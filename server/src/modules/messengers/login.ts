// Вход номера и выход. Какой шаг следующий, решает мост: показать код, спросить пароль, подождать подтверждения на телефоне. Шаги хранит база: экран может спросить любой процесс.
// Код и ожидание держит тот процесс, у которого сокет: run. Ответ человека отправляет тот, который принял его запрос: answer. Потом ждёт снова первый.
// Пароли и коды живут в переменных одного запроса: в базу, в журнал и в сообщения между процессами они не попадают.
// Где второй вход подряд сервис принял бы за взлом (Net.reask), потерянный ответ моста переспрашивают, а вошедший с опозданием аккаунт доводят до конца. Пароль для этого не нужен.
import { setTimeout as sleep } from 'node:timers/promises';
import { phrase, told, tr, type Phrase } from '@crm/shared/i18n';
import type { LoginAnswer, LoginField, LoginStep } from '@crm/shared/messengers';
import { LOGIN_GOING } from '@crm/shared/messengers';
import type { BridgeDoor } from '@crm/shared/upgrade/bridges';
import { accountFailed, accountsChanged, accountWorks, isClosed, sameDoor, takeOver, wakeQueue, type Account } from '../../core/accounts.ts';
import { tell } from '../../core/bus.ts';
import { bad, conflict } from '../../core/errors.ts';
import { phraseOf } from '../../core/channels.ts';
import { companyZone } from '../../core/lang.ts';
import type { Db, Sql } from '../../db.ts';
import { bridgesFile, doorOf, pulseOf } from '../bridges/state.ts';
import { atomic } from '../engine/run.ts';
import { BridgeError, command, isReady, manage } from './bridge.ts';
import { grumble, userOf, type Wire } from './kit.ts';
import type { Asked, Moved, Net, Waited } from './nets/index.ts';
import { findNumber, isGoing, isHeld, isLate, numbersChanged, priorOf, ownIn, stateFrom, tellNeeds, type Login, type Num } from './numbers.ts';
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
/** Мост запустили заново, пока человек вписывал ответ: прежнего входа в нём уже нет. */
const RESTARTED = /^M_NOT_FOUND$|\.LOGIN_LOST$/;
/** Вход остановили мы сами. */
const STOPPED = /\.LOGIN_CANCELLED$/;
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
/** Ответы, которых ждёт этот процесс, хотя экрану уже ответили: Net.reask. */
const waiting = new Set<{ sql: Sql; stop: AbortController }>();
/** Мост не ответил вовсе: что стало со входом, неизвестно. */
const isLost = (x: unknown): boolean => x instanceof BridgeError && !x.status;

/** То, что у входа общее на всех его шагах. */
const base = (l: Login): Pick<Login, 'by' | 'startedAt' | 'open' | 'lost' | 'prior'> => ({ by: l.by, startedAt: l.startedAt, ...(l.open ? { open: l.open } : {}), ...(l.lost ? { lost: l.lost } : {}), ...(l.prior ? { prior: l.prior } : {}) });
const join = (a: Phrase, b: Phrase): Phrase => phrase('{a}. {b}', { a, b });
/**
 * Следующий шаг. key: с какого шага уходим, его уже мог сменить ответ человека. false: вход остановили, начали заново или он ушёл дальше, продолжать нечего.
 * no: сервис отказал, и его код, у неверного пароля пусто. Отказов подряд стало много: вход на этом закончен, и мосту он больше не нужен, 'shut'.
 */
async function step(e: Entry, x: Next, key?: string, no?: string): Promise<boolean | 'shut'> {
  return atomic(e.sql, async (tx) => {
    const [m] = await tx<{ login: Login | null; refused: number }[]>`select login, refused from messenger_accounts where account_id = ${e.id} for update`;
    const mine = m?.login?.startedAt === e.startedAt ? m.login : null;
    const here = isGoing(mine) && (key === undefined || (mine.at?.key ?? '') === key);
    // Человек остановил вход, а пароль уже ушёл: попытка была, и сервис её посчитал. Посчитал её и stopLogin, но просьба подождать действует и тогда.
    const late = mine?.step === 'canceled' && (!mine.counted || !!e.net.caution?.now.includes(no ?? ''));
    const count = no !== undefined && (here || late) ? await countRefusal(tx, e, m.refused, no) : null;
    if (!mine || !here) return false;
    const { rest, last } = e.net.words;
    const shut = count?.until ? phraseOf(rest!(count.until, no)) : null;
    const over = shut && x.step === 'form';
    let next = x;
    if (over) next = { step: 'failed', why: x.form?.wrong ? join(x.form.wrong, shut) : shut, retry: 'rest' };
    else if (shut && x.step === 'failed') next = { ...x, why: x.why ? join(x.why, shut) : shut, retry: 'rest' };
    else if (count?.left === 1 && last && x.form?.wrong) next = { ...x, form: { ...x.form, wrong: join(x.form.wrong, last) } };
    // Прошлый вход ещё может удаться: появится его аккаунт, доведём до конца его.
    if (next.step === 'failed' && !next.late && priorOf(e.net, mine)) next = { ...next, late: true, sentAt: mine.prior!.sentAt };
    // Прежний код с этого шага уже не нужен.
    const login: Login = { ...base(mine), ...next };
    await tx`update messenger_accounts set login = ${tx.json(login as never)} where account_id = ${e.id}`;
    await numbersChanged(tx);
    return over ? 'shut' : true;
  });
}
/** Считает отказы подряд: Net.caution. Возвращает, до какого времени новый вход закрыт и сколько отказов до этого осталось. Закрыли: счёт начинается заново. null: это не отказ. */
async function countRefusal(tx: Db, { net, id }: Pick<Entry, 'net' | 'id'>, was: number, code: string): Promise<{ until: Date | null; left: number } | null> {
  const { caution } = net;
  if (!caution || caution.free.includes(code) || STOPPED.test(code)) return null;
  const until = was + 1 >= caution.row || caution.now.includes(code) ? new Date(Date.now() + caution.minutes * 60_000) : null;
  await tx`update messenger_accounts set refused = ${until ? 0 : was + 1}, rest_until = greatest(rest_until, ${until}) where account_id = ${id}`;
  return { until, left: caution.row - was - 1 };
}
/** Отказ ли это: неверный пароль или просьба, которую из CRM не выполнить. Сервис считает и такие попытки. undefined: нет. */
const refusalIn = (want: Want | null): string | undefined => (!want || (want.do === 'form' && want.form.wrong && want.form.fields.some((f) => f.kind === 'password')) ? '' : undefined);
const refusalOf = (end: Next, x: unknown): string | undefined => (end.step === 'failed' && x instanceof BridgeError && x.status ? x.code : undefined);

// ——— Что просит мост ———

const KINDS: Record<string, { kind: LoginField['kind']; name: Phrase }> = {
  password: { kind: 'password', name: phrase('Пароль') },
  '2fa_code': { kind: 'code', name: phrase('Код') },
  phone_number: { kind: 'phone', name: phrase('Телефон') },
  email: { kind: 'text', name: phrase('Почта') },
  username: { kind: 'text', name: phrase('Имя пользователя') },
  select: { kind: 'select', name: phrase('Выберите') },
  captcha_code: { kind: 'picture', name: phrase('Знаки с картинки') },
};
/** Картинка и звук лежат в самом шаге. Больше этого они не бывают, а чужого вида вложение на страницу не пускаем. */
const PICTURE = 300 * 1024;
const MEDIA = { src: /^image\/(png|jpeg|gif|webp)$/, sound: /^audio\/(mpeg|mp4|ogg|wav|x-wav)$/ };
function mediaOf(p: Wire): Pick<LoginField, 'src' | 'sound'> {
  const out: Pick<LoginField, 'src' | 'sound'> = {};
  for (const a of (Array.isArray(p.attachments) ? p.attachments : []) as Wire[]) {
    const [mime, data] = [String(a.info?.mimetype ?? '').split(';')[0], String(a.content ?? '')];
    for (const k of ['src', 'sound'] as const) if (!out[k] && MEDIA[k].test(mime) && data.length < PICTURE * 4 / 3 && /^[A-Za-z0-9+/]+=*$/.test(data)) out[k] = `data:${mime};base64,${data}`;
  }
  return out;
}
/** Шаг user_input. Слова моста английские, поэтому поля называем по их виду, а точные слова даёт сеть. null: такого поля экран не умеет. */
function formOf(net: Net, x: Wire): Asked | null {
  const p = (x.user_input ?? {}) as Wire;
  const list = (Array.isArray(p.fields) ? p.fields : []) as Wire[];
  const fields = list.flatMap((f) => (Object.hasOwn(KINDS, String(f.type)) ? [{ id: String(f.id), ...KINDS[String(f.type)], ...(f.type === 'select' ? { options: ((f.options ?? []) as unknown[]).map((o) => ({ id: String(o), name: String(o) })) } : {}), ...(f.type === 'captcha_code' ? mediaOf(p) : {}) }] : []));
  // Знаки без картинки не прочесть.
  if (!fields.length || fields.length < list.length || fields.some((f) => f.kind === 'picture' && !f.src)) return null;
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
  if (isCut(e)) return { step: 'failed', why: e.net.words.cut ?? CUT };
  // Мост забыл этот вход или держал его дольше положенного: для человека это одно и то же.
  const over = TIMED_OUT.test(code) || (asked && (FORGOTTEN.test(code) || (code === 'M_UNKNOWN' && Date.parse(e.startedAt) + e.net.loginLife - 30_000 < Date.now())));
  if (over) return asked ? { step: 'expired', why: LATE } : { step: 'expired' };
  // Пароль ещё не ушёл, или до сервиса он не дошёл: попыткой это не считается, и пугать ею незачем.
  const free = e.net.caution && (!begun || e.net.caution.free.includes(code));
  return { step: 'failed', ...(x instanceof BridgeError && !x.status ? e.net.words.silent(code, begun) : e.net.words.refused(code)), ...(free ? { retry: 'free' } : {}) };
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

/** Ведёт вход, пока на экране код или ожидание. from: шаг, который мост назвал в ответ на слова человека. late: чем кончился прошлый вход, неизвестно, и начинать новый, не спросив об этом, нельзя. Время его последнего ответа. */
async function run(e: Entry, signal: AbortSignal, from?: Login, late?: string): Promise<void> {
  const { net } = e;
  /** Что отменить, если вход закончится здесь. */
  let at: At | null = from?.at ?? null;
  let key = from?.at?.key;
  let asked = from?.step === 'wait';
  let until = 0;
  let n = 1;
  const left = (): number => Date.parse(e.startedAt) + net.loginLife - Date.now();
  const wait = async (now: At, calm: boolean): Promise<Wire> => {
    for (;;) {
      try {
        return await go(e, now, 'display_and_wait', { body: {}, wait: calm ? Math.max(1000, left()) : 240_000, signal });
      } catch (x) {
        // Человек уже подтверждает вход на телефоне, а соединение с мостом оборвалось: спрашиваем о том же шаге снова.
        if (!net.reask || !calm || !isLost(x) || signal.aborted || left() < 2000) throw x;
        await sleep(patience.again);
      }
    }
  };
  try {
    const inside = late ? await insideOf(e) : null;
    if (inside) return await finish(e, inside, late);
    const no = from ? null : await unsafe(e, signal);
    if (signal.aborted) return;
    if (no) return void (await step(e, no, key));
    let x = from ? await wait(from.at!, asked) : await manage(e.door, 'POST', `/login/start/${net.flow}`, userOf(e.id), { body: {}, wait: patience.start, signal });
    for (;; n++) {
      const want = read(net, x);
      at = want?.do === 'done' ? null : { id: String(x.login_id ?? ''), step: '', key: '' };
      if (!want) return void (await step(e, { step: net.strange }, key, asked ? '' : undefined));
      if (want.do === 'done') return await finish(e, want.own);
      if (want.do === 'form') {
        // Дальше ждём человека, и держать для этого нечего.
        if ((await step(e, { step: 'form', at: want.at, form: want.form }, key, asked ? refusalIn(want) : undefined)) === true) at = null;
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
    if (signal.aborted) {
      // Сервер останавливается, а человек подтверждает вход на телефоне: следующий процесс дождётся сам.
      if (net.reask && asked && signal.reason === SHUT) at = null;
      return;
    }
    if (x instanceof BridgeError && STEP_BACK.test(x.code)) { at = null; return; }
    if (net.reask && asked && isUnknown(x)) { at = null; return await unknown(e, key); }
    const end = failOf(e, x, asked, key !== undefined);
    if (end.step === 'expired') at = null;
    await step(e, end, key, asked ? refusalOf(end, x) : undefined);
  } finally {
    if (at) await cancel(e, at);
  }
}

/** Чего мост не сказал: ответа не было или он этот вход забыл. Аккаунт при этом мог и войти. */
const isUnknown = (x: unknown): boolean => isLost(x) || (x instanceof BridgeError && FORGOTTEN.test(x.code));
/** Аккаунт этого подключения, который мост уже принял. Пусто: такого нет. null: мост не ответил. Прежний вход, который сервис завершил, мост помнит тоже: это не он. */
async function insideOf({ net, door, id }: Entry): Promise<string | null> {
  const r = await manage(door, 'GET', '/whoami', userOf(id), { wait: 5000 }).catch(() => null);
  if (!r) return null;
  const alive = (s: Wire | undefined): boolean => !!s?.state_event && ['on', 'wait'].includes(stateFrom(net, String(s.state_event), String(s.error ?? '')));
  return String(((r.logins ?? []) as Wire[]).find((l) => alive(l.state))?.id ?? '').replace(/\D/g, '');
}
/** Чем кончился вход, мост не сказал. Аккаунт уже вошёл: доводим до конца. Нет: говорим об этом человеку, а появится он позже, его подхватит loginTick. Ничего не отменяем и не выходим. */
async function unknown(e: Entry, key: string | undefined, since?: string): Promise<void> {
  const inside = await insideOf(e);
  if (inside) return finish(e, inside, since);
  await step(e, { step: 'failed', ...e.net.words.silent('TIMEOUT', true), late: true, sentAt: since ?? new Date().toISOString() }, key);
}
interface Sending {
  at: At;
  sentAt: string;
  /** null: человек нажал «назад». Мы только переспрашиваем: пусто. */
  values: Record<string, string> | null;
}
/** Отправляет ответ человека и записывает, что на него сказал мост. Нет ответа: Net.reask решает, переспросить или начинать сначала. */
async function deliver(e: Entry, was: Sending, signal: AbortSignal): Promise<void> {
  const { net } = e;
  const { at } = was;
  const back = was.values === null;
  const again = !!net.reask && !back;
  /** Ответ отправляем впервые. Услышав его, мост вход не узнал: дальше моста пароль не ушёл, и гадать, вошла ли CRM, незачем. */
  let first = !back && Object.keys(was.values!).length > 0;
  const end = Date.parse(was.sentAt) + net.answerWait;
  let x: Wire;
  for (;;) {
    const body = was.values ?? undefined;
    try {
      x = await go(e, at, back ? 'cancel' : 'user_input', { ...(back ? {} : { body }), wait: again ? patience.ask : net.answerWait, signal });
      break;
    } catch (no) {
      // Сервер останавливается: шаг идёт в мосте и без нас, и следующий процесс его переспросит.
      if (signal.aborted) return;
      if (again && first && no instanceof BridgeError && RESTARTED.test(no.code)) return void (await step(e, { step: 'failed', why: net.words.cut ?? CUT, retry: 'free' }, at.key));
      first = false;
      if (again && isLost(no) && Date.now() < end) {
        // Остановили, начали заново или нас опередили: спрашивать больше не о чем.
        if (!(await stillAsks(e, at.key))) return;
        await sleep(patience.again);
        continue;
      }
      if (again && isUnknown(no)) return unknown(e, at.key, was.sentAt);
      const fail = failOf(e, no, true);
      await step(e, fail, at.key, back ? undefined : refusalOf(fail, no));
      await cancel(e, at);
      // Ответа нет, а мост мог и успеть войти: лишнего аккаунта в нём быть не должно.
      if (!net.reask && isLost(no)) await leave(e);
      return;
    } finally {
      // Пароль живёт один запрос. Переспрашиваем пустым телом: мост отдаёт то, чем шаг кончился, а если ответ до него не дошёл, ту же форму.
      if (!back) was.values = {};
    }
  }
  const want = read(net, x);
  const next: At = { id: String(x.login_id ?? at.id), step: '', key: '' };
  if (want?.do === 'done') return finish(e, want.own, was.sentAt);
  const said: Next = !want ? { step: net.strange } : want.do === 'form' ? { step: 'form', at: want.at, form: want.form } : want.do === 'wait' ? { step: 'wait', at: want.at, wait: want.wait, hand: true } : { step: 'qr', at: want.at, data: want.data, hand: true };
  // Остановили, пока мост думал, или он просит то, чего CRM не умеет: вход ему больше не нужен.
  if ((await step(e, said, at.key, back ? undefined : refusalIn(want))) !== true || !want) return void (await cancel(e, next));
  if (said.hand) await tell(e.sql, 'messengers');
}
/** Отмечает, что ответа этого шага ещё ждут. false: его уже дождались или вход остановили. */
const stillAsks = async (e: Entry, key: string): Promise<boolean> =>
  (await e.sql`update messenger_accounts set login = login || ${e.sql.json({ askedAt: new Date().toISOString() })} where account_id = ${e.id} and login ->> 'startedAt' = ${e.startedAt} and login ->> 'step' = 'sending' and login -> 'at' ->> 'key' = ${key} returning 1`).length > 0;

const asksPassword = (l: Login): boolean => !!l.form?.fields.some((f) => f.kind === 'password');
/** Прошлый вход всё-таки удался, и его аккаунт уже внутри: второй пароль не нужен. */
async function already(e: Omit<Entry, 'startedAt'>, by: string, key: string): Promise<boolean> {
  const l = (await findNumber(e.sql, e.id))?.login;
  const prior = priorOf(e.net, l);
  if (!prior || l!.step !== 'form' || l!.by !== by || l!.at?.key !== key || !asksPassword(l!)) return false;
  return takePrior({ ...e, startedAt: l!.startedAt }, l!, prior.sentAt);
}
async function takePrior(e: Entry, l: Login, since: string): Promise<boolean> {
  const inside = await insideOf(e);
  if (!inside) return false;
  await finish(e, inside, since);
  await cancel(e, l.at);
  return true;
}
/** Ответ человека на шаг form или «назад». Отправляет его тот процесс, который принял запрос. Где мост думает минутами (Net.reask), экран не ждёт: следующий шаг он увидит сам. */
export async function answer(e: Omit<Entry, 'startedAt'>, by: string, a: LoginAnswer): Promise<void> {
  const gone = () => conflict(tr('Этот шаг уже прошёл'));
  if (!a.back && (await already(e, by, a.key))) return;
  const { startedAt, ...was } = await atomic(e.sql, async (tx): Promise<Sending & { startedAt: string }> => {
    const [m] = await tx<{ login: Login | null }[]>`select login from messenger_accounts where account_id = ${e.id} for update`;
    const l = m?.login;
    const asks = l?.step === 'form' ? l.form : l?.step === 'wait' ? l.wait : undefined;
    if (!l?.at || !asks || l.by !== by || l.at.key !== a.key || (a.back ? !asks.back : l.step !== 'form')) throw gone();
    const values: Record<string, string> = {};
    if (!a.back) {
      for (const f of l.form!.fields) {
        const x = a.values?.[f.id] ?? '';
        // Пустой ответ мосту не отправляем: от него он обрывает весь вход.
        const no = f.options ? !f.options.some((o) => o.id === x) && tr('Выберите вариант') : !x.trim() ? tr('Заполните поле') : f.fits && !new RegExp(`^(?:${f.fits})$`).test(x) && told(f.odd!);
        if (no) throw bad(no, { [f.id]: no });
        values[f.id] = x;
      }
    }
    // Второй щелчок увидит уже этот шаг и пароль дважды не отправит.
    const sentAt = new Date().toISOString();
    await tx`update messenger_accounts set login = ${tx.json({ ...base(l), step: 'sending', at: l.at, sentAt, ...(!a.back && asksPassword(l) ? { secret: true } : {}) } satisfies Login as never)} where account_id = ${e.id}`;
    await numbersChanged(tx);
    return { at: l.at, startedAt: l.startedAt, sentAt, values: a.back ? null : values };
  });
  const mine = { sql: e.sql, stop: new AbortController() };
  const work = deliver({ ...e, startedAt }, was, mine.stop.signal);
  if (!e.net.reask) return work;
  waiting.add(mine);
  void work.catch((x) => grumble(e.net, tr('вход не закончился'), x)).finally(() => waiting.delete(mine));
}

/** Кто вошёл: как его зовут люди. @имя у некоторых сетей мост узнаёт не сразу, а без него не понять, не подключён ли этот аккаунт уже другим способом. */
async function selfOf({ net, door, id }: Entry, own: string): Promise<{ phone: string; name: string; nick: string }> {
  if (!net.self) return { phone: own, name: '', nick: '' };
  for (const end = Date.now() + patience.nick; ; await sleep(250)) {
    const r = own ? await manage(door, 'GET', '/whoami', userOf(id), { wait: 5000 }).catch((): Wire => ({})) : {};
    const self = net.self(ownIn(r, own) ?? {});
    if (!own || !net.nickLater || self.nick || Date.now() > end) return self;
  }
}
/** Вошли. Номер записывается вместе со всем, что от него зависит: пока он не записан, мост ждёт с первыми чатами. since: когда человек отправил последний ответ. Вход мог закончиться раньше, чем мы об этом узнали, и написанное за это время терять нельзя. */
async function finish(e: Entry, own: string, since?: string): Promise<void> {
  const { sql, net, door, id, startedAt } = e;
  const from = net.past ? new Date(since ?? Date.now()) : null;
  const self = await selfOf(e, own);
  const pulse = net.requests ? await pulseOf(net.id) : null;
  const end = await atomic(sql, async (tx): Promise<'on' | 'no' | 'gone'> => {
    // Один и тот же номер могут подключать сразу в двух местах.
    await tx`select pg_advisory_xact_lock(hashtextextended(${`messengers:${net.id}:${own}`}, 1010))`;
    await tx`select 1 from messenger_accounts where account_id = ${id} for update`;
    const n = await findNumber(tx, id);
    if (!own || !n || n.archived_at || n.login?.startedAt !== startedAt || !(isGoing(n.login) || isLate(net, n.login))) return 'gone';
    const close = (x: Next) => tx.json({ by: n.login!.by, startedAt, ...x } as never);
    const refuse = async (x: Next): Promise<'no'> => {
      await tx`update messenger_accounts set login = ${close(x)} where account_id = ${id}`;
      await numbersChanged(tx);
      return 'no';
    };
    if (n.own && n.own !== own) return refuse({ step: 'other', why: net.words.other({ own: n.own, phone: n.phone, nick: n.nick, name: n.title }, { own, ...self }) });
    const taken = await net.taken?.(tx, own, self.nick);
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
    // Пока аккаунт был не здесь, в «Запросах» могло потеряться что угодно: об этом скажет watchRequests. В новом аккаунте терять было нечего.
    const requests = net.requests ? { seen: new Date().toISOString(), ...(n.login.lost || twins.length ? { pause: '' } : pulse ? { pause: pulse.startedAt } : {}) } : {};
    await tx`update messenger_accounts set own = ${own}, phone = ${self.phone}, nick = ${self.nick}, name = ${self.name}, state = ${held?.state ?? 'on'}, error = ${held?.error ?? null}, since = ${held?.since ?? new Date()}, heard_at = ${new Date()}, login = ${close({ step: 'done', ...(why ? { why } : {}) })},
      take_from = coalesce(take_from, ${from}), requests = requests || ${tx.json(requests)}, refused = 0, rest_until = null where account_id = ${id}`;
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
  await tx`update messenger_accounts m set cold_until = greatest(m.cold_until, t.cold_until), quiet_until = greatest(m.quiet_until, t.quiet_until), take_from = least(m.take_from, t.take_from), requests = t.requests, pulled = t.pulled from messenger_accounts t where m.account_id = ${mine.id} and t.account_id = ${twin.id}`;
  if (!twin.archived_at) await tx`update channel_accounts set archived_at = now(), status = 'new', error = null, checked_at = null, paused_at = null, paused_why = null where id = ${twin.id}`;
  await tx`update messenger_accounts set own = '', phone = '', nick = '', name = '', state = 'new', error = null, login = null, cold_until = null, quiet_until = null, take_from = null, requests = '{}', pulled = '{}' where account_id = ${twin.id}`;
  await tx`update messenger_rooms set account_id = ${mine.id} where account_id = ${twin.id}`;
  await tx`update messenger_skip s set account_id = ${mine.id} where account_id = ${twin.id} and not exists (select 1 from messenger_skip x where x.account_id = ${mine.id} and ((x.chat <> '' and x.chat = s.chat) or (x.phone <> '' and x.phone = s.phone) or (x.nick <> '' and x.nick = s.nick)))`;
  await wakeQueue(tx, twin);
  await takeOver(tx, mine, { ...twin, archived_at: new Date() });
  return isHeld({ net, ...was }) ? was : null;
}

/** Человек остановил вход или закрыл окно. Код на экране гасит тот, кто держит сокет, а на остальных шагах вход никто не ведёт: отменяем его отсюда. */
export async function stopLogin(sql: Sql, net: Net, id: string): Promise<void> {
  const was = await atomic(sql, async (tx) => {
    const [m] = await tx<{ login: Login | null; refused: number }[]>`select login, refused from messenger_accounts where account_id = ${id} for update`;
    if (!isGoing(m?.login)) return null;
    // Пароль уже ушёл, и чем это кончилось, сервис скажет без нас: для него это такая же попытка.
    const spent = m.login.step === 'sending' && !!m.login.secret;
    await tx`update messenger_accounts set login = ${tx.json({ ...base(m.login), step: 'canceled', ...(spent ? { counted: true } : {}) } satisfies Login as never)} where account_id = ${id}`;
    if (spent) await countRefusal(tx, { net, id }, m.refused, '');
    await numbersChanged(tx);
    await tell(tx, 'messengers');
    return m.login;
  });
  if (!was || was.step === 'qr') return;
  const door = await doorOf(net.id);
  if (!door) return;
  const e: Entry = { sql, net, door, id, startedAt: was.startedAt };
  await cancel(e, was.at);
  // Прошлый вход мог удаться, пока шёл этот: аккаунта, о котором CRM не знает, в мосте быть не должно.
  const inside = was.prior ? await insideOf(e) : null;
  if (inside) await leave(e, inside);
}

/** Раз в секунду у того, кто держит сокет: новые входы начинает, остановленные бросает. */
export async function loginTick(sql: Sql, net: Net, door: BridgeDoor): Promise<void> {
  const list = await sql<{ id: string; login: Login }[]>`select account_id as id, login from messenger_accounts where net = ${net.id} and login ->> 'step' = any(${[...LOGIN_GOING]})`;
  for (const [id, r] of running) if (r.net === net && !list.some((x) => x.id === id && x.login.startedAt === r.startedAt)) r.stop.abort();
  const born = list.some((x) => x.login.step === 'form') ? Date.parse((await pulseOf(net.id))?.startedAt ?? '') : NaN;
  for (const { id, login: l } of list) {
    const e: Entry = { sql, net, door, id, startedAt: l.startedAt };
    const going = running.get(id);
    const over = Date.parse(l.startedAt) + net.loginLife < Date.now();
    // Мост запустили заново, пока форма была на экране: этого входа в нём уже нет. Говорим сразу, а не после того, как человек наберёт пароль.
    if (l.step === 'form' && !over && born > Date.parse(l.startedAt)) { await step(e, { step: 'failed', why: net.words.cut ?? CUT, retry: 'free' }, l.at?.key); continue; }
    // Человек заполняет форму, а прошлый вход тем временем удался: доводим до конца его.
    const prior = l.step === 'form' && !over && !going ? priorOf(net, l) : undefined;
    if (prior) hold(e, async () => void (await takePrior(e, l, prior.sentAt)));
    // Мост думает над ответом человека дольше, чем ждёт процесс, который его отправил: значит, того процесса уже нет.
    if (!over && (going || l.step === 'form' || (l.step === 'sending' && Date.parse(l.askedAt ?? l.sentAt ?? '') > Date.now() - (net.reask ? patience.ask : net.answerWait) - patience.spare))) continue;
    if (!over && (l.step === 'starting' || l.hand || (net.reask && l.at))) {
      hold(e, (signal) => (l.step === 'sending' ? deliver(e, { at: l.at!, sentAt: l.sentAt ?? l.startedAt, values: {} }, signal) : run(e, signal, l.step === 'starting' ? undefined : l, l.prior?.sentAt)));
      continue;
    }
    // Срок вышел, или вход вёл процесс, которого уже нет, и ответ моста получить некому. Код могли успеть снять: на экране «коды кончились», и номера в мосте быть не должно.
    going?.stop.abort();
    const inside = net.reask && !going && (l.step === 'wait' || l.step === 'sending') ? await insideOf(e) : null;
    if (inside) { hold(e, () => finish(e, inside, l.sentAt)); continue; }
    const asked = l.step === 'form' || l.step === 'wait' || l.step === 'sending';
    if (!(await step(e, { step: 'expired', ...(asked ? { why: LATE } : {}) }))) continue;
    await cancel(e, l.at);
    // Пока человек вписывает пароль, войти мост не мог. А где второй вход подряд опасен, не выходим и отсюда.
    if (l.step !== 'form' && !net.reask) await leave(e);
  }
  if (net.reask) await takeLate(sql, net, door);
}
/** Один вход ведёт одно дело. */
function hold(e: Entry, work: (signal: AbortSignal) => Promise<void>): void {
  const stop = new AbortController();
  running.set(e.id, { net: e.net, startedAt: e.startedAt, stop });
  void work(stop.signal).catch((x) => grumble(e.net, tr('вход не закончился'), x)).finally(() => running.delete(e.id));
}
/** Входы, о которых мост не сказал, чем они кончились. Аккаунт появился: доводим до конца. Срок вышел: больше не ждём, и появившийся позже аккаунт мост выгонит, как любой чужой. */
async function takeLate(sql: Sql, net: Net, door: BridgeDoor): Promise<void> {
  for (const { id, login: l } of await sql<{ id: string; login: Login }[]>`select account_id as id, login from messenger_accounts where net = ${net.id} and login ->> 'late' = 'true' and login ->> 'step' = 'failed'`) {
    if (running.has(id)) continue;
    const e: Entry = { sql, net, door, id, startedAt: l.startedAt };
    const inside = await insideOf(e);
    if (inside && isLate(net, l)) hold(e, () => finish(e, inside, l.sentAt));
    else if (!isLate(net, l)) await sql`update messenger_accounts set login = login - 'late' where account_id = ${id} and login ->> 'startedAt' = ${l.startedAt}`;
  }
}
/** net: сокет этой сети закрывается, дальше её входы поведёт другой процесс. */
export const stopLogins = (net: Net): void => { for (const r of running.values()) if (r.net === net) r.stop.abort(SHUT); };
/** Сервер останавливается: ответы на начатые шаги переспросит следующий процесс. */
export const stopAnswers = ({ options }: Sql): void => { for (const x of waiting) if (x.sql.options === options) x.stop.abort(SHUT); };
/** Ждёт начатые входы: нужно остановке сервера и проверкам. */
export const loginsIdle = async (): Promise<void> => { while (running.size || waiting.size) await sleep(20); };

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
/**
 * Сколько ждать первого шага входа, подтверждения запретов, свежего рассказа присмотра и @имени вошедшего, в миллисекундах. Меняют это только проверки.
 * ask, again: сколько ждать одного ответа там, где его переспрашивают, и пауза перед повтором. spare: запас, после которого процесс, отправивший ответ человека, считаем пропавшим.
 */
export const patience = { start: 45_000, deny: 20_000, pulse: 20_000, nick: 10_000, ask: 60_000, again: 2000, spare: 15_000 };
