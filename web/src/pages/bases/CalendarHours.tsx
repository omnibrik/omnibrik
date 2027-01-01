// День и неделя по часам. На широком экране сетка: в дне столбец у каждого, к кому записывают, в неделе у каждого дня. На телефоне список выбранного дня.
import { ChevronDown, Plus } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type DragEvent, type MouseEvent, type ReactNode } from 'react';
import { byDays, clockOf, crowdOut, freeSpans, gridHours, LEAST, shifted, sideBySide, snap, spansOf, without, type Held, type Part, type Span } from '@crm/shared/agenda';
import { locale, tr } from '@crm/shared/i18n';
import { addDays, startOf } from '@crm/shared/report';
import { hourLook } from '@crm/shared/slots';
import { instant, zoned } from '@crm/shared/zone';
import { Pill } from '../../ui/kit';
import { useNow } from '../tasks/parts';
import { dayText, headText, timeText, type Cal, type Spot } from './Calendar';
import type { Row } from './data';

/** Точек экрана на минуту: четверть часа остаётся высотой в строку. */
const PX = 1.2;
const MINUTE = 60_000;
/** Ширина шкалы часов и полоски «+3» в точках. */
const AXIS = 56;
const MORE = 26;

interface Booked extends Part {
  row: Row;
  spot: string | null;
  /** Настоящие начало и конец. */
  at: number;
  ends: number;
}
function bookedOn(cal: Cal, days: string[]): Booked[] {
  return cal.rows.flatMap((row) => {
    const at = Date.parse(String(row.data[cal.field.id]));
    const ends = at + cal.lengthOf(row) * MINUTE;
    return byDays(at, ends, cal.zone).filter((p) => days.includes(p.day)).map((p) => ({ ...p, row, spot: cal.spotOf(row), at, ends }));
  });
}
/** Часы приёма. Пока новые в пути, сетка держится на прежних и не прыгает. */
const openOn = (cal: Cal, day: string, spot?: Spot | null): Span[] => {
  const hours = spot?.open ?? cal.grid.open;
  return spansOf(hours, cal.stale ? (Object.keys(hours)[0] ?? day) : day);
};
/** По сколько минут двигается время. */
const stepOf = (cal: Cal): number => Math.min(Math.max(cal.field.slot?.step ?? 15, 5), 30);
const minuteNow = (cal: Cal, now: number): number => zoned(new Date(now), cal.zone).minutes;
const moment = (cal: Cal, day: string, minute: number): string => instant(day, clockOf(minute), cal.zone).toISOString();
/** Чем занято место в этот день, вместе с перерывами. undefined: у поля нет правил, и время ничего не держит. */
const heldOn = (cal: Cal, day: string, spot?: Spot | null): Held[] | undefined => (spot ? spot.held : cal.by ? undefined : cal.grid.held)?.filter((h) => h.day === day);
/** Минута, раньше которой на сегодня уже не записывают. */
const passed = (cal: Cal, day: string): number => (day < cal.today ? 1440 : day > cal.today ? 0 : Math.ceil(minuteNow(cal, Date.now()) / stepOf(cal)) * stepOf(cal));
/** Свободное время у того, к кому записывают: такое, какое отдаст и сервер. */
const freeOn = (cal: Cal, day: string, spot: Spot | null | undefined, parts: Booked[]): Span[] =>
  freeSpans(openOn(cal, day, spot), [{ from: 0, to: passed(cal, day) }, ...(heldOn(cal, day, spot) ?? parts.filter((p) => !spot || p.spot === spot.id))], cal.grid.gap);
/** Первое свободное время: с него открывается форма по кнопке. Не выбрано, к кому: ищем у всех. */
function freeAt(cal: Cal, day: string, spot: Spot | null | undefined, parts: Booked[]): number {
  const free = (spot || !cal.grid.places.length ? [spot] : cal.grid.places).flatMap((p) => freeOn(cal, day, p, parts)).sort((a, b) => a.from - b.from);
  return (free.find((x) => x.to - x.from >= cal.grid.minutes) ?? free[0] ?? openOn(cal, day, spot)[0] ?? { from: 600 }).from;
}
/** Подпись часа: «9 AM» там, где часов двенадцать, и «09:00», где их двадцать четыре. */
const hourText = (h: number): string => new Date(Date.UTC(2024, 0, 1, h)).toLocaleTimeString(locale(), { timeZone: 'UTC', hour: hourLook(), ...(hourLook() === 'numeric' ? {} : { minute: '2-digit' }) });
const hoursText = (cal: Cal, b: Pick<Booked, 'at' | 'ends'>) => `${timeText(b.at, cal.zone)}–${timeText(b.ends, cal.zone)}`;
/** Минута дня на часах: 1440 это уже полночь следующего. */
const clockText = (cal: Cal, day: string, minute: number): string => timeText(minute >= 1440 ? instant(addDays(day, 1), '00:00', cal.zone).getTime() : Date.parse(moment(cal, day, minute)), cal.zone);

