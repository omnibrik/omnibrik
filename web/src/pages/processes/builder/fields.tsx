import { useMemo, useState } from 'react';
import type { FieldDef } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import type { Due, DueUnit, Executor, StepDue, TaskStep } from '@crm/shared/process';
import { plural } from '@crm/shared/plural';
import { can } from '@crm/shared/rights';
import { SHIFT_EMPTY, type ShiftEmpty } from '@crm/shared/shifts';
import { doerStep } from '@crm/shared/values';
import { useDirectory, useMe } from '../../../app/session';
import type { DynOption } from '../../../ui/FilterEditor';
import { Chips, Field, NumberField, Picker, Select, TextField, Toggle, type Option } from '../../../ui/kit';
import { RoleDialog } from '../../people/Roles';
import { UNITS } from '../model/text';
import { useCtx } from './context';
import { DoerField, nearest, useDoers } from './DoerField';
import { RefField } from './values';

export function useRoleOptions(): Option[] {
  const d = useDirectory();
  return useMemo(() => d.roles.map((r) => ({ value: r.id, label: r.name, color: r.color })), [d]);
}
export function useTeamOptions(): Option[] {
  const d = useDirectory();
  return useMemo(() => d.teams.map((t) => ({ value: t.id, label: t.name })), [d]);
}

/** Роли, которой ещё нет: её создают, не уходя со схемы. */
const FRESH = 'new';
/** Кто выполняет шаг: роль и команда, человек, автор, руководитель, сотрудник из поля, человек по ссылке. */
export function WhoField({ q, who, onChange, external, shift, pay }: {
  q: string; who: Executor | null; onChange: (who: Executor, key?: string) => void; /** Можно ли поручить шаг человеку без входа в CRM. */ external?: boolean; /** Можно ли выбрать только тех, кто сейчас на смене. */ shift?: boolean; /** Этому сотруднику начисляют деньги. */ pay?: boolean;
}) {
  const d = useDirectory();
  const roles = useRoleOptions();
  const teams = useTeamOptions();
  const doers = useDoers();
  const doer = who?.kind === 'ref' ? doerStep(who.ref) : null;
  const { access } = useMe();
  const [making, setMaking] = useState(false);
  const options: Option[] = [
    ...roles,
    ...(can(access, 'roles') ? [{ value: FRESH, label: tr('Новая роль…') }] : []),
    { value: 'starter', label: tr('Автор заявки') },
    // Не «Руководитель команды»: так обычно зовут и роль, и в списке стояли бы два одинаковых пункта.
    { value: 'lead', label: tr('Тот, кто руководит командой') },
    { value: 'user', label: tr('Конкретный сотрудник') },
    { value: 'ref', label: tr('Сотрудник из поля') },
    ...(doers.length || doer !== null ? [{ value: 'doer', label: tr('Тот, кто выполнил шаг…') }] : []),
    ...(external ? [{ value: 'external', label: tr('Человек по ссылке') }] : []),
  ];
  const pick = (v: string) => {
    if (v === FRESH) setMaking(true);
    else if (v === 'starter' || v === 'lead') onChange({ kind: v });
    else if (v === 'user') onChange({ kind: 'user', userId: '' });
    else if (v === 'ref') onChange({ kind: 'ref', ref: '' });
    else if (v === 'doer') onChange(nearest(doers));
    else if (v === 'external') onChange({ kind: 'external', label: '' });
    else onChange({ kind: 'role', roleId: v, team: who?.kind === 'role' ? who.team : 'request', ...(who?.kind === 'role' && who.shift ? { shift: who.shift } : {}) });
  };
  return (
    <Field q={q}>
      <Select label={q} placeholder={tr('Выберите роль или человека')} value={who && (who.kind === 'role' ? who.roleId : doer !== null ? 'doer' : who.kind)} options={options} onChange={pick} />
      {making && <RoleDialog onMade={pick} onClose={() => setMaking(false)} />}
      {who?.kind === 'role' && (
        <Select label={tr('Из какой команды')} value={who.team} options={[{ value: 'request', label: tr('Из команды заявки') }, { value: 'any', label: tr('Из любой команды') }, ...teams]} onChange={(team) => onChange({ ...who, team })} />
      )}
      {shift && who?.kind === 'role' && (
        <>
          <Toggle on={!!who.shift} onChange={(on) => { const { shift: _, ...rest } = who; onChange(on ? { ...rest, shift: 'wait' } : rest); }}>{tr('Только кто сейчас на смене')}</Toggle>
          {who.shift && (
            <>
              <div className="input-field"><span>{tr('Если на смене никого нет')}</span><Select label={tr('Если на смене никого нет')} value={who.shift} options={(Object.keys(SHIFT_EMPTY) as ShiftEmpty[]).map((x) => ({ value: x, label: tr(SHIFT_EMPTY[x]) }))} onChange={(x) => onChange({ ...who, shift: x })} /></div>
              <p className="hint">{tr('На смене тот, кто нажал «Начать смену», а где смены не отмечают, тот, кто стоит в графике. Незаконченная задача переходит к тем, кто работает, когда человек уходит со смены')}</p>
            </>
          )}
        </>
      )}
      {who?.kind === 'lead' && (
        <Select label={tr('Какой команды')} value={who.of === undefined ? 'request' : 'field'} options={[{ value: 'request', label: tr('Команды заявки') }, { value: 'field', label: tr('Команды из поля') }]} onChange={(v) => onChange(v === 'field' ? { kind: 'lead', of: '' } : { kind: 'lead' })} />
      )}
      {who?.kind === 'lead' && who.of !== undefined && (
        <>
          <RefField label={tr('Поле с командой или сотрудником')} placeholder={tr('Выберите поле с командой или сотрудником')} types={['team', 'user']} value={who.of || null} onChange={(of) => onChange({ kind: 'lead', of })} />
          <p className="hint">{tr('Из поля с сотрудником берётся команда, в которой он работает')}</p>
        </>
      )}
      {who?.kind === 'user' && (
        <Picker label={tr('Сотрудник')} placeholder={tr('Выберите сотрудника')} value={who.userId ? [who.userId] : []} options={d.users.filter((u) => u.active || u.id === who.userId).map((u) => ({ value: u.id, label: u.name, hint: d.team(u.teamId)?.name }))} onChange={([userId]) => onChange({ kind: 'user', userId: userId ?? '' })} />
      )}
      {who?.kind === 'ref' && doer !== null && <DoerField who={who} onChange={onChange} roles={roles} teams={teams} pay={pay} />}
      {who?.kind === 'ref' && doer === null && <RefField label={tr('Поле с сотрудником')} placeholder={tr('Выберите поле с сотрудником')} types={['user']} value={who.ref || null} onChange={(ref) => onChange({ kind: 'ref', ref })} />}
      {who?.kind === 'external' && (
        <>
          <TextField label={tr('Как его называть')} placeholder={tr('Например, Покупатель')} value={who.label} onChange={(label) => onChange({ kind: 'external', label }, 'who-label')} />
          <p className="hint">{tr('Ссылка на форму появится в заявке, когда она дойдёт до этого шага. Человек увидит только название, текст задачи и поля формы')}</p>
        </>
      )}
    </Field>
  );
}

