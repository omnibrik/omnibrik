// Сообщения другого сервиса: пути к значениям, чтение их в поля формы, условие «какие брать», подсказки. Один код на конструктор и сервер.
import { holds, isComputed, isEmpty, parseNumber, parseValue, type FieldDef, type FieldType, type Json, type Op, type RowData } from './fields.ts';
import { tr } from './i18n.ts';
import { currencyOf, digitsOf } from './money.ts';
import { CODE_WORDS, CONCEPTS, NUMBER_WORDS, ORDER_WORDS } from './hook-words.ts';
import type { FormField, HookRule, HookSign, HookStart, HookTake } from './process.ts';
import { looksLikePhone } from './phones.ts';
import { instant, zoned } from './zone.ts';

/** Сообщение, каким его видит процесс. Ключей доступа здесь нет: они отсеиваются при приёме. */
export interface HookMessage {
  body: Json;
  query: Record<string, Json>;
  /** Имена маленькими буквами. */
  headers: Record<string, string>;
  /** Имена заголовков, в которых пришли ключ или подпись. Самих значений нет. */
  hidden?: string[];
  /** Тело не разобралось: его начало как есть, без паролей и ключей. body тогда пустое. */
  raw?: string;
}

/** Тело не разобралось или пустое, и повтор этого не исправит. Сервис мог прислать всё в адресе: тогда решает настройка. */
export const isSpoiled = (m: HookMessage): boolean => m.raw !== undefined && !(m.raw === '' && Object.keys(m.query).length > 0);

// ——— Пути ———
//   customer.phone            значение внутри объекта
//   items.0.name              первый элемент списка
//   items.*.name              у каждого элемента списка
//   answers.[name=email].value  элемент списка, у которого name равно email
//   @query.source, @headers.x-topic, @body  то, что стояло в адресе, заголовок, всё тело целиком
// Точка, звёздочка и скобка внутри самого ключа записываются с обратной чертой: user\.name

type Seg = string | { any: true } | { by: string; is: string };
const plainKey = (s: string): string => s.replace(/\\(.)/g, '$1');
function cut(path: string): string[] {
  const out: string[] = [];
  let part = '';
  for (let i = 0; i < path.length; i++) {
    if (path[i] === '\\' && i + 1 < path.length) part += path[i] + path[++i];
    else if (path[i] === '.') { out.push(part); part = ''; } else part += path[i];
  }
  out.push(part);
  return out;
}
export function splitPath(path: string): Seg[] {
  return cut(path.trim()).map((s) => {
    if (s === '*') return { any: true };
    const pair = /^\[((?:\\.|[^\\=\]])+)=((?:\\.|[^\\\]])*)\]$/.exec(s);
    return pair ? { by: plainKey(pair[1]), is: plainKey(pair[2]) } : plainKey(s);
  });
}
export const keyPath = (key: string): string => key.replace(/[\\.*[\]=]/g, '\\$&');
const under = (path: string, next: string): string => (path ? `${path}.${next}` : next);

export const WHOLE = '@body';
const isPlain = (v: Json | undefined): v is { [key: string]: Json } => typeof v === 'object' && v !== null && !Array.isArray(v);
/** Больше стольких значений одного пути не берём: список на десять тысяч позиций в одно поле не положить. */
const MANY = 1000;

export interface HookFound {
  values: Json[];
  /** Это список: значений может быть несколько, и решать, что с ними делать, должен тот, кто читает. */
  many: boolean;
}
/** null: такого в сообщении нет. */
export function findPath(m: HookMessage, path: string): HookFound | null {
  let segs = splitPath(path);
  let from: Json = m.body;
  if (segs[0] === WHOLE) segs = segs.slice(1);
  else if (segs[0] === '@query') [from, segs] = [m.query, segs.slice(1)];
  else if (segs[0] === '@headers') [from, segs] = [m.headers, segs.slice(1).map((s) => (typeof s === 'string' ? s.toLowerCase() : s))];
  let many = false;
  const out: Json[] = [];
  const walk = (v: Json, at: number): void => {
    if (out.length >= MANY) return;
    if (at === segs.length) return void out.push(v);
    const s = segs[at];
    if (typeof s === 'string') {
      if (typeof v !== 'object' || v === null) return;
      if (Object.hasOwn(v, s)) walk((v as { [key: string]: Json })[s], at + 1);
      // Первый элемент списка, который сервис прислал сам по себе.
      else if (s === '0' && !Array.isArray(v)) walk(v, at + 1);
    } else if ('any' in s) {
      many = true;
      // Один элемент часть сервисов присылает сам по себе, без списка.
      for (const x of Array.isArray(v) ? v : [v]) walk(x, at + 1);
    } else if (Array.isArray(v)) {
      const hit = v.find((x) => isPlain(x) && Object.hasOwn(x, s.by) && String(x[s.by]) === s.is);
      if (hit !== undefined) walk(hit, at + 1);
    }
  };
  walk(from, 0);
  if (!out.length) return many ? { values: [], many } : null;
  if (!many && Array.isArray(out[0])) return { values: out[0].slice(0, MANY), many: true };
  return { values: many ? out.flatMap((x) => (Array.isArray(x) ? x : [x])).slice(0, MANY) : out, many };
}
/** Один элемент списка, по которому заводят несколько заявок или строк. */
export interface HookItem {
  /** Место в сообщении: items.2, а у списка в списке orders.0.items.2. Номера настоящие, пустые соседи их не сдвигают. */
  path: string;
  /** Только номера: «2» или «0.2». */
  at: string;
  value: Json;
}
/** Элементы списка по порядку, без пустых. У пути orders.*.items это товары каждого заказа по очереди. */
export function itemsAt(m: HookMessage, path: string): HookItem[] {
  const [keys, segs] = [cut(path.trim()), splitPath(path)];
  const head = segs[0] === WHOLE || segs[0] === '@query' || segs[0] === '@headers' ? 1 : 0;
  const out: HookItem[] = [];
  const add = (value: Json, trail: string[], at: string[]) => { if (!isEmpty(value) && out.length < MANY) out.push({ path: trail.join('.'), at: at.join('.'), value }); };
  const walk = (v: Json, i: number, trail: string[], at: string[]): void => {
    if (out.length >= MANY) return;
    if (i === segs.length) {
      if (Array.isArray(v)) v.forEach((x, k) => add(x, [...trail, String(k)], [...at, String(k)]));
      // Один элемент часть сервисов присылает сам по себе, без списка.
      else if (i && typeof segs[i - 1] !== 'string' && 'any' in (segs[i - 1] as object)) add(v, trail, at);
      else add(v, [...trail, '0'], [...at, '0']);
      return;
    }
    const s = segs[i];
    if (typeof s === 'string') {
      if (typeof v !== 'object' || v === null) return;
      if (Object.hasOwn(v, s)) walk((v as { [key: string]: Json })[s], i + 1, [...trail, keys[i]], at);
      else if (s === '0' && !Array.isArray(v)) walk(v, i + 1, [...trail, '0'], at);
    } else if ('any' in s) (Array.isArray(v) ? v : [v]).forEach((x, k) => walk(x, i + 1, [...trail, String(k)], [...at, String(k)]));
    else if (Array.isArray(v)) {
      const hit = v.find((x) => isPlain(x) && Object.hasOwn(x, s.by) && String(x[s.by]) === s.is);
      if (hit !== undefined) walk(hit, i + 1, [...trail, keys[i]], at);
    }
  };
  walk(segs[0] === '@query' ? m.query : segs[0] === '@headers' ? m.headers : m.body, head, segs[0] === WHOLE ? [] : keys.slice(0, head), []);
  return out;
}
/** Тот же путь, но для одного элемента списка list: items.*.id у третьего элемента это items.2.id. У списка в списке уточняется и внешний: orders.*.number становится номером того заказа, где лежит товар. */
export function inItem(path: string, list: string | undefined, item: Pick<HookItem, 'path'> | undefined): string {
  if (!list || !item) return path;
  const [want, real] = [cut(path), cut(item.path)];
  // После самого списка стоит звёздочка: его элемент.
  const at = [...(list.trim() === WHOLE ? [] : cut(list.trim())), '*'];
  let i = 0;
  while (i < want.length && i < real.length && want[i] === at[i]) i++;
  return [...real.slice(0, i), ...want.slice(i)].join('.');
}
/** Непустые значения по этому пути: показать человеку, что пришло. */
export const listAt = (m: HookMessage, path: string): Json[] => (findPath(m, path)?.values ?? []).filter((v) => !isEmpty(v));

