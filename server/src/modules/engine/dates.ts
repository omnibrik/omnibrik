// Старт по дате из строки базы: «за 3 дня до окончания договора в 10:00», «в день рождения каждый год».
import { SYSTEM_FIELDS, type FieldDef } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import type { DateStart } from '@crm/shared/process';
import { daysBetween } from '@crm/shared/report';
import { inCalendar, isoDay, LAST_DAY } from '@crm/shared/zone';
import { whereSql } from '../../core/filter-sql.ts';
import { loadFields } from '../../core/rows.ts';
import { afresh, type Sql } from '../../db.ts';
import { published, type Published } from './defs.ts';
import { atomic } from './run.ts';
import { startAuto } from './start.ts';
import { dateText, instant, loadWorkdays, momentText, nextDate, weekday, zoned, type Workdays } from './time.ts';
import { Values } from './values.ts';

const BATCH = 50;
/** Проверка захватывает немного прошлого: строку могли сохранить, пока шла прошлая. Повторов нет, их не пускает date_runs. */
const OVERLAP = 10 * 60_000;
/** Сервер долго не работал: даты старше недели уже не поднимаем. */
const DEEPEST = 7 * 86_400_000;
const DAY = 86_400_000;

/** Последнее число вместо несуществующего: 31 января плюс месяц это 28 или 29 февраля. */
function addMonths(date: string, n: number): string {
  const [y, m, d] = date.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1 + n, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return isoDay(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(d, last)));
}
/** На столько рабочих дней раньше или позже. Сам день может быть любым: перед воскресеньем последний рабочий день это пятница. */
function addWorkdays(date: string, n: number, w: Workdays): string {
  for (let [left, i] = [Math.abs(n), 0]; left && i < 4000; i++) {
    date = nextDate(date, Math.sign(n));
    if (w.days.includes(weekday(date)) && !w.holidays.includes(date)) left--;
  }
  return date;
}
const isDay = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v);

