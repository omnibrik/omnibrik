import type { ServerResponse } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Json } from '@crm/shared/fields';
import { type Lang, LANGS, type Phrase, recall, told, tr, trIn } from '@crm/shared/i18n';
import { ALWAYS, type NoticeKind } from '@crm/shared/notices';
import type { Db, Sql } from '../db.ts';
import { hear, hold, single, tell, tellAll, type Hold } from './bus.ts';
import { companyLang } from './lang.ts';

// ——— Журнал действий ———

export interface AuditEntry {
  userId: string | null;
  /** Глагол: create, change, delete, login, export, import, view_personal, publish, approve… */
  action: string;
  /** user, role, base, row, process, request, operation, payroll… */
  entity: string;
  entityId?: string | null;
  /** Понятное человеку название: «Клиенты», «Платёж № 12». Собранное через tr каждый прочитает на своём языке. */
  title?: string | Phrase;
  data?: unknown;
}
/** Пароли, токены и секреты в журнал не передавать. */
export async function audit(db: Db, e: AuditEntry): Promise<void> {
  const title = told(e.title ?? '');
  // Одно слово у предмета, скорее всего, дал человек: базу «Операции» переводить нельзя.
  const own = !!e.entityId && !/\s/.test(title);
  const said = typeof e.title === 'object' ? e.title : own ? title : recall(title);
  const titles = typeof said === 'object' ? Object.fromEntries((Object.keys(LANGS) as Lang[]).map((l) => [l, told(said, l)])) : null;
  await db`insert into audit_log (user_id, action, entity, entity_id, title, phrase, titles, data)
    values (${e.userId}, ${e.action}, ${e.entity}, ${e.entityId ?? null}, ${title}, ${titles && db.json(said as never)}, ${titles && db.json(titles)}, ${e.data === undefined ? null : db.json(e.data as never)})`;
}

// ——— Живые обновления в браузере ———

/** topic: notifications, tasks, rows:<baseId>, request:<id>, processes, inbox:<dialogId> или inbox:<dialogId>:<диалог, который в него влился>. Клиент по нему обновляет данные. */
interface Live {
  userIds: string[] | 'all';
  topic: string;
}
interface Tab {
  out: ServerResponse;
  /** Сеанс, который её открыл. Кончился он, закрывается и вкладка. */
  session?: TabSession;
  /** Тема и когда о ней сказать. */
  due: Map<string, number>;
  /** Когда о теме сказали в прошлый раз. */
  said: Map<string, number>;
}
/** Открытые вкладки этого процесса по сотрудникам. */
const tabs = new Map<string, Set<Tab>>();
const allTabs = () => [...tabs.values()].flatMap((set) => [...set]);
/** Об одной теме вкладка слышит не чаще: на сто правок в секунду ей хватит одного обновления. */
const PAUSE = 1000;
/** Одну таблицу открыли многие. Если все перечитают её в один миг, остальные будут ждать, поэтому большие обновления расходятся по времени. */
const SPREAD = 1500;
const WIDE = ['rows', 'processes', 'reports', 'sections', 'finance', 'motivation', 'papers', 'calculators', 'connections', 'rates', 'brand', 'news', 'company', 'cabinet', 'knowledge', 'telegram', 'shifts'];

/** Разговор ждать не должен. Остальное уходит пачками четыре раза в секунду: так сотня правок не превращается в сотню отправок каждому. */
const TALK = ['talk', 'chats', 'inbox', 'call', 'client', 'seen'];
const together = (at: number): number => Math.ceil(at / 250) * 250;

