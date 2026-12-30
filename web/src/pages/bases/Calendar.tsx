// Календарь на месяц по полю с датой. Строку переносят на другой день перетаскиванием.
import { useQuery } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import { useState } from 'react';
import { kindOf, type FieldDef, type Filter, type RowData } from '@crm/shared/fields';
import { daysIntoWeek, weekOrder } from '@crm/shared/habits';
import { locale, tr } from '@crm/shared/i18n';
import { inScope } from '@crm/shared/rights';
import { api, refresh, steady, useSend } from '../../app/api';
import { useMe } from '../../app/session';
import { Dialog, IconButton } from '../../ui/kit';
import { say } from '../../ui/toast';
import { LimitBar } from './Limit';
import { limitText, rowsQuery, titleOf, type BaseInfo, type Look, type Row } from './data';

const pad = (n: number) => String(n).padStart(2, '0');
const isoDay = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const MONTHS = [tr('Январь'), tr('Февраль'), tr('Март'), tr('Апрель'), tr('Май'), tr('Июнь'), tr('Июль'), tr('Август'), tr('Сентябрь'), tr('Октябрь'), tr('Ноябрь'), tr('Декабрь')];
const WEEK = [tr('Пн'), tr('Вт'), tr('Ср'), tr('Чт'), tr('Пт'), tr('Сб'), tr('Вс')];

export function Calendar({ base, look, field, onOpen, onCreate }: { base: BaseInfo; look: Look; field: FieldDef; onOpen: (id: string) => void; onCreate: (start: RowData) => void }) {
  const me = useMe();
  const [month, setMonth] = useState(() => new Date(new Date().getFullYear(), new Date().getMonth(), 1));
  const [drag, setDrag] = useState<Row | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [more, setMore] = useState<string | null>(null);
  const timed = kindOf(field) === 'datetime';
  const before = daysIntoWeek(month.getDay());
  const first = new Date(month.getFullYear(), month.getMonth(), 1 - before);
  const weeks = Math.ceil((before + new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate()) / 7);
  const days = Array.from({ length: weeks * 7 }, (_, i) => new Date(first.getFullYear(), first.getMonth(), first.getDate() + i));
  const end = new Date(first.getFullYear(), first.getMonth(), first.getDate() + days.length);
  const edge = (d: Date) => (timed ? d.toISOString() : isoDay(d));
  const filter: Filter = { match: 'all', items: [{ id: 'from', field: field.id, op: 'gte', value: edge(first) }, { id: 'to', field: field.id, op: 'lt', value: edge(end) }, ...(look.filter ? [look.filter] : [])] };
  const { data, error, isFetching } = steady(useQuery({ ...rowsQuery(base.id, { ...look, filter, sort: [{ field: field.id }], limit: 500, offset: 0 }), placeholderData: (old) => old }));
  const dayOf = (r: Row) => (timed ? isoDay(new Date(String(r.data[field.id]))) : String(r.data[field.id]).slice(0, 10));
  const byDay = new Map<string, Row[]>();
  for (const r of data?.rows ?? []) byDay.set(dayOf(r), [...(byDay.get(dayOf(r)) ?? []), r]);
  const writable = base.writable.includes(field.id);
  const adds = base.grant.create && writable;
  /** Время при переносе на другой день сохраняется. */
  const valueFor = (day: string, old?: string) => {
    if (!timed) return day;
    const t = old ? new Date(old) : new Date(2000, 0, 1, 10, 0);
    return new Date(`${day}T${pad(t.getHours())}:${pad(t.getMinutes())}:00`).toISOString();
  };
  const move = useSend(({ row, day }: { row: Row; day: string }) => api.patch<{ row: Row }>(`/rows/${row.id}`, { version: row.version, data: { [field.id]: valueFor(day, String(row.data[field.id])) } }), {
    refresh: [`/bases/${base.id}`],
    onDone: ({ row: next }, { row }) =>
      say(tr('«{base}» перенесена', { base: titleOf(base, row) }), () => void api.patch(`/rows/${row.id}`, { version: next.version, data: { [field.id]: row.data[field.id] } }).then(() => refresh(`/bases/${base.id}`), (e: Error) => say(e.message))),
  });
  const go = (n: number) => setMonth(new Date(month.getFullYear(), month.getMonth() + n, 1));
  const item = (r: Row) => (
    <button key={r.id} type="button" className="day-item" draggable={writable && inScope(me.access, base.grant.edit, r.ownerId, r.teamId)} onDragStart={(e) => { e.dataTransfer.setData('text/plain', titleOf(base, r)); setDrag(r); }} onDragEnd={() => { setDrag(null); setOver(null); }} onClick={() => onOpen(r.id)}>
      {timed && <small>{new Date(String(r.data[field.id])).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' })}</small>} {titleOf(base, r)}
    </button>
  );
  const today = isoDay(new Date());
  return (
    <div className="calendar" aria-busy={isFetching}>
      <LimitBar text={limitText(data, error)} />
      <div className="calendar-head">
        <IconButton label={tr('Прошлый месяц')} onClick={() => go(-1)}><ChevronLeft size={18} /></IconButton>
        <h2>{MONTHS[month.getMonth()]} {month.getFullYear()}</h2>
        <IconButton label={tr('Следующий месяц')} onClick={() => go(1)}><ChevronRight size={18} /></IconButton>
        <button type="button" className="btn small" onClick={() => setMonth(new Date(new Date().getFullYear(), new Date().getMonth(), 1))}>{tr('Сегодня')}</button>
        {data && data.total > data.rows.length && <span className="hint">{tr('Показаны первые 500 из {total}. Уточните фильтр.', { total: data.total })}</span>}
      </div>
      <div className="calendar-grid">
        {weekOrder().map((n) => <span key={n} className="week-day">{WEEK[n - 1]}</span>)}
        {days.map((d) => {
          const day = isoDay(d);
          const list = byDay.get(day) ?? [];
          return (
            // Щелчок по пустому месту дня делает то же, что плюс. С клавиатуры и программой чтения с экрана пользуются плюсом.
            <div key={day} className="day" data-out={d.getMonth() !== month.getMonth() || undefined} data-empty={!list.length || undefined} data-today={day === today || undefined} data-over={over === day || undefined} data-adds={adds || undefined}
              onClick={(e) => { if (adds && !(e.target as Element).closest('button')) onCreate({ [field.id]: valueFor(day) }); }}
              onDragOver={(e) => { if (drag) { e.preventDefault(); setOver(day); } }}
              onDrop={(e) => { e.preventDefault(); if (drag && dayOf(drag) !== day) move.mutate({ row: drag, day }); setDrag(null); setOver(null); }}>
              <div className="day-head">
                <span><span className="day-week">{WEEK[(d.getDay() + 6) % 7]}, </span>{d.getDate()}</span>
                {adds && <button type="button" className="icon-btn" aria-label={tr('Добавить на {date}', { date: d.toLocaleDateString(locale()) })} onClick={() => onCreate({ [field.id]: valueFor(day) })}><Plus size={14} /></button>}
              </div>
              {list.slice(0, 4).map(item)}
              {list.length > 4 && <button type="button" className="link" onClick={() => setMore(day)}>{tr('Ещё {n}', { n: list.length - 4 })}</button>}
            </div>
          );
        })}
      </div>
      <Dialog open={!!more} onOpenChange={() => setMore(null)} title={more ? new Date(`${more}T00:00:00`).toLocaleDateString(locale(), { day: 'numeric', month: 'long' }) : ''}>
        <div className="day-all">{more && (byDay.get(more) ?? []).map(item)}</div>
      </Dialog>
    </div>
  );
}
