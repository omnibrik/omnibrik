// Отчёт: откуда брать данные, что посчитать и как показать. Один и тот же вид у сохранённого отчёта, блока на странице и документа настройки.
import { kindOf, MAX_SOON, soonDays, type FieldDef, type FieldType, type Filter } from './fields.ts';
import { daysIntoWeek } from './habits.ts';
import { locale, mark, tr } from './i18n.ts';
import { isoDay } from './zone.ts';

export type Fn = 'count' | 'sum' | 'avg' | 'min' | 'max' | 'share';
export const FNS: Record<Fn, string> = { count: mark('Количество'), sum: mark('Сумма'), avg: mark('Среднее'), min: mark('Наименьшее'), max: mark('Наибольшее'), share: mark('Доля, %') };

export type DateStep = 'day' | 'week' | 'month' | 'quarter' | 'year';
export const STEPS: Record<DateStep, string> = { day: mark('По дням'), week: mark('По неделям'), month: mark('По месяцам'), quarter: mark('По кварталам'), year: mark('По годам') };

export type ReportView = 'number' | 'table' | 'bars' | 'line' | 'shares' | 'rating' | 'pivot' | 'funnel';
export const VIEWS: Record<ReportView, { name: string; about: string }> = {
  number: { name: mark('Число'), about: mark('Один показатель крупно, с целью и сравнением') },
  table: { name: mark('Таблица'), about: mark('Строки по группам, показателей сколько угодно') },
  bars: { name: mark('Столбцы'), about: mark('Сравнить группы между собой') },
  line: { name: mark('Линия'), about: mark('Как менялось со временем') },
  shares: { name: mark('Доли'), about: mark('Из чего сложилось целое') },
  rating: { name: mark('Сравнение людей и команд'), about: mark('Место в списке, динамика, цель и сколько осталось') },
  pivot: { name: mark('Сводная таблица'), about: mark('Одна группа строками, другая колонками') },
  funnel: { name: mark('Воронка'), about: mark('Сколько дошло до каждого этапа и где потери') },
};

export type PeriodKind = 'today' | 'yesterday' | 'week' | 'month' | 'quarter' | 'year' | 'last_week' | 'last_month' | 'last_quarter' | 'days7' | 'days30' | 'days90' | 'next' | 'custom' | 'all';
export const PERIODS: Record<PeriodKind, string> = {
  today: mark('Сегодня'), yesterday: mark('Вчера'), week: mark('Эта неделя'), month: mark('Этот месяц'), quarter: mark('Этот квартал'), year: mark('Этот год'),
  last_week: mark('Прошлая неделя'), last_month: mark('Прошлый месяц'), last_quarter: mark('Прошлый квартал'), days7: mark('Последние 7 дней'), days30: mark('Последние 30 дней'), days90: mark('Последние 90 дней'),
  next: mark('Ближайшие дни'), custom: mark('Свои даты'), all: mark('За всё время'),
};

