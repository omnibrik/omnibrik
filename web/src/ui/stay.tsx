// «Бронь по дням»: месяц, в котором видно свободные дни. Первое нажатие выбирает начало, второе конец. Одинаково в базе, в задаче, по ссылке, в кабинете клиента и на сайте.
import './slot.css';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useContext, useEffect, useState, type ReactNode } from 'react';
import type { FieldDef, Json, RowData } from '@crm/shared/fields';
import { daysIntoWeek, weekOrder } from '@crm/shared/habits';
import { locale, tr } from '@crm/shared/i18n';
import { slotPick, stayLength, stayText, type FreeTimes } from '@crm/shared/slots';
import { ourToday } from '@crm/shared/zone';
import { useGet } from '../app/api';
import type { InputProps } from './fields';
import { IconButton, Select } from './kit';
import { SlotsFrom } from './slot';

const ANY = 'any';
const say = (day: string, o: Intl.DateTimeFormatOptions) => new Date(`${day}T12:00:00Z`).toLocaleDateString(locale(), { timeZone: 'UTC', ...o });
/** День словами: «пт, 3 апреля». Год нужен, только если он не нынешний. */
export const stayDay = (day: string): string => say(day, { weekday: 'short', day: 'numeric', month: 'long', ...(day.slice(0, 4) === String(new Date().getFullYear()) ? {} : { year: 'numeric' }) });
/** Дни брони одной строкой. */
export const StayDays = ({ from, until }: { from: string; until: string }) => <>{from === until ? stayDay(from) : tr('{from} — {until}', { from: stayDay(from), until: stayDay(until) })}</>;
const shift = (month: string, n: number): string => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1 + n, 1)).toISOString().slice(0, 7);
const daysOf = (month: string): string[] => Array.from({ length: new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate() }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`);

export function StayInput({ field, until, value, data = {}, onData, invalid, plain }: InputProps & { /** Поле с последним днём: его заполняет этот же календарь. */ until: FieldDef; onData: (patch: RowData) => void; /** Две обычные даты. */ plain: ReactNode }) {
  const from = useContext(SlotsFrom);
  // Свои люди выбирают место в соседнем поле. Человек снаружи тоже, если автор ему это поле открыл, а иначе здесь же.
  const inside = from.startsWith('/slots?');
  const near = field.stay?.by ? data[field.stay.by] : null;
  const beside = inside || !!field.stay?.by;
  const [picked, setPicked] = useState<string | null>(slotPick(value));
  const who = beside ? (Array.isArray(near) ? near[0] : near) : picked;
  const first = typeof value === 'string' && value ? value.split('|')[0] : null;
  const last = typeof data[until.id] === 'string' && data[until.id] ? String(data[until.id]) : null;
  const [open, setOpen] = useState(!first || !last);
  const [typed, setTyped] = useState(false);
  const [month, setMonth] = useState(() => (first ?? ourToday()).slice(0, 7));
  /** Начало уже выбрано, ждём конец. limit: до какого дня место свободно. */
  const [start, setStart] = useState<{ day: string; limit: string } | null>(null);
  const query = new URLSearchParams({ field: field.id, from: `${month}-01`, ...(who ? { who: String(who) } : {}) });
  const free = useGet<FreeTimes>(open && !typed ? `${from}${query}` : null, { staleTime: 0, placeholderData: (old) => old });
  const { refetch } = free;
  // Сервер не принял дни: их только что заняли, календарь устарел.
  useEffect(() => {
    if (!invalid) return;
    setOpen(true);
    setStart(null);
    void refetch();
  }, [invalid, refetch]);
  // Другое место: у него свои свободные дни.
  useEffect(() => setStart(null), [who]);
  if (typed) return <div className="slot">{plain}<button type="button" className="link" onClick={() => setTyped(false)}>{tr('Выбрать из свободного')}</button></div>;
  const reply = free.data;
  const rules = reply?.stay ?? { turn: true, min: 1, max: 366 };
  const starts = new Map((reply?.days ?? []).map((d) => [d.date, d.until ?? d.date]));
  if (!open && first && last) {
    return (
      <div className="slot">
        <div className="slot-picked">
          <b><StayDays from={first} until={last} /></b>
          <button type="button" className="btn small" onClick={() => setOpen(true)}>{tr('Другие дни')}</button>
        </div>
      </div>
    );
  }
  const ends = (day: string) => {
    if (!start || day < start.day || day > start.limit) return false;
    const n = stayLength(rules.turn, start.day, day);
    return n >= rules.min && n <= rules.max;
  };
  const press = (day: string) => {
    if (!ends(day)) return setStart({ day, limit: starts.get(day)! });
    onData({ [field.id]: (!beside && picked ? `${start!.day}|${picked}` : start!.day) as Json, [until.id]: day });
    setStart(null);
    setOpen(false);
  };
  const list = daysOf(month);
  const [shownFrom, shownUntil] = start ? [start.day, start.day] : [first, last];
  const wide = [...(rules.min > 1 ? [tr('не меньше: {n}', { n: stayText(rules.turn, rules.min) })] : []), ...(rules.max < 366 ? [tr('не больше: {n}', { n: stayText(rules.turn, rules.max) })] : [])].join(', ');
  return (
    <div className="slot" data-invalid={invalid || undefined}>
      {!!reply?.spots.length && (
        <Select label={tr('Что выбираете')} value={picked ?? reply.who ?? ANY} options={[...(reply.who && !picked ? [] : [{ value: ANY, label: tr('Не важно, что свободно') }]), ...reply.spots.map((s) => ({ value: s.id, label: s.name }))]}
          onChange={(v) => { setPicked(v === ANY ? null : v); if (first) onData({ [field.id]: null, [until.id]: null }); }} />
      )}
      {free.error ? <p className="form-error" role="alert">{free.error.message}</p> : !reply ? <p className="hint" role="status">{tr('Ищем свободные дни…')}</p> : (
        <div className="stay" aria-busy={free.isFetching}>
          <div className="stay-head">
            <IconButton label={tr('Прошлый месяц')} disabled={month <= ourToday().slice(0, 7)} onClick={() => setMonth(shift(month, -1))}><ChevronLeft size={18} /></IconButton>
            <b aria-live="polite">{say(list[0], { month: 'long', year: 'numeric' })}</b>
            <IconButton label={tr('Следующий месяц')} disabled={!reply.next && ![...starts.keys()].some((d) => d.slice(0, 7) > month) && !(start && start.limit.slice(0, 7) > month)} onClick={() => setMonth(shift(month, 1))}><ChevronRight size={18} /></IconButton>
          </div>
          <div className="stay-grid" role="group" aria-label={field.name}>
            {weekOrder().map((n) => <span key={n} aria-hidden="true">{new Date(Date.UTC(2024, 0, n)).toLocaleDateString(locale(), { weekday: 'short', timeZone: 'UTC' })}</span>)}
            {list.map((day, i) => {
              const may = ends(day) || starts.has(day);
              return (
                <button key={day} type="button" disabled={!may} style={i ? undefined : { gridColumnStart: 1 + daysIntoWeek(new Date(`${day}T12:00:00Z`).getUTCDay()) }} data-in={(shownFrom && shownUntil && day >= shownFrom && day <= shownUntil) || undefined} data-end={ends(day) || undefined}
                  aria-pressed={day === shownFrom || day === shownUntil} aria-label={may ? stayDay(day) : tr('{day}, занято', { day: stayDay(day) })} onClick={() => press(day)}>{i + 1}</button>
              );
            })}
          </div>
        </div>
      )}
      {reply && (
        <small className="hint" role="status">
          {start ? tr('Начало: {day}. Теперь выберите последний день.', { day: stayDay(start.day) }) : !starts.size && !reply.next ? tr('Свободных дней больше нет.') : tr('Выберите первый день, потом последний.')}
          {wide && ` ${tr('Можно {rules}.', { rules: wide })}`}
        </small>
      )}
      <div className="slot-more">
        {start && <button type="button" className="link" onClick={() => setStart(null)}>{tr('Выбрать начало заново')}</button>}
        {!start && first && last && <button type="button" className="link" onClick={() => setOpen(false)}>{tr('Оставить как было')}</button>}
        {inside && <button type="button" className="link" onClick={() => setTyped(true)}>{tr('Ввести другое')}</button>}
      </div>
    </div>
  );
}
