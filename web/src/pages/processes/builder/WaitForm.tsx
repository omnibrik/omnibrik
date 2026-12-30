// Шаг «Ждать»: время, дата или изменение строки базы.
import { everything } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import type { WaitStep } from '@crm/shared/process';
import { allSteps, filterBaseId, startBaseId } from '@crm/shared/tree';
import { useDirectory } from '../../../app/session';
import { FilterEditor } from '../../../ui/FilterEditor';
import { Field, Radios, Select, type Option } from '../../../ui/kit';
import { say } from '../../../ui/toast';
import { newBranch } from '../model/edit';
import { joinParts, sentence } from '../model/text';
import { useStore } from '../store';
import { useCtx } from './context';
import { DueRow, useConditionValues } from './fields';
import { RefField } from './values';

type Set = (p: Partial<WaitStep>, key?: string) => void;
/** Всё, что относится только к строке: у ожидания времени и даты этого нет. */
const NO_ROW: Partial<WaitStep> = { baseId: undefined, target: undefined, rows: undefined, within: undefined, branches: undefined };

/** Строки, которые заявка к этому шагу уже знает. value: какая строка и из какой базы. */
function useRows(step: WaitStep): { options: Option[]; picked: string | null; many: boolean } {
  const { ctx } = useCtx();
  const steps = allSteps(ctx.def.steps);
  const before = steps.slice(0, steps.findIndex((s) => s.id === step.id));
  const start = startBaseId(ctx.def);
  const name = (id: string) => ctx.world.baseName(id);
  const records = before.flatMap((s) => (s.kind === 'record' && s.baseId ? [{ ...s, baseId: s.baseId }] : []));
  const options: Option[] = [
    ...(start ? [{ value: 'source|', label: ctx.def.start.kind === 'client' || ctx.def.start.kind === 'mail' ? tr('Строка клиента') : tr('Строка, с которой началась заявка'), hint: name(start) }] : []),
    ...records.map((s) => ({ value: `step:${s.id}|${s.baseId}`, label: tr('Из шага «{n}»', { n: joinParts(sentence(s, ctx)) }), hint: name(s.baseId) })),
    ...ctx.values.flatMap((v) => (v.field.type === 'link' && v.field.linkBaseId && v.group !== 'step' ? [{ value: `ref:${v.ref}|${v.field.linkBaseId}`, label: tr('Из поля «{name}»', { name: v.field.name }), hint: name(v.field.linkBaseId) }] : [])),
    ...[...new Set(before.flatMap((s) => (s.kind === 'issue' && s.baseId ? [s.baseId] : [])))].map((id) => ({ value: `issued|${id}`, label: tr('Выданные строки'), hint: name(id) })),
  ];
  const target = step.target ?? 'source';
  const value = target === 'source' ? 'source|' : `${target}|${step.baseId ?? ''}`;
  const from = records.find((s) => target === `step:${s.id}`);
  return { options, picked: options.some((o) => o.value === value) ? value : null, many: target === 'issued' || target.startsWith('ref:') || (!!from && from.op !== 'create') };
}

