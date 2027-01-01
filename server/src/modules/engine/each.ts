// Шаг «Для каждой строки»: список строк лежит в базе, дорожки берут из него по одной строке.
// Каждая строка идёт своей транзакцией, поэтому после остановки сервера необработанные ждут, а обработанные второй раз не берутся.
import { setTimeout as sleep } from 'node:timers/promises';
import { isEmpty, kindOf, numberText, type Json, type RowData } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { currencyOf, formatMoney, mainCurrency } from '@crm/shared/money';
import type { EachStep } from '@crm/shared/process';
import { allSteps, branchesOf, locate } from '@crm/shared/tree';
import { LOOP_CURRENCY } from '@crm/shared/values';
import { MAX_LOOP } from '@crm/shared/validate';
import { bad, conflict } from '../../core/errors.ts';
import { emit, on } from '../../core/events.ts';
import { orderSql, whereSql } from '../../core/filter-sql.ts';
import { loadBase, tellOwners, type Given } from '../../core/rows.ts';
import { afresh, type Db, type Sql } from '../../db.ts';
import { loadDef } from './defs.ts';
import { atomic, isBroken, newState, Run, type State, type Token } from './run.ts';
import { addUp } from './total.ts';

/** Проходов, которые обрабатываются одновременно. Остальные ждут в базе и берутся по очереди. */
const LANES = 2;
/** Сколько строк одного прохода обработать, прежде чем уступить место другому. */
const PORTION = 20;
const SLICE = 400;
/** Сколько строк одного прохода могут разом ждать запроса, кода или отправки: очереди у них общие со всеми заявками. */
const IN_FLIGHT = 8;
/** Столько событий в очереди значит, что остальная работа не успевает: проходы ждут. */
const BACKLOG = 100;

export type RowPick = { id: number } | { pass: number };
export interface LoopRow {
  id: number;
  passId: number;
  rowId: string;
  /** Шаг «Для каждой строки». */
  step: string;
  open: boolean;
  /** Сама заявка: из значений сохраняется только то, что у строки отличается. */
  own: { data: RowData; steps: Record<string, RowData>; state: State };
}

// ——— Начало и конец прохода ———

export async function openPass(run: Run, token: Token, step: EachStep): Promise<void> {
  const { db } = run;
  const [held] = await db`update each_passes set status = 'run', touched_at = clock_timestamp() where request_id = ${run.id} and step_id = ${step.id} and visit = ${token.visit} returning id`;
  token.wait = 'each';
  // Повтор после неудачных итогов: строки уже обработаны, заново их не берём.
  if (held) return;
  if (!step.baseId) throw bad('Не выбрана база');
  const base = await loadBase(db, step.baseId);
  const limit = Math.min(Math.max(1, step.limit), MAX_LOOP);
  const fits = { sql: db`r.base_id = ${base.id} and r.deleted_at is null and ${whereSql(db, base.fields, run.values.bind(step.filter, base.fields))}` };
  const order = { sql: step.order === 'old' ? db`r.created_at, r.id` : step.order === 'new' ? db`r.created_at desc, r.id` : orderSql(db, base.fields, [{ field: step.order, desc: step.orderDesc }]) };
  const [pass] = await db<{ id: number }[]>`insert into each_passes (request_id, step_id, visit, base_id, total) values (${run.id}, ${step.id}, ${token.visit}, ${base.id}, 0) returning id`;
  const { count: total } = await afresh(db`insert into each_rows (pass_id, n, row_id) select ${pass.id}, row_number() over (order by ${order.sql}), r.id from rows r where ${fits.sql} order by ${order.sql} limit ${limit}`);
  await db`update each_passes set total = ${total} where id = ${pass.id}`;
  await run.log('each', total ? tr('База «{base}»: к обработке {n} {n|строка|строки|строк}', { base: base.name, n: total }) : tr('В базе «{base}» подходящих строк нет', { base: base.name }), { stepId: step.id });
  if (total === limit) {
    const [{ n }] = await afresh(db<{ n: number }[]>`select count(*) as n from rows r where ${fits.sql}`);
    if (n > limit) await run.log('note', tr('Под условие подходит {n} {n|строка|строки|строк}, а предел шага {limit}: остальные в этот раз не обрабатываются', { n, limit }), { stepId: step.id });
  }
}

