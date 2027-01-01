// Вход номера по QR и выход. Ведёт вход тот процесс, который держит сокет, а шаги хранит база: экран может спросить любой другой.
// Вход кодом по номеру не сделан намеренно: мост называет себя в нём чужим браузером.
import { setTimeout as sleep } from 'node:timers/promises';
import { phrase, tr, type Phrase } from '@crm/shared/i18n';
import type { LoginStep } from '@crm/shared/messengers';
import type { BridgeDoor } from '@crm/shared/upgrade/bridges';
import { accountsChanged, accountWorks, isClosed, sameDoor, takeOver, wakeQueue, type Account } from '../../core/accounts.ts';
import type { Sql } from '../../db.ts';
import { doorOf, pulseOf } from '../bridges/state.ts';
import { atomic } from '../engine/run.ts';
import { BridgeError, isReady, manage } from './bridge.ts';
import { CHANNEL, grumble, NET, tail, userOf, type Wire } from './kit.ts';
import { findNumber, GOING, numbersChanged, tellNeeds, type Login } from './numbers.ts';
import { chatsOut, teach } from './skip.ts';

/** Первый код живёт минуту, остальные пять по 20 секунд: так задано в самом мосте. */
const LIVES = [60_000, 20_000, 20_000, 20_000, 20_000, 20_000];
/** Забытый вход: окно закрыли, а процесс сменился. */
const STALE = 10 * 60_000;
/** Коды кончились, а телефон не пришёл. До 0.2612.0 мост называл это другим словом, FI.MAU.WHATSAPP.LOGIN_TIMEOUT. */
const TIMED_OUT = /\.LOGIN_TIME(D_)?OUT$/;

const running = new Map<string, { startedAt: string; stop: AbortController }>();

/** Следующий шаг. false: вход уже остановили или начали заново, продолжать нечего. */
async function step(sql: Sql, id: string, startedAt: string, x: Partial<Login> & { step: LoginStep }): Promise<boolean> {
  return atomic(sql, async (tx) => {
    const [m] = await tx<{ login: Login | null }[]>`select login from messenger_accounts where account_id = ${id} for update`;
    if (m?.login?.startedAt !== startedAt || !GOING.includes(m.login.step)) return false;
    // Прежний код с этого шага уже не нужен.
    const login: Login = { by: m.login.by, startedAt, ...x };
    await tx`update messenger_accounts set login = ${tx.json(login as never)} where account_id = ${id}`;
    await numbersChanged(tx);
    return true;
  });
}

async function run(sql: Sql, door: BridgeDoor, id: string, startedAt: string, signal: AbortSignal): Promise<void> {
  const user = userOf(id);
  const ask = (path: string, wait: number) => manage(door, 'POST', path, user, { body: {}, wait, signal });
  let at = '';
  try {
    let x = await ask('/login/start/qr', 45_000);
    at = String(x.login_id ?? '');
    let until = 0;
    for (let n = 1; ; n++) {
      if (x.type === 'complete') {
        at = '';
        return await finish(sql, door, id, startedAt, String(x.complete?.user_login_id ?? '').replace(/\D/g, ''));
      }
      const show = x.display_and_wait as Wire | undefined;
      if (x.type !== 'display_and_wait' || show?.type !== 'qr') {
        // Аккаунт просит ключ доступа, привязанный к сайту сервиса: со своей страницы его не дать.
        await step(sql, id, startedAt, { step: 'passkey' });
        return;
      }
      // Сервис сменил код раньше срока: по счёту он тот же, и срок у него прежний.
      if (Date.now() < until - 1500) n--;
      else until = Date.now() + (LIVES[n - 1] ?? 20_000);
      if (!(await step(sql, id, startedAt, { step: 'qr', n, of: LIVES.length, until: new Date(until).toISOString(), data: String(show.data) }))) return;
      x = await ask(`/login/step/${encodeURIComponent(at)}/${encodeURIComponent(String(x.step_id))}/display_and_wait`, 240_000);
    }
  } catch (e) {
    if (signal.aborted) return;
    const code = e instanceof BridgeError ? e.code : '';
    if (!code) grumble(tr('вход не закончился'), e);
    const late = TIMED_OUT.test(code);
    if (late) at = '';
    await step(sql, id, startedAt, late ? { step: 'expired' } : { step: 'failed', why: e instanceof BridgeError && !e.status ? phrase('Программа моста не ответила. Подождите минуту и покажите код ещё раз') : phrase('WhatsApp не дал войти. Проверьте, что телефон в сети и в «Связанных устройствах» есть место, и покажите код ещё раз. Код причины: {code}', { code: code || '-' }) });
  } finally {
    // Остановленный код перестаёт действовать и на мосте.
    if (at) await manage(door, 'POST', `/login/cancel/${encodeURIComponent(at)}`, user).catch(() => {});
  }
}

