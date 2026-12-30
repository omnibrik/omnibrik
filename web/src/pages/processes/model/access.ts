// Кто из заполняющих форму не видит связанную базу и поэтому не сможет выбрать в ней строку.
import type { AccessRow } from '@crm/shared/builder';
import type { Directory } from '@crm/shared/directory';
import type { Executor, ProcessDef } from '@crm/shared/process';
import type { BaseGrant } from '@crm/shared/rights';

/** GET /api/grants?object=base&objectId=… : своя запись базы и правило по умолчанию «*». */
export interface BaseGrantRow { roleId: string; objectId: string; rights: BaseGrant }

/** who: исполнитель шага; 'start': те, кому можно запускать процесс. Возвращает названия ролей и имена сотрудников. */
export function cannotSee(who: Executor | 'start' | null, baseId: string, def: ProcessDef, d: Pick<Directory, 'roles' | 'users' | 'teams'>, access: AccessRow[], grants: BaseGrantRow[]): string[] {
  const sees = (roleId: string) => {
    if (access.find((r) => r.roleId === roleId)?.admin) return true;
    const of = (objectId: string) => grants.find((g) => g.roleId === roleId && g.objectId === objectId)?.rights;
    return ((of(baseId) ?? of('*'))?.view ?? 'none') !== 'none';
  };
  const roles = (ids: string[]) => d.roles.filter((r) => ids.includes(r.id) && !sees(r.id)).map((r) => r.name);
  // У сотрудника несколько ролей, и доступ любой из них действует.
  const people = (ids: (string | null)[]) => d.users.filter((u) => u.active && ids.includes(u.id) && !u.roleIds.some(sees)).map((u) => u.name);

  if (who === 'start' || (who?.kind === 'starter' && def.start.kind === 'button')) return roles(access.filter((r) => r.admin || (r.own ?? r.inherited).start).map((r) => r.roleId));
  if (who?.kind === 'role') return roles([who.roleId]);
  if (who?.kind === 'user') return people([who.userId]);
  if (who?.kind === 'lead' && who.of !== undefined) return people(d.teams.map((t) => t.leadId));
  if (who?.kind === 'lead') return people(d.teams.filter((t) => !def.teams || def.teams.includes(t.id)).map((t) => t.leadId));
  return [];
}
