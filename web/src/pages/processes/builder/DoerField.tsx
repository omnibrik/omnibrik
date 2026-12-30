// «Тот, кто выполнил шаг…»: какой шаг и кому отдать работу, если его никто не выполнял.
import { useMemo } from 'react';
import { mayBeNobody } from '@crm/shared/flow';
import { tr } from '@crm/shared/i18n';
import type { Executor, Fallback } from '@crm/shared/process';
import { allSteps } from '@crm/shared/tree';
import { doerRef, doerStep } from '@crm/shared/values';
import { useDirectory } from '../../../app/session';
import { Picker, Select, type Option } from '../../../ui/kit';
import { joinParts, sentence } from '../model/text';
import { useStore } from '../store';
import { useCtx } from './context';

type Doer = Extract<Executor, { kind: 'ref' }>;

/** Шаги выше, у которых к этому месту уже есть исполнитель. */
export function useDoers(): Option[] {
  const { ctx, usable, later } = useCtx();
  return useMemo(() => {
    const steps = new Map(allSteps(ctx.def.steps).map((s) => [s.id, s]));
    return usable.flatMap((v) => {
      const step = v.stepId && v.ref === doerRef(v.stepId) && !later(v) ? steps.get(v.stepId) : undefined;
      return step ? [{ value: step.id, label: joinParts(sentence(step, ctx)) }] : [];
    });
  }, [ctx, usable, later]);
}
/** Ближайший шаг выше: чаще всего продолжает работу именно его исполнитель. */
export const nearest = (doers: Option[]): Doer => ({ kind: 'ref', ref: doerRef(doers.at(-1)?.value ?? '') });

/** pay: сотруднику начисляют деньги, замену ему система сама не выбирает. */
export function DoerField({ who, onChange, roles, teams, pay }: { who: Doer; onChange: (who: Doer) => void; roles: Option[]; teams: Option[]; pay?: boolean }) {
  const { ctx } = useCtx();
  const at = useStore((s) => s.selected);
  const doers = useDoers();
  const id = doerStep(who.ref);
  const step = allSteps(ctx.def.steps).find((s) => s.id === id);
  // Шаг ниже по схеме бывает нужен после возврата: выбранный остаётся в списке.
  const options = step && !doers.some((o) => o.value === id) ? [...doers, { value: step.id, label: joinParts(sentence(step, ctx)) }] : doers;
  return (
    <>
      <Select label={tr('Какой шаг')} placeholder={tr('Выберите шаг')} value={step ? id : null} options={options} onChange={(v) => onChange({ ...who, ref: doerRef(v) })} />
      {step?.kind === 'approval' && step.mode !== 'one' && <p className="hint">{tr('Решают несколько человек, поэтому берётся тот, чей голос был последним')}</p>}
      {step?.kind === 'issue' && <p className="hint">{tr('Это сотрудник, который получил строки')}</p>}
      {step && at && (who.otherwise || mayBeNobody(ctx.def, step.id, at)) && <Otherwise value={who.otherwise ?? null} onChange={(otherwise) => onChange({ ...who, otherwise })} roles={roles} teams={teams} pay={pay} />}
    </>
  );
}

function Otherwise({ value, onChange, roles, teams, pay }: { value: Fallback | null; onChange: (value: Fallback | null) => void; roles: Option[]; teams: Option[]; pay?: boolean }) {
  const d = useDirectory();
  const label = tr('Если этот шаг никто не выполнил');
  const pick = (v: string) => onChange(v === 'rule' ? null : v === 'starter' || v === 'lead' ? { kind: v } : v === 'user' ? { kind: 'user', userId: '' } : { kind: 'role', roleId: v, team: value?.kind === 'role' ? value.team : 'request' });
  return (
    <div className="input-field">
      <span>{label}</span>
      <Select label={label} value={!value ? 'rule' : value.kind === 'role' ? value.roleId : value.kind} onChange={pick}
        options={[{ value: 'rule', label: pay ? tr('Остановить заявку') : tr('Как решено в компании') }, ...roles, { value: 'starter', label: tr('Автор заявки') }, { value: 'lead', label: tr('Руководитель команды заявки') }, { value: 'user', label: tr('Конкретный сотрудник') }]} />
      {value?.kind === 'role' && <Select label={tr('Из какой команды')} value={value.team} options={[{ value: 'request', label: tr('Из команды заявки') }, { value: 'any', label: tr('Из любой команды') }, ...teams]} onChange={(team) => onChange({ ...value, team })} />}
      {value?.kind === 'user' && (
        <Picker label={tr('Сотрудник')} placeholder={tr('Выберите сотрудника')} value={value.userId ? [value.userId] : []} options={d.users.filter((u) => u.active || u.id === value.userId).map((u) => ({ value: u.id, label: u.name, hint: d.team(u.teamId)?.name }))} onChange={([userId]) => onChange({ kind: 'user', userId: userId ?? '' })} />
      )}
      <p className="hint">{pay && !value ? tr('Заявка может прийти сюда другим путём, и начислить будет некому') : tr('Например, заявка прошла по другой ветке')}</p>
    </div>
  );
}
