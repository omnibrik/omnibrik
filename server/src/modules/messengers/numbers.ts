// Состояние номеров: что о связи сказал мост, что об этом сказать человеку, кому сообщить и что знает о номерах служба.
// Номером здесь зовём любой аккаунт компании: у одних сетей это телефон, у других внутренний номер и @имя.
import { told, tr, type Phrase } from '@crm/shared/i18n';
import { LOGIN_GOING, numberRules, type LoginStep, type LoginView, type NumberState, type NumberView } from '@crm/shared/messengers';
import { beats, type BridgeDoor } from '@crm/shared/upgrade/bridges';
import { accountFailed, accountsChanged, accountWorks, tellAdmins, wakeQueue } from '../../core/accounts.ts';
import { DOWN } from '../../core/channels.ts';
import { emit } from '../../core/events.ts';
import type { Db, Sql } from '../../db.ts';
import { bridgesFile, bridgesOff, doorOf, pulseOf, tellBridge } from '../bridges/state.ts';
import { atomic } from '../engine/run.ts';
import { manage } from './bridge.ts';
import { accountOf, grumble, minuteUp, userOf, type Wire } from './kit.ts';
import { channels, netFor, type Asked, type Net, type Waited } from './nets/index.ts';

/** Чем кончилась сверка «Запросов»: messenger_accounts.requests. Чьё сообщение потерялось, не знает никто, поэтому здесь только времена. */
export interface Arrived {
  /** Когда написано. */
  at: string;
  /** Чат CRM уже знала, а сообщение в нём новое. Такие приходят и без отметки, поэтому чужую они закрывать не должны. */
  next?: true;
}
export interface Requests {
  /** До этой отметки моста (BridgePulse.requests) включительно всё сверено. */
  seen?: string;
  /** Отметки, для которых сообщение так и не пришло. Последняя видна людям: NumberView.missed. */
  lost?: string[];
  /** Отметки, о которых судить рано: сообщение ещё качается, или CRM стояла, и мост только собирается его повторить. */
  late?: string[];
  /** Когда об этом предупредили. */
  toldAt?: string;
  /** Последние сообщения из непринятых запросов, которые дошли, и чаты, которые мы не взяли сами. По ним отметки и закрываются, а дальше нескольких минут они не нужны. */
  came?: Arrived[];
  /** При каком запуске моста «Запросы» в последний раз проверяли или просили проверить: BridgePulse.startedAt. Пусто: связи не было, и попросить ещё предстоит. */
  pause?: string;
  /** Когда сказали, что слова о звонках стали незнакомыми. */
  odd?: string;
}
interface Prior {
  /** Когда ушёл его последний ответ. */
  sentAt: string;
  until: string;
}
/** Вход, который идёт. Строка кода открывает весь номер: она живёт только здесь и только до следующего шага. Паролей и кодов, которые вписал человек, здесь не бывает. */
export interface Login {
  step: LoginStep;
  by: string;
  startedAt: string;
  /** Вход в самом мосте и его нынешний шаг. key придумал мост: чужой он не примет. */
  at?: { id: string; step: string; key: string };
  n?: number;
  of?: number;
  until?: string;
  data?: string;
  form?: Asked;
  wait?: Waited;
  /** Шаг пришёл в ответ на слова человека, и ждать дальше должен тот, кто держит сокет. */
  hand?: true;
  /** Когда ответ человека ушёл мосту. */
  sentAt?: string;
  /** Когда тот же ответ переспросили в последний раз: по этому времени видно, что процесс, который ждёт, ещё жив. */
  askedAt?: string;
  /** Чем кончился этот вход, мост так и не сказал, а аккаунт мог и войти. Net.reask: появится он, пока не вышел срок входа, доведём до конца. */
  late?: true;
  /** То же о прошлом входе, если после него начали новый: until, до какого времени тот ещё может удаться. Тогда второй пароль не нужен. */
  prior?: Prior;
  /** С этим ответом ушёл пароль: остановят вход, и попытку всё равно посчитаем. */
  secret?: true;
  /** Остановили, когда пароль уже ушёл, и попытка посчитана. */
  counted?: true;
  /** LoginView.retry */
  retry?: LoginView['retry'];
  why?: Phrase;
  fix?: 'keys';
  /** Мост признался, что чаты с кодами входа в его настройке не закрыты: мгновение, когда это выяснилось. Пока он тот же, вход не начинаем: второй раз он сказал бы, что всё закрыто. */
  open?: string;
  /** С какого времени связи не было: вошли заново, и об этом перерыве человеку нужно сказать. Мост говорит «на связи» раньше, чем вход закончится, поэтому запоминаем в начале. */
  lost?: string;
}
export const isGoing = (l: Login | null | undefined): l is Login => !!l && LOGIN_GOING.includes(l.step);
/** Вход на экране уже закончен, а аккаунт в нём ещё может появиться. */
export const isLate = (net: Net, l: Login | null | undefined): boolean => !!l?.late && l.step === 'failed' && Date.parse(l.startedAt) + net.loginLife > Date.now();
/** Прошлый вход, который ещё может удаться, хотя на экране уже другой или никакого. */
export function priorOf(net: Net, l: Login | null | undefined): Prior | undefined {
  if (isLate(net, l)) return { sentAt: l!.sentAt ?? l!.startedAt, until: new Date(Date.parse(l!.startedAt) + net.loginLife).toISOString() };
  return l?.prior && Date.parse(l.prior.until) > Date.now() ? l.prior : undefined;
}
export interface Num {
  /** channel_accounts.id */
  id: string;
  net: Net;
  channel: string;
  account: string;
  name: string;
  data: Record<string, string>;
  archived_at: Date | null;
  status: string;
  /** Как мост зовёт наш аккаунт. Пусто: ещё не входили. */
  own: string;
  /** Цифрами. Пусто: ещё не входили или сеть его не называет. */
  phone: string;
  nick: string;
  /** Имя аккаунта в самом сервисе. */
  title: string;
  state: Exclude<NumberState, 'down' | 'shut'>;
  error: string | null;
  since: Date | null;
  login: Login | null;
  /** До этого времени первыми не пишем: сервис попросил не писать незнакомым. */
  cold_until: Date | null;
  /** До этого времени не отправляем ничего: сервис попросил подождать весь аккаунт. */
  quiet_until: Date | null;
  /** Берём только написанное с этого времени. */
  take_from: Date | null;
  requests: Requests;
  /** Сколько раз подряд сервис не дал войти, и до какого времени новый вход не начинаем. Срок общий на все аккаунты этой сети: сервер у них один, и со вторым подключением счёт отказов не начинается заново. */
  refused: number;
  rest_until: Date | null;
  agreed_version: number | null;
  agreed_by: string | null;
  agreed_at: Date | null;
}
const numbers = (db: Db) => db`select a.id, a.channel, a.account, a.name, a.data, a.archived_at, a.status, coalesce(m.own, '') as own, coalesce(m.phone, '') as phone, coalesce(m.nick, '') as nick, coalesce(m.name, '') as title, coalesce(m.state, 'new') as state, m.error, m.since, m.login, m.cold_until, m.quiet_until, m.take_from, coalesce(m.requests, '{}') as requests, coalesce(m.refused, 0) as refused, (select max(x.rest_until) from messenger_accounts x join channel_accounts y on y.id = x.account_id where y.channel = a.channel) as rest_until, m.agreed_version, m.agreed_by, m.agreed_at
  from channel_accounts a left join messenger_accounts m on m.account_id = a.id where a.channel = any(${channels()})`;
