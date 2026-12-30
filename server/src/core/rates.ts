// Курсы держим в памяти: они нужны формулам и каждому переходу заявки. После записи новых курсов: ratesChanged(tx).
import type { ExprEnv } from '@crm/shared/expr';
import { findRate, setCurrencies, type CurrencyRecord, type RateBook } from '@crm/shared/money';
import type { Db } from '../db.ts';
import { dayOf } from './day.ts';
import { emit, on, push } from './events.ts';
import { companyZone } from './lang.ts';

/** Когда источник или человек последний раз подтвердил курс и через сколько часов он считается старым. */
interface Freshness {
  seen: Record<string, Record<string, number>>;
  limit: Record<string, number>;
}
type Book = { book: RateBook } & Freshness;
const EMPTY: Book = { book: { main: null, sets: [], rates: {}, at: {} }, seen: {}, limit: {} };
let now: Book = EMPTY;
export const rateBook = (): RateBook => now.book;

/** Правила компании о старых курсах: settings.rates. */
export interface RateRules {
  /** Через сколько часов курс старый. null: 48 для источников, неделя для ручного ввода. */
  maxAgeHours: number | null;
  /** Не проводить операции по старому курсу. */
  block: boolean;
}
let rules: RateRules = { maxAgeHours: null, block: false };
export const rateRules = (): RateRules => rules;

interface SetRow {
  id: string;
  key: string | null;
  name: string;
  parent_id: string | null;
  markup: number;
  auto: boolean;
}
/** rate null: свой курс сняли, снова действует наценка к другому набору. */
type Quote = { set_id: string; code: string; rate: number | null; at: Date; seen: Date };
/** Доля от другой валюты: 1 балл = 0,01 USD. */
type Peg = { code: string; base: string; rate: number };

/** Собирает итоговые курсы: набор с родителем берёт его курс с наценкой, а введённый вручную курс важнее. */
function assemble(main: string | null, sets: SetRow[], quotes: Quote[], pegs: Peg[], maxAge: number | null): Book {
  const rates: RateBook['rates'] = {};
  const at: RateBook['at'] = {};
  const seen: Freshness['seen'] = {};
  const limit: Freshness['limit'] = {};
  const build = (s: SetRow, path: string[]): void => {
    if (rates[s.id] || path.includes(s.id)) return;
    const parent = sets.find((x) => x.id === s.parent_id);
    if (parent) build(parent, [...path, s.id]);
    const k = 1 + s.markup / 100;
    const [r, a, z] = [parent ? Object.fromEntries(Object.entries(rates[parent.id] ?? {}).map(([code, v]) => [code, v * k])) : {}, parent ? { ...at[parent.id] } : {}, parent ? { ...seen[parent.id] } : {}];
    for (const q of quotes) {
      if (q.set_id !== s.id || q.rate === null) continue;
      r[q.code] = q.rate;
      a[q.code] = q.at.toISOString();
      z[q.code] = q.seen.getTime();
    }
    if (!parent) {
      const peg = (code: string, before: string[]): void => {
        const p = pegs.find((x) => x.code === code);
        if (!p || before.includes(code)) return;
        if (p.base !== main) peg(p.base, [...before, code]);
        delete r[code];
        const base = p.base === main ? 1 : r[p.base];
        if (!base) return;
        r[code] = p.rate * base;
        delete z[code];
        delete a[code];
        if (a[p.base]) a[code] = a[p.base];
        if (z[p.base]) z[code] = z[p.base];
      };
      for (const p of pegs) peg(p.code, []);
    }
    [rates[s.id], at[s.id], seen[s.id], limit[s.id]] = [r, a, z, maxAge ?? (parent ? limit[parent.id] : s.auto ? 48 : 168)];
  };
  for (const s of sets) build(s, []);
  return { book: { main, sets: sets.map(({ id, key, name, parent_id }) => ({ id, key, name, ...(parent_id ? { parent: parent_id } : {}) })), rates, at }, seen, limit };
}

