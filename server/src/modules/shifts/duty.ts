// Кто сейчас на смене и когда чья смена. Этим пользуются движок, календарь и «Кто есть кто», поэтому из движка здесь только часы компании.
import { RULES, type ShiftRules } from '@crm/shared/shifts';
import { TIME_DEFAULT, trackedBy, type TimeSettings } from '@crm/shared/worktime';
import { sqlZone } from '../../core/lang.ts';
import type { Db, Fragment } from '../../db.ts';
import { loadWorkdays, nextDate, zoned, type Span } from '../engine/time.ts';

const f = (x: unknown) => x as Fragment;
/** Настоящие начало и конец смены. table: псевдоним таблицы с day, from_at и to_at. */
export const startSql = (db: Db, tz: string, table = 's'): Fragment => f(db`((${db(table)}.day + ${db(table)}.from_at) at time zone ${sqlZone(tz)}::text)`);
export const endSql = (db: Db, tz: string, table = 's'): Fragment =>
  f(db`((${db(table)}.day + ${db(table)}.to_at + case when ${db(table)}.to_at <= ${db(table)}.from_at then interval '1 day' else interval '0' end) at time zone ${sqlZone(tz)}::text)`);

export async function loadRules(db: Db): Promise<ShiftRules> {
  const [r] = await db<{ value: Partial<ShiftRules> }[]>`select value from settings where key = 'shifts'`;
  return { ...RULES, ...r?.value, checks: { ...RULES.checks, ...r?.value.checks } };
}

export interface OnShift {
  id: string;
  teamId: string | null;
  roleIds: string[];
  since: Date;
  /** Конец по графику. null: вышел вне графика. */
  until: Date | null;
  resting: boolean;
}
export interface Duty {
  on: Map<string, OnShift>;
  /** Смена только что кончилась: начатую задачу человек ещё может доделать, новых не получает. */
  finishing: Set<string>;
}
/**
 * Где смену отмечают кнопкой, на смене тот, кто её нажал: по графику человек мог и не выйти. Где не отмечают или компания так решила, действует опубликованный график.
 * Отпускник и заблокированный на смене не бывают.
 */
export async function onShift(db: Db, now = new Date()): Promise<Duty> {
  const { timezone } = await loadWorkdays(db);
  const { date: today } = zoned(now, timezone);
  const { keep, duty: by } = await loadRules(db);
  const [t] = await db<{ value: Partial<TimeSettings> }[]>`select value from settings where key = 'time'`;
  const settings = { ...TIME_DEFAULT, ...t?.value };
  const [start, end] = [startSql(db, timezone), endSql(db, timezone)];
  const rows = await db`with near as (
      select s.user_id, ${start} as start_at, ${end} as end_at from shifts s where s.user_id is not null and s.day between ${nextDate(today, -2)}::date and ${today}::date),
    plan as (
      select user_id, min(start_at) filter (where start_at <= ${now} and end_at > ${now}) as since, max(end_at) filter (where start_at <= ${now} and end_at > ${now}) as until,
        coalesce(bool_or(end_at <= ${now} and end_at > ${now}::timestamptz - make_interval(mins => ${keep})), false) as finishing from near group by user_id)
    select u.id, u.team_id, array(select role_id::text from user_roles where user_id = u.id) as roles, p.since, p.until, coalesce(p.finishing, false) as finishing, w.started_at,
      coalesce(w.breaks -> -1 ? 'from' and w.breaks -> -1 ->> 'to' is null, false) as resting,
      exists (select 1 from shift_cuts c where c.user_id = u.id and c.until > ${now} and (w.id is null or c.at >= w.started_at)) as cut
    from users u left join plan p on p.user_id = u.id left join work_shifts w on w.user_id = u.id and w.ended_at is null
    where u.status = 'active' and (p.since is not null or p.finishing or w.id is not null) and not coalesce(u.away_from <= ${today}::date and coalesce(u.away_until, 'infinity') >= ${today}::date, false)`;
  const duty: Duty = { on: new Map(), finishing: new Set() };
  for (const r of rows) {
    const button = by === 'button' && trackedBy(settings, r.roles).shifts;
    if (button ? r.started_at && (!r.cut || r.since) : r.since) duty.on.set(r.id, { id: r.id, teamId: r.team_id, roleIds: r.roles, since: button ? r.started_at : r.since, until: r.until, resting: button && r.resting });
    else if (!button && r.finishing && !r.cut) duty.finishing.add(r.id);
  }
  return duty;
}

