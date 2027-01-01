// Календарь по часам и шахматка: где на сетке стоит каждая запись. Только счёт, без экрана. Часы и дни везде по часам компании.
import { isDyn, isGroup, type FieldDef, type RowData } from './fields.ts';
import { tr } from './i18n.ts';
import { addDays, daysBetween } from './report.ts';
import { zoned } from './zone.ts';

/** Каким показан календарь. Нет значения: месяц. */
export const CALENDARS = ['month', 'week', 'day', 'plan'] as const;
export type CalendarMode = (typeof CALENDARS)[number];
export const calendarName = (mode: CalendarMode): string => ({ month: tr('Месяц'), week: tr('Неделя'), day: tr('День'), plan: tr('Шахматка') })[mode];
/** Какие виды подходят полю: по часам раскладывают время, а по местам и дням бронь. */
export const calendarModes = (kind: string, stay: boolean): CalendarMode[] => (kind === 'datetime' ? ['month', 'week', 'day'] : stay ? ['month', 'plan'] : ['month']);

/** Промежуток: минуты от полуночи или половины дня от начала шахматки. */
export interface Span {
  from: number;
  to: number;
}
/** Часы приёма по дням ГГГГ-ММ-ДД, минуты от полуночи. */
export type DayHours = Record<string, [number, number][]>;
/** Занятое время места вместе с перерывом после записи. */
export interface Held extends Span {
  /** День, от полуночи которого считаются минуты. У шахматки это первый её день. */
  day: string;
  /** Строка этого календаря, если человек её видит. Остальное о себе не говорит: чужая строка, другая база или заявка, за которой держится время. */
  row?: string;
}
/** GET /api/bases/:id/calendar: всё, что нужно сетке, кроме самих строк. Длина записей приходит вместе со строками. */
export interface Agenda {
  timezone: string;
  /** Сколько длится обычная запись. */
  minutes: number;
  /** Перерыв после каждой записи. */
  gap: number;
  /** Когда принимают. */
  open: DayHours;
  /** К кому или к чему записывают. open: свои часы, если они не такие, как у всех. */
  places: { id: string; name: string; open?: DayHours; held?: Held[] }[];
  /** Занятое, когда выбирать не из кого: очередь одна на всех или принимает любой, кто на смене. Нет значения: у поля нет правил, и время никто не держит. */
  held?: Held[];
  /** Запись, которая началась раньше первого дня, ещё идёт: с этого момента нужно взять строки. */
  since: string | null;
  /** Почему показаны не все места. */
  limit?: string;
}

const DAY = 1440;
/** Короче этого карточка на экране не бывает: иначе в неё не попасть. */
export const LEAST = 15;

export interface Part extends Span {
  day: string;
  /** Это продолжение со вчера. */
  before: boolean;
  /** Закончится уже завтра. */
  after: boolean;
}
/** Промежуток времени по дням. Запись через полночь стоит в обоих, и концы её видны по настенным часам даже в день перевода часов. */
export function byDays(from: number, to: number, zone: string): Part[] {
  const [a, b] = [zoned(new Date(from), zone), zoned(new Date(to), zone)];
  const out: Part[] = [];
  for (let day = a.date; day <= b.date; day = addDays(day, 1)) {
    const [start, end] = [day === a.date ? a.minutes : 0, day === b.date ? b.minutes : DAY];
    // Кончилась ровно в полночь: следующий день она не занимает.
    if (day > a.date && end <= 0) break;
    out.push({ day, from: start, to: end, before: day > a.date, after: day < b.date && !(addDays(day, 1) === b.date && b.minutes <= 0) });
  }
  return out;
}

export type Laid<T> = T & { /** Которая по счёту из стоящих рядом. */ lane: number; /** Сколько всего стоит рядом. */ lanes: number; /** Рядом не поместились ещё. */ more?: boolean };
/** Записи, которые идут одновременно, встают рядом, а не друг на друга. least: меньше этого запись не занимает. */
export function sideBySide<T extends Span>(list: T[], least = LEAST): Laid<T>[] {
  const out: Laid<T>[] = [];
  let ends: number[] = [];
  let group: Laid<T>[] = [];
  const close = () => {
    for (const x of group) x.lanes = ends.length;
    [ends, group] = [[], []];
  };
  for (const x of list.toSorted((a, b) => a.from - b.from || b.to - a.to)) {
    if (ends.every((end) => end <= x.from)) close();
    const free = ends.findIndex((end) => end <= x.from);
    const lane = free < 0 ? ends.length : free;
    ends[lane] = Math.max(x.to, x.from + least);
    const laid = { ...x, lane, lanes: 1 };
    group.push(laid);
    out.push(laid);
  }
  close();
  return out;
}
/** Рядом помещается fit записей. Если их больше, остаются первые keep, а на месте остальных число, по которому открывают день. */
export function crowdOut<T extends Span>(list: Laid<T>[], fit: number, keep: number): { shown: Laid<T>[]; hidden: (Span & { n: number })[] } {
  const shown = list.flatMap((x) => (x.lanes <= fit ? [x] : x.lane < keep ? [{ ...x, lanes: keep, more: true }] : []));
  const hidden: (Span & { n: number })[] = [];
  for (const x of list) {
    if (x.lanes <= fit || x.lane < keep) continue;
    const last = hidden.at(-1);
    if (last && x.from < last.to) Object.assign(last, { to: Math.max(last.to, x.to), n: last.n + 1 });
    else hidden.push({ from: x.from, to: x.to, n: 1 });
  }
  return { shown, hidden };
}

