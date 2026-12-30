// Уборка того, чей срок хранения вышел. Идёт понемногу и только в дежурном процессе: работе она мешать не должна.
import { setTimeout as sleep } from 'node:timers/promises';
import type { ServerRules } from '@crm/shared/health';
import type { Sql } from '../../db.ts';
import { loadWorkdays, minutesOf, zoned } from '../engine/time.ts';
import { loadRules } from './rules.ts';

/** За один заход, чтобы остановка сервера не ждала уборку. Остальное уберёт следующий. */
const PORTIONS = 10;

/** Пора ли убирать. Часы могут идти через полночь: с 22:00 до 06:00. */
export function sweepTime(hours: ServerRules['sweep']['hours'], minutes: number): boolean {
  if (!hours) return true;
  const [from, to] = [minutesOf(hours.from), minutesOf(hours.to)];
  return from < to ? minutes >= from && minutes < to : minutes >= from || minutes < to;
}

/** true: за этот заход убралось не всё. */
export async function sweepOld(sql: Sql, now = new Date()): Promise<boolean> {
  const { keep, sweep } = await loadRules(sql);
  const n = sweep.portion;
  if (sweep.hours && !sweepTime(sweep.hours, zoned(now, (await loadWorkdays(sql)).timezone).minutes)) return false;
  const days = (d: number) => sql`now() - make_interval(days => ${d})`;
  const months = (m: number) => sql`now() - make_interval(months => ${m})`;
  const jobs: (() => Promise<{ count: number }>)[] = [
    () => sql`delete from outbox where id in (select id from outbox where done_at < ${days(keep.events)} and (error is null or done_at < ${days(keep.failed)}) limit ${n})`,
    () => sql`delete from timers where id in (select id from timers where done_at < ${days(keep.events)} limit ${n})`,
    () => sql`delete from hits where key in (select key from hits where until < now() limit ${n})`,
    () => sql`delete from crashes where id in (select id from crashes where last_at < ${days(keep.failed)} limit ${n})`,
  ];
  // Номера уведомлений идут по времени, поэтому самое старое лежит в начале: искать его по всей таблице не нужно.
  if (keep.notices !== null) jobs.push(() => sql`delete from notifications where id in (select id from (select id, created_at from notifications order by id limit ${n}) x where created_at < ${days(keep.notices!)})`);
  if (keep.drafts !== null) jobs.push(() => sql`delete from drafts where id in (select id from drafts where task_id is null and updated_at < ${days(keep.drafts!)} limit ${n})`);
  if (keep.audit !== null) jobs.push(() => sql`delete from audit_log where id in (select id from audit_log where at < ${months(keep.audit!)} order by at limit ${n})`);
  // По смене состояния сотрудника и его ставки считают зарплату: такие записи остаются.
  if (keep.history !== null) jobs.push(() => sql`delete from row_history where id in (select id from row_history where at < ${months(keep.history!)} and not changes ?| array['st_status', 'st_rate', 'st_currency', 'st_rate_from'] limit ${n})`);
  let more = false;
  for (const job of jobs) {
    let left = PORTIONS;
    while ((await job()).count === n) {
      if (!--left) {
        more = true;
        break;
      }
      await sleep(50);
    }
  }
  return more;
}
