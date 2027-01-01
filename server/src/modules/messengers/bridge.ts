// Запросы к мосту: события от CRM, вход, выход, готовность. Мост слушает свой сокет, наружу ничего не открыто.
import { randomBytes } from 'node:crypto';
import { request } from 'node:http';
import type { BridgeDoor } from '@crm/shared/upgrade/bridges';
import { ADMIN, ADMIN_ROOM, type Wire } from './kit.ts';

export class BridgeError extends Error {
  /** 0: ответа не было. */
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string) {
    super(code);
    this.status = status;
    this.code = code;
  }
}
interface Ask {
  body?: unknown;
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
      else fail(new BridgeError(r.statusCode ?? 0, String(answer.errcode ?? 'M_UNKNOWN')));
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
  ask(door, door.shared, method, `/_matrix/provision/v3${path}?user_id=${encodeURIComponent(user)}`, o);

/** Кто ждёт ответа бота. Ответ приходит отдельным запросом в служебную комнату, и только тому процессу, который держит сокет. */
const waiting: (() => void)[] = [];
export const answered = (): void => waiting.shift()?.();
/** Команда мосту. Мост выполняет их по очереди. Ответа ждём не дольше wait, 0: не ждём. */
export async function command(door: BridgeDoor, text: string, wait = 0): Promise<void> {
  const said = wait ? new Promise<void>((done) => {
    const go = () => { clearTimeout(timer); done(); };
    const timer = setTimeout(() => { waiting.splice(waiting.indexOf(go), 1); done(); }, wait);
    waiting.push(go);
  }) : null;
  const id = `$cmd-${randomBytes(9).toString('hex')}`;
  await pushEvents(door, id, [{ type: 'm.room.message', event_id: id, room_id: ADMIN_ROOM, sender: ADMIN, origin_server_ts: Date.now(), content: { msgtype: 'm.text', body: `${door.prefix} ${text}` } }]);
  await said;
}
