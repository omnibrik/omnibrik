// Пробный запуск: идёт по схеме шаг за шагом и ничего не меняет в данных. Чего система не знает, спрашивает у человека.
import { calculateNow, lineField, type CalcResult, type CalculatorDef } from './calculator.ts';
import { amountOf, constantMinor, recast, testFilter, withMarkup, WORDS, type CastEnv, type Found } from './cast.ts';
import { calc, ExprError, type ExprEnv } from './expr.ts';
import { fieldStates, isComputed, isCovered, isDyn, isEmpty, isGroup, parseValue, settleFields, toHuman, type FieldDef, type Filter, type Json, type RowData } from './fields.ts';
import { locale, quoted, tr } from './i18n.ts';
import { convertMinor, currencyOf, mainCurrency, toMinor } from './money.ts';
import { fillText, type Branch, type CalculatorStep, type CodeStep, type ConditionStep, type FormField, type Operand, type ProcessDef, type Step } from './process.ts';
import { branchesOf, closesAfter, fieldsOfStep, formOf, locate, startBaseId, trail } from './tree.ts';
import { DECISION, DONE_AT, DONE_BY, doneBy, SENT, type ValueInfo } from './values.ts';
import { ownZone, zoned } from './zone.ts';

type Frame =
  | { type: 'list'; list: Step[]; i: number; branch: string | null; owner: string | null; /** Ветка «Отказ», после которой заявка закрывается. */ closes?: true }
  | { type: 'parallel'; owner: string; branches: Branch[]; b: number };

export interface LogItem {
  id: string;
  note?: string;
  /** Что код вывел через console.log. */
  output?: string[];
}
export interface RunState {
  frames: Frame[];
  /** id шага или 'start', пока заполняют форму запуска. */
  current: string | null;
  visited: string[];
  log: LogItem[];
  /** Значения заявки по ссылкам: data.x, row.x, step.x.y. null: значения нет, его никто не заполнил. Если ключа нет, значение неизвестно. */
  values: RowData;
  result: string | null;
  /** Заявка закрылась отказом или неудачей. */
  failed?: true;
  /** Что шаги поменяли в выбранных строках. Сами строки пробный запуск не трогает. Ключ: id строки. */
  rows?: Record<string, RowData>;
}
export interface Choice {
  reject?: boolean;
  branch?: string;
  values?: RowData;
  /** Что ответил сервер на шаге с кодом. */
  code?: CodeRun;
  /** Расчёт калькулятора, в котором есть код: его тоже считает сервер. */
  calc?: CalcResult;
}
/** skipped: код не выполняли, причина для человека. */
export type CodeRun = { value: Json; error: string | null; log: string[] } | { skipped: string };
export interface RunWorld {
  def: ProcessDef;
  values: ValueInfo[];
  env: ExprEnv;
  /** Как показать значение человеку. */
  show: (field: FieldDef | undefined, value: Json | undefined, near: RowData) => string;
  /** null: калькулятор знает только сервер. */
  calculator?: (id: string, version?: number) => CalculatorDef | null | undefined;
  /** Валюта счёта: в ней записывается операция. */
  accountCurrency?: (accountId: string) => string | undefined;
  /**
   * Значения строки, которую выбрали в поле, вместе с системными (@no, @team). Пустое поле это null, а поля, которого здесь нет, человеку не видно: его спрашивают.
   * null: строка не открывается. undefined: ещё загружается.
   */
  row?: (baseId: string, rowId: string) => RowData | null | undefined;
}
/** Строка, с которой начинается заявка: в пробном запуске её выбирают вместе с формой. */
export const START_ROW = '@row';

/** Чего хватает, чтобы сравнивать значения. */
type Known = Pick<RunWorld, 'values' | 'env'>;
const fieldOf = (w: Known, ref: string): FieldDef | undefined => w.values.find((v) => v.ref === ref)?.field;
/** Кто запустит заявку и от какой команды, до настоящего запуска неизвестно. */
const known = (values: RowData, ref: string) => ref in values || ['today', 'now', 'req.created', 'req.no'].includes(ref);

const zoneOf = (w?: Pick<RunWorld, 'env'>): string => w?.env.timezone ?? ownZone();
function lookup(values: RowData, ref: string, w?: Pick<RunWorld, 'env'>): Json | undefined {
  if (ref in values) return values[ref];
  if (ref === 'today') return zoned(new Date(), zoneOf(w)).date;
  if (ref === 'now' || ref === 'req.created') return new Date().toISOString();
  return ref === 'req.no' ? 1 : undefined;
}
const count = (w: RunWorld, values: RowData, expr: string): Json =>
  calc(expr, (ref) => toHuman(fieldOf(w, ref), lookup(values, ref, w), values), undefined, w.env);

