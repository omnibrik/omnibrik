// Агент не платит, пока владелец не снял этот вопрос. Если его действие записало расход или заявка дойдёт до расхода сама, без человека, действие отменяется целиком.
import { isDeepStrictEqual } from 'node:util';
import { filterFields, isEmpty, type RowData } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import type { ProcessDef, Step } from '@crm/shared/process';
import { branchesOf, closesAfter, locate } from '@crm/shared/tree';
import { getAction } from '../../core/actions.ts';
import type { AppError } from '../../core/errors.ts';
import { handlerOf } from '../../core/events.ts';
import type { Db } from '../../db.ts';
import { loadDef, published } from '../engine/defs.ts';
import { savepoint, type State } from '../engine/run.ts';
import { humanOnly } from './common.ts';

const pays = (s: Step): boolean => {
  if (s.kind === 'money') return s.op === 'expense';
  const cap = s.kind === 'action' ? getAction(s.action)?.cap : undefined;
  return cap === 'finance_operate' || cap === 'payroll_approve';
};
/** Здесь заявка ждёт человека или чужой сервис, и дальше её двинут они. */
const stops = (s: Step): boolean => ['task', 'approval', 'calculator', 'answer'].includes(s.kind) || (s.kind === 'message' && s.wait) || (s.kind === 'wait' && s.mode === 'change');
/** Это закончится само, уже после транзакции. */
const RUNS = ['http', 'tool', 'ai', 'module', 'code', 'time', 'each', 'sent'];

/** Дойдёт ли заявка до выплаты сама. from: шаг, на котором она стоит; null: с самого начала. */
export async function paysAhead(def: ProcessDef, from: string | null, child: (processId: string) => Promise<ProcessDef | null>, been = new Set<string>()): Promise<boolean> {
  const seen = new Set<string>();
  const after = (id: string): string[] => {
    for (let place = locate(def.steps, id); place; place = place.owner && locate(def.steps, place.owner.id)) {
      const next = place.list[place.index + 1];
      if (next) return [next.id];
      if (closesAfter(place.owner, place.branch)) break;
    }
    return [];
  };
  const any = async (ids: string[]): Promise<boolean> => {
    for (const id of ids) if (await visit(id)) return true;
    return false;
  };
  const visit = async (id: string): Promise<boolean> => {
    const step = locate(def.steps, id)?.step;
    if (!step || seen.has(id)) return false;
    seen.add(id);
    if (pays(step)) return true;
    if (stops(step) || step.kind === 'end') return false;
    if (step.kind === 'goto') return !!step.target && visit(step.target);
    if (step.kind === 'subprocess' && step.processId && !been.has(step.processId)) {
      been.add(step.processId);
      const inner = await child(step.processId);
      if (inner && (await paysAhead(inner, null, child, been))) return true;
    }
    const inside = branchesOf(step);
    return any(inside.length ? [...inside.flatMap((b) => (b.steps.length ? [b.steps[0].id] : [])), ...(inside.some((b) => !b.steps.length) ? after(id) : [])] : after(id));
  };
  if (from === null) return any(def.steps.slice(0, 1).map((s) => s.id));
  // Строки ещё обрабатываются: выплата может быть и внутри самого шага.
  return any(locate(def.steps, from)?.step.kind === 'each' ? [from] : after(from));
}

const refusal = (): AppError => humanOnly(tr('Дальше эта заявка сразу записывает расход, а платит только человек. Ничего не сделано.'));
const child = (tx: Db) => async (id: string): Promise<ProcessDef | null> => (await published(tx, id))?.def ?? null;

