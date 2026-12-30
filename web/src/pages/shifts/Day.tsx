// График на телефоне: полоска дней недели, под ней те, кто в этот день работает.
import { Plus } from 'lucide-react';
import { locale, tr } from '@crm/shared/i18n';
import { isAwayOn, shiftDay } from '@crm/shared/shifts';
import { useDirectory } from '../../app/session';
import { Avatar } from '../../ui/kit';
import { range } from './data';
import { Chip, useBoardMaps, type BoardProps } from './Grid';

export function DayList({ b, look, onAdd, onOpen, at, onDay }: BoardProps & { at: string; onDay: (day: string) => void }) {
  const d = useDirectory();
  const maps = useBoardMaps(b);
  const days = range(b.range.from, b.range.to);
  const day = days.includes(at) ? at : days[0];
  const works = (id: string) => maps.shifts.get(`${id}:${day}`) ?? [];
  const free = maps.shifts.get(`:${day}`) ?? [];
  const on = b.people.filter((p) => works(p.id).length);
  const rest = b.people.filter((p) => !works(p.id).length && p.active);
  const gaps = maps.gaps.get(day) ?? [];
  const chip = (s: (typeof b.shifts)[number], manage: boolean) => <Chip key={s.id} s={s} b={b} maps={maps} look={look} manage={manage} onOpen={onOpen} />;
  return (
    <div className="sh-day">
      <div className="sh-strip" role="tablist" aria-label={tr('День')}>
        {days.map((x) => <button key={x} type="button" role="tab" aria-selected={x === day} data-off={b.off.includes(x) || undefined} data-today={x === b.today || undefined} onClick={() => onDay(x)}><small>{new Date(`${x}T00:00:00Z`).toLocaleDateString(locale(), { weekday: 'short', timeZone: 'UTC' })}</small><b>{Number(x.slice(8))}</b><i data-on={b.shifts.some((s) => s.day === x && s.draft !== 'gone') || undefined} data-gap={maps.gaps.has(x) || undefined} /></button>)}
      </div>
      <h2>{shiftDay(day)}</h2>
      {gaps.map((g) => { const n = b.needs.find((x) => x.id === g.needId); return n && <p key={`${g.needId}${g.from}`} className="me-warn">{tr('Не хватает людей. {name}, {from}–{to}: есть {have} из {need}', { name: n.name, from: g.from, to: g.to, have: g.have, need: n.people })}</p>; })}
      <ul className="panel sh-people">
        {free.map((s) => <li key={s.id}><span className="sh-person"><b>{tr('Свободная смена')}</b><small>{d.team(s.teamId)?.name ?? tr('Любая команда')}</small></span>{chip(s, b.manage !== null)}</li>)}
        {on.map((p) => <li key={p.id}><Avatar name={p.name} photo={p.photo} /><span className="sh-person"><b>{p.name}</b><small>{p.roleIds.map((r) => d.role(r)?.name).filter(Boolean).join(', ')}</small></span><span className="sh-stack">{works(p.id).map((s) => chip(s, p.manage))}</span></li>)}
        {!on.length && !free.length && <li className="hint">{tr('В этот день никто не работает')}</li>}
      </ul>
      {b.manage !== null && rest.length > 0 && (
        <>
          <h3>{tr('Не работают')}</h3>
          <ul className="panel sh-people">
            {rest.map((p) => {
              const state = isAwayOn(p.away, day) ? tr('отпуск') : day in p.cant ? (p.cant[day] ? tr('просьба не ставить: {note}', { note: p.cant[day] }) : tr('просьба не ставить')) : '';
              return <li key={p.id}><Avatar name={p.name} photo={p.photo} /><span className="sh-person"><b>{p.name}</b><small>{state || p.roleIds.map((r) => d.role(r)?.name).filter(Boolean).join(', ')}</small></span>{p.manage && <button type="button" className="btn" aria-label={tr('Поставить смену: {name}, {day}', { name: p.name, day: shiftDay(day) })} onClick={() => onAdd(p.id, day)}><Plus size={16} aria-hidden="true" /> {tr('Смена')}</button>}</li>;
            })}
          </ul>
        </>
      )}
      {b.manage !== null && <button type="button" className="add" onClick={() => onAdd(null, day)}><Plus size={16} aria-hidden="true" /> {tr('Свободная смена')}</button>}
    </div>
  );
}