interface Column {
  key: string;
  day: string;
  /** null: строки, у которых не выбрано, к кому. undefined: о людях речи нет. */
  spot?: Spot | null;
  parts: Booked[];
}
/** Столбцы дня: все, кто принимает, и те, у кого есть записи. В день, когда не принимает никто, видны все. */
function peopleColumns(cal: Cal, day: string): Column[] {
  const parts = bookedOn(cal, [day]);
  const used = new Set(parts.map((p) => p.spot));
  const { places } = cal.grid;
  const works = (p: Spot) => openOn(cal, day, p).length > 0;
  const known = places.some(works) ? places.filter((p) => used.has(p.id) || works(p)) : places;
  const others = [...used].flatMap((id) => (id && !places.some((p) => p.id === id) ? [{ id, name: cal.spotName(id) }] : []));
  const spots: (Spot | null | undefined)[] = cal.by ? [...(used.has(null) ? [null] : []), ...known, ...others] : [];
  return (spots.length ? spots : [undefined]).map((spot) => ({ key: spot?.id ?? '', day, spot, parts: spot === undefined ? parts : parts.filter((p) => p.spot === (spot?.id ?? null)) }));
}

export function Hours({ cal, days, who, onDay }: { cal: Cal; days: string[]; /** В неделе: чьи записи показаны. */ who?: Spot | null; onDay?: (day: string) => void }) {
  const now = useNow();
  const box = useRef<HTMLDivElement>(null);
  const week = days.length > 1;
  const parts = week ? bookedOn(cal, days) : [];
  const columns = week ? days.map((day): Column => ({ key: day, day, spot: who ?? undefined, parts: parts.filter((p) => p.day === day) })) : peopleColumns(cal, days[0]);
  const range = gridHours(columns.flatMap((c) => openOn(cal, c.day, c.spot)), columns.flatMap((c) => c.parts));
  const least = week ? 104 : 148;
  const size = { '--cols': columns.length, '--least': `${least}px`, '--more': `${MORE}px` } as CSSProperties;
  const [wide, setWide] = useState(0);
  useLayoutEffect(() => {
    const look = new ResizeObserver(([e]) => setWide(e.contentRect.width));
    look.observe(box.current!);
    return () => look.disconnect();
  }, []);
  const column = Math.max((wide - AXIS) / columns.length, least);
  /** Уже этого на карточке не поместится даже время. */
  const card = hourLook() === 'numeric' ? 62 : 50;
  useEffect(() => {
    const e = box.current;
    if (!cal.ready || !e) return;
    // Сегодня видно то, что сейчас, а в другие дни начало работы. Хвост вчерашней ночи начало не сдвигает.
    const from = days.includes(cal.today) ? minuteNow(cal, Date.now()) - 45 : Math.min(...columns.flatMap((c) => [...openOn(cal, c.day, c.spot), ...c.parts.filter((p) => !p.before)]).map((x) => x.from), range.to);
    // С целого часа, и над ним немного места: иначе шапка разрезала бы его подпись пополам.
    const [hour, over] = [60 * PX, 10];
    e.scrollTop = Math.floor((Math.min((from - range.from) * PX, e.scrollHeight - e.clientHeight) + over) / hour) * hour - over;
    if (week) e.scrollLeft = Math.max(days.indexOf(cal.today), 0) * e.querySelector<HTMLElement>('.hours-column')!.offsetWidth;
    // Дальше прокруткой распоряжается человек: новые записи её не сдвигают.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [days[0], cal.ready]);
  return (
    <div className="hours" ref={box} style={size}>
      <div className="hours-head">
        <span className="hours-corner" />
        {columns.map((c) => (
          <div key={c.key} className="hours-name" data-today={(week && c.day === cal.today) || undefined}>
            {week ? <button type="button" className="day-open" aria-label={tr('Открыть день: {date}', { date: dayText(c.day, { weekday: 'long', day: 'numeric', month: 'long' }) })} onClick={() => onDay?.(c.day)}>{headText(c.day, { weekday: 'short' })} <b>{Number(c.day.slice(8))}</b></button>
              : <b title={c.spot?.name}>{c.spot === null ? tr('Не назначено') : (c.spot?.name ?? cal.field.name)}</b>}
            {cal.adds && <button type="button" className="icon-btn" aria-label={c.spot && !week ? tr('Добавить: {label}', { label: c.spot.name }) : tr('Добавить на {date}', { date: dayText(c.day, { day: 'numeric', month: 'long' }) })} onClick={() => cal.create(moment(cal, c.day, freeAt(cal, c.day, c.spot, c.parts)), c.spot)}><Plus size={15} /></button>}
          </div>
        ))}
      </div>
      <div className="hours-body" style={{ height: (range.to - range.from) * PX }}>
        <div className="hours-axis" aria-hidden="true">
          {Array.from({ length: (range.to - range.from) / 60 }, (_, i) => range.from / 60 + i).map((h) => <span key={h} style={{ top: (h * 60 - range.from) * PX }}>{hourText(h)}</span>)}
        </div>
        {columns.map((c) => <HourColumn key={c.key} cal={cal} column={c} range={range} now={c.day === cal.today ? minuteNow(cal, now) : null} names={week && !who && cal.grid.places.length > 1}
          fit={week ? { all: Math.max(1, Math.floor(column / card)), some: Math.max(1, Math.floor((column - MORE) / card)) } : undefined} onMore={onDay && (() => onDay(c.day))} />)}
      </div>
    </div>
  );
}

interface ColumnProps {
  cal: Cal;
  column: Column;
  range: Span;
  now: number | null;
  /** На карточке видно, к кому запись. */
  names: boolean;
  /** Сколько карточек помещается рядом: когда видны все и когда рядом стоит «+3». Нет значения: сколько есть. */
  fit?: { all: number; some: number };
  onMore?: () => void;
}
function HourColumn({ cal, column: c, range, now, names, fit, onMore }: ColumnProps) {
  const { drag, setDrag, by, field, zone } = cal;
  /** Куда встанет время, если нажать или отпустить. */
  const [aim, setAim] = useState<number | null>(null);
  const step = stepOf(cal);
  const y = (minute: number) => (minute - range.from) * PX;
  const minuteAt = (e: MouseEvent) => range.from + (e.clientY - e.currentTarget.getBoundingClientRect().top) / PX;
  // Сетка растянута по видимым записям, а занятое бывает и за её краем.
  const held = (heldOn(cal, c.day, c.spot) ?? []).flatMap((h) => { const [from, to] = [Math.max(h.from, range.from), Math.min(h.to, range.to)]; return from < to ? [{ ...h, from, to }] : []; });
  const busy = held.filter((h) => !cal.shows(h.row));
  // От видимой записи на сетке остаётся перерыв после неё.
  const rests = held.filter((h) => cal.shows(h.row)).flatMap((h) => without(h, c.parts.filter((p) => p.row.id === h.row)));
  const other = !!drag && !!by && c.spot !== undefined && (c.spot?.id ?? null) !== cal.spotOf(drag.row);
  // Сдвинуть с места на «Не назначено» нельзя: сервер сам отдал бы запись самому свободному.
  const takes = !!drag && (!other || (!!c.spot && cal.base.writable.includes(by!.id)));
  /** Когда начнётся запись, если отпустить её здесь. */
  const landing = (e: DragEvent): { minute: number; at: string } => {
    const was = String(drag!.row.data[field.id]);
    const from = zoned(new Date(was), zone);
    const minute = shifted(from.minutes, minuteAt(e) - Number(drag!.grab), step);
    // Время не тронули: остаётся тот же миг, даже если в ночь перевода часов оно на часах бывает дважды.
    return { minute, at: minute === from.minutes && c.day === from.date ? was : moment(cal, c.day, minute) };
  };
  const over = (e: DragEvent) => {
    if (!takes) return;
    e.preventDefault();
    setAim(landing(e).minute);
  };
  const drop = (e: DragEvent) => {
    e.preventDefault();
    if (!takes) return;
    const { at } = landing(e);
    if (other || at !== drag!.row.data[field.id]) cal.move(drag!.row, { [field.id]: at, ...(other ? { [by!.id]: by!.type === 'link' ? [c.spot!.id] : c.spot!.id } : {}) });
    setDrag(null);
    setAim(null);
  };
  /** Когда начнётся новая запись, если нажать здесь: сразу после перерыва, если попали в него. null: тут уже занято. */
  const pressed = (e: MouseEvent): number | null => {
    if (!cal.adds || drag || (e.target as Element).closest('.hour-item, .hours-busy, .hours-more')) return null;
    const minute = snap(minuteAt(e), step, range);
    return held.find((h) => h.from <= minute && h.to > minute)?.to ?? minute;
  };
  const length = drag ? cal.lengthOf(drag.row) : cal.grid.minutes;
  const laid = sideBySide(c.parts);
  const { shown, hidden } = fit ? crowdOut(laid, fit.all, fit.some) : { shown: laid, hidden: [] };
  return (
    // Нажать можно и на пустое место. С клавиатуры и программой чтения с экрана пользуются плюсом над столбцом.
    <div className="hours-column" data-today={now !== null || undefined} data-adds={cal.adds || undefined} onMouseMove={(e) => { if (!drag) setAim(pressed(e)); }} onMouseLeave={() => setAim(null)}
      onClick={(e) => { const minute = pressed(e); if (minute !== null) cal.create(moment(cal, c.day, minute), c.spot); }}
      onDragOver={over} onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setAim(null); }} onDrop={drop}>
      {[...without(range, openOn(cal, c.day, c.spot)), ...rests].map((x) => <i key={x.from} className="hours-closed" style={{ top: y(x.from), height: (x.to - x.from) * PX }} />)}
      {busy.map((h) => { const time = tr('Занято с {from} до {to}', { from: clockText(cal, c.day, h.from), to: clockText(cal, c.day, h.to) }); return <i key={h.from} className="hours-busy" title={time} style={{ top: y(h.from), height: (h.to - h.from) * PX }}><span>{tr('Занято')}</span></i>; })}
      {shown.map((b) => {
        const f = cal.facts(b.row);
        const time = hoursText(cal, b);
        return (
          <button key={b.row.id} type="button" className="hour-item" data-color={f.status?.color ?? 'slate'} data-before={b.before || undefined} data-after={b.after || undefined} data-more={b.more} data-dragging={drag?.row.id === b.row.id || undefined}
            style={{ top: y(b.from), height: Math.max(b.to - b.from, LEAST) * PX, '--lane': b.lane, '--lanes': b.lanes } as CSSProperties}
            title={`${time} ${f.full}`} aria-label={`${time} ${f.full}`} draggable={cal.movable(b.row) && !b.before}
            onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', f.title); setAim(null); setDrag({ row: b.row, grab: (e.clientY - e.currentTarget.getBoundingClientRect().top) / PX }); }}
            onDragEnd={() => { setDrag(null); setAim(null); }} onClick={() => cal.onOpen(b.row.id)}>
            <span className="hour-text">
              <b><small>{timeText(b.at, cal.zone)}</small> {f.title}</b>
              {names && b.spot && <span>{cal.spotName(b.spot)}</span>}
              {f.service && <span>{f.service}</span>}
              {f.status && <span>{f.status.label}</span>}
            </span>
          </button>
        );
      })}
      {hidden.map((h) => <button key={h.from} type="button" className="hours-more" title={tr('Ещё {n}', { n: h.n })} aria-label={tr('Ещё {n}. Открыть день: {date}', { n: h.n, date: dayText(c.day, { weekday: 'long', day: 'numeric', month: 'long' }) })} style={{ top: y(h.from), height: Math.max(h.to - h.from, LEAST) * PX }} onClick={onMore}><span>+{h.n}</span></button>)}
      {aim !== null && (!drag || takes) && <i className="hours-aim" data-drag={!!drag || undefined} style={{ top: y(aim), height: length * PX }}>{clockText(cal, c.day, aim)}</i>}
      {now !== null && now >= range.from && now <= range.to && <i className="hours-now" data-on={c.parts.some((p) => p.from <= now && p.to > now) || undefined} style={{ top: y(now) }} />}
    </div>
  );
}