export interface Period {
  /** По какой дате отбирать. null: главная дата источника. */
  field: string | null;
  kind: PeriodKind;
  /** Для custom: ГГГГ-ММ-ДД, обе даты входят. */
  from?: string | null;
  to?: string | null;
  /** Для next: сколько дней вперёд, сегодняшний входит всегда. Нет значения: NEXT_DAYS. */
  days?: number | null;
}
export const NEXT_DAYS = 14;
export interface ReportGroup {
  field: string;
  /** Для дат: каким шагом складывать. */
  step?: DateStep;
}
export interface Measure {
  id: string;
  name: string;
  fn: Fn;
  /** Что складывать. Для count и share не нужно. */
  field: string | null;
  /** Своё условие показателя: «просрочено», «закрыто успешно». */
  filter?: Filter | null;
  /** Куда хорошо: от этого зависит цвет динамики. */
  good?: 'up' | 'down';
}
/** Цель. Новое значение записывается с указанной даты, прежнее остаётся: по нему считается прошлое. */
export interface Goal {
  measure: string;
  per: 'week' | 'month' | 'quarter' | 'year';
  /** key: '*' цель для всех, иначе id сотрудника или команды. value: в основных единицах валюты. */
  plan: { key: string; from: string; value: number }[];
}
export interface ReportConfig {
  /** Источник: base, requests, tasks, issued, operations, accruals или из модуля. */
  source: string;
  /** Уточнение источника: id базы или процесса. */
  of: string | null;
  filter: Filter;
  period: Period;
  /** До двух уровней. */
  groups: ReportGroup[];
  measures: Measure[];
  view: ReportView;
  /** null: каждая валюта отдельно; main: в основной; иначе код валюты. */
  currency: string | null;
  /** Набор курсов для пересчёта. null: основной. */
  rateSetId: string | null;
  compare: 'none' | 'prev' | 'year';
  goal: Goal | null;
  /** Для воронки: поле с этапами и сами этапы по порядку. */
  funnel: { field: string; stages: string[] } | null;
  sort: 'value' | 'name';
  /** Сколько групп показать, остальные складываются в «Остальные». */
  limit: number;
}
export const everythingIn = (): Filter => ({ match: 'all', items: [] });
export const emptyReport = (source = 'requests', of: string | null = null): ReportConfig => ({
  source, of, filter: everythingIn(), period: { field: null, kind: 'month' }, groups: [], measures: [{ id: 'm1', name: tr('Количество'), fn: 'count', field: null }], view: 'table',
  currency: 'main', rateSetId: null, compare: 'none', goal: null, funnel: null, sort: 'value', limit: 12,
});

export interface Schedule {
  every: 'day' | 'week' | 'month';
  /** День недели 1–7 или число месяца 1–28. */
  day: number;
  /** ЧЧ:ММ по часам компании. */
  time: string;
  roleIds: string[];
}

// ——— Источники для конструктора ———

/** Поле источника. many: у одной записи бывает несколько значений, она попадёт в каждую из этих групп. */
export type SourceField = FieldDef & { many?: boolean; unit?: 'hours' };
export interface SourceItem {
  source: string;
  of: string | null;
  name: string;
  /** Под каким заголовком стоит в списке выбора. */
  group: string;
  icon: string;
}
export interface SourceInfo extends SourceItem {
  fields: SourceField[];
  /** Главная дата. */
  dateField: string;
  /** Поля, по которым строится воронка, и их этапы по порядку. */
  stages: { field: string; name: string; list: { id: string; label: string }[] }[];
}
export { kindOf };
const GROUPED: FieldType[] = ['list', 'multi', 'bool', 'user', 'team', 'currency', 'text', 'date', 'datetime', 'link'];
export const groupable = (f: FieldDef): boolean => GROUPED.includes(kindOf(f));
export const summable = (f: FieldDef): boolean => kindOf(f) === 'number' || kindOf(f) === 'money';
export const isDateField = (f: FieldDef): boolean => kindOf(f) === 'date' || kindOf(f) === 'datetime';
export const isPersonField = (f: FieldDef): boolean => kindOf(f) === 'user' || kindOf(f) === 'team';
export const needsField = (fn: Fn): boolean => fn !== 'count' && fn !== 'share';

// ——— Ответ ———

