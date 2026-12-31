// Правка описания процесса: новые шаги, копии, поля, свои блоки. Без браузера, поэтому проверяется тестами сервера.
import { filterFields, kindOf } from '@crm/shared/fields';
import { emptyDef, type Branch, type FormField, type Operand, type ProcessDef, type Step } from '@crm/shared/process';
import { uid } from '@crm/shared/steps';
import { allSteps, branchesOf, fieldsOfStep, withBranches } from '@crm/shared/tree';
import type { ValueInfo } from '@crm/shared/values';

export { makeStep, newBranch, newField, uid } from '@crm/shared/steps';

/** Копия шага с новыми id. Ссылки внутри копии ведут на её же шаги, поля заявки остаются общими. */
export function cloneStep(step: Step): Step {
  let text = JSON.stringify(step);
  for (const s of allSteps([step])) {
    for (const [old, prefix] of [[s.id, 's'], ...branchesOf(s).map((b) => [b.id, 'b'])]) {
      const next = uid(prefix);
      text = text.replaceAll(`"${old}"`, `"${next}"`).replaceAll(`"step:${old}"`, `"step:${next}"`).replaceAll(`step.${old}.`, `step.${next}.`);
    }
  }
  return JSON.parse(text) as Step;
}

/** Меняет поле всюду, где оно используется: одно и то же поле могут заполнять разные шаги. */
export function patchField(def: ProcessDef, id: string, patch: Partial<FormField>): ProcessDef {
  const one = (f: FormField): FormField => (f.id === id ? { ...f, ...patch } : f);
  const step = (s: Step): Step => {
    switch (s.kind) {
      case 'task':
        return { ...s, form: s.form.map(one) };
      case 'approval':
        return withBranches({ ...s, form: s.form.map(one) }, inner);
      case 'calc':
        return { ...s, field: one(s.field) };
      case 'convert':
        return { ...s, field: one(s.field), rateField: s.rateField && one(s.rateField) };
      case 'http':
      case 'tool':
        return { ...s, save: s.save.map((x) => ({ ...x, field: one(x.field) })) };
      case 'ai':
        return { ...s, fill: s.fill.map(one) };
      case 'message':
        return withBranches({ ...s, reply: s.reply && one(s.reply) }, inner);
      case 'answer':
        return withBranches({ ...s, save: s.save.map((x) => ({ ...x, field: one(x.field) })) }, inner);
      case 'total':
        return { ...s, field: one(s.field) };
      case 'paper':
        return withBranches({ ...s, field: s.field && one(s.field) }, inner);
      case 'code':
        return { ...s, outputs: s.outputs.map((x) => ({ ...x, field: one(x.field) })) };
      case 'calculator':
        return { ...s, inputs: s.inputs.map((x) => ('field' in x ? { ...x, field: one(x.field) } : x)), outputs: s.outputs.map((x) => ({ ...x, field: one(x.field) })) };
      default:
        return withBranches(s, inner);
    }
  };
  const inner = (b: Branch): Branch => ({ ...b, steps: b.steps.map(step) });
  return { ...def, form: def.form.map(one), steps: def.steps.map(step) };
}
/** В скольких местах процесса заполняется поле. */
export const usesOf = (def: ProcessDef, id: string): number =>
  [def.form, ...allSteps(def.steps).map(fieldsOfStep)].filter((form) => form.some((f) => f.id === id)).length;

/** Чем заполнить форму другого процесса: полями этой заявки с тем же id или названием. */
export function matchInputs(form: FormField[], values: ValueInfo[]): { fieldId: string; value: Operand }[] {
  return form.flatMap((f) => {
    const same = values.find((v) => v.ref === `data.${f.id}`) ?? values.find((v) => v.group !== 'req' && v.field.type === f.type && v.field.name.toLowerCase() === f.name.toLowerCase());
    return same ? [{ fieldId: f.id, value: { ref: same.ref } }] : [];
  });
}

const REF = /\b(?:data|row|step)\.[\w@-]+(?:\.[\w@-]+)?/g;

/**
 * Делает из шага отдельный процесс. Значения, которые шаг берёт снаружи, становятся полями формы блока:
 * поля заявки сохраняют id, поля строки запуска и результаты чужих шагов получают новые.
 */
