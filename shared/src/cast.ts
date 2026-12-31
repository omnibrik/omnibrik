// Как значение одного вида становится значением другого: в условиях, при записи в поле и в суммах шагов.
// Этим кодом пользуются и настоящая заявка, и пробный запуск, поэтому путь и числа у них одни и те же.
import { coinBeside, holds, isDyn, isEmpty, isGroup, isMasked, kindOf, parseNumber, SYSTEM_FIELDS, toHuman, type Condition, type FieldDef, type FieldType, type Filter, type Json, type RowData } from './fields.ts';
import { currencyOf, digitsOf, mainCurrency, rescale, toMajor, toMinor, unrounded } from './money.ts';
import type { Operand } from './process.ts';
import { instant, zoned } from './zone.ts';

/** Значение вместе с полем, из которого оно взято. data: соседние значения, по ним узнаётся валюта. */
export interface Found {
  value: Json | undefined;
  field?: FieldDef;
  data?: RowData;
}
export interface CastEnv {
  /** Сумма в другой валюте по основному набору курсов. Нет курса: ошибка. */
  exchange: (minor: number, from: string, to: string) => number;
  /** Часовой пояс компании. */
  timezone: string;
}

const kind = (f: FieldDef | undefined): FieldType | undefined => f && kindOf(f);
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const listed = (v: Json | undefined): Json[] => (Array.isArray(v) ? v : isEmpty(v) ? [] : [v as Json]);
/** Выбранные варианты словами. */
export const labelsOf = (t: Found): string[] => listed(t.value).map((id) => t.field?.options?.find((o) => o.id === id)?.label ?? String(id));

// ——— Условия ———

/** Правая часть условия в виде, в котором её можно сравнить с полем. Списки разных баз сравниваются по подписи. */
function align(t: Found, to: FieldDef | undefined, code: string | null, env: CastEnv): Json | undefined {
  const [from, want] = [kind(t.field), kind(to)];
  if (want === 'bool' && from === 'bool' && isEmpty(t.value)) return false;
  if (isEmpty(t.value)) return undefined;
  if (want === 'list' || want === 'multi') {
    const ids = (from === 'list' || from === 'multi' ? labelsOf(t) : listed(t.value).map(String)).map((l) => to?.options?.find((o) => same(o.label, l) || o.id === l)?.id ?? l);
    return ids.length === 1 ? ids[0] : ids;
  }
  if (from === 'money' && typeof t.value === 'number') {
    const own = currencyOf(t.field, t.data);
    const other = want === 'money' && own && code && own !== code;
    return other ? toMajor(env.exchange(t.value, own, code), code) : toMajor(t.value, own);
  }
  if (from === 'list' || from === 'multi') return labelsOf(t).join(', ');
  if (want === 'date' && from === 'datetime') return zoned(new Date(String(t.value)), env.timezone).date;
  if (want === 'datetime' && from === 'date') return instant(String(t.value), '00:00', env.timezone).toISOString();
  if (Array.isArray(t.value) && want !== 'link' && want !== 'file' && t.value.length === 1) return t.value[0];
  return t.value;
}
/** С чем сравнивать поле to. code: в какой валюте нужна сумма; суммы приходят в основных единицах. */
export function rightSide(c: Condition, to: FieldDef | undefined, code: string | null, look: (ref: string) => Found, env: CastEnv): { op: Condition['op']; value: Json | undefined } {
  if (!isDyn(c.value)) return { op: c.op, value: c.value };
  const value = align(look(c.value.ref), to, code, env);
  return { op: c.op === 'eq' && Array.isArray(value) && kind(to) === 'list' ? 'in' : c.op, value };
}
/** Подставляет в условие по базе значения, взятые по ссылкам. Результат понимает whereSql. fields: поля этой базы. */
export function bindSides(filter: Filter, fields: FieldDef[], look: (ref: string) => Found, env: CastEnv): Filter {
  return {
    match: filter.match,
    items: filter.items.map((x) => {
      if (isGroup(x)) return bindSides(x, fields, look, env);
      if (!isDyn(x.value)) return x;
      const f = SYSTEM_FIELDS.find((y) => y.id === x.field) ?? fields.find((y) => y.id === x.field);
      // Валюту выбрали рядом: база сравнит суммы в ней, поэтому и значение нужно в ней же.
      const coin = coinBeside(filter, x, f)?.value;
      const chosen = isDyn(coin) ? look(coin.ref).value : coin;
      const code = typeof chosen === 'string' && chosen ? chosen : currencyOf(f && { currency: f.currency });
      const { op, value } = rightSide(x, f, code, look, env);
      return { ...x, op, value: kind(f) === 'money' && typeof value === 'number' ? unrounded(value, f?.currency) : (value ?? null) };
    }),
  };
}
/** Верно ли условие. get находит левую часть, look правую. */
export function testFilter(filter: Filter, get: (field: string) => Found, look: (ref: string) => Found, env: CastEnv): boolean {
  if (!filter.items.length) return true;
  const check = (x: Condition | Filter): boolean => {
    if (isGroup(x)) return testFilter(x, get, look, env);
    const t = get(x.field);
    const own = currencyOf(t.field, t.data);
    const { op, value } = rightSide(x, t.field, own, look, env);
    if (kind(t.field) !== 'money') return holds(op, t.value, value, env.timezone);
    // Суммы сравниваются в основных единицах: у разных валют разное число знаков.
    if (typeof t.value !== 'number') return holds(op, t.value, value);
    if (isDyn(x.value) || typeof value !== 'number') return holds(op, toMajor(t.value, own), value);
    // Порог в 100 000 $ это не 100 000 любых денег.
    const code = coinBeside(filter, x, t.field) ? own : currencyOf({ currency: t.field?.currency });
    const minor = own && code && own !== code ? env.exchange(t.value, own, code) : t.value;
    return holds(op, toMajor(minor, code ?? own), toMajor(value, t.field?.currency));
  };
  return filter.match === 'all' ? filter.items.every(check) : filter.items.some(check);
}

