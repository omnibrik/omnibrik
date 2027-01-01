// Формулы без eval: разбор и расчёт выражений вида
//   если({data.sum} > 100000; {data.sum} * 1%; 500)
// Аргументы разделяются точкой с запятой, дробная часть пишется через точку или запятую.
import type { Json } from './fields.ts';
import { lang, type Lang, live, locale, recall, tr } from './i18n.ts';
import { formatMoney, mainCurrency, toMinor } from './money.ts';
import { instant, zoned } from './zone.ts';

export class ExprError extends Error {
  /** До перевода, для истории заявки. */
  phrase = recall(this.message);
}

type Value = number | string | boolean | null;
type Node =
  | { t: 'value'; v: Value }
  | { t: 'ref'; ref: string }
  | { t: 'unary'; op: string; a: Node }
  | { t: 'binary'; op: string; a: Node; b: Node }
  | { t: 'call'; name: string; args: Node[] };

interface Token {
  k: 'num' | 'str' | 'ref' | 'name' | 'op' | 'end';
  s: string;
  at: number;
}

/** Второе имя каждого слова формулы. Работают оба на любом языке, внутри остаётся русское. */
const ENGLISH: Record<string, string> = {
  если: 'if', округлить: 'round', мин: 'min', макс: 'max', сумма: 'sum', модуль: 'abs', дней: 'days', плюсдней: 'adddays', плюсмесяцев: 'addmonths', конецмесяца: 'monthend', деньги: 'money', месяц: 'month', когда: 'when', датавремя: 'datetime', ближайший: 'nextday', сегодня: 'today', пусто: 'empty',
  курс: 'rate', конвертация: 'convert', текст: 'text', и: 'and', или: 'or', не: 'not', да: 'yes', нет: 'no',
};
// без перевода: это слова самих формул
const RUSSIAN = new Map([...Object.entries(ENGLISH).map(([ru, en]) => [en, ru] as const), ['true', 'да'], ['false', 'нет']]);
/** Как слово формулы пишут на языке читающего. */
export const wordOf = (name: string, l: Lang = lang()): string => (l === 'ru' ? name : (ENGLISH[name] ?? name));
/** Та же формула словами другого языка: для готовых шаблонов, подписей на схеме и чтения чужой формулы. Слова своего языка остаются как написаны. */
export const exprIn = (text: string, l: Lang = lang()): string =>
  text.replace(/"[^"]*"|«[^»]*»|\{[^{}]*\}|[a-zа-яё_][a-zа-яё_0-9]*/gi, (w) => {
    if (/^["«{]/.test(w)) return w;
    const small = w.toLowerCase();
    const word = wordOf(RUSSIAN.get(small) ?? small, l);
    return word === small ? w : word;
  });

const OPERATORS = ['<=', '>=', '<>', '!=', '+', '-', '*', '/', '%', '^', '=', '<', '>', '(', ')', ';'];

function tokenize(text: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < text.length) {
    const rest = text.slice(i);
    const space = /^\s+/.exec(rest);
    if (space) {
      i += space[0].length;
      continue;
    }
    const num = /^\d+(?:[.,]\d+)?/.exec(rest);
    const name = /^[a-zа-яё_][a-zа-яё_0-9]*/i.exec(rest);
    const str = /^"([^"]*)"|^«([^»]*)»|^“([^”]*)”/.exec(rest);
    const ref = /^\{([^{}]+)\}/.exec(rest);
    const op = OPERATORS.find((o) => rest.startsWith(o));
    if (num) out.push({ k: 'num', s: num[0].replace(',', '.'), at: i });
    else if (str) out.push({ k: 'str', s: str[1] ?? str[2] ?? str[3], at: i });
    else if (ref) out.push({ k: 'ref', s: ref[1].trim(), at: i });
    else if (name) out.push({ k: 'name', s: RUSSIAN.get(name[0].toLowerCase()) ?? name[0].toLowerCase(), at: i });
    else if (op) out.push({ k: 'op', s: op, at: i });
    else throw new ExprError(tr('Непонятный символ «{sign}»', { sign: rest[0] }));
    i += (num ?? str ?? ref ?? name)?.[0].length ?? op!.length;
  }
  out.push({ k: 'end', s: '', at: text.length });
  return out;
}

