// Цели: общая и отдельные для людей и команд. Новая цель действует с выбранной даты, прошлые периоды считаются по прежней.
import { X } from 'lucide-react';
import { useState } from 'react';
import { decimalText, parseNumber } from '@crm/shared/fields';
import { locale, tr } from '@crm/shared/i18n';
import { kindOf, startOf, type Goal, type ReportConfig, type SourceField } from '@crm/shared/report';
import { LAST_DAY, zoned } from '@crm/shared/zone';
import { useDirectory } from '../../app/session';
import { IconButton, Picker, Select, Toggle } from '../../ui/kit';

const PER: Record<Goal['per'], string> = { week: tr('На неделю'), month: tr('На месяц'), quarter: tr('На квартал'), year: tr('На год') };
const day = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString(locale(), { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

/** С какого дня цель: по часам компании, а не по Гринвичу. */
const since = (timezone: string | undefined, per: Goal['per']) => startOf(zoned(new Date(), timezone ?? 'UTC').date, per);

function Line({ name, id, goal, onChange, removable }: { name: string; id: string; goal: Goal; onChange: (g: Goal) => void; removable?: boolean }) {
  const list = goal.plan.filter((p) => p.key === id).sort((a, b) => b.from.localeCompare(a.from));
  const now = list[0];
  const [text, setText] = useState(now ? decimalText(now.value) : '');
  const { timezone } = useDirectory();
  const [from, setFrom] = useState(() => since(timezone, goal.per));
  const put = (value: string, date: string) => {
    setText(value);
    const n = parseNumber(value);
    const rest = goal.plan.filter((p) => !(p.key === id && p.from === date));
    onChange({ ...goal, plan: n === null || n < 0 ? rest : [...rest, { key: id, from: date, value: n }] });
  };
  const past = list.filter((p) => p.from !== from);
  return (
    <li>
      <span className="rp-name">{name}</span>
      <input className="input" inputMode="decimal" aria-label={tr('Цель: {name}', { name })} placeholder={tr('Нет цели')} value={text} onChange={(e) => put(e.target.value, from)} />
      <label className="rp-from"><small className="hint">{tr('с какой даты')}</small><input className="input" type="date" max={LAST_DAY} value={from} onChange={(e) => e.target.value && setFrom(e.target.value)} /></label>
      {removable && <IconButton label={tr('Убрать цель: {name}', { name })} onClick={() => onChange({ ...goal, plan: goal.plan.filter((p) => p.key !== id) })}><X size={15} /></IconButton>}
      {past.length > 0 && <small className="hint rp-past">{past.map((p) => tr('{sum} с {date}', { sum: p.value, date: day(p.from) })).join('; ')}</small>}
    </li>
  );
}

export function Goals({ config: c, fields, onChange }: { config: ReportConfig; fields: SourceField[]; onChange: (goal: Goal | null) => void }) {
  const d = useDirectory();
  const { goal } = c;
  const group = c.view === 'rating' ? fields.find((f) => f.id === c.groups[0]?.field) : undefined;
  const people = group && kindOf(group) === 'user' ? d.users.filter((u) => u.active) : group && kindOf(group) === 'team' ? d.teams : [];
  if (!goal) return <Toggle on={false} onChange={() => onChange({ measure: c.measures[0]?.id ?? '', per: 'month', plan: [] })}>{tr('Поставить цель и показывать, сколько осталось')}</Toggle>;
  const own = [...new Set(goal.plan.map((p) => p.key))].filter((k) => k !== '*');
  return (
    <div className="rp-goals">
      <Toggle on onChange={() => onChange(null)}>{tr('Поставить цель и показывать, сколько осталось')}</Toggle>
      <div className="rp-pair">
        {c.measures.length > 1 && <Select label={tr('Показатель')} value={goal.measure} options={c.measures.map((m) => ({ value: m.id, label: m.name || tr('Без названия') }))} onChange={(measure) => onChange({ ...goal, measure })} />}
        <Select label={tr('На какой срок')} value={goal.per} options={(Object.keys(PER) as Goal['per'][]).map((k) => ({ value: k, label: tr(PER[k]) }))} onChange={(per) => onChange({ ...goal, per })} />
      </div>
      <ul>
        <Line key="*" id="*" name={people.length ? tr('Каждому') : tr('Цель')} goal={goal} onChange={onChange} />
        {own.map((id) => <Line key={id} id={id} removable name={d.user(id)?.name ?? d.team(id)?.name ?? tr('Удалено')} goal={goal} onChange={onChange} />)}
      </ul>
      {people.length > 0 && <Picker label={tr('Своя цель')} placeholder={tr('Добавить свою цель…')} value={[]} options={people.filter((p) => !own.includes(p.id)).map((p) => ({ value: p.id, label: p.name }))} onChange={([id]) => id && onChange({ ...goal, plan: [...goal.plan, { key: id, from: since(d.timezone, goal.per), value: 0 }] })} />}
      <small className="hint">{tr('Чтобы изменить цель с нового месяца, поставьте дату и новое значение: прошлые месяцы останутся с прежней целью. За неполный срок берётся его доля.')}</small>
    </div>
  );
}