/** Текст с подставленными значениями: таким его увидит исполнитель. */
export const filled = (w: RunWorld, values: RowData, text: string): string => fillText(text, (ref) => w.show(fieldOf(w, ref), lookup(values, ref, w), values));

export const found = (w: Known, values: RowData, ref: string): Found => ({ value: lookup(values, ref, w), field: fieldOf(w, ref), data: values });
export const castEnv = (w: Known): CastEnv => ({
  timezone: zoneOf(w),
  exchange(amount, from, to) {
    const rate = w.env.rate?.(from, to, null);
    if (!rate) throw new ExprError(tr('Нет курса {from} к {to}', { from, to }));
    return convertMinor(amount, from, to, rate);
  },
});
const read = (w: RunWorld, values: RowData, o: Operand): Found => ('ref' in o ? found(w, values, o.ref) : { value: 'expr' in o ? count(w, values, o.expr) : o.value });
/** Значение, записанное в поле. near: соседние значения поля. Настоящая заявка с таким значением остановится: ошибка. */
function store(w: RunWorld, field: FieldDef, t: Found, near: RowData): Json {
  if (isEmpty(t.value) || isComputed(field)) return null;
  const ready = recast(t, field, near, castEnv(w));
  const r = parseValue(field, ready === WORDS ? w.show(t.field, t.value, t.data ?? near) : ready, near);
  if (!r.ok) throw new ExprError(tr('Поле «{name}»: {error}', { name: field.name, error: r.error }));
  return r.value ?? null;
}
/** near: настройки соседних полей, см. constantMinor. */
export function operandValue(w: RunWorld, values: RowData, field: FieldDef, o: Operand | null | undefined, near?: (fieldId: string) => Operand | undefined): Json {
  if (!o) return null;
  if (!('value' in o)) return store(w, field, read(w, values, o), values);
  const r = parseValue(field, field.type === 'money' && typeof o.value === 'number' ? constantMinor(o.value, field, values, near) : o.value, values);
  return r.ok ? (r.value ?? null) : null;
}
/** Сумма шага и её валюта, как их поймёт настоящая заявка. */
function sumOf(w: RunWorld, values: RowData, o: Operand | null, by: Operand | null | undefined, fallback: string | null): { amount: number; currency: string | null } {
  const t = o ? read(w, values, o) : { value: null };
  if (!o || isEmpty(t.value)) throw new ExprError(tr('Сумма не заполнена'));
  const code = by ? operandValue(w, values, { id: 'c', name: tr('Валюта'), type: 'currency' }, by) : null;
  if (by && !code) throw new ExprError(tr('Не выбрана валюта'));
  const sum = amountOf(o, t, code as string | null, fallback, !!by && !('value' in by));
  if (!sum) throw new ExprError(tr('Сумма должна быть числом'));
  return sum;
}

// ——— Выбранные строки ———

