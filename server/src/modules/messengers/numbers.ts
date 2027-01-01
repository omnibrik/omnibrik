// Состояние номеров: что о связи сказал мост, что об этом сказать человеку, кому сообщить и что знает о номерах служба.
import { phrase, told, tr, type Phrase } from '@crm/shared/i18n';
import { numberRules, type LoginStep, type NumberState, type NumberView } from '@crm/shared/messengers';
import { beats, type BridgeDoor } from '@crm/shared/upgrade/bridges';
import { accountFailed, accountsChanged, accountWorks, tellAdmins, wakeQueue } from '../../core/accounts.ts';
import { DOWN } from '../../core/channels.ts';
import { emit } from '../../core/events.ts';
import type { Db, Sql } from '../../db.ts';
import { bridgesFile, bridgesOff, doorOf, pulseOf, tellBridge } from '../bridges/state.ts';
import { atomic } from '../engine/run.ts';
import { manage } from './bridge.ts';
import { accountOf, CHANNEL, grumble, NET, userOf, type Wire } from './kit.ts';

/** Вход, который идёт. Строка кода открывает весь номер: она живёт только здесь и только до следующего шага. */
export interface Login {
  step: LoginStep;
  by: string;
  startedAt: string;
  n?: number;
  of?: number;
  until?: string;
  data?: string;
  why?: Phrase;
}
export const GOING: LoginStep[] = ['starting', 'qr'];
export interface Num {
  /** channel_accounts.id */
  id: string;
  account: string;
  name: string;
  data: Record<string, string>;
  archived_at: Date | null;
  status: string;
  /** Цифрами. Пусто: ещё не входили. */
  phone: string;
  state: Exclude<NumberState, 'down' | 'shut'>;
  error: string | null;
  since: Date | null;
  login: Login | null;
  agreed_version: number | null;
  agreed_by: string | null;
  agreed_at: Date | null;
}
const numbers = (db: Db) => db`select a.id, a.account, a.name, a.data, a.archived_at, a.status, coalesce(m.phone, '') as phone, coalesce(m.state, 'new') as state, m.error, m.since, m.login, m.agreed_version, m.agreed_by, m.agreed_at
  from channel_accounts a left join messenger_accounts m on m.account_id = a.id where a.channel = ${CHANNEL}`;
export const allNumbers = (db: Db) => db<Num[]>`${numbers(db)} and a.archived_at is null order by a.created_at`;
export const findNumber = async (db: Db, id: string): Promise<Num | null> => (await db<Num[]>`${numbers(db)} and a.id = ${id}`)[0] ?? null;

/** Экран обновит страницу «Каналы». Данных в теме нет. */
export const numbersChanged = (db: Db) => emit(db, 'push', { userIds: 'all', topic: 'messengers' });
export const bridgeWorks = async (): Promise<boolean> => beats(await pulseOf(NET));

// ——— Словами ———