/** Сумма в минимальных единицах своей валюты; c null: это не деньги. */
export interface Amount {
  c: string | null;
  v: number;
}
/** Значение показателя. Пусто: считать не из чего. Несколько сумм: валюты посчитаны отдельно. */
export type Cell = Amount[];
export interface ResultKey {
  /** null: поле не заполнено. */
  key: string | null;
  label: string;
  color?: string;
}
export interface ResultRow extends ResultKey {
  cells: Cell[];
  prev?: Cell[];
  /** Второй уровень: ключ из columns → значения. '' у пустого ключа. */
  parts?: Record<string, Cell[]>;
  /** Цель и место, для сравнения людей и команд. */
  goal?: number | null;
  place?: number | null;
  /** Дата ещё не наступила: на графике не рисуется. */
  future?: boolean;
}
export interface FunnelStage extends ResultKey {
  /** Сколько дошло до этапа или дальше. */
  count: number;
  /** Сколько стоит на нём сейчас. */
  now: number;
}
export interface Range {
  from: string;
  to: string;
}
export interface ReportResult {
  view: ReportView;
  /** Откуда данные: requests, tasks, base… */
  source: string;
  range: Range | null;
  prevRange: Range | null;
  groups: { field: SourceField; step?: DateStep }[];
  measures: { id: string; name: string; fn: Fn; field: SourceField | null; good: 'up' | 'down' }[];
  rows: ResultRow[];
  /** Значения второго уровня. */
  columns: (ResultKey & { cells: Cell[] })[];
  /** Группы, которые не поместились. */
  rest: (ResultRow & { count: number }) | null;
  total: Cell[];
  prevTotal: Cell[] | null;
  /** Цель на весь период: для вида «Число». */
  goal: number | null;
  funnel: FunnelStage[] | null;
  /** По какому курсу сложены разные валюты. fixed: по курсу на день операции. */
  rates: { to: string; set: string; fixed: boolean; list: { from: string; rate: number; at: string | null }[] } | null;
  /** Сколько строк не вошло в суммы: для их валюты нет курса. */
  missing: { count: number; codes: string[] } | null;
  /** Предел просмотров базы кончился, и часть подписей не показана. */
  limit?: string | null;
  /** Показатели, скрытые правами. */
  hidden: number;
  /** Смотрящему открыты не все записи источника: «Команда 1» у продавца это только его часть. */
  partial: boolean;
  /** Сколько строк источника попало в отчёт. */
  count: number;
  may: { export: boolean };
}
/** Отчёт в списке. */
export interface ReportItem {
  id: string;
  name: string;
  about: string;
  view: ReportView;
  /** Откуда данные: «Заявки: Продажа». */
  source: string;
  schedule: Schedule | null;
  archived: boolean;
}
export interface ReportCard extends ReportItem {
  version: number;
  /** Может ли смотрящий менять отчёт. Описание приходит только ему. */
  edit: boolean;
  config: ReportConfig | null;
  period: Period;
  /** Роли из расписания, которым отчёт не открыт: им он не придёт. */
  blind: string[];
}
/** Записи, из которых сложилось число. */
export interface DrillResult {
  total: number;
  fields: SourceField[];
  items: { id: string; title: string; link: string | null; data: Record<string, never> }[];
  labels: Record<string, string>;
}

// ——— Периоды ———

const DAY = 86_400_000;
const at = (d: string) => Date.parse(`${d}T00:00:00Z`);
export const addDays = (d: string, n: number): string => isoDay(at(d) + n * DAY);
export const daysBetween = (from: string, to: string): number => Math.round((at(to) - at(from)) / DAY) + 1;
const months = (d: string, n: number): string => {
  const x = new Date(at(d));
  const first = Date.UTC(x.getUTCFullYear(), x.getUTCMonth() + n, 1);
  const last = new Date(Date.UTC(x.getUTCFullYear(), x.getUTCMonth() + n + 1, 0)).getUTCDate();
  return isoDay(first + (Math.min(x.getUTCDate(), last) - 1) * DAY);
};
/** Начало дня, недели, месяца, квартала или года, в который попадает дата. */
export function startOf(d: string, step: DateStep): string {
  if (step === 'day') return d;
  if (step === 'week') return addDays(d, -daysIntoWeek(new Date(at(d)).getUTCDay()));
  if (step === 'year') return `${d.slice(0, 4)}-01-01`;
  if (step === 'month') return `${d.slice(0, 7)}-01`;
  return `${d.slice(0, 5)}${String(Math.floor((Number(d.slice(5, 7)) - 1) / 3) * 3 + 1).padStart(2, '0')}-01`;
}
export const nextStep = (d: string, step: DateStep, n = 1): string =>
  step === 'day' ? addDays(d, n) : step === 'week' ? addDays(d, 7 * n) : months(d, n * { month: 1, quarter: 3, year: 12 }[step]);

