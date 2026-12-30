// Карточка смены: поставить, изменить, убрать. Тому, кто график не ведёт, показывает подробности.
import { Repeat, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useOnce } from '../../app/api';
import { tr } from '@crm/shared/i18n';
import { clockLength, hoursText, isAwayOn, isNight, problemText, shiftDay, type ShiftBoard, type ShiftBody, type ShiftKind } from '@crm/shared/shifts';
import { LAST_DAY } from '@crm/shared/zone';
import { useDirectory } from '../../app/session';
import { Dialog, NumberField, Picker, Select, TextField } from '../../ui/kit';
import { fresh, hours, plain, usePlans, type Edits } from './data';
import { factText } from './Grid';

export type Opened = { id: string } | { userId: string | null; day: string };
const OWN = 'own';
const FREE = 'free';

/** Время смены: готовый вид или своё. Правка времени вид не сбрасывает: у смены просто другое время. */
export function Times({ value, kinds, onChange }: { value: Pick<ShiftBody, 'kindId' | 'from' | 'to' | 'rest'>; kinds: ShiftKind[]; onChange: (v: Pick<ShiftBody, 'kindId' | 'from' | 'to' | 'rest'>) => void }) {
  const pick = (id: string) => {
    const k = kinds.find((x) => x.id === id);
    onChange(k ? { kindId: k.id, from: k.from, to: k.to, rest: k.rest } : { ...value, kindId: null });
  };
  const bad = value.rest >= clockLength(value);
  return (
    <>
      {kinds.length > 0 && <label className="input-field"><span>{tr('Вид смены')}</span><Select label={tr('Вид смены')} value={value.kindId ?? OWN} options={[...kinds.map((k) => ({ value: k.id, label: `${k.name}, ${hoursText(k)}`, color: k.color })), { value: OWN, label: tr('Своё время') }]} onChange={pick} /></label>}
      <div className="sh-times">
        <label className="input-field"><span>{tr('Начало')}</span><input className="input" type="time" required value={value.from} onChange={(e) => e.target.value && onChange({ ...value, from: e.target.value })} /></label>
        <label className="input-field"><span>{tr('Конец')}</span><input className="input" type="time" required value={value.to} onChange={(e) => e.target.value && onChange({ ...value, to: e.target.value })} /></label>
        <label className="input-field"><span>{tr('Перерыв, минут')}</span><NumberField label={tr('Перерыв, минут')} min={0} max={720} value={value.rest} onChange={(rest) => onChange({ ...value, rest })} /></label>
      </div>
      {bad ? <p className="form-error">{tr('Перерыв не короче самой смены')}</p> : <p className="hint">{isNight(value) ? tr('Рабочих {time}, кончается на следующий день', { time: hours(clockLength(value) - value.rest) }) : tr('Рабочих {time}', { time: hours(clockLength(value) - value.rest) })}</p>}
    </>
  );
}