export function extractBlock(step: Step, def: ProcessDef, values: ValueInfo[]): ProcessDef {
  const inner = allSteps([step]);
  const innerIds = new Set(inner.map((s) => s.id));
  const outside: FormField[] = [...def.form, ...allSteps(def.steps).filter((s) => !innerIds.has(s.id)).flatMap(fieldsOfStep)];
  const outer = new Set(outside.map((f) => f.id));
  // Без обязательного поля условие внутри блока молча ушло бы не в ту ветку.
  const must = new Set(outside.filter((f) => f.required).map((f) => `data.${f.id}`));
  const find = (ref: string) => values.find((v) => v.ref === ref)?.field;
  const form = new Map<string, FormField>();
  const renamed = new Map<string, string>();

  const take = (ref: string): string => {
    const [root, id] = ref.split('.');
    const source = find(ref);
    const fieldId = root === 'data' ? id : (renamed.get(ref)?.slice(5) ?? uid('f'));
    if (root !== 'data') renamed.set(ref, `data.${fieldId}`);
    if (!source || form.has(fieldId)) return fieldId;
    const { personal: _p, unique: _u, expr: _e, showWhen: _s, requiredWhen: _r, resultType: _t, via: _v, back: _b, op: _o, of: _f, where: _w, by: _y, into: _i, partial: _q, from: _m, needs: _n, people: _g, owner: _h, onlyYes: _a, initial: _d, total: _x, urlField: _l, ...rest } = source;
    const { see } = rest as FormField;
    // Шаги снаружи блок не знает: исполнители чужих шагов ему никто.
    form.set(fieldId, { ...rest, id: fieldId, name: source.name, type: kindOf(source), required: must.has(ref) || undefined, ...(see ? { see: { ...see, who: see.who.filter((x) => !x.who.startsWith('step:') || innerIds.has(x.who.slice(5))), opens: see.opens?.filter((x) => !x.startsWith('step:') || innerIds.has(x.slice(5))) } } : {}) });
    // Сумма без своей валюты прочиталась бы с чужой точностью.
    if (source.currencyField) form.set(fieldId, { ...form.get(fieldId)!, currencyField: take(source.currencyField) });
    return fieldId;
  };

  // Текст кода не трогаем: data.sum в нём это переменная автора, а не поле заявки.
  const codes = new Map(inner.flatMap((s) => (s.kind === 'code' ? [[s.id, s.code] as const] : [])));
  const bare = JSON.stringify(step, function (this: { kind?: string }, key, value) {
    return key === 'code' && this.kind === 'code' ? '' : value;
  });
  const refs = new Set(bare.match(REF) ?? []);
  for (const ref of refs) {
    const [root, id] = ref.split('.');
    if (root === 'data' && outer.has(id)) take(`data.${id}`);
    if (root === 'row') take(`row.${id}`);
    if (root === 'step' && !innerIds.has(id)) take(ref);
  }
  // Валюта и условия показа полей, которые заполняют внутри блока, тоже могут приходить снаружи.
  for (const f of inner.flatMap(fieldsOfStep)) for (const id of [f.currencyField, ...filterFields(f.showWhen), ...filterFields(f.requiredWhen)]) if (id && outer.has(id)) take(`data.${id}`);

  let text = bare;
  for (const [from, to] of [...renamed].sort((a, b) => b[0].length - a[0].length)) text = text.replace(new RegExp(`\\b${from.replaceAll('.', '\\.')}(?![\\w@-])`, 'g'), to);
  // Вернуть заявку из блока на шаг снаружи нельзя: отказ закрывает блок, а внешний процесс видит, чем он закончился.
  const inside = (s: Step): Step => (s.kind === 'code' ? { ...s, code: codes.get(s.id) ?? '' } : s.kind === 'approval' && s.reject && !innerIds.has(s.reject) ? { ...s, reject: null } : withBranches(s, (b) => ({ ...b, steps: b.steps.map(inside) })));
  return { ...emptyDef(), form: [...form.values()], steps: [inside(JSON.parse(text) as Step)] };
}