interface Counts {
  total: number;
  done: number;
  failed: number;
  skipped: number;
}
const countRows = async (db: Db, passId: number): Promise<Omit<Counts, 'total'>> =>
  (await db<Omit<Counts, 'total'>[]>`select count(*) filter (where status = 'done') as done, count(*) filter (where status = 'failed') as failed, count(*) filter (where status = 'skipped') as skipped from each_rows where pass_id = ${passId}`)[0];
/** Обработанные строки больше не нужны, строки с ошибкой остаются: их показывает заявка. */
const forget = (db: Db, passId: number) => db`delete from each_rows where pass_id = ${passId} and status in ('done', 'skipped')`;
/** Кому достались строки баз, пока обрабатывалась эта. Каждая идёт своей транзакцией, поэтому сотрудники узнают обо всех сразу, когда проход закончится. */
export const keepGiven = async (run: Run, baseId: string, list: Given[]): Promise<void> =>
  void (await run.db`update each_rows set given = coalesce(given, '[]') || ${run.db.json(list.map((x) => ({ base: baseId, owner: x.ownerId, id: x.rowId })) as never)} where id = ${run.row!.id}`);
async function tellGiven(db: Db, passId: number): Promise<void> {
  const list = await db<{ base: string; owner: string; id: string }[]>`select g.base, g.owner, g.id from each_rows e, jsonb_to_recordset(e.given) g(base uuid, owner uuid, id uuid) where e.pass_id = ${passId}`;
  for (const [baseId, rows] of Map.groupBy(list, (x) => x.base)) await tellOwners(db, baseId, rows.map((x) => ({ ownerId: x.owner, rowId: x.id })));
}

/** Все строки разобраны: складывает итоги, и заявка идёт дальше. */
async function finishPass(tx: Db, passId: number, requestId: string): Promise<void> {
  const run = await Run.load(tx, requestId);
  const [p] = await tx<({ step_id: string; visit: number; total: number; stopped_by: string | null })[]>`select step_id, visit, total, stopped_by from each_passes p where id = ${passId} and status = 'run'
    and not exists (select 1 from each_rows e where e.pass_id = p.id and e.status in ('wait', 'busy', 'child')) for update`;
  const token = p && run.token(p.step_id, p.visit);
  if (!token || !run.open || token.wait !== 'each') return;
  const step = run.step(token.step) as EachStep;
  run.state.autos = 0;
  run.actorId = p.stopped_by;
  await run.guard(token, async () => {
    const c = await countRows(run.db, passId);
    const result: RowData = { '@total': p.total, '@done': c.done, '@failed': c.failed, '@skipped': c.skipped };
    let shown = '';
    if (step.sum) {
      const parts = await run.db<{ currency: string | null; amount: number }[]>`select currency, sum(sum) as amount from each_rows where pass_id = ${passId} and status = 'done' and sum is not null group by currency order by currency`;
      const codes = parts.flatMap((x) => x.currency ?? []);
      const code = codes.length > 1 ? mainCurrency() : (codes[0] || null);
      result['@sum'] = addUp(parts, code, step.rates);
      if (codes.length) result[LOOP_CURRENCY.id] = code;
      shown = codes.length ? formatMoney(result['@sum'] as number, code) : numberText(result['@sum'] as number);
    }
    run.steps[step.id] = result;
    await run.db`update each_passes set status = 'done', finished_at = now(), done = ${c.done}, failed = ${c.failed}, skipped = ${c.skipped} where id = ${passId}`;
    await tellGiven(run.db, passId);
    await forget(run.db, passId);
    const n = { done: c.done, failed: c.failed, skipped: c.skipped };
    await run.log('each', shown ? tr('Обработано строк: {done}, с ошибкой: {failed}, пропущено: {skipped}. Сумма: {sum}', { ...n, sum: shown }) : tr('Обработано строк: {done}, с ошибкой: {failed}, пропущено: {skipped}', n), { stepId: step.id });
    await run.leave(token);
  });
  // Итоги не сложились, например нет курса: заявка ждёт повтора, и проверять её раз в секунду незачем.
  if (run.state.tokens.some((t) => t.id === token.id && t.wait === 'error')) await tx`update each_passes set status = 'held' where id = ${passId}`;
  await run.go();
}

