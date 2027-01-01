// Календарь базы: месяц, неделя и день по часам, шахматка мест и дней. Часы и дни везде по часам компании, где бы ни сидел тот, кто смотрит.
import './calendar.css';
import { useQuery } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { useLocation, useSearch } from 'wouter';
import { calendarModes, calendarName, type Agenda, type CalendarMode } from '@crm/shared/agenda';
import { kindOf, type Condition, type FieldDef, type Filter, type Json, type ListOption, type RowData } from '@crm/shared/fields';
import { daysIntoWeek } from '@crm/shared/habits';
import { locale, tr } from '@crm/shared/i18n';
import { addDays, daysBetween, nextStep, rangeText, startOf } from '@crm/shared/report';
import { inScope } from '@crm/shared/rights';
import { formatInZone } from '@crm/shared/slots';
import { inCalendar, instant, ourToday, ourZone, ownZone, zoned } from '@crm/shared/zone';
import { api, refresh, steady, useGet, useSend } from '../../app/api';
import { useDirectory, useMe } from '../../app/session';
import type { Labels } from '../../ui/fields';
import { IconButton, Segmented, Select } from '../../ui/kit';
import { useNarrow } from '../../ui/media';
import { say } from '../../ui/toast';
import { DayList, Hours } from './CalendarHours';
import { Month } from './CalendarMonth';
import { Plan } from './CalendarPlan';
import { LimitBar } from './Limit';
import { limitText, putRow, rowsQuery, titleOf, type BaseInfo, type Look, type Row } from './data';

/** Место: сотрудник или строка, к которой записывают. */
export type Spot = Agenda['places'][number];
/** Всё, что нужно видам календаря. */
export interface Cal {
  base: BaseInfo;
  field: FieldDef;
  /** Поле с последним днём брони, если оно человеку открыто. */
  until?: FieldDef;
  /** Поле «к кому», если оно человеку открыто. */
  by?: FieldDef;
  zone: string;
  today: string;
  rows: Row[];
  /** Строка есть на экране: её занятое время видно самой карточкой. */
  shows: (rowId: string | undefined) => boolean;
  /** Сколько минут длится запись. */
  lengthOf: (r: Row) => number;
  grid: Agenda;
  /** Сетка ещё от прошлых дней: новая в пути. */
  stale: boolean;
  /** На экране уже всё, что есть в этих днях. */
  ready: boolean;
  adds: boolean;
  movable: (r: Row) => boolean;
  dayOf: (r: Row) => string;
  spotOf: (r: Row) => string | null;
  spotName: (id: string) => string;
  facts: (r: Row) => { title: string; service: string; status?: ListOption; full: string };
  drag: Drag | null;
  setDrag: (d: Drag | null) => void;
  move: (row: Row, data: RowData) => void;
  onOpen: (id: string) => void;
  /** Время или дни и место: остальное человек допишет в форме. */
  create: (at: Json, spot?: Spot | null, until?: string) => void;
}
/** Что и за какое место взяли. grab: день у месяца, сдвиг в минутах у часов, в днях у шахматки. edge: тянут последний день. */
export interface Drag {
  row: Row;
  grab: number | string;
  edge?: boolean;
}

export interface CalendarProps {
  base: BaseInfo;
  look: Look;
  field: FieldDef;
  onOpen: (id: string) => void;
  onCreate: (start: RowData, labels: Labels) => void;
  /** Каким открыть. */
  start?: CalendarMode | null;
  /** Под каким именем браузер помнит, что человек переключил. Пусто: не помнит, и выбранного дня в адресе страницы тоже нет. */
  keep?: string;
  /** Как в адресе страницы называется открытый день: «Назад» возвращает к нему, а новый заход открывает сегодня. */
  at?: string;
  /** Свободное место открывает процесс, и права добавлять строки для этого не нужно. */
  adds?: boolean;
  /** Из каких полей берётся статус: первый список. */
  columns?: string[];
  /** Места мало: вместо сетки часов список. */
  small?: boolean;
}
const keptKey = (keep: string) => `crm-calendar-${keep}`;
/** Что человек переключил. mode действует, пока вид открывают таким же, как при переключении: новая настройка важнее старой привычки. */
interface Kept {
  mode?: CalendarMode;
  over?: CalendarMode;
  days?: string;
}
const ALL = 'all';
const PLAN_DAYS = ['14', '30'] as const;

