// Учёт рабочего времени: активность в системе, смены по кнопке, табель и статистика человека.
import { locale, mark, tr } from './i18n.ts';
import type { Range } from './report.ts';

export interface TimeSettings {
  /** Считать минуты активной работы. */
  activity: boolean;
  /** Кнопки «Начать», «Перерыв», «Закончить». */
  shifts: boolean;
  /** id ролей, у которых время не учитывается совсем. */
  off: string[];
  /** Смену длиннее этого числа часов человек забыл закончить. */
  maxShift: number;
}
export const TIME_DEFAULT: TimeSettings = { activity: false, shifts: false, off: [], maxShift: 14 };
/** Что ведётся за человеком. Если ролей несколько, достаточно, чтобы учёт выключили у одной: иначе исключение ничего бы не значило. */
export function trackedBy(s: TimeSettings, roleIds: string[]): { activity: boolean; shifts: boolean } {
  const on = !roleIds.some((r) => s.off.includes(r));
  return { activity: on && s.activity, shifts: on && s.shifts };
}

/** Сколько минут после последнего движения мыши, нажатия или набора ещё считаются работой. */
export const ACTIVE_FOR = 2;
/** Отметки, которые не ушли из-за обрыва связи, принимаются столько минут. Дальше время исправляют через руководителя. */
export const LATE_MARKS = 15;
/** Промежуток без действий от стольких минут считается перерывом. */
export const BREAK_FROM = 10;
/** С коллегами сравниваем, если их не меньше трёх: иначе по среднему можно узнать чужие цифры. */
export const TEAM_FROM = 4;

export interface ShiftView {
  id: string;
  day: string;
  from: string;
  /** null: смена ещё идёт. */
  to: string | null;
  breaks: { from: string; to: string | null }[];
  /** Законченные перерывы, минут. */
  rest: number;
  /** Отработано без перерывов. У идущей смены: на момент ответа. */
  minutes: number;
  /** Человек забыл закончить, смену закрыла система. */
  forgotten: boolean;
}
/** GET /api/time/now */
export interface TimeNow {
  activity: boolean;
  shifts: boolean;
  /** Прочитал ли человек, что учёт ведётся. */
  known: boolean;
  /** Часы сервера, мс: по ним браузер ставит отметки. */
  now: number;
  /** Часовой пояс компании: время смен показывают по нему. */
  timezone: string;
  shift: ShiftView | null;
}

/** Что исправляют: время смены или, если смен нет, число минут за день. */
export interface FixValue {
  minutes: number;
  /** ЧЧ:ММ по часам компании. Конец раньше начала: смена закончилась на следующий день. */
  from?: string;
  to?: string;
  rest?: number;
}
export type FixStatus = 'waiting' | 'approved' | 'declined' | 'cancelled';
export interface FixView {
  id: string;
  userId: string;
  day: string;
  shiftId: string | null;
  before: FixValue;
  after: FixValue;
  reason: string;
  status: FixStatus;
  authorId: string | null;
  decidedBy: string | null;
  answer: string | null;
  at: string;
}

/**
 * approved: одобрено, идёт в зарплату. waiting: ждёт руководителя. open: смена ещё не закончена. today: день не кончился.
 * empty: учитывать нечего.
 */
export type DayState = 'approved' | 'waiting' | 'open' | 'today' | 'empty';
/** План из графика смен. */
export interface PlanDay {
  /** ЧЧ:ММ по часам компании. */
  from: string;
  to: string;
  minutes: number;
}
export interface SheetDay {
  day: string;
  /** Отработано: по сменам, а без них по активности. У одобренного дня то, что одобрили. */
  minutes: number;
  state: DayState;
  /** Минуты активности в системе. */
  active: number;
  /** Из них вне рабочего времени компании. */
  outside: number;
  /** Время этого дня считают по сменам. */
  byShift: boolean;
  forgotten: boolean;
  /** Исправление ждёт решения. */
  fix: boolean;
  away: boolean;
  plan: PlanDay | null;
}
export interface WorkDay extends SheetDay {
  /** Первое и последнее действие, ЧЧ:ММ по часам компании. */
  first: string | null;
  last: string | null;
  /** Перерывы: промежутки от BREAK_FROM минут без действий, всего минут. */
  gaps: number;
  /** Когда был активен, минуты от начала суток: [с, до). */
  pieces: [number, number][];
  shifts: ShiftView[];
  fixes: FixView[];
  approvedBy: string | null;
}
export interface WorkTotals {
  minutes: number;
  approved: number;
  waiting: number;
  active: number;
  outside: number;
  gaps: number;
  days: number;
}
/** GET /api/time/people/:id */
export interface WorkReply {
  user: { id: string; name: string; teamId: string | null };
  range: Range;
  today: string;
  /** Выходные и праздники компании в этом периоде. */
  off: string[];
  timezone: string;
  /** Что ведётся сейчас. */
  tracked: { activity: boolean; shifts: boolean };
  /** Когда прочитал, что учёт ведётся. */
  knownAt: string | null;
  days: WorkDay[];
  totals: WorkTotals;
  /** Рабочий день компании, минуты от начала суток. */
  hours: { from: number; to: number };
  planned: boolean;
  /** Может ли смотрящий одобрять и исправлять время этого человека. */
  manage: boolean;
}

