// Табель: сколько отработано, что одобрено и что ждёт. Считает одно и то же место для сотрудника, руководителя, зарплаты и выгрузки.
import { tr } from '@crm/shared/i18n';
import { addDays, daysBetween, type Range } from '@crm/shared/report';
import { can, isAdmin, leadsFor, ledFor } from '@crm/shared/rights';
import { BREAK_FROM, decimalHours, trackedBy, type DayState, type FixValue, type FixView, type SheetDay, type SheetPerson, type SheetReply, type WorkDay, type WorkReply, type WorkTotals } from '@crm/shared/worktime';
import type { SessionUser } from '../../core/access.ts';
import { choiceOf } from '../../core/choices.ts';
import { bad, forbidden } from '../../core/errors.ts';
import { byAlphabet } from '../../core/lang.ts';
import type { Db, Fragment } from '../../db.ts';
import { instant, loadWorkdays, minutesOf, weekday, zoned, type Workdays } from '../engine/time.ts';
import { hasPlan, planOf } from './plan.ts';
import { DAY_BITS, loadTime, toShift } from './time.ts';

const MINUTE = 60_000;

// ——— Кто чьё время видит ———

export interface Target {
  id: string;
  name: string;
  teamId: string | null;
}
/** Одобряет и исправляет руководитель. Себе только по правилу компании (self), а администратор может всегда: над ним никого нет. */
export const manages = (u: SessionUser, p: Target, self: boolean): boolean => isAdmin(u.access) || ((self || u.id !== p.id) && leadsFor(u.access, p.teamId, 'hours'));
/** Правило «Кто одобряет рабочее время самого руководителя?». */
export const ownHours = async (db: Db): Promise<boolean> => (await choiceOf(db, 'timeSelf')) === 'self';
/** Кто одобряет часы, тот их и видит, даже если роль открывает только одобрение. */
export const sees = (u: SessionUser, p: Target): boolean => u.id === p.id || manages(u, p, false) || leadsFor(u.access, p.teamId, 'time') || can(u.access, 'time');
/** Одинаковый ответ и для чужого, и для несуществующего человека. */
export async function needTarget(db: Db, u: SessionUser, id: string, manage = false): Promise<Target & { roleIds: string[]; knownAt: Date | null; awayFrom: string | null; awayUntil: string | null }> {
  const [p] = await db`select u.id, u.name, u.team_id, u.time_known_at, u.away_from, u.away_until, array(select role_id from user_roles where user_id = u.id) as roles from users u where u.id = ${id} and u.kind = 'person'`;
  const t = p && { id: p.id, name: p.name, teamId: p.team_id, roleIds: p.roles, knownAt: p.time_known_at, awayFrom: p.away_from, awayUntil: p.away_until };
  if (!t || !(manage ? manages(u, t, await ownHours(db)) : sees(u, t))) throw forbidden(tr('Время этого человека вам не открыто'));
  return t;
}

// ——— Факты из базы ———