// ——— Чтение одного значения ———

export const LIST_WAYS = ['first', 'last', 'join', 'count', 'sum'] as const;
export type ListWay = (typeof LIST_WAYS)[number];
export const READ_WAYS = ['minor', 'dmy', 'mdy', 'point', 'comma'] as const;
export type ReadWay = (typeof READ_WAYS)[number];

/** Число без валюты, пробелов и апострофов. */
const digitsIn = (v: string): string => v.trim().replace(/^[^\d+\-.,]+|[^\d.,]+$/g, '').replace(/^([+-])\s*[^\d.,]+/, '$1').replace(/[\s\u00a0\u202f']/g, '');
/** «1,299» и «1.299»: дробь это или тысячи, по самой записи не понять. Ответ: какой знак стоит. */
export const vagueNumber = (v: Json | undefined): '.' | ',' | null => (typeof v === 'string' ? ((/^[+-]?[1-9]\d{0,2}([.,])\d{3}$/.exec(digitsIn(v))?.[1] as '.' | ',' | undefined) ?? null) : null);
/** «1,234.56», «1 234,56 €» и «$99» это числа: у сервисов разделители свои. point: дробь отделяет точка, comma: запятая. Без них решает сама запись, а «1,299» считается дробью. */
export function readNumber(v: Json, how?: 'point' | 'comma'): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string') return null;
  let s = digitsIn(v);
  if (!/^[+-]?[\d.,]+$/.test(s)) return null;
  const [dot, comma] = [s.lastIndexOf('.'), s.lastIndexOf(',')];
  // Оба разделителя сразу: дробь отделяет последний.
  if (dot >= 0 && comma >= 0) s = dot > comma ? s.replaceAll(',', '') : s.replaceAll('.', '').replace(',', '.');
  else if (how) s = how === 'point' ? s.replaceAll(',', '') : s.replaceAll('.', '').replace(',', '.');
  else if (s.split(',').length > 2) s = s.replaceAll(',', '');
  else if (s.split('.').length > 2) s = s.replaceAll('.', '');
  return parseNumber(s);
}

const p2 = (n: number | string): string => String(n).padStart(2, '0');
const goodDay = (y: string, m: string, d: string): string | null => {
  const at = new Date(`${y}-${p2(m)}-${p2(d)}T00:00:00Z`);
  const iso = `${y}-${p2(m)}-${p2(d)}`;
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === iso ? iso : null;
};
const YEAR = 31_557_600_000;
/** День и, если он был, момент. Время без пояса считается временем компании. at: момент в UTC. */
export function readWhen(v: Json, zone: string, as?: ReadWay): { date: string; at: string | null } | null {
  const moment = (at: Date) => (Number.isNaN(at.getTime()) || Math.abs(at.getTime()) > 8000 * YEAR ? null : { date: zoned(at, zone).date, at: at.toISOString() });
  const s = typeof v === 'number' ? String(v) : typeof v === 'string' ? v.trim() : '';
  // Секунды, миллисекунды и микросекунды от начала 1970 года.
  if (/^\d{9,10}(\.\d+)?$/.test(s)) return moment(new Date(Number(s) * 1000));
  if (/^\d{12,13}$/.test(s)) return moment(new Date(Number(s)));
  if (/^\d{16}$/.test(s)) return moment(new Date(Number(s) / 1000));
  const local = (date: string | null, h: string | undefined, min: string | undefined, sec = '0', half = '') => {
    if (!date) return null;
    if (h === undefined) return { date, at: null };
    const hour = half ? (Number(h) % 12) + (/^p/i.test(half) ? 12 : 0) : Number(h);
    if (hour > 23 || Number(min) > 59 || Number(sec) > 60) return null;
    const at = instant(date, `${p2(hour)}:${p2(min!)}`, zone);
    return { date, at: new Date(at.getTime() + Number(sec) * 1000).toISOString() };
  };
  const iso = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T ]+(\d{1,2}):(\d{2})(?::(\d{2})(?:[.,]\d+)?)?\s*(Z|UTC|GMT|[+-]\d{2}(?::?\d{2})?)?)?$/i.exec(s);
  if (iso) {
    const [, y, m, d, h, min, sec = '00', off] = iso;
    const date = goodDay(y, m, d);
    if (!date || !off) return local(date, h, min, sec);
    const far = /^[+-]/.test(off) ? `${off.slice(0, 3)}:${off.slice(3).replace(':', '') || '00'}` : 'Z';
    const at = moment(new Date(`${date}T${p2(h)}:${min}:${sec}${far}`));
    // Полночь по Гринвичу это просто день: часть сервисов пишет так дату рождения и срок. Перевод в пояс компании сдвинул бы её.
    return at && far === 'Z' && Number(h) === 0 && min === '00' && sec === '00' ? { date, at: at.at } : at;
  }
  const day = /^(\d{1,2})([./-])(\d{1,2})\2(\d{4})(?:,?\s+(?:в\s+)?(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([ap]m)?)?$/i.exec(s);
  if (day) {
    const [, a, mark, b, y, h, min, sec, half] = day;
    const us = as === 'mdy' || (as !== 'dmy' && Number(b) > 12) || (as === undefined && mark === '/' && parseValue(DAY, `1/2/${y}`).ok && (parseValue(DAY, `1/2/${y}`) as { value: Json }).value === `${y}-01-02`);
    return local(us ? goodDay(y, a, b) : goodDay(y, b, a), h, min, sec, half);
  }
  if (/^\d{8}$/.test(s)) return local(goodDay(s.slice(0, 4), s.slice(4, 6), s.slice(6)), undefined, undefined);
  // «Thu, 31 Dec 2026 10:00:00 GMT» и «Dec 31, 2026»: без пояса это тоже время компании.
  if (!/[a-z]{3}/i.test(s) || !/\d{4}/.test(s)) return null;
  const at = new Date(s);
  if (Number.isNaN(at.getTime())) return null;
  if (/(GMT|UTC|Z|[+-]\d{2}:?\d{2})(\s*\(.*\))?$/i.test(s)) return moment(at);
  const date = `${String(at.getFullYear()).padStart(4, '0')}-${p2(at.getMonth() + 1)}-${p2(at.getDate())}`;
  return /\d:\d{2}/.test(s) ? local(date, String(at.getHours()), String(at.getMinutes()), String(at.getSeconds())) : { date, at: null };
}
const DAY: FieldDef = { id: '', name: '', type: 'date' };

