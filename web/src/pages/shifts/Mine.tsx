// «Мои смены»: когда я работаю, свободные смены, обмен и дни, в которые я не могу.
import './shifts.css';
import { ChevronLeft, ChevronRight, Moon, Smartphone } from 'lucide-react';
import { keepPreviousData } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link } from 'wouter';
import { weekOrder } from '@crm/shared/habits';
import { locale, tr } from '@crm/shared/i18n';
import { addDays, nextStep, startOf } from '@crm/shared/report';
import { hoursText, isAwayOn, isNight, shiftDay, weekdayOf, type MyShifts, type ShiftView } from '@crm/shared/shifts';
import { api, useGet, useSend } from '../../app/api';
import { useAskedDay } from '../../app/day';
import { Dialog, Empty, IconButton, Loading, TextField, Toggle } from '../../ui/kit';
import { PhoneCalendar } from '../bases/Phone';
import { AskDialog, AskList } from './Asks';
import { colorOf, hours, range, SHIFTS, tight } from './data';

const localToday = () => new Date().toLocaleDateString('en-CA');

function Row({ s, m, onAsk }: { s: ShiftView; m: MyShifts; onAsk?: () => void }) {
  const kind = m.kinds.find((k) => k.id === s.kindId);
  return (
    <div className="sh-mine-row" data-color={colorOf(s, m.kinds)}>
      <span className="sh-mine-when"><b>{shiftDay(s.day)}</b><span className="num-text">{hoursText(s)}{isNight(s) && <Moon size={13} aria-label={tr('до следующего дня')} />}</span></span>
      <small>{[kind?.name, hours(s.minutes), s.rest ? tr('перерыв {n} мин', { n: s.rest }) : null, s.note].filter(Boolean).join(', ')}</small>
      {onAsk && <button type="button" className="btn" onClick={onAsk}>{tr('Поменяться или отдать')}</button>}
    </div>
  );
}

/** День в моём календаре: смены и отметка «не могу». */
function DayDialog({ day, m, onAsk, onClose }: { day: string; m: MyShifts; onAsk: (s: ShiftView) => void; onClose: () => void }) {
  const [on, setOn] = useState(day in m.cant);
  const [note, setNote] = useState(m.cant[day] ?? '');
  const shifts = m.shifts.filter((s) => s.day === day);
  const save = useSend(() => api.post('/shifts/wishes', { day, on, note }), { refresh: SHIFTS, done: on ? tr('Руководитель увидит это, когда будет составлять график') : tr('Отметка снята'), onDone: onClose });
  const may = (m.rules.wishes || day in m.cant) && day >= m.today;
  const changed = on !== day in m.cant || (on && note !== (m.cant[day] ?? ''));
  return (
    <Dialog open onOpenChange={onClose} title={shiftDay(day)}>
      {shifts.map((s) => <Row key={s.id} s={s} m={m} onAsk={m.rules.swaps !== 'off' && Date.parse(s.startsAt) > Date.parse(m.now) ? () => onAsk(s) : undefined} />)}
      {!shifts.length && <p className="hint">{isAwayOn(m.away, day) ? tr('У вас отпуск') : tr('Смены нет')}</p>}
      {may && (
        <form className="sh-form" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
          <Toggle on={on} onChange={setOn}>{tr('Не могу работать в этот день')}</Toggle>
          {on && <label className="input-field"><span>{tr('Почему, если хочется сказать')}</span><TextField label={tr('Почему, если хочется сказать')} value={note} onChange={setNote} /></label>}
          {on && shifts.length > 0 && <p className="hint">{tr('Уже поставленная смена от этого не исчезнет: отдайте её или поменяйтесь.')}</p>}
          {changed && <div className="dialog-actions"><button type="submit" className="btn primary" disabled={save.isPending}>{tr('Сохранить')}</button></div>}
        </form>
      )}
    </Dialog>
  );
}