// Map, а не объект: у объекта есть встроенные имена вроде constructor.
const POWER = new Map(Object.entries({ или: 1, и: 2, '=': 3, '<>': 3, '!=': 3, '<': 4, '<=': 4, '>': 4, '>=': 4, '+': 5, '-': 5, '*': 6, '/': 6, '^': 7 }));

export function parseExpr(text: string): Node {
  const tokens = tokenize(text);
  let p = 0;
  const peek = () => tokens[p];
  const take = () => tokens[p++];
  const expect = (s: string) => {
    if (peek().s !== s || peek().k !== 'op') throw new ExprError(peek().k === 'end' ? tr('Не хватает «{sign}» в конце', { sign: s }) : tr('Вместо «{got}» ожидалось «{sign}»', { got: wordOf(peek().s), sign: s }));
    p++;
  };

  const primary = (): Node => {
    const t = take();
    if (t.k === 'num') return { t: 'value', v: Number(t.s) };
    if (t.k === 'str') return { t: 'value', v: t.s };
    if (t.k === 'ref') return { t: 'ref', ref: t.s };
    if (t.k === 'op' && t.s === '(') {
      const inner = binary(0);
      expect(')');
      return inner;
    }
    if (t.k === 'op' && t.s === '-') return { t: 'unary', op: '-', a: postfix() };
    if (t.k === 'name') {
      if (t.s === 'не') return { t: 'unary', op: 'не', a: binary(3) }; // без перевода: слово формулы
      if (t.s === 'да') return { t: 'value', v: true };
      if (t.s === 'нет') return { t: 'value', v: false };
      if (peek().s !== '(' || peek().k !== 'op') throw new ExprError(tr('Непонятное слово «{word}». Поля пишутся в фигурных скобках, текст в кавычках', { word: wordOf(t.s) }));
      if (!Object.hasOwn(FUNCTIONS, t.s)) throw new ExprError(tr('Нет функции «{word}»', { word: t.s }));
      p++;
      const args: Node[] = [];
      if (peek().s !== ')') {
        args.push(binary(0));
        while (peek().k === 'op' && peek().s === ';') {
          p++;
          args.push(binary(0));
        }
      }
      expect(')');
      return { t: 'call', name: t.s, args };
    }
    throw new ExprError(t.k === 'end' ? tr('Формула не закончена') : tr('Лишнее «{word}»', { word: wordOf(t.s) }));
  };
  const postfix = (): Node => {
    let node = primary();
    while (peek().k === 'op' && peek().s === '%') {
      p++;
      node = { t: 'binary', op: '/', a: node, b: { t: 'value', v: 100 } };
    }
    return node;
  };
  const binary = (min: number): Node => {
    let a = postfix();
    for (;;) {
      const t = peek();
      const power = t.k === 'op' || t.k === 'name' ? POWER.get(t.s) : undefined;
      if (power === undefined || power <= min) return a;
      p++;
      a = { t: 'binary', op: t.s, a, b: binary(power) };
    }
  };

  const root = binary(0);
  if (peek().k !== 'end') throw new ExprError(tr('Лишнее «{word}»', { word: wordOf(peek().s) }));
  return root;
}

const num = (v: Value): number => {
  if (typeof v === 'number') return v;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v === null || v === '') return 0;
  const n = Number(v.replace(/[\s\u00a0]/g, '').replace(',', '.'));
  if (Number.isNaN(n)) throw new ExprError(tr('«{value}» не число', { value: v }));
  return n;
};
const truthy = (v: Value) => v === true || (typeof v === 'number' && v !== 0) || (typeof v === 'string' && v !== '');
const equal = (a: Value, b: Value) =>
  typeof a === 'string' && typeof b === 'string' ? a.trim().toLowerCase() === b.trim().toLowerCase() : (a ?? '') === (b ?? '');
