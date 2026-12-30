// График смен. Файлы миграций: 13x и 370.
import type { FastifyInstance } from 'fastify';
import { everySecond } from '../../core/events.ts';
import type { Sql } from '../../db.ts';
import { registerPlan } from '../cabinet/plan.ts';
import { atomic } from '../engine/run.ts';
import board from './board.ts';
import { checkBookings } from './bookings.ts';
import './config-part.ts';
import { planDays } from './facts.ts';
import './ops.ts';
import { expireAsks } from './self.ts';
import settings from './settings.ts';
import { shiftTick } from './tasks.ts';

const next = new WeakMap<Sql, number>();
/** Раз в минуту: обмены, о которых не успели договориться, и старые записи, которые больше не понадобятся. */
export async function askTick(sql: Sql): Promise<void> {
  if ((next.get(sql) ?? 0) > Date.now()) return;
  next.set(sql, Date.now() + 60_000);
  await atomic(sql, (tx) => expireAsks(tx));
  // Отпуск, увольнение и смена роли тоже снимают человека с записей, а графика они не касаются.
  await atomic(sql, checkBookings);
  await sql`delete from shift_edits where created_at < now() - interval '7 days'`;
  await sql`delete from shift_cuts where until < now() - interval '1 day'`;
}

export default async function shifts(app: FastifyInstance) {
  everySecond(shiftTick);
  everySecond(askTick);
  registerPlan(planDays);
  for (const part of [settings, board]) await app.register(part);
}
