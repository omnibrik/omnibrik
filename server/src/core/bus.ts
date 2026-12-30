// Обмен между процессами сервера. Процессов может быть несколько, на одном компьютере или на разных, а база у них одна,
// поэтому всё идёт через неё: сообщения (listen и notify), замки (advisory lock) и общий счёт обращений. Других служб не нужно.
import postgres from 'postgres';
import { tr } from '@crm/shared/i18n';
import type { Db, Sql } from '../db.ts';
import { AppError } from './errors.ts';

const optionsOf = (sql: Sql) => (sql as unknown as { options: postgres.ParsedOptions }).options;

// ——— Сообщения всем процессам ———

const CHANNEL = 'crm';
type Hear = (data: any) => void | Promise<void>;
interface Ear {
  fn: Hear;
  /** Прочитать заново и после обрыва связи: сообщения за это время пропали. */
  again: boolean;
}
/** Соединение, через которое этот процесс говорит с остальными. null: шина закрыта, процесс один, например в тестах. */
let open: Sql | null = null;
const ears = new Map<string, Ear[]>();
/** Подписка на сообщения всех процессов, включая этот. again: вызвать ещё и тогда, когда связь с базой прерывалась (data будет null). */
export function hear(topic: string, fn: Hear, o: { again?: boolean } = {}): void {
  ears.set(topic, [...(ears.get(topic) ?? []), { fn, again: !!o.again }]);
}
/** Сообщение уходит вместе с транзакцией: отменили её, и никто ничего не узнал. Размер до 8000 байт, поэтому передают номера, а не сами данные. */
export async function tell(db: Db, topic: string, data: unknown = null): Promise<void> {
  await db`select pg_notify(${CHANNEL}, ${JSON.stringify({ topic, data })})`;
}
const deliver = (list: Ear[], topic: string, data: unknown) => {
  for (const { fn } of list) void (async () => fn(data))().catch((e) => console.error(tr('Сообщение {topic}:', { topic }), e));
};
/** То же вне транзакции, когда соединения под рукой нет. */
export function tellAll(topic: string, data: unknown = null): void {
  if (open) void tell(open, topic, data).catch((e) => console.error(tr('Сообщение {topic}:', { topic }), e));
  else deliver(ears.get(topic) ?? [], topic, data);
}

/** Работа не идёт дважды сразу. Позвали во время работы: она повторится, чтобы новое не осталось без внимания. */
export function single(work: () => Promise<unknown>): { run: () => void; idle: () => Promise<void> } {
  let last: Promise<void> = Promise.resolve();
  let busy = false;
  let again = false;
  const loop = async () => {
    busy = true;
    do {
      again = false;
      await work().catch((e) => console.error(tr('Фоновая работа:'), e));
    } while (again);
    // Сразу за проверкой, без единого await: иначе вызов в этот промежуток потерялся бы.
    busy = false;
  };
  return {
    run() {
      if (busy) again = true;
      else last = loop();
    },
    idle: () => last,
  };
}

/** Начинает слушать остальные процессы. Возвращает остановку. */
export async function openBus(sql: Sql): Promise<() => Promise<void>> {
  let fresh = true;
  const line = await sql.listen(CHANNEL, (text) => {
    const { topic, data } = JSON.parse(text) as { topic: string; data: unknown };
    deliver(ears.get(topic) ?? [], topic, data);
  }, () => {
    if (!fresh) for (const [topic, list] of ears) deliver(list.filter((x) => x.again), topic, null);
    fresh = false;
  });
  open = sql;
  return async () => {
    open = null;
    await line.unlisten();
    await closeLine(sql);
  };
}

// ——— Дело, которое делает только один процесс ———

/** Замки держит отдельное соединение. Оборвалось оно или остановился процесс: база сама отпускает замки, и дело берёт другой. */
interface Line {
  sql: Sql;
  held: Map<string, AbortController>;
}
const lines = new WeakMap<object, Line>();
function lineOf(sql: Sql): Line {
  const options = optionsOf(sql);
  let line = lines.get(options);
  if (!line) {
    const held: Line['held'] = new Map();
    const lost = () => {
      for (const x of held.values()) x.abort(new Error('Связь с базой прервалась'));
      held.clear();
    };
    // Соединение пропало без прощания, например выключился другой сервер: база заметит это за полминуты, а не за два часа.
    const connection = { ...options.connection, tcp_keepalives_idle: 10, tcp_keepalives_interval: 5, tcp_keepalives_count: 4 };
    line = { held, sql: postgres({ ...options, connection, max: 1, idle_timeout: null, max_lifetime: null, unref_sockets: true, onclose: lost } as never) as unknown as Sql };
    lines.set(options, line);
  }
  return line;
}
async function closeLine(sql: Sql): Promise<void> {
  const line = lines.get(optionsOf(sql));
  lines.delete(optionsOf(sql));
  await line?.sql.end({ timeout: 2 });
}

