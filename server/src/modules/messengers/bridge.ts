// Запросы к мосту: события от CRM, вход, выход, готовность. Мост слушает свой сокет, наружу ничего не открыто.
import { randomBytes } from 'node:crypto';
import { request } from 'node:http';
import type { BridgeDoor } from '@crm/shared/upgrade/bridges';
import { ADMIN, ADMIN_ROOM, type Wire } from './kit.ts';

export class BridgeError extends Error {
  /** 0: ответа не было. */
  readonly status: number;
  readonly code: string;
  /** Через сколько секунд мост просит повторить. 0: срока он не назвал. */
  readonly after: number;
  constructor(status: number, code: string, after = 0) {
    super(code);
    this.status = status;
    this.code = code;
    this.after = after;
  }
}
interface Ask {
  body?: unknown;
  query?: Record<string, string>;
  /** Миллисекунд. */
  wait?: number;
  signal?: AbortSignal;
}
const ask = (door: BridgeDoor, token: string, method: string, path: string, o: Ask = {}): Promise<Wire> => new Promise((done, fail) => {
  const body = o.body === undefined ? null : Buffer.from(JSON.stringify(o.body));
  const q = request({
    // Мост могли перезапустить: прежнее соединение оборвалось бы на первом же запросе.
    socketPath: door.bridge, agent: false, method, path, signal: o.signal, timeout: o.wait ?? 15_000,
    headers: { host: 'bridge', authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json', 'content-length': body.length } : {}) },
  }, (r) => {
    const parts: Buffer[] = [];
    r.on('data', (x: Buffer) => parts.push(x));
    r.on('error', () => fail(new BridgeError(0, 'NO_ANSWER')));
    r.on('end', () => {
      let answer: Wire = {};
      try { answer = JSON.parse(Buffer.concat(parts).toString() || '{}') as Wire; } catch { /* не JSON: хватит и кода */ }
      if ((r.statusCode ?? 0) < 300) done(answer);
      else fail(new BridgeError(r.statusCode ?? 0, String(answer.errcode ?? 'M_UNKNOWN'), Math.ceil(Math.max(0, Number(answer.retry_after_ms) || 0) / 1000)));
    });
  });
  q.on('timeout', () => q.destroy(new BridgeError(0, 'TIMEOUT')));
  q.on('error', (e) => fail(e instanceof BridgeError ? e : new BridgeError(0, (e as NodeJS.ErrnoException).code ?? 'NO_BRIDGE')));
  q.end(body);
});

export const isReady = (door: BridgeDoor): Promise<boolean> => ask(door, door.hsToken, 'GET', '/_matrix/mau/ready', { wait: 2000 }).then(() => true, () => false);

/** События мосту. txn: номер посылки. С тем же номером мост второй раз её не разбирает, пока жив. */
export const pushEvents = (door: BridgeDoor, txn: string, events: Wire[], passing?: Wire[]): Promise<Wire> =>
  ask(door, door.hsToken, 'PUT', `/_matrix/app/v1/transactions/${encodeURIComponent(txn)}`, { body: { events, ...(passing ? { ephemeral: passing } : {}) } });

/** Вход, выход, состояние номеров и новый чат. user: чей это номер. */
export const manage = (door: BridgeDoor, method: string, path: string, user: string, o: Ask = {}): Promise<Wire> =>
  ask(door, door.shared, method, `/_matrix/provision/v3${path}?${new URLSearchParams({ user_id: user, ...o.query })}`, o);

/** Кто ждёт ответа бота: у каждого моста своя очередь. Ответ приходит отдельным запросом в служебную комнату, и только тому процессу, который держит сокет. */
interface Waiter {
  about: string;
  go: (text: string) => void;
}
const waiting = new Map<string, Waiter[]>();
/** Бот ответил. Чей это ответ, видно по номеру чата в нём: о командах, ответа на которые никто не ждёт, бот рассказывает тоже. */
export const answered = (door: BridgeDoor, text: string): void => {
  const list = waiting.get(door.bridge) ?? [];
  // Конец номера тоже важен: один номер бывает началом другого.
  const at = list.findIndex((w) => text.split(/[\s`'"(),]+/).includes(w.about));
  if (at >= 0) list.splice(at, 1)[0].go(text);
};
/** Команда мосту. Мост выполняет их по очереди. about: номер чата, который будет в ответе. Ответа ждём не дольше wait, 0: не ждём. Возвращает слова бота, null: их не было. signal: ждать уже незачем. */
export async function command(door: BridgeDoor, text: string, about: string, wait = 0, signal?: AbortSignal): Promise<string | null> {
  const said = wait ? new Promise<string | null>((done) => {
    const list = waiting.get(door.bridge) ?? waiting.set(door.bridge, []).get(door.bridge)!;
    const mine: Waiter = { about, go: (x) => { clearTimeout(timer); done(x); } };
    const stop = () => { clearTimeout(timer); if (list.includes(mine)) list.splice(list.indexOf(mine), 1); done(null); };
    const timer = setTimeout(stop, wait);
    signal?.addEventListener('abort', stop, { once: true });
    list.push(mine);
  }) : null;
  const id = `$cmd-${randomBytes(9).toString('hex')}`;
  await pushEvents(door, id, [{ type: 'm.room.message', event_id: id, room_id: ADMIN_ROOM, sender: ADMIN, origin_server_ts: Date.now(), content: { msgtype: 'm.text', body: `${door.prefix} ${text}` } }]);
  return said;
}