const withNet = (n: Omit<Num, 'net'>): Num => ({ ...n, net: netFor(n.channel)! });
/** net: только номера этой сети. */
export const allNumbers = async (db: Db, net?: Net): Promise<Num[]> => (await db<Omit<Num, 'net'>[]>`${numbers(db)} and a.archived_at is null ${net ? db`and a.channel = ${net.channel}` : db``} order by a.created_at`).map(withNet);
export const findNumber = async (db: Db, id: string): Promise<Num | null> => { const [n] = await db<Omit<Num, 'net'>[]>`${numbers(db)} and a.id = ${id}`; return n ? withNet(n) : null; };

/** Экран обновит страницу «Каналы». Данных в теме нет. */
export const numbersChanged = (db: Db) => emit(db, 'push', { userIds: 'all', topic: 'messengers' });
export const bridgeWorks = async (net: Net): Promise<boolean> => beats(await pulseOf(net.id));

// ——— Словами ———

/** Чего ждёт сообщение, коротко: «уйдёт само» рядом пишет экран. Это видит сотрудник: в настройки ему не попасть, а администратор уведомление уже получил. */
export async function holds(db: Db, net: Net, accountId: string): Promise<true | string> {
  const n = await findNumber(db, accountId);
  if (!n || n.state === 'new' || !n.own) return net.words.empty();
  if (!(await bridgeWorks(net))) return tr('Программа моста не работает');
  return n.state === 'on' ? (ahead(n.quiet_until) && net.words.quiet?.why(n.quiet_until)) || true : n.state === 'wait' ? net.words.waits() : told(DOWN(n.name));
}
/** Срок, о котором просил сервис, ещё идёт. */
export const ahead = (at: Date | null): at is Date => !!at && at > new Date();
/** Когда, похоже, потерялось первое сообщение нового человека. null: всё дошло. */
export const missedIn = (n: Pick<Num, 'requests'>): string | null => n.requests.lost?.at(-1) ?? null;
/** Аккаунт работает, но сервис просил подождать или не писать незнакомым. Короткие паузы не показываем: они пройдут раньше, чем их прочтут. */
function askedTo(n: Num): string | null {
  const { quiet, cold } = n.net.words;
  const lost = missedIn(n);
  const list = [lost && n.net.words.requests?.card(new Date(lost)), ahead(n.quiet_until) && n.quiet_until.getTime() > Date.now() + 60_000 && quiet?.card(n.quiet_until), ahead(n.cold_until) && cold?.card(n.cold_until)];
  return list.filter(Boolean).join('. ') || null;
}
/** Почему номер не работает, хотя сам он в порядке: дело в программе моста или в сервере. */
function downWhy(net: Net): string {
  const off = bridgesOff();
  if (off) return off.text;
  // Базу перенесли на другой сервер: номер в ней есть, а программы и ключей номера нет.
  return bridgesFile()?.nets[net.id] ? (net.words.stands?.() ?? tr('Программа моста не работает. Сообщения клиентов придут, когда она запустится, а ответы ждут')) : net.words.absent();
}
/** own: то, что открывает номер или относится к начатому входу. Это видит только тот, кто его начал. */
function loginView(l: Login, net: Net, own?: { qr?: string }): LoginView {
  const asks = l.step === 'form' || l.step === 'wait';
  return {
    step: l.step, by: l.by, startedAt: l.startedAt, ...(l.n ? { n: l.n, of: l.of } : {}), ...(l.until ? { until: l.until } : {}), ...(l.why ? { why: told(l.why) } : {}), ...(l.fix ? { fix: l.fix } : {}), ...(l.retry ? { retry: l.retry } : {}), ...(own?.qr ? { qr: own.qr } : {}),
    ...(asks || l.step === 'sending' ? { ends: new Date(Date.parse(l.startedAt) + net.loginLife).toISOString() } : {}),
    ...(own && asks && l.at ? { key: l.at.key } : {}),
    ...(own && l.step === 'form' && l.form ? { form: {
      title: told(l.form.title), ...(l.form.text ? { text: told(l.form.text) } : {}), ...(l.form.wrong ? { wrong: told(l.form.wrong) } : {}), ...(l.form.back ? { back: true } : {}),
      fields: l.form.fields.map((f) => ({ id: f.id, kind: f.kind, name: told(f.name), ...(f.hint ? { hint: told(f.hint) } : {}), ...(f.fits ? { fits: f.fits, odd: told(f.odd!) } : {}), ...(f.options ? { options: f.options.map((o) => ({ id: o.id, name: told(o.name), ...(o.theirs ? { theirs: true as const } : {}) })) } : {}), ...(f.src ? { src: f.src } : {}), ...(f.sound ? { sound: f.sound } : {}) })),
    } } : {}),
    ...(own && l.step === 'wait' && l.wait ? { wait: { text: told(l.wait.text), ...(l.wait.code ? { code: l.wait.code } : {}), ...(l.wait.back ? { back: true } : {}) } } : {}),
  };
}
export function viewOf(n: Num, works: boolean, personal: number, own?: { qr?: string }): NumberView {
  const down = !!n.own && n.state !== 'new' && !works;
  return {
    id: n.id, channel: n.channel, net: n.net.id, phone: n.phone && `+${n.phone}`, ...(n.title ? { name: n.title } : {}), ...(n.nick ? { nick: n.nick } : {}),
    state: down ? (bridgesOff()?.id === 'closed' ? 'shut' : 'down') : n.state, since: n.since?.toISOString() ?? null,
    why: down ? downWhy(n.net) : (n.net.words.why(n.state, n.error) ?? (n.state === 'on' ? askedTo(n) : null)), ...(ahead(n.cold_until) && n.state !== 'new' ? { cold: minuteUp(n.cold_until).toISOString() } : {}), ...(!down && n.state === 'failed' && codeOf(n.net, n.error)?.outdated ? { outdated: true } : {}),
    ...(ahead(n.rest_until) && n.state !== 'on' && n.state !== 'wait' ? { rest: minuteUp(n.rest_until).toISOString() } : {}), ...(n.net.requests ? { missed: missedIn(n) } : {}),
    login: n.login && loginView(n.login, n.net, own),
    agreed: n.agreed_at && n.agreed_version !== null ? { at: n.agreed_at.toISOString(), by: n.agreed_by ?? '', version: n.agreed_version } : null,
    rules: numberRules(n.data), personal,
  };
}