const LIMIT = { text: 1000, long: 50_000 } as const;
/** Значение одного поля словами: списки через запятую, вложенное как есть. */
const words = (v: Json): string => (v === null ? '' : typeof v === 'boolean' ? (v ? tr('да') : tr('нет')) : typeof v === 'object' ? JSON.stringify(v) : String(v));

/** ready: чем поле заполнить, в том же виде, в каком его присылает форма: сумма строкой в основных единицах, числом в минимальных. */
export type HookValue = { ready?: Json; error?: string; /** Прочитано, но человеку стоит проверить, так ли. Самого значения здесь нет. */ warn?: string };
/** Число или сумма. «1,299» у суммы это тысяча двести девяносто девять: трёх знаков после запятой у денег не бывает. Кроме валют, где их как раз три. */
function amountOf(field: FieldDef, v: Json, as: ReadWay | undefined, known: RowData): { n: number | null; vague: boolean } {
  const mark = vagueNumber(v);
  const how = as === 'point' || as === 'comma' ? as : undefined;
  if (!mark || how) return { n: typeof v === 'boolean' ? null : readNumber(v, how), vague: false };
  const thousands = field.type === 'money' && (as === 'minor' || digitsOf(currencyOf(field, known)) !== 3);
  return { n: readNumber(v, thousands === (mark === ',') ? 'point' : 'comma'), vague: field.type !== 'money' };
}
const VAGUE = (): string => tr('после точки или запятой ровно три цифры, и число прочитано как дробь. Если это тысячи, выберите это в настройке');
function shaped(field: FieldDef, v: Json, as: ReadWay | undefined, zone: string, known: RowData): HookValue {
  if (isEmpty(v) || (typeof v === 'string' && !v.trim())) return {};
  let ready: Json = v;
  let warn: string | undefined;
  switch (field.type) {
    case 'text':
    case 'long':
    case 'secret': ready = words(v).slice(0, field.type === 'text' ? LIMIT.text : LIMIT.long); break;
    case 'number':
    case 'money': {
      const { n, vague } = amountOf(field, v, as, known);
      if (n === null) return { error: field.type === 'money' ? tr('Нужна сумма') : tr('Нужно число') };
      ready = field.type === 'money' ? (as === 'minor' ? Math.round(n) : String(n)) : as === 'minor' ? n / 100 : n;
      if (vague) warn = VAGUE();
      break;
    }
    case 'date':
    case 'datetime': {
      const when = readWhen(v, zone, as);
      if (!when) return { error: tr('Это не дата') };
      ready = field.type === 'date' ? when.date : (when.at ?? instant(when.date, '00:00', zone).toISOString());
      break;
    }
    case 'bool': ready = /^on$/i.test(String(v)) ? true : /^off$/i.test(String(v)) ? false : v; break;
    case 'multi': ready = v; break;
    default: if (typeof v === 'object') return { error: tr('Здесь нужно одно значение, а пришёл объект') }; ready = String(v);
  }
  const r = parseValue(field, ready, known);
  return r.ok ? (isEmpty(r.value) ? {} : { ready, ...(warn ? { warn } : {}) }) : { error: r.error };
}