/** alive: какие из этих сеансов ещё действуют. */
export interface TabSession {
  id: string;
  alive: (ids: string[]) => Promise<Set<string>>;
}
/** Соединение для живых обновлений. Закрывается вместе со вкладкой, при выходе и увольнении или при остановке сервера. */
export function openTab(userId: string, out: ServerResponse, session?: TabSession): void {
  const tab: Tab = { out, session, due: new Map(), said: new Map() };
  const set = tabs.get(userId) ?? new Set();
  tabs.set(userId, set.add(tab));
  out.on('error', () => {}).on('close', () => {
    set.delete(tab);
    if (!set.size && tabs.get(userId) === set) tabs.delete(userId);
  });
  out.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive', 'x-accel-buffering': 'no' });
  out.write('retry: 3000\n\n');
  startClock();
}
export function closeTabs(): void {
  for (const t of allTabs()) t.out.end();
}
/** Вход закончился. Перед закрытием экран узнаёт, что пора перечитать данные, и сам показывает страницу входа. */
const endTab = (t: Tab) => t.out.end('data: {"topic":"notifications"}\n\n');
interface Leave {
  userId: string;
  /** Какой сеанс закончился. Нет: все, кроме keep. */
  session?: string;
  keep?: string | null;
}
hear('leave', (x: Leave | null) => {
  for (const t of (x && tabs.get(x.userId)) ?? []) if (t.session && (x!.session ? t.session.id === x!.session : t.session.id !== x!.keep)) endTab(t);
});
/** Вызывать вместе с удалением сеансов, в той же транзакции. */
export const leaveTabs = (db: Db, x: Leave): Promise<void> => tell(db, 'leave', x);
/** Сеанс мог истечь сам или исчезнуть мимо leaveTabs: это замечает проверка раз в полминуты. */
export async function checkTabs(): Promise<void> {
  const list = allTabs().filter((t) => t.session);
  for (const [alive, group] of Map.groupBy(list, (t) => t.session!.alive)) {
    const left = await alive([...new Set(group.map((t) => t.session!.id))]).catch(() => null);
    for (const t of left ? group : []) if (!left!.has(t.session!.id)) endTab(t);
  }
}

let clock: NodeJS.Timeout | null = null;
let beat = 0;
function startClock(): void {
  clock ??= setInterval(() => {
    const now = Date.now();
    const alive = now - beat > 25_000;
    if (alive) {
      beat = now;
      void checkTabs();
    }
    if (!tabs.size) {
      clearInterval(clock!);
      clock = null;
    }
    for (const t of allTabs()) {
      let text = alive ? ': ok\n\n' : '';
      for (const [topic, at] of t.due) {
        if (at > now) continue;
        t.due.delete(topic);
        t.said.set(topic, now);
        text += `data: ${JSON.stringify({ topic })}\n\n`;
      }
      if (alive) for (const [topic, at] of t.said) if (at < now - PAUSE) t.said.delete(topic);
      if (text) t.out.write(text);
      // Телефон уснул и ничего не читает: копить для него незачем, при возвращении он всё перечитает.
      if (t.out.writableLength > 256 * 1024) t.out.destroy();
    }
  }, 50).unref();
}
function show({ userIds, topic }: Live): void {
  const now = Date.now();
  const [name] = topic.split(':');
  const quick = TALK.includes(name);
  const spread = userIds === 'all' && WIDE.includes(name) ? Math.min(SPREAD, 5 * tabs.size) : 0;
  for (const id of userIds === 'all' ? tabs.keys() : userIds) {
    for (const t of tabs.get(id) ?? []) if (!t.due.has(topic)) t.due.set(topic, Math.max(quick ? now : together(now + Math.random() * spread), (t.said.get(topic) ?? 0) + PAUSE));
  }
}
hear('push', (p: Live | null) => {
  if (p) show(p);
  // Связь с базой прерывалась, и что изменилось, неизвестно. Вкладки подключатся заново и всё перечитают.
  else closeTabs();
}, { again: true });

/** Номера сотрудников делятся на части: в одно сообщение много не помещается. */
const parts = (p: Live): Live[] => (p.userIds === 'all' ? [p] : Array.from({ length: Math.ceil(p.userIds.length / 150) }, (_, i) => ({ topic: p.topic, userIds: p.userIds.slice(i * 150, (i + 1) * 150) as string[] })));
/** Вызывать после завершения транзакции. Внутри неё: emit(tx, 'push', { userIds, topic }). */
export function push(userIds: string[] | 'all', topic: string): void {
  for (const p of parts({ userIds, topic })) tellAll('push', p);
}

/** Кто ещё доставляет уведомления, например письмом. Работает в той же транзакции, поэтому только ставит в свою очередь. ids: записи notifications. */
export const noticeCarriers: ((db: Db, ids: string[]) => Promise<void>)[] = [];
/**
 * text: phrase('Заявка «{title}» просрочена', { title }), тогда каждый прочитает на своём языке. Строка остаётся как есть.
 * link вида /tasks/<id> позволяет боту показать кнопки задачи. Событие 'notified' { ids } получает модуль telegram.
 */
