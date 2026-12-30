// Запись о пробной копии в рабочей системе. Копия всегда одна.
import type { CopyOptions, CopyState } from '@crm/shared/sandbox';
import type { Db } from '../../db.ts';
import type { Docs } from '../config/engine.ts';

export interface CopyRow {
  status: 'making' | 'ready' | 'broken';
  /** Имя базы копии. */
  db: string;
  stage: string;
  error: string | null;
  options: CopyOptions;
  notes: string[];
  made_at: Date;
  /** Имя: внутри копии у этого человека другое. */
  made_by: string | null;
}
export async function loadCopy(db: Db): Promise<CopyRow | null> {
  const [c] = await db<CopyRow[]>`select status, db, stage, error, options, notes, made_at, (select name from users where id = made_by) as made_by from sandbox_copy`;
  return c ?? null;
}
/** Настройка на день создания: рабочей системы и самой копии. */
export async function loadOrigins(db: Db): Promise<{ live: Docs; copy: Docs; madeAt: Date }> {
  const [c] = await db<{ live_doc: Docs; copy_doc: Docs; made_at: Date }[]>`select live_doc, copy_doc, made_at from sandbox_copy`;
  return { live: c.live_doc, copy: c.copy_doc, madeAt: c.made_at };
}
const PAUSE = 10 * 60_000;
let marked = 0;
/** В копию зашли. Записывать чаще раза в десять минут незачем: счёт идёт на дни. */
export async function markUsed(db: Db): Promise<void> {
  if (Date.now() - marked < PAUSE) return;
  marked = Date.now();
  await db`update sandbox_copy set used_at = now()`;
}
export const stateOf = (c: CopyRow | null, running: boolean): CopyState => ({
  status: c?.status ?? 'none', stage: c?.status === 'making' ? c.stage : null, error: c?.error ?? null, madeAt: c?.made_at.toISOString() ?? null, madeBy: c?.made_by ?? null, options: c?.options ?? null, notes: c?.notes ?? [], running,
});