/** Дата со временем хранится по UTC, а день у неё тот, что на часах компании. */
const dateOf = (v: Value, env: ExprEnv): Value => {
  const at = typeof v === 'string' && env.timezone && /^\d{4}-\d\d-\d\dT.*Z$/.test(v) ? new Date(v) : null;
  return at && !Number.isNaN(at.getTime()) ? zoned(at, env.timezone!).date : v;
};
const day = (v: Value) => {
  const t = Date.parse(String(v).slice(0, 10));
  if (Number.isNaN(t)) throw new ExprError(tr('«{value}» не дата', { value: String(v) }));
  return t / 86_400_000;
};

/** Дата через столько дней или месяцев. 31 января плюс месяц: последний день февраля. */
function shiftDate(v: Value, days: number, months: number): Value {
  if (v === null || v === '') return null;
  const d = new Date(day(v) * 86_400_000);
  const date = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  d.setUTCDate(Math.min(date, new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()) + days);
  if (Number.isNaN(d.getTime()) || d.getUTCFullYear() > 9999) throw new ExprError(tr('Дата получилась слишком далёкой'));
  return d.toISOString().slice(0, 10);
}

/** Время на часах компании: «19:00» из текста или из даты со временем. Времени нет: null. */
function clock(v: Value, env: ExprEnv): string | null {
  const text = String(v ?? '').trim();
  const typed = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(text);
  if (typed) return `${typed[1].padStart(2, '0')}:${typed[2]}`;
  const at = /^\d{4}-\d\d-\d\dT/.test(text) ? new Date(text) : null;
  if (!at || Number.isNaN(at.getTime())) return null;
  const { minutes } = zoned(at, env.timezone ?? 'UTC');
  return [minutes / 60, minutes % 60].map((x) => String(Math.floor(x)).padStart(2, '0')).join(':');
}
/** Дата и время вместе, по часам компании: занятие в 19:00 остаётся в 19:00 и после перевода часов. */
function atTime(date: Value, time: Value, env: ExprEnv): Value {
  if (date === null || date === '' || time === null || time === '') return null;
  const at = clock(time, env);
  if (at === null) throw new ExprError(tr('«{value}» не время, напишите его так: 19:00', { value: String(time) }));
  return instant(new Date(day(date) * 86_400_000).toISOString().slice(0, 10), at, env.timezone ?? 'UTC').toISOString();
}
/** Дни недели узнаются по первым двум буквам: «Вт», «вторник», «Tue». */
const WEEK: Record<string, number> = { пн: 1, по: 1, вт: 2, ср: 3, чт: 4, че: 4, пт: 5, пя: 5, сб: 6, су: 6, вс: 0, во: 0, mo: 1, tu: 2, we: 3, th: 4, fr: 5, sa: 6, su: 0 }; // без перевода: слова формул
/** Дни не названы: через неделю. */
function nextDay(date: Value, days: Value): Value {
  if (date === null || date === '') return null;
  const words = String(days ?? '').toLowerCase().split(/[^a-zа-яё]+/).filter(Boolean);
  const wanted = words.map((w) => WEEK[w.slice(0, 2)]);
  if (wanted.includes(undefined as never)) throw new ExprError(tr('Не понял день недели в «{value}». Напишите так: вт, чт', { value: String(days) }));
  for (let n = 1; n < 7; n++) if (wanted.includes((day(date) + n + 4) % 7)) return shiftDate(date, n, 0);
  return shiftDate(date, 7, 0);
}

/** Данные снаружи: курсы валют. */
export interface ExprEnv {
  /** Сколько to стоит единица from; null, если курса нет. */
  rate?: (from: string, to: string, set?: string | null) => number | null;
  /** Часовой пояс компании: по нему считается сегодняшняя дата. Нет значения: UTC. */
  timezone?: string;
}
function rateFor(env: ExprEnv, from: Value, to: Value, set: Value | undefined): number {
  const [a, b] = [from, to].map((v) => String(v ?? '').trim().toUpperCase());
  if (!a || !b) throw new ExprError(tr('Не выбрана валюта'));
  const rate = env.rate?.(a, b, set ? String(set) : null) ?? null;
  if (rate === null) throw new ExprError(tr('Нет курса {from} к {to}', { from: a, to: b }));
  return rate;
}