async function read(db: Db, before: Date | null, by = rules): Promise<Book> {
  const until = before ? db`and at <= ${before}` : db``;
  const [[setting], sets, quotes, pegs] = await Promise.all([
    db<{ value: string | null }[]>`select value from settings where key = 'currency'`,
    db<SetRow[]>`select id, key, name, parent_id, markup, sources <> '{}' as auto from rate_sets where archived_at is null order by position, name`,
    // По одному обращению к индексу на пару «набор и валюта»: история курсов растёт, а чтение остаётся быстрым.
    db<Quote[]>`select s.id as set_id, c.code, q.rate, q.at, coalesce(q.checked_at, q.at) as seen from rate_sets s cross join currencies c
      cross join lateral (select rate, at, checked_at from rates where set_id = s.id and code = c.code ${until} order by at desc limit 1) q where s.archived_at is null`,
    db<Peg[]>`select * from (select distinct on (code) code, base, rate from currency_pegs where true ${until} order by code, at desc) p where base is not null`,
  ]);
  return assemble(setting?.value ?? null, sets, quotes, pegs, by.maxAgeHours);
}

const mains: (() => void)[] = [];
/** Основная валюта другая: суммы без валюты могли переписать под её точность. Забыть то, что держим в памяти. */
export const onMain = (fn: () => void): void => void mains.push(fn);
/** Чтений может быть несколько сразу. Начатое раньше не должно заменить то, что прочитано позже. */
let begun = 0;
let shown = 0;
/** Перечитывает валюты и курсы. Вызывается при запуске и после каждого изменения. О переменах в других процессах сообщает база: 950_processes.sql. */
export async function refreshMoney(db: Db): Promise<void> {
  const turn = ++begun;
  const [saved] = await db<{ value: Partial<RateRules> }[]>`select value from settings where key = 'rates'`;
  const fresh: RateRules = { maxAgeHours: saved?.value.maxAgeHours ?? null, block: saved?.value.block ?? false };
  const next = await read(db, null, fresh);
  const list = await db<CurrencyRecord[]>`select code, name, symbol, digits, used from currencies where archived_at is null order by code = ${next.book.main ?? ''} desc, used desc, position, code`;
  if (turn < shown) return;
  shown = turn;
  const other = next.book.main !== now.book.main;
  [now, rules] = [next, fresh];
  if (other) for (const fn of mains) fn();
  setCurrencies(list, now.book.main);
}
/** Вызвать в транзакции, где поменяли валюты, наборы, курсы или основную валюту. */
export const ratesChanged = (tx: Db): Promise<void> => emit(tx, 'rates_changed', {});
on('rates_changed', async (tx) => {
  await refreshMoney(tx);
  push('all', 'rates');
});

/** Курс сейчас. */
export const rateNow = (from: string, to: string, set?: string | null): number | null => findRate(now.book, from, to, set);

export interface RateAt {
  rate: number | null;
  /** Сколько часов курс никто не подтверждал. null: возраста нет, например у доли от основной валюты. */
  hours: number | null;
  /** Старше, чем разрешила компания. */
  old: boolean;
}
function look({ book, seen, limit }: Book, from: string, to: string, at: number, set?: string | null): RateAt {
  const rate = findRate(book, from, to, set);
  const name = set?.trim().toLowerCase();
  const id = (name ? book.sets.find((s) => s.id === set || s.key === name || s.name.toLowerCase() === name) : book.sets.find((s) => s.key === 'main'))?.id;
  const times = from === to || !id ? [] : [from, to].filter((c) => c !== book.main).flatMap((c) => seen[id][c] ?? []);
  if (rate === null || !times.length) return { rate, hours: null, old: false };
  const hours = Math.max(0, (at - Math.min(...times)) / 3_600_000);
  return { rate, hours, old: hours > limit[id!] };
}
export const rateAtNow = (from: string, to: string, set?: string | null): RateAt => look(now, from, to, Date.now(), set);
/** Курс на конец указанного дня. Для сегодняшнего дня и будущего: текущий. */
export async function rateAt(db: Db, from: string, to: string, date: string, set?: string | null): Promise<RateAt> {
  if (from === to) return { rate: 1, hours: null, old: false };
  const { end, today } = await dayOf(db, date);
  if (date >= today) return rateAtNow(from, to, set);
  return look(await read(db, end), from, to, end.getTime(), set);
}
export const rateOn = async (db: Db, from: string, to: string, date: string, set?: string | null): Promise<number | null> => (await rateAt(db, from, to, date, set)).rate;

/** Все курсы, какими они были в этот момент: расчёт, который сделали позже события, даёт тот же результат. */
export const bookAt = async (db: Db, at: Date): Promise<RateBook> => (await read(db, at)).book;

/** Окружение для calc(): функции «курс», «конвертация» и «сегодня». */
export const exprEnv: ExprEnv = { rate: rateNow, get timezone() { return companyZone(); } };