/** Что взять из списка, если человек не выбрал: в текст через запятую, иначе первое. */
export const usualWay = (type: FieldType): ListWay => (type === 'text' || type === 'long' ? 'join' : 'first');
/** Одно значение для поля по его строке сопоставления. */
export function readTake(field: FieldDef, m: HookMessage, take: Pick<HookTake, 'path' | 'list' | 'as'>, zone: string, known: RowData = {}): HookValue {
  const found = findPath(m, take.path);
  if (!found) return {};
  const { values, many } = found;
  if (!many) return shaped(field, values[0], take.as, zone, known);
  if (take.list === 'count') return shaped(field, values.length, undefined, zone, known);
  if (take.list === 'sum') {
    const all = values.filter((v) => !isEmpty(v)).map((v) => amountOf(field, v, take.as, known));
    if (!all.length) return {};
    if (all.some((x) => x.n === null)) return { error: tr('Сложить нельзя: в списке не только числа') };
    const sum = shaped(field, Number(all.reduce((n, x) => n + x.n!, 0).toPrecision(15)), take.as, zone, known);
    return all.some((x) => x.vague) ? { ...sum, warn: VAGUE() } : sum;
  }
  if (field.type === 'multi' && !take.list) {
    // Вариант, которого в списке нет, не должен отменять остальные.
    const known2 = values.filter((v) => parseValue(field, [v]).ok);
    return known2.length ? { ready: known2, ...(known2.length < values.length ? { error: tr('Не всё из списка есть среди вариантов поля') } : {}) } : values.length ? { error: tr('Таких вариантов у поля нет') } : {};
  }
  const way = take.list ?? usualWay(field.type);
  if (way === 'join') return shaped(field, values.filter((v) => !isEmpty(v)).map(words).join(', '), take.as, zone, known);
  return shaped(field, (way === 'last' ? values.at(-1) : values[0]) ?? null, take.as, zone, known);
}

export interface HookNote { field: string; name: string; text: string; /** Значение взято, но его стоит проверить. */ soft?: true }
export interface HookRowsRead {
  /** id поля формы «Связь с базой». */
  field: string;
  baseId: string;
  key?: string;
  list: RowData[];
}
export interface HookReading {
  /** Значения формы, как их прислал бы человек. */
  data: RowData;
  rows: HookRowsRead[];
  /** Что прочитать не вышло: поле останется пустым, а человек узнает почему. */
  notes: HookNote[];
}
/** Валюта раньше суммы: от неё зависит, сколько у суммы знаков. */
const byCurrency = (a: FieldDef, b: FieldDef) => Number(b.type === 'currency') - Number(a.type === 'currency');
/** Порядок, в котором значения одного поля сложатся через пробел: имя и фамилия часто приходят отдельно. */
function readFields(fields: FieldDef[], takes: HookTake[], m: HookMessage, zone: string): { data: RowData; notes: HookNote[] } {
  const data: RowData = {};
  const notes: HookNote[] = [];
  const known: RowData = {};
  const lost = new Set<string>();
  for (const field of [...fields].sort(byCurrency)) {
    const mine = takes.filter((t) => t.field === field.id && !t.rows && t.path);
    if (!mine.length || isComputed(field)) continue;
    // Сумма без своей валюты стала бы суммой в основной. Лучше пусто, чем не те деньги.
    if (field.type === 'money' && field.currencyField && lost.has(field.currencyField)) {
      notes.push({ field: field.id, name: field.name, text: tr('Валюту этой суммы прочитать не удалось') });
      continue;
    }
    const got = mine.map((t) => readTake(field, m, t, zone, known));
    for (const x of got) if (x.error ?? x.warn) notes.push({ field: field.id, name: field.name, text: (x.error ?? x.warn)!, ...(x.error ? {} : { soft: true as const }) });
    if (field.type === 'currency' && got.some((x) => x.error)) lost.add(field.id);
    const ready = got.flatMap((x) => (x.ready === undefined ? [] : [x.ready]));
    if (!ready.length) continue;
    const value = ready.length > 1 && (field.type === 'text' || field.type === 'long') ? ready.join(field.type === 'long' ? '\n' : ' ').slice(0, LIMIT[field.type]) : ready[0];
    data[field.id] = value;
    const parsed = parseValue(field, value, known);
    if (parsed.ok && !isEmpty(parsed.value)) known[field.id] = parsed.value!;
  }
  return { data, notes };
}

export const MAX_ROWS = 200;
/** base: поля связанной базы. item: какому элементу списка each принадлежит эта заявка. */
export function readHook(form: FormField[], start: HookStart, m: HookMessage, env: { zone: string; base: (id: string) => FieldDef[] | undefined }, item?: HookItem): HookReading {
  const at = (path: string) => inItem(path, start.each, item);
  const takes = takesOf(form, start, m).map((t) => ({ ...t, path: at(t.path), ...(t.rows ? { rows: { ...t.rows, set: t.rows.set.map((s) => ({ ...s, path: at(s.path) })) } } : {}) }));
  const { data, notes } = readFields(form, takes, m, env.zone);
  const rows: HookRowsRead[] = [];
  for (const t of takes) {
    const field = form.find((f) => f.id === t.field);
    const base = field?.type === 'link' && field.linkBaseId ? env.base(field.linkBaseId) : undefined;
    if (!t.rows || !field || !base) continue;
    const list: RowData[] = [];
    const items = itemsAt(m, t.path);
    if (items.length > MAX_ROWS) notes.push({ field: field.id, name: field.name, text: tr('взяты первые {max} из {n}', { max: MAX_ROWS, n: items.length }) });
    for (const x of items.slice(0, MAX_ROWS)) {
      const read = readFields(base, t.rows.set.map((s) => ({ field: s.field, path: inItem(s.path, t.path, x), ...(s.list ? { list: s.list } : {}), ...(s.as ? { as: s.as } : {}) })), m, env.zone);
      if (Object.keys(read.data).length) list.push(read.data);
      for (const n of read.notes) notes.push({ field: field.id, name: `${field.name}: ${n.name}`, text: n.text, ...(n.soft ? { soft: n.soft } : {}) });
    }
    rows.push({ field: field.id, baseId: field.linkBaseId!, ...(t.rows.key ? { key: t.rows.key } : {}), list });
  }
  return { data, rows, notes };
}
const low = (s: string): string => s.trim().toLowerCase();
/** Что куда класть. Человек ничего не выбирал: ключи верхнего уровня совпадают с id или названиями полей. */
export function takesOf(form: FormField[], start: HookStart, m: HookMessage | null): HookTake[] {
  if (start.take?.length) return start.take;
  const body = m && isPlain(m.body) ? m.body : {};
  return form.flatMap((f): HookTake[] => {
    const key = Object.hasOwn(body, f.id) ? f.id : Object.keys(body).find((k) => low(k) === low(f.name));
    return key === undefined ? [] : [{ field: f.id, path: keyPath(key) }];
  });
}