export function ShiftDialog({ b, opened, team, edits, onClose, onRepeat }: { b: ShiftBoard; opened: Opened; team: string | null; edits: Edits; onClose: () => void; onRepeat: (userId: string) => void }) {
  const d = useDirectory();
  const plans = usePlans();
  const old = 'id' in opened ? b.shifts.find((s) => s.id === opened.id) : undefined;
  const owner = old && b.people.find((p) => p.id === old.userId);
  const manage = old ? (old.userId ? !!owner?.manage : plans.all || (!!old.teamId && plans.teams.includes(old.teamId))) : true;
  const first = b.kinds[0];
  const [s, setS] = useState<ShiftBody>(() => (old ? plain(old) : fresh('day' in opened ? opened.day : b.today, first ?? { id: null, from: '09:00', to: '18:00', rest: 60 }, { userId: 'userId' in opened ? opened.userId : null, teamId: 'userId' in opened && !opened.userId ? (team ?? (plans.all ? null : (plans.teams[0] ?? null))) : null })));
  const set = (patch: Partial<ShiftBody>) => setS((x) => ({ ...x, ...patch }));
  const people = b.people.filter((p) => p.manage && (p.active || p.id === s.userId));
  const person = people.find((p) => p.id === s.userId);
  const problems = old ? b.problems.filter((p) => p.shiftId === old.id && p.kind !== 'away' && p.kind !== 'cant') : [];
  const fact = old && b.facts?.find((f) => f.shiftId === old.id);
  const save = useOnce(async () => { if (await edits.send(old ? { change: [{ id: old.id, ...s }] } : { add: [s] })) onClose(); });
  // Уже убрана из черновика: её можно только вернуть.
  if (old && (!manage || old.draft === 'gone')) {
    return (
      <Dialog open onOpenChange={onClose} title={owner?.name ?? d.user(old.userId)?.name ?? tr('Свободная смена')}>
        <dl className="facts-list">
          <div><dt>{tr('Когда')}</dt><dd>{shiftDay(old.day)}, {hoursText(old)}</dd></div>
          <div><dt>{tr('Рабочих часов')}</dt><dd>{hours(old.minutes)}</dd></div>
          {old.kindId && <div><dt>{tr('Вид смены')}</dt><dd>{b.kinds.find((k) => k.id === old.kindId)?.name}</dd></div>}
          {old.note && <div><dt>{tr('Заметка')}</dt><dd>{old.note}</dd></div>}
          {fact && <div><dt>{tr('Факт')}</dt><dd>{factText(fact)}</dd></div>}
        </dl>
        {manage && <><p className="hint">{tr('После публикации этой смены в графике не будет.')}</p><div className="dialog-actions"><button type="button" className="btn" disabled={edits.busy} onClick={() => void edits.send({ change: [{ id: old.id }] }, tr('Смена возвращена')).then((ok) => ok && onClose())}>{tr('Вернуть смену')}</button></div></>}
      </Dialog>
    );
  }
  const roles = person ? d.roles.filter((r) => person.roleIds.includes(r.id)) : d.roles;
  const teams = plans.all ? d.teams : d.teams.filter((t) => plans.teams.includes(t.id));
  return (
    <Dialog open onOpenChange={onClose} title={old ? tr('Смена') : tr('Новая смена')}>
      <form className="sh-form" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        {problems.map((p) => <p key={p.kind} className="me-warn">{problemText(p)}</p>)}
        {fact && <p className="hint">{factText(fact)}</p>}
        <div className="input-field"><span>{tr('Кто работает')}</span><Picker required label={tr('Кто работает')} value={[s.userId ?? FREE]} options={[{ value: FREE, label: tr('Свободная смена: возьмёт кто-то из людей') }, ...people.map((p) => ({ value: p.id, label: p.name }))]} onChange={([id]) => set(id === FREE || !id ? { userId: null, teamId: s.teamId ?? team ?? (plans.all ? null : (plans.teams[0] ?? null)) } : { userId: id, teamId: null, roleId: null })} /></div>
        <label className="input-field"><span>{tr('День')}</span><input className="input" type="date" max={LAST_DAY} required value={s.day} onChange={(e) => e.target.value && set({ day: e.target.value })} /></label>
        {person && isAwayOn(person.away, s.day) && <p className="me-warn">{tr('В этот день {name} в отпуске', { name: person.name })}</p>}
        {person && s.day in person.cant && <p className="me-warn">{person.cant[s.day] ? tr('{name} просит не ставить в этот день: {note}', { name: person.name, note: person.cant[s.day] }) : tr('{name} просит не ставить в этот день', { name: person.name })}</p>}
        <Times value={s} kinds={b.kinds} onChange={set} />
        {!s.userId && <div className="input-field"><span>{tr('Чья это смена')}</span><Picker required={!plans.all} label={tr('Чья это смена')} placeholder={tr('Любая команда')} value={s.teamId ? [s.teamId] : []} options={teams.map((t) => ({ value: t.id, label: t.name }))} onChange={([id]) => set({ teamId: id ?? null })} /></div>}
        {(!s.userId || roles.length > 1) && <div className="input-field"><span>{s.userId ? tr('В какой роли') : tr('Кто может её взять')}</span><Picker label={tr('Роль')} placeholder={s.userId ? tr('Неважно') : tr('Любая роль')} value={s.roleId ? [s.roleId] : []} options={roles.map((r) => ({ value: r.id, label: r.name, color: r.color }))} onChange={([id]) => set({ roleId: id ?? null })} /></div>}
        <label className="input-field"><span>{tr('Заметка для сотрудника')}</span><TextField label={tr('Заметка для сотрудника')} value={s.note} onChange={(note) => set({ note })} /></label>
        <div className="dialog-actions spread">
          {old ? <button type="button" className="btn" disabled={edits.busy} onClick={() => void edits.send({ remove: [old.id] }, tr('Смена убрана')).then((ok) => ok && onClose())}><Trash2 size={16} aria-hidden="true" /> {tr('Убрать')}</button>
            : s.userId ? <button type="button" className="btn" onClick={() => onRepeat(s.userId!)}><Repeat size={16} aria-hidden="true" /> {tr('Сразу на много дней')}</button> : <span />}
          <button type="submit" className="btn primary" disabled={edits.busy || s.rest >= clockLength(s)}>{old ? tr('Сохранить') : tr('Поставить')}</button>
        </div>
      </form>
    </Dialog>
  );
}