const first = (v: Json | undefined): string | undefined => {
  const x = Array.isArray(v) ? v[0] : v;
  return typeof x === 'string' && x ? x : undefined;
};
/** Связи, поля которых читает процесс: ссылка на связь, её база и начало ссылок на поля. Строка запуска первой: в ней самой бывают связи. */
function linksOf(w: RunWorld): { ref: string; baseId: string; near: string }[] {
  const start = startBaseId(w.def);
  const links = w.values.flatMap((v) => (v.field.type === 'link' && v.field.linkBaseId && (v.group === 'data' || v.group === 'row') ? [{ ref: v.ref, baseId: v.field.linkBaseId, near: `${v.ref}.` }] : []));
  return start ? [{ ref: START_ROW, baseId: start, near: 'row.' }, ...links] : links;
}
/** Поля строки, которые станут известны вместе с ней. Скрытое пробный запуск не показывает: его, как и раньше, вписывают руками. */
const partsOf = (w: RunWorld, near: string): ValueInfo[] => w.values.filter((v) => v.ref.startsWith(near) && !v.ref.slice(near.length).includes('.') && !isCovered(v.field));
/** Что известно о строке по этой связи. empty: её не выбрали, и в настоящей заявке все её поля пусты. Без строки запуска заявки не бывает, поэтому её поля спрашивают. */
function rowAt(w: RunWorld, values: RowData, ref: string, baseId: string): RowData | null | undefined | 'empty' {
  const id = first(values[ref]);
  return id ? w.row!(baseId, id) : ref !== START_ROW && ref in values ? 'empty' : null;
}
/** Подставляет поля выбранных строк: их же прочитала бы настоящая заявка. */
export function withRows(w: RunWorld, values: RowData): RowData {
  if (!w.row) return values;
  const out = { ...values };
  for (const { ref, baseId, near } of linksOf(w)) {
    const row = rowAt(w, out, ref, baseId);
    if (!row) continue;
    for (const v of partsOf(w, near)) {
      const id = v.ref.slice(near.length);
      if (row === 'empty') out[v.ref] = null;
      else if (id in row) out[v.ref] = row[id] ?? null;
    }
  }
  return out;
}
/** Строки, которые выбрали к этому времени: их значения нужно загрузить. */
export const pickedRows = (w: RunWorld, values: RowData): { baseId: string; id: string }[] => linksOf(w).flatMap(({ ref, baseId }) => { const id = first(withRows(w, values)[ref]); return id ? [{ baseId, id }] : []; });
/** Ссылки, которые спрашивать не нужно: строка выбрана, и её поля известны или вот-вот загрузятся. picked: без полей невыбранной строки. */
function settledRefs(w: RunWorld, values: RowData, picked = false): Set<string> {
  const out = new Set<string>();
  if (w.row) for (const { ref, baseId, near } of linksOf(w)) {
    const row = rowAt(w, values, ref, baseId);
    if (row !== null && !(picked && row === 'empty')) for (const v of partsOf(w, near)) if (!row || row === 'empty' || v.ref.slice(near.length) in row) out.add(v.ref);
  }
  return out;
}
/** Что процесс возьмёт из выбранных строк: это показывают человеку рядом с формой. */
export const fromRows = (w: RunWorld, values: RowData): ValueInfo[] => { const [settled, used] = [settledRefs(w, values, true), usedIn(w.def)]; return w.values.filter((v) => settled.has(v.ref) && used(v.ref)); };
/** Берёт ли процесс это значение хоть где-нибудь. */
function usedIn(def: ProcessDef, skip?: string): (ref: string) => boolean {
  const text = JSON.stringify(def, (key, v) => (key === skip ? undefined : v));
  return (ref) => new RegExp(`\\b${ref.replaceAll('.', '\\.')}(?![\\w-])`).test(text);
}
/** Строка, которую меняет шаг, если её выбрали в этом пробном запуске. */
function changedRow(w: RunWorld, step: Step | null, values: RowData): { id: string; row: RowData } | null {
  if (!w.row || step?.kind !== 'record' || step.op !== 'update' || !step.baseId) return null;
  const { target } = step;
  const id = first(values[target === 'source' ? START_ROW : target.startsWith('ref:') ? target.slice(4) : target.startsWith('step:') ? `step.${target.slice(5)}.rowId` : '']);
  const row = id && w.row(step.baseId, id);
  return row ? { id, row } : null;
}
/** Те же строки вместе с тем, что в них уже поменяли шаги этого запуска. */
const withChanges = (w: RunWorld, rows: RunState['rows']): RunWorld =>
  !w.row || !rows ? w : { ...w, row: (baseId, id) => { const row = w.row!(baseId, id); return row && rows[id] ? { ...row, ...rows[id] } : row; } };

// ——— Код и калькулятор ———

/** Значение заявки в том виде, в каком его получит код: суммы в основных единицах, варианты подписью. */
export function plainValue(field: FieldDef | undefined, value: Json | undefined, near: RowData): Json {
  if (field?.type === 'multi') return (Array.isArray(value) ? value : []).map((id) => field.options?.find((o) => o.id === id)?.label ?? id);
  return toHuman(field, value, near);
}
export function codeInput(w: RunWorld, values: RowData, step: CodeStep): Record<string, Json> {
  return Object.fromEntries(step.inputs.map((x): [string, Json] => [x.name, 'value' in x.value ? x.value.value : 'expr' in x.value ? count(w, values, x.value.expr) : plainValue(fieldOf(w, x.value.ref), lookup(values, x.value.ref, w), values)]));
}
/** Результат кода в виде для хранения. Проверяется так же строго, как на сервере. */
function fit(field: FieldDef, raw: Json | undefined, near: RowData): Json {
  if (isEmpty(raw)) return null;
  const simple = (v: Json | undefined) => typeof v !== 'object' || v === null;
  if (field.type === 'multi' ? Array.isArray(raw) && !raw.every(simple) : !simple(raw)) throw new ExprError(tr('В поле «{name}» получился список или объект, а нужно одно значение', { name: field.name }));
  if (field.type === 'money' && typeof raw === 'number') return toMinor(raw, currencyOf(field, near));
  const r = parseValue(field, field.type === 'date' && typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(raw) ? raw.slice(0, 10) : raw, near);
  if (!r.ok) throw new ExprError(tr('Поле «{name}»: {error}', { name: field.name, error: r.error }));
  return r.value ?? null;
}
/** Раскладывает ответ кода по полям заявки. Ключи значений: data.<id поля>. */
export function codeOutputs(w: Pick<RunWorld, 'values'>, values: RowData, outputs: { key: string; field: FormField }[], answer: Json): RowData {
  if (typeof answer !== 'object' || answer === null || Array.isArray(answer)) throw new ExprError(tr('Код должен вернуть объект, например: return { итог: 5 }'));
  const out: RowData = {};
  // Сначала валюты: по ним читаются суммы.
  for (const x of [...outputs].sort((a, b) => Number(b.field.type === 'currency') - Number(a.field.type === 'currency'))) {
    const f = w.values.find((v) => v.ref === `data.${x.field.id}`)?.field ?? x.field;
    out[`data.${x.field.id}`] = fit(f, Object.hasOwn(answer, x.key) ? answer[x.key] : null, { ...values, ...out });
  }
  return out;
}

