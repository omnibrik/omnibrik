// Язык интерфейса. В коде тексты русские, переводы лежат в src/lang/<язык>.json: { "русский текст": "перевод" }.
// Новый язык: строка в LANGS и ещё один такой файл.

import { habits } from './habits.ts';

export type Lang = 'ru' | 'en';
interface LangInfo {
  name: string;
  locale: string;
  /** Какую из форм слова брать для каждого вида числа. */
  forms: Partial<Record<Intl.LDMLPluralRule, number>>;
  /** Перевод закончен, язык можно выбирать. */
  ready: boolean;
}
export const LANGS: Record<Lang, LangInfo> = {
  // без перевода: язык называют на нём самом
  ru: { name: 'Русский', locale: 'ru-RU', forms: { one: 0, few: 1, many: 2, other: 1 }, ready: true },
  en: { name: 'English', locale: 'en-GB', forms: { one: 0, other: 1 }, ready: true },
};
export const isLang = (x: unknown): x is Lang => typeof x === 'string' && Object.hasOwn(LANGS, x);

/** Подстановка тоже бывает фразой: у «Шаг {name} остановлен: {reason}» причина переводится вместе с остальным. */
export type Params = Record<string, string | number | Phrase>;
/** Текст, язык которого станет известен позже: одно уведомление читают люди с разными языками. */
export interface Phrase {
  text: string;
  params?: Params;
  /** Вместо текста дата: dateText. */
  at?: string;
  format?: Intl.DateTimeFormatOptions;
}

const dicts = new Map<Lang, Map<string, string>>();
export function addWords(lang: Lang, words: Record<string, string>): void {
  const dict = dicts.get(lang) ?? new Map<string, string>();
  for (const [from, to] of Object.entries(words)) if (to) dict.set(from, to);
  dicts.set(lang, dict);
}

let current: () => Lang = () => 'ru';
/** Кто знает текущий язык: в браузере страница, на сервере запрос. */
export const langFrom = (fn: () => Lang): void => {
  current = fn;
};
export const lang = (): Lang => current();
/** Вид дат на английском выбирает компания. iso: год первым и сутки по 24 часа, а слова и числа обычные английские. */
const ENGLISH = { gb: 'en-GB', us: 'en-US', iso: 'en-CA-u-hc-h23' };
export const localeOf = (l: Lang): string => (l === 'en' ? ENGLISH[habits().dates] : LANGS[l].locale);
/** Для toLocaleString, Intl и сортировки. */
export const locale = (): string => localeOf(current());

const rules = new Map<Lang, Intl.PluralRules>();
function form(l: Lang, n: number, forms: string[]): string {
  let r = rules.get(l);
  if (!r) rules.set(l, (r = new Intl.PluralRules(LANGS[l].locale)));
  return forms[LANGS[l].forms[r.select(Math.abs(n))] ?? 0] ?? forms[forms.length - 1];
}

/** Номера, годы и коды печатаются как есть: «заявка № 1234», а не «№ 1 234». */
const PLAIN = /^(no|year|code|status|version|port|line|id)\d*$|No$/;
/** Перевод на указанный язык. */
export function trIn(l: Lang, text: string, params: Params = {}): string {
  const found = dicts.get(l)?.get(text);
  // Перевода нет: показываем русский текст с русскими правилами для чисел, а не пустое место.
  const rule = found === undefined ? 'ru' : l;
  return (found ?? text.replace(/⟨[^⟩]*⟩$/, '')).replace(/\{(\w+)(?:\|([^{}]*))?\}/g, (whole, name: string, forms?: string) => {
    if (!Object.hasOwn(params, name)) return whole;
    const x = params[name];
    // Сюда попадает и то, что прислали вместо названия: пустота или чужой объект не должны уронить текст отказа.
    const v = typeof x !== 'object' ? x : x && (typeof x.text === 'string' || x.at) ? told(x, l) : JSON.stringify(x);
    if (forms !== undefined) return form(rule, Number(v), forms.split('|'));
    return typeof v === 'number' && !PLAIN.test(name) ? v.toLocaleString(localeOf(l)) : String(v);
  });
}

/**
 * Любой текст для людей: tr('Выдано {n} {n|строка|строки|строк}', { n }).
 * Одинаковые русские тексты с разным смыслом различает пометка в конце, её не видно: tr('Готово⟨кнопка⟩').
 */