const UNIT: Partial<Record<PeriodKind, [DateStep, number]>> = {
  today: ['day', 0], yesterday: ['day', -1], week: ['week', 0], month: ['month', 0], quarter: ['quarter', 0], year: ['year', 0], last_week: ['week', -1], last_month: ['month', -1], last_quarter: ['quarter', -1],
};
/** Даты периода, обе входят. null: за всё время. */
export function rangeOf(p: Pick<Period, 'kind' | 'from' | 'to' | 'days'>, today: string): Range | null {
  const unit = UNIT[p.kind];
  if (unit) {
    const from = nextStep(startOf(today, unit[0]), unit[0], unit[1]);
    return { from, to: addDays(nextStep(from, unit[0]), -1) };
  }
  const last = { days7: 7, days30: 30, days90: 90 }[p.kind as 'days7'];
  if (last) return { from: addDays(today, 1 - last), to: today };
  if (p.kind === 'next') return { from: today, to: addDays(today, soonDays(p.days ?? NEXT_DAYS) ?? NEXT_DAYS) };
  return p.kind === 'custom' && p.from && p.to ? { from: p.from, to: p.to } : null;
}
/** С чем сравнивать. Незаконченный период сравнивается с такой же частью прошлого, иначе половина месяца всегда проигрывала бы целому. */
export function previousRange(p: Pick<Period, 'kind'>, range: Range, compare: 'prev' | 'year', today: string): Range {
  const unit = UNIT[p.kind];
  const passed = p.kind !== 'next' && today >= range.from && today < range.to ? daysBetween(range.from, today) : null;
  const from = compare === 'year' ? months(range.from, -12) : unit ? nextStep(range.from, unit[0], -1) : addDays(range.from, -daysBetween(range.from, range.to));
  // Последний день месяца остаётся последним: год назад в феврале мог быть лишний день.
  const end = compare === 'year' ? [months(range.to, -12), addDays(months(addDays(range.to, 1), -12), -1)].sort()[1] : addDays(range.from, -1);
  return { from, to: passed === null ? end : [addDays(from, passed - 1), end].sort()[0] };
}

/** Цель на промежуток: целый месяц даёт ровно месячную цель, часть месяца её долю. null: цели нет. */
export function goalFor(goal: Goal, key: string, range: Range | null): number | null {
  if (!range) return null;
  const lines = goal.plan.filter((x) => x.key === key).sort((a, b) => b.from.localeCompare(a.from));
  const common = goal.plan.filter((x) => x.key === '*').sort((a, b) => b.from.localeCompare(a.from));
  let sum = 0;
  let found = false;
  for (let from = startOf(range.from, goal.per); from <= range.to; from = nextStep(from, goal.per)) {
    const to = addDays(nextStep(from, goal.per), -1);
    const value = (lines.find((x) => x.from <= to) ?? common.find((x) => x.from <= to))?.value;
    if (value === undefined) continue;
    found = true;
    const [a, b] = [from < range.from ? range.from : from, to > range.to ? range.to : to];
    sum += (value * daysBetween(a, b)) / daysBetween(from, to);
  }
  return found ? sum : null;
}

// ——— Подписи ———

