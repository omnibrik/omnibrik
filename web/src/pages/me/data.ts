// Общее для кабинета: даты, время по часам компании, периоды графика.
import { useEffect, useState } from 'react';
import { locale, tr } from '@crm/shared/i18n';
import { addDays, nextStep, startOf, stepLabel, type DateStep, type PeriodKind, type Range } from '@crm/shared/report';
import { can, ledFor } from '@crm/shared/rights';
import { minutesText, statText, type StatId, type TimeNow, type WorkDay } from '@crm/shared/worktime';
import { useGet } from '../../app/api';
import { useMe } from '../../app/session';
import { duration } from '../reports/data';

export const TIME = ['/time'];
/** Из чего складываются ответы кабинета: имя и фото видны ещё в меню и в списках людей. */
export const CABINET = ['/cabinet', '/me', '/directory'];
export const useTimeNow = () => useGet<TimeNow>('/time/now', { staleTime: 5 * 60_000 });
/** Чужое время открыто тем, кому дали право «Учёт времени», и руководителю, если его роль это даёт. */
export function useSeesTime(): boolean {
  const { access } = useMe();
  return can(access, 'time') || ledFor(access, 'time', 'hours').length > 0;
}
export const useSetsAway = (): boolean => ledFor(useMe().access, 'away').length > 0;
export function useSeesTeam(): boolean {
  const time = useSeesTime();
  const away = useSetsAway();
  return time || away;
}
/** Перерисовывает раз в полминуты: идущая смена растёт на глазах. */
export function useTick(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [on]);
  return now;
}

const date = (d: string, o: Intl.DateTimeFormatOptions) => new Date(`${d}T00:00:00Z`).toLocaleDateString(locale(), { ...o, timeZone: 'UTC' });
export const dayName = (d: string) => date(d, { weekday: 'short', day: 'numeric', month: 'long' });
export const dayShort = (d: string) => date(d, { day: 'numeric', month: 'long' });
export const dayTitle = (d: string) => { const s = date(d, { weekday: 'long', day: 'numeric', month: 'long' }); return s[0].toUpperCase() + s.slice(1); };
export const weekdayShort = (d: string) => date(d, { weekday: 'short' });
export const atClock = (iso: string, timezone: string) => new Date(iso).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit', timeZone: timezone });
/** Среднее время задачи пишем так же, как отчёты: одно число нигде не выглядит по-разному. */
export const stat = (id: StatId, v: number | null) => (id === 'hours' && v !== null ? duration(v) : statText(id, v));

/** Исправить можно время за этот и прошлый месяц: о более раннем зарплата уже не предупредит. */
export const fixable = (d: Pick<WorkDay, 'day' | 'state'>, today: string) => d.state !== 'open' && d.day <= today && d.day >= nextStep(startOf(today, 'month'), 'month', -1);

export type Scale = 'days' | 'weeks' | 'months';
const WEEKS = 12;
export function rangeFor(scale: Scale, at: string): Range {
  const [step, from, n]: [DateStep, string, number] = scale === 'days' ? ['month', startOf(at, 'month'), 1] : scale === 'months' ? ['year', startOf(at, 'year'), 1] : ['week', nextStep(startOf(at, 'week'), 'week', 1 - WEEKS), WEEKS];
  return { from, to: addDays(nextStep(from, step, n), -1) };
}
export const moveBy = (scale: Scale, at: string, n: number): string => (scale === 'days' ? nextStep(startOf(at, 'month'), 'month', n) : scale === 'months' ? nextStep(startOf(at, 'year'), 'year', n) : nextStep(at, 'week', n * WEEKS));

export interface Bucket {
  /** Первый день: по нему открывают подробности. */
  key: string;
  label: string;
  full: string;
  minutes: number;
  days: WorkDay[];
}
export function bucketsOf(scale: Scale, days: WorkDay[]): Bucket[] {
  const step: DateStep = scale === 'days' ? 'day' : scale === 'weeks' ? 'week' : 'month';
  const groups = new Map<string, WorkDay[]>();
  for (const d of days) {
    const key = startOf(d.day, step);
    groups.set(key, [...(groups.get(key) ?? []), d]);
  }
  return [...groups].map(([key, list]) => ({
    key, days: list, minutes: list.reduce((s, d) => s + d.minutes, 0),
    label: scale === 'days' ? String(Number(key.slice(8))) : scale === 'weeks' ? date(key, { day: 'numeric', month: 'short' }) : date(key, { month: 'short' }).replace('.', ''),
    full: scale === 'days' ? dayName(key) : scale === 'weeks' ? tr('{from} – {to}', { from: dayShort(key), to: dayShort(addDays(key, 6)) }) : stepLabel(key, 'month'),
  }));
}

/** «8 ч вместо 3 ч»: что просили исправить. */
export const spanText = (v: { minutes: number; from?: string; to?: string; rest?: number }) =>
  v.from && v.to ? (v.rest ? tr('{from}–{to}, перерыв {rest}: {total}', { from: v.from, to: v.to, rest: minutesText(v.rest), total: minutesText(v.minutes) }) : tr('{from}–{to}: {total}', { from: v.from, to: v.to, total: minutesText(v.minutes) })) : minutesText(v.minutes);

export const STAT_PERIODS: PeriodKind[] = ['week', 'last_week', 'month', 'last_month', 'quarter', 'last_quarter', 'year', 'days30', 'custom'];
export const periodQuery = (p: { kind: PeriodKind; from?: string | null; to?: string | null }) => (p.kind === 'custom' ? `kind=custom&from=${p.from}&to=${p.to}` : `kind=${p.kind}`);