/** Заявка ушла с шага или закрылась: необработанные строки уже не нужны. */
export async function stopPass(run: Run, token: Token): Promise<void> {
  const { db } = run;
  const [p] = await db<{ id: number }[]>`update each_passes set status = 'cancelled', finished_at = now() where request_id = ${run.id} and step_id = ${token.step} and visit = ${token.visit} and status in ('run', 'held') returning id`;
  if (!p) return;
  const mine = { sql: db`select id from each_rows where pass_id = ${p.id} and status in ('busy', 'child')` };
  await db`update timers set done_at = now(), payload = '{}' where request_id = ${run.id} and done_at is null and item_id in (${mine.sql})`;
  // Дочерних заявок бывают тысячи, поэтому каждая закрывается отдельным событием.
  await db`insert into outbox (kind, payload) select 'engine_stop', jsonb_build_object('requestId', r.id) from requests r where r.parent_id = ${run.id} and r.status in ('active', 'error') and r.parent_item in (${mine.sql})`;
  await holdMessages(db, p.id);
  await db`update each_rows set status = 'skipped' where pass_id = ${p.id} and status in ('wait', 'busy', 'child')`;
  const c = await countRows(db, p.id);
  await db`update each_passes set done = ${c.done}, failed = ${c.failed}, skipped = ${c.skipped} where id = ${p.id}`;
  await tellGiven(db, p.id);
  await forget(db, p.id);
}
on('engine_stop', async (tx, e: { requestId: string }) => {
  const run = await Run.load(tx, e.requestId);
  if (run.open) await run.close('cancelled', tr('Остановлена вместе с основной заявкой'));
});
/** Сообщения, которые ещё не начали отправлять, клиентам не уходят. */
const holdMessages = (db: Db, passId: number) =>
  db<{ id: string }[]>`update client_messages set status = 'failed', error = ${tr('Отправку остановили')}, why = null where status = 'queued' and id in (select message_id from each_rows where pass_id = ${passId} and status = 'busy' and message_id is not null) returning id`;

/** Кнопка «Остановить»: начатое заканчивается, остальные строки пропускаются, а заявка идёт дальше. */
export async function stopRows(tx: Db, requestId: string, userId: string): Promise<{ skipped: number; run: Run }> {
  const run = await Run.load(tx, requestId, userId);
  run.needOpen();
  const passes = await tx<{ id: number; step_id: string }[]>`update each_passes set stopped_by = ${userId} where request_id = ${requestId} and status = 'run' and stopped_by is null returning id, step_id`;
  if (!passes.length) throw conflict('Эта заявка сейчас не обрабатывает строки');
  let skipped = 0;
  for (const p of passes) {
    const held = (await holdMessages(tx, p.id)).map((m) => m.id);
    // Заявки, которые уже запущены по строкам, продолжают работу сами по себе.
    const { count } = await tx`update each_rows set status = 'skipped' where pass_id = ${p.id} and (status in ('wait', 'child') or message_id = any(${held}::uuid[]))`;
    skipped += count;
    await run.log('each', tr('Обработку остановили, пропущено {n} {n|строка|строки|строк}', { n: count }), { stepId: p.step_id });
  }
  await run.save();
  return { skipped, run };
}

// ——— Одна строка ———