// ——— Что сказал мост ———

/** Сколько держится ограничение, о котором мост не знает. Потом пробуем снова: окажется, что оно в силе, отказ вернёт его. */
const HELD = 24 * 3_600_000;
export const isHeld = (n: Pick<Num, 'net' | 'error' | 'since'>): boolean => !!codeOf(n.net, n.error)?.holds && !!n.since && n.since.getTime() > Date.now() - HELD;
const codeOf = (net: Net, error: string | null) => (error && Object.hasOwn(net.codes, error) ? net.codes[error] : undefined);
/** Связь дольше этого была прервана: за это время в «Запросах» могло потеряться больше одного сообщения. */
const LONG = 2 * 60_000;
export const stateFrom = (net: Net, event: string, error: string): Num['state'] =>
  codeOf(net, error)?.state ?? (event === 'CONNECTED' || event === 'BACKFILLING' ? 'on' : event === 'CONNECTING' || event === 'TRANSIENT_DISCONNECT' ? 'wait' : event === 'BAD_CREDENTIALS' || event === 'LOGGED_OUT' ? 'out' : 'failed');
/** Записывает состояние. Администраторы и очередь узнают только о переменах. */
export async function setState(sql: Sql, id: string, state: Num['state'], error: string | null): Promise<void> {
  await atomic(sql, async (tx) => {
    const [was] = await tx<{ state: string; error: string | null; since: Date | null }[]>`select state, error, since from messenger_accounts where account_id = ${id} for update`;
    if (!was) return;
    await tx`update messenger_accounts set heard_at = ${new Date()} where account_id = ${id}`;
    if (was.state === state && was.error === error) return;
    await tx`update messenger_accounts set state = ${state}, error = ${error}, since = ${was.state === state ? tx`since` : tx`now()`} where account_id = ${id}`;
    const n = (await findNumber(tx, id))!;
    if (state === 'on') {
      await accountWorks(tx, n);
      if (was.state !== 'on') await wakeQueue(tx, n);
      if (n.net.requests && was.state !== 'on' && (was.since?.getTime() ?? 0) < Date.now() - LONG) await tx`update messenger_accounts set requests = requests || '{"pause": ""}' where account_id = ${id}`;
      const tell = codeOf(n.net, error)?.tell;
      if (tell) await tellAdmins(tx, tell(n.name));
    } else if (state !== 'wait' && state !== 'new') await accountFailed(tx, n, n.net.words.why(n.state, n.error)!);
    await accountsChanged(tx);
    await numbersChanged(tx);
  });
}
/** Сервис просит подождать весь аккаунт: до срока не уходит ничего, даже поиск людей, см. holds. worse: столько, если прошлая такая пауза кончилась недавно. Возвращает, до какого времени. */
export async function pauseAll(sql: Sql, n: Num, quiet: number, worse = quiet): Promise<Date> {
  return atomic(sql, async (tx) => {
    const [was] = await tx<{ on: boolean; again: boolean }[]>`select coalesce(quiet_until > now(), false) as on, coalesce(quiet_until between now() - interval '1 hour' and now(), false) as again from messenger_accounts where account_id = ${n.id} for update`;
    const [now] = await tx<{ until: Date }[]>`update messenger_accounts set quiet_until = greatest(quiet_until, now() + make_interval(secs => ${(was?.again ? worse : quiet) + 1})) where account_id = ${n.id} returning quiet_until as until`;
    const { tell } = n.net.words.quiet ?? {};
    if (tell && !was?.on) await tellAdmins(tx, tell(n.name));
    await numbersChanged(tx);
    return now.until;
  });
}
/** Код причины от моста: всё остальное в нём может оказаться чужими словами. */
const codeIn = (x: unknown): string => (typeof x === 'string' && /^[a-z][\w-]{1,60}$/i.test(x) ? x : x ? 'unknown' : '');
/** Мост рассказал о связи одного номера. */
export async function takeState(sql: Sql, net: Net, door: BridgeDoor, x: Wire): Promise<void> {
  const [user, own] = [String(x.user_id ?? ''), String(x.remote_id ?? '')];
  // О себе самом мост тоже рассказывает: жив ли он, знаем по другому признаку.
  if (!user || !own) return;
  const id = accountOf(user);
  const found = id ? await findNumber(sql, id) : null;
  const n = found?.net === net ? found : null;
  const event = String(x.state_event ?? '');
  // Номер, которого в мосте быть не должно: CRM восстановили из старой копии, из номера выходили, пока мост стоял, или вошли не тем и вход уже бросили. Его переписку брать нельзя.
  const whole = !n || n.archived_at || n.state === 'new';
  // Ответа на вход не дождались, а аккаунт всё-таки вошёл: его доведёт до конца loginTick. Выгнать его значило бы войти второй раз подряд.
  if (n && !n.archived_at && isLate(net, n.login) && (whole || own !== n.own)) return;
  if (!isGoing(n?.login) && (whole || own !== n.own)) {
    if (event !== 'LOGGED_OUT') void manage(door, 'POST', `/logout/${whole ? 'all' : encodeURIComponent(own)}`, user, { wait: 40_000 }).catch((e) => grumble(net, tr('лишний номер не вышел'), e));
    return;
  }
  // Сюда прямо сейчас входят, или номер перешёл в другое подключение: прежний рассказ ничего не меняет.
  if (whole || own !== n.own || x.reason === 'LOGIN_OVERRIDDEN_ANOTHER_USER') return;
  // О заморозке аккаунта мы знаем из отказа сервиса, а мост считает, что всё в порядке.
  if (event === 'CONNECTED' && isHeld(n)) return void (await sql`update messenger_accounts set heard_at = ${new Date()} where account_id = ${n.id}`);
  await setState(sql, n.id, stateFrom(net, event, codeIn(x.error)), codeIn(x.error) || null);
}
/** Вход этого номера в ответе моста whoami. */
export const ownIn = (r: Wire, own: string): Wire | undefined => ((r.logins ?? []) as Wire[]).find((l) => String(l.id) === own);
/** Имя, @имя и телефон аккаунта могли смениться в самом сервисе. */
async function takeSelf(sql: Sql, n: Num, mine: Wire): Promise<void> {
  const now = n.net.self?.(mine);
  if (!now || (now.phone === n.phone && now.nick === n.nick && now.name === n.title)) return;
  await sql`update messenger_accounts set phone = ${now.phone}, nick = ${now.nick}, name = ${now.name} where account_id = ${n.id}`;
  await numbersChanged(sql);
  // @имя узнали уже после входа, и только теперь видно, что аккаунт подключён и официально.
  const twice = !n.nick && now.nick ? await n.net.taken?.(sql, n.own, now.nick) : null;
  if (twice) await tellAdmins(sql, twice);
}
/** Аккаунты подключения, в которое ещё не вошли: takeState решит, довести вход до конца или вывести. */
async function dropStrays(sql: Sql, net: Net, door: BridgeDoor, id: string): Promise<void> {
  const r = await manage(door, 'GET', '/whoami', userOf(id), { wait: 3000 }).catch(() => null);
  for (const l of (r?.logins ?? []) as Wire[]) if (l.state?.state_event) await takeState(sql, net, door, { ...l.state, user_id: userOf(id), remote_id: l.id });
}
/** О связи мост рассказывает сам, но рассказ мог прийти, пока CRM стояла. Поэтому изредка спрашиваем. О вышедших тоже: мост мог об этом и не узнать. */
export async function askStates(sql: Sql, net: Net, door: BridgeDoor): Promise<void> {
  for (const n of await allNumbers(sql, net)) {
    const began = Date.parse(n.login?.startedAt ?? '');
    if (isGoing(n.login)) continue;
    // Вход остановили или он не вышел, а прошлый мог удаться: о таком аккаунте CRM не знает, и жить в мосте он не должен.
    if (!n.own) { if (net.reask && began > Date.now() - 2 * net.loginLife) await dropStrays(sql, net, door, n.id); continue; }
    const r = await manage(door, 'GET', '/whoami', userOf(n.id), { wait: 3000 }).catch(() => null);
    if (!r) return;
    const mine = ownIn(r, n.own);
    if (!mine) { if (n.state !== 'new') await setState(sql, n.id, 'out', `${net.id}-not-logged-in`); continue; }
    if (mine.state?.state_event || n.state === 'new') await takeState(sql, net, door, { ...mine.state, user_id: userOf(n.id), remote_id: n.own });
    if (n.state !== 'new') await takeSelf(sql, n, mine);
  }
}
/** Связь обычно возвращается за секунды. Не вернулась за четверть часа: об этом должен узнать человек. */
export async function watchWaits(sql: Sql, net?: Net): Promise<void> {
  for (const n of await allNumbers(sql, net)) if (n.state === 'wait' && n.status !== 'error' && n.since && n.since.getTime() < Date.now() - 15 * 60_000) await accountFailed(sql, n, n.net.words.slow());
}

