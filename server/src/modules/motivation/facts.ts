// Показатели людей: сколько закрыто, на какую сумму, сколько просрочено и возвращено. Считаются сразу для многих одним запросом.
import { currencyOf, mainCurrency, toMajor } from '@crm/shared/money';
import { metricDone, type GrowthPeriod, type Progress, type PromotionItem } from '@crm/shared/motivation';
import { requestFields, startBaseId } from '@crm/shared/tree';
import { loadFields } from '../../core/rows.ts';
import type { Db } from '../../db.ts';
import { loadDef } from '../engine/defs.ts';
import { instant, zoned } from '../engine/time.ts';
import { Counter, loadClosed, type Closed } from './count.ts';
import { isMoney } from './rules.ts';

/** Запоминает суммы закрытой заявки: во всех денежных полях и сразу в основной валюте по курсу этого момента. */
export async function saveSums(tx: Db, c: Counter, r: Closed): Promise<void> {
  const def = await loadDef(tx, r.processId, r.version);
  const base = startBaseId(def);
  const refs = [...requestFields(def).filter(isMoney).map((f) => `data.${f.id}`), ...(base ? (await loadFields(tx, base)).filter(isMoney).map((f) => `row.${f.id}`) : [])];
  if (!refs.length) return;
  const values = await c.valuesOf(r);
  await values.prepare(refs);
  const main = mainCurrency();
  const rows: Record<string, unknown>[] = [];
  for (const field of refs) {
    const t = values.look(field);
    const currency = currencyOf(t.field, t.data);
    if (typeof t.value !== 'number' || !currency) continue;
    rows.push({ request_id: r.id, field, main: !rows.length, amount: t.value, currency, main_amount: await c.inCurrency(r, t.value, currency, main) });
  }
  if (rows.length) await tx`insert into request_sums ${tx(rows as never)} on conflict do nothing`;
}

/** За раз досчитываем столько закрытых заявок. */
const BATCH = 500;
/**
 * Суммы, которые ждали основную валюту или курс. first: валюту только что выбрали впервые. До этого сумма без валюты не запоминалась вовсе,
 * поэтому все заявки читаются заново. Курса на день закрытия могло не быть: берётся нынешний, как и при повторном расчёте комиссии.
 */
export async function mainSums(tx: Db, first: boolean): Promise<void> {
  const main = mainCurrency();
  if (!main) return;
  const c = await Counter.open(tx, true);
  if (first) {
    await tx`delete from request_sums`;
    for (let after: { at: Date; id: string } | null = null; ;) {
      const list: Closed[] = await loadClosed(tx, tx`exists (select 1 from counted_requests q where q.request_id = r.id) and ${after ? tx`(r.finished_at, r.id) > (${after.at}, ${after.id})` : tx`true`}`, BATCH);
      for (const r of list) await saveSums(tx, c, r);
      if (list.length < BATCH) break;
      after = { at: list.at(-1)!.finishedAt, id: list.at(-1)!.id };
    }
  } else {
    for (const s of await tx<{ request_id: string; field: string; amount: number; currency: string }[]>`select request_id, field, amount, currency from request_sums where main_amount is null`) {
      const [r] = await loadClosed(tx, tx`r.id = ${s.request_id}`);
      const amount = r ? await c.inCurrency(r, s.amount, s.currency, main) : null;
      if (amount !== null) await tx`update request_sums set main_amount = ${amount} where request_id = ${s.request_id} and field = ${s.field}`;
    }
  }
  for (const x of await tx<{ id: string; request_id: string; amount: number; currency: string }[]>`select id, request_id, amount, coalesce(currency, ${main}) as currency from commissions where main_amount is null and amount > 0`) {
    const [r] = await loadClosed(tx, tx`r.id = ${x.request_id}`);
    const amount = r ? await c.inCurrency(r, x.amount, x.currency, main) : null;
    if (amount !== null) await tx`update commissions set main_amount = ${amount} where id = ${x.id}`;
  }
}

/** Начало периода по часам компании. */
export function startOf(period: GrowthPeriod, since: Date, tz: string, now = new Date()): Date {
  if (period === 'grade') return since;
  if (period === 'month') return instant(`${zoned(now, tz).date.slice(0, 7)}-01`, '00:00', tz);
  return new Date(now.getTime() - (period === 'days30' ? 30 : 90) * 86_400_000);
}

export interface Subject {
  userId: string;
  /** С какого момента считать. */
  from: Date;
}
const only = (db: Db, x: { processes: string[]; kinds: string[] }) =>
  x.processes.length || x.kinds.length ? db`(r.process_id = any(${x.processes}::uuid[]) or p.kind_id = any(${x.kinds}::uuid[]))` : db`true`;
