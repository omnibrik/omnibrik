// Часы одного человека: график, дни и подробности дня. Сотрудник и руководитель видят один и тот же экран.
import { ChevronLeft, ChevronRight, CircleAlert } from 'lucide-react';
import { keepPreviousData } from '@tanstack/react-query';
import { lazy, Suspense, useState, type ReactNode } from 'react';
import { tr } from '@crm/shared/i18n';
import { rangeText } from '@crm/shared/report';
import { BREAK_FROM, clockText, minutesText, type DayState, type SheetDay, type WorkDay, type WorkReply } from '@crm/shared/worktime';
import { api, useGet, useSend } from '../../app/api';
import { useDirectory, useMe } from '../../app/session';
import { Dialog, Empty, IconButton, Loading, Pill, Segmented } from '../../ui/kit';
import '../reports/reports.css';
import { atClock, bucketsOf, dayName, dayTitle, fixable, moveBy, rangeFor, TIME, type Bucket, type Scale } from './data';
import { FixForm, FixRow } from './Fixes';
import { restText } from './Shift';

const Charts = lazy(() => import('../reports/Charts'));

export const stateName = (s: DayState): string => ({ approved: tr('Одобрено'), waiting: tr('Ждёт одобрения'), open: tr('Смена идёт'), today: tr('День не закончен'), empty: '' })[s];
const STATE_COLOR: Record<DayState, string> = { approved: 'green', waiting: 'gold', open: 'blue', today: 'slate', empty: 'slate' };
/** Главное, что надо знать про день, одной меткой. */
export function DayMark({ d }: { d: SheetDay }) {
  if (d.fix) return <Pill color="orange">{tr('Просит исправить')}</Pill>;
  if (d.state !== 'empty') return <Pill color={STATE_COLOR[d.state]}>{stateName(d.state)}</Pill>;
  return d.away ? <Pill>{tr('Отпуск')}</Pill> : null;
}

const pct = (minute: number) => `${(Math.max(0, Math.min(1440, minute)) / 1440) * 100}%`;
/** Сутки одной полосой: бледное это рабочий день компании, яркое это работа. big: с часами под полосой. */
function Strip({ day, r, big }: { day: WorkDay; r: WorkReply; big?: boolean }) {
  const part = ([a, b]: [number, number], cls: string) => <i key={`${cls}${a}`} className={cls} style={{ left: pct(a), width: `max(2px, calc(${pct(b)} - ${pct(a)}))` }} title={big ? tr('{from}–{to}', { from: clockText(a), to: clockText(Math.min(b, 1440)) }) : undefined} />;
  return (
    <span className="me-strip" data-big={big || undefined} aria-hidden="true">
      <span>{!r.off.includes(day.day) && part([r.hours.from, r.hours.to], 'work')}{day.pieces.map((p) => part(p, 'on'))}</span>
      {big && <span className="me-strip-hours">{[0, 6, 12, 18, 24].map((h) => <small key={h}>{h}:00</small>)}</span>}
    </span>
  );
}

const Fact = ({ name, children }: { name: string; children: ReactNode }) => <div><dt>{name}</dt><dd>{children}</dd></div>;

