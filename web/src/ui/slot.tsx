// «Время для записи»: дни и свободное время кнопками. Одинаково в базе, в задаче, по ссылке, в кабинете клиента и на сайте.
import './slot.css';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import type { Json } from '@crm/shared/fields';
import { locale, tr } from '@crm/shared/i18n';
import { addDays } from '@crm/shared/report';
import { formatInZone, hourLook, slotPick, type FreeTimes } from '@crm/shared/slots';
import { ourToday, ourZone, ownZone, zoned } from '@crm/shared/zone';
import { useGet } from '../app/api';
import type { InputProps } from './fields';
import { Select } from './kit';

/** Откуда спрашивать свободное время, до параметров: у каждой страницы свой адрес. Для поля базы хватает самого поля. Пусто: формы ещё нет, это образец в конструкторе. */
export const SlotsFrom = createContext('/slots?');

const ANY = 'any';
const dayText = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString(locale(), { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });
const full = (iso: string, timeZone?: string) => new Date(iso).toLocaleString(locale(), { timeZone, weekday: 'short', day: 'numeric', month: 'long', hour: hourLook(), minute: '2-digit' });

/** Дальше этого дня сервер за один раз не смотрит. */
const PAGE = 31;

/** Время записи по часам компании: приходить нужно по ним. Живущему в другом поясе рядом показано его время. */
export function SlotTime({ at, zone }: { at: string; zone: string }) {
  const mine = full(at);
  return <>{full(at, zone)}{mine !== full(at, zone) && <small className="hint"> {tr('По вашим часам: {time}', { time: mine })}</small>}</>;
}

