import { exprIn } from './expr.ts';
import { lang, trIn, type Lang } from './i18n.ts';

const RUSSIAN = /[а-яё«»№]/i;
/** Слова формулы и тексты в кавычках внутри неё. */
const formula = (text: string, l: Lang): string => (l === 'ru' ? text : exprIn(text, l).replace(/"([^"]*)"/g, (_, x: string) => `"${RUSSIAN.test(x) ? trIn(l, x) : x}"`));
/**
 * Готовый документ на другом языке: шаблон, начальное наполнение, пример запроса. Переводит все строки и русские ключи,
 * формулы в поле expr пишет словами этого языка. Чего нет в словаре, остаётся как было.
 */
export function trDeep<T>(value: T, l: Lang = lang()): T {
  const walk = (x: unknown, key: string): unknown => {
    if (typeof x === 'string') return !RUSSIAN.test(x) ? x : key === 'expr' ? formula(x, l) : trIn(l, x);
    if (Array.isArray(x)) return x.map((y) => walk(y, key));
    if (typeof x !== 'object' || x === null || Object.getPrototypeOf(x) !== Object.prototype) return x;
    return Object.fromEntries(Object.entries(x).map(([k, y]) => [RUSSIAN.test(k) ? trIn(l, k) : k, walk(y, k)]));
  };
  return walk(value, '') as T;
}
