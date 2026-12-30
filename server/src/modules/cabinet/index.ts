// Личный кабинет, учёт рабочего времени и статистика. Файлы миграций: 11x.
import type { FastifyInstance } from 'fastify';
import { everySecond } from '../../core/events.ts';
import approvals from './approve.ts';
import './config-part.ts';
import './ops.ts';
import profile from './profile.ts';
import './source.ts';
import stats from './stats.ts';
import time, { syncHours, timeTick } from './time.ts';

export default async function cabinet(app: FastifyInstance) {
  await syncHours(app.sql);
  everySecond(timeTick);
  for (const part of [profile, time, approvals, stats]) await app.register(part);
}
