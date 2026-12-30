// Задачи шагов «только кто сейчас на смене»: кто-то вышел на смену или ушёл с неё, и задачи переходят сами.
import { tr } from '@crm/shared/i18n';
import type { Sql } from '../../db.ts';
import { atomic } from '../engine/run.ts';
import { shiftTask } from '../engine/tasks.ts';
import { covered, onShift } from './duty.ts';

const BATCH = 200;
export async function shiftTick(sql: Sql): Promise<void> {
  const [any] = await sql`select (select 1 from tasks where status = 'open' and shift is not null limit 1) as tasks, (select 1 from timers where kind = 'shift' and done_at is null limit 1) as steps`;
  if (!any.tasks && !any.steps) return;
  const duty = await onShift(sql);
  const roles = await covered(sql, duty.on.values());
  // Шаги, у которых своей задачи ещё нет: выдача строк и решение нескольких человек. Движок повторит их в эту же секунду.
  if (any.steps && roles.length) await sql`update timers set fire_at = now() where kind = 'shift' and done_at is null and fire_at > now() and payload ->> 'key' = any(${roles})`;
  if (!any.tasks) return;
  const here = [...duty.on.keys(), ...duty.finishing];
  const list = await sql<{ id: string }[]>`select t.id from tasks t join requests r on r.id = t.request_id and r.status in ('active', 'error')
    where t.status = 'open' and t.shift is not null and case when t.assignee_id is not null then t.assignee_id <> all(${here}::uuid[])
      else (t.shift = 'wait') = (t.role_id::text || ':' || coalesce(t.team_id::text, '') = any(${roles})) end order by t.created_at, t.id limit ${BATCH}`;
  for (const t of list) await atomic(sql, (tx) => shiftTask(tx, t.id)).catch((e) => console.error(tr('Задача смены:'), e));
}