/** Телефон: день списком по времени, над ним полоса недели. Свободное время видно у того, кто выбран. */
export function DayList({ cal, day, who, onDay }: { cal: Cal; day: string; who: Spot | null; onDay: (day: string) => void }) {
  const tick = useNow();
  const now = day === cal.today ? minuteNow(cal, tick) : null;
  /** Закончившиеся записи развёрнуты. */
  const [all, setAll] = useState(false);
  const week = Array.from({ length: 7 }, (_, i) => addDays(startOf(day, 'week'), i));
  const parts = bookedOn(cal, [day]).sort((a, b) => a.from - b.from || a.to - b.to);
  const { places } = cal.grid;
  const one = who ?? (places.length === 1 ? places[0] : null);
  // К кому запись, человеку закрыто: тогда и о свободном времени сказать нечего.
  const sure = !!one || !(cal.by || cal.field.slot?.by);
  const gaps = cal.adds && sure && !cal.stale ? freeOn(cal, day, one, parts).filter((g) => g.to - g.from >= stepOf(cal)) : [];
  const busy = sure ? (heldOn(cal, day, one) ?? []).filter((h) => !cal.shows(h.row)) : [];
  const range = (x: Span) => ({ from: clockText(cal, day, x.from), to: clockText(cal, day, x.to) });
  const line = (b: Booked) => {
    const f = cal.facts(b.row);
    return (
      <li key={b.row.id}>
        <button type="button" className="day-line" data-now={(now !== null && b.from <= now && b.to > now) || undefined} data-done={(now !== null && b.to <= now) || undefined} onClick={() => cal.onOpen(b.row.id)}>
          <time>{timeText(b.at, cal.zone)}<small>{timeText(b.ends, cal.zone)}</small></time>
          <span><b>{f.title}</b>{(f.service || (cal.by && !one && b.spot)) && <small>{[f.service, cal.by && !one && b.spot ? cal.spotName(b.spot) : ''].filter(Boolean).join(' · ')}</small>}</span>
          {f.status && <Pill color={f.status.color}>{f.status.label}</Pill>}
        </button>
      </li>
    );
  };
  const done = now === null ? [] : parts.filter((p) => p.to <= now);
  const lines: [number, ReactNode][] = [
    ...parts.filter((p) => !done.includes(p)).map((p): [number, ReactNode] => [p.from, line(p)]),
    ...busy.map((h): [number, ReactNode] => [h.from, <li key={`busy-${h.from}`} className="day-busy">{tr('Занято с {from} до {to}', range(h))}</li>]),
    ...gaps.map((g): [number, ReactNode] => [g.from, <li key={`gap-${g.from}`}><button type="button" className="day-gap" onClick={() => cal.create(moment(cal, day, g.from), one)}><Plus size={15} /> {tr('Свободно с {from} до {to}', range(g))}</button></li>]),
  ];
  return (
    <>
      <div className="day-strip" role="group" aria-label={tr('День')}>
        {week.map((d) => <button key={d} type="button" aria-pressed={d === day} data-today={d === cal.today || undefined} aria-label={dayText(d, { weekday: 'long', day: 'numeric', month: 'long' })} onClick={() => onDay(d)}><small>{headText(d, { weekday: 'short' })}</small><b>{Number(d.slice(8))}</b></button>)}
      </div>
      {!parts.length && !cal.stale && <p className="hint">{tr('На этот день записей нет')}</p>}
      <ul className="day-list">
        {done.length > 0 && <li><button type="button" className="day-gap" aria-expanded={all} onClick={() => setAll(!all)}><ChevronDown size={15} /> {tr('Прошло: {n}', { n: done.length })}</button></li>}
        {all && done.map(line)}
        {now !== null && parts.length > 0 && <li className="day-now">{tr('Сейчас {time}', { time: clockText(cal, day, now) })}</li>}
        {lines.sort((a, b) => a[0] - b[0]).map((x) => x[1])}
      </ul>
      {cal.adds && <button type="button" className="btn day-add" onClick={() => cal.create(moment(cal, day, freeAt(cal, day, one, parts)), one)}><Plus size={16} /> {tr('Добавить на {date}', { date: dayText(day, { day: 'numeric', month: 'long' }) })}</button>}
      {cal.adds && cal.by && !one && places.length > 1 && <p className="hint">{tr('Выберите одного в списке «{name}», и здесь появится его свободное время', { name: cal.by.name })}</p>}
    </>
  );
}