/** Всё об одном дне: когда работал, из чего сложилось время, исправления и решение. */
export function DayDialog({ r, day: d, onClose }: { r: WorkReply; day: WorkDay; onClose: () => void }) {
  const me = useMe();
  const dir = useDirectory();
  const own = r.user.id === me.id;
  const [fixing, setFixing] = useState(false);
  const approve = useSend(() => api.post<{ done: number; skipped: { why: string }[] }>('/time/approve', { items: [{ userId: r.user.id, day: d.day, minutes: d.minutes }] }), { refresh: TIME });
  const byShift = d.byShift || (r.tracked.shifts && !d.minutes);
  const refused = approve.data?.skipped[0]?.why;
  const mayFix = fixable(d, r.today) && !d.fix && (byShift || d.day < r.today) && (r.tracked.activity || r.tracked.shifts || d.minutes > 0);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={own ? dayTitle(d.day) : tr('{name}: {day}', { name: r.user.name, day: dayName(d.day) })}>
      <div className="me-day">
        <div className="me-day-top"><b className="me-big">{minutesText(d.minutes)}</b><DayMark d={d} /></div>
        {d.active > 0 && <Strip day={d} r={r} big />}
        {d.forgotten && <p className="me-warn"><CircleAlert size={16} aria-hidden="true" /> {tr('Смену не закончили, и система закрыла её по последнему действию. Проверьте время.')}</p>}
        {d.shifts.length > 0 && <ul className="me-shifts">{d.shifts.map((s) => <li key={s.id}><b className="num-text">{s.to ? tr('{from}–{to}', { from: atClock(s.from, r.timezone), to: atClock(s.to, r.timezone) }) : tr('с {from}', { from: atClock(s.from, r.timezone) })}</b> <span className="hint">{restText(s)}</span></li>)}</ul>}
        <dl className="me-facts">
          {d.plan && <Fact name={tr('По графику')}>{tr('{from}–{to}, {total}', { from: d.plan.from, to: d.plan.to, total: minutesText(d.plan.minutes) })}</Fact>}
          {d.first && <Fact name={tr('Первое и последнее действие')}>{tr('{from} и {to}', { from: d.first, to: d.last ?? d.first })}</Fact>}
          {d.active > 0 && <Fact name={tr('Активно в системе')}>{minutesText(d.active)}</Fact>}
          {d.gaps > 0 && <Fact name={tr('Перерывы от {n} минут', { n: BREAK_FROM })}>{minutesText(d.gaps)}</Fact>}
          {d.outside > 0 && <Fact name={tr('Вне рабочего времени')}>{minutesText(d.outside)}</Fact>}
          {d.approvedBy && <Fact name={tr('Одобрено')}>{dir.user(d.approvedBy)?.name ?? '…'}</Fact>}
        </dl>
        {!d.minutes && !d.active && !d.shifts.length && !d.fixes.length && <p className="hint">{d.away ? tr('В этот день отпуск.') : tr('В этот день работы не было.')}</p>}
        {d.fixes.length > 0 && <ul className="me-fixes">{d.fixes.map((f) => <FixRow key={f.id} fix={f} manage={r.manage} own={own} />)}</ul>}
        {refused && <p className="form-error" role="alert">{refused}</p>}
        {fixing ? <FixForm userId={r.user.id} own={own} day={d} byShift={byShift} timezone={r.timezone} onDone={() => setFixing(false)} /> : (
          <div className="row wrap">
            {r.manage && d.state === 'waiting' && !d.fix && <button type="button" className="btn primary" disabled={approve.isPending} onClick={() => approve.mutate()}>{tr('Одобрить {time}', { time: minutesText(d.minutes) })}</button>}
            {mayFix && <button type="button" className="btn" onClick={() => setFixing(true)}>{own ? tr('Время неверное') : tr('Исправить время')}</button>}
          </div>
        )}
      </div>
    </Dialog>
  );
}

/** Подробности одного дня по адресу человека: из табеля и из уведомления. */
export function DayOf({ userId, day, onClose }: { userId: string; day: string; onClose: () => void }) {
  const { data, error } = useGet<WorkReply>(`/time/people/${userId}?from=${day}&to=${day}`);
  if (data) return <DayDialog r={data} day={data.days[0]} onClose={onClose} />;
  return error ? <Dialog open onOpenChange={onClose} title={dayTitle(day)}><p className="form-error">{error.message}</p></Dialog> : null;
}

function Chart({ list, onPick }: { list: Bucket[]; onPick: (key: string) => void }) {
  if (!list.some((b) => b.minutes)) return null;
  return (
    <div className="panel me-chart">
      <Suspense fallback={<div className="me-chart-wait" />}>
        <Charts kind="bars" height={210} stacked={false} goal={null} series={[{ id: 'h', name: tr('отработано'), color: 'var(--c-blue)' }]} onPick={(key) => key && onPick(key)}
          points={list.map((b) => ({ key: b.key, label: b.label, full: b.full, values: { h: Math.round((b.minutes / 60) * 100) / 100 }, texts: { h: minutesText(b.minutes) } }))} />
      </Suspense>
      <p className="hint">{tr('Часы. Нажмите на столбец, чтобы увидеть подробности.')}</p>
    </div>
  );
}