export interface SheetPerson {
  id: string;
  name: string;
  teamId: string | null;
  days: SheetDay[];
  totals: Omit<WorkTotals, 'gaps'>;
  tracked: boolean;
  knownAt: string | null;
  manage: boolean;
}
/** GET /api/time/sheet */
export interface SheetReply {
  range: Range;
  today: string;
  off: string[];
  people: SheetPerson[];
  fixes: FixView[];
  planned: boolean;
  on: boolean;
}

// ——— Статистика ———

/** minutes: время; share: проценты; hours: часы дробью. */
export type StatKind = 'count' | 'minutes' | 'share' | 'hours';
/** good: что считать улучшением. null: больше часов это не лучше и не хуже. */
export const STATS = {
  minutes: { name: mark('Отработано'), about: mark('По табелю: смены без перерывов, а если смен нет, активная работа'), kind: 'minutes', good: null },
  active: { name: mark('Активно в системе'), about: mark('Минуты, когда вкладка была на экране и человек в ней что-то делал'), kind: 'minutes', good: null },
  tasks: { name: mark('Сделано задач и решений'), about: mark('Закрытые за период, вместе с отказами. То же число, что в отчёте «Работа сотрудников»'), kind: 'count', good: 'up' },
  requests: { name: mark('Закрыто заявок'), about: mark('Успешно закрытые заявки, в которых человек выполнял задачу. То же число, что в разделе «Мотивация»'), kind: 'count', good: 'up' },
  late: { name: mark('С просрочкой'), about: mark('Какая часть задач сделана после срока или уже просрочена'), kind: 'share', good: 'down' },
  returned: { name: mark('Вернули на доработку'), about: mark('Какую часть задач пришлось переделать'), kind: 'share', good: 'down' },
  hours: { name: mark('Среднее время задачи'), about: mark('От появления задачи до её завершения'), kind: 'hours', good: 'down' },
} as const satisfies Record<string, { name: string; about: string; kind: StatKind; good: 'up' | 'down' | null }>;
export type StatId = keyof typeof STATS;
export const STAT_IDS = Object.keys(STATS) as StatId[];
/** null: считать не из чего. */
export type StatValues = Record<StatId, number | null>;
/** GET /api/time/people/:id/stats */
export interface StatsReply {
  range: Range;
  prevRange: Range;
  now: StatValues;
  prev: StatValues;
  /** Среднее по команде. null: команды нет или людей мало. */
  team: StatValues | null;
  /** Показатели времени, пока учёт не ведётся, не показываются. */
  timed: boolean;
}
/** GET /api/time/stats */
export interface TeamStats {
  range: Range;
  prevRange: Range;
  timed: boolean;
  people: { id: string; name: string; teamId: string | null; now: StatValues; prev: StatValues }[];
}

// ——— Подписи ———

/** 95 → «1 ч 35 мин», 0 → «0 мин». */
export function minutesText(n: number): string {
  const m = Math.round(Math.abs(n));
  const [h, rest] = [Math.floor(m / 60), m % 60];
  return h && rest ? tr('{h} ч {m} мин', { h, m: rest }) : h ? tr('{h} ч', { h }) : tr('{m} мин', { m: rest });
}
/** Коротко для таблиц: 7:35. */
export const clockText = (n: number): string => `${Math.floor(n / 60)}:${String(Math.round(n) % 60).padStart(2, '0')}`;
/** Доли часа для зарплаты и Excel: 7,58. Округляем до сотых, чтобы «часы × ставка» сходились с суммой на листке. */
export const decimalHours = (minutes: number): number => Math.round((minutes / 60) * 100) / 100;
export function statText(id: StatId, v: number | null): string {
  if (v === null) return '–';
  const { kind } = STATS[id];
  if (kind === 'minutes') return minutesText(v);
  if (kind === 'share') return `${v.toLocaleString(locale(), { maximumFractionDigits: 1 })}%`;
  if (kind === 'hours') return v < 1 ? minutesText(v * 60) : tr('{h} ч', { h: Math.round(v * 10) / 10 });
  return v.toLocaleString(locale());
}
