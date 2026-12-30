// Шаг «Ждать», пока изменится строка: за какими строками следит заявка, случилось ли нужное и что делать, когда вышел срок.
import type { RowData } from '@crm/shared/fields';
import { isEmpty } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import type { WaitStep } from '@crm/shared/process';
import { bad } from '../../core/errors.ts';
import { on } from '../../core/events.ts';
import { freshRows, loadBase, toRow, type RowRecord } from '../../core/rows.ts';
import { Run, type Token } from './run.ts';
import { addDue, momentText } from './time.ts';
import { rowTyped } from './values.ts';

/** За стольким числом строк одна заявка следит без труда. Больше бывает только по ошибке в настройке. */
const MAX_ROWS = 1000;

/** Строки, которые заявка уже знает: строка запуска, выданные, из шага «Строка в базе» или выбранные в поле. */
export async function knownRows(run: Run, target: string, baseId: string | null): Promise<string[]> {
  if (target === 'source') return run.rowId ? [run.rowId] : [];
  if (target === 'issued') return (await run.db<{ row_id: string }[]>`select distinct row_id from issued_rows where request_id = ${run.id} and base_id = ${baseId} and status <> 'returned'`).map((r) => r.row_id);
  if (target.startsWith('step:')) {
    const result = run.steps[target.slice(5)];
    return Array.isArray(result?.rowIds) ? result.rowIds.map(String) : result?.rowId ? [String(result.rowId)] : [];
  }
  const v = target.startsWith('ref:') ? run.values.look(target.slice(4)).value : undefined;
  return isEmpty(v) ? [] : [v].flat().map(String);
}

const gone = (step: WaitStep) => (step.baseId ? tr('Строка, за которой следит заявка, удалена. Верните её из корзины и повторите шаг') : tr('Строка, с которой началась заявка, удалена. Верните её из корзины и повторите шаг'));

/** Подходит ли эта строка сейчас. after: какой она стала в этом изменении, даже если её с тех пор поправили ещё раз. */
async function fits(run: Run, step: WaitStep, row: RowRecord, after: RowData = row.data): Promise<boolean> {
  const fields = await run.values.baseFields(row.baseId);
  return run.values.test(step.filter, (id) => rowTyped(fields, { ...row, data: after }, id));
}
/** Из нескольких строк нужны все или хватит любой. */
async function enough(run: Run, step: WaitStep, rows: RowRecord[]): Promise<boolean> {
  for (const r of rows) if ((await fits(run, step, r)) === (step.rows === 'any')) return step.rows === 'any';
  return step.rows !== 'any';
}
const read = async (run: Run, ids: string[], lock = false): Promise<RowRecord[]> => {
  const { db } = run;
  const rows = await db`select * from rows where id = any(${ids}::uuid[]) and deleted_at is null order by id ${lock ? db`for share` : db``}`;
  return freshRows(db, rows.map(toRow), (id) => run.values.baseFields(id));
};
/** Строки, за которыми заявка следит на этом месте. Они в таймерах, а не в самой заявке: когда две строки объединяют, таймер переходит к оставшейся. */
const watched = async (run: Run, token: Token): Promise<{ id: number; row: string }[]> =>
  [...(await run.db<{ id: number; row: string }[]>`select id, payload ->> 'rowId' as row from timers where request_id = ${run.id} and step_id = ${token.step} and visit = ${token.visit} and kind = 'change' and done_at is null and payload ? 'rowId'`)];

async function settle(run: Run, token: Token, step: WaitStep, came: boolean): Promise<void> {
  await run.stopTimers(token);
  run.steps[step.id] = { came };
  const branch = step.branches?.[came ? 0 : 1];
  return branch ? run.enter(token, step, branch.steps) : run.leave(token);
}