/** id: чьи часы. userId в адресе у себя «me», чтобы ссылка на кабинет ни о ком не говорила. */
export function Hours({ id, start }: { id: string; start?: string }) {
  const [scale, setScale] = useState<Scale>('days');
  const [at, setAt] = useState(start ?? new Date().toLocaleDateString('en-CA'));
  const [open, setOpen] = useState<string | null>(start ?? null);
  const range = rangeFor(scale, at);
  const { data: r, error, isPlaceholderData } = useGet<WorkReply>(`/time/people/${id}?from=${range.from}&to=${range.to}`, { placeholderData: keepPreviousData });
  // Чужое время закрыто: это ответ, а не поломка.
  if (error?.status === 403) return <Empty title={error.message} />;
  if (error) return <Empty title={tr('Часы не загрузились')} text={error.message} />;
  if (!r) return <Loading />;
  const past = r.days.filter((d) => d.day <= r.today);
  const list = bucketsOf(scale, past);
  const t = r.totals;
  const shown = open ? r.days.find((d) => d.day === open) : undefined;
  const pick = (key: string) => {
    if (scale === 'days') return setOpen(key);
    setAt(key);
    setScale('days');
  };
  const facts = [
    t.approved > 0 && tr('одобрено {time}', { time: minutesText(t.approved) }), t.waiting > 0 && tr('ждёт одобрения {time}', { time: minutesText(t.waiting) }),
    t.outside > 0 && tr('вне рабочего времени {time}', { time: minutesText(t.outside) }), t.gaps > 0 && tr('перерывы {time}', { time: minutesText(t.gaps) }),
  ].filter(Boolean);
  return (
    <section className="me-part">
      <div className="me-tools">
        <Segmented label={tr('Показать часы')} value={scale} onChange={setScale} options={[{ value: 'days', label: tr('По дням') }, { value: 'weeks', label: tr('По неделям') }, { value: 'months', label: tr('По месяцам') }]} />
        <div className="me-nav">
          <IconButton label={tr('Раньше')} onClick={() => setAt(moveBy(scale, at, -1))}><ChevronLeft size={18} /></IconButton>
          <span>{rangeText(range)}</span>
          <IconButton label={tr('Позже')} disabled={range.to >= r.today} onClick={() => setAt(moveBy(scale, at, 1))}><ChevronRight size={18} /></IconButton>
        </div>
      </div>
      <div data-old={isPlaceholderData || undefined}>
        <p className="me-total"><b className="me-big">{minutesText(t.minutes)}</b>{facts.length > 0 && <span className="hint">{facts.join(' · ')}</span>}</p>
        <Chart list={list} onPick={pick} />
        {!list.length ? <p className="hint">{tr('Этот период ещё не наступил.')}</p> : (
          <ul className="panel me-days">
            {[...list].reverse().map((b) => {
              const d = scale === 'days' ? b.days[0] : null;
              return (
                <li key={b.key}>
                  <button type="button" onClick={() => pick(b.key)} data-rest={(d && !d.minutes) || undefined}>
                    <span className="me-days-name" data-weekend={(d && r.off.includes(d.day)) || undefined}>{b.full}</span>
                    {d ? <span className="me-days-when num-text">{d.first && d.last && d.first !== d.last ? tr('{from}–{to}', { from: d.first, to: d.last }) : d.first}</span> : <span className="hint">{tr('{n} {n|день|дня|дней}', { n: b.days.filter((x) => x.minutes > 0).length })}</span>}
                    {d && <Strip day={d} r={r} />}
                    <b className="num-text">{b.minutes ? minutesText(b.minutes) : '–'}</b>
                    {d && <span className="me-days-mark"><DayMark d={d} /></span>}
                    <ChevronRight size={16} aria-hidden="true" />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      {shown && <DayDialog key={shown.day} r={r} day={shown} onClose={() => setOpen(null)} />}
    </section>
  );
}