type Fn = { args: [number, number]; about: string; run: (args: Value[], now: Date, env: ExprEnv) => Value };
export const FUNCTIONS: Record<string, Fn> = live({
  если: { args: [2, 3], about: 'если(условие; значение; иначе)', run: ([c, a, b]) => (truthy(c) ? a : (b ?? null)) },
  округлить: {
    args: [1, 2],
    about: 'округлить(число; знаков после запятой)',
    run: ([x, n]) => {
      const k = 10 ** num(n ?? 0);
      return Math.round((num(x) + Number.EPSILON) * k) / k;
    },
  },
  мин: { args: [1, 50], about: 'мин(а; б; …)', run: (a) => Math.min(...a.map(num)) },
  макс: { args: [1, 50], about: 'макс(а; б; …)', run: (a) => Math.max(...a.map(num)) },
  сумма: { args: [1, 50], about: 'сумма(а; б; …)', run: (a) => a.reduce<number>((s, v) => s + num(v), 0) },
  модуль: { args: [1, 1], about: 'модуль(число)', run: ([x]) => Math.abs(num(x)) },
  дней: { args: [2, 2], about: 'дней(с даты; по дату)', run: ([a, b], _, env) => day(dateOf(b, env)) - day(dateOf(a, env)) },
  плюсдней: { args: [2, 2], about: 'плюсдней(дата; сколько дней)', run: ([d, n], _, env) => shiftDate(dateOf(d, env), Math.trunc(num(n)), 0) },
  плюсмесяцев: { args: [2, 2], about: 'плюсмесяцев(дата; сколько месяцев)', run: ([d, n], _, env) => shiftDate(dateOf(d, env), 0, Math.trunc(num(n))) },
  конецмесяца: {
    args: [1, 1], about: 'конецмесяца(дата) последний день этого месяца',
    run: ([d], _, env) => {
      const at = shiftDate(dateOf(d, env), 0, 0);
      return at === null ? null : shiftDate(shiftDate(`${String(at).slice(0, 8)}01`, 0, 1), -1, 0);
    },
  },
  месяц: {
    args: [1, 1], about: 'месяц(дата) словами, например «май 2027»',
    run: ([d], _, env) => (d === null || d === '' ? null : new Date(day(dateOf(d, env)) * 86_400_000).toLocaleDateString(locale(), { timeZone: 'UTC', month: 'long', year: 'numeric' }).replace(/\s*г\.$/, '')),
  },
  деньги: {
    args: [1, 2], about: 'деньги(сумма; валюта) словами, например «150 000 $»',
    run: ([x, code]) => (x === null || x === '' ? null : formatMoney(toMinor(num(x), code ? String(code) : mainCurrency()), code ? String(code) : mainCurrency())),
  },
  когда: {
    args: [1, 1], about: 'когда(дата) словами, например «вт, 5 янв., 19:00»',
    run: ([d], _, env) => {
      if (d === null || d === '') return null;
      const words = new Date(day(dateOf(d, env)) * 86_400_000).toLocaleDateString(locale(), { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });
      const at = clock(d, env);
      return at === null ? words : `${words}, ${at}`;
    },
  },
  датавремя: { args: [2, 2], about: 'датавремя(дата; время): «19:00» или время другого поля', run: ([d, t], _, env) => atTime(dateOf(d, env), t, env) },
  ближайший: { args: [2, 2], about: 'ближайший(дата; дни недели) следующий такой день, например «вт, чт»', run: ([d, days], _, env) => nextDay(dateOf(d, env), days) },
  сегодня: { args: [0, 0], about: 'сегодня()', run: (_, now, env) => zoned(now, env.timezone ?? 'UTC').date },
  пусто: { args: [1, 1], about: 'пусто(поле)', run: ([v]) => v === null || v === '' },
  курс: { args: [2, 3], about: 'курс(из валюты; в валюту; набор курсов)', run: ([a, b, s], _, env) => rateFor(env, a, b, s) },
  конвертация: {
    args: [3, 4],
    about: 'конвертация(сумма; из валюты; в валюту; набор курсов)',
    run: ([x, a, b, s], _, env) => num(x) * rateFor(env, a, b, s),
  },
  текст: { args: [1, 50], about: 'текст(а; б; …) склеивает в одну строку', run: (a) => a.map((v) => (v === null ? '' : String(v))).join('') },
});

