// Таблица «люди × дни». Смену ставят щелчком, переносят мышью, с Ctrl копируют.
import { Moon, Plus } from 'lucide-react';
import { useLayoutEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { locale, mark, tr } from '@crm/shared/i18n';
import { FACTS, groupBy, hoursText, isAwayOn, isNight, shiftDay, type BoardPerson, type FactKind, type Hours, type ShiftBoard, type ShiftFact, type ShiftView } from '@crm/shared/shifts';
import { minutesText } from '@crm/shared/worktime';
import { useDirectory } from '../../app/session';
import { colorOf, describe, hours, range, tight } from './data';

export type Look = 'plan' | 'fact';
export interface BoardProps {
  b: ShiftBoard;
  look: Look;
  /** Выбран вид смены: щелчок сразу её ставит. */
  brush: boolean;
  onAdd: (userId: string | null, day: string) => void;
  onOpen: (shiftId: string) => void;
  onMove: (id: string, userId: string | null, day: string, copy: boolean) => void;
}
/** В клетке места мало, полный текст в подсказке. */
const SHORT: Record<FactKind, string> = { late: mark('Опоздание'), early: mark('Раньше конца'), waiting: mark('Ещё нет'), absent: mark('Не вышел'), over: mark('Сверх смены'), extra: mark('Вне графика') };
/** Главная отметка дня: её цвет и видно в клетке. */
const TONE: Record<FactKind, 'late' | 'absent' | 'over'> = { late: 'late', early: 'late', waiting: 'late', absent: 'absent', over: 'over', extra: 'over' };
export const factText = (f: ShiftFact): string =>
  [f.from ? tr('на деле {from}–{to}', { from: f.from, to: f.to ?? tr('сейчас') }) : null, ...f.marks.map((m) => (m.kind === 'absent' ? tr(FACTS.absent) : tr('{what}: {time}', { what: tr(FACTS[m.kind]), time: minutesText(m.minutes) })))].filter(Boolean).join('. ');

export function useBoardMaps(b: ShiftBoard) {
  return useMemo(() => ({
    shifts: groupBy(b.shifts, (s) => `${s.userId ?? ''}:${s.day}`), problems: groupBy(b.problems, (p) => p.shiftId), facts: new Map((b.facts ?? []).filter((f) => f.shiftId).map((f) => [f.shiftId!, f])),
    extra: groupBy((b.facts ?? []).filter((f) => !f.shiftId), (f) => `${f.userId}:${f.day}`), gaps: groupBy(b.gaps, (g) => g.day), kinds: new Map(b.kinds.map((k) => [k.id, k])),
  }), [b]);
}
type Maps = ReturnType<typeof useBoardMaps>;

/** На узком экране «9–18» вместо «09:00–18:00»: что поместится, решают стили. Полное время есть в подсказке. */
const Long = ({ s }: { s: Hours }) => <><span className="sh-long">{hoursText(s)}</span><span className="sh-tight">{tight(s)}</span></>;

export function Chip({ s, b, maps, look, tight: small, manage, onOpen }: { s: ShiftView; b: ShiftBoard; maps: Maps; look: Look; tight?: boolean; manage: boolean; onOpen: (id: string) => void }) {
  const d = useDirectory();
  const [kind, problems, fact] = [maps.kinds.get(s.kindId ?? ''), maps.problems.get(s.id), look === 'fact' ? maps.facts.get(s.id) : undefined];
  const about = [describe(s, { person: d.user(s.userId)?.name, kind: kind?.name, role: d.role(s.roleId)?.name, problems }), fact && factText(fact)].filter(Boolean).join('. ');
  const tone = fact?.marks[0] && TONE[fact.marks[0].kind];
  return (
    <button
      type="button" className="sh-chip" data-color={colorOf(s, b.kinds)} data-draft={s.draft ?? undefined} data-warn={problems?.length ? (problems.some((p) => p.deny) ? 'deny' : 'warn') : undefined} data-mark={look === 'fact' ? (tone ?? (fact ? 'ok' : undefined)) : undefined}
      title={about} aria-label={about} draggable={manage && s.draft !== 'gone'} onClick={() => onOpen(s.id)}
      onDragStart={(e) => { e.dataTransfer.setData('text/x-shift', s.id); e.dataTransfer.effectAllowed = 'copyMove'; }}
    >
      <b>{small ? tight(s) : <Long s={s} />}{isNight(s) && !small && <Moon size={11} aria-hidden="true" />}</b>
      {!small && <small>{fact?.from ? tr('факт {from}–{to}', { from: fact.from, to: fact.to ?? '…' }) : fact?.marks.length ? tr(SHORT[fact.marks[0].kind]) : (kind?.name ?? d.role(s.roleId)?.name ?? tr('Своё время'))}</small>}
    </button>
  );
}

function Cell({ p, day, props, maps, month, manage }: { p: BoardPerson | null; day: string; props: BoardProps; maps: Maps; month: boolean; manage: boolean }) {
  const { b, look, onAdd, onOpen, onMove } = props;
  const [over, setOver] = useState(false);
  const list = maps.shifts.get(`${p?.id ?? ''}:${day}`) ?? [];
  const away = !!p && isAwayOn(p.away, day);
  const cant = p?.cant[day];
  const extra = look === 'fact' && p ? maps.extra.get(`${p.id}:${day}`) : undefined;
  const drag = manage ? {
    onDragOver: (e: DragEvent) => { if (!e.dataTransfer.types.includes('text/x-shift')) return; e.preventDefault(); e.dataTransfer.dropEffect = e.ctrlKey || e.metaKey || e.altKey ? 'copy' : 'move'; setOver(true); },
    onDragLeave: () => setOver(false), onDrop: (e: DragEvent) => { e.preventDefault(); setOver(false); onMove(e.dataTransfer.getData('text/x-shift'), p?.id ?? null, day, e.ctrlKey || e.metaKey || e.altKey); },
  } : {};
  const who = p?.name ?? tr('Свободная смена');
  const state = away ? tr('отпуск') : cant !== undefined ? (cant ? tr('просьба не ставить: {note}', { note: cant }) : tr('просьба не ставить')) : null;
  return (
    <td data-off={b.off.includes(day) || undefined} data-today={day === b.today || undefined} data-away={away || undefined} data-cant={cant !== undefined || undefined} data-over={over || undefined} {...drag}>
      <div>
        {list.map((s) => <Chip key={s.id} s={s} b={b} maps={maps} look={look} tight={month} manage={manage} onOpen={onOpen} />)}
        {extra?.map((f, i) => <span key={i} className="sh-chip" data-mark="over" data-extra title={factText(f)}><b>{month ? tight({ from: f.from ?? '00:00', to: f.to ?? '00:00' }) : `${f.from}–${f.to ?? '…'}`}</b>{!month && <small>{tr(SHORT.extra)}</small>}</span>)}
        {state && !list.length && <span className="sh-state" title={state}>{away ? (month ? tr('отп.') : tr('отпуск')) : month ? '×' : tr('не может')}</span>}
        {manage && look === 'plan' && <button type="button" className="sh-plus" data-more={list.length > 0 || undefined} aria-label={tr('Поставить смену: {name}, {day}', { name: [who, state].filter(Boolean).join(', '), day: shiftDay(day) })} title={state ?? undefined} onClick={() => onAdd(p?.id ?? null, day)}><Plus size={14} aria-hidden="true" /></button>}
      </div>
    </td>
  );
}

export function Grid({ month, onPerson, ...props }: BoardProps & { month: boolean; onPerson: (id: string) => void }) {
  const { b } = props;
  const d = useDirectory();
  const maps = useBoardMaps(b);
  const days = range(b.range.from, b.range.to);
  const box = useRef<HTMLDivElement>(null);
  // Месяц шире экрана: открываем его на сегодняшнем дне, а не на первом числе.
  useLayoutEffect(() => {
    const [el, now] = [box.current, box.current?.querySelector<HTMLElement>('thead [data-today]')];
    if (el && now && el.scrollWidth > el.clientWidth) el.scrollLeft = now.offsetLeft - el.clientWidth / 2;
  }, [b.range.from, b.range.to]);
  const free = b.shifts.some((s) => !s.userId) || b.manage !== null;
  const total = (id: string) => b.shifts.filter((s) => s.userId === id && s.draft !== 'gone').reduce((n, s) => n + s.minutes, 0);
  const weekday = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString(locale(), { weekday: 'short', timeZone: 'UTC' });
  return (
    <div className="panel sh-scroll" ref={box}>
      <table className="sh-grid" data-month={month || undefined} data-brush={props.brush || undefined}>
        <thead><tr><th>{tr('Сотрудник')}</th>{days.map((day) => <th key={day} data-day={day} data-off={b.off.includes(day) || undefined} data-today={day === b.today || undefined}><span>{Number(day.slice(8))}</span><small>{weekday(day)}</small></th>)}<th className="sh-sum">{tr('Всего')}</th></tr></thead>
        <tbody>
          {free && <tr className="sh-free"><th scope="row"><span className="sh-person"><b>{tr('Свободные смены')}</b><small>{tr('возьмёт кто-то из людей')}</small></span></th>{days.map((day) => <Cell key={day} p={null} day={day} props={props} maps={maps} month={month} manage={b.manage !== null} />)}<td className="sh-sum" /></tr>}
          {b.people.map((p) => {
            const text = <><b>{p.name}</b><small>{p.active ? (p.roleIds.map((r) => d.role(r)?.name).filter(Boolean).join(', ') || tr('Без роли')) : tr('Больше не работает')}</small></>;
            return (
              <tr key={p.id} data-gone={!p.active || undefined}>
                <th scope="row">{p.manage && p.active ? <button type="button" className="sh-person" title={tr('Заполнить {name} по образцу', { name: p.name })} onClick={() => onPerson(p.id)}>{text}</button> : <span className="sh-person">{text}</span>}</th>
                {days.map((day) => <Cell key={day} p={p} day={day} props={props} maps={maps} month={month} manage={p.manage && p.active} />)}
                <td className="sh-sum num-text">{total(p.id) ? hours(total(p.id)) : ''}</td>
              </tr>
            );
          })}
        </tbody>
        {b.needs.length > 0 && (
          <tfoot><tr><th scope="row"><span className="sh-person"><b>{tr('Не хватает людей')}</b></span></th>
            {days.map((day) => {
              const list = maps.gaps.get(day) ?? [];
              const text = list.map((g) => tr('{name}, {from}–{to}: есть {have} из {need}', { name: b.needs.find((n) => n.id === g.needId)?.name ?? '', from: g.from, to: g.to, have: g.have, need: b.needs.find((n) => n.id === g.needId)?.people ?? 0 })).join('\n');
              const most = Math.max(0, ...list.map((g) => (b.needs.find((n) => n.id === g.needId)?.people ?? 0) - g.have));
              return <td key={day} data-off={b.off.includes(day) || undefined}>{most > 0 && <span className="sh-gap" title={text} aria-label={text}>{month ? most : <><Long s={list[0]} />{list.length > 1 ? ` +${list.length - 1}` : ''}</>}</span>}</td>;
            })}<td className="sh-sum" /></tr></tfoot>
        )}
      </table>
    </div>
  );
}
