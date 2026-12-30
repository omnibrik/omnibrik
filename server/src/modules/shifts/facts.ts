// План и факт: кто опоздал, ушёл раньше, не вышел или переработал. Факт берётся из учёта времени, своего здесь не хранится.
import { addDays } from '@crm/shared/report';
import { isAwayOn, marksOf, type BoardPerson, type ShiftFact, type ShiftRules } from '@crm/shared/shifts';
import { trackedBy, type PlanDay } from '@crm/shared/worktime';
import type { SessionUser } from '../../core/access.ts';
import type { Db, Fragment } from '../../db.ts';
import { sees } from '../cabinet/sheet.ts';
import { loadTime, toShift } from '../cabinet/time.ts';
import { loadWorkdays, zoned } from '../engine/time.ts';
import { minutesOf, published, type Stored } from './store.ts';

const f = (x: unknown) => x as Fragment;
const pad = (n: number) => String(n).padStart(2, '0');
/** ЧЧ:ММ по часам компании. */
export function clockAt(ms: number, tz: string): string {
  const m = Math.floor(zoned(new Date(ms), tz).minutes);
  return `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
}
const HOUR = 3_600_000;
/** Насколько раньше или позже плана человек может прийти, чтобы это всё ещё была та же смена. */
const NEAR = 3 * HOUR;
interface Work {
  start: number;
  end: number | null;
  minutes: number;
  byShift: boolean;
}

/** По активности: первое и последнее действие около смены. Считает база, чтобы не возить сами отметки. */
async function activity(db: Db, list: Stored[]): Promise<Map<string, Work>> {
  if (!list.length) return new Map();
  const rows = await db<{ id: string; first: Date; last: Date; minutes: number }[]>`
    select p.id, min(d.starts_at + make_interval(mins => x.i + position(B'1' in c.cut) - 1)) as first, max(d.starts_at + make_interval(mins => x.i + length(rtrim(c.cut::text, '0')))) as last, sum(bit_count(c.cut))::int as minutes
    from unnest(${list.map((s) => s.id)}::text[], ${list.map((s) => s.userId!)}::uuid[], ${list.map((s) => new Date(s.start.getTime() - NEAR).toISOString())}::timestamptz[], ${list.map((s) => new Date(s.end.getTime() + NEAR).toISOString())}::timestamptz[], ${list.map((s) => s.day)}::date[]) as p(id, user_id, a, b, day)
    join work_days d on d.user_id = p.user_id and d.day between p.day - 1 and p.day + 2
    cross join lateral (select greatest(0, least(1500, ceil(extract(epoch from p.a - d.starts_at) / 60)))::int as i, greatest(0, least(1500, floor(extract(epoch from p.b - d.starts_at) / 60)))::int as j) x
    cross join lateral (select substring(d.marks from x.i + 1 for greatest(0, x.j - x.i)) as cut) c
    where x.j > x.i and bit_count(c.cut) > 0 group by p.id`;
  return new Map(rows.map((r) => [r.id, { start: r.first.getTime(), end: r.last.getTime(), minutes: r.minutes, byShift: false }]));
}

/** null: учёт времени не ведётся или закрыт смотрящему. Смены берутся опубликованные: по черновику никого не судят. */
export async function factsFor(db: Db, u: SessionUser, people: BoardPerson[], range: { from: string; to: string }, rules: ShiftRules, now = new Date()): Promise<ShiftFact[] | null> {
  const settings = await loadTime(db);
  const open = (settings.activity || settings.shifts ? people : []).flatMap((p) => {
    const by = trackedBy(settings, p.roleIds);
    return sees(u, p) && (by.shifts || by.activity) ? [{ ...p, button: by.shifts }] : [];
  });
  if (!open.length) return null;
  const ids = open.map((p) => p.id);
  const { timezone } = await loadWorkdays(db);
  const plans = Map.groupBy(await published(db, timezone, f(db`s.user_id = any(${ids}::uuid[]) and s.day between ${range.from}::date and ${range.to}::date`)), (s) => s.userId!);
  const works = Map.groupBy(await db`select * from work_shifts where user_id = any(${ids}::uuid[]) and day between ${addDays(range.from, -1)}::date and ${addDays(range.to, 1)}::date order by started_at`, (w) => w.user_id as string);
  // Пока учёт не вели, «не вышел» сказать не о ком.
  const [{ day: since }] = await db<{ day: string | null }[]>`select min(x.day)::text as day from unnest(${ids}::uuid[]) as p(id) cross join lateral (select least((select min(day) from work_days where user_id = p.id), (select min(day) from work_shifts where user_id = p.id)) as day) x`;
  const byActivity = await activity(db, open.filter((p) => !p.button).flatMap((p) => plans.get(p.id) ?? []).filter((s) => s.start <= now));
  const at = (ms: number) => clockAt(ms, timezone);
  const out: ShiftFact[] = [];
  for (const p of open) {
    const plan = plans.get(p.id) ?? [];
    const found = new Map<string, Work>();
    for (const w of works.get(p.id) ?? []) {
      const [start, end] = [w.started_at.getTime(), w.ended_at?.getTime() ?? now.getTime()];
      const overlap = (s: Stored) => Math.min(end, s.end.getTime() + NEAR) - Math.max(start, s.start.getTime() - NEAR);
      const inside = (s: Stored) => Math.max(0, Math.min(end, s.end.getTime()) - Math.max(start, s.start.getTime()));
      const best = plan.filter((s) => overlap(s) > 0).sort((a, b) => inside(b) - inside(a) || overlap(b) - overlap(a))[0];
      const { minutes } = toShift(w, now);
      const work: Work = { start, end: w.ended_at ? end : null, minutes, byShift: true };
      const old = best && found.get(best.id);
      // Человек уходил и вернулся: одна смена из двух кусков.
      if (best) found.set(best.id, old ? { start: Math.min(old.start, start), end: old.end === null || work.end === null ? null : Math.max(old.end, work.end), minutes: old.minutes + minutes, byShift: true } : work);
      else if (w.day >= range.from && w.day <= range.to) out.push({ shiftId: null, userId: p.id, day: w.day, from: at(start), to: work.end === null ? null : at(work.end), minutes, marks: marksOf(null, work, now.getTime(), rules) });
    }
    for (const s of plan) {
      const work = found.get(s.id) ?? byActivity.get(s.id) ?? null;
      const away = isAwayOn(p.away, s.day);
      if (s.start > now && !work) continue;
      const marks = !work && (away || !since || s.day < since) ? [] : marksOf({ start: s.start.getTime(), end: s.end.getTime(), minutes: minutesOf(s) }, work, now.getTime(), rules);
      if (work || marks.length) out.push({ shiftId: s.id, userId: p.id, day: s.day, from: work && at(work.start), to: work?.end ? at(work.end) : null, minutes: work?.minutes ?? 0, marks });
    }
  }
  return out;
}

/** План для табеля и кабинета. Смен в день бывает две: тогда с начала первой до конца последней, а минуты только рабочие. */
export async function planDays(db: Db, userIds: string[], from: string, to: string): Promise<Map<string, Map<string, PlanDay>>> {
  const out = new Map<string, Map<string, PlanDay>>();
  if (!userIds.length) return out;
  const { timezone } = await loadWorkdays(db);
  const last = new Map<string, number>();
  for (const s of await published(db, timezone, f(db`s.user_id = any(${userIds}::uuid[]) and s.day between ${from}::date and ${to}::date`))) {
    const days = out.get(s.userId!) ?? new Map<string, PlanDay>();
    out.set(s.userId!, days);
    const [old, key] = [days.get(s.day), `${s.userId}:${s.day}`];
    const end = s.end.getTime();
    days.set(s.day, { from: old?.from ?? s.from, to: old && last.get(key)! >= end ? old.to : s.to, minutes: (old?.minutes ?? 0) + minutesOf(s) });
    last.set(key, Math.max(last.get(key) ?? 0, end));
  }
  return out;
}
