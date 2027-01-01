// Шахматка: места по строкам, дни по столбцам, брони полосами. Полоса в полклетки у края значит, что в этот же день место занимает или освобождает другой.
import { Plus } from 'lucide-react';
import { useEffect, useRef, useState, type CSSProperties, type DragEvent, type MouseEvent } from 'react';
import { guestOf, sideBySide, stayBar, stayFrom } from '@crm/shared/agenda';
import type { RowData } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { addDays, daysBetween } from '@crm/shared/report';
import { Empty } from '../../ui/kit';
import { dayText, headText, type Cal, type Spot } from './Calendar';
import type { Row } from './data';

/** null: место не выбрано. undefined: место одно на всех. */
interface Line {
  key: string;
  spot?: Spot | null;
  rows: Row[];
}
export function Plan({ cal, days }: { cal: Cal; days: string[] }) {
  const { by, rows, today } = cal;
  const box = useRef<HTMLDivElement>(null);
  const now = days.indexOf(today);
  // На узком экране помещается несколько дней: начинаем со вчерашнего.
  useEffect(() => {
    const e = box.current;
    if (cal.ready && e) e.scrollLeft = (now - 1) * (e.querySelector('.chess-day')?.clientWidth ?? 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [days[0], cal.ready]);
  const places: Spot[] = cal.grid.places;
  const used = new Set(rows.map(cal.spotOf));
  const others = [...used].flatMap((id) => (id && !places.some((p) => p.id === id) ? [{ id, name: cal.spotName(id) }] : []));
  const spots: (Spot | null | undefined)[] = by ? [...(used.has(null) ? [null] : []), ...places, ...others] : [undefined];
  const lines = spots.map((spot): Line => ({ key: spot?.id ?? '', spot, rows: spot === undefined ? rows : rows.filter((r) => cal.spotOf(r) === (spot?.id ?? null)) }));
  if (!lines.length) return cal.stale ? null : <Empty title={tr('Бронировать пока нечего')} text={tr('Добавьте строки в базу, которую выбирают в поле «{name}»: каждая станет строкой шахматки.', { name: by!.name })} />;
  const style = { '--days': days.length, ...(now < 0 ? {} : { '--now': now }) } as CSSProperties;
  return (
    <div className="chess" ref={box} style={style}>
      <div className="chess-head">
        <span className="chess-name">{by?.name ?? cal.field.name}</span>
        {days.map((d, i) => <span key={d} className="chess-day" data-today={d === today || undefined}>{(i === 0 || d.endsWith('-01')) && <em>{headText(d, { month: 'short' })}</em>}<small>{headText(d, { weekday: 'short' })}</small><b>{Number(d.slice(8))}</b></span>)}
      </div>
      {lines.map((l) => <PlanLine key={l.key} cal={cal} line={l} days={days} />)}
    </div>
  );
}

function PlanLine({ cal, line, days }: { cal: Cal; line: Line; days: string[] }) {
  const { field, until, by, drag, setDrag, today } = cal;
  const { spot } = line;
  const { turn } = field.stay!;
  /** Клетка под мышью или место, куда встанет бронь: в половинах дня. */
  const [aim, setAim] = useState<{ from: number; to: number } | null>(null);
  const wide = days.length * 2;
  const last = (r: Row) => (typeof r.data[until!.id] === 'string' ? String(r.data[until!.id]) : cal.dayOf(r));
  const bars = sideBySide(line.rows.flatMap((row) => { const b = stayBar(days[0], days.length, turn, cal.dayOf(row), last(row)); return b ? [{ ...b, row }] : []; }), 1);
  const lanes = Math.max(1, ...bars.map((b) => b.lanes));
  const left = (half: number) => `${(half / wide) * 100}%`;
  const halfAt = (e: MouseEvent, box = e.currentTarget) => { const r = box.getBoundingClientRect(); return Math.min(Math.max(Math.floor(((e.clientX - r.left) / r.width) * wide), 0), wide - 1); };
  const dayAt = (e: MouseEvent, box = e.currentTarget) => Math.floor(halfAt(e, box) / 2);
  const held = ((spot ? spot.held : by ? undefined : cal.grid.held) ?? []).filter((h) => h.day === days[0]);
  /** Занято, а чем, не видно: строка закрыта, убрана фильтром или место держит другая база. */
  const others = held.filter((h) => !cal.shows(h.row));
  const taken = [...bars, ...others];
  /** С какого дня начнётся бронь, если нажать здесь. null: тут уже занято. */
  const pressed = (e: MouseEvent): number | null => (cal.adds && !drag && !(e.target as Element).closest('.chess-bar, .chess-busy') ? stayFrom(halfAt(e), turn, taken) : null);
  const half = turn ? 1 : 0;
  const fresh = (n: number) => cal.create(addDays(days[0], n), spot, addDays(days[0], n + half));
  /** Плюс у названия: первый свободный день начиная с сегодняшнего. */
  const soon = () => { const free = days.findIndex((d, i) => d >= today && !taken.some((x) => x.from <= i * 2 + half && x.to > i * 2 + half)); return free < 0 ? Math.max(days.indexOf(today), 0) : free; };
  const other = !!drag && !!by && spot !== undefined && (spot?.id ?? null) !== cal.spotOf(drag.row);
  const takes = !!drag && (drag.edge ? !other : !other || (!!spot && cal.base.writable.includes(by!.id)));
  /** Какими станут дни, если отпустить здесь. null: так нельзя. */
  const next = (e: DragEvent): { from: string; until: string } | null => {
    const [from, end] = [cal.dayOf(drag!.row), last(drag!.row)];
    const day = days[dayAt(e)];
    if (drag!.edge) return day > from || (!turn && day === from) ? { from, until: day } : null;
    const n = daysBetween(from, addDays(day, -Number(drag!.grab))) - 1;
    return { from: addDays(from, n), until: addDays(end, n) };
  };
  const over = (e: DragEvent) => {
    const to = takes && next(e);
    setAim(to ? stayBar(days[0], days.length, turn, to.from, to.until) : null);
    if (to) e.preventDefault();
  };
  const drop = (e: DragEvent) => {
    e.preventDefault();
    const to = takes && next(e);
    if (to) {
      // Последнего дня в строке не было: сам он из переноса не появится, его впишет человек.
      const ends = drag!.edge || typeof drag!.row.data[until!.id] === 'string';
      const data: RowData = { [field.id]: to.from, ...(ends ? { [until!.id]: to.until } : {}), ...(other ? { [by!.id]: [spot!.id] } : {}) };
      if (other || to.from !== cal.dayOf(drag!.row) || to.until !== last(drag!.row)) cal.move(drag!.row, data);
    }
    setDrag(null);
    setAim(null);
  };
  const away = (e: DragEvent) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setAim(null); };
  const start = (e: DragEvent, row: Row, edge?: boolean) => {
    e.stopPropagation();
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', cal.facts(row).title);
    setDrag({ row, edge, grab: edge ? 0 : daysBetween(cal.dayOf(row), days[dayAt(e, e.currentTarget.closest('.chess-line')!)]) - 1 });
  };
  const name = spot === null ? tr('Место не выбрано') : (spot?.name ?? field.name);
  return (
    <div className="chess-row">
      <div className="chess-name">
        <span title={name}>{name}</span>
        {cal.adds && <button type="button" className="icon-btn" aria-label={tr('Добавить: {label}', { label: name })} onClick={() => fresh(soon())}><Plus size={15} /></button>}
      </div>
      {/* Нажать можно и на пустую клетку. С клавиатуры и программой чтения с экрана пользуются плюсом у названия. */}
      <div className="chess-line" style={{ '--lanes': lanes } as CSSProperties} data-adds={cal.adds || undefined} onMouseMove={(e) => { if (drag) return; const n = pressed(e); setAim(n === null ? null : { from: Math.max(n * 2 + half, 0), to: Math.min(n * 2 + half + 2, wide) }); }} onMouseLeave={() => setAim(null)}
        onClick={(e) => { const n = pressed(e); if (n !== null) fresh(n); }} onDragOver={over} onDragLeave={away} onDrop={drop}>
        {aim && <i className="chess-aim" data-drag={!!drag || undefined} style={{ left: left(aim.from), width: left(aim.to - aim.from) }} />}
        {others.map((h) => <i key={h.from} className="chess-busy" title={tr('Занято')} style={{ left: left(h.from), width: left(h.to - h.from) }}><span>{tr('Занято')}</span></i>)}
        {bars.map((b) => {
          const f = cal.facts(b.row);
          const text = `${f.full}, ${tr('{from} – {to}', { from: dayText(cal.dayOf(b.row), { day: 'numeric', month: 'long' }), to: dayText(last(b.row), { day: 'numeric', month: 'long' }) })}`;
          /** Имя короткой брони выходит на свободные дни после неё. */
          const room = Math.min(wide, ...taken.flatMap((x) => (x.from >= b.to ? [x.from] : []))) - b.from;
          const moves = cal.movable(b.row);
          return (
            <div key={b.row.id} className="chess-bar" data-color={f.status?.color ?? 'slate'} data-before={b.before || undefined} data-after={b.after || undefined} data-dragging={drag?.row.id === b.row.id || undefined} data-short={b.to - b.from <= 4 || undefined} style={{ left: left(b.from), width: left(b.to - b.from), '--lane': b.lane, '--room': room / (b.to - b.from) } as CSSProperties} draggable={moves} onDragStart={(e) => start(e, b.row)} onDragEnd={() => { setDrag(null); setAim(null); }}>
              <button type="button" title={text} aria-label={text} onClick={() => cal.onOpen(b.row.id)}><span>{guestOf(f.title, spot?.name)}</span></button>
              {moves && !b.after && <i className="chess-edge" title={tr('Потяните, чтобы поменять последний день')} draggable onDragStart={(e) => start(e, b.row, true)} />}
            </div>
          );
        })}
      </div>
    </div>
  );
}