/** Вошли. Номер записывается вместе со всем, что от него зависит: пока он не записан, мост ждёт с первыми чатами. */
async function finish(sql: Sql, door: BridgeDoor, id: string, startedAt: string, phone: string): Promise<void> {
  const leave = (what = phone) => manage(door, 'POST', `/logout/${what || 'all'}`, userOf(id), { wait: 40_000 }).catch((e) => grumble(tr('лишний номер не вышел'), e));
  const end = await atomic(sql, async (tx): Promise<'on' | 'other' | 'gone'> => {
    // Один и тот же номер могут подключать сразу в двух местах.
    await tx`select pg_advisory_xact_lock(hashtextextended(${`messengers:${phone}`}, 1010))`;
    await tx`select 1 from messenger_accounts where account_id = ${id} for update`;
    const n = await findNumber(tx, id);
    if (!phone || !n || n.archived_at || n.login?.startedAt !== startedAt || !GOING.includes(n.login.step)) return 'gone';
    const close = (x: Partial<Login> & { step: LoginStep }) => tx.json({ by: n.login!.by, startedAt, ...x } as never);
    if (n.phone && n.phone !== phone) {
      const why: Phrase = phrase('В этом подключении раньше был другой номер: он заканчивается на {old}, а вошли с номера на {now}. Войдите с прежнего номера, а этот подключите отдельно', { old: tail(`+${n.phone}`), now: tail(`+${phone}`) });
      await tx`update messenger_accounts set login = ${close({ step: 'other', why })} where account_id = ${id}`;
      await numbersChanged(tx);
      return 'other';
    }
    const moved: Phrase[] = [];
    const twins = await tx<Account[]>`select a.* from channel_accounts a join messenger_accounts m on m.account_id = a.id where a.channel = ${CHANNEL} and m.net = ${NET} and m.phone = ${phone} and a.id <> ${id} order by a.created_at for update of a`;
    const [mine] = await tx<Account[]>`select * from channel_accounts where id = ${id} for update`;
    for (const twin of twins) {
      // Тот же номер уже был здесь под другим подключением: переписка переходит сюда, и клиенты остаются в своих диалогах.
      if (!twin.archived_at) await tx`update channel_accounts set archived_at = now(), status = 'new', error = null, checked_at = null, paused_at = null, paused_why = null where id = ${twin.id}`;
      await tx`update messenger_accounts set phone = '', state = 'new', error = null, login = null where account_id = ${twin.id}`;
      await tx`update messenger_rooms set account_id = ${id} where account_id = ${twin.id}`;
      await tx`update messenger_skip s set account_id = ${id} where account_id = ${twin.id} and not exists (select 1 from messenger_skip x where x.account_id = ${id} and ((x.chat <> '' and x.chat = s.chat) or (x.phone <> '' and x.phone = s.phone)))`;
      await wakeQueue(tx, twin);
      await takeOver(tx, mine, { ...twin, archived_at: new Date() });
      // Кому теперь открыта переписка, говорим прямо: прежние права сильнее тех, что выбрали в мастере.
      const who = isClosed(twin) ? (sameDoor(twin, mine) ? phrase('Открыта она тем же, кому и раньше') : phrase('Открыта она по-прежнему тем, кому была открыта раньше, а не тем, кого вы выбрали сейчас. Поменять это можно кнопкой «Изменить» на карточке номера'))
        : isClosed(mine) ? phrase('Раньше её видели все, у кого есть «Входящие», а теперь только те, кого вы выбрали') : phrase('Открыта она, как и раньше, всем, у кого есть «Входящие»');
      moved.push(phrase('Этот номер уже был здесь под названием «{name}». Его переписка теперь в этом подключении. {who}', { name: twin.name, who }));
    }
    await tx`update messenger_accounts set phone = ${phone}, state = 'on', error = null, since = now(), heard_at = ${new Date()}, login = ${close({ step: 'done', ...(moved.length ? { why: moved.at(-1) } : {}) })} where account_id = ${id}`;
    await accountWorks(tx, mine);
    await wakeQueue(tx, mine);
    await accountsChanged(tx);
    await numbersChanged(tx);
    return 'on';
  });
  // Вошли, пока человек нажимал «Остановить», или не тем номером: мост его держать не должен.
  if (end !== 'on') return void (await leave());
  await teach(door, 'deny', await chatsOut(sql, id), phone);
  await tellNeeds(sql);
}