export function tr(text: string, params?: Params): string {
  const make = params ? undefined : late.get(text);
  if (make) return make();
  const out = trIn(current(), text, params);
  return remember(out, { text, params: params && nested(params) });
}
/** Дата словами: «декабрь 2026», «5 мая, 14:30». Во фразе, сохранённой на потом, каждый увидит её на своём языке. */
export function dateText(date: string | Date, format: Intl.DateTimeFormatOptions): string {
  const p: Phrase = { text: '', at: new Date(date).toISOString(), format };
  return remember(told(p), p);
}

// То, что ложится в историю заявки, потом читают люди с разными языками. Чтобы не собирать каждую такую фразу дважды,
// tr помнит последние свои ответы, а recall по готовому тексту отдаёт фразу, из которой он вышел.
const recent = Array.from<unknown, (Phrase & { out: string }) | null>({ length: 64 }, () => null);
let next = 0;
function remember(out: string, p: Phrase): string {
  recent[next++ % recent.length] = { ...p, out };
  return out;
}
/** Звать сразу после tr. Не нашлось: вернётся сам текст. */
export function recall(out: string): Phrase | string {
  const found = recent.findLast((x) => x?.out === out);
  if (!found) return out;
  const { out: _, ...phrase } = found;
  return phrase;
}
/** Одно слово может оказаться чужим названием, поэтому внутри фразы разбираются только подстановки из нескольких слов. */
const nested = (params: Params): Params => Object.fromEntries(Object.entries(params).map(([k, v]) => [k, typeof v === 'string' && /\s/.test(v) ? recall(v) : v]));
/**
 * Фраза с кусками, которые не строка: цветная роль, ссылка, жирное число.
 * trParts('{who} получает {n} {n|строку|строки|строк}', { who: { text: 'Менеджер', color: 'blue' } }, { n: 2 })
 */
export function trParts<T>(text: string, parts: Record<string, T>, params: Params = {}): (string | T)[] {
  const ids = Object.keys(parts);
  const marked = Object.fromEntries(ids.map((id, i) => [id, `\u0001${i}\u0001`]));
  return tr(text, { ...params, ...marked }).split('\u0001').map((s, i) => (i % 2 ? parts[ids[Number(s)]] : s)).filter((x) => x !== '');
}
/** «Анна, Борис и Вера» по правилам языка. */
export const listAnd = (items: string[]): string => new Intl.ListFormat(locale(), { type: 'conjunction' }).format(items);
export const listOr = (items: string[]): string => new Intl.ListFormat(locale(), { type: 'disjunction' }).format(items);
/**
 * Текст с подстановками, который собирают один раз при запуске, а показывают на разных языках: описание поля в схеме.
 * .describe(later(() => tr('Тип. {list}', { list }))) отдаёт русский текст, а tr от него соберёт перевод заново.
 */
const late = new Map<string, () => string>();
export function later(make: () => string): string {
  const text = under('ru', make);
  late.set(text, make);
  return text;
}
/** Выполнить сразу, без ожиданий, на другом языке. */
export function under<T>(l: Lang, fn: () => T): T {
  const now = current;
  current = () => l;
  try {
    return fn();
  } finally {
    current = now;
  }
}
/** Один и тот же текст на всех языках, первым тот, на котором читают. Для поиска: слова помнят и на том языке, которого нет на экране. */
export const inEvery = (read: () => string): string[] => [...new Set([current(), ...(Object.keys(LANGS) as Lang[])].map((l) => under(l, read)))];
/** Название в кавычках того языка, на котором читают. */
export const quoted = (name: string): string => tr('«{name}»', { name });
/** Для уведомлений: notify(db, ids, phrase('Заявка «{title}» просрочена', { title })). */
export const phrase = (text: string, params?: Params): Phrase => (params ? { text, params } : { text });
export const told = (p: Phrase | string, l: Lang = current()): string =>
  typeof p === 'string' ? p : p.at ? new Date(p.at).toLocaleString(localeOf(l), p.format).replace(/ г\.$/, '') : trIn(l, p.text, p.params);
/**
 * Постоянный список, который переводится сам в момент чтения: const TYPES = live({ text: 'Текст' }), TYPES.text по-английски даст 'Text'.
 * Объект остаётся тем же, только русские строки в нём становятся вычисляемыми. Для phrase не годится: там нужен исходный текст, берите mark.
 */
export function live<T>(value: T): T {
  if (typeof value !== 'object' || value === null) return value;
  if (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype) return value;
  for (const [key, x] of Object.entries(value)) {
    if (typeof x !== 'string') live(x);
    else if (/[а-яё«»№]/i.test(x)) Object.defineProperty(value, key, { get: () => tr(x), enumerable: true, configurable: true });
  }
  return value;
}
/** Отмечает текст в постоянном списке. Сам список остаётся русским, а там, где его показывают, пишут tr(x.name). */
export const mark = (text: string): string => text;