/** Чем заполнен калькулятор: формой и значениями заявки. Ключи: поля калькулятора. */
export function calculatorData(w: RunWorld, values: RowData, step: CalculatorStep, def: CalculatorDef): RowData {
  const out: RowData = {};
  for (const field of [...def.fields].sort((a, b) => Number(b.type === 'currency') - Number(a.type === 'currency'))) {
    const x = step.inputs.find((y) => y.key === field.id);
    if (!x) continue;
    const o: Operand = 'field' in x ? { ref: `data.${x.field.id}` } : x.value;
    const raw = 'ref' in o ? toHuman(fieldOf(w, o.ref), lookup(values, o.ref, w), values) : 'expr' in o ? count(w, values, o.expr) : o.value;
    const v = fit(field, raw, out);
    if (!isEmpty(v)) out[field.id] = v;
  }
  return out;
}
export const calculatorOf = (w: RunWorld, step: CalculatorStep): CalculatorDef | null => (step.calculatorId && w.calculator?.(step.calculatorId, step.version)) || null;

/** Что спросить у человека на этом шаге: поля формы и значения, которые в пробном запуске взять неоткуда. values: что уже известно, от этого зависит показ полей по условию. */
export function asks(w: RunWorld, id: string, values: RowData = {}): FieldDef[] {
  const used = usedIn(w.def);
  const named = usedIn(w.def, 'who');
  const step = id === 'start' ? null : (locate(w.def.steps, id)?.step ?? null);
  const outside = step?.kind === 'http' || step?.kind === 'message' || step?.kind === 'answer' || step?.kind === 'total' || step?.kind === 'tool' || step?.kind === 'ai';
  const own = id === 'start' ? w.def.form : outside ? fieldsOfStep(step) : formOf(step);
  const out = new Map<string, FieldDef>();
  const settled = settledRefs(w, values);
  const add = (v: ValueInfo, required = false) => { if (!settled.has(v.ref)) out.set(v.ref, { ...v.field, required }); };
  const start = id === 'start' && w.row ? startBaseId(w.def) : null;
  if (start && w.values.some((v) => v.group === 'row' && used(v.ref))) out.set(START_ROW, { id: START_ROW, name: tr('С какой строки начать'), type: 'link', linkBaseId: start });
  /** Когда выполнен шаг и какое решение приняли, пробный запуск знает сам, а кто это был, спрашивает. */
  const asked = (s: Step, v: ValueInfo): boolean => {
    const name = v.ref.slice(v.ref.lastIndexOf('.') + 1);
    // Если его дальше только ставят исполнителем, ответ ни на что не повлияет.
    if (name === DONE_BY.id) return named(v.ref);
    // Количество выданных строк известно из настроек шага.
    return name !== DONE_AT.id && name !== 'rowId' && !(s.kind === 'approval' && name === DECISION.id) && s.kind !== 'issue' && s.kind !== 'paper' && !((s.kind === 'wait' || ((s.kind === 'message' || s.kind === 'mail') && name === SENT.id)) && s.branches) && !changedRow(w, s, values);
  };
  for (const f of own) {
    for (const v of w.values) {
      if (v.ref === `data.${f.id}`) add(v, f.required);
      else if (v.ref.startsWith(`data.${f.id}.`) && used(v.ref)) add(v);
    }
  }
  for (const v of w.values) {
    if (id === 'start' && v.group === 'row' && used(v.ref)) add(v);
    if (step && v.group === 'step' && v.stepId === id && asked(step, v) && used(v.ref)) add(v);
  }
  // Сумму не прочитать без её валюты.
  for (const f of [...out.values()]) {
    const c = f.currencyField && w.values.find((v) => v.ref === f.currencyField);
    if (c && !out.has(c.ref) && !(c.ref.startsWith('data.') && own.every((x) => `data.${x.id}` !== c.ref))) add(c);
  }
  return settleFields([...out.values()], (c) => (out.has(c.field) || !known(values, c.field) ? undefined : (holdsFor(w, values, { match: 'all', items: [c] }) ?? undefined)));
}
/** Начальные значения формы шага. */
export function defaults(w: RunWorld, state: RunState): RowData {
  const step = state.current ? locate(w.def.steps, state.current)?.step : null;
  const form = state.current === 'start' ? w.def.form : formOf(step);
  const out: RowData = {};
  for (const f of form) {
    const ref = `data.${f.id}`;
    const old = state.values[ref];
    if (!isEmpty(old)) out[ref] = old;
    else if (f.default) {
      try {
        const v = operandValue(w, { ...state.values, ...out }, fieldOf(w, ref) ?? f, f.default, (id) => form.find((x) => `data.${x.id}` === id)?.default);
        if (!isEmpty(v)) out[ref] = v;
      } catch (e) {
        if (!(e instanceof ExprError)) throw e;
      }
    }
  }
  return out;
}

