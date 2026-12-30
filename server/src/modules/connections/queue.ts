// Обращения к сервисам и ИИ идут вне транзакций и вне общей очереди событий: медленный сервис никого не задерживает.
import type { Json } from '@crm/shared/fields';
import { guarded } from '@crm/shared/ai';
import { isSecretRef } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import type { Ref } from '@crm/shared/process';
import { bad } from '../../core/errors.ts';
import type { Sql } from '../../db.ts';
import { atomic, Run, type Token } from '../engine/run.ts';
import { loadPermits } from './store.ts';

export interface Job<T> {
  id: number;
  request_id: string;
  item_id: number | null;
  step_id: string;
  visit: number;
  payload: T & { started?: boolean };
  process_id: string;
  version: number;
}

/** kind: вид таймера и ожидания метки. lease: через сколько взятое, но не законченное дело возьмут снова. */
export function outsideQueue<T>(kind: 'tool' | 'ai' | 'module', most: number, lease: string | (() => string), perform: (sql: Sql, job: Job<T>) => Promise<void>) {
  const busy = new Map<number, Promise<void>>();
  const take = async (sql: Sql, id: number): Promise<void> => {
    const [job] = await sql<Job<T>[]>`
      with x as (select id, payload from timers where id = ${id} and done_at is null and fire_at <= now() for update skip locked)
      update timers t set fire_at = now() + ${typeof lease === 'string' ? lease : lease()}::interval, payload = t.payload || '{"started": true}' from x, requests r where t.id = x.id and r.id = t.request_id
      returning t.id, t.request_id, t.item_id, t.step_id, t.visit, x.payload, r.process_id, r.version`;
    if (job) await perform(sql, job);
  };
  return {
    async tick(sql: Sql): Promise<void> {
      const room = most - busy.size;
      if (room <= 0) return;
      const due = await sql<{ id: number }[]>`select id from timers where kind = ${kind} and done_at is null and fire_at <= now() and id <> all(${[...busy.keys()]}::bigint[]) order by fire_at limit ${room}`;
      for (const { id } of due) busy.set(id, take(sql, id).catch((e) => console.error(tr('Обращение наружу:'), e)).finally(() => busy.delete(id)));
    },
    /** Ждёт всё начатое: нужно тестам и остановке сервера. */
    idle: async (): Promise<void> => void (await Promise.all(busy.values())),
  };
}

/** Возвращает ответ в заявку. Если её закрыли или вернули, пока ждали, ответ никуда не попадёт. */
export async function settle<T>(sql: Sql, job: Job<T>, kind: 'tool' | 'ai' | 'module', work: (run: Run, token: Token) => Promise<void>): Promise<void> {
  await atomic(sql, async (tx) => {
    const run = await Run.resume(tx, job);
    // В задании лежат значения заявки: после ответа они там не нужны.
    const [mine] = await tx`update timers set done_at = now(), payload = '{}' where id = ${job.id} and done_at is null returning id`;
    const token = run?.token(job.step_id, job.visit);
    if (!mine || !run?.open || token?.wait !== kind) return;
    await run.values.prepare(run.step(job.step_id));
    await work(run, token);
    await run.go();
  });
}
/** Отложить на несколько секунд, не считая это попыткой. */
export const later = (sql: Sql, id: number, seconds: number, extra: Record<string, Json> = {}) =>
  sql`update timers set fire_at = now() + ${`${seconds} seconds`}::interval, payload = (payload - 'started') || ${sql.json(extra as never)} where id = ${id} and done_at is null`;

/** Публикация это уже проверила, но разрешение могли отобрать, а поле сделать личным позже. */
export async function needGiven(run: Run, target: string, refs: Ref[]): Promise<void> {
  const closed = guarded(run.def, (ref) => run.values.look(ref).field);
  const may = await loadPermits(run.db, run.processId);
  for (const ref of refs) {
    const { field, value } = run.values.look(ref);
    const name = field?.name ?? ref;
    const why = isSecretRef(value) ? 'secret' : closed(ref);
    if (why === 'secret') throw bad(tr('Секрет «{name}» наружу не передаётся. Уберите его из шага', { name }));
    if (why && !may(target, ref)) throw bad(tr('«{name}»: личные данные, а разрешения передать их наружу нет. Его даёт администратор в «Настройках»', { name }));
  }
}

