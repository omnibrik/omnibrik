// Время команды: табель с одобрением, просьбы об исправлении, статистика и отпуска. Свою команду видит руководитель, всех человек с правом «Учёт времени».
import { ArrowLeft, Check, ChevronLeft, ChevronRight, Download } from 'lucide-react';
import { keepPreviousData } from '@tanstack/react-query';
import { useLayoutEffect, useRef, useState } from 'react';
import { Link, Route, Switch } from 'wouter';
import { tr } from '@crm/shared/i18n';
import { addDays, nextStep, rangeText, startOf, type Range } from '@crm/shared/report';
import { can } from '@crm/shared/rights';
import { clockText, minutesText, STATS, type SheetDay, type SheetPerson, type SheetReply, type TeamStats } from '@crm/shared/worktime';
import { api, useGet, useSend } from '../../app/api';
import { useAskedDay } from '../../app/day';
import { useDirectory, useMe } from '../../app/session';
import { Avatar, Dialog, Empty, IconButton, Loading, Picker, Segmented } from '../../ui/kit';
import { TeamAway } from '../people/Away';
import { SubNav } from '../people/SubNav';
import type { Range as Period } from '../reports/data';
import { PeriodPicker } from '../reports/Period';
import { dayName, dayShort, periodQuery, stat, STAT_PERIODS, TIME, useSeesTime, useSetsAway, weekdayShort } from './data';
import { FixRow } from './Fixes';
import { DayOf, Hours, stateName } from './Hours';
import { Change, StatsBlock, timedStats } from './Stats';

interface Item {
  userId: string;
  day: string;
  minutes: number;
}
/** Что можно одобрить сейчас. День с просьбой об исправлении ждёт решения по ней. */
const ready = (p: SheetPerson): Item[] => (p.manage ? p.days.filter((d) => d.state === 'waiting' && !d.fix).map((d) => ({ userId: p.id, day: d.day, minutes: d.minutes })) : []);

/** Команды, время которых открыто: по праву все, руководителю свои. */
function TeamPick({ value, onChange }: { value: string | null; onChange: (id: string | null) => void }) {
  const d = useDirectory();
  const { access } = useMe();
  const teams = can(access, 'time') ? d.teams : d.teams.filter((t) => access.ledIds?.includes(t.id));
  if (teams.length < 2) return null;
  return <Picker label={tr('Команда')} placeholder={tr('Все команды')} value={value ? [value] : []} options={teams.map((t) => ({ value: t.id, label: t.name }))} onChange={([v]) => onChange(v ?? null)} />;
}

function cellText(d: SheetDay | undefined): string {
  if (!d) return '';
  if (d.minutes) return clockText(d.minutes);
  return d.state === 'open' ? tr('идёт') : d.away ? tr('отп.') : d.active ? '0:00' : '';
}
const cellTitle = (day: string, d: SheetDay | undefined) => [dayName(day), d?.minutes ? minutesText(d.minutes) : null, d && d.state !== 'empty' ? stateName(d.state) : null, d?.fix ? tr('просит исправить') : null, d?.forgotten ? tr('смену закрыла система') : null, d?.away ? tr('отпуск') : null, d?.plan ? tr('по графику {time}', { time: minutesText(d.plan.minutes) }) : null].filter(Boolean).join(', ');