function Month({ m, onDay }: { m: MyShifts; onDay: (day: string) => void }) {
  // 1 января 2024 года был понедельник.
  const names = weekOrder().map((n) => `2024-01-0${n}`);
  return (
    <div className="panel sh-month">
      {names.map((d) => <small key={d} aria-hidden="true">{new Date(`${d}T00:00:00Z`).toLocaleDateString(locale(), { weekday: 'short', timeZone: 'UTC' })}</small>)}
      {range(m.range.from, m.range.to).map((day, i) => {
        const list = m.shifts.filter((s) => s.day === day);
        const [cant, away] = [day in m.cant, isAwayOn(m.away, day)];
        const state = [...list.map((s) => hoursText(s)), away ? tr('отпуск') : null, cant ? tr('не могу') : null].filter(Boolean).join(', ');
        return (
          <button key={day} type="button" style={i ? undefined : { gridColumnStart: weekOrder().indexOf(weekdayOf(day)) + 1 }} data-today={day === m.today || undefined} data-past={day < m.today || undefined} data-cant={cant || undefined} data-away={away || undefined} aria-label={[shiftDay(day), state].filter(Boolean).join(': ')} onClick={() => onDay(day)}>
            <span>{Number(day.slice(8))}</span>
            {list.map((s) => <i key={s.id} data-color={colorOf(s, m.kinds)}>{tight(s)}</i>)}
            {!list.length && (away || cant) && <em>{away ? tr('отпуск') : tr('не могу')}</em>}
          </button>
        );
      })}
    </div>
  );
}