export async function waitChange(run: Run, token: Token, step: WaitStep): Promise<void> {
  const ids = [...new Set(await knownRows(run, step.target ?? 'source', step.baseId ?? null))];
  if (!ids.length) {
    if (!step.baseId) throw bad('Ждать нечего: заявка начата не со строки базы');
    throw bad(tr('Ждать нечего: строки базы «{name}» в заявке нет', { name: (await loadBase(run.db, step.baseId)).name }));
  }
  if (ids.length > MAX_ROWS) throw bad(tr('Следить сразу больше чем за {n} строками нельзя', { n: MAX_ROWS }));
  // Замок на строки: изменение, начатое одновременно с этим шагом, придёт событием уже после его сохранения.
  const rows = await read(run, ids, true);
  if (!rows.length) throw bad(gone(step));
  if (step.baseId && rows.some((r) => r.baseId !== step.baseId)) throw bad(tr('Эта строка не из базы «{name}»', { name: (await loadBase(run.db, step.baseId)).name }));
  if (await enough(run, step, rows)) {
    await run.log('wait', tr('Нужное изменение в строке уже есть, ждать не нужно'), { stepId: step.id });
    return settle(run, token, step, true);
  }
  // Шаг могли повторить после ошибки: прежние таймеры больше не нужны.
  await run.stopTimers(token);
  token.wait = 'change';
  for (const r of rows) await run.timer(token, 'change', 'infinity', { rowId: r.id });
  if (!step.within) return run.log('wait', tr('Ожидание изменения строки'), { stepId: step.id });
  const at = addDue(new Date(), step.within, run.workdays);
  await run.timer(token, 'change', at);
  await run.log('wait', tr('Ожидание изменения строки до {at}', { at: momentText(at, run.workdays.timezone) }), { stepId: step.id });
}

/** Срок вышел. Изменение могло случиться только что, а событие о нём ещё в очереди, поэтому строки проверяются ещё раз. */
export const changeLate = (run: Run, token: Token): Promise<void> => run.guard(token, async () => {
  const here = run.token(token.step, token.visit)!;
  const step = run.step(here.step) as WaitStep;
  await run.values.prepare(step);
  const rows = await read(run, (await watched(run, here)).map((x) => x.row));
  const came = rows.length > 0 && (await enough(run, step, rows));
  await run.log('wait', came ? tr('Строка изменилась как нужно, заявка идёт дальше') : tr('Нужного изменения строки не дождались'), { stepId: step.id });
  await settle(run, here, step, came);
});

/** Строка изменилась: проверяем, того ли ждала заявка. */
on('engine_change', async (tx, e: { timerId: number; after: RowData | null }) => {
  const [t] = await tx`select request_id, step_id, visit from timers where id = ${e.timerId}`;
  if (!t) return;
  const run = await Run.load(tx, t.request_id);
  const token = run.token(t.step_id, t.visit);
  if (!run.open || token?.wait !== 'change') return;
  const list = await watched(run, token);
  const mine = list.find((x) => x.id === e.timerId);
  if (!mine) return;
  const others = list.filter((x) => x !== mine).map((x) => x.row);
  const step = run.step(token.step) as WaitStep;
  if (!e.after) {
    if (!others.length) {
      await run.stopTimers(token);
      await run.fail(token, gone(step));
      return run.save();
    }
    await tx`update timers set done_at = now() where id = ${mine.id}`;
  }
  let moved = false;
  await run.guard(token, async () => {
    await run.values.prepare(step);
    if (e.after) {
      const [raw] = await tx`select * from rows where id = ${mine.row}`;
      if (!raw || !(await fits(run, step, toRow(raw), e.after))) return;
    }
    // Удалённая строка ничего не решает: всё зависит от тех, за которыми ещё следим.
    const rest = step.rows === 'any' && e.after ? [] : await read(run, others);
    if (rest.length ? !(await enough(run, step, rest)) : !e.after) return;
    moved = true;
    run.state.autos = 0;
    await run.log('wait', tr('Строка изменилась как нужно, заявка идёт дальше'), { stepId: step.id });
    await settle(run, run.token(t.step_id, t.visit)!, step, true);
  });
  if (moved || run.token(t.step_id, t.visit)?.wait === 'error') await run.go();
});
