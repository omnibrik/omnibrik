// Калькуляторы: поля ввода и строки расчёта. Считает одна и та же функция в браузере и на сервере.
import { calc, ExprError, exprError, exprRefs, type ExprEnv } from './expr.ts';
import { isEmpty, parseValue, toHuman, type FieldDef, type FieldType, type Json, type RowData } from './fields.ts';
import { mark, tr } from './i18n.ts';
import { currencyOf, toMinor } from './money.ts';

export const CALC_FIELD_TYPES = ['number', 'money', 'currency', 'list', 'bool', 'date', 'text'] as const satisfies readonly FieldType[];
export const CALC_LINE_TYPES = ['number', 'money', 'text', 'date'] as const satisfies readonly FieldType[];

/** Поле, которое заполняет человек. default: значение в том виде, в каком оно хранится. */
export type CalcField = FieldDef & { default?: Json };
/** Расчёт на JavaScript вместо формулы. ref: id поля или строки выше. */
export interface CalcCode {
  inputs: { name: string; ref: string }[];
  text: string;
}
export interface CalcLine {
  id: string;
  name: string;
  type: (typeof CALC_LINE_TYPES)[number];
  currency?: string;
  /** id поля калькулятора, в котором выбирают валюту. */
  currencyField?: string;
  /** Формула со ссылками {id} на поля и на строки выше. Не нужна, если задан code. */
  expr: string;
  code?: CalcCode;
  /** big: крупно, row: обычной строкой, hidden: промежуточный расчёт. */
  show: 'big' | 'row' | 'hidden';
  hint?: string;
}
export interface CalculatorDef {
  fields: CalcField[];
  lines: CalcLine[];
  /** Пояснение под расчётом. */
  note: string;
}
export const SHOWS: Record<CalcLine['show'], string> = { big: mark('Крупно'), row: mark('Обычной строкой'), hidden: mark('Не показывать') };

/** GET /api/calculators */
export interface CalculatorItem {
  id: string;
  name: string;
  about: string;
  icon: string;
  version: number;
  archived: boolean;
  /** Тексты кода приходят только тем, кто может менять калькуляторы. */
  def: CalculatorDef;
}

export const lineField = (l: CalcLine): FieldDef => ({ id: l.id, name: l.name, type: l.type, ...(l.currency ? { currency: l.currency } : {}), ...(l.currencyField ? { currencyField: l.currencyField } : {}) });
export const calcFields = (def: CalculatorDef): FieldDef[] => [...def.fields, ...def.lines.map(lineField)];
export const hasCode = (def: CalculatorDef): boolean => def.lines.some((l) => l.code);
export const calcDefaults = (def: CalculatorDef): RowData => Object.fromEntries(def.fields.flatMap((f) => (isEmpty(f.default) ? [] : [[f.id, f.default!]])));

export interface CalcResult {
  /** Поля и посчитанные строки в виде для хранения. */
  values: RowData;
  /** Почему строка не посчиталась: { id строки: причина }. */
  errors: Record<string, string>;
}
export interface CodeCall {
  line: CalcLine;
  code: string;
  input: Record<string, Json>;
}
export type CodeAnswer = { value: Json } | { error: string };

function keep(field: FieldDef, raw: Json, near: RowData): Json | undefined {
  if (isEmpty(raw)) return undefined;
  if (typeof raw === 'object') throw new ExprError(tr('Получился список или объект, а нужно одно значение'));
  if (typeof raw === 'number' && !Number.isFinite(raw)) throw new ExprError(tr('Получилось бесконечное число'));
  if (field.type === 'money' && typeof raw === 'number') {
    const minor = toMinor(raw, currencyOf(field, near));
    if (!Number.isSafeInteger(minor)) throw new ExprError(tr('Сумма слишком большая'));
    return minor;
  }
  const r = parseValue(field, raw, near);
  if (!r.ok) throw new ExprError(r.error);
  return r.value;
}