// ——— Какие сообщения брать ———

/** Сервисы присылают одно и то же то числом, то текстом: «100», 100 и 100.0 здесь равны. */
export function sameKind(op: Op, got: Json | undefined, want: Json | undefined): boolean {
  const [a, b] = [got, want].map((v) => (typeof v === 'string' ? (parseNumber(v) ?? v) : v));
  if (typeof a === 'number' && typeof b === 'number') return holds(op, a, b);
  const text = (v: Json | undefined) => (typeof v === 'number' || typeof v === 'boolean' ? String(v) : v);
  return holds(op, Array.isArray(got) ? got : text(got), Array.isArray(want) ? want.map((v) => String(v)) : text(want));
}
const inWords = (v: Json): Json => (typeof v === 'object' && v !== null ? JSON.stringify(v) : v);
function fits(m: HookMessage, rule: HookRule, path: string): boolean {
  const found = findPath(m, path);
  const values = (found?.values ?? []).map(inWords);
  if (rule.op === 'empty') return !values.some((v) => !isEmpty(v));
  if (rule.op === 'filled') return values.some((v) => !isEmpty(v));
  const want = rule.op === 'in' && typeof rule.value === 'string' ? rule.value.split(/[;,]/).map((v) => v.trim()).filter(Boolean) : rule.value;
  /** Человек пишет «да», а сервис прислал true. */
  const near = (v: Json): Json | undefined => {
    if (typeof v !== 'boolean' || typeof want !== 'string') return want;
    const own = parseValue({ id: '', name: '', type: 'bool' }, want);
    return own.ok && typeof own.value === 'boolean' ? own.value : want;
  };
  if (rule.op === 'ne') return values.every((v) => sameKind('ne', v, near(v))) && (values.length > 0 || !isEmpty(want));
  // В списке хватает одного подходящего: «среди товаров есть доставка».
  return values.some((v) => sameKind(rule.op, v, near(v)));
}
/** Первое условие, под которое сообщение не подошло. null: подошло под все. */
export const misfit = (start: HookStart, m: HookMessage, item?: HookItem): HookRule | null => (start.accept ?? []).find((r) => !fits(m, r, inItem(r.path, start.each, item))) ?? null;

/** Номер сообщения для защиты от повторов. null: номера в нём нет. */
export function onceKey(start: HookStart, m: HookMessage, item?: HookItem): string | null {
  if (!start.once) return null;
  const path = inItem(start.once, start.each, item);
  const v = (findPath(m, path)?.values ?? []).filter((x) => !isEmpty(x) && typeof x !== 'object')[0];
  if (v === undefined) return null;
  // Номер лежит не в самом элементе, он один на всё сообщение или на весь заказ, а заявок по нему несколько: их различает место в списке.
  return item && path !== item.path && !path.startsWith(`${item.path}.`) ? `${v}#${item.at}` : String(v);
}

// ——— Что пришло: список для человека ———

export type LeafKind = 'text' | 'number' | 'bool' | 'phone' | 'email' | 'url' | 'date' | 'list' | 'rows' | 'empty';
export interface HookLeaf {
  path: string;
  /** Последнее имя в пути: «phone». У ответов вида { name, value } это сам вопрос. */
  name: string;
  /** Где лежит: «customer» или «items». */
  place: string;
  kind: LeafKind;
  /** Пример значения. Пусто, если показать его нельзя. */
  text: string;
  /** Сколько элементов в списке. */
  n?: number;
  /** Число записано так, что тысячи не отличить от дроби: 1,299. */
  vague?: '.' | ',';
  /** Значение закрыто: пароль, ключ или поле, которого этому человеку не видно. */
  shut?: true;
}
export const MAX_LEAVES = 300;
const SAMPLE = 200;
/** Такое не показывают никому: это ключи и коды, а не данные клиента. */
const SECRET_KEY = /(^|[^a-z])(pass(word|wd)?|secret|token|cv[vc]2?|pin|api[-_ ]?key|signature|sign|hmac|hash|authorization|credentials?|card[-_ ]?number|pan)([^a-z]|$)/i;
const apart = (s: string): string => s.replace(/([a-z\d])([A-Z])/g, '$1_$2');
export const secretKey = (name: string): boolean => SECRET_KEY.test(apart(name));
/** Имена, под которыми в списках ответов стоит сам вопрос и сам ответ. */
const ASK = ['name', 'key', 'label', 'title', 'question', 'id', 'code', 'slug', 'field'];
const TELL = /^(values?|answers?|text|email|phone(_number)?|number|url|date|boolean|choices?|content)$/i;

function kindOfValue(name: string, v: Json): LeafKind {
  if (isEmpty(v)) return 'empty';
  if (typeof v === 'boolean') return 'bool';
  const s = String(v).trim();
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) return 'email';
  if (/^https?:\/\/\S+$/i.test(s)) return 'url';
  const w = wordsIn(name);
  if (w.some((x) => CONCEPTS.phone.includes(x)) ? looksLikePhone(s, null, true) : typeof v === 'string' && looksLikePhone(s, null)) return 'phone';
  const when = w.some((x) => CONCEPTS.date.includes(x));
  if ((when || (typeof v === 'string' && /^\d{1,4}[-./]\d{1,2}[-./]\d{1,4}/.test(s))) && readWhen(v, 'UTC')) return 'date';
  return typeof v === 'number' || (readNumber(s) !== null && !/^0\d/.test(s) && !/[a-zа-я]/i.test(s)) ? 'number' : 'text';
}