export async function notify(db: Db, userIds: string[], text: string | Phrase, link?: string, kind: NoticeKind = 'system'): Promise<void> {
  const list = [...new Set(userIds)];
  if (!list.length) return;
  const plain = typeof text === 'string' ? text : trIn(companyLang(), text.text, text.params);
  const saved = typeof text === 'string' ? null : db.json(text as never);
  // От необязательных видов человек мог отказаться в личном кабинете. Список, от которого отказаться нельзя, дополняет администратор.
  const made = await db<{ id: string; user_id: string }[]>`insert into notifications (user_id, text, phrase, link, kind) select u.id, ${plain.slice(0, 1000)}, ${saved}, ${link ?? null}, ${kind}
    from users u where u.id = any(${list}::uuid[]) and (${ALWAYS.includes(kind)}::boolean or not (${kind}::text = any(u.muted))
      or exists (select 1 from settings where key = 'notices' and value -> 'must' ? ${kind}::text)) returning id, user_id`;
  if (!made.length) return;
  for (const carry of noticeCarriers) await carry(db, made.map((n) => n.id));
  await emit(db, 'push', { userIds: made.map((n) => n.user_id), topic: 'notifications' });
  await emit(db, 'notified', { ids: made.map((n) => n.id) });
}

// ——— Очередь событий ———

/** Записывает событие вместе с транзакцией. Обработчик получит его после её завершения, ровно один раз. */
export async function emit(db: Db, kind: string, payload: unknown, runAt?: Date): Promise<void> {
  // Живое обновление нужно сейчас или никогда. Оно идёт мимо очереди: не ждёт в ней и не занимает место.
  if (kind === 'push') {
    for (const p of parts(payload as Live)) await tell(db, 'push', p);
    return;
  }
  await db`with made as (insert into outbox (kind, payload, run_at) values (${kind}, ${db.json(payload as never)}, ${runAt ?? new Date()})) select pg_notify('outbox', '')`;
}

type Handler = (tx: Db, payload: any) => Promise<void>;
const handlers = new Map<string, Handler>();
/** Чтобы заранее посмотреть, к чему приведёт событие: внутри точки сохранения, которую потом отменят. */
export const handlerOf = (kind: string): Handler | undefined => handlers.get(kind);
/** Один обработчик на вид события. Работает в той же транзакции, что и отметка о выполнении. */
export function on(kind: string, handler: Handler): void {
  handlers.set(kind, handler);
}
// Пока модуля telegram нет, уведомление остаётся только внутри системы. Модуль заменит этот обработчик своим.
on('notified', async () => {});
// Заявка закрыта: { requestId, processId, status }. Комиссии и повышения считает модуль motivation, он заменит обработчик.
on('request_finished', async () => {});
// Прошлые версии ставили живые обновления в очередь: при обновлении системы там могли остаться такие записи.
on('push', async (_tx, p: Live) => push(p.userIds, p.topic));

export const MAX_ATTEMPTS = 8;
/** Без этих событий заявка встала бы навсегда, и никто бы об этом не узнал: их пробуем раз в час, пока не получится. */
const MOVES = 'engine\\_%';
/** Две транзакции помешали друг другу, и базе пришлось отменить одну. Событие ни при чём: его сразу пробуют снова. */
const CLASH = ['40P01', '40001'];
/** Берёт одно событие. Возвращает false, если очередь пуста. */
export async function runOne(sql: Sql, clashes = 0): Promise<boolean> {
  let id: number | null = null;
  try {
    return (await sql.begin(async (tx) => {
      const [job] = await tx<{ id: number; kind: string; payload: Json }[]>`
        select id, kind, payload from outbox where done_at is null and run_at <= now()
        order by run_at, id limit 1 for update skip locked`;
      if (!job) return false;
      id = job.id;
      const handler = handlers.get(job.kind);
      if (handler) await handler(tx, job.payload);
      await tx`update outbox set done_at = now(), error = ${handler ? null : tr('нет обработчика')} where id = ${job.id}`;
      return true;
    })) as boolean;
  } catch (e) {
    if (clashes < 5 && CLASH.includes((e as { code?: string }).code ?? '')) return runOne(sql, clashes + 1);
    if (id === null) throw e;
    // Связь могла оборваться на самом подтверждении: событие уже выполнено и отмечено, второй раз его делать нельзя.
    // Повтор с растущей паузой. После последней попытки событие остаётся с ошибкой и больше не берётся, если это не движение заявки.
    const text = e instanceof Error ? (e.stack ?? e.message) : String(e);
    console.error(tr('Событие {id}:', { id: String(id) }), e);
    await sql`update outbox set attempts = attempts + 1, error = ${text.slice(0, 4000)},
      run_at = now() + make_interval(secs => least(3600, 2 ^ least(attempts, 12))),
      done_at = case when attempts + 1 >= ${MAX_ATTEMPTS} and kind not like ${MOVES} then now() end where id = ${id} and done_at is null`;
    return true;
  }
}

