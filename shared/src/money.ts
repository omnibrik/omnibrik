// Валюты и курсы. Сумма хранится целым числом в минимальных единицах СВОЕЙ валюты:
//   1 500,50 USD → 150050 (2 знака), 0,01 BTC → 1000000 (8 знаков).
// Поэтому нигде не делим и не умножаем на 100: только toMajor и toMinor.
import { catalogItem, catalogName } from './currencies.ts';
import type { FieldDef, RowData } from './fields.ts';
import { habits } from './habits.ts';
import { lang, locale } from './i18n.ts';

export interface Currency {
  code: string;
  name: string;
  symbol: string;
  /** Сколько знаков после запятой: 2 у долларов, 0 у иен, 8 у биткоина. */
  digits: number;
}
/** name null: название берётся из каталога на языке читателя. */
export type CurrencyRecord = Omit<Currency, 'name'> & { name: string | null; used?: boolean };

const known = new Map<string, Currency>();
let main: string | null = null;
let busy = new Set<string>();
/** Справочник валют. Сервер загружает его в core/rates.ts, интерфейс вместе с directory. Порядок: сначала те, что используются. */
export function setCurrencies(list: CurrencyRecord[], mainCode: string | null): void {
  known.clear();
  for (const { code, name, symbol, digits } of list) known.set(code, name ? { code, name, symbol, digits } : { code, get name() { return catalogName(code); }, symbol, digits });
  busy = new Set(list.filter((c) => c.used || c.name || c.code === mainCode).map((c) => c.code));
  main = mainCode;
}
/** Сколько валют помещается в обычный список. Когда их больше, показывают нужные, а остальные ищут. */
export const SHORT_LIST = 30;
/** Валюты для ответа directory: нужные целиком, остальные одной строкой «код и число знаков». Название и знак у них из каталога, а точность всегда от сервера: от неё зависят деньги. */
export function packCurrencies(): { currencies: Currency[]; moreCurrencies: string } {
  const all = [...known.values()];
  const plain = (c: Currency) => all.length > SHORT_LIST && !busy.has(c.code) && c.symbol === (catalogItem(c.code)?.symbol ?? '');
  return { currencies: all.filter((c) => !plain(c)), moreCurrencies: all.filter(plain).map((c) => `${c.code}${c.digits}`).join(' ') };
}
export const unpackCurrencies = (d: { currencies: Currency[]; moreCurrencies?: string }): Currency[] => [
  ...d.currencies,
  ...(d.moreCurrencies ?? '').split(' ').filter(Boolean).map((x): Currency => ({ code: x.slice(0, -1), name: catalogName(x.slice(0, -1)), symbol: catalogItem(x.slice(0, -1))?.symbol ?? '', digits: Number(x.at(-1)) })),
];
export const currencyList = (): Currency[] => [...known.values()];
export const mainCurrency = (): string | null => main;
export const isCurrency = (code: string): boolean => known.has(code);
/** Без кода: точность основной валюты. */
export const digitsOf = (code?: string | null): number => known.get(code || main || '')?.digits ?? 2;
export const currencyLabel = (code?: string | null): string => (code ? known.get(code)?.symbol || code : '');

export const toMajor = (minor: number, code?: string | null): number => minor / 10 ** digitsOf(code);
export const toMinor = (major: number, code?: string | null): number => {
  const n = major * 10 ** digitsOf(code);
  // Пятнадцать знаков убирают хвост двоичной записи, но у шестнадцатизначной суммы это уже её последняя цифра.
  return Math.round(Math.abs(n) < 1e15 ? Number(n.toPrecision(15)) : n);
};

/** Валюта денежного поля: выбранная в соседнем поле, постоянная или основная. data: значения той же строки или заявки. */
export function currencyOf(field: Pick<FieldDef, 'currency' | 'currencyField'> | undefined, data?: RowData): string | null {
  const chosen = field?.currencyField ? data?.[field.currencyField] : undefined;
  return (typeof chosen === 'string' && chosen) || field?.currency || main;
}