export const idOf = (v: Json | undefined): string | null => (Array.isArray(v) ? (v.length ? String(v[0]) : null) : typeof v === 'string' && v ? v : null);
export const dayText = (day: string, o: Intl.DateTimeFormatOptions): string => new Date(`${day}T12:00:00Z`).toLocaleDateString(locale(), { timeZone: 'UTC', ...o });
/** Заголовок: с большой буквы и там, где язык пишет дни и месяцы с маленькой. */
export const headText = (day: string, o: Intl.DateTimeFormatOptions): string => { const s = dayText(day, o); return s.charAt(0).toLocaleUpperCase(locale()) + s.slice(1); };
export const timeText = (at: number, zone: string): string => formatInZone(new Date(at).toISOString(), zone);
const MONTHS = [tr('Январь'), tr('Февраль'), tr('Март'), tr('Апрель'), tr('Май'), tr('Июнь'), tr('Июль'), tr('Август'), tr('Сентябрь'), tr('Октябрь'), tr('Ноябрь'), tr('Декабрь')];

/** Дня из адреса может и не быть в календаре: адрес правят руками. */
const isDay = (d: string | null): d is string => !!d && /^\d{4}-\d\d-\d\d$/.test(d) && d > '1900' && d < '9900' && inCalendar(() => addDays(d, 0)) === d;
/** Открытый день. keep: он стоит в адресе страницы, а сегодняшний в нём не пишется. */
function useDay(today: string, name: string, keep: boolean): [string, (day: string) => void] {
  const [path, go] = useLocation();
  const query = new URLSearchParams(useSearch());
  const [own, setOwn] = useState<string | null>(null);
  const day = keep ? query.get(name) : own;
  return [isDay(day) ? day : today, (next) => {
    if (!keep) return setOwn(next);
    if (next === today) query.delete(name);
    else query.set(name, next);
    go(`${path}${query.size ? `?${query}` : ''}`, { replace: true });
  }];
}