/** Телефон две недели не был в сети: сервис отключит всё, что с ним связано. Мост предупреждает за двое суток. */
const ASLEEP = 'wa-phone-offline';
const OUTDATED = 'wa-client-outdated';
/** Почему номер не работает и что делать. Это видит администратор. */
export function whyOf(n: Pick<Num, 'state' | 'error'>): string | null {
  switch (n.state) {
    case 'on': return n.error === ASLEEP ? tr('Телефон с этим номером давно не был в сети. Включите его и откройте на нём WhatsApp, иначе через несколько дней CRM отключится') : null;
    case 'wait': return tr('Связь с WhatsApp пропала и восстанавливается сама. Сообщения ждут и не потеряются');
    case 'out': return tr('Номер вышел: CRM убрали из «Связанных устройств» на телефоне или WhatsApp закрыл доступ. Откройте WhatsApp на телефоне, проверьте, что номер работает, и войдите заново');
    case 'limited': return tr('WhatsApp ограничил этот номер. Посмотрите в приложении на телефоне, надолго ли, и до конца срока не пишите через CRM');
    case 'failed':
      if (n.error === OUTDATED) return tr('Программа моста устарела, и WhatsApp её больше не принимает. Обновите её на странице «Каналы», а если новой версии там ещё нет, отвечайте пока с телефона');
      if (n.error === 'wa-stream-replaced') return tr('Этот же вход работает ещё где-то, например во второй копии CRM. Отключите его там и войдите заново');
      return tr('Мост не может соединиться с WhatsApp. Проверьте, что телефон в сети, и войдите заново. Код: {code}', { code: n.error ?? '-' });
    default: return null;
  }
}
/** Чего ждёт сообщение, коротко: «уйдёт само» рядом пишет экран. Это видит сотрудник: в настройки ему не попасть, а администратор уведомление уже получил. */
export async function holds(db: Db, accountId: string): Promise<true | string> {
  const n = await findNumber(db, accountId);
  if (!n || n.state === 'new' || !n.phone) return tr('Номер ещё не подключён');
  if (!(await bridgeWorks())) return tr('Программа моста не работает');
  return n.state === 'on' ? true : n.state === 'wait' ? tr('Связь с номером восстанавливается') : told(DOWN(n.name));
}
/** Почему номер не работает, хотя сам он в порядке: дело в программе моста или в сервере. */
function downWhy(): string {
  const off = bridgesOff();
  if (off) return off.text;
  // Базу перенесли на другой сервер: номер в ней есть, а программы и ключей номера нет.
  return bridgesFile()?.nets[NET] ? tr('Программа моста не работает. Сообщения клиентов придут, когда она запустится, а ответы ждут') : tr('Программа моста на этом сервере не стоит. Поставьте её ниже и войдите в номер заново. Сообщения, которые пришли раньше, смотрите в телефоне');
}
export function viewOf(n: Num, works: boolean, personal: number, qr?: string): NumberView {
  const down = !!n.phone && n.state !== 'new' && !works;
  const l = n.login;
  return {
    id: n.id, channel: CHANNEL, phone: n.phone && `+${n.phone}`, state: down ? (bridgesOff()?.id === 'closed' ? 'shut' : 'down') : n.state, since: n.since?.toISOString() ?? null,
    why: down ? downWhy() : whyOf(n), ...(!down && n.state === 'failed' && n.error === OUTDATED ? { outdated: true } : {}),
    login: l && { step: l.step, by: l.by, startedAt: l.startedAt, ...(l.n ? { n: l.n, of: l.of } : {}), ...(l.until ? { until: l.until } : {}), ...(l.why ? { why: told(l.why) } : {}), ...(qr ? { qr } : {}) },
    agreed: n.agreed_at && n.agreed_version !== null ? { at: n.agreed_at.toISOString(), by: n.agreed_by ?? '', version: n.agreed_version } : null,
    rules: numberRules(n.data), personal,
  };
}

// ——— Что сказал мост ———

