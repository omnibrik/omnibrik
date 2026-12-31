// Сроки и расписания: рабочие дни, часовой пояс компании, перевод времени.
import type { Due, ScheduleStart } from '@crm/shared/process';
import type { Db } from '../../db.ts';
import { locale } from '@crm/shared/i18n';
import { instant, isoDay, ownZone, zoned, zoneName } from '@crm/shared/zone';

export { instant, zoned };

export interface Workdays {
  /** 1 понедельник … 7 воскресенье. */
  days: number[];
  from: string;
  to: string;
  holidays: string[];
  timezone: string;
}
const DEFAULT: Workdays = { days: [1, 2, 3, 4, 5], from: '09:00', to: '18:00', holidays: [], timezone: ownZone() };

const pad = (n: number) => String(n).padStart(2, '0');
const isTime = (s: unknown): s is string => typeof s === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
export const minutesOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
const clock = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(Math.floor(minutes % 60)).padStart(2, '0')}`;
export const nextDate = (date: string, days = 1) => isoDay(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000);
export const weekday = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay() || 7;

/** Неверная настройка не должна останавливать заявки: вместо неё берётся значение по умолчанию. */
export async function loadWorkdays(db: Db): Promise<Workdays> {
  const [r] = await db<{ value: Partial<Workdays> }[]>`select value from settings where key = 'workdays'`;
  const v = r?.value ?? {};
  const out = { ...DEFAULT };
  const days = Array.isArray(v.days) ? v.days.filter((d) => Number.isInteger(d) && d >= 1 && d <= 7) : [];
  if (days.length) out.days = days;
  if (isTime(v.from) && isTime(v.to) && v.from < v.to) Object.assign(out, { from: v.from, to: v.to });
  if (Array.isArray(v.holidays)) out.holidays = v.holidays.map(String);
  if (typeof v.timezone === 'string') {
    try {
      out.timezone = zoneName(v.timezone);
    } catch {
      // Неизвестный пояс.
    }
  }
  return out;
}

export function addDue(from: Date, due: Due, w: Workdays): Date {
  const n = Math.max(0, due.n);
  // Рабочие часы: заявка в пятницу за полчаса до закрытия, срок «1 час» кончается в понедельник через полчаса после открытия.
  if (due.work && (due.unit === 'min' || due.unit === 'hour')) return addShift(from, n * (due.unit === 'hour' ? 60 : 1), [], w, 40_000);
  if (due.unit !== 'workday') return new Date(from.getTime() + n * { min: 60_000, hour: 3_600_000, day: 86_400_000 }[due.unit]);
  // Рабочий день это рабочие часы: поставленная в пятницу в 15:00 задача на один день кончается в понедельник в 15:00.
  const [open, close] = [minutesOf(w.from), minutesOf(w.to)];
  let left = n * (close - open);
  let { date, minutes } = zoned(from, w.timezone);
  for (let i = 0; i < 4000; i++) {
    if (w.days.includes(weekday(date)) && !w.holidays.includes(date)) {
      const start = Math.max(minutes, open);
      if (start < close) {
        if (left <= close - start) return instant(date, clock(start + left), w.timezone);
        left -= close - start;
      }
    }
    date = nextDate(date);
    minutes = 0;
  }
  return new Date(from.getTime() + n * 86_400_000);
}

/** Промежуток времени, мс. */
export interface Span {
  from: number;
  to: number;
}
/** Рабочее время по графику смен. Дальше последней поставленной смены график ещё не составлен: там идут рабочие часы компании. */
function* shiftTime(spans: Span[], from: number, w: Workdays, ahead = 400): Generator<Span> {
  let end = -Infinity;
  for (const s of spans.toSorted((a, b) => a.from - b.from)) {
    // Смены разных людей накладываются: одна и та же минута считается один раз.
    const start = Math.max(s.from, end, from);
    if (s.to > start) yield { from: start, to: s.to };
    end = Math.max(end, s.to);
  }
  let date = zoned(new Date(Math.max(from, end)), w.timezone).date;
  if (end > from) date = nextDate(date);
  for (let i = 0; i < ahead; i++, date = nextDate(date)) {
    if (!w.days.includes(weekday(date)) || w.holidays.includes(date)) continue;
    const [open, close] = [instant(date, w.from, w.timezone).getTime(), instant(date, w.to, w.timezone).getTime()];
    if (close > from) yield { from: Math.max(open, from), to: close };
  }
}
/** Срок по часам смены: «2 часа», начатые за час до конца смены, кончаются через час после начала следующей. ahead: на сколько дней вперёд смотреть. */
export function addShift(from: Date, minutes: number, spans: Span[], w: Workdays, ahead?: number): Date {
  let left = Math.max(0, minutes) * 60_000;
  for (const s of shiftTime(spans, from.getTime(), w, ahead)) {
    if (left <= s.to - s.from) return new Date(s.from + left);
    left -= s.to - s.from;
  }
  return new Date(from.getTime() + minutes * 60_000);
}
/** Сколько минут смены прошло между двумя моментами. */
export function shiftPassed(from: Date, to: Date, spans: Span[], w: Workdays): number {
  let sum = 0;
  for (const s of shiftTime(spans, from.getTime(), w)) {
    if (s.from >= to.getTime()) break;
    sum += Math.min(s.to, to.getTime()) - s.from;
  }
  return Math.floor(sum / 60_000);
}

export function nextRun(s: ScheduleStart, after: Date, w: Workdays): Date {
  let { date } = zoned(after, w.timezone);
  const works = (d: string) => w.days.includes(weekday(d)) && !w.holidays.includes(d);
  /** В какой день сработает этот месяц. Выходной переносится: число вперёд, последний день назад. */
  const ofMonth = (month: string): string => {
    let d = s.last ? nextDate(nextDate(`${month}-28`, 4).slice(0, 8) + '01', -1) : `${month}-${pad(s.day)}`;
    for (let i = 0; s.workdays && !works(d) && i < 60; i++) d = nextDate(d, s.last ? -1 : 1);
    return d;
  };
  const fits = (d: string): boolean => {
    if (s.every === 'month') return [d.slice(0, 7), nextDate(`${d.slice(0, 7)}-01`, -1).slice(0, 7)].some((m) => ofMonth(m) === d);
    const days = s.days?.length ? s.days : s.every === 'week' ? [s.day] : null;
    return (!days || days.includes(weekday(d))) && (!s.workdays || works(d));
  };
  // Минуты и часы отсчитываются от полуночи, поэтому «каждые 15 минут» это 10:00, 10:15, 10:30.
  const step = s.every === 'min' ? Math.max(5, s.n ?? 60) : s.every === 'hour' ? Math.max(1, s.n ?? 1) * 60 : 0;
  const times = step ? Array.from({ length: Math.ceil(1440 / step) }, (_, i) => clock(i * step)) : [isTime(s.time) ? s.time : '09:00'];
  // Год с запасом: рабочих дней среди выбранных может долго не быть.
  for (let i = 0; i < 400; i++) {
    if (fits(date)) for (const time of times) {
      const at = instant(date, time, w.timezone);
      if (at > after) return at;
    }
    date = nextDate(date);
  }
  return new Date(after.getTime() + 86_400_000);
}

/**
 * От какого мига считать следующий запуск. Срок наступает по часам базы, а часы сервера могут отставать от неё на секунды: следующий раз
 * всегда позже того, что сейчас сработал, иначе расписание запускалось бы снова и снова, пока сервер не догонит.
 */
export const afterRun = (fired: Date): Date => new Date(Math.max(Date.now(), fired.getTime()));

/** Создать правило записи даты в сто раз дольше, чем записать саму дату, а в выгрузке их сотни тысяч. */
const dates = new Map<string, Intl.DateTimeFormat>();
export function dateText(date: string): string {
  const l = locale();
  let f = dates.get(l);
  if (!f) dates.set(l, (f = new Intl.DateTimeFormat(l, { timeZone: 'UTC' })));
  const at = new Date(`${date.slice(0, 10)}T00:00:00Z`);
  // У неверной даты toLocaleDateString писал слово, а format бросает ошибку: одна испорченная строка не должна ронять выгрузку.
  return Number.isNaN(at.getTime()) ? String(at) : f.format(at);
}
export function momentText(at: Date, tz: string): string {
  const z = zoned(at, tz);
  return `${dateText(z.date)} ${pad(Math.floor(z.minutes / 60))}:${pad(Math.floor(z.minutes % 60))}`;
}