const differs = (a: Json | undefined, b: Json | undefined) => JSON.stringify(a ?? null) !== JSON.stringify(b ?? null);
function difference<T extends Json>(before: Record<string, T>, now: Record<string, T>): Record<string, Json> {
  return Object.fromEntries(Object.keys({ ...before, ...now }).filter((k) => differs(before[k], now[k])).map((k) => [k, now[k] ?? null]));
}

/** Берёт строку прохода под замок и ставит заявку на её место. */
export async function takeRow(run: Run, pick: RowPick): Promise<LoopRow | null> {
  const { db } = run;
  const from = { sql: db`select e.*, p.step_id from each_rows e join each_passes p on p.id = e.pass_id and p.status = 'run'` };
  const [r] = 'id' in pick
    ? await db`${from.sql} where e.id = ${pick.id} and p.request_id = ${run.id} and e.status in ('busy', 'child') for update of e`
    : await db`${from.sql} where e.pass_id = ${pick.pass} and p.request_id = ${run.id} and e.status = 'wait' order by e.n limit 1 for update of e skip locked`;
  if (!r) return null;
  const row: LoopRow = { id: r.id, passId: r.pass_id, rowId: r.row_id, step: r.step_id, open: true, own: { data: run.data, steps: run.steps, state: run.state } };
  run.data = Object.fromEntries(Object.entries({ ...run.data, ...(r.data as RowData) }).filter(([, v]) => !isEmpty(v)));
  run.steps = { ...run.steps, ...(r.steps as Record<string, RowData>), [r.step_id]: { rowId: r.row_id } };
  run.state = r.state ? (r.state as State) : newState();
  if (!r.state) {
    const [first] = (run.step(r.step_id) as EachStep).branches[0]?.steps ?? [];
    if (first) run.place(first.id, []);
  }
  return row;
}
export async function saveRow(run: Run): Promise<void> {
  const row = run.row!;
  const [token] = run.state.tokens;
  const message = token?.wait === 'sent' ? (run.steps[token.step]?.messageId as string) : null;
  const { [row.step]: _own, ...steps } = run.steps;
  await run.db`update each_rows set status = ${token?.wait === 'child' ? 'child' : 'busy'}, data = ${run.db.json(difference(row.own.data, run.data) as never)}, steps = ${run.db.json(difference(row.own.steps, steps) as never)},
    state = ${run.db.json(run.state as never)}, message_id = ${message} where id = ${row.id}`;
}
/** error: что пошло не так; null: строка обработана. */
export async function finishRow(run: Run, error: string | null): Promise<void> {
  const row = run.row!;
  const { sum: ref } = run.step(row.step) as EachStep;
  let sum: number | null = null;
  let currency: string | null = null;
  if (error === null && ref) {
    await run.values.prepare(ref);
    const { value, field, data } = run.values.look(ref);
    if (typeof value === 'number') sum = value;
    // Основную валюту ещё не выбрали: пустая строка говорит, что это всё-таки деньги, а не число.
    if (sum !== null && field && kindOf(field) === 'money') currency = currencyOf(field, data) ?? '';
  }
  row.open = false;
  // Получатель отписался от рассылок: в итогах он среди пропущенных, а не среди тех, кому написали.
  const off = Object.entries(run.steps).some(([id, s]) => s?.optedOut === true && s !== row.own.steps[id]);
  await run.db`update each_rows set status = ${error !== null ? 'failed' : off ? 'skipped' : 'done'}, error = ${error?.slice(0, 1000) ?? null}, sum = ${sum}, currency = ${currency}, data = '{}', steps = '{}', state = null, message_id = null where id = ${row.id}`;
}

// ——— Дорожки ———

interface Pass {
  id: number;
  request_id: string;
  waiting: number;
}
const busy = new Set<number>();
const pushed = new Map<number, number>();
const lanes = new Set<Promise<void>>();
let closing = false;

