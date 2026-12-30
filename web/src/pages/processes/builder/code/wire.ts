// Как поля и строки калькулятора связаны с полями заявки. Без браузера, поэтому проверяется тестами сервера.
import { lineField, type CalcField, type CalcLine, type CalculatorDef } from '@crm/shared/calculator';
import { isEmpty } from '@crm/shared/fields';
import type { CalculatorStep, FormField } from '@crm/shared/process';
import { uid } from '../../model/edit.ts';

type Wiring = Pick<CalculatorStep, 'inputs' | 'outputs'>;

export const inputFor = (f: CalcField): CalculatorStep['inputs'][number] => {
  const { default: start, currencyField: _, ...rest } = f;
  return { key: f.id, field: { ...rest, id: uid('f'), ...(isEmpty(start) ? {} : { default: { value: start! } }) } };
};
export const outputFor = (l: CalcLine): CalculatorStep['outputs'][number] => {
  const { currencyField: _, ...rest } = lineField(l);
  return { key: l.id, field: { ...rest, id: uid('f') } };
};

/** Сумма калькулятора берёт валюту из соседнего поля. В заявке у этого поля свой id, поэтому связь ставится заново. */
export function wire(def: CalculatorDef, w: Wiring): Wiring {
  const source = (key: string | undefined): string | undefined => {
    const x = w.inputs.find((y) => y.key === key);
    if (!x) return undefined;
    if ('field' in x) return x.field.id;
    return 'ref' in x.value && x.value.ref.startsWith('data.') ? x.value.ref.slice(5) : undefined;
  };
  const link = (field: FormField, from: CalcField | CalcLine | undefined): FormField => {
    if (!from || field.type !== 'money') return field;
    const currencyField = source(from.currencyField);
    const { currencyField: _a, currency: _b, ...rest } = field;
    return { ...rest, ...(currencyField ? { currencyField } : from.currency ? { currency: from.currency } : {}) };
  };
  return {
    inputs: w.inputs.map((x) => ('field' in x ? { ...x, field: link(x.field, def.fields.find((f) => f.id === x.key)) } : x)),
    outputs: w.outputs.map((x) => ({ ...x, field: link(x.field, def.lines.find((l) => l.id === x.key)) })),
  };
}
/** Только что выбранный калькулятор: всё заполняет сотрудник, сохраняется главное. */
export function firstWiring(def: CalculatorDef): Wiring {
  const big = def.lines.filter((l) => l.show === 'big');
  return wire(def, { inputs: def.fields.map(inputFor), outputs: (big.length ? big : def.lines.slice(-1)).map(outputFor) });
}
/** Калькулятор изменился: исчезнувшее убираем, новые обязательные поля отдаём сотруднику. */
export function freshWiring(def: CalculatorDef, w: Wiring): Wiring {
  const inputs = w.inputs.filter((x) => def.fields.some((f) => f.id === x.key));
  return wire(def, {
    inputs: [...inputs, ...def.fields.filter((f) => f.required && !inputs.some((x) => x.key === f.id)).map(inputFor)],
    outputs: w.outputs.filter((x) => def.lines.some((l) => l.id === x.key)),
  });
}