function ChangeFields({ step, set }: { step: WaitStep; set: Set }) {
  const d = useDirectory();
  const { ctx } = useCtx();
  const { dyn } = useConditionValues();
  const { options, picked, many } = useRows(step);
  const fields = picked ? (d.base(filterBaseId(ctx.def, step))?.fields ?? []) : [];
  if (!options.length) return <p className="hint">{tr('Заявка пока не знает ни одной строки. Начните процесс со строки базы, добавьте выше шаг «Строка в базе» или поле «Связь с базой».')}</p>;
  /** Ветки без срока никогда не сработают, поэтому уходят вместе с ним. */
  const settle = (p: Partial<WaitStep>) => {
    const lost = 'branches' in p && !p.branches && step.branches?.some((b) => b.steps.length);
    set(p);
    if (lost) say(tr('Ветки удалены вместе с шагами'), () => useStore.getState().undo());
  };
  return (
    <>
      <Field q={tr('За какой строкой следить?')}>
        <Select label={tr('За какой строкой следить')} placeholder={tr('Выберите строку')} value={picked} options={options}
          onChange={(v) => {
            const [target, baseId] = v.split('|');
            const next = target === 'source' ? { target: undefined, baseId: undefined } : { target, baseId };
            const same = filterBaseId(ctx.def, step) === (baseId || startBaseId(ctx.def));
            set({ ...next, ...(same ? {} : { filter: everything }), rows: undefined });
          }} />
      </Field>
      {picked && (
        <Field q={tr('Что должно стать верным?')} hint={tr('Например, «Статус» равен «Готов». Карточку передвинут на доске, и заявка сама пойдёт дальше. Если это верно уже сейчас, ждать она не станет')}>
          <FilterEditor filter={step.filter} fields={fields} dyn={dyn} empty={tr('Добавьте условие: заявка пойдёт дальше, когда оно выполнится')} onChange={(filter) => set({ filter }, 'filter')} />
        </Field>
      )}
      {picked && many && (
        <Field q={tr('Если таких строк несколько?')}>
          <Radios label={tr('Если таких строк несколько')} value={step.rows ?? 'all'} options={[{ value: 'all', label: tr('Ждать, пока подойдут все') }, { value: 'any', label: tr('Достаточно любой') }]} onChange={(rows) => set({ rows: rows === 'all' ? undefined : rows })} />
        </Field>
      )}
      {picked && (
        <Field q={tr('Сколько ждать?')}>
          <Radios label={tr('Сколько ждать')} value={step.within ? 'due' : 'ever'} options={[{ value: 'ever', label: tr('Сколько понадобится') }, { value: 'due', label: tr('Не дольше, чем') }]}
            onChange={(v) => settle(v === 'due' ? { within: { n: 3, unit: 'day' } } : { within: undefined, branches: undefined })}
            extra={{ due: step.within && <DueRow due={step.within} onChange={(within, key) => set({ within }, key)} /> }} />
        </Field>
      )}
      {picked && step.within && (
        <Field q={tr('Если не дождались?')}>
          <Radios label={tr('Если не дождались')} value={step.branches ? 'branch' : 'next'}
            options={[{ value: 'next', label: tr('Идти дальше'), hint: tr('В условии ниже можно проверить, дождались или нет') }, { value: 'branch', label: tr('Пойти по отдельной ветке'), hint: tr('На схеме появятся ветки «Дождались» и «Не дождались»') }]}
            onChange={(v) => settle({ branches: v === 'branch' ? [newBranch(tr('Дождались'), null), newBranch(tr('Не дождались'), null)] : undefined })} />
        </Field>
      )}
    </>
  );
}

export function WaitForm({ step }: { step: WaitStep }) {
  const patch = useStore((s) => s.patchStep);
  const set: Set = (p, key) => patch(step.id, p, key);
  return (
    <>
      <Field q={tr('Чего ждать?')}>
        <Radios label={tr('Чего ждать')} value={step.mode}
          options={[{ value: 'time', label: tr('Пройдёт время') }, { value: 'date', label: tr('Наступит дата') }, { value: 'change', label: tr('Изменится строка'), hint: tr('Например, карточку передвинули на доске') }]}
          onChange={(mode) => set({ mode, ...(mode === 'change' ? {} : NO_ROW) })}
          extra={{
            time: <DueRow due={step.due} onChange={(due, key) => set({ due }, key)} />,
            date: <RefField label={tr('До какой даты')} placeholder={tr('Выберите поле с датой')} types={['date', 'datetime']} value={step.until} onChange={(until) => set({ until })} />,
          }} />
      </Field>
      {step.mode === 'change' && <ChangeFields step={step} set={set} />}
    </>
  );
}