const BY_SHIFT: DueUnit[] = ['min', 'hour'];
export function DueRow({ due, onChange }: { due: Due; onChange: (due: Due, key?: string) => void }) {
  const units = (Object.keys(UNITS) as DueUnit[]).map((u) => ({ value: u, label: plural(due.n, UNITS[u]) }));
  return (
    <div className="row">
      <NumberField label={tr('Сколько')} value={due.n} onChange={(n) => onChange({ ...due, n }, 'due')} />
      <Select label={tr('Единица времени')} value={due.unit} options={units} onChange={(unit) => onChange({ ...due, unit })} />
    </div>
  );
}
/** Срок: через время, к дате из заявки или без срока. */
export function DueField({ due, onChange }: { due: StepDue | null; onChange: (due: StepDue | null, key?: string) => void }) {
  const way = !due ? 'none' : 'ref' in due ? 'date' : 'time';
  return (
    <Field q={tr('К какому сроку?')} hint={way === 'date' ? tr('Если дата в заявке пустая, срока не будет. Если уже прошла, задача сразу просрочена') : undefined}>
      <Select label={tr('Срок')} value={way}
        options={[{ value: 'time', label: tr('Через время после начала шага') }, { value: 'date', label: tr('К дате из заявки') }, { value: 'none', label: tr('Без срока') }]}
        onChange={(w) => w !== way && onChange(w === 'none' ? null : w === 'date' ? { ref: '' } : { n: 1, unit: 'workday' })} />
      {due && !('ref' in due) && <DueRow due={due} onChange={(d, key) => onChange(BY_SHIFT.includes(d.unit) ? d : { n: d.n, unit: d.unit }, key)} />}
      {due && !('ref' in due) && BY_SHIFT.includes(due.unit) && (
        <>
          <Toggle on={!!due.shift} onChange={(on) => onChange({ n: due.n, unit: due.unit, ...(on ? { shift: true } : {}) })}>{tr('Считать только часы смены')}</Toggle>
          {due.shift && <p className="hint">{tr('Срок идёт, пока у исполнителя смена по графику. Кому смен не ставят, тому считаются рабочие часы компании')}</p>}
        </>
      )}
      {due && 'ref' in due && <RefField label={tr('Поле с датой')} placeholder={tr('Выберите поле с датой')} types={['date', 'datetime']} value={due.ref || null} onChange={(ref) => onChange({ ref })} />}
    </Field>
  );
}
/** rows: на шаге бывают выданные строки, и их можно вернуть. */
export function LateField({ late, rows, onChange }: { late: TaskStep['late']; rows?: boolean; onChange: (late: TaskStep['late']) => void }) {
  return (
    <Field q={tr('Если не успели?')}>
      <Select label={tr('Если не успели')} value={late}
        options={[
          { value: 'remind', label: tr('Напомнить исполнителю') },
          { value: 'lead', label: tr('Напомнить и сообщить руководителю команды') },
          ...(rows || late === 'return' ? [{ value: 'return' as const, label: tr('Напомнить и вернуть строки в базу') }] : []),
        ]}
        onChange={onChange} />
    </Field>
  );
}

export function RoleChips({ value, onChange }: { value: string[]; onChange: (value: string[]) => void }) {
  return <Chips options={useRoleOptions()} value={value} onChange={onChange} />;
}

/** Значения заявки для условий: поля и то, с чем их сравнивать. */
export function useConditionValues(): { fields: FieldDef[]; dyn: DynOption[] } {
  const { usable } = useCtx();
  return useMemo(() => ({ fields: usable.map((v) => v.field), dyn: usable.map((v) => ({ ref: v.ref, label: v.field.name })) }), [usable]);
}