export interface Fact {
  userId: string;
  day: string;
  startsAt: Date | null;
  active: number;
  outside: number;
  first: number | null;
  last: number | null;
  minutes: number;
  approved: number | null;
  approvedBy: string | null;
  byShift: boolean;
  shifts: number;
  open: boolean;
  forgotten: boolean;
  marks: string | null;
}
/** Какие минуты этих суток рабочие по настройкам компании. */
const isOff = (day: string, w: Workdays) => !w.days.includes(weekday(day)) || w.holidays.includes(day);
function insideMask(day: string, starts: Date, w: Workdays): string {
  if (isOff(day, w)) return '0'.repeat(DAY_BITS);
  const at = (time: string) => Math.max(0, Math.min(DAY_BITS, Math.round((instant(day, time, w.timezone).getTime() - starts.getTime()) / MINUTE)));
  const [a, b] = [at(w.from), at(w.to)];
  return '0'.repeat(a) + '1'.repeat(Math.max(0, b - a)) + '0'.repeat(DAY_BITS - Math.max(a, b));
}
/** marks: вместе с самими отметками, чтобы нарисовать день. Нужны только для одного человека. */
export async function factsOf(db: Db, userIds: string[], range: Range, w: Workdays, marks = false): Promise<Fact[]> {
  if (!userIds.length) return [];
  const pairs = await db<{ day: string; starts_at: Date }[]>`select distinct day, starts_at from work_days where user_id = any(${userIds}::uuid[]) and day between ${range.from}::date and ${range.to}::date`;
  const rows = await db`select s.user_id, s.day, s.starts_at, s.active, s.by_shift, s.shifts, s.open, s.forgotten, s.minutes, s.approved, s.approved_by,
      coalesce(bit_count(s.marks & ~m.inside::bit(1500)), 0)::int as outside, position(B'1' in s.marks) - 1 as first, length(rtrim(s.marks::text, '0')) - 1 as last ${marks ? db`, s.marks::text as marks` : db``}
    from work_sheet s left join unnest(${pairs.map((p) => p.day)}::text[], ${pairs.map((p) => p.starts_at.toISOString())}::text[], ${pairs.map((p) => insideMask(p.day, p.starts_at, w))}::text[]) as m(day, starts_at, inside) on m.day::date = s.day and m.starts_at::timestamptz = s.starts_at
    where s.user_id = any(${userIds}::uuid[]) and s.day between ${range.from}::date and ${range.to}::date order by s.day`;
  return rows.map((r) => ({
    userId: r.user_id, day: r.day, startsAt: r.starts_at, active: r.active, outside: r.outside, first: r.active ? r.first : null, last: r.active ? r.last : null, minutes: r.minutes, approved: r.approved, approvedBy: r.approved_by,
    byShift: r.by_shift, shifts: r.shifts, open: r.open, forgotten: r.forgotten, marks: r.marks ?? null,
  }));
}
export const toFix = (f: any): FixView => ({
  id: f.id, userId: f.user_id, day: f.day, shiftId: f.shift_id, before: f.before, after: f.after, reason: f.reason, status: f.status, authorId: f.author_id, decidedBy: f.decided_by, answer: f.answer, at: f.created_at.toISOString(),
});

type Counted = Pick<Fact, 'day' | 'minutes' | 'approved' | 'open' | 'shifts'>;
export function stateOf(f: Counted, today: string): DayState {
  if (f.approved !== null) return 'approved';
  if (f.open) return 'open';
  if (f.day >= today) return f.minutes || f.shifts ? 'today' : 'empty';
  return f.minutes > 0 ? 'waiting' : 'empty';
}
/** Сколько минут этого дня ещё ждут решения. С исправлением: столько, сколько просит человек, иначе бухгалтер не узнал бы о них. */
export function waitingOf(f: Counted, fix: FixValue | undefined, today: string): number {
  const state = stateOf(f, today);
  if (state === 'approved') return Math.max(0, (fix?.minutes ?? 0) - f.approved!);
  return state === 'waiting' ? Math.max(f.minutes, fix?.minutes ?? 0) : (fix?.minutes ?? 0);
}
const empty = (day: string): Counted => ({ day, minutes: 0, approved: null, open: false, shifts: 0 });

/** Часы для зарплаты. Неодобренное и исправления, о которых не решили, в оплату не попадают, но о них предупредит ведомость. */
export async function approvedHours(db: Db, userId: string, from: string, to: string): Promise<{ hours: number; waiting: number }> {
  const { timezone } = await loadWorkdays(db);
  const today = zoned(new Date(), timezone).date;
  const rows = await db<Counted[]>`select day, minutes, approved, open, shifts from work_sheet where user_id = ${userId} and day between ${from}::date and ${to}::date`;
  const fixes = await db<{ day: string; after: FixValue }[]>`select day, after from work_fixes where user_id = ${userId} and status = 'waiting' and day between ${from}::date and ${to}::date`;
  const alone = fixes.filter((x) => !rows.some((r) => r.day === x.day)).map((x) => empty(x.day));
  // Сегодняшние часы одобрят только завтра, но в расчёт за этот день они тоже не вошли: бухгалтер должен это увидеть.
  const waiting = [...rows, ...alone].reduce((s, r) => s + Math.max(waitingOf(r, fixes.find((x) => x.day === r.day)?.after, today), stateOf(r, today) === 'today' ? r.minutes : 0), 0);
  return { hours: decimalHours(rows.reduce((s, r) => s + (r.approved ?? 0), 0)), waiting: decimalHours(waiting) };
}

// ——— День ———