const nextPass = async (sql: Sql): Promise<Pass | undefined> =>
  (await sql<Pass[]>`select p.id, p.request_id, w.n as waiting from each_passes p, lateral (select count(*) as n from each_rows e left join client_messages m on m.id = e.message_id
      where e.pass_id = p.id and e.status = 'busy' and (m.id is null or m.status = 'sending' or (m.status = 'queued' and m.attempts = 0))) w
    where p.status = 'run' and p.id <> all(${[...busy]}::bigint[]) and w.n < ${IN_FLIGHT} and exists (select 1 from each_rows e where e.pass_id = p.id and e.status = 'wait') order by p.touched_at limit 1`)[0];

/** Обрабатывает следующую строку. false: брать больше нечего. */
async function step(sql: Sql, p: Pass): Promise<boolean> {
  let id: number | null = null;
  try {
    return await atomic(sql, async (tx) => {
      const run = await Run.loadRow(tx, p.request_id, { pass: p.id });
      if (!run) return false;
      id = run.row!.id;
      const [alive] = await tx`select 1 from rows where id = ${run.row!.rowId} and deleted_at is null`;
      if (alive) await run.go();
      else await finishRow(run, tr('Строку удалили раньше, чем до неё дошла очередь'));
      if (run.open) p.waiting++;
      return true;
    });
  } catch (e) {
    if (id === null || isBroken(e)) throw e;
    // Сбой вне шага: строка отмечается, чтобы проход не брал её снова и снова.
    console.error(tr('Строка прохода {id}:', { id }), e);
    await sql`update each_rows set status = 'failed', error = ${tr('Внутренняя ошибка сервера')} where id = ${id} and status = 'wait'`;
    return true;
  }
}
/** Экраны открытых баз и заявки обновляются раз в секунду, а не на каждую строку. */
async function show(sql: Sql, p: Pass): Promise<void> {
  if ((pushed.get(p.id) ?? 0) > Date.now() - 1000) return;
  pushed.set(p.id, Date.now());
  const [r] = await sql<{ process_id: string; version: number; step_id: string }[]>`select r.process_id, r.version, p.step_id from each_passes p join requests r on r.id = p.request_id where p.id = ${p.id}`;
  const loop = r && locate((await loadDef(sql, r.process_id, r.version)).steps, r.step_id)?.step;
  const bases = new Set(loop ? allSteps(branchesOf(loop).flatMap((b) => b.steps)).flatMap((s) => (s.kind === 'record' && s.op !== 'find' && s.baseId ? [s.baseId] : [])) : []);
  for (const topic of [`request:${p.request_id}`, ...[...bases].map((id) => `rows:${id}`)]) await emit(sql, 'push', { userIds: 'all', topic });
}

async function finishReady(sql: Sql, id?: number): Promise<void> {
  const ready = await sql<Pass[]>`select p.id, p.request_id from each_passes p where p.status = 'run' ${id === undefined ? sql`` : sql`and p.id = ${id}`} and not exists (select 1 from each_rows e where e.pass_id = p.id and e.status in ('wait', 'busy', 'child')) limit 50`;
  for (const p of ready) {
    try {
      await atomic(sql, (tx) => finishPass(tx, p.id, p.request_id));
      pushed.delete(p.id);
    } catch (e) {
      console.error(tr('Итоги прохода {id}:', { id: p.id }), e);
    }
  }
}

async function lane(sql: Sql): Promise<void> {
  while (!closing) {
    const [{ n }] = await sql<{ n: number }[]>`select count(*) as n from (select 1 from outbox where done_at is null and run_at <= now() limit ${BACKLOG}) x`;
    if (n >= BACKLOG) return;
    const p = await nextPass(sql);
    // Пока шёл запрос, этот проход могла взять соседняя дорожка.
    if (!p || busy.has(p.id)) return;
    busy.add(p.id);
    try {
      const until = Date.now() + SLICE;
      for (let i = 0; i < PORTION && p.waiting < IN_FLIGHT && Date.now() < until && !closing; i++) if (!(await step(sql, p))) break;
      await sql`update each_passes set touched_at = clock_timestamp() where id = ${p.id}`;
      await show(sql, p);
      await finishReady(sql, p.id);
    } finally {
      busy.delete(p.id);
    }
    // В эту паузу заявку может взять под замок тот, кто её отменяет или останавливает.
    await sleep(5);
  }
}