/** Есть ли среди только что сделанного расход или заявка, которая сама до него дойдёт. now() у одной транзакции одно, поэтому своё от чужого отличает время. */
async function paid(tx: Db): Promise<boolean> {
  // Свежее лежит в конце: просматривать весь журнал операций ради нескольких строк незачем.
  const spent = await tx`select 1 from (select created_at, kind from operations order by no desc limit 300) o where created_at = now() and kind = 'expense' limit 1`;
  if (spent.length) return true;
  const moved = await tx<{ process_id: string; version: number; state: State }[]>`select process_id, version, state from requests
    where id in (select request_id from (select request_id, at from request_log order by id desc limit 1000) l where at = now()) and status in ('active', 'error')`;
  // Вложенный процесс закончится сам, и тогда двинется тот, кто его запустил.
  const waits = [...RUNS, ...(moved.some((r) => r.state.tokens.some((t) => RUNS.includes(t.wait ?? ''))) ? ['child'] : [])];
  for (const r of moved) {
    const def = await loadDef(tx, r.process_id, r.version);
    for (const t of r.state.tokens) if (waits.includes(t.wait ?? '') && (await paysAhead(def, t.step, child(tx)))) return true;
  }
  return false;
}

/** «По дате в строке» запускается сам, когда дата наступит: отрепетировать нечего. Поменяли то, от чего зависит запуск, а процесс платит без человека, значит, это и есть выплата. */
async function paidByDate(tx: Db, events: { base: string; before: RowData | null; after: RowData | null }[]): Promise<boolean> {
  const dated = await tx<{ id: string }[]>`select p.id from processes p join process_versions v on v.process_id = p.id and v.version = p.published
    where p.archived_at is null and not p.is_block and v.def -> 'start' ->> 'kind' = 'date' and v.def -> 'start' ->> 'baseId' = any(${[...new Set(events.map((e) => e.base))]})`;
  for (const { id } of dated) {
    const def = await child(tx)(id);
    if (def?.start.kind !== 'date') continue;
    const { baseId, field, filter } = def.start;
    const moved = events.some((e) => e.base === baseId && !isEmpty(e.after?.[field]) && [field, ...filterFields(filter)].some((f) => !isDeepStrictEqual(e.before?.[f] ?? null, e.after?.[f] ?? null)));
    if (moved && (await paysAhead(def, null, child(tx)))) return true;
  }
  return false;
}

/** Строка запускает процессы уже после транзакции. Если среди них есть платящий, проводим эти события здесь, смотрим и отменяем. */
async function paidByRows(tx: Db): Promise<boolean> {
  const events = await tx<{ row: string; base: string; before: RowData | null; after: RowData | null }[]>`select payload ->> 'rowId' as row, payload ->> 'baseId' as base, payload -> 'before' as before, payload -> 'after' as after from (select * from outbox order by id desc limit 2000) o where created_at = now() and kind = 'row'`;
  if (!events.length) return false;
  if (await paidByDate(tx, events)) return true;
  let risky = (await tx`select 1 from timers where kind = 'change' and done_at is null and payload ->> 'rowId' = any(${events.map((e) => e.row)}) limit 1`).length > 0;
  const starts = risky ? [] : await tx<{ id: string }[]>`select p.id from processes p join process_versions v on v.process_id = p.id and v.version = p.published
    where p.archived_at is null and not p.is_block and v.def -> 'start' ->> 'kind' = 'row' and v.def -> 'start' ->> 'baseId' = any(${[...new Set(events.map((e) => e.base))]})`;
  for (const { id } of starts) {
    const def = await child(tx)(id);
    if (def && (risky = await paysAhead(def, null, child(tx)))) break;
  }
  if (!risky) return false;
  let found = false;
  const stop = new Error('rehearsal');
  try {
    await savepoint(tx, async (sp) => {
      for (let last = 0, left = 500; left; left--) {
        const [e] = await sp<{ id: number; kind: string; payload: unknown }[]>`select id, kind, payload from outbox where id > ${last} and created_at = now() and done_at is null and kind = any(${['row', 'engine_change', 'engine_run', 'engine_child']}) order by id limit 1`;
        if (!e) break;
        last = e.id;
        await handlerOf(e.kind)?.(sp, e.payload);
      }
      found = await paid(sp);
      throw stop;
    });
  } catch (e) {
    if (e !== stop) throw e;
  }
  return found;
}

/** Вызывается внутри транзакции операции, когда всё уже записано: ошибка отменяет её целиком. */
export async function noPayment(tx: Db): Promise<void> {
  if ((await paid(tx)) || (await paidByRows(tx))) throw refusal();
}