/** Когда процесс должен начаться по этому значению. year: год срабатывания, если дата ежегодная. null: никогда, в том числе за краем календаря: «через месяц после 31.12.9999». */
export const dateMoment = (s: DateStart, value: string, w: Workdays, year?: number): Date | null => inCalendar(() => momentOf(s, value, w, year));
function momentOf(s: DateStart, value: string, w: Workdays, year?: number): Date | null {
  const at = isDay(value) ? null : new Date(value);
  if (at && Number.isNaN(at.getTime())) return null;
  const own = at ? zoned(at, w.timezone) : { date: value, minutes: 0 };
  let { date } = own;
  if (year !== undefined) {
    const past = year - Number(date.slice(0, 4));
    if (past < 0) return null;
    // Родились 29 февраля: в обычный год поздравляем 28-го.
    date = addMonths(date, past * 12);
  }
  const n = s.shift.dir === 'before' ? -s.shift.n : s.shift.n;
  const { unit } = s.shift;
  if (unit === 'month') date = addMonths(date, n);
  else if (unit === 'workday') date = addWorkdays(date, n, w);
  else if (unit === 'week' || unit === 'day') date = nextDate(date, n * (unit === 'week' ? 7 : 1));
  const minutes = Math.floor(own.minutes);
  const time = s.time ?? `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
  if (unit !== 'min' && unit !== 'hour') return instant(date, time, w.timezone);
  // Минуты и часы считаются от точного времени. Для ежегодной даты это то же время в этом году.
  const base = at && year === undefined ? at.getTime() : instant(date, time, w.timezone).getTime();
  return new Date(base + n * (unit === 'min' ? 60_000 : 3_600_000));
}

/** Какие значения поля могли сработать между from и to. Границы берутся с запасом, точный момент проверяет dateMoment. null: никакие, до таких дат календарь не доходит. */
function reach(s: DateStart, from: Date, to: Date, w: Workdays): [string, string] | null {
  const back = s.shift.dir === 'before' ? s.shift.n : -s.shift.n;
  const move = (at: Date, spare: number) => {
    if (s.shift.unit === 'min' || s.shift.unit === 'hour') return zoned(new Date(at.getTime() + back * (s.shift.unit === 'min' ? 60_000 : 3_600_000) + spare * DAY), w.timezone).date;
    const { date } = zoned(new Date(at.getTime() + spare * DAY), w.timezone);
    // Ближний край выходные не сдвигают: «за день» до субботы это пятница.
    if (s.shift.unit === 'workday') return (spare < 0) === (back > 0) ? date : addWorkdays(date, back, w);
    return s.shift.unit === 'month' ? addMonths(date, back) : nextDate(date, back * (s.shift.unit === 'week' ? 7 : 1));
  };
  // У месяцев разная длина: 28 февраля срабатывают и 28, и 31 января.
  const spare = s.shift.unit === 'month' ? 4 : 2;
  const [low, high] = [inCalendar(() => move(from, -spare)), inCalendar(() => move(to, spare))];
  return low || high ? [low ?? '0000-01-01', high ?? LAST_DAY] : null;
}

interface Due {
  id: string;
  no: number;
  team_id: string | null;
  value: string;
  /** Чем отличается это срабатывание от других: значение даты, у ежегодных вместе с годом. */
  moment: string;
}
/** Сама дата ещё впереди. У даты без времени до конца дня. */
const ahead = (s: DateStart, value: string, now: Date, w: Workdays, year?: number): boolean => (dateMoment({ ...s, shift: { n: 0, unit: 'day', dir: 'before' }, time: isDay(value) ? '23:59' : null }, value, w, year) ?? now) > now;
async function dueRows(sql: Sql, p: Published, s: DateStart, fields: FieldDef[], from: Date, to: Date, w: Workdays): Promise<Due[]> {
  const window = reach(s, from, to, w);
  // Момент прошёл до прошлой проверки, а строку не потеряли. «Позже даты» годятся только тронутые с тех пор, иначе публикация подняла бы все старые долги разом. У ежегодной даты «позже» такого нет: это была бы прошлогодняя.
  const late = s.missed && !(s.yearly && s.shift.dir === 'after') ? s.shift.dir : null;
  const near: typeof window = window && (late === 'after' ? ['0000-01-01', window[1]] : late === 'before' ? [[window[0], nextDate(zoned(to, w.timezone).date, -2)].sort()[0], window[1]] : window);
  const field = fields.find((f) => f.id === s.field);
  if (!near || !field) return [];
  const [low, high] = near;
  const v = { sql: sql`(r.data ->> ${s.field})` };
  const days = s.yearly ? Array.from({ length: Math.min(366, daysBetween(low, high)) }, (_, i) => nextDate(low, i).slice(5)) : [];
  // 29 февраля в обычный год срабатывает 28-го.
  if (days.includes('02-28')) days.push('02-29');
  // Дата со временем хранится по Гринвичу, поэтому день сравнивается с запасом в сутки. «~» в порядке знаков идёт после «T»: последний день входит вместе со временем.
  const spot = { sql: s.yearly ? sql`substr(${v.sql}, 6, 5) = any(${days})` : sql`${v.sql} collate "C" >= ${low} and ${v.sql} collate "C" < ${`${high}~`}` };
  const values = await sql<{ value: string }[]>`select distinct ${v.sql} as value from rows r where r.base_id = ${s.baseId} and r.deleted_at is null and ${spot.sql} ${late === 'after' ? sql`and (r.updated_at > ${from} or ${v.sql} collate "C" >= ${window![0]})` : sql``}`;
  const years = [Number(low.slice(0, 4)) - 1, Number(low.slice(0, 4)), Number(high.slice(0, 4)), Number(high.slice(0, 4)) + 1];
  const hits = new Map<string, { moment: string; past: boolean }>();
  for (const { value } of values) {
    for (const year of s.yearly ? new Set(years) : [undefined]) {
      const at = dateMoment(s, value, w, year);
      if (at && at <= to && (at > from || (late === 'before' ? ahead(s, value, to, w, year) : late))) hits.set(value, { moment: year === undefined ? value : `${value}@${year}`, past: at <= from && late === 'after' });
    }
  }
  if (!hits.size) return [];
  const calc = new Values({ db: sql, def: p.def, no: null, starterId: null, teamId: null, createdAt: new Date(), rowId: null, data: {}, steps: {}, me: { id: null, teamId: null }, workdays: w });
  await calc.prepare(s.filter);
  const pairs = [...hits];
  return afresh(sql<Due[]>`select r.id, r.no, r.team_id, ${v.sql} as value, h.moment from rows r join unnest(${pairs.map(([x]) => x)}::text[], ${pairs.map(([, x]) => x.moment)}::text[], ${pairs.map(([, x]) => x.past)}::bool[]) h(value, moment, past) on h.value = ${v.sql} and (not h.past or r.updated_at > ${from})
    where r.base_id = ${s.baseId} and r.deleted_at is null and ${whereSql(sql, [...SYSTEM_FIELDS, ...fields], calc.bind(s.filter, fields))} ${p.def.teams ? sql`and r.team_id = any(${p.def.teams}::uuid[])` : sql``}
      and not exists (select 1 from date_runs d where d.process_id = ${p.id} and d.row_id = r.id and d.moment = h.moment) order by h.value, r.no limit ${BATCH}`);
}

/** Проверяет даты всех таких процессов. true: порция полная, проверку нужно повторить сразу. */
export async function dateTick(sql: Sql, now = new Date()): Promise<boolean> {
  const list = await sql<{ id: string; until: Date | null }[]>`select p.id, c.until from processes p join process_versions v on v.process_id = p.id and v.version = p.published left join date_checks c on c.process_id = p.id
    where p.archived_at is null and not p.is_block and v.def -> 'start' ->> 'kind' = 'date'`;
  if (!list.length) return false;
  const w = await loadWorkdays(sql);
  let more = false;
  for (const { id, until } of list) {
    try {
      // Процесс опубликован в обход события, например вместе с готовым наполнением: считаем от этой минуты.
      if (!until) {
        await sql`insert into date_checks (process_id, until) values (${id}, ${now}) on conflict do nothing`;
        continue;
      }
      const p = await published(sql, id);
      if (p?.def.start.kind !== 'date' || !p.def.start.baseId) continue;
      const s = p.def.start;
      const fields = await loadFields(sql, s.baseId!);
      const due = await dueRows(sql, p, s, fields, new Date(Math.max(until.getTime() - OVERLAP, now.getTime() - DEEPEST)), now, w);
      for (const row of due) {
        await atomic(sql, async (tx) => {
          // Кто первым вставил отметку, тот и запускает: другие проверки, идущие рядом, строку пропустят.
          const [mine] = await tx`insert into date_runs (process_id, row_id, moment) values (${id}, ${row.id}, ${row.moment}) on conflict do nothing returning row_id`;
          const live = mine && (await published(tx, id, true));
          if (!live) return;
          const date = isDay(row.value) ? dateText(row.value) : momentText(new Date(row.value), w.timezone);
          await startAuto(tx, live, { starterId: null, teamId: row.team_id, rowId: row.id, how: tr('Заявка создана по дате {date} из строки № {no}', { date, no: String(row.no) }) });
        });
      }
      if (due.length === BATCH) more = true;
      else await sql`update date_checks set until = ${now} where process_id = ${id} and until < ${now}`;
    } catch (e) {
      console.error(tr('Старт по датам, процесс {id}:', { id }), e);
    }
  }
  return more;
}