const people = (db: Db, list: Subject[]) => db`unnest(${list.map((s) => s.userId)}::uuid[], ${list.map((s) => s.from.toISOString())}::text[]::timestamptz[]) as s(user_id, since)`;

/** Закрытые заявки каждого: количество и сумма в основной валюте, в минимальных единицах. */
export async function closedOf(db: Db, list: Subject[], x: Pick<PromotionItem, 'processes' | 'kinds' | 'of'> & { as: PromotionItem['as'] | 'any' }, until: Date | null = null): Promise<Map<string, { count: number; sum: number }>> {
  const [started, worked] = [db`select r.id from requests r where r.starter_id = s.user_id`, db`select t.request_id as id from tasks t where t.done_by = s.user_id and t.kind = 'task' and t.status = 'done'`];
  const mine = x.as === 'starter' ? started : x.as === 'doer' ? db`${worked} group by 1` : db`${started} union ${worked}`;
  const rows = list.length ? await db`select s.user_id, count(*) as n, coalesce(sum(m.main_amount), 0) as sum from ${people(db, list)}
    join lateral (${mine}) w on true join requests r on r.id = w.id and r.status = 'done' and r.finished_at >= s.since ${until ? db`and r.finished_at < ${until}` : db``} join processes p on p.id = r.process_id and ${only(db, x)}
    left join lateral (select q.main_amount from request_sums q where q.request_id = r.id and ${x.of.length ? db`q.field = any(${x.of})` : db`q.main`} order by ${x.of.length ? db`array_position(${x.of}::text[], q.field)` : db`q.field`} limit 1) m on true group by 1` : [];
  return new Map(rows.map((r) => [r.user_id, { count: Number(r.n), sum: Number(r.sum) }]));
}
/** Задачи каждого: сколько сделано или уже просрочено, сколько из них с просрочкой и сколько возвращали. Проценты; null: задач не было. */
export async function tasksOf(db: Db, list: Subject[], x: { processes: string[]; kinds: string[] }, until: Date | null = null): Promise<Map<string, { late: number | null; returned: number | null }>> {
  const end = until ?? db`'infinity'::timestamptz`;
  const rows = list.length ? await db`select s.user_id, count(*) as n, count(*) filter (where w.late) as late, count(distinct (w.request_id, w.step_id)) filter (where w.kind = 'task') as works,
      count(distinct (w.request_id, w.step_id)) filter (where w.kind = 'task' and w.returned_with is not null) as returned
    from ${people(db, list)} join lateral (
      select t.request_id, t.step_id, t.kind, t.returned_with, coalesce(t.done_at > t.due_at, false) as late from tasks t where t.done_by = s.user_id and t.status in ('done', 'rejected') and t.done_at >= s.since and t.done_at < ${end}
      union all select t.request_id, t.step_id, t.kind, t.returned_with, true from tasks t where t.assignee_id = s.user_id and t.status = 'open' and t.due_at < now() and t.due_at < ${end}
    ) w on true join requests r on r.id = w.request_id join processes p on p.id = r.process_id and ${only(db, x)} group by 1` : [];
  const share = (n: number, all: number) => (all ? Math.round((Number(n) / Number(all)) * 1000) / 10 : null);
  return new Map(rows.map((r) => [r.user_id, { late: share(r.late, r.n), returned: share(r.returned, r.works) }]));
}

/** Условия перехода глазами каждого из этих людей. since: с какого дня он на нынешнем уровне. */
export async function progressOf(db: Db, list: { userId: string; since: Date }[], rule: { period: GrowthPeriod; items: PromotionItem[] }, tz: string, now = new Date()): Promise<Map<string, Progress[]>> {
  const subjects = list.map((x): Subject => ({ userId: x.userId, from: startOf(rule.period, x.since, tz, now) }));
  const out = new Map(list.map((x) => [x.userId, [] as Progress[]]));
  for (const item of rule.items) {
    const add = (userId: string, value: number | null) => out.get(userId)!.push({ ...item, now: value, done: metricDone(item.metric, value, item.value) });
    if (item.metric === 'days') for (const x of list) add(x.userId, Math.max(0, Math.floor((now.getTime() - x.since.getTime()) / 86_400_000)));
    else if (item.metric === 'closed' || item.metric === 'sum') {
      const found = await closedOf(db, subjects, item);
      for (const x of list) add(x.userId, item.metric === 'closed' ? (found.get(x.userId)?.count ?? 0) : toMajor(found.get(x.userId)?.sum ?? 0, mainCurrency()));
    } else {
      const found = await tasksOf(db, subjects, item);
      for (const x of list) add(x.userId, found.get(x.userId)?.[item.metric] ?? null);
    }
  }
  return out;
}