/** Раз в секунду у того, кто держит сокет: новые входы начинает, остановленные бросает. */
export async function loginTick(sql: Sql, door: BridgeDoor): Promise<void> {
  const list = await sql<{ id: string; login: Login }[]>`select account_id as id, login from messenger_accounts where login ->> 'step' = any(${GOING})`;
  for (const [id, r] of running) if (!list.some((x) => x.id === id && x.login.startedAt === r.startedAt)) r.stop.abort();
  for (const { id, login } of list) {
    if (running.has(id)) continue;
    // Вход вёл процесс, которого уже нет, и ответ моста получить некому. Код могли успеть снять: на экране «коды кончились», и номера в мосте быть не должно.
    if (login.step !== 'starting' || Date.parse(login.startedAt) < Date.now() - STALE) {
      if (await step(sql, id, login.startedAt, { step: 'expired' })) await manage(door, 'POST', '/logout/all', userOf(id), { wait: 40_000 }).catch((e) => grumble(tr('лишний номер не вышел'), e));
      continue;
    }
    const stop = new AbortController();
    running.set(id, { startedAt: login.startedAt, stop });
    void run(sql, door, id, login.startedAt, stop.signal).catch((e) => grumble(tr('вход не закончился'), e)).finally(() => running.delete(id));
  }
}
export const stopLogins = (): void => { for (const r of running.values()) r.stop.abort(); };
/** Ждёт начатые входы: нужно остановке сервера и проверкам. */
export const loginsIdle = async (): Promise<void> => { while (running.size) await sleep(20); };

/**
 * Выход из номера. Мост отвечает «готово», даже если сервис о выходе не узнал: правду видит только присмотр за мостом, и его файл обновляется раз в 15 секунд.
 * false: вышли не до конца или это неизвестно, и человеку нужно посмотреть в телефоне.
 */
export async function leaveNumber(sql: Sql, id: string): Promise<boolean> {
  // Сначала состояние: рассказ моста о выходе не должен напугать администраторов.
  await atomic(sql, async (tx) => {
    await tx`update messenger_accounts set state = 'new', error = null, since = now(), login = null where account_id = ${id}`;
    await numbersChanged(tx);
  });
  const door = await doorOf(NET);
  if (!door || !(await isReady(door))) return false;
  const began = Date.now();
  try {
    await manage(door, 'POST', '/logout/all', userOf(id), { wait: 40_000 });
  } catch (e) {
    grumble(tr('номер не вышел'), e);
    return false;
  }
  const answered = Date.now();
  for (; Date.now() < answered + patience.pulse; await sleep(500)) {
    const pulse = await pulseOf(NET);
    if (!pulse || Date.parse(pulse.at) < answered) continue;
    return !pulse.signs.logout || Date.parse(pulse.signs.logout) < began - 1000;
  }
  return false;
}
/** Сколько ждать свежего рассказа присмотра, в миллисекундах. Меняют это только проверки. */
export const patience = { pulse: 20_000 };