/** Опубликованные смены людей как промежутки времени: от вчерашних и на два месяца вперёд. */
export async function spansOf(db: Db, userIds: string[], from: Date, days = 62): Promise<Span[]> {
  if (!userIds.length) return [];
  const { timezone } = await loadWorkdays(db);
  const { date } = zoned(from, timezone);
  const rows = await db<{ a: Date; b: Date }[]>`select ${startSql(db, timezone)} as a, ${endSql(db, timezone)} as b from shifts s
    where s.user_id = any(${userIds}::uuid[]) and s.day between ${nextDate(date, -2)}::date and ${nextDate(date, days)}::date order by 1`;
  return rows.map((r) => ({ from: r.a.getTime(), to: r.b.getTime() }));
}
/** Опубликованные смены каждого из этих людей вокруг промежутка. Смены встык это одно рабочее время. roles: смена в другой роли не считается, смена без роли подходит. */
export async function shiftsOf(db: Db, userIds: string[], from: Date, to: Date, roles: string[] | null): Promise<Map<string, Span[]>> {
  const out = new Map<string, Span[]>();
  if (!userIds.length) return out;
  const { timezone } = await loadWorkdays(db);
  const rows = await db<{ user_id: string; a: Date; b: Date }[]>`select s.user_id, ${startSql(db, timezone)} as a, ${endSql(db, timezone)} as b from shifts s
    where s.user_id = any(${userIds}::uuid[]) and (${roles}::uuid[] is null or s.role_id is null or s.role_id = any(${roles}::uuid[]))
      and s.day between ${nextDate(zoned(from, timezone).date, -2)}::date and ${nextDate(zoned(to, timezone).date, 1)}::date order by 2, 3`;
  for (const r of rows) {
    const own = out.get(r.user_id) ?? [];
    const last = own.at(-1);
    if (last && r.a.getTime() <= last.to) last.to = Math.max(last.to, r.b.getTime());
    else own.push({ from: r.a.getTime(), to: r.b.getTime() });
    out.set(r.user_id, own);
  }
  return out;
}
/** Когда ближайшая смена у кого-то из этих людей. null: в графике её нет. */
export async function nextShift(db: Db, userIds: string[], after = new Date()): Promise<{ userId: string; at: Date } | null> {
  if (!userIds.length) return null;
  const { timezone } = await loadWorkdays(db);
  const { date } = zoned(after, timezone);
  const [r] = await db<{ user_id: string; at: Date }[]>`select s.user_id, ${startSql(db, timezone)} as at from shifts s
    where s.user_id = any(${userIds}::uuid[]) and s.day >= ${nextDate(date, -1)}::date and ${startSql(db, timezone)} > ${after} order by at limit 1`;
  return r ? { userId: r.user_id, at: r.at } : null;
}

/** Роль в команде, как её ищут задачи: «роль:» без команды означает любую. */
export const shiftKey = (roleId: string | null, teamId: string | null): string => `${roleId ?? ''}:${teamId ?? ''}`;
/** Какие роли каких команд сейчас закрыты людьми на смене. Команда отдела закрыта и людьми команд внутри него. */
export async function covered(db: Db, on: Iterable<OnShift>): Promise<string[]> {
  const people = [...on];
  if (!people.length) return [];
  const parents = new Map((await db<{ id: string; parent_id: string | null }[]>`select id, parent_id from teams`).map((t) => [t.id, t.parent_id]));
  const out = new Set<string>();
  for (const p of people) {
    const up: string[] = [];
    for (let id = p.teamId; id && !up.includes(id); id = parents.get(id) ?? null) up.push(id);
    for (const role of p.roleIds) for (const team of [null, ...up]) out.add(shiftKey(role, team));
  }
  return [...out];
}