/** Что остаётся от промежутка, если вырезать другие. */
export function without({ from, to }: Span, cuts: Span[]): Span[] {
  const out: Span[] = [];
  let at = from;
  for (const c of cuts.toSorted((a, b) => a.from - b.from)) {
    if (c.from >= to) break;
    if (c.from > at) out.push({ from: at, to: c.from });
    at = Math.max(at, c.to);
  }
  if (at < to) out.push({ from: at, to });
  return out;
}
/** Промежутки, которые пересекаются или идут встык, становятся одним. */
export function joined(list: Span[]): Span[] {
  const out: Span[] = [];
  for (const x of list.toSorted((a, b) => a.from - b.from)) {
    const last = out.at(-1);
    if (last && x.from <= last.to) last.to = Math.max(last.to, x.to);
    else out.push({ from: x.from, to: x.to });
  }
  return out;
}
/** Свободное время. Перерыв после занятого в нём уже есть, а перед следующей записью его оставляют здесь: иначе сервер такое время не отдаст. */
export const freeSpans = (open: Span[], busy: Span[], gap: number): Span[] => open.flatMap((o) => without(o, busy.map((b) => ({ from: b.from - gap, to: b.to }))));
/** Когда записей уже столько, сколько людей на смене: тогда не примет никто, даже если само место свободно. */
export function fullTime(booked: Span[], duty: Span[]): Span[] {
  const edges = [...new Set([...booked, ...duty].flatMap((x) => [x.from, x.to]))].sort((a, b) => a - b);
  const on = (list: Span[], at: number) => list.filter((x) => x.from <= at && x.to > at).length;
  return joined(edges.slice(0, -1).flatMap((from, i) => (on(duty, from) && on(booked, from) >= on(duty, from) ? [{ from, to: edges[i + 1] }] : [])));
}
export const spansOf = (hours: DayHours | undefined, day: string): Span[] => (hours?.[day] ?? []).map(([from, to]) => ({ from, to }));

/** С какого по какое время рисовать сетку, целыми часами: часы приёма и всё, что записано вне их. */
export function gridHours(open: Span[], booked: Span[]): Span {
  const all = [...(open.length ? open : [{ from: 540, to: 1080 }]), ...booked.map((x) => ({ from: x.from, to: Math.min(DAY, Math.max(x.to, x.from + LEAST)) }))];
  return { from: Math.floor(Math.min(...all.map((x) => x.from)) / 60) * 60, to: Math.ceil(Math.max(...all.map((x) => x.to)) / 60) * 60 };
}
/** Время, в которое нажали: ниже на сетке, позже в дне. */
export const snap = (minute: number, step: number, { from, to }: Span = { from: 0, to: DAY }): number => Math.min(Math.max(Math.floor(minute / step) * step, from), to - step);
/** Куда встанет запись, которую тянут. До шага округляется сдвиг, а не само время: вбок запись переезжает на те же минуты, даже если они не на сетке, а рука дрогнула. */
export const shifted = (was: number, now: number, step: number): number => Math.min(Math.max(was + Math.round((now - was) / step) * step, 0), Math.max(was, DAY - step));
export const clockOf = (minute: number): string => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(Math.floor(minute % 60)).padStart(2, '0')}`;

/** Полоса брони в половинах дня от первого дня шахматки. turn: в день выезда заезжает следующий, и клетка делится пополам. null: в эти дни её нет. */
export function stayBar(first: string, days: number, turn: boolean, from: string, until: string): (Span & Pick<Part, 'before' | 'after'>) | null {
  const at = (day: string) => (daysBetween(first, day) - 1) * 2;
  const start = at(from) + (turn ? 1 : 0);
  const end = Math.max(start + 1, at(until) + (turn ? 1 : 2));
  const wide = days * 2;
  return start >= wide || end <= 0 ? null : { from: Math.max(start, 0), to: Math.min(end, wide), before: start < 0, after: end > wide };
}

/** С какого дня шахматки начнётся бронь, если нажать на эту половину клетки. Заезжают с полудня: когда он в этот день уже занят, свободна только прошлая ночь. */
export function stayFrom(half: number, turn: boolean, taken: Span[]): number {
  const [day, busy] = [Math.floor(half / 2), (h: number) => taken.some((x) => x.from <= h && x.to > h)];
  return turn && half % 2 === 0 && busy(half + 1) && !busy(half) ? day - 1 : day;
}
/** Имя брони в строке её места: само место в нём повторять незачем, оно стоит слева. Процессы называют бронь «Место, гость». */
export const guestOf = (title: string, place: string | undefined): string => (place && title.startsWith(`${place}, `) ? title.slice(place.length + 2) : title) || title;

/** Каким полем форма процесса берёт время или дни из этого поля базы. */
export const asksFrom = (form: FieldDef[], baseId: string, fieldId: string): FieldDef | undefined => form.find((f) => (f.slot?.same ?? f.stay?.same) === `${baseId}.${fieldId}`);
/** Чем заполнить форму процесса: start записан полями базы. Чего форма не спрашивает, то пропадает. Если время видно только при ответе «Записать на время», ставится и этот ответ. */
export function startForm(form: FieldDef[], baseId: string, field: FieldDef, start: RowData): RowData {
  const ask = asksFrom(form, baseId, field.id);
  if (!ask) return {};
  const pairs = [[ask.id, field.id], [ask.slot?.by ?? ask.stay?.by, field.slot?.by ?? field.stay?.by], [ask.stay?.until, field.stay?.until]];
  const opens = (ask.showWhen?.items ?? []).flatMap((x) => (!isGroup(x) && x.op === 'eq' && x.value !== undefined && !isDyn(x.value) ? [[x.field, x.value]] : []));
  return Object.fromEntries([...opens, ...pairs.flatMap(([to, from]) => (to && from && start[from] !== undefined ? [[to, start[from]]] : []))]);
}