type SlotProps = InputProps & { /** Обычный ввод даты и времени. */ plain: ReactNode };
export function SlotInput(props: SlotProps) {
  const from = useContext(SlotsFrom);
  return from ? <Free key={from} {...props} from={from} /> : <>{props.plain}</>;
}
function Free({ field, value, onChange, data = {}, invalid, plain, from }: SlotProps & { from: string }) {
  // Свои люди выбирают, к кому запись, в соседнем поле. Человек снаружи тоже, если автор ему это поле открыл, а иначе здесь же.
  const inside = from.startsWith('/slots?');
  const beside = inside || !!field.slot?.by;
  const near = field.slot?.by ? data[field.slot.by] : null;
  const [picked, setPicked] = useState<string | null>(slotPick(value));
  const who = beside ? (Array.isArray(near) ? near[0] : near) : picked;
  const service = [field.slot?.service ? (data[field.slot.service] ?? []) : []].flat().join();
  const at = typeof value === 'string' && value ? value.split('|')[0] : null;
  /** День, который уже стоит в поле. */
  const ownDay = (zone: string) => (at && !Number.isNaN(Date.parse(at)) ? zoned(new Date(at), zone).date : null);
  const [pages, setPages] = useState<string[]>(() => { const own = ownDay(ourZone()); return own && own >= addDays(ourToday(), PAGE) ? [own] : []; });
  const [open, setOpen] = useState(!at);
  const [day, setDay] = useState<string | null>(null);
  const [typed, setTyped] = useState(false);
  const page = pages.at(-1);
  const query = new URLSearchParams({ field: field.id, ...(who ? { who: String(who) } : {}), ...(service ? { service } : {}), ...(page ? { from: page } : {}) });
  const free = useGet<FreeTimes>(open && !typed ? `${from}${query}` : null, { staleTime: 0, placeholderData: (old) => old });
  const refetch = free.refetch;
  // Сервер не принял время: его только что заняли, список устарел.
  useEffect(() => {
    if (!invalid) return;
    setOpen(true);
    void refetch();
  }, [invalid, refetch]);
  // Выбрали другую услугу или другого человека: прежнее время могло не подойти. Свои люди решают сами, а сервер проверит.
  const depends = `${beside ? who : ''}|${service}`;
  const was = useRef(depends);
  useEffect(() => {
    if (was.current === depends) return;
    was.current = depends;
    setPages([]);
    setDay(null);
    if (inside || !at) return;
    onChange(null);
    setOpen(true);
  });
  if (typed) {
    return (
      <div className="slot">
        {plain}
        <button type="button" className="link" onClick={() => setTyped(false)}>{tr('Выбрать из свободного')}</button>
      </div>
    );
  }
  const reply = free.data;
  const days = reply?.days ?? [];
  // Список времени ещё не открывали: выбранное раньше всё равно показано по часам компании.
  const zone = reply?.timezone ?? ourZone();
  // Список открывается на дне, который уже выбран. Занят он целиком: об этом говорят, а не показывают молча другой. В прошлом свободного не бывает, о нём и говорить нечего.
  const own = day ? null : ownDay(zone);
  const none = own && own >= zoned(new Date(), zone).date && !days.some((d) => d.date === own) ? own : null;
  const shown = none ? undefined : (days.find((d) => d.date === (day ?? own)) ?? days[0]);
  const mine = ownZone();
  const other = !!at && full(at, zone) !== full(at, mine);
  const choose = (time: string) => {
    onChange((!beside && picked ? `${time}|${picked}` : time) as Json);
    setOpen(false);
  };
  if (!open && at) {
    return (
      <div className="slot">
        <div className="slot-picked">
          <b>{full(at, zone)}</b>
          <button type="button" className="btn small" onClick={() => setOpen(true)}>{tr('Другое время')}</button>
        </div>
        {other && <small className="hint">{tr('По вашим часам: {time}', { time: full(at, mine) })}</small>}
      </div>
    );
  }
  return (
    <div className="slot" data-invalid={invalid || undefined}>
      {!!reply?.spots.length && (
        <Select label={tr('К кому')} value={picked ?? reply.who ?? ANY} options={[...(reply.who && !picked ? [] : [{ value: ANY, label: tr('Не важно, кто свободен') }]), ...reply.spots.map((s) => ({ value: s.id, label: s.name }))]}
          onChange={(v) => { setPicked(v === ANY ? null : v); setPages([]); setDay(null); if (at) onChange(null); }} />
      )}
      {free.error ? <p className="form-error" role="alert">{free.error.message}</p> : !reply ? <p className="hint" role="status">{tr('Ищем свободное время…')}</p> : !days.length ? (
        <p className="hint">{reply.why ? reply.why : reply.next ? tr('В ближайший месяц всё занято. Посмотрите позже.') : pages.length ? tr('Дальше свободного времени нет.') : tr('Свободного времени сейчас нет.')}</p>
      ) : (
        <>
          <div className="slot-days" role="group" aria-label={tr('День')}>
            {days.map((d) => <button key={d.date} type="button" className="chip" aria-pressed={d === shown} onClick={() => setDay(d.date)}>{dayText(d.date)}</button>)}
          </div>
          {none && <p className="hint">{tr('{day}: свободного времени нет. Выберите другой день', { day: dayText(none) })}</p>}
          <div className="slot-times" role="group" aria-label={shown && tr('Время, {day}', { day: dayText(shown.date) })}>
            {shown?.times.map((time) => <button key={time} type="button" className="chip" aria-pressed={time === at} onClick={() => choose(time)}>{formatInZone(time, reply.timezone)}</button>)}
          </div>
        </>
      )}
      {!!field.slot?.service && !!reply?.minutes && days.length > 0 && <small className="hint">{tr('Запись займёт {n} {n|минуту|минуты|минут}', { n: reply.minutes })}</small>}
      <div className="slot-more">
        {pages.length > 0 && <button type="button" className="btn small" onClick={() => { setPages(pages.slice(0, -1)); setDay(null); }}><ChevronLeft size={14} /> {tr('Раньше')}</button>}
        {reply?.next && <button type="button" className="btn small" onClick={() => { setPages([...pages, reply.next!]); setDay(null); }}>{tr('Позже')} <ChevronRight size={14} /></button>}
        {inside && <button type="button" className="link" onClick={() => setTyped(true)}>{tr('Ввести другое')}</button>}
      </div>
      {zone !== mine && <small className="hint">{tr('Время показано по часам компании: {zone}', { zone })}</small>}
    </div>
  );
}
