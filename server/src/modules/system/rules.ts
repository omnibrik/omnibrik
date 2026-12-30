// Что компания выбрала для обновлений и копий: эти ответы читает и сама CRM, и служба на сервере.
import type { Hours } from '@crm/shared/choices';
import type { Lang } from '@crm/shared/i18n';
import { choicesOf } from '@crm/shared/choices';
import type { Db } from '../../db.ts';
import { instant, loadWorkdays, zoned } from '../engine/time.ts';
import { sweepTime } from '../health/sweep.ts';

export interface SystemRules {
  auto: boolean;
  look: 'day' | 'week' | 'never';
  tell: 'admin' | 'settings';
  keepBack: number;
  days: number;
  months: number | null;
  try: 'each' | 'week' | 'never';
  updateHours: Hours;
  /** Сейчас подходящее время, по часам компании. */
  mayUpdate: boolean;
  mayBackup: boolean;
  /** Сегодняшнее число у компании: по нему видно, делалась ли уже копия. */
  today: string;
  timezone: string;
  lang: Lang;
}
export async function systemRules(db: Db, now = new Date()): Promise<SystemRules> {
  const saved = Object.fromEntries((await db<{ key: string; value: Record<string, unknown> }[]>`select key, value from settings where key in ('choices', 'brand')`).map((x) => [x.key, x.value]));
  const c = choicesOf(saved.choices);
  const { timezone } = await loadWorkdays(db);
  const { date, minutes } = zoned(now, timezone);
  return {
    auto: c.updateAuto, look: c.updateLook, tell: c.updateTell, keepBack: c.updateBack, days: c.backupDays, months: c.backupMonths, try: c.backupTry, updateHours: c.updateHours,
    mayUpdate: sweepTime(c.updateHours, minutes), mayBackup: sweepTime(c.backupHours, minutes), today: date, timezone, lang: saved.brand?.lang === 'en' ? 'en' : 'ru',
  };
}
/** Ближайшее начало часов, на которые назначают обновление «на ночь». */
export function nextNight(r: Pick<SystemRules, 'updateHours' | 'timezone' | 'mayUpdate'>, now = new Date()): Date {
  if (r.mayUpdate) return now;
  const on = (days: number) => instant(zoned(new Date(now.getTime() + days * 86_400_000), r.timezone).date, r.updateHours.from, r.timezone);
  return on(0) > now ? on(0) : on(1);
}
