// Что сотруднику можно делать с процессом.
import type { ProcessDef } from '@crm/shared/process';
import { can, processGrant, type ProcessGrant } from '@crm/shared/rights';
import { allSteps } from '@crm/shared/tree';
import type { SessionUser } from '../../core/access.ts';

export interface ProcessOwner {
  id: string;
  kind_id: string;
  created_by: string | null;
  /** Описание работающей версии. */
  live: ProcessDef | null;
}
/** Права сотрудника на процесс. Свой процесс можно менять, даже если на вид процессов права нет. */
export function rightsOf(u: SessionUser, p: ProcessOwner): ProcessGrant & { sees: boolean } {
  const g = processGrant(u.access, p.id, p.kind_id);
  const mine = p.created_by === u.id && can(u.access, 'processes');
  // Роль может следить только за отдельными шагами: их заявки отдаёт движок.
  const watched = !!p.live && allSteps(p.live.steps).some((s) => 'watchers' in s && s.watchers.some((r) => u.roleIds.includes(r)));
  return { ...g, edit: g.edit || mine, sees: g.watch !== 'none' || watched };
}