function settle(state: RunState): RunState {
  const frames = state.frames.map((f) => ({ ...f }));
  const visited = new Set(state.visited);
  let current: string | null = null;
  let refused = false;
  while (frames.length) {
    const top = frames[frames.length - 1];
    if (top.type === 'list') {
      if (top.i < top.list.length) {
        current = top.list[top.i].id;
        break;
      }
      frames.pop();
      if (top.owner && top.branch && !top.list.length) visited.add(`slot-${top.branch}`);
      if (top.closes) {
        refused = true;
        frames.length = 0;
        visited.add(`closed-${top.branch}`);
      } else if (top.owner && frames.at(-1)?.type !== 'parallel') visited.add(`merge-${top.owner}`);
    } else if (top.b < top.branches.length) {
      const b = top.branches[top.b++];
      frames.push({ type: 'list', list: b.steps, i: 0, branch: b.id, owner: top.owner });
    } else {
      frames.pop();
      visited.add(`merge-${top.owner}`);
    }
  }
  if (!current && !refused) visited.add('finish');
  return { ...state, frames, current, visited: [...visited], result: current ? null : (state.result ?? (refused ? closedText() : tr('Заявка прошла процесс до конца'))), ...(refused ? { failed: true as const } : {}) };
}
const closedText = () => tr('Заявка закрыта после отказа');

export function startRun(w: RunWorld): RunState {
  // Адрес для ответа сервиса появляется вместе с заявкой, в пробном запуске вместо него стоит пример.
  // Поля формы и результаты шагов до самих шагов пусты: в ветке, куда заявка не зашла, их никто не заполнит.
  const values: RowData = Object.fromEntries(w.values.flatMap((v): [string, Json][] => (v.group === 'step' && v.stepId === null ? [[v.ref, 'https://…']] : v.group === 'data' || v.group === 'step' ? [[v.ref, null]] : [])));
  const state: RunState = { frames: [{ type: 'list', list: w.def.steps, i: 0, branch: null, owner: null }], current: 'start', visited: [], log: [], values, result: null };
  return asks(w, 'start').length ? state : settle({ ...state, visited: ['start'] });
}

function framesTo(def: ProcessDef, id: string): Frame[] {
  const path = trail(def.steps, id) ?? [];
  return path.flatMap((p, k): Frame[] => {
    const list: Frame = { type: 'list', list: p.list, i: k === path.length - 1 ? p.index : p.index + 1, branch: p.branch, owner: p.owner?.id ?? null, ...(closesAfter(p.owner, p.branch) ? { closes: true as const } : {}) };
    if (p.owner?.kind !== 'parallel') return [list];
    const b = p.owner.branches.findIndex((x) => x.id === p.branch) + 1;
    return [{ type: 'parallel', owner: p.owner.id, branches: p.owner.branches, b }, list];
  });
}

const refsIn = (f: Filter): string[] => f.items.flatMap((x) => (isGroup(x) ? refsIn(x) : [x.field, ...(isDyn(x.value) ? [x.value.ref] : [])]));

/** Верно ли условие. null: каких-то значений пробный запуск не знает или их нельзя сравнить. */
function holdsFor(w: Known, values: RowData, rule: Filter): boolean | null {
  if (!refsIn(rule).every((ref) => known(values, ref))) return null;
  const get = (ref: string) => found(w, values, ref);
  try {
    return testFilter(rule, get, get, castEnv(w));
  } catch (e) {
    if (e instanceof ExprError) return null;
    throw e;
  }
}
/** Ветка по известным данным; null, если данных не хватает и выбирает человек. */
export function decide(step: ConditionStep, values: RowData, w: Known = { values: [], env: {} }): Branch | null {
  for (const b of step.branches) {
    // Кому выпадет доля, решает жребий настоящей заявки, а в пробном запуске выбирает человек.
    if (!b.rule) return b.share ? null : b;
    const yes = holdsFor(w, values, b.rule);
    if (yes === null) return null;
    if (yes) return b.share ? null : b;
  }
  return null;
}
/** Ветки, между которыми на этом шаге выбирает человек. Пусто: выбирать нечего. */
export const choices = (step: Step, values: RowData, w?: Known): Branch[] =>
  step.kind === 'condition' ? (decide(step, values, w) ? [] : step.branches) : step.kind === 'answer' || step.kind === 'record' || step.kind === 'paper' || step.kind === 'wait' || step.kind === 'message' || step.kind === 'mail' ? branchesOf(step) : [];