export function Mine() {
  const asked = useAskedDay();
  const [at, setAt] = useState(() => asked ?? localToday());
  useEffect(() => { if (asked) setAt(asked); }, [asked]);
  const from = startOf(at, 'month');
  const { data: m, error, isPlaceholderData } = useGet<MyShifts>(`/shifts/mine?from=${from}&to=${addDays(nextStep(from, 'month'), -1)}`, { placeholderData: keepPreviousData });
  // Ближайшая смена бывает и в следующем месяце, пока листают календарь.
  const today = localToday();
  const { data: soon } = useGet<MyShifts>(`/shifts/mine?from=${addDays(today, -1)}&to=${addDays(today, 45)}`);
  const [day, setDay] = useState<string | null>(null);
  const [ask, setAsk] = useState<ShiftView | null>(null);
  const [phone, setPhone] = useState(false);
  const take = useSend((id: string) => api.post<{ asked: boolean }>(`/shifts/${id}/take`), { refresh: SHIFTS });
  if (error && !m) return <Empty title={tr('Смены не загрузились')} text={error.message} />;
  if (!m) return <Loading />;
  if (!m.used && !m.free.length) return <Empty title={tr('График смен пока не составлен')} text={m.manage ? tr('Составьте его на вкладке «График»: свои смены вы увидите здесь.') : tr('Когда руководитель поставит вам смены, они появятся здесь, и вы получите уведомление.')}>{m.manage && <Link href="/shifts" className="btn primary">{tr('Составить график')}</Link>}</Empty>;
  const next = soon?.shifts.find((s) => Date.parse(s.endsAt) > Date.parse(soon.now));
  const running = next && Date.parse(next.startsAt) <= Date.parse(soon!.now);
  const waits = m.asks.filter((a) => a.can.some((x) => x === 'agree' || x === 'approve'));
  const rest = m.asks.filter((a) => !waits.includes(a));
  const total = m.shifts.reduce((n, s) => n + s.minutes, 0);
  const asking = new Set(m.asks.filter((a) => a.kind === 'take' && a.status === 'lead' && a.can.includes('cancel')).map((a) => a.shift.id));
  return (
    <div className="sh-mine">
      {waits.length > 0 && <section className="me-part"><h2>{tr('Ждут вашего ответа')}</h2><AskList asks={waits} kinds={m.kinds} /></section>}
      <section className="me-part">
        <h2>{running ? tr('Сейчас вы на смене') : tr('Ближайшая смена')}</h2>
        <div className="panel sh-next">{next ? <Row s={next} m={m} onAsk={!running && m.rules.swaps !== 'off' ? () => setAsk(next) : undefined} /> : <p className="hint">{tr('В ближайшие полтора месяца смен у вас нет')}</p>}</div>
      </section>
      {m.free.length > 0 && (
        <section className="me-part">
          <h2>{tr('Свободные смены')}</h2>
          <p className="hint">{m.rules.take === 'lead' ? tr('Попросите смену, и руководитель решит, кому её отдать.') : tr('Смена станет вашей сразу. Кто первый нажал, тот и взял.')}</p>
          <ul className="panel sh-free-list">
            {m.free.map((s) => <li key={s.id}><Row s={s} m={m} />{asking.has(s.id) ? <span className="status">{tr('Ждёт руководителя')}</span> : s.block ? <small className="hint">{s.block}</small> : <button type="button" className="btn sh-yes" disabled={take.isPending} onClick={() => take.mutate(s.id)}>{m.rules.take === 'lead' ? tr('Попросить') : tr('Взять смену')}</button>}</li>)}
          </ul>
        </section>
      )}
      <section className="me-part">
        <div className="sh-tools">
          <h2>{tr('Календарь')}</h2>
          <div className="sh-nav">
            <IconButton label={tr('Раньше')} onClick={() => setAt(nextStep(from, 'month', -1))}><ChevronLeft size={18} /></IconButton>
            <span>{new Date(`${from}T00:00:00Z`).toLocaleDateString(locale(), { month: 'long', year: 'numeric', timeZone: 'UTC' })}</span>
            <IconButton label={tr('Позже')} onClick={() => setAt(nextStep(from, 'month', 1))}><ChevronRight size={18} /></IconButton>
          </div>
          <span className="hint">{m.shifts.length ? tr('Смен: {n}, всего {time}', { n: m.shifts.length, time: hours(total) }) : tr('Смен в этом месяце нет')}</span>
        </div>
        <div data-old={isPlaceholderData || undefined}><Month m={m} onDay={setDay} /></div>
        <p className="hint me-under">{m.rules.wishes ? tr('Нажмите на день, чтобы посмотреть смену или отметить, что в этот день вы не можете.') : tr('Нажмите на день, чтобы посмотреть смену.')}</p>
      </section>
      {rest.length > 0 && <section className="me-part"><h2>{tr('Обмены')}</h2><AskList asks={rest} kinds={m.kinds} /></section>}
      <section className="me-part"><button type="button" className="btn" onClick={() => setPhone(true)}><Smartphone size={16} aria-hidden="true" /> {tr('Смены в календаре телефона')}</button></section>
      {day && <DayDialog key={day} day={day} m={m} onClose={() => setDay(null)} onAsk={(s) => { setDay(null); setAsk(s); }} />}
      {ask && <AskDialog shift={ask} m={m} onClose={() => setAsk(null)} />}
      {phone && <PhoneCalendar onClose={() => setPhone(false)} />}
    </div>
  );
}

/** Для «Моей работы» в кабинете: ближайшие смены одной карточкой. */
export function ShiftsBlock() {
  const today = localToday();
  const { data: m } = useGet<MyShifts>(`/shifts/mine?from=${addDays(today, -1)}&to=${addDays(today, 45)}`);
  const list = m?.shifts.filter((s) => Date.parse(s.endsAt) > Date.parse(m.now)).slice(0, 3) ?? [];
  if (!m?.used || (!list.length && !m.free.length)) return null;
  return (
    <section className="me-part">
      <h2>{tr('Мои смены')}</h2>
      {list.length > 0 && <div className="panel sh-next">{list.map((s) => <Row key={s.id} s={s} m={m} />)}</div>}
      <p className="me-under"><Link className="link" href={m.manage ? '/shifts/mine' : '/shifts'}>{m.free.some((s) => !s.block) ? tr('Все смены и {n} {n|свободная|свободные|свободных}', { n: m.free.filter((s) => !s.block).length }) : tr('Все смены')}</Link></p>
    </section>
  );
}