/** По-английски знак валюты стоит перед числом, а код и слово после него, как и по-русски. */
const before = (label: string): boolean => lang() === 'en' && /^\p{Sc}$/u.test(label);
/** «1 500 $», а по-английски «$1,500» и «1,500 USDT». */
export const withCurrency = (text: string, label: string, space = ' '): string =>
  !label ? text : before(label) ? text.replace(/^([-−+]?)/, (sign) => sign + label) : `${text}${space}${label}`;
/** Форматы ячеек Excel: дата и сумма. */
export const excelDate = (): string => (lang() === 'en' ? { gb: 'dd/mm/yyyy', us: 'mm/dd/yyyy', iso: 'yyyy-mm-dd' }[habits().dates] : 'dd.mm.yyyy');
export function excelMoney(code: string | null): string {
  const d = digitsOf(code);
  const label = currencyLabel(code).replaceAll('"', '');
  const number = `#,##0${d ? `.${'0'.repeat(Math.min(2, d))}${'#'.repeat(Math.max(0, d - 2))}` : ''}`;
  return !label ? number : before(label) ? `"${label}"${number}` : `${number} "${label}"`;
}

/** «1 500,50 $». Без кода валюты знак не пишется. */
export function formatMoney(minor: number, code?: string | null): string {
  const d = digitsOf(code);
  const fraction = minor % 10 ** d !== 0;
  const text = toMajor(minor, code).toLocaleString(locale(), { minimumFractionDigits: fraction ? Math.min(2, d) : 0, maximumFractionDigits: d });
  return withCurrency(text, currencyLabel(code));
}

export interface RateSet {
  id: string;
  key: string | null;
  name: string;
  /** Набор, от которого этот считается с наценкой. */
  parent?: string | null;
}
/** GET /api/rates. rates[setId][код]: сколько основной валюты стоит единица этой валюты. */
export interface RateBook {
  main: string | null;
  sets: RateSet[];
  rates: Record<string, Record<string, number>>;
  /** Когда курс обновился: at[setId][код]. */
  at: Record<string, Record<string, string>>;
}

/** Сколько to стоит единица from. set: id, ключ или название набора; без него основной набор. null: курса нет. */
export function findRate(book: RateBook, from: string, to: string, set?: string | null): number | null {
  if (from === to) return 1;
  const name = set?.trim().toLowerCase();
  const picked = name ? book.sets.find((s) => s.id === set || s.key === name || s.name.toLowerCase() === name) : book.sets.find((s) => s.key === 'main');
  const rates = picked && book.rates[picked.id];
  if (!rates) return null;
  const price = (code: string, of = rates) => (code === book.main ? 1 : of[code]);
  // Наценка набора это цена той валюты, которую продают или покупают. В паре без основной валюты это from, а to берётся по обычному курсу:
  // с наценкой на обеих она сократилась бы, и «Продажа» стала бы равна «Основному».
  const plain = from !== book.main && to !== book.main && picked.parent ? book.rates[picked.parent] : undefined;
  const [a, b] = [price(from), price(to, plain)];
  return a && b ? a / b : null;
}

export const convertMinor = (amount: number, from: string, to: string, rate: number): number => toMinor(toMajor(amount, from) * rate, to);
/** Порог в долях валюты без округления: 0,005 BTC, записанные в центах, это 0,5. Только чтобы сравнивать: суммы денег всегда целые. */
export const unrounded = (major: number, code: string | null | undefined): number => Number((major * 10 ** digitsOf(code)).toPrecision(15));
/** Та же сумма, записанная с точностью другой валюты: при смене валюты поля 1500,50 остаётся 1500,50. */
export const rescale = (amount: number, from: string | null, to: string | null): number => toMinor(toMajor(amount, from), to);