export const isAuto = (w: RunWorld, step: Step, values: RowData): boolean =>
  !choices(step, values, w).length && (step.kind === 'condition' || (step.kind !== 'task' && step.kind !== 'approval' && step.kind !== 'calculator' && !asks(w, step.id, values).length));

/** Считает то, что на этом шаге посчитал бы сервер. Возвращает новые значения и пояснение для журнала. */
function compute(w: RunWorld, step: Step, values: RowData, choice: Choice, again = false): { set?: RowData; note?: string; output?: string[]; row?: { id: string; data: RowData } } {
  const field = (id: string, own: FieldDef) => fieldOf(w, `data.${id}`) ?? own;
  const saved = (outputs: { field: FormField }[], set: RowData) =>
    outputs.map(({ field: f }) => `${f.name}: ${w.show(field(f.id, f), set[`data.${f.id}`], { ...values, ...set })}`).join(', ');
  if (step.kind === 'code') {
    const ran = choice.code;
    if (!ran || 'skipped' in ran) return { note: ran?.skipped ?? tr('Код не выполнялся') };
    if (ran.error !== null) throw new ExprError(ran.error);
    const set = codeOutputs(w, values, step.outputs, ran.value);
    return { set, note: saved(step.outputs, set), output: ran.log };
  }
  if (step.kind === 'calculator') {
    const def = calculatorOf(w, step);
    const r = def && (choice.calc ?? calculateNow(def, calculatorData(w, values, step, def), w.env));
    if (!def || !r) return { note: tr('Калькулятор посчитает только настоящая заявка') };
    const wrong = def.lines.find((l) => l.id in r.errors);
    if (wrong) throw new ExprError(tr('Расчёт «{name}»: {error}', { name: wrong.name, error: r.errors[wrong.id] }));
    const plain = Object.fromEntries(def.lines.map((l) => [l.id, plainValue(lineField(l), r.values[l.id], r.values)]));
    const set = codeOutputs(w, values, step.outputs, plain);
    return { set, note: saved(step.outputs, set) };
  }
  if (step.kind === 'calc') {
    const f = field(step.field.id, step.field);
    const value = store(w, f, { value: count(w, values, step.expr) }, values);
    return { set: { [`data.${step.field.id}`]: value }, note: isEmpty(value) ? tr('Получилось пустое значение') : `${f.name}: ${w.show(f, value, values)}` };
  }
  if (step.kind === 'convert') {
    const { amount, currency: from } = sumOf(w, values, step.amount, step.from, mainCurrency());
    const to = operandValue(w, values, { id: 'c', name: tr('Валюта'), type: 'currency' }, step.to) as string | null;
    if (!from || !to) throw new ExprError(tr('не выбрана валюта'));
    const base = step.rate.kind === 'set' ? (w.env.rate?.(from, to, step.rate.setId) ?? null) : Number(operandValue(w, values, { id: 'r', name: tr('Курс'), type: 'number' }, step.rate.value));
    if (step.rate.kind === 'value' && !(base! > 0)) throw new ExprError(tr('Курс должен быть больше нуля'));
    if (!base) throw new ExprError(tr('нет курса {from} к {to}', { from, to }));
    const rate = withMarkup(base, step.markup);
    const f = field(step.field.id, step.field);
    const result = convertMinor(amount, from, to, rate);
    const set: RowData = { [`data.${step.field.id}`]: store(w, f, { value: result, field: { ...f, type: 'money', currency: to, currencyField: undefined } }, values) };
    if (step.rateField) set[`data.${step.rateField.id}`] = rate;
    return { set, note: tr('{sum} по курсу {rate}', { sum: w.show({ ...f, currencyField: undefined, currency: to }, result, values), rate: rate.toLocaleString(locale(), { maximumSignificantDigits: 6 }) }) };
  }
  if (step.kind === 'money') {
    const account = step.op === 'accrual' ? undefined : (step.accountId && w.accountCurrency?.(step.accountId)) || undefined;
    const { amount, currency } = sumOf(w, values, step.amount, step.currency, account ?? mainCurrency());
    if (account && currency && currency !== account && !w.env.rate?.(currency, account, step.rateSetId)) throw new ExprError(tr('нет курса {from} к {to}', { from: currency, to: account }));
    return { note: tr('Сумма: {sum}', { sum: w.show({ id: 'a', name: tr('Сумма'), type: 'money', currency: currency ?? undefined }, amount, values) }) };
  }
  if (step.kind === 'notify') return step.text ? { note: quoted(filled(w, values, step.text)) } : {};
  const gone = (step.kind === 'message' || step.kind === 'mail') && !!step.branches && choice.branch === step.branches[1]?.id;
  if (gone) return { set: { [`step.${step.id}.sent`]: false, ...(step.kind === 'message' && step.wait ? { [`step.${step.id}.replied`]: false, ...(step.reply ? { [`data.${step.reply.id}`]: null } : {}) } : {}) } };
  if (step.kind === 'message') return { ...(step.branches ? { set: { [`step.${step.id}.sent`]: true } } : {}), ...(step.text ? { note: tr('Клиенту: «{text}»', { text: filled(w, values, step.text) }) } : {}) };
  if (step.kind === 'mail') return { set: { [`step.${step.id}.sent`]: true }, note: tr('Письмо «{subject}»: {text}', { subject: filled(w, values, step.subject), text: filled(w, values, step.text) }) };
  if (step.kind === 'paper') {
    const [yes] = branchesOf(step);
    return { set: { [`step.${step.id}.number`]: tr('пример номера'), ...(yes ? { [`step.${step.id}.agreed`]: !choice.branch || choice.branch === yes.id, [`step.${step.id}.answered`]: true } : {}) }, note: tr('Документ появится в настоящей заявке') };
  }
  if (step.kind === 'wait' && step.branches) return { set: { [`step.${step.id}.came`]: !choice.branch || choice.branch === step.branches[0].id } };
  if (step.kind === 'issue') return { set: { [`step.${step.id}.count`]: step.perTake }, note: again && step.renew ? tr('Прежние строки вернутся в базу. Выдано заново: {n}', { n: step.perTake }) : tr('Строк: {perTake}', { perTake: step.perTake }) };
  if (step.kind === 'total') {
    const ref = `data.${step.field.id}`;
    return { note: `${step.field.name}: ${w.show(fieldOf(w, ref) ?? step.field, values[ref], values) || tr('пусто')}` };
  }
  if (step.kind === 'record') {
    const moves = step.set.filter((x) => (x.op ?? 'set') !== 'set').map((x) => {
      const f = fieldOf(w, `step.${step.id}.${x.fieldId}`);
      if (x.op === 'clear') return tr('{name}: очистить', { name: f?.name ?? '…' });
      const amount = f ? w.show(f, operandValue(w, values, f, x.value), values) : '';
      return x.op === 'add' ? tr('{name}: прибавить {n}', { name: f?.name ?? '…', n: amount }) : tr('{name}: отнять {n}', { name: f?.name ?? '…', n: amount });
    });
    const note = moves.length ? { note: moves.join(', ') } : {};
    const mine = changedRow(w, step, values);
    if (!mine) return { set: { [`step.${step.id}.rowId`]: [tr('пример')] }, ...note };
    // Строку выбрали: дальше процесс увидит её уже изменённой, как в настоящей заявке.
    const ref = (fieldId: string) => `step.${step.id}.${fieldId}`;
    const parts = partsOf(w, ref('')).filter((v) => v.ref.slice(ref('').length) in mine.row);
    const near: RowData = { ...values };
    for (const v of parts) near[v.ref] = mine.row[v.ref.slice(ref('').length)] ?? null;
    const data: RowData = {};
    // Поле, которого человек не видит, остаётся неизвестным: прибавлять не к чему.
    const list = step.set.flatMap((x) => { const f = fieldOf(w, ref(x.fieldId)); return f && x.fieldId in mine.row ? [{ x, f }] : []; });
    // Сначала валюты: по ним читаются суммы.
    for (const { x, f } of list.sort((a, b) => Number(b.f.type === 'currency') - Number(a.f.type === 'currency'))) {
      const v = operandValue(w, near, f, x.value, (id) => step.set.find((y) => ref(y.fieldId) === id)?.value);
      const old = near[ref(x.fieldId)];
      const sum = (typeof old === 'number' ? old : 0) + (x.op === 'sub' ? -1 : 1) * (typeof v === 'number' ? v : 0);
      data[x.fieldId] = near[ref(x.fieldId)] = x.op === 'clear' ? null : (x.op ?? 'set') === 'set' ? v : Number(sum.toPrecision(15));
    }
    return { set: { ...Object.fromEntries(parts.map((v) => [v.ref, near[v.ref]])), [ref('rowId')]: [mine.id] }, row: { id: mine.id, data }, ...note };
  }
  return {};
}

