// Названия шагов и причины словами: одни и те же для экрана, уведомления и агента.
import { whyText, type StepProblem, type StepWhy, type Why } from '@crm/shared/watch';
import { tr } from '@crm/shared/i18n';
import { locate } from '@crm/shared/tree';
import type { Db } from '../../db.ts';
import { loadDef } from '../engine/defs.ts';
import { stepName } from '../engine/steps.ts';
import { seesAll, type Sight } from './rules.ts';

/** Название шага в той версии процесса, по которой идёт заявка. */
export async function nameOfStep(db: Db, processId: string, version: number | null, stepId: string): Promise<string> {
  const step = version === null ? undefined : locate((await loadDef(db, processId, version)).steps, stepId)?.step;
  if (step) return stepName(step);
  // Шаг убрали из новой версии, а заявки прошлой по нему ещё шли.
  const [old] = await db<{ version: number }[]>`select version from process_versions where process_id = ${processId} and version is distinct from ${version} and def::text like ${`%"id": "${stepId}"%`} order by version desc limit 1`;
  const found = old && locate((await loadDef(db, processId, old.version)).steps, stepId)?.step;
  return found ? stepName(found) : tr('Шаг из прошлой версии');
}

export interface CaseRow {
  id: string;
  process_id: string;
  request_id: string | null;
  token: number | null;
  step_id: string;
  kind: Why | StepWhy;
  data: Record<string, unknown>;
}

/** Открытые проблемы самих шагов. Только в процессах, где человек видит все заявки. */
export async function stepProblems(db: Db, sight: Sight, processId?: string, only?: string[]): Promise<StepProblem[]> {
  const list = await db<(CaseRow & { published: number | null })[]>`select c.*, p.published from watch_cases c join processes p on p.id = c.process_id and p.archived_at is null
    where c.request_id is null and c.closed_at is null ${processId ? db`and c.process_id = ${processId}` : db``} ${only ? db`and c.process_id = any(${only}::uuid[])` : db``} order by (c.data ->> 'bad')::float8 / (c.data ->> 'all')::float8 desc`;
  const out: StepProblem[] = [];
  for (const c of list) {
    if (!seesAll(sight, c.process_id)) continue;
    const step = await nameOfStep(db, c.process_id, c.published, c.step_id);
    out.push({
      processId: c.process_id, stepId: c.step_id, step, why: c.kind as StepWhy, text: whyText({ kind: c.kind, step, data: c.data }, 0, null, 1), all: Number(c.data.all), bad: Number(c.data.bad),
      usual: typeof c.data.usual === 'number' ? c.data.usual : null,
    });
  }
  return out;
}