/** Промежутки работы: паузы короче BREAK_FROM минут работу не прерывают. */
export function piecesOf(marks: string): [number, number][] {
  const out: [number, number][] = [];
  for (let i = marks.indexOf('1'); i >= 0; ) {
    const zero = marks.indexOf('0', i);
    const end = zero < 0 ? marks.length : zero;
    const last = out.at(-1);
    if (last && i - last[1] < BREAK_FROM) last[1] = end;
    else out.push([i, end]);
    i = marks.indexOf('1', end);
  }
  return out;
}
const pad = (n: number) => String(n).padStart(2, '0');
const clock = (n: number) => `${pad(Math.floor(n / 60))}:${pad(Math.floor(n % 60))}`;
/** Минута записи на часах компании. Пересчёт нужен только в дни, когда переводят часы или сменился пояс. */
function clockOf(f: Fact, w: Workdays): (i: number) => number {
  const from = zoned(f.startsAt!, w.timezone);
  const until = zoned(new Date(f.startsAt!.getTime() + 1439 * MINUTE), w.timezone);
  if (from.date === f.day && from.minutes === 0 && until.date === f.day && until.minutes === 1439) return (i) => i;
  return (i) => { const z = zoned(new Date(f.startsAt!.getTime() + i * MINUTE), w.timezone); return z.minutes + (z.date > f.day ? 1440 : z.date < f.day ? -1440 : 0); };
}

const isAway = (p: { awayFrom: string | null; awayUntil: string | null }, day: string) => !!p.awayFrom && p.awayFrom <= day && (!p.awayUntil || day <= p.awayUntil);
interface Extra {
  fixes: Map<string, FixValue>;
  plan: Map<string, SheetDay['plan']> | undefined;
  today: string;
}
function sheetDay(day: string, f: Fact | undefined, person: { awayFrom: string | null; awayUntil: string | null }, x: Extra): SheetDay {
  const c = f ?? empty(day);
  return {
    day, minutes: c.approved ?? c.minutes, state: stateOf(c, x.today), active: f?.active ?? 0, outside: f?.outside ?? 0, byShift: f?.byShift ?? false, forgotten: f?.forgotten ?? false,
    fix: x.fixes.has(day), away: isAway(person, day), plan: x.plan?.get(day) ?? null,
  };
}
function totalsOf(days: SheetDay[], facts: Map<string, Fact>, x: Extra): Omit<WorkTotals, 'gaps'> {
  const sum = (get: (d: SheetDay) => number) => days.reduce((s, d) => s + get(d), 0);
  return {
    minutes: sum((d) => d.minutes), approved: sum((d) => (d.state === 'approved' ? d.minutes : 0)), waiting: sum((d) => waitingOf(facts.get(d.day) ?? empty(d.day), x.fixes.get(d.day), x.today)),
    active: sum((d) => d.active), outside: sum((d) => d.outside), days: days.filter((d) => d.minutes > 0).length,
  };
}
export function needRange(range: Range, max: number): Range {
  if (range.from > range.to) throw bad(tr('Начало периода позже конца'), { from: tr('Раньше конца') });
  if (daysBetween(range.from, range.to) > max) throw bad(tr('Слишком длинный период: не больше {n} {n|дня|дней|дней}', { n: max }));
  return range;
}
const eachDay = (r: Range): string[] => Array.from({ length: daysBetween(r.from, r.to) }, (_, i) => addDays(r.from, i));

/** Время одного человека. Сотрудник и руководитель получают один и тот же ответ, отличается только право одобрять. */
export async function workOf(db: Db, u: SessionUser, id: string, range: Range): Promise<WorkReply> {
  const p = await needTarget(db, u, id);
  needRange(range, 366);
  const w = await loadWorkdays(db);
  const today = zoned(new Date(), w.timezone).date;
  const facts = new Map((await factsOf(db, [id], range, w, true)).map((f) => [f.day, f]));
  const shifts = Map.groupBy(await db`select * from work_shifts where user_id = ${id} and day between ${range.from}::date and ${range.to}::date order by started_at`, (s) => s.day as string);
  const fixes = Map.groupBy(await db`select * from work_fixes where user_id = ${id} and status <> 'cancelled' and day between ${range.from}::date and ${range.to}::date order by created_at`, (x) => x.day as string);
  const waiting = new Map([...fixes].flatMap(([day, list]) => { const x = list.find((y) => y.status === 'waiting'); return x ? [[day, x.after as FixValue] as const] : []; }));
  const x: Extra = { fixes: waiting, plan: (await planOf(db, [id], range.from, range.to)).get(id), today };
  const days = eachDay(range).map((day): WorkDay => {
    const f = facts.get(day);
    const base = sheetDay(day, f, p, x);
    const raw = f?.marks ? piecesOf(f.marks) : [];
    const at = raw.length ? clockOf(f!, w) : (i: number) => i;
    return {
      ...base, first: f?.first == null ? null : clock(at(f.first)), last: f?.last == null ? null : clock(at(f.last)), pieces: raw.map(([a, b]) => [at(a), at(b - 1) + 1]),
      gaps: raw.reduce((s, r, i) => s + (i ? r[0] - raw[i - 1][1] : 0), 0), shifts: (shifts.get(day) ?? []).map((s) => toShift(s)), fixes: (fixes.get(day) ?? []).map(toFix), approvedBy: f?.approvedBy ?? null,
    };
  });
  return {
    user: { id: p.id, name: p.name, teamId: p.teamId }, range, today, off: eachDay(range).filter((day) => isOff(day, w)), timezone: w.timezone, tracked: trackedBy(await loadTime(db), p.roleIds), knownAt: p.knownAt?.toISOString() ?? null, days,
    totals: { ...totalsOf(days, facts, x), gaps: days.reduce((s, d) => s + d.gaps, 0) }, hours: { from: minutesOf(w.from), to: minutesOf(w.to) }, planned: hasPlan(), manage: manages(u, p, await ownHours(db)),
  };
}