export interface Hold {
  /** Срабатывает, если дело пора бросить: связь с базой прервалась, и его уже мог взять другой процесс. */
  gone: AbortSignal;
  release: () => Promise<void>;
}
/** Берёт дело себе надолго. null: его уже делает другой процесс или другой вызов в этом же. */
export async function hold(sql: Sql, name: string): Promise<Hold | null> {
  const line = lineOf(sql);
  if (line.held.has(name)) return null;
  const mine = new AbortController();
  // Место занимается до ответа базы: одному соединению она отдала бы тот же замок дважды.
  line.held.set(name, mine);
  const [{ ok }] = await line.sql<{ ok: boolean }[]>`select pg_try_advisory_lock(hashtextextended(${name}, 7)) as ok`.catch((e) => {
    line.held.delete(name);
    throw e;
  });
  if (!ok || mine.signal.aborted) {
    if (line.held.get(name) === mine) line.held.delete(name);
    return null;
  }
  return {
    gone: mine.signal,
    async release() {
      if (line.held.get(name) !== mine) return;
      await line.sql`select pg_advisory_unlock(hashtextextended(${name}, 7))`.catch(() => {});
      line.held.delete(name);
    },
  };
}
/** Делает работу, если её сейчас не делает другой процесс. null: занято, ничего не сделано. */
export async function ifFree<T>(sql: Sql, name: string, work: (gone: AbortSignal) => Promise<T>): Promise<T | null> {
  const mine = await hold(sql, name);
  if (!mine) return null;
  try {
    return await work(mine.gone);
  } finally {
    await mine.release();
  }
}
/** То же, но ждёт своей очереди. Для работы вне транзакции: внутри неё хватает pg_advisory_xact_lock. */
export async function inTurn<T>(sql: Sql, name: string, work: (gone: AbortSignal) => Promise<T>, waitMs = 60_000): Promise<T> {
  for (const until = Date.now() + waitMs; ; ) {
    const mine = await hold(sql, name);
    if (mine) {
      try {
        return await work(mine.gone);
      } finally {
        await mine.release();
      }
    }
    if (Date.now() > until) throw new AppError(503, 'busy', tr('Это уже делается. Подождите минуту и повторите'));
    await new Promise((go) => setTimeout(go, 50 + Math.random() * 100));
  }
}

// ——— Как часто обращаются ———

const count = (db: Db, key: string, seconds: number) => db<{ n: number; left: number }[]>`insert into hits as h (key, n, until) values (${key.slice(0, 300)}, 1, now() + make_interval(secs => ${seconds}))
  on conflict (key) do update set n = case when h.until < now() then 1 else h.n + 1 end, until = case when h.until < now() then excluded.until else h.until end returning n, extract(epoch from until - now())::float8 as left`;
/** Кто уже превысил предел: его следующие обращения до базы не доходят. */
const shut = new Map<string, number>();
/** Больше ли max обращений за seconds секунд. Счёт общий: предел не растёт вместе с числом процессов. */
export async function tooOften(db: Db, key: string, max: number, seconds = 60): Promise<boolean> {
  const now = Date.now();
  if ((shut.get(key) ?? 0) > now) return true;
  const [{ n, left }] = await count(db, key, seconds);
  if (n <= max) return false;
  if (shut.size > 20_000) for (const [k, until] of shut) if (until < now) shut.delete(k);
  shut.set(key, now + left * 1000);
  return true;
}

/** Который это раз за seconds секунд, по общему счёту. Для правил вида «предупредить один раз, дальше молчать». */
export const nthTime = async (db: Db, key: string, seconds: number): Promise<number> => (await count(db, key, seconds))[0].n;

const seen = new Map<string, { n: number; until: number }>();
/** То же без ожидания: процесс считает сам и узнаёт общий счёт следом. Предел могут превысить на несколько обращений, зато ответ никого не ждёт. */
export function tooOftenHere(key: string, max: number, seconds = 60): boolean {
  const now = Date.now();
  if (seen.size > 20_000) for (const [k, x] of seen) if (x.until < now) seen.delete(k);
  let mine = seen.get(key);
  if (!mine || mine.until < now) seen.set(key, (mine = { n: 0, until: now + seconds * 1000 }));
  const hit = mine;
  if (++hit.n > max) return true;
  if (open) void count(open, key, seconds).then(([x]) => {
    hit.n = Math.max(hit.n, x.n);
    hit.until = Date.now() + x.left * 1000;
  }, (e) => console.error(tr('Общий счёт обращений:'), (e as Error).message));
  return false;
}
/** Начать счёт этого процесса заново. Нужно тестам. */
export const forgetHits = (): void => seen.clear();