/** Всё, что пришло, строками «путь, вид, пример». shut: пути, значения которых этому человеку закрыты. */
export function leavesOf(m: HookMessage, shut: (path: string) => boolean = () => false): HookLeaf[] {
  const out: HookLeaf[] = [];
  const add = (l: HookLeaf) => {
    if (out.length >= MAX_LEAVES || out.some((x) => x.path === l.path)) return;
    const { vague: _, ...bare } = l;
    out.push(secretKey(l.name) || shut(l.path) ? { ...bare, text: '', shut: true } : l);
  };
  const example = (v: Json): string => words(v).slice(0, SAMPLE);
  const walk = (v: Json, path: string, name: string, place: string, depth: number): void => {
    if (out.length >= MAX_LEAVES) return;
    if (Array.isArray(v)) {
      const items = v.filter((x) => !isEmpty(x));
      if (!items.length) return add({ path, name, place, kind: 'empty', text: '' });
      if (!items.some(isPlain)) return add({ path, name, place, kind: 'list', n: v.length, text: example(items.slice(0, 5).map(words).join(', ')) });
      const objects = items.filter(isPlain);
      const ask = ASK.find((k) => objects.every((x) => typeof x[k] === 'string' || typeof x[k] === 'number') && new Set(objects.map((x) => x[k])).size === objects.length && objects.every((x) => Object.keys(x).some((y) => y !== k && TELL.test(y))));
      if (ask) {
        // Вопросы и ответы: у каждого своё имя, поэтому человек увидит «email», а не «третий элемент».
        for (const x of objects) {
          const title = String(x[ask]);
          for (const [k, y] of Object.entries(x)) if (TELL.test(k) && k !== ask) walk(y, under(path, `[${keyPath(ask)}=${keyPath(title)}].${keyPath(k)}`), title, name || place, depth + 2);
        }
        return;
      }
      const self = path || WHOLE;
      add({ path: self, name, place, kind: 'rows', n: v.length, text: '' });
      if (depth > 8) return;
      const keys = new Map<string, Json>();
      for (const x of objects.slice(0, 20)) for (const [k, y] of Object.entries(x)) if (isEmpty(keys.get(k))) keys.set(k, y);
      for (const [k, y] of keys) walk(y, under(path, `*.${keyPath(k)}`), k, name || place, depth + 1);
      return;
    }
    if (isPlain(v)) {
      const list = Object.entries(v);
      if (!list.length) return path ? add({ path, name, place, kind: 'empty', text: '' }) : undefined;
      if (depth > 8) return add({ path, name, place, kind: 'text', text: example(v) });
      for (const [k, y] of list) walk(y, under(path, keyPath(k)), k, path ? (place ? `${place}.${name}` : name) : '', depth + 1);
      return;
    }
    const kind = kindOfValue(name, v);
    const vague = kind === 'number' ? vagueNumber(v) : null;
    add({ path: path || WHOLE, name, place, kind, text: example(v), ...(vague ? { vague } : {}) });
  };
  walk(m.body, '', '', '', 0);
  for (const [k, v] of Object.entries(m.query)) walk(v, `@query.${keyPath(k)}`, k, '@query', 1);
  for (const [k, v] of Object.entries(m.headers)) add({ path: `@headers.${keyPath(k)}`, name: k, place: '@headers', kind: kindOfValue(k, v), text: example(v) });
  return out;
}

// ——— Подсказки ———

type Concept = string;

const bare = (s: string): string => s.toLowerCase().replaceAll('ё', 'е').replace(/[^\p{L}\p{N}]/gu, '');
/** Слова имени: orderId это «order» и «id», а ещё «orderid» целиком. */
function wordsIn(name: string): string[] {
  const list = apart(name).split(/[^\p{L}\p{N}]+/u).map(bare).filter(Boolean);
  return [...new Set([bare(name), ...list, ...list.slice(1).map((x, i) => list[i] + x)])];
}
function conceptsOf(name: string): Concept[] {
  const w = wordsIn(name);
  const out = Object.keys(CONCEPTS).filter((c) => CONCEPTS[c].some((x) => w.includes(x)));
  // «Номер телефона» это телефон, а «first_name» это имя, а не название.
  const sure = out.find((c) => ['phone', 'email', 'first', 'last', 'currency'].includes(c));
  return sure ? [sure] : out;
}
const FITS: Partial<Record<FieldType, LeafKind[]>> = {
  phone: ['phone', 'number', 'empty'], email: ['email', 'empty'], url: ['url', 'text', 'empty'], number: ['number', 'rows', 'list', 'empty'], money: ['number', 'empty'],
  date: ['date', 'empty'], datetime: ['date', 'empty'], bool: ['bool', 'number', 'empty'], currency: ['text', 'empty'], text: ['text', 'number', 'phone', 'email', 'url', 'date', 'bool', 'list', 'empty'], long: ['text', 'number', 'phone', 'email', 'url', 'date', 'bool', 'list', 'empty'],
  list: ['text', 'number', 'bool', 'empty'], multi: ['list', 'text', 'empty'], secret: ['text', 'number', 'empty'],
};
export const fitsLeaf = (type: FieldType, leaf: HookLeaf): boolean => FITS[type]?.includes(leaf.kind) ?? false;
const wordIn = (name: string, list: string[]): boolean => wordsIn(name).some((w) => list.includes(w));
/** Имя того, внутри чего лежит значение: у order.customer.phone это customer. */
const nearOf = (leaf: HookLeaf): string => leaf.place.split('.').at(-1) ?? '';
/** Артикул, код или id товара, а не его название. */
const isCode = (leaf: HookLeaf): boolean => wordIn(leaf.name, CODE_WORDS) || conceptsOf(leaf.name).includes('number');

