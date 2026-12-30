// Сроки по часам смены: «2 часа» идут, только пока у исполнителя смена. У свободной задачи считается смена любого, кто может её взять.
import type { Due } from '@crm/shared/process';
import type { Db } from '../../db.ts';
import { addShift, shiftPassed, type Workdays } from '../engine/time.ts';
import { spansOf } from './duty.ts';

export interface ShiftDue {
  due_at: Date;
  shift_left: number;
  shift_from: Date;
}
export async function startDue(db: Db, due: Due, who: string[], w: Workdays, now = new Date()): Promise<ShiftDue> {
  const left = due.n * (due.unit === 'hour' ? 60 : 1);
  return { due_at: addShift(now, left, await spansOf(db, who, now), w), shift_left: left, shift_from: now };
}
/** Задача перешла к другим людям: прошедшее по прежней смене вычитается, остаток идёт по новой. */
export async function passDue(db: Db, t: { shift_left: number; shift_from: Date }, from: string[], to: string[], w: Workdays, now = new Date()): Promise<ShiftDue> {
  const used = shiftPassed(t.shift_from, now, await spansOf(db, from, t.shift_from), w);
  const left = Math.max(0, t.shift_left - used);
  return { due_at: addShift(now, left, await spansOf(db, to, now), w), shift_left: left, shift_from: now };
}
/** График поменяли: сроки, которые считаются по нему, сдвигаются вместе со сменами. */
export async function recountDue(db: Db, w: Workdays): Promise<void> {
  const list = await db<{ id: string; assignee_id: string | null; shift_left: number; shift_from: Date; due_at: Date; pool: string[] }[]>`
    with recursive inside as (select id as top, id from teams union select i.top, t.id from teams t join inside i on t.parent_id = i.id)
    select t.id, t.assignee_id, t.shift_left, t.shift_from, t.due_at, case when t.assignee_id is null then array(select u.id::text from users u join user_roles ur on ur.user_id = u.id and ur.role_id = t.role_id
      where u.status = 'active' and (t.team_id is null or u.team_id in (select id from inside where top = t.team_id))) else '{}' end as pool
    from tasks t where t.status = 'open' and t.shift_left is not null order by t.id for update of t`;
  for (const t of list) {
    const at = addShift(t.shift_from, t.shift_left, await spansOf(db, t.assignee_id ? [t.assignee_id] : t.pool, t.shift_from), w);
    if (at.getTime() !== t.due_at?.getTime()) await db`update tasks set due_at = ${at}, late_at = case when ${at}::timestamptz > now() then null else late_at end where id = ${t.id}`;
  }
}