// ——— Запись в поле ———

/** Значение нужно записать словами: имена людей и строк знает только тот, кто спросил. */
export const WORDS = Symbol('words');
const isText = (k: FieldType) => k === 'text' || k === 'long';
/**
 * Приводит непустое значение к виду поля to. dest: соседние значения назначения, по ним узнаётся его валюта.
 * Вид самого значения дальше проверяет parseValue. moved: сумму пересчитали по курсу.
 */
export function recast(t: Found, to: FieldDef, dest: RowData, env: CastEnv, moved?: (before: number, own: string, after: number, code: string) => void): Json | typeof WORDS {
  const from = kind(t.field);
  const v = t.value as Json;
  if (to.type === 'money' && typeof v === 'number') {
    const code = currencyOf(to, dest);
    if (from !== 'money') return toMinor(v, code);
    const own = currencyOf(t.field, t.data);
    if (!own || !code || own === code) return rescale(v, own, code);
    const after = env.exchange(v, own, code);
    moved?.(v, own, after, code);
    return after;
  }
  if (from === 'money' && !isText(to.type)) return toHuman(t.field, v, t.data);
  if (from === 'list' || from === 'multi') return to.type === 'multi' ? labelsOf(t) : labelsOf(t).join(', ');
  if (from === 'datetime' && to.type === 'date') return zoned(new Date(String(v)), env.timezone).date;
  if (from === 'date' && to.type === 'datetime') return instant(String(v), '00:00', env.timezone).toISOString();
  if (t.field && ((isText(to.type) && !to.pick) || (to.type === 'secret' && !isMasked(t.field)))) return WORDS;
  return (to.type === 'user' || to.type === 'team') && Array.isArray(v) ? v[0] : v;
}

/**
 * Постоянная сумма с точностью той валюты, в которой её запишут: меняется запись, а не деньги.
 * near: что задано рядом. Если и валюту там выбрали постоянную, публикация записала сумму уже в ней, иначе в валюте самого поля.
 */
export function constantMinor(value: number, to: FieldDef, dest: RowData, near?: (fieldId: string) => Operand | undefined): number {
  const coin = to.currencyField ? near?.(to.currencyField) : undefined;
  const written = coin && 'value' in coin ? currencyOf(to, { [to.currencyField!]: coin.value }) : currencyOf({ currency: to.currency });
  return rescale(value, written, currencyOf(to, dest));
}

/**
 * Для конструктора: у постоянной суммы сменили валюту. После публикации сумма хранится с точностью прежней, поэтому снова становится
 * обычной записью: 10,50 $ это 10,50 и в иенах, а не 1050.
 */
export function inWords<T extends Operand | null | undefined>(o: T, from: string | null | undefined): T | { value: string } {
  return o && 'value' in o && typeof o.value === 'number' ? { value: toMajor(o.value, from).toFixed(digitsOf(from)).replace(/\.0+$/, '') } : o;
}

// ——— Суммы шагов ———

/**
 * Сумма шага вместе с её валютой. null: это не число.
 * code: какую валюту выбрали, null: никакую. fallback: валюта суммы, о которой ничего не сказано.
 * loose: валюту выбирают в самой заявке. Постоянную сумму публикация записывает с точностью её валюты, а в этом случае с точностью основной.
 */
export function amountOf(o: Operand, t: Found, code: string | null, fallback: string | null, loose: boolean): { amount: number; currency: string | null } | null {
  const ready = (amount: number, currency: string | null) => (Number.isSafeInteger(amount) ? { amount, currency } : null);
  const currency = code ?? fallback;
  if ('value' in o) return ready(typeof o.value === 'number' ? rescale(o.value, loose ? mainCurrency() : currency, currency) : toMinor(parseNumber(String(o.value)) ?? NaN, currency), currency);
  if (kind(t.field) === 'money' && typeof t.value === 'number') {
    const own = currencyOf(t.field, t.data);
    return ready(code && code !== own ? rescale(t.value, own, code) : t.value, code ?? own);
  }
  return ready(toMinor(typeof t.value === 'number' ? t.value : (parseNumber(String(t.value)) ?? NaN), currency), currency);
}
/** Итоговый курс вместе с наценкой. */
export const withMarkup = (rate: number, markup: number): number => Number((rate * (1 + (markup || 0) / 100)).toPrecision(15));