// ——— Команда ———

/** Чьё время открыто этому человеку: своих команд или, по праву «Учёт времени», всех. */
export function reachSql(db: Db, u: SessionUser, self = false): Fragment {
  if (can(u.access, 'time')) return db`true`;
  const led = ledFor(u.access, 'time', 'hours');
  if (!led.length) throw forbidden(u.access.ledIds?.length ? tr('Ваша роль не открывает время команды') : tr('Время команды видит её руководитель'));
  return db`(u.team_id = any(${led}::uuid[]) and (${self}::boolean or u.id <> ${u.id}))`;
}
/** Команда вместе с теми, что внутри неё. */
export const inTeam = (db: Db, teamId: string | null | undefined): Fragment =>
  teamId ? db`u.team_id in (with recursive t as (select id from teams where id = ${teamId} union select c.id from teams c join t on c.parent_id = t.id) select id from t)` : db`true`;

export async function sheetOf(db: Db, u: SessionUser, range: Range, teamId?: string | null): Promise<SheetReply> {
  needRange(range, 62);
  const w = await loadWorkdays(db);
  const today = zoned(new Date(), w.timezone).date;
  const settings = await loadTime(db);
  const self = await ownHours(db);
  const people = await db`select u.id, u.name, u.team_id, u.time_known_at, u.away_from, u.away_until, array(select role_id from user_roles where user_id = u.id) as roles from users u
    where u.kind = 'person' and ${reachSql(db, u, self)} and ${inTeam(db, teamId)} and (u.status = 'active' or exists (select 1 from work_sheet s where s.user_id = u.id and s.day between ${range.from}::date and ${range.to}::date)) order by u.name ${byAlphabet(db)}`;
  const ids = people.map((p) => p.id as string);
  const [facts, fixes, plans] = [
    Map.groupBy(await factsOf(db, ids, range, w), (f) => f.userId),
    ids.length ? await db`select * from work_fixes where user_id = any(${ids}::uuid[]) and status = 'waiting' order by created_at` : [],
    await planOf(db, ids, range.from, range.to),
  ];
  const all = eachDay(range);
  return {
    range, today, off: all.filter((day) => isOff(day, w)), planned: hasPlan(), on: settings.activity || settings.shifts, fixes: fixes.map(toFix),
    people: people.map((p): SheetPerson => {
      const own = new Map((facts.get(p.id) ?? []).map((f) => [f.day, f]));
      const x: Extra = { fixes: new Map(fixes.filter((f) => f.user_id === p.id).map((f) => [f.day, f.after])), plan: plans.get(p.id), today };
      const days = all.map((day) => sheetDay(day, own.get(day), { awayFrom: p.away_from, awayUntil: p.away_until }, x));
      const tracked = trackedBy(settings, p.roles);
      return {
        id: p.id, name: p.name, teamId: p.team_id, totals: totalsOf(days, own, x), tracked: tracked.activity || tracked.shifts, knownAt: p.time_known_at?.toISOString() ?? null, manage: manages(u, { id: p.id, name: p.name, teamId: p.team_id }, self),
        // Пустые дни не отправляем: таблица нарисует их сама.
        days: days.filter((d) => d.minutes || d.active || d.fix || d.away || d.plan || d.state !== 'empty' || d.forgotten),
      };
    }),
  };
}