const day = (d: string, o: Intl.DateTimeFormatOptions) => new Date(at(d)).toLocaleDateString(locale(), { ...o, timeZone: 'UTC' });
export function stepLabel(d: string, step: DateStep): string {
  if (step === 'day') return day(d, { day: 'numeric', month: 'short' });
  if (step === 'week') return tr('с {day}⟨неделя⟩', { day: day(d, { day: 'numeric', month: 'short' }) });
  if (step === 'month') return day(d, { month: 'long', year: 'numeric' }).replace(/\s*г\.$/, '');
  if (step === 'year') return d.slice(0, 4);
  return tr('{n} квартал {year}', { n: String(Math.floor((Number(d.slice(5, 7)) - 1) / 3) + 1), year: d.slice(0, 4) });
}
export function rangeText(r: Range): string {
  const full: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'long', year: 'numeric' };
  const clean = (s: string) => s.replace(/\s*г\.$/, '');
  if (r.from === r.to) return clean(day(r.from, full));
  if (r.from.slice(0, 7) === r.to.slice(0, 7)) return tr('{from}–{to}', { from: day(r.from, { day: 'numeric' }), to: clean(day(r.to, full)) });
  return tr('{from} – {to}', { from: clean(day(r.from, r.from.slice(0, 4) === r.to.slice(0, 4) ? { day: 'numeric', month: 'long' } : full)), to: clean(day(r.to, full)) });
}

/** Почему отчёт нельзя сохранить; null, если можно. */
export function reportProblem(c: ReportConfig, fields: SourceField[]): string | null {
  const find = (id: string | null) => fields.find((f) => f.id === id);
  if (!c.measures.length) return tr('Добавьте хотя бы один показатель');
  for (const m of c.measures) {
    if (!m.name.trim()) return tr('Назовите показатель');
    if (!needsField(m.fn)) continue;
    const f = find(m.field);
    if (!f) return tr('Показатель «{name}»: выберите, что считать', { name: m.name });
    if (!summable(f)) return tr('Показатель «{name}»: поле «{field}» не число и не сумма', { name: m.name, field: f.name });
  }
  if (new Set(c.measures.map((m) => m.id)).size !== c.measures.length) return tr('Показатели повторяются');
  for (const g of c.groups) {
    const f = find(g.field);
    if (!f) return tr('Выберите, по какому полю группировать');
    if (!groupable(f)) return tr('По полю «{name}» сгруппировать нельзя', { name: f.name });
  }
  if (c.view === 'funnel') return !c.funnel || !find(c.funnel.field) ? tr('Выберите поле с этапами') : c.funnel.stages.length < 2 ? tr('Для воронки нужно хотя бы два этапа') : null;
  if (['bars', 'line', 'shares', 'rating'].includes(c.view) && !c.groups.length) return tr('Для этого вида выберите, по чему группировать');
  if (c.view === 'line' && !isDateField(find(c.groups[0].field)!)) return tr('Линия строится по датам: первой группой выберите дату');
  if (c.view === 'rating' && !isPersonField(find(c.groups[0].field)!)) return tr('Сравнивать можно сотрудников или команды: выберите такое поле первой группой');
  if (c.view === 'pivot' && c.groups.length !== 2) return tr('Сводной таблице нужны две группы: для строк и для колонок');
  if (c.period.kind === 'next' && c.period.days != null && soonDays(c.period.days) === null) return tr('Ближайших дней может быть от 0 до {n}', { n: MAX_SOON });
  if (c.period.kind === 'custom' && (!c.period.from || !c.period.to || c.period.from > c.period.to)) return tr('Проверьте даты периода');
  return null;
}

// ——— Главная и поиск ———

/** GET /api/home */
export interface Home {
  tasks: { late: number; today: number; later: number; free: number; approvals: number };
  /** Показатели по правам человека. */
  numbers: { id: string; name: string; result: ReportResult; link: string | null }[];
}
export interface SearchHit {
  id: string;
  title: string;
  about: string;
  link: string;
  icon: string;
  /** Запустить процесс, а не перейти по адресу. */
  start?: string;
}
export interface SearchGroup {
  kind: string;
  title: string;
  items: SearchHit[];
}