export function advance(state: RunState, world: RunWorld, choice: Choice = {}): RunState {
  const w = withChanges(world, state.rows);
  const values = withRows(w, { ...state.values, ...choice.values });
  const form = state.current ? asks(w, state.current, state.values) : [];
  // Скрытое условием поле сервер не примет, поэтому и здесь его значения дальше нет.
  for (const id of fieldStates(form, values, (ref) => lookup(values, ref, w)).hidden) values[id] = null;
  // Шаг пройден: чего о нём не спросили и не посчитали, того пробный запуск не знает.
  const passed = (set: RowData = {}) => {
    const asked = new Set(form.map((f) => f.id));
    for (const v of w.values) if (v.stepId === state.current && v.group === 'step' && !asked.has(v.ref) && !(v.ref in (choice.values ?? {})) && !(v.ref in set)) delete values[v.ref];
  };
  if (state.current === 'start') return settle({ ...state, values, visited: ['start'] });
  const step = state.current ? locate(w.def.steps, state.current)?.step : null;
  if (!step) return state;
  const frames = state.frames.map((f) => ({ ...f }));
  const next: RunState = { ...state, frames, visited: [...state.visited, step.id], values };
  const write = (note?: string, output?: string[]) => (next.log = [...state.log, { id: step.id, note, ...(output?.length ? { output } : {}) }]);
  const down = () => {
    const top = frames[frames.length - 1];
    if (top?.type === 'list') top.i++;
  };
  const jump = (target: string | null) => {
    next.frames = target ? framesTo(w.def, target) : [];
    if (!next.frames.length) next.result = tr('Шаг для возврата не найден');
    // После возврата на схеме видна только новая попытка, прошлая остаётся в журнале.
    const seen = target ? state.visited.indexOf(target) : -1;
    if (seen >= 0) next.visited = state.visited.slice(0, seen);
    return settle(next);
  };
  const close = (result: string, failed = false) => settle({ ...next, frames: [], result, ...(failed ? { failed: true as const } : {}) });
  const enter = (b: Branch | undefined) => {
    down();
    if (b) frames.push({ type: 'list', list: b.steps, i: 0, branch: b.id, owner: step.id, ...(closesAfter(step, b.id) ? { closes: true as const } : {}) });
    return settle(next);
  };
  const stamp: RowData = doneBy(step) ? { [`step.${step.id}.${DONE_AT.id}`]: new Date().toISOString() } : {};

  switch (step.kind) {
    case 'end':
      write();
      return close(step.label || tr('Заявка закрыта'), step.outcome === 'fail');
    case 'goto':
      write();
      return jump(step.target);
    case 'approval': {
      const [yes, no] = step.branches ?? [];
      Object.assign(values, stamp, yes ? { [`step.${step.id}.${DECISION.id}`]: choice.reject ? 'reject' : 'ok' } : {});
      write(choice.reject ? tr('Отказ') : tr('Подтверждено'));
      if (choice.reject && !no) return step.reject ? jump(step.reject) : close(closedText(), true);
      return enter(choice.reject ? no : yes);
    }
    case 'condition': {
      const b = step.branches.find((x) => x.id === choice.branch) ?? decide(step, values, w) ?? step.branches.at(-1)!;
      write(b.label);
      return enter(b);
    }
    case 'each':
      write(tr('Показано на примере одной строки'));
      return enter(step.branches[0]);
    case 'answer': {
      const b = step.branches.find((x) => x.id === choice.branch) ?? step.branches[0];
      const came = b === step.branches[0];
      next.values = { ...values, [`step.${step.id}.answered`]: came, ...(came ? {} : Object.fromEntries(step.save.map((x) => [`data.${x.field.id}`, null]))) };
      write(b?.label);
      return enter(b);
    }
    case 'parallel':
      write(tr('Веток: {n}', { n: branchesOf(step).length }));
      down();
      frames.push({ type: 'parallel', owner: step.id, branches: step.branches, b: 0 });
      return settle(next);
    default: {
      try {
        const done = compute(w, step, values, choice, state.log.some((l) => l.id === step.id));
        passed({ ...stamp, ...done.set });
        next.values = { ...values, ...stamp, ...done.set };
        if (done.row) {
          next.rows = { ...state.rows, [done.row.id]: { ...state.rows?.[done.row.id], ...done.row.data } };
          next.values = withRows(withChanges(world, next.rows), next.values);
        }
        // Код не выполняли, калькулятор считает только сервер: что получилось, неизвестно.
        if ((step.kind === 'code' || step.kind === 'calculator') && !done.set) for (const x of step.outputs) delete next.values[`data.${x.field.id}`];
        const b = branchesOf(step).find((x) => x.id === choice.branch) ?? branchesOf(step)[0];
        write([b?.label, done.note].filter(Boolean).join('. ') || undefined, done.output);
        if (b) return enter(b);
      } catch (e) {
        if (!(e instanceof ExprError)) throw e;
        const kept = new Set(formOf(step).map((f) => f.id));
        next.values = { ...values, ...Object.fromEntries(fieldsOfStep(step).filter((f) => !kept.has(f.id)).map((f) => [`data.${f.id}`, null])) };
        write(tr('Не получилось посчитать: {message}. Настоящая заявка здесь остановится', { message: e.message.replace(/\.$/, '') }), choice.code && 'log' in choice.code ? choice.code.log : undefined);
      }
      down();
      return settle(next);
    }
  }
}
