// Настройки шага «Калькулятор»: кто считает, откуда берутся поля и что сохраняется в заявку.
import { RefreshCw } from 'lucide-react';
import { Link } from 'wouter';
import { lineField, type CalcField, type CalculatorDef } from '@crm/shared/calculator';
import { FIELD_TYPES } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { buildsCalculators } from '@crm/shared/rights';
import type { CalculatorStep, Operand } from '@crm/shared/process';
import { useMe } from '../../../../app/session';
import { Field, Loading, Select, TextField, Toggle } from '../../../../ui/kit';
import { useStore } from '../../store';
import { useCtx } from '../context';
import { DueField, LateField, RoleChips, WhoField } from '../fields';
import { ViewField } from '../sight/ViewField';
import { ExprField, RefField, TemplateField } from '../values';
import { firstWiring, freshWiring, inputFor, outputFor, wire } from './wire';

type Input = CalculatorStep['inputs'][number];
type Way = 'person' | 'ref' | 'expr' | 'none';
const wayOf = (x: Input | undefined): Way => (!x ? 'none' : 'field' in x ? 'person' : 'expr' in x.value ? 'expr' : 'ref');

function Source({ field, input, onChange }: { field: CalcField; input: Input | undefined; onChange: (x: Input | undefined, key?: string) => void }) {
  const way = wayOf(input);
  const operand = (value: Operand): Input => ({ key: field.id, value });
  const types = field.type === 'money' || field.type === 'number' ? (['money', 'number'] as const) : field.type === 'date' ? (['date', 'datetime'] as const) : field.type === 'currency' || field.type === 'bool' ? ([field.type] as const) : undefined;
  return (
    <div className="rule">
      <div className="rule-row between"><b>{field.name}{field.required && <i className="must">*</i>}</b></div>
      <Select<Way> label={tr('Откуда взять: {name}', { name: field.name })} value={way}
        options={[
          { value: 'person', label: tr('Заполняет сотрудник') },
          { value: 'ref', label: tr('Из заявки, поменять нельзя') },
          { value: 'expr', label: tr('По формуле') },
          ...(field.required && way !== 'none' ? [] : [{ value: 'none' as const, label: tr('Оставить пустым') }]),
        ]}
        onChange={(w) => w !== way && onChange(w === 'none' ? undefined : w === 'person' ? inputFor(field) : operand(w === 'ref' ? { ref: '' } : { expr: '' }))} />
      {input && 'value' in input && way === 'ref' && <RefField label={field.name} types={types && [...types]} value={('ref' in input.value && input.value.ref) || null} onChange={(ref) => onChange(operand({ ref }))} />}
      {input && 'value' in input && way === 'expr' && <ExprField label={field.name} result={field} value={'expr' in input.value ? input.value.expr : ''} onChange={(expr) => onChange(operand({ expr }), `in-${field.id}`)} />}
    </div>
  );
}

function Wires({ step, def }: { step: CalculatorStep; def: CalculatorDef }) {
  const { patchStep, patchField } = useStore.getState();
  const set = (next: Pick<CalculatorStep, 'inputs' | 'outputs'>, key?: string) => patchStep(step.id, wire(def, next), key);
  return (
    <>
      {def.fields.length > 0 && (
        <Field q={tr('Откуда взять поля калькулятора?')}>
          {def.fields.map((f) => (
            <Source key={f.id} field={f} input={step.inputs.find((x) => x.key === f.id)}
              onChange={(x, key) => set({ ...step, inputs: def.fields.flatMap((y) => (y.id === f.id ? (x ? [x] : []) : step.inputs.filter((z) => z.key === y.id))) }, key)} />
          ))}
        </Field>
      )}
      <Field q={tr('Что сохранить в заявку?')} hint={tr('Сервер посчитает эти строки сам, когда сотрудник нажмёт «Готово»')}>
        {def.lines.map((l) => {
          const out = step.outputs.find((x) => x.key === l.id);
          return (
            <div key={l.id} className="rule">
              <Toggle on={!!out} onChange={(on) => set({ ...step, outputs: def.lines.flatMap((y) => (y.id === l.id ? (on ? [outputFor(l)] : []) : step.outputs.filter((z) => z.key === y.id))) })}>{l.name}, {tr(FIELD_TYPES[lineField(l).type]).toLowerCase()}</Toggle>
              {out && <TextField label={tr('Название поля в заявке')} value={out.field.name} onChange={(name) => patchField(out.field.id, { name }, 'name')} />}
            </div>
          );
        })}
      </Field>
    </>
  );
}

export function CalculatorForm({ step }: { step: CalculatorStep }) {
  const { ctx } = useCtx();
  const me = useMe();
  const patch = useStore((s) => s.patchStep);
  const set = (p: Partial<CalculatorStep>, key?: string) => patch(step.id, p, key);
  const item = ctx.calculators.find((c) => c.id === step.calculatorId);
  const def = step.calculatorId ? ctx.world.calculator?.(step.calculatorId, step.version) : undefined;
  const old = !!item && !!step.version && step.version !== item.version;
  const pick = (id: string) => {
    const next = ctx.calculators.find((c) => c.id === id);
    if (next && id !== step.calculatorId) set({ calculatorId: id, version: undefined, ...firstWiring(next.def) });
  };
  return (
    <>
      <Field q={tr('Какой калькулятор?')} hint={ctx.calculators.length ? undefined : tr('Калькуляторов пока нет. Их собирают в разделе «Калькуляторы»')}>
        <Select label={tr('Калькулятор')} placeholder={step.calculatorId ? tr('Калькулятор недоступен, выберите другой') : tr('Выберите калькулятор')} value={step.calculatorId} options={ctx.calculators.map((c) => ({ value: c.id, label: c.name }))} onChange={pick} />
        {buildsCalculators(me.access) && <Link href={item ? `/calculators/${item.id}/edit` : '/calculators'} className="link">{item ? tr('Изменить калькулятор') : tr('Открыть калькуляторы')}</Link>}
      </Field>
      {old && (
        <div className="notice">
          <p>{tr('Калькулятор изменили после публикации. Этот процесс считает по прежней версии.')}</p>
          <button type="button" className="btn small fit" onClick={() => set({ version: undefined, ...freshWiring(item.def, step) })}><RefreshCw size={13} /> {tr('Взять новую версию')}</button>
        </div>
      )}
      <WhoField q={tr('Кто считает?')} shift who={step.who} onChange={(who, key) => set({ who }, key)} />
      <Field q={tr('Что нужно сделать?')}>
        <TemplateField label={tr('Действие')} placeholder={tr('Например, считает сделку')} value={step.action} onChange={(action) => set({ action }, 'action')} />
      </Field>
      {step.calculatorId && (def ? <Wires step={step} def={def} /> : def === null && item && <Loading />)}
      <ViewField step={step} />
      <DueField due={step.due} onChange={(due, key) => set({ due }, key)} />
      {step.due && <LateField late={step.late} onChange={(late) => set({ late })} />}
      <Field q={tr('Кто ещё следит за шагом?')} hint={tr('Эти роли видят шаг на вкладке «Контроль»')}>
        <RoleChips value={step.watchers} onChange={(watchers) => set({ watchers })} />
      </Field>
    </>
  );
}