/** Сообщение клиенту ушло или не дошло: только теперь понятно, обработана ли строка. */
async function settleMessages(sql: Sql): Promise<void> {
  const list = await sql<{ id: number; request_id: string; status: string | null; error: string | null }[]>`select e.id, p.request_id, m.status, m.error from each_rows e join each_passes p on p.id = e.pass_id and p.status = 'run'
    left join client_messages m on m.id = e.message_id where e.status = 'busy' and e.message_id is not null and coalesce(m.status, 'gone') not in ('queued', 'sending') order by e.id limit 200`;
  for (const x of list) {
    try {
      await atomic(sql, async (tx) => {
        const run = await Run.loadRow(tx, x.request_id, { id: x.id });
        const token = run?.state.tokens.find((t) => t.wait === 'sent');
        if (!run || !token) return;
        const step = run.step(token.step);
        const lost = x.status === 'failed' || x.status === null;
        const branches = branchesOf(step);
        if (lost && !branches.length) return run.fail(token, tr('Сообщение не дошло: {error}', { error: x.error ?? tr('диалог удалён') }));
        if (lost) run.steps[step.id] = { ...run.steps[step.id], sent: false };
        delete token.wait;
        await run.enter(token, step, branches[lost ? 1 : 0]?.steps ?? []);
        await run.go();
      });
    } catch (e) {
      console.error(tr('Строка прохода {id}:', { id: x.id }), e);
    }
  }
}

/** Берёт ожидающие проходы и сразу отпускает очередь событий. */
export async function eachTick(sql: Sql): Promise<void> {
  const [any] = await sql`select 1 from each_passes where status = 'run' limit 1`;
  if (!any) return;
  await settleMessages(sql);
  await finishReady(sql);
  closing = false;
  while (lanes.size < LANES) {
    const work: Promise<void> = lane(sql).catch((e) => console.error(tr('Обработка строк:'), e)).finally(() => lanes.delete(work));
    lanes.add(work);
  }
}
/** Ждёт начатые порции: нужна тестам. */
export const eachIdle = async (): Promise<void> => void (await Promise.all(lanes));
/** Сервер останавливается: текущая строка заканчивается, остальные подождут следующего запуска. */
export async function closeEach(): Promise<void> {
  closing = true;
  await eachIdle();
}

// ——— Что видно в заявке ———

export interface PassView extends Counts {
  id: number;
  stepId: string;
  baseId: string;
  /** Ещё обрабатывается. */
  running: boolean;
  stopped: boolean;
}
export async function passesOf(db: Db, requestIds: string[]): Promise<(PassView & { requestId: string; visit: number })[]> {
  if (!requestIds.length) return [];
  const list = await db`select p.*, c.done as now_done, c.failed as now_failed, c.skipped as now_skipped from each_passes p
    left join lateral (select count(*) filter (where e.status = 'done') as done, count(*) filter (where e.status = 'failed') as failed, count(*) filter (where e.status = 'skipped') as skipped from each_rows e where e.pass_id = p.id) c on p.status in ('run', 'held')
    where p.request_id = any(${requestIds}::uuid[]) order by p.id`;
  return list.map((p) => {
    const live = p.status === 'run' || p.status === 'held';
    return {
      id: p.id, requestId: p.request_id, stepId: p.step_id, visit: p.visit, baseId: p.base_id, running: p.status === 'run', stopped: p.stopped_by !== null || p.status === 'cancelled', total: p.total,
      done: live ? p.now_done : p.done, failed: live ? p.now_failed : p.failed, skipped: live ? p.now_skipped : p.skipped,
    };
  });
}