function Grid({ r, onDay, onApprove, busy }: { r: SheetReply; onDay: (p: SheetPerson, day: string) => void; onApprove: (items: Item[]) => void; busy: boolean }) {
  const days: string[] = [];
  for (let d = r.range.from; d <= r.range.to; d = addDays(d, 1)) days.push(d);
  const box = useRef<HTMLDivElement>(null);
  // Одобряют последние дни, поэтому табель открывается на них, а не на первом числе.
  useLayoutEffect(() => {
    const [el, last] = [box.current, box.current?.querySelector<HTMLElement>('[data-today]')];
    if (el) el.scrollLeft = last ? last.offsetLeft + last.offsetWidth - el.clientWidth + el.querySelector<HTMLElement>('.me-sheet-sum')!.offsetWidth : 0;
  }, [r.range.from, r.range.to]);
  return (
    <div className="panel me-scroll" ref={box}>
      <table className="me-sheet">
        <thead><tr><th>{tr('Сотрудник')}</th>{days.map((d) => <th key={d} className="me-d" data-rest={r.off.includes(d) || undefined} data-today={d === r.today || undefined}><span>{Number(d.slice(8))}</span><small>{weekdayShort(d)}</small></th>)}<th className="me-sheet-sum">{tr('Всего')}</th></tr></thead>
        <tbody>
          {r.people.map((p) => {
            const items = ready(p);
            return (
              <tr key={p.id}>
                <th scope="row"><Link href={`/me/team/${p.id}`} className="me-person"><span><b>{p.name}</b><small>{!p.tracked ? tr('учёт не ведётся') : p.knownAt ? tr('знает об учёте с {day}', { day: dayShort(p.knownAt.slice(0, 10)) }) : tr('ещё не прочитал об учёте')}</small></span></Link></th>
                {days.map((day) => {
                  const d = p.days.find((x) => x.day === day);
                  const text = cellText(d);
                  return <td key={day} className="me-d" data-rest={r.off.includes(day) || undefined}>{day <= r.today && <button type="button" data-state={d?.state} data-fix={d?.fix || undefined} data-odd={d?.forgotten || undefined} title={cellTitle(day, d)} aria-label={tr('{name}, {day}', { name: p.name, day: cellTitle(day, d) })} onClick={() => onDay(p, day)}>{text}</button>}</td>;
                })}
                <td className="me-sheet-sum"><div><span className="num-text"><b>{minutesText(p.totals.minutes)}</b><small>{p.totals.approved ? tr('одобрено {time}', { time: minutesText(p.totals.approved) }) : tr('не одобрено')}</small></span>{items.length > 0 && <button type="button" className="btn small" disabled={busy} onClick={() => onApprove(items)} title={tr('Одобрить {n} {n|день|дня|дней}', { n: items.length })}><Check size={15} aria-hidden="true" /> {minutesText(items.reduce((s, x) => s + x.minutes, 0))}</button>}</div></td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function Sheet() {
  const [step, setStep] = useState<'week' | 'month'>('month');
  const [at, setAt] = useState(() => new Date().toLocaleDateString('en-CA'));
  const [team, setTeam] = useState<string | null>(null);
  const [open, setOpen] = useState<{ id: string; day: string } | null>(null);
  const [all, setAll] = useState(false);
  const from = startOf(at, step);
  const range: Range = { from, to: addDays(nextStep(from, step), -1) };
  const query = `from=${range.from}&to=${range.to}${team ? `&team=${team}` : ''}`;
  const { data: r, error, isPlaceholderData } = useGet<SheetReply>(`/time/sheet?${query}`, { placeholderData: keepPreviousData });
  const approve = useSend((items: Item[]) => api.post<{ done: number; skipped: { userId: string; day: string; why: string }[] }>('/time/approve', { items }), { refresh: TIME, onDone: () => setAll(false) });
  const d = useDirectory();
  if (error) return <Empty title={tr('Табель не загрузился')} text={error.message} />;
  if (!r) return <Loading />;
  const items = r.people.flatMap(ready);
  const skipped = approve.data?.skipped ?? [];
  return (
    <>
      {!r.on && <p className="me-warn">{tr('Учёт времени в компании выключен. Включает его администратор в настройках личного кабинета.')}</p>}
      {r.fixes.length > 0 && (
        <section className="me-part">
          <h2>{tr('Просят исправить время')}</h2>
          <div className="panel"><ul className="me-fixes">{r.fixes.map((f) => <FixRow key={f.id} fix={f} who manage={r.people.find((p) => p.id === f.userId)?.manage} />)}</ul></div>
        </section>
      )}
      <section className="me-part">
        <div className="me-tools">
          <Segmented label={tr('Период')} value={step} onChange={setStep} options={[{ value: 'week', label: tr('Неделя') }, { value: 'month', label: tr('Месяц') }]} />
          <div className="me-nav">
            <IconButton label={tr('Раньше')} onClick={() => setAt(nextStep(from, step, -1))}><ChevronLeft size={18} /></IconButton>
            <span>{rangeText(range)}</span>
            <IconButton label={tr('Позже')} disabled={range.to >= r.today} onClick={() => setAt(nextStep(from, step, 1))}><ChevronRight size={18} /></IconButton>
          </div>
          <TeamPick value={team} onChange={setTeam} />
          <span className="me-tools-end">
            <a className="btn" href={`/api/time/sheet/export?${query}`} download><Download size={16} aria-hidden="true" /> Excel</a>
            {items.length > 0 && <button type="button" className="btn primary" onClick={() => setAll(true)}>{tr('Одобрить всё')}</button>}
          </span>
        </div>
        {skipped.length > 0 && (
          <div className="me-warn"><div><p>{tr('Не одобрено {n} {n|день|дня|дней}:', { n: skipped.length })}</p><ul>{skipped.slice(0, 8).map((x) => <li key={x.userId + x.day}>{tr('{name}, {day}: {why}', { name: d.user(x.userId)?.name ?? '…', day: dayShort(x.day), why: x.why })}</li>)}</ul></div></div>
        )}
        {!r.people.length ? <Empty title={tr('В команде пока никого нет')} text={tr('Людей в команду добавляют в разделе «Сотрудники».')} /> : (
          <div data-old={isPlaceholderData || undefined}>
            <Grid r={r} busy={approve.isPending} onApprove={(x) => approve.mutate(x)} onDay={(p, day) => setOpen({ id: p.id, day })} />
            <ul className="me-legend">
              <li><i data-state="approved" /> {tr('Одобрено, идёт в зарплату')}</li>
              <li><i data-state="waiting" /> {tr('Ждёт одобрения')}</li>
              <li><i data-fix /> {tr('Просит исправить')}</li>
              <li><i data-odd /> {tr('Смену закрыла система')}</li>
            </ul>
          </div>
        )}
      </section>
      <Dialog open={all} onOpenChange={setAll} title={tr('Одобрить время')}>
        <p>{tr('{days} {days|день|дня|дней} у {people} {people|человека|человек|человек}, всего {time}. Одобренные часы попадут в ближайшую ведомость.', { days: items.length, people: new Set(items.map((x) => x.userId)).size, time: minutesText(items.reduce((s, x) => s + x.minutes, 0)) })}</p>
        <div className="dialog-actions"><button type="button" className="btn primary" disabled={approve.isPending} onClick={() => approve.mutate(items)}>{tr('Одобрить')}</button></div>
      </Dialog>
      {open && <DayOf userId={open.id} day={open.day} onClose={() => setOpen(null)} />}
    </>
  );
}

function Numbers() {
  const d = useDirectory();
  const [period, setPeriod] = useState<Period>({ kind: 'month' });
  const [team, setTeam] = useState<string | null>(null);
  const { data: r, error, isPlaceholderData } = useGet<TeamStats>(`/time/stats?${periodQuery(period)}${team ? `&team=${team}` : ''}`, { placeholderData: keepPreviousData });
  if (error) return <Empty title={tr('Статистика не загрузилась')} text={error.message} />;
  if (!r) return <Loading />;
  const ids = timedStats(r.timed);
  return (
    <section className="me-part">
      <div className="me-tools"><PeriodPicker value={period} onChange={setPeriod} kinds={STAT_PERIODS} /><TeamPick value={team} onChange={setTeam} /></div>
      {!r.people.length ? <Empty title={tr('В команде пока никого нет')} text={tr('Людей в команду добавляют в разделе «Сотрудники».')} /> : (
        <div data-old={isPlaceholderData || undefined}>
          <div className="panel me-scroll">
            <table className="me-stats me-stats-team">
              <thead><tr><th>{tr('Сотрудник')}</th>{ids.map((k) => <th key={k} title={tr(STATS[k].about)}>{tr(STATS[k].name)}</th>)}</tr></thead>
              <tbody>
                {r.people.map((p) => (
                  <tr key={p.id}>
                    <th scope="row"><Link href={`/me/team/${p.id}`} className="me-person"><Avatar name={p.name} photo={d.user(p.id)?.photo} /><span><b>{p.name}</b><small>{d.team(p.teamId)?.name ?? tr('Без команды')}</small></span></Link></th>
                    {ids.map((k) => <td key={k} data-label={tr(STATS[k].name)}><span>{stat(k, p.now[k])}</span> <Change id={k} now={p.now[k]} was={p.prev[k]} /></td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="hint me-under">{tr('Сейчас: {now}. Раньше: {prev}.', { now: rangeText(r.range), prev: rangeText(r.prevRange) })}</p>
        </div>
      )}
    </section>
  );
}

function Person({ id }: { id: string }) {
  const d = useDirectory();
  const user = d.user(id);
  const day = useAskedDay();
  return (
    <>
      <Link href="/me/team" className="link me-back"><ArrowLeft size={15} aria-hidden="true" /> {tr('Вся команда')}</Link>
      <div className="me-head"><Avatar name={user?.name ?? '…'} photo={user?.photo} /><div><h2>{user?.name ?? tr('Сотрудник')}</h2><p className="hint">{d.team(user?.teamId)?.name ?? tr('Без команды')}</p></div></div>
      <Hours id={id} start={day} />
      <StatsBlock id={id} />
    </>
  );
}

export function Team() {
  if (!useSeesTime()) return <><Tabs time={false} /><TeamAway /></>;
  return (
    <Switch>
      <Route path="/me/team/stats"><Tabs /><Numbers /></Route>
      <Route path="/me/team/away"><Tabs /><TeamAway /></Route>
      <Route path="/me/team/:id">{({ id }) => <Person key={id} id={id} />}</Route>
      <Route path="/me/team"><Tabs /><Sheet /></Route>
    </Switch>
  );
}
function Tabs({ time = true }: { time?: boolean }) {
  const leads = useSetsAway();
  return <div className="me-sub"><SubNav label={tr('Команда')} tabs={[{ path: '/me/team', name: tr('Табель'), show: time }, { path: '/me/team/stats', name: tr('Статистика'), show: time }, { path: time ? '/me/team/away' : '/me/team', name: tr('Отпуска'), show: leads }]} /></div>;
}