const stateFrom = (event: string, error: string): Num['state'] =>
  error === 'wa-temporary-ban' ? 'limited' : error === ASLEEP ? 'on' : error === OUTDATED ? 'failed'
    : event === 'CONNECTED' || event === 'BACKFILLING' ? 'on' : event === 'CONNECTING' || event === 'TRANSIENT_DISCONNECT' ? 'wait' : event === 'BAD_CREDENTIALS' || event === 'LOGGED_OUT' ? 'out' : 'failed';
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
      if (was.state !== 'on') await wakeQueue(tx, { channel: CHANNEL, account: n.account });
      if (error) await tellAdmins(tx, phrase('«{name}»: телефон давно не был в сети. Включите его и откройте на нём WhatsApp, иначе CRM отключится', { name: n.name }));
    } else if (state !== 'wait' && state !== 'new') await accountFailed(tx, n, whyOf(n)!);
    await accountsChanged(tx);
    await numbersChanged(tx);
  });
}
/** Код причины от моста: всё остальное в нём может оказаться чужими словами. */
const codeIn = (x: unknown): string => (typeof x === 'string' && /^[a-z][\w-]{1,60}$/i.test(x) ? x : x ? 'unknown' : '');
/** Мост рассказал о связи одного номера. */
export async function takeState(sql: Sql, door: BridgeDoor, x: Wire): Promise<void> {
  const [user, phone] = [String(x.user_id ?? ''), String(x.remote_id ?? '')];
  // О себе самом мост тоже рассказывает: жив ли он, знаем по другому признаку.
  if (!user || !phone) return;
  const id = accountOf(user);
  const n = id ? await findNumber(sql, id) : null;
  const event = String(x.state_event ?? '');
  const going = !!n?.login && GOING.includes(n.login.step);
  // Номер, которого в мосте быть не должно: CRM восстановили из старой копии, из номера выходили, пока мост стоял, или вошли не тем и вход уже бросили. Его переписку брать нельзя.
  const whole = !n || n.archived_at || n.state === 'new';
  if (!going && (whole || phone !== n.phone)) {
    if (event !== 'LOGGED_OUT') void manage(door, 'POST', `/logout/${whole ? 'all' : encodeURIComponent(phone)}`, user, { wait: 40_000 }).catch((e) => grumble(tr('лишний номер не вышел'), e));
    return;
  }
  // Сюда прямо сейчас входят, или номер перешёл в другое подключение: прежний рассказ ничего не меняет.
  if (whole || phone !== n.phone || x.reason === 'LOGIN_OVERRIDDEN_ANOTHER_USER') return;
  await setState(sql, n.id, stateFrom(event, codeIn(x.error)), codeIn(x.error) || null);
}
/** О связи мост рассказывает сам, но рассказ мог прийти, пока CRM стояла. Поэтому изредка спрашиваем. О вышедших тоже: мост мог об этом и не узнать. */
export async function askStates(sql: Sql, door: BridgeDoor): Promise<void> {
  for (const n of await allNumbers(sql)) {
    if (!n.phone || (n.login && GOING.includes(n.login.step))) continue;
    const r = await manage(door, 'GET', '/whoami', userOf(n.id), { wait: 3000 }).catch(() => null);
    if (!r) return;
    const mine = ((r.logins ?? []) as Wire[]).find((l) => String(l.id) === n.phone);
    if (!mine) { if (n.state !== 'new') await setState(sql, n.id, 'out', 'wa-not-logged-in'); }
    else if (mine.state?.state_event || n.state === 'new') await takeState(sql, door, { ...mine.state, user_id: userOf(n.id), remote_id: n.phone });
  }
}
/** Связь обычно возвращается за секунды. Не вернулась за четверть часа: об этом должен узнать человек. */
export async function watchWaits(sql: Sql): Promise<void> {
  for (const n of await allNumbers(sql)) if (n.state === 'wait' && n.status !== 'error' && n.since && n.since.getTime() < Date.now() - 15 * 60_000) await accountFailed(sql, n, tr('Связь с WhatsApp не возвращается уже больше 15 минут. Проверьте, что сервер и телефон в сети'));
}

// ——— Службе ———

/** На связи только те, о ком сказал мост, который работает сейчас: после его перезапуска прежнее «на связи» уже ничего не значит. */
export async function countNumbers(db: Db): Promise<{ all: number; online: number }> {
  const pulse = await pulseOf(NET);
  const since = beats(pulse) ? new Date(pulse.startedAt) : null;
  const [n] = await db<{ all: number; online: number }[]>`select count(*)::int as all, count(*) filter (where m.state = 'on' and m.heard_at >= ${since})::int as online from messenger_accounts m join channel_accounts a on a.id = m.account_id where a.archived_at is null and m.net = ${NET} and m.phone <> '' and m.state <> 'new'`;
  return n;
}
/** Что мост не должен брать даже после переустановки, и сколько номеров должно вернуться на связь после его обновления. */
export async function tellNeeds(sql: Sql): Promise<void> {
  if (!(await doorOf(NET))) return;
  const deny = await sql<{ chat: string; receiver: string }[]>`select s.chat, m.phone as receiver from messenger_skip s join messenger_accounts m on m.account_id = s.account_id join channel_accounts a on a.id = m.account_id where s.chat <> '' and m.phone <> '' and a.archived_at is null order by s.created_at`;
  const { all, online } = await countNumbers(sql);
  await tellBridge(NET, { at: new Date().toISOString(), deny: [...deny], numbers: all, online }).catch((e) => grumble(tr('запреты не записались'), e));
}