/** Насколько значение похоже на то, что нужно полю. 0: не похоже. */
function likeness(field: FormField, leaf: HookLeaf): number {
  if (!fitsLeaf(field.type, leaf)) return 0;
  const [mine, theirs, near] = [conceptsOf(field.name), conceptsOf(leaf.name), conceptsOf(nearOf(leaf))];
  let n = 0;
  if (bare(field.name) === bare(leaf.name) || bare(field.id) === bare(leaf.name)) n += 10;
  if (mine.some((c) => theirs.includes(c))) n += 6;
  // «Клиент» это customer.name, а не customer.id.
  else if (mine.includes('client') && theirs.includes('name') && (near.includes('client') || !leaf.place)) n += 6;
  else if (mine.includes('name') && theirs.includes('name')) n += 6;
  // В «Товары» нужны названия, а не артикулы. Поле «Артикул» сюда не относится: у него совпало само слово.
  if (mine.includes('product') && isCode(leaf) && !wordIn(field.name, CODE_WORDS)) n -= 2;
  if (['phone', 'email'].includes(field.type) && leaf.kind === field.type) n += 5;
  else if (field.type === 'currency' && theirs.includes('currency')) n += 6;
  if (mine.includes('product') && theirs.includes('name') && near.includes('product')) n += 6;
  if (!n) return 0;
  // Имя человека и название товара пишут одним словом name.
  if (theirs.includes('name') && !theirs.includes('product') && (mine.includes('name') || mine.includes('client')) && near.includes('product')) return 0;
  // Номер заказа это order.number, а не номер покупателя.
  if (mine.includes('number') && wordsIn(leaf.name).concat(wordsIn(leaf.place)).some((w) => ORDER_WORDS.includes(w))) n += 2;
  if (near.includes('client') && ['phone', 'email', 'name', 'client'].some((c) => mine.includes(c))) n += 2;
  if (leaf.place.startsWith('@')) n -= 4;
  if (leaf.kind === 'empty') n -= 2;
  return n - Math.min(3, leaf.place.split('.').filter(Boolean).length * 0.5);
}
const ENOUGH = 3;
/** Кому что подходит. Занятые поля не трогает, одно значение дважды не предлагает. */
export function suggestTakes(form: FormField[], leaves: HookLeaf[], taken: HookTake[] = []): HookTake[] {
  const used = new Set(taken.map((t) => t.path));
  const busy = new Set(taken.map((t) => t.field));
  const out: HookTake[] = [];
  // Имя и фамилия отдельно, а поле одно. Рядом лежит готовое полное имя: возьмём его.
  const first = leaves.find((l) => conceptsOf(l.name)[0] === 'first' && !used.has(l.path) && l.kind === 'text');
  const whole = first && leaves.some((l) => l.place === first.place && ['name', 'fullname'].includes(bare(l.name)) && l.kind === 'text');
  const who = form.find((f) => !busy.has(f.id) && f.type === 'text' && conceptsOf(f.name).some((c) => c === 'name' || c === 'client'));
  if (first && who && !whole) {
    const last = leaves.find((l) => l.place === first.place && conceptsOf(l.name)[0] === 'last' && l.kind === 'text');
    for (const l of last ? [first, last] : [first]) {
      out.push({ field: who.id, path: l.path });
      used.add(l.path);
    }
    busy.add(who.id);
  }
  const pairs = form.filter((f) => !busy.has(f.id)).flatMap((field) => leaves.filter((l) => !secretKey(l.name) || field.type === 'secret').map((leaf) => ({ field, leaf, n: likeness(field, leaf) }))).filter((x) => x.n >= ENOUGH).sort((a, b) => b.n - a.n);
  for (const { field, leaf } of pairs) {
    if (busy.has(field.id) || used.has(leaf.path)) continue;
    busy.add(field.id);
    used.add(leaf.path);
    out.push({ field: field.id, path: leaf.path, ...(leaf.kind === 'rows' ? { list: 'count' as const } : {}) });
  }
  return out;
}