// ——— Службе ———

/** На связи только те, о ком сказал мост, который работает сейчас: после его перезапуска прежнее «на связи» уже ничего не значит. */
export async function countNumbers(db: Db, net: Net): Promise<{ all: number; online: number }> {
  const pulse = await pulseOf(net.id);
  const since = beats(pulse) ? new Date(pulse.startedAt) : null;
  const [n] = await db<{ all: number; online: number }[]>`select count(*)::int as all, count(*) filter (where m.state = 'on' and m.heard_at >= ${since})::int as online from messenger_accounts m join channel_accounts a on a.id = m.account_id where a.archived_at is null and m.net = ${net.id} and m.own <> '' and m.state <> 'new'`;
  return n;
}
/** Что мост не должен брать даже после переустановки, и сколько номеров должно вернуться на связь после его обновления. */
export async function tellNeeds(sql: Sql, net: Net): Promise<void> {
  if (!(await doorOf(net.id))) return;
  const deny = await sql<{ chat: string; receiver: string }[]>`select s.chat, m.own as receiver from messenger_skip s join messenger_accounts m on m.account_id = s.account_id join channel_accounts a on a.id = m.account_id where s.chat <> '' and m.net = ${net.id} and m.own <> '' and a.archived_at is null order by s.created_at`;
  const { all, online } = await countNumbers(sql, net);
  await tellBridge(net.id, { at: new Date().toISOString(), deny: [...deny], numbers: all, online }).catch((e) => grumble(net, tr('запреты не записались'), e));
}