export function Calendar({ base, look, field, onOpen, onCreate, start, keep, at: param = 'day', adds, columns, small }: CalendarProps) {
  const me = useMe();
  const d = useDirectory();
  const narrow = useNarrow();
  const list = narrow || !!small;
  const zone = ourZone();
  const today = ourToday();
  const timed = kindOf(field) === 'datetime';
  const see = (id: string | undefined) => base.fields.find((f) => f.id === id);
  const [until, by, service] = [see(field.stay?.until), see(field.slot?.by ?? field.stay?.by), see(field.slot?.service)];
  const status = (columns?.length ? columns.map(see) : base.fields).find((f) => f?.type === 'list') ?? see(base.fields.find((f) => f.type === 'list')?.id);

  // ——— Какой вид и какие дни ———
  const modes = calendarModes(kindOf(field), !!until);
  const usual = start ?? 'month';
  const [kept, setKept] = useState<Kept>(() => { try { return JSON.parse((keep && localStorage.getItem(keptKey(keep))) || '{}') ?? {}; } catch { return {}; } });
  const remember = (patch: typeof kept) => {
    setKept({ ...kept, ...patch });
    if (keep) localStorage.setItem(keptKey(keep), JSON.stringify({ ...kept, ...patch }));
  };
  const chosen = [kept.over === usual ? kept.mode : undefined, usual].find((m) => m && modes.includes(m)) ?? 'month';
  // В списке день и неделя это одно и то же: выбранный день и полоса недели над ним.
  const mode = list && chosen === 'week' ? 'day' : chosen;
  const [anchor, setAnchor] = useDay(today, param, !!keep);
  const [who, setWho] = useState<string | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const planDays = Number((!list && PLAN_DAYS.find((n) => n === kept.days)) || 14);
  const monthStart = startOf(anchor, 'month');
  const first = mode === 'month' ? startOf(monthStart, 'week') : mode === 'day' ? anchor : startOf(anchor, 'week');
  const monthDays = () => Math.ceil((daysIntoWeek(new Date(`${monthStart}T00:00:00Z`).getUTCDay()) + daysBetween(monthStart, nextStep(monthStart, 'month')) - 1) / 7) * 7;
  const count = mode === 'month' ? monthDays() : mode === 'day' ? 1 : mode === 'week' ? 7 : planDays;
  const days = Array.from({ length: count }, (_, i) => addDays(first, i));
  const end = addDays(first, count);
  /** Список и неделя показывают кого-то одного или всех вместе. В дне у каждого свой столбец. */
  const mixed = !!by && !until && (mode === 'week' || (mode === 'day' && list));

  // ——— Данные ———
  const agenda = useGet<Agenda>(mode === 'month' ? null : `/bases/${base.id}/calendar?${new URLSearchParams({ field: field.id, from: first, until: days.at(-1)! })}`, { placeholderData: (old) => old });
  const grid = agenda.data ?? { timezone: zone, minutes: 30, gap: 0, open: {}, places: [], since: null };
  const { places } = grid;
  const spot = places.find((p) => p.id === who) ?? null;
  const edge = (day: string) => (timed ? instant(day, '00:00', zone).toISOString() : day);
  const at = (f: FieldDef, op: Condition['op'], value: string): Condition => ({ id: `${f.id}-${op}`, field: f.id, op, value });
  // Ночная запись началась вчера: её строку тоже нужно взять. Бронь видна, пока не кончилась, а не пока не началась.
  const since = mode !== 'month' && !agenda.isPlaceholderData ? grid.since : null;
  const filter: Filter = {
    match: 'all', items: [
      until ? { match: 'any', items: [at(field, 'gte', edge(first)), at(until, 'gte', first)] } : at(field, 'gte', since ?? edge(first)), at(field, 'lt', edge(end)),
      ...(spot && by && mixed ? [{ id: 'who', field: by.id, op: by.type === 'link' ? 'has' as const : 'eq' as const, value: spot.id }] : []), ...(look.filter ? [look.filter] : []),
    ],
  };
  const { data, error, isFetching, isPlaceholderData } = steady(useQuery({ ...rowsQuery(base.id, { ...look, filter, sort: [{ field: field.id }], limit: 500, offset: 0, ...(timed && mode !== 'month' ? { lengths: field.id } : {}) }), placeholderData: (old) => old }));
  const rows = (data?.rows ?? []).filter((r) => !Number.isNaN(Date.parse(String(r.data[field.id]))));
  const labels = data?.labels ?? {};
  const shown = new Set(rows.map((r) => r.id));

  // ——— Правка ———
  const writes = (f: FieldDef | undefined) => !f || base.writable.includes(f.id);
  /** Где запись стоит теперь: время или дни всегда, а день и место, если они поменялись. */
  const moved = (row: Row, data: RowData): string => {
    const words = { day: 'numeric', month: 'long' } as const;
    const same = (id: string) => JSON.stringify(data[id] ?? row.data[id]) === JSON.stringify(row.data[id]);
    const [first, last] = [String(data[field.id]), until && (data[until.id] ?? row.data[until.id])];
    const day = timed ? zoned(new Date(first), zone).date : first;
    const when = timed ? [...(day === dayOf(row) ? [] : [dayText(day, words)]), timeText(Date.parse(first), zone)]
      : [!last ? dayText(day, words) : same(field.id) && !same(until!.id) ? tr('до {date}', { date: dayText(String(last), words) }) : tr('{from} – {to}', { from: dayText(day, words), to: dayText(String(last), words) })];
    return tr('{name}: теперь {where}', { name: titleOf(base, row), where: [...when, ...(by && !same(by.id) ? [spotName(idOf(data[by.id]) ?? '')] : [])].join(', ') });
  };
  const send = useSend(({ row, data }: { row: Row; data: RowData }) => api.patch<{ row: Row }>(`/rows/${row.id}`, { version: row.version, data }), {
    refresh: [`/bases/${base.id}`],
    onDone: ({ row: next }, { row, data }) =>
      say(moved(row, data), () => void api.patch(`/rows/${row.id}`, { version: next.version, data: Object.fromEntries(Object.keys(data).map((id) => [id, row.data[id] ?? null])) }).then(() => refresh(`/bases/${base.id}`), (e: Error) => say(e.message))),
  });
  const move = (row: Row, data: RowData) => {
    putRow(base.id, { ...row, data: { ...row.data, ...data } });
    send.mutate({ row, data }, { onError: (e) => { if (Object.keys(e.fields).length) say(e.message); void refresh(`/bases/${base.id}`); } });
  };
  const dayOf = (r: Row) => (timed ? zoned(new Date(String(r.data[field.id])), zone).date : String(r.data[field.id]).slice(0, 10));
  const spotName = (id: string) => places.find((p) => p.id === id)?.name ?? (by?.type === 'user' ? d.user(id)?.name : labels[id]) ?? '…';
  const cal: Cal = {
    base, field, until, by, zone, today, rows, shows: (id) => !!id && shown.has(id), lengthOf: (r) => data?.lengths?.[r.id] ?? grid.minutes, grid, stale: agenda.isPlaceholderData || !agenda.data, ready: !!agenda.data && !!data && !agenda.isPlaceholderData && !isPlaceholderData, drag, setDrag, move, onOpen, spotName, dayOf,
    adds: adds || (base.grant.create && writes(field)),
    movable: (r) => writes(field) && writes(until) && inScope(me.access, base.grant.edit, r.ownerId, r.teamId),
    spotOf: (r) => (by ? idOf(r.data[by.id]) : null),
    facts: (r) => {
      const named = service ? [r.data[service.id] ?? []].flat().map((id) => labels[String(id)]).filter(Boolean).join(', ') : '';
      const option = status && status.options?.find((o) => o.id === r.data[status.id]);
      const title = titleOf(base, r);
      return { title, service: named, status: option, full: [title, named, by && !until ? idOf(r.data[by.id]) && spotName(idOf(r.data[by.id])!) : '', option?.label].filter(Boolean).join(', ') };
    },
    create: (value, spot, last) => onCreate(
      { [field.id]: value, ...(until && last ? { [until.id]: last } : {}), ...(by && spot ? { [by.id]: by.type === 'link' ? [spot.id] : spot.id } : {}) },
      spot ? { [spot.id]: spot.name } : {},
    ),
  };

  // ——— Шапка ———
  const step = (n: number) => setAnchor(mode === 'month' ? nextStep(monthStart, 'month', n) : addDays(anchor, n * (mode === 'plan' ? planDays : mode === 'week' || list ? 7 : 1)));
  const [back, next] = mode === 'month' ? [tr('Прошлый месяц'), tr('Следующий месяц')] : mode === 'plan' ? [tr('Раньше'), tr('Позже')] : mode === 'week' || list ? [tr('Прошлая неделя'), tr('Следующая неделя')] : [tr('Прошлый день'), tr('Следующий день')];
  const title = mode === 'month' ? `${MONTHS[Number(monthStart.slice(5, 7)) - 1]} ${Number(monthStart.slice(0, 4))}` : mode === 'day' ? headText(anchor, { weekday: list ? 'short' : 'long', day: 'numeric', month: list ? 'short' : 'long', ...(anchor.slice(0, 4) === today.slice(0, 4) ? {} : { year: 'numeric' }) }) : list ? tr('{from} – {to}', { from: dayText(first, { day: 'numeric', month: 'short' }), to: dayText(days.at(-1)!, { day: 'numeric', month: 'short' }) }) : rangeText({ from: first, to: days.at(-1)! });
  // Порядок всегда как в самом списке, иначе от дня к дню цвета менялись бы местами.
  const colors = mode === 'month' ? [] : (status?.options ?? []).filter((o) => rows.some((r) => r.data[status!.id] === o.id));
  const open = (day: string) => { setAnchor(day); remember({ mode: 'day', over: usual }); };
  return (
    <div className="calendar" data-mode={mode} aria-busy={isFetching || agenda.isFetching}>
      <LimitBar text={limitText(data, error) ?? (mode === 'month' ? null : (grid.limit ?? null))} />
      <div className="calendar-head">
        <IconButton label={back} onClick={() => step(-1)}><ChevronLeft size={18} /></IconButton>
        <h2 aria-live="polite">{title}</h2>
        <IconButton label={next} onClick={() => step(1)}><ChevronRight size={18} /></IconButton>
        <button type="button" className="btn small" onClick={() => setAnchor(today)}>{tr('Сегодня')}</button>
        {mixed && places.length > 1 && (
          <div className="calendar-who"><Select label={by.name} value={spot?.id ?? ALL} options={[{ value: ALL, label: tr('{name}: все', { name: by.name }) }, ...places.map((p) => ({ value: p.id, label: p.name }))]} onChange={(v) => setWho(v === ALL ? null : v)} /></div>
        )}
        {data && data.total > data.rows.length && <span className="hint">{tr('Показаны первые 500 из {total}. Уточните фильтр.', { total: data.total })}</span>}
        <span className="grow" />
        {mode === 'plan' && !list && <Segmented label={tr('Сколько дней показать')} value={String(planDays)} onChange={(n) => remember({ days: n })} options={PLAN_DAYS.map((n) => ({ value: n as string, label: tr('{n} {n|день|дня|дней}', { n: Number(n) }) }))} />}
        {modes.length > 1 && (
          <Segmented label={tr('Вид календаря')} value={mode} onChange={(m) => remember({ mode: m, over: usual })}
            options={modes.filter((m) => !list || m !== 'week').map((m) => ({ value: m, label: calendarName(m), ...(m === 'plan' ? { hint: planHint() } : {}) }))} />
        )}
      </div>
      {agenda.error && mode !== 'month' && <p className="form-error" role="alert">{agenda.error.message}</p>}
      {mode === 'month' ? <Month cal={cal} month={monthStart} days={days} onDay={modes.includes('day') ? open : undefined} />
        : mode === 'plan' ? <Plan cal={cal} days={days} />
          : list ? <DayList cal={cal} day={anchor} who={spot} onDay={setAnchor} />
            : <Hours key={mode} cal={cal} days={days} who={mode === 'week' ? spot : undefined} onDay={mode === 'week' ? open : undefined} />}
      {(colors.length > 1 || (timed && ownZone() !== zone)) && (
        <div className="calendar-foot">
          {colors.map((s) => <span key={s.id}><i className="dot" data-color={s.color ?? 'slate'} /> {s.label}</span>)}
          {timed && ownZone() !== zone && <small className="hint">{tr('Время показано по часам компании: {zone}', { zone })}</small>}
        </div>
      )}
    </div>
  );
}
export const planHint = (): string => tr('Шахматка: места по строкам, дни по столбцам, брони полосами. Сразу видно, что свободно');