/** Поля, которые стоит завести, если форма ещё пустая. id придумает тот, кто их добавит. */
export function suggestFields(leaves: HookLeaf[], id: () => string): { form: FormField[]; take: HookTake[] } {
  const form: FormField[] = [];
  const take: HookTake[] = [];
  const free = leaves.filter((l) => !secretKey(l.name) && l.kind !== 'empty' && !l.place.startsWith('@headers'));
  const find = (concept: Concept, kinds: LeafKind[], near?: Concept): HookLeaf | undefined => {
    const list = free.filter((l) => kinds.includes(l.kind) && conceptsOf(l.name).includes(concept) && !take.some((t) => t.path === l.path));
    const at = (l: HookLeaf) => conceptsOf(nearOf(l));
    return (near ? list.find((l) => at(l).includes(near)) : undefined) ?? list.find((l) => !l.path.includes('*') && !at(l).includes('product'));
  };
  /** Номер самого заказа: order.number. Голый id сверху сообщения это номер события, и он годится, только если другого нет. */
  const orderNo = (): HookLeaf | undefined => {
    const rank = (l: HookLeaf) => (wordIn(l.name, NUMBER_WORDS) ? 0 : 2) + (wordIn(l.name, ORDER_WORDS.filter((w) => w !== 'number' && w !== 'номер')) || wordIn(nearOf(l), ORDER_WORDS) ? 0 : 1);
    return free.filter((l) => ['number', 'text'].includes(l.kind) && !l.path.includes('*') && conceptsOf(l.name).every((c) => c === 'number') && conceptsOf(l.name).length > 0 && !conceptsOf(nearOf(l)).some((c) => ['client', 'product', 'address'].includes(c)))
      .sort((a, b) => rank(a) - rank(b))[0];
  };
  /** Названия товаров. Артикулы только если названий в сообщении нет. */
  const goods = (): HookLeaf | undefined => free.filter((l) => l.path.includes('*') && l.kind === 'text' && conceptsOf(l.name).some((c) => c === 'name' || c === 'product'))
    .sort((a, b) => Number(isCode(a)) - Number(isCode(b)))[0];
  const add = (name: string, type: FieldType, list: (HookLeaf | undefined)[], more: Partial<FormField> = {}): string | null => {
    const real = list.filter((l) => l !== undefined);
    if (!real.length) return null;
    const f: FormField = { id: id(), name, type, ...more };
    form.push(f);
    take.push(...real.map((l) => ({ field: f.id, path: l.path })));
    return f.id;
  };
  const [first, last] = [find('first', ['text']), find('last', ['text'])];
  add(tr('Имя'), 'text', first || last ? [first, last] : [find('name', ['text'], 'client') ?? find('client', ['text'])]);
  add(tr('Телефон'), 'phone', [find('phone', ['phone', 'number'], 'client') ?? free.find((l) => l.kind === 'phone' && !l.path.includes('*'))]);
  add(tr('Почта'), 'email', [find('email', ['email'], 'client') ?? free.find((l) => l.kind === 'email' && !l.path.includes('*'))]);
  add(tr('Номер заказа'), 'text', [orderNo()]);
  const amount = find('amount', ['number']);
  const currency = amount && add(tr('Валюта'), 'currency', [find('currency', ['text'])]);
  add(tr('Сумма'), 'money', [amount], currency ? { currencyField: currency } : {});
  add(tr('Товары'), 'long', [goods()]);
  // Город сервисы присылают отдельно от улицы, а без него по адресу не доехать.
  const street = find('address', ['text']);
  const city = street ? free.find((l) => l.place === street.place && l.kind === 'text' && conceptsOf(l.name)[0] === 'city' && !street.text.toLowerCase().includes(l.text.toLowerCase())) : find('city', ['text']);
  add(tr('Город'), 'text', [city]);
  add(tr('Адрес'), 'text', [street]);
  add(tr('Комментарий'), 'long', [find('comment', ['text'])]);
  return { form, take };
}
/** Поле нового вида по значению: сумма узнаётся по имени, остальное по самому значению. taken: названия, которые в форме уже есть. */
export function fieldFor(leaf: HookLeaf, taken: string[] = []): { name: string; type: FieldType } {
  const c = conceptsOf(leaf.name);
  const type: FieldType = leaf.kind === 'number' ? (c.includes('amount') ? 'money' : c.includes('number') ? 'text' : 'number') : leaf.kind === 'rows' ? 'number' : leaf.kind === 'list' || leaf.kind === 'empty' ? 'text'
    : leaf.kind === 'text' ? (c.includes('currency') ? 'currency' : leaf.text.length > 100 ? 'long' : 'text') : leaf.kind === 'date' ? (/:|T\d|^\d{10}/.test(leaf.text) ? 'datetime' : 'date') : leaf.kind;
  const names: Record<string, string> = { phone: tr('Телефон'), email: tr('Почта'), name: tr('Имя'), first: tr('Имя'), last: tr('Фамилия'), amount: tr('Сумма'), currency: tr('Валюта'), comment: tr('Комментарий'), address: tr('Адрес'), city: tr('Город'), status: tr('Статус'), quantity: tr('Количество') };
  // name у товара это его название, а не имя человека.
  const known = c.length !== 1 ? undefined : c[0] === 'name' && conceptsOf(nearOf(leaf)).includes('product') ? tr('Товар') : names[c[0]];
  // «Сумма» уже есть, а это shipping_total: его собственное имя скажет больше, чем «Сумма 2». У просто phone оно ничего не добавит.
  const telling = !['first', 'last', 'name'].includes(c[0]) && apart(leaf.name).trim().split(/[^\p{L}\p{N}]+/u).length > 1;
  return { name: known && !(telling && taken.includes(known)) ? known : leaf.name.replace(/[_-]+/g, ' ').trim().replace(/^./, (x) => x.toUpperCase()), type };
}
/** Как, судя по заголовкам, сервис доказывает, что это он. null: никак. */
export function suggestSign(hidden: string[]): Omit<HookSign & { way: 'hmac' }, 'secret'> | Omit<HookSign & { way: 'timed' }, 'secret'> | Omit<HookSign & { way: 'standard' }, 'secret'> | Omit<HookSign & { way: 'word' }, 'secret'> | null {
  if (hidden.includes('webhook-signature')) return { way: 'standard' };
  if (hidden.includes('stripe-signature')) return { way: 'timed', header: 'Stripe-Signature' };
  if (hidden.includes('x-slack-signature')) return { way: 'hmac', header: 'X-Slack-Signature', algo: 'sha256', time: 'X-Slack-Request-Timestamp', over: 'v0:{time}:{body}' };
  // Старый и новый вид подписи часто приходят вместе: берётся более стойкий.
  const signs = hidden.filter((h) => /(hmac|signature|sign)/.test(h));
  const header = signs.find((h) => h.includes('256')) ?? signs[0];
  if (header) return { way: 'hmac', header, algo: header.includes('512') ? 'sha512' : /sha-?1\b/.test(header) ? 'sha1' : 'sha256' };
  const word = hidden.find((h) => /(secret|token|key)/.test(h)) ?? hidden.find((h) => h === 'authorization');
  return word ? { way: 'word', in: 'header', name: word } : null;
}
/** Где искать номер, по которому узнаётся повтор: сначала номер самого сообщения, потом номер заказа. */
export function suggestOnce(leaves: HookLeaf[]): string | null {
  const head = leaves.find((l) => l.place === '@headers' && /^(webhook-id|x-[\w-]*(webhook|event|delivery|request|message)[\w-]*-?id|x-github-delivery|idempotency-key)$/.test(l.name));
  if (head) return head.path;
  const own = leaves.filter((l) => !l.path.includes('*') && !l.place.startsWith('@') && !l.shut && ['number', 'text'].includes(l.kind) && l.text.length > 0);
  const by = (test: RegExp, top = false) => own.find((l) => test.test(bare(l.name)) && (!top || !l.place));
  return (by(/^(eventid|messageid|webhookid|notificationid)$/) ?? by(/^(id|orderid|ordernumber|paymentid|transactionid|invoiceid|номерзаказа|номер)$/, true) ?? by(/^(orderid|ordernumber|paymentid|transactionid|invoiceid|номерзаказа)$/) ?? by(/^(id|number)$/))?.path ?? null;
}
