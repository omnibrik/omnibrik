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
  why?: Phrase;
  fix?: 'keys';
  /** Мост признался, что чаты с кодами входа в его настройке не закрыты: мгновение, когда это выяснилось. Пока он тот же, вход не начинаем: второй раз он сказал бы, что всё закрыто. */
  open?: string;
  /** С какого времени связи не было: вошли заново, и об этом перерыве человеку нужно сказать. Мост говорит «на связи» раньше, чем вход закончится, поэтому запоминаем в начале. */
  lost?: string;
}
export const isGoing = (l: Login | null | undefined): l is Login => !!l && LOGIN_GOING.includes(l.step);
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
  agreed_version: number | null;
  agreed_by: string | null;
  agreed_at: Date | null;
}
const numbers = (db: Db) => db`select a.id, a.channel, a.account, a.name, a.data, a.archived_at, a.status, coalesce(m.own, '') as own, coalesce(m.phone, '') as phone, coalesce(m.nick, '') as nick, coalesce(m.name, '') as title, coalesce(m.state, 'new') as state, m.error, m.since, m.login, m.cold_until, m.quiet_until, m.agreed_version, m.agreed_by, m.agreed_at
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
/** Аккаунт работает, но сервис просил подождать или не писать незнакомым. Короткие паузы не показываем: они пройдут раньше, чем их прочтут. */
function askedTo(n: Num): string | null {
  const { quiet, cold } = n.net.words;
  const list = [ahead(n.quiet_until) && n.quiet_until.getTime() > Date.now() + 60_000 && quiet?.card(n.quiet_until), ahead(n.cold_until) && cold?.card(n.cold_until)];
  return list.filter(Boolean).join('. ') || null;
}
/** Почему номер не работает, хотя сам он в порядке: дело в программе моста или в сервере. */
function downWhy(net: Net): string {
  const off = bridgesOff();
  if (off) return off.text;
  // Базу перенесли на другой сервер: номер в ней есть, а программы и ключей номера нет.
  return bridgesFile()?.nets[net.id] ? tr('Программа моста не работает. Сообщения клиентов придут, когда она запустится, а ответы ждут') : net.words.absent();
}
/** own: то, что открывает номер или относится к начатому входу. Это видит только тот, кто его начал. */
function loginView(l: Login, net: Net, own?: { qr?: string }): LoginView {
  const asks = l.step === 'form' || l.step === 'wait';
  return {
    step: l.step, by: l.by, startedAt: l.startedAt, ...(l.n ? { n: l.n, of: l.of } : {}), ...(l.until ? { until: l.until } : {}), ...(l.why ? { why: told(l.why) } : {}), ...(l.fix ? { fix: l.fix } : {}), ...(own?.qr ? { qr: own.qr } : {}),
    ...(asks || l.step === 'sending' ? { ends: new Date(Date.parse(l.startedAt) + net.loginLife).toISOString() } : {}),
    ...(own && asks && l.at ? { key: l.at.key } : {}),
    ...(own && l.step === 'form' && l.form ? { form: {
      title: told(l.form.title), ...(l.form.text ? { text: told(l.form.text) } : {}), ...(l.form.wrong ? { wrong: told(l.form.wrong) } : {}), ...(l.form.back ? { back: true } : {}),
      fields: l.form.fields.map((f) => ({ id: f.id, kind: f.kind, name: told(f.name), ...(f.hint ? { hint: told(f.hint) } : {}), ...(f.options ? { options: f.options.map((o) => ({ id: o.id, name: told(o.name) })) } : {}) })),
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
const stateFrom = (net: Net, event: string, error: string): Num['state'] =>
  codeOf(net, error)?.state ?? (event === 'CONNECTED' || event === 'BACKFILLING' ? 'on' : event === 'CONNECTING' || event === 'TRANSIENT_DISCONNECT' ? 'wait' : event === 'BAD_CREDENTIALS' || event === 'LOGGED_OUT' ? 'out' : 'failed');
/** Записывает состояние. Администраторы и очередь узнают только о переменах. */
export async function setState(sql: Sql, id: string, state: Num['state'], error: string | null): Promise<void> {
  await atomic(sql, async (tx) => {
    const [was] = await tx<{ state: string; error: string | null }[]>`select state, error from messenger_accounts where account_id = ${id} for update`;
    if (!was) return;
    await tx`update messenger_accounts set heard_at = ${new Date()} where account_id = ${id}`;
    if (was.state === state && was.error === error) return;
    await tx`update messenger_accounts set state = ${state}, error = ${error}, since = ${was.state === state ? tx`since` : tx`now()`} where account_id = ${id}`;
    const n = (await findNumber(tx, id))!;
    if (state === 'on') {
      await accountWorks(tx, n);
      if (was.state !== 'on') await wakeQueue(tx, n);
      const tell = codeOf(n.net, error)?.tell;
      if (tell) await tellAdmins(tx, tell(n.name));
    } else if (state !== 'wait' && state !== 'new') await accountFailed(tx, n, n.net.words.why(n.state, n.error)!);
    await accountsChanged(tx);
    await numbersChanged(tx);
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
}
/** О связи мост рассказывает сам, но рассказ мог прийти, пока CRM стояла. Поэтому изредка спрашиваем. О вышедших тоже: мост мог об этом и не узнать. */
export async function askStates(sql: Sql, net: Net, door: BridgeDoor): Promise<void> {
  for (const n of await allNumbers(sql, net)) {
    if (!n.own || isGoing(n.login)) continue;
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
