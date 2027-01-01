// Месяц: дни клетками. Строку переносят на другой день, время при этом остаётся прежним.
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { clockOf } from '@crm/shared/agenda';
import { kindOf, type RowData } from '@crm/shared/fields';
import { weekOrder } from '@crm/shared/habits';
import { locale, tr } from '@crm/shared/i18n';
import { addDays, daysBetween } from '@crm/shared/report';
import { stayFree } from '@crm/shared/slots';
import { instant, zoned } from '@crm/shared/zone';
import { Dialog } from '../../ui/kit';
import { dayText, timeText, type Cal } from './Calendar';
import type { Row } from './data';

/** Бронь длиннее показа всё равно не видна целиком, а опечатка в годе не должна подвесить страницу. */
const LONGEST = 100;
const WEEK = [tr('Пн'), tr('Вт'), tr('Ср'), tr('Чт'), tr('Пт'), tr('Сб'), tr('Вс')];

export function Month({ cal, month, days, onDay }: { cal: Cal; month: string; days: string[]; /** Открыть день по часам. */ onDay?: (day: string) => void }) {
  const { field, until, zone, rows, today, adds, drag, setDrag, dayOf } = cal;
  const [over, setOver] = useState<string | null>(null);
  const [more, setMore] = useState<string | null>(null);
  const timed = kindOf(field) === 'datetime';
  const byDay = new Map<string, Row[]>();
  for (const r of rows) {
    const [from, last] = [dayOf(r), until && typeof r.data[until.id] === 'string' ? String(r.data[until.id]) : null];
    // Бронь по дням занимает все свои дни, а не только первый.
    const free = last && last >= from ? stayFree(field.stay!.turn, last) : from;
    const start = until && from < days[0] ? days[0] : from;
    for (let day = start, n = 0; n === 0 || (day < free && n < LONGEST); day = addDays(day, 1), n++) byDay.set(day, [...(byDay.get(day) ?? []), r]);
  }
  const fresh = (day: string) => cal.create(timed ? instant(day, '10:00', zone).toISOString() : day, null, until && (field.stay!.turn ? addDays(day, 1) : day));
  /** На сколько дней сдвинули: бронь переезжает целиком. */
  const moved = (row: Row, from: string, day: string): RowData => {
    if (timed) return { [field.id]: instant(day, clockOf(zoned(new Date(String(row.data[field.id])), zone).minutes), zone).toISOString() };
    const n = daysBetween(from, day) - 1;
    return { [field.id]: addDays(dayOf(row), n), ...(until && typeof row.data[until.id] === 'string' ? { [until.id]: addDays(String(row.data[until.id]), n) } : {}) };
  };
  const item = (r: Row, day: string) => (
    <button key={r.id} type="button" className="day-item" data-next={(!!until && dayOf(r) !== day) || undefined} draggable={cal.movable(r)} onDragStart={(e) => { e.dataTransfer.setData('text/plain', cal.facts(r).title); setDrag({ row: r, grab: day }); }} onDragEnd={() => { setDrag(null); setOver(null); }} onClick={() => cal.onOpen(r.id)}>
      {timed && <small>{timeText(Date.parse(String(r.data[field.id])), zone)}</small>} {cal.facts(r).title}
    </button>
  );
  return (
    <>
      <div className="calendar-grid">
        {weekOrder().map((n) => <span key={n} className="week-day">{WEEK[n - 1]}</span>)}
        {days.map((day) => {
          const list = byDay.get(day) ?? [];
          const date = new Date(`${day}T12:00:00Z`);
          const name = <><span className="day-week">{WEEK[(date.getUTCDay() + 6) % 7]}, </span>{date.getUTCDate()}</>;
          return (
            // Щелчок по пустому месту дня делает то же, что плюс. С клавиатуры и программой чтения с экрана пользуются плюсом.
            <div key={day} className="day" data-out={day.slice(0, 7) !== month.slice(0, 7) || undefined} data-empty={!list.length || undefined} data-today={day === today || undefined} data-over={over === day || undefined} data-adds={adds || undefined}
              onClick={(e) => { if (adds && !(e.target as Element).closest('button')) fresh(day); }}
              onDragOver={(e) => { if (drag) { e.preventDefault(); setOver(day); } }}
              onDrop={(e) => { e.preventDefault(); if (drag && drag.grab !== day) cal.move(drag.row, moved(drag.row, String(drag.grab), day)); setDrag(null); setOver(null); }}>
              <div className="day-head">
                {onDay ? <button type="button" className="day-open" aria-label={tr('Открыть день: {date}', { date: dayText(day, { weekday: 'long', day: 'numeric', month: 'long' }) })} onClick={() => onDay(day)}>{name}</button> : <span>{name}</span>}
                {adds && <button type="button" className="icon-btn" aria-label={tr('Добавить на {date}', { date: date.toLocaleDateString(locale(), { timeZone: 'UTC' }) })} onClick={() => fresh(day)}><Plus size={14} /></button>}
              </div>
              {list.slice(0, 4).map((r) => item(r, day))}
              {list.length > 4 && <button type="button" className="link" onClick={() => setMore(day)}>{tr('Ещё {n}', { n: list.length - 4 })}</button>}
            </div>
          );
        })}
      </div>
      <Dialog open={!!more} onOpenChange={() => setMore(null)} title={more ? dayText(more, { day: 'numeric', month: 'long' }) : ''}>
        <div className="day-all">{more && (byDay.get(more) ?? []).map((r) => item(r, more))}</div>
      </Dialog>
    </>
  );
}