/** Считает строки по порядку. На строке с кодом останавливается и отдаёт вызов: выполнить код может только песочница сервера. */
export function* calculate(def: CalculatorDef, data: RowData, env: ExprEnv, now = new Date()): Generator<CodeCall, CalcResult, CodeAnswer> {
  const fields = new Map<string, FieldDef>(def.fields.map((f) => [f.id, f]));
  const values: RowData = Object.fromEntries(def.fields.flatMap((f) => (isEmpty(data[f.id]) ? [] : [[f.id, data[f.id]]])));
  const errors: Record<string, string> = {};
  const human = (id: string): Json => {
    if (Object.hasOwn(errors, id)) throw new ExprError(tr('Не посчитана строка «{name}»', { name: fields.get(id)!.name }));
    return toHuman(fields.get(id), values[id], values);
  };
  for (const line of def.lines) {
    const field = lineField(line);
    try {
      let raw: Json;
      if (line.code) {
        const out = yield { line, code: line.code.text, input: Object.fromEntries(line.code.inputs.map((x) => [x.name, human(x.ref)])) };
        if ('error' in out) throw new ExprError(out.error);
        raw = out.value;
      } else raw = calc(line.expr, human, now, env);
      const value = keep(field, raw, values);
      if (value !== undefined) values[line.id] = value;
    } catch (e) {
      if (!(e instanceof ExprError)) throw e;
      errors[line.id] = e.message;
    }
    fields.set(line.id, field);
  }
  return { values, errors };
}
/** Расчёт без кода, сразу. null: в калькуляторе есть код, считает сервер. */
export function calculateNow(def: CalculatorDef, data: RowData, env: ExprEnv): CalcResult | null {
  if (hasCode(def)) return null;
  const step = calculate(def, data, env).next();
  return step.done ? step.value : null;
}

/** Имя, которым значение называется в коде: input.имя. Русские буквы JavaScript разрешает. */
export const CODE_NAME = /^[\p{L}_$][\p{L}\p{N}_$]{0,59}$/u;
/** Предел текста кода в байтах. */
export const CODE_BYTES = 64 * 1024;
/** Почему этот код нельзя сохранить; null, если можно. Ошибки записи находит песочница. */
export function codeProblem(text: string, names: string[]): string | null {
  if (!text.trim()) return tr('Не написан код');
  if (new TextEncoder().encode(text).length > CODE_BYTES) return tr('Код больше 64 КБ. Вынесите часть в отдельный шаг');
  const wrong = names.find((n) => !CODE_NAME.test(n));
  if (wrong !== undefined) return wrong ? tr('Имя «{name}» не подходит для кода: нужны буквы, цифры и подчёркивание, первой идёт буква', { name: wrong }) : tr('У значения для кода нет имени');
  const twice = names.find((n, i) => names.indexOf(n) !== i);
  return twice ? tr('Имя «{name}» в коде встречается дважды', { name: twice }) : null;
}

/** Замечания к калькулятору: { id поля, id строки или '_': текст }. Пусто: можно сохранять. */
export function calculatorProblems(def: CalculatorDef): Record<string, string> {
  const out: Record<string, string> = {};
  const add = (id: string, text: string) => (out[id] ??= text);
  const all = calcFields(def);
  if (!def.lines.length) add('_', tr('Добавьте хотя бы одну строку расчёта'));
  const seen = new Set<string>();
  const above = new Set(def.fields.map((f) => f.id));
  const currency = (x: { id: string; currencyField?: string }) => {
    if (x.currencyField && !def.fields.some((f) => f.id === x.currencyField && f.type === 'currency')) add(x.id, tr('Поля с валютой для этой суммы больше нет'));
  };
  for (const f of all) {
    const name = f.name.trim().toLowerCase();
    if (!name) add(f.id, tr('Напишите название'));
    else if (/[{}]/.test(name)) add(f.id, tr('В названии нельзя использовать фигурные скобки: ими отмечены поля в формулах'));
    // Человек пишет в формуле название, поэтому двух одинаковых быть не может.
    else if (seen.has(name)) add(f.id, tr('Название «{name}» уже занято', { name: f.name.trim() }));
    seen.add(name);
  }
  if (new Set(all.map((f) => f.id)).size !== all.length) add('_', tr('В калькуляторе повторяются id полей или строк'));
  for (const f of def.fields) {
    if (!(CALC_FIELD_TYPES as readonly string[]).includes(f.type)) add(f.id, tr('Поле такого типа в калькуляторе не работает'));
    if (f.type === 'list' && !f.options?.length) add(f.id, tr('Добавьте варианты списка'));
    if (f.options?.some((o) => !o.label.trim())) add(f.id, tr('У одного из вариантов нет названия'));
    currency(f);
  }
  for (const l of def.lines) {
    currency(l);
    const refs = l.code ? l.code.inputs.map((x) => x.ref) : exprRefs(l.expr);
    if (l.code) {
      const wrong = codeProblem(l.code.text, l.code.inputs.map((x) => x.name));
      if (wrong) add(l.id, wrong);
    } else if (!l.expr.trim()) add(l.id, tr('Напишите формулу'));
    else {
      const wrong = exprError(l.expr);
      if (wrong) add(l.id, tr('Ошибка в формуле: {error}', { error: wrong }));
    }
    for (const id of refs) {
      if (above.has(id)) continue;
      const known = all.find((f) => f.id === id);
      add(l.id, known ? tr('«{name}» считается ниже. Формула видит только поля и строки выше неё', { name: known.name }) : tr('Нет поля или строки «{name}»', { name: id }));
    }
    above.add(l.id);
  }
  return out;
}