/** Обрабатывает всё, что уже пора. Нужна тестам. */
export async function drain(sql: Sql, limit = 1000): Promise<void> {
  for (let i = 0; i < limit && (await runOne(sql)); i++);
}

type Tick = (sql: Sql) => Promise<void>;
const ticks: Tick[] = [];
/**
 * Проверка раз в секунду: таймеры, сроки, расписания. Процессов может быть несколько, а вызывает её только один, дежурный.
 * Дежурство может перейти к другому процессу в любой миг, поэтому то, что уже сделано, помнит база, а не переменная.
 * Повторный вызов с тем же именем заменяет прошлый.
 */
export function everySecond(fn: Tick): void {
  const old = ticks.findIndex((x) => x.name && x.name === fn.name);
  if (old >= 0) ticks[old] = fn;
  else ticks.push(fn);
}
export async function runTicks(sql: Sql): Promise<void> {
  for (const fn of ticks) await fn(sql);
}

/** Проверки, которые ещё идут с прошлого раза. */
const going = new Map<Tick, Promise<void>>();
/** Сбой одной проверки не отменяет остальные, а долгая уборка не задерживает чужие таймеры и сроки. */
async function round(sql: Sql, go: () => boolean): Promise<void> {
  for (const fn of [...ticks]) {
    if (!go()) return;
    if (going.has(fn)) continue;
    const work = (async () => fn(sql))().catch((e) => console.error(tr('Проверка {name}:', { name: fn.name }), e)).finally(() => going.delete(fn));
    going.set(fn, work);
    await Promise.race([work, sleep(1000, undefined, { ref: false })]);
  }
}

let leading = false;
/** Дежурный ли этот процесс. Для показа: дело, которое нельзя делать вдвоём, берут через everySecond, hold или ifFree. */
export const onDuty = (): boolean => leading;

/** Сколько событий обрабатывается одновременно, когда их накопилось много. Пока очередь короткая, они идут по порядку. */
const LANES = 4;
const LONG = 20;

/**
 * Очередь событий, таймеры и расписания. Ведёт их один дежурный процесс, остальные раз в секунду проверяют, не освободилось ли место.
 * Возвращает остановку: начатое заканчивается, дежурство сразу переходит к другому.
 */
export function startEvents(sql: Sql): () => Promise<void> {
  let duty: Hold | null = null;
  let stopped = false;
  const mine = () => !stopped && !!duty && !duty.gone.aborted;
  const lane = async (lanes: Promise<void>[]): Promise<void> => {
    for (let n = 1; mine() && (await runOne(sql)); n++) if (n % LONG === 0 && lanes.length < LANES) lanes.push(lane(lanes));
  };
  const events = single(async () => {
    const lanes: Promise<void>[] = [];
    lanes.push(lane(lanes));
    for (const x of lanes) await x;
  });
  const checks = single(() => round(sql, mine));
  const second = async (): Promise<void> => {
    if (duty?.gone.aborted) duty = null;
    if (!duty) {
      const taken = await hold(sql, 'duty');
      if (stopped) return taken?.release();
      duty ??= taken;
    }
    leading = mine();
    if (!leading) return;
    events.run();
    checks.run();
  };
  const timer = setInterval(() => void second().catch((e) => console.error(tr('Дежурный процесс:'), (e as Error).message)), 1000);
  const listening = sql.listen('outbox', () => mine() && events.run());
  return async () => {
    stopped = true;
    leading = false;
    clearInterval(timer);
    await (await listening).unlisten();
    await Promise.all([events.idle(), checks.idle(), ...going.values()]);
    await duty?.release();
  };
}