export function evaluate(node: Node, resolve: (ref: string) => Json | undefined, now = new Date(), env: ExprEnv = {}): Value {
  switch (node.t) {
    case 'value':
      return node.v;
    case 'ref': {
      const v = resolve(node.ref);
      if (v === undefined || v === null) return null;
      return typeof v === 'object' ? (Array.isArray(v) ? v.join(', ') : JSON.stringify(v)) : v;
    }
    case 'unary': {
      const a = evaluate(node.a, resolve, now, env);
      return node.op === '-' ? -num(a) : !truthy(a);
    }
    case 'call': {
      const fn = FUNCTIONS[node.name];
      if (node.args.length < fn.args[0] || node.args.length > fn.args[1]) throw new ExprError(tr('Неверное число значений: {about}', { about: tr(fn.about) }));
      if (node.name === 'если') {
        const picked = truthy(evaluate(node.args[0], resolve, now, env)) ? node.args[1] : node.args[2];
        return picked ? evaluate(picked, resolve, now, env) : null;
      }
      return fn.run(node.args.map((a) => evaluate(a, resolve, now, env)), now, env);
    }
    case 'binary': {
      const a = evaluate(node.a, resolve, now, env);
      if (node.op === 'и') return truthy(a) && truthy(evaluate(node.b, resolve, now, env));
      if (node.op === 'или') return truthy(a) || truthy(evaluate(node.b, resolve, now, env));
      const b = evaluate(node.b, resolve, now, env);
      switch (node.op) {
        case '=':
          return equal(a, b);
        case '<>':
        case '!=':
          return !equal(a, b);
        case '+':
          return typeof a === 'string' && typeof b === 'string' ? a + b : num(a) + num(b);
        case '-':
          return num(a) - num(b);
        case '*':
          return num(a) * num(b);
        case '^':
          return num(a) ** num(b);
        case '/': {
          if (num(b) === 0) throw new ExprError(tr('Деление на ноль'));
          return num(a) / num(b);
        }
        default: {
          const [x, y] = typeof a === 'string' && typeof b === 'string' ? [a, b] : [num(a), num(b)];
          return node.op === '<' ? x < y : node.op === '<=' ? x <= y : node.op === '>' ? x > y : x >= y;
        }
      }
    }
  }
}

export const calc = (text: string, resolve: (ref: string) => Json | undefined, now?: Date, env?: ExprEnv): Value =>
  evaluate(parseExpr(text), resolve, now, env);

/** Ссылки на поля внутри формулы. */
export const exprRefs = (text: string): string[] => [...new Set([...text.matchAll(/\{([^{}]+)\}/g)].map((m) => m[1].trim()))];
/** Вызывает ли формула одну из этих функций, на любом языке. Слова в кавычках и названия полей не в счёт. */
export const exprCalls = (text: string, names: string[]): boolean =>
  [...text.replace(/"[^"]*"|«[^»]*»|“[^”]*”|\{[^{}]*\}/g, ' ').matchAll(/([a-zа-яё_][a-zа-яё_0-9]*)\s*\(/gi)].some(([, w]) => names.includes(RUSSIAN.get(w.toLowerCase()) ?? w.toLowerCase()));

/** null, если формула правильная; иначе понятная ошибка. */
export function exprError(text: string): string | null {
  try {
    parseExpr(text);
    return null;
  } catch (e) {
    return e instanceof ExprError ? e.message : tr('Ошибка в формуле');
  }
}
