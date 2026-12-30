// «Заполнить по образцу»: 5/2, 2/2, сутки через трое или свой круг сразу на несколько недель.
import { Minus, Plus } from 'lucide-react';
import { useState } from 'react';
import { useOnce } from '../../app/api';
import { weekOrder } from '@crm/shared/habits';
import { locale, tr } from '@crm/shared/i18n';
import { addDays, daysBetween } from '@crm/shared/report';
import { clockLength, hoursText, isAwayOn, repeatDays, plainDay, type BoardPerson, type Repeat, type ShiftBoard, type ShiftBody } from '@crm/shared/shifts';
import { LAST_DAY } from '@crm/shared/zone';
import { Chips, Dialog, IconButton, Picker, Radios, Select, Toggle } from '../../ui/kit';
import { type Edits } from './data';
import { Times } from './ShiftDialog';

type Way = 'week' | 'two' | 'day' | 'own';
/** В своём круге: 'x' смена, выбранная выше, id другого вида или выходной. */
const [SAME, OFF] = ['x', 'off'];
const MOST = 31;
const dayName = (n: number) => new Date(Date.UTC(2024, 0, n)).toLocaleDateString(locale(), { weekday: 'short', timeZone: 'UTC' });

export function Fill({ b, userId, team, people, edits, onClose }: { b: ShiftBoard; userId: string | null; team: string | null; people: BoardPerson[]; edits: Edits; onClose: () => void }) {
  const kind = b.kinds[0];
  const [who, setWho] = useState<string[]>(userId ? [userId] : []);
  const [time, setTime] = useState<Pick<ShiftBody, 'kindId' | 'from' | 'to' | 'rest'>>(kind ? { kindId: kind.id, from: kind.from, to: kind.to, rest: kind.rest } : { kindId: null, from: '09:00', to: '18:00', rest: 60 });
  const [way, setWay] = useState<Way>('week');
  const [days, setDays] = useState<string[]>(['1', '2', '3', '4', '5']);
  const [slots, setSlots] = useState<string[]>([SAME, SAME, OFF, OFF]);
  const [from, setFrom] = useState(b.range.from < b.today && b.today <= b.range.to ? b.today : b.range.from);
  const [to, setTo] = useState(addDays(b.range.from, Math.max(27, daysBetween(b.range.from, b.range.to) - 1)));
  const [replace, setReplace] = useState(true);
  const cycle = way === 'two' ? [SAME, SAME, OFF, OFF] : way === 'day' ? [SAME, OFF, OFF, OFF] : slots;
  const repeat: Repeat = way === 'week' ? { by: 'week', days: days.map(Number) } : { by: 'cycle', slots: cycle.map((x, i) => (x === OFF ? null : i)) };
  const fits = from <= to && daysBetween(from, to) <= 366;
  const dates = fits ? repeatDays(repeat, { from, to }) : [];
  const chosen = people.filter((p) => who.includes(p.id));
  const add: ShiftBody[] = chosen.flatMap((p) => dates.filter((x) => !isAwayOn(p.away, x.day)).map((x) => {
    const other = way === 'own' ? b.kinds.find((k) => k.id === cycle[x.slot]) : undefined;
    return { userId: p.id, teamId: null, roleId: null, note: '', day: x.day, ...(other ? { kindId: other.id, from: other.from, to: other.to, rest: other.rest } : time) };
  }));
  const skipped = chosen.length * dates.length - add.length;
  const options = [{ value: SAME, label: tr('Смена: {time}', { time: hoursText(time) }) }, ...b.kinds.filter((k) => k.id !== time.kindId).map((k) => ({ value: k.id, label: k.name, color: k.color })), { value: OFF, label: tr('Выходной') }];
  const save = useOnce(async () => { if (await edits.send({ add, replace }, tr('Поставлено {n} {n|смена|смены|смен}', { n: add.length }))) onClose(); });
  const start = way === 'week' ? null : <p className="hint">{tr('Круг начинается с {day}. Второй бригаде выберите другой первый день и заполните отдельно.', { day: plainDay(from) })}</p>;
  return (
    <Dialog open onOpenChange={onClose} title={tr('Заполнить по образцу')}>
      <form className="sh-form" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <div className="input-field"><span>{tr('Кому')}</span><Picker multiple label={tr('Кому')} placeholder={tr('Выберите людей')} value={who} options={people.map((p) => ({ value: p.id, label: p.name }))} onChange={setWho} />
          {people.length > 1 && who.length < people.length && <button type="button" className="link" onClick={() => setWho(people.map((p) => p.id))}>{team ? tr('Вся команда') : tr('Все, кто в графике')}</button>}</div>
        <Times value={time} kinds={b.kinds} onChange={setTime} />
        <Radios label={tr('Как повторять')} value={way} onChange={setWay} options={[
          { value: 'week', label: tr('По дням недели'), hint: tr('Например 5/2: с понедельника по пятницу') }, { value: 'two', label: tr('2 через 2'), hint: tr('Два дня работает, два отдыхает') },
          { value: 'day', label: tr('1 через 3'), hint: tr('Сутки через трое') }, { value: 'own', label: tr('Свой круг'), hint: tr('Например день, ночь, два выходных') },
        ]} extra={{
          week: <Chips options={weekOrder().map((n) => ({ value: String(n), label: dayName(n) }))} value={days} onChange={setDays} />, two: start, day: start,
          own: <><ol className="sh-slots">{slots.map((x, i) => <li key={i}><span>{i + 1}</span><Select label={tr('День {n} круга', { n: i + 1 })} value={options.some((o) => o.value === x) ? x : SAME} options={options} onChange={(v) => setSlots(slots.map((y, k) => (k === i ? v : y)))} /></li>)}</ol>
            <div className="row"><IconButton label={tr('Убрать последний день')} disabled={slots.length < 2} onClick={() => setSlots(slots.slice(0, -1))}><Minus size={16} /></IconButton><IconButton label={tr('Добавить день')} disabled={slots.length >= MOST} onClick={() => setSlots([...slots, OFF])}><Plus size={16} /></IconButton></div>{start}</>,
        }} />
        <div className="sh-times">
          <label className="input-field"><span>{tr('С какого дня')}</span><input className="input" type="date" max={LAST_DAY} required value={from} onChange={(e) => e.target.value && setFrom(e.target.value)} /></label>
          <label className="input-field"><span>{tr('По какой день')}</span><input className="input" type="date" max={LAST_DAY} required value={to} onChange={(e) => e.target.value && setTo(e.target.value)} /></label>
        </div>
        <Toggle on={replace} onChange={setReplace}>{tr('Заменить смены, которые у них уже стоят в эти дни')}</Toggle>
        <p className={fits ? 'hint' : 'form-error'}>{!fits ? tr('Проверьте даты: не больше года, конец не раньше начала') : !who.length ? tr('Выберите, кому ставить смены') : skipped ? tr('Встанет {n} {n|смена|смены|смен}. Дней отпуска пропущено: {skipped}', { n: add.length, skipped }) : tr('Встанет {n} {n|смена|смены|смен}', { n: add.length })}</p>
        <div className="dialog-actions"><button type="submit" className="btn primary" disabled={edits.busy || !add.length || add.length > 3000 || time.rest >= clockLength(time)}>{tr('Заполнить')}</button></div>
      </form>
    </Dialog>
  );
}
