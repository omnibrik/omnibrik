// Расчёт отчёта. Права считаются для того, кто смотрит, и на каждый запрос заново: кэша между людьми нет.
import { isDyn, type FieldDef, type Filter, type Json, type RowData } from '@crm/shared/fields';
import { daysIntoWeek } from '@crm/shared/habits';
import { locale, tr } from '@crm/shared/i18n';
import { convertMinor, isCurrency, mainCurrency, toMajor, toMinor } from '@crm/shared/money';
import {
  addDays, goalFor, groupable, isDateField, kindOf, needsField, nextStep, previousRange, rangeOf, startOf, stepLabel, summable,
  type Amount, type Cell, type DateStep, type DrillResult, type Fn, type FunnelStage, type Measure, type Period, type Range, type ReportConfig, type ReportResult, type ResultRow, type SourceField,
} from '@crm/shared/report';
import { baseGrant, isAdmin, reachOf } from '@crm/shared/rights';
import type { SessionUser } from '../../core/access.ts';
import { AppError, bad } from '../../core/errors.ts';
import { sqlZone } from '../../core/lang.ts';
import { rateBook, rateNow } from '../../core/rates.ts';
import { afresh, type Db, type Fragment, type Sql } from '../../db.ts';
import { takeViews } from '../guard/views.ts';
import { auditPersonal, labelsFor } from '../bases/common.ts';
import { instant, loadWorkdays, zoned } from '../engine/time.ts';
import { closed, fieldsInFilter, filterSql, getSource, type Column, type OpenSource } from './sources.ts';

const f = (x: unknown) => x as Fragment;
/** Пустой список postgres.js принял бы за параметр. */
const all = (db: Db, list: unknown[]): Fragment => f(list.length ? list : db``);
const GROUPS_MAX = 20_000;
const POINTS_MAX = 400;
/** Сколько значений второго уровня помещается. Остальные складываются в одно. */
const COLUMNS_MAX: Partial<Record<ReportConfig['view'], number>> = { bars: 6, line: 6, shares: 6, pivot: 24 };
export const REST = '*rest';

// ——— Очередь: тяжёлые отчёты не должны занять все соединения с базой ———

const AT_ONCE = 4;
let running = 0;
const waiting: (() => void)[] = [];
/** Одна согласованная картина на весь отчёт. Чтение с пределом времени: забытый отчёт за десять лет никого не остановит. */
export async function reading<T>(sql: Sql, fn: (tx: Db) => Promise<T>): Promise<T> {
  if (running >= AT_ONCE) await new Promise<void>((go) => waiting.push(go));
  running++;
  try {
    return (await sql.begin(async (tx) => {
      await tx`select set_config('statement_timeout', '20s', true), set_config('work_mem', '32MB', true), set_config('jit', 'off', true)`;
      return fn(tx);
    })) as T;
  } catch (e) {
    if ((e as { code?: string }).code === '57014') throw new AppError(422, 'slow', tr('Отчёт считается слишком долго. Уменьшите период или добавьте условие'));
    throw e;
  } finally {
    running--;
    waiting.shift()?.();
  }
}

// ——— Подготовка ———

interface Group {
  field: SourceField;
  step?: DateStep;
  sql: Fragment;
}
interface Value {
  measure: Measure;
  column: Column | null;
  test: Fragment | null;
  /** Чем складывать: само значение или сумма в основной валюте по курсу на день операции. */
  sql: Fragment | null;
  fixed: boolean;
  /** Ключ колонки с валютой; null: валюта одна. */
  currency: { key: string; sql: Fragment } | null;
  code: string | null;
}
interface Prepared {
  s: OpenSource;
  config: ReportConfig;
  user: SessionUser;
  tz: string;
  today: string;
  groups: Group[];
  values: Value[];
  hidden: number;
  where: Fragment;
  date: Column;
  range: Range | null;
  prev: Range | null;
  /** Период смотрит вперёд: завтрашние дни на графике это не пустота, а ответ. */
  ahead: boolean;
  /** Валюта пересчёта. null: каждая отдельно. */
  target: string | null;
}

/** «Сегодня» в условии это тот же день, что и в периоде: по часам компании. */
const dated = (filter: Filter, today: string): Filter => ({ ...filter, items: filter.items.map((x) => ('items' in x ? dated(x, today) : isDyn(x.value) && x.value.ref === 'today' ? { ...x, value: today } : x)) });
async function prepare(db: Db, user: SessionUser, raw: ReportConfig, override?: Partial<Period>): Promise<Prepared> {
  const s = await getSource(raw.source).open(db, user, raw.of);
  const { timezone: tz } = await loadWorkdays(db);
  const today = zoned(new Date(), tz).date;
  const config = { ...raw, filter: dated(raw.filter, today), measures: raw.measures.map((m) => (m.filter ? { ...m, filter: dated(m.filter, today) } : m)) };
  const period = { ...config.period, ...override };
  const main = mainCurrency();
  const target = config.currency === 'main' ? main : config.currency;
  if (target && !isCurrency(target)) throw bad(tr('Валюты «{code}» в системе больше нет. Выберите в отчёте другую', { code: target }));

  const seen = (m: Measure) => (!needsField(m.fn) || (!!m.field && s.columns.has(m.field))) && fieldsInFilter(m.filter).every((id) => s.columns.has(id));
  const measures = config.measures.filter(seen);
  if (!measures.length) throw closed();
  const values = measures.map((measure): Value => {
    const column = needsField(measure.fn) ? s.columns.get(measure.field!)! : null;
    if (column && !summable(column.field)) throw bad(tr('Поле «{name}» не число и не сумма: посчитать его нельзя', { name: column.field.name }));
    const test = measure.filter?.items.length ? filterSql(db, s, measure.filter) : null;
    if (!column || kindOf(column.field) !== 'money') return { measure, column, test, sql: column?.sql ?? null, fixed: false, currency: null, code: null };
    // Операция уже пересчитана по курсу своего дня. Другой набор или другая валюта: по нынешнему курсу, как у всех.
    if (column.main && target && target === main && (!config.rateSetId || config.rateSetId === rateBook().sets.find((x) => x.key === 'main')?.id)) return { measure, column, test, sql: column.main, fixed: true, currency: null, code: main };
    const by = column.field.currencyField ? s.columns.get(column.field.currencyField) : null;
    const own = column.field.currency ?? main;
    return { measure, column, test, sql: column.sql, fixed: false, code: own, currency: by ? { key: by.field.id, sql: f(db`coalesce(${by.sql}, ${own})`) } : null };
  });

  const groups = config.view === 'number' || config.view === 'funnel' ? [] : config.groups.slice(0, 2).map((g): Group => {
    const c = s.columns.get(g.field);
    if (!c) throw closed();
    if (!groupable(c.field)) throw bad(tr('По полю «{name}» сгруппировать нельзя', { name: c.field.name }));
    if (!isDateField(c.field)) return { field: c.field, sql: c.field.many ? c.sql : f(db`${c.sql}::text`) };
    const step = g.step ?? 'month';
    const local = kindOf(c.field) === 'datetime' ? db`(${c.sql} at time zone ${sqlZone(tz)})` : db`${c.sql}::timestamp`;
    // База считает неделю с понедельника: на сколько дней раньше она начинается у компании, на столько и сдвигаем.
    const early = step === 'week' ? daysIntoWeek(1) : 0;
    return { field: c.field, step, sql: f(db`(date_trunc(${step}::text, ${local} + make_interval(days => ${early}::int)) - make_interval(days => ${early}::int))::date::text`) };
  });
  const date = s.columns.get(period.field ?? s.info.dateField);
  if (!date) throw closed();
  const range = rangeOf(period, today);
  if (range && range.from > range.to) throw bad(tr('Начало периода позже конца'));
  return {
    s, config, user, tz, today, ahead: period.kind === 'next', groups, values, hidden: config.measures.length - measures.length, date, range, target,
    prev: range && config.compare !== 'none' ? previousRange(period, range, config.compare, today) : null,
    where: f(db`${s.where} and ${filterSql(db, s, config.filter)} ${config.view === 'rating' && s.apart ? db`and ${s.apart}` : db``}`),
  };
}
/** Посчитается ли отчёт у этого человека. Ошибка в самом отчёте не секрет, её покажут; закрытые данные неотличимы от пустоты. */
export async function mayRun(db: Db, user: SessionUser, config: ReportConfig): Promise<boolean> {
  try {
    await prepare(db, user, config);
    return true;
  } catch (e) {
    if (e instanceof AppError) return e.status !== 403 && e.status !== 404;
    throw e;
  }
}
function within(db: Db, p: Prepared, range: Range | null): Fragment {
  if (!range) return f(db`true`);
  if (kindOf(p.date.field) === 'date') return f(db`${p.date.sql} between ${range.from}::date and ${range.to}::date`);
  return f(db`${p.date.sql} >= ${instant(range.from, '00:00', p.tz)} and ${p.date.sql} < ${instant(addDays(range.to, 1), '00:00', p.tz)}`);
}

// ——— Накопленное по группе. Его можно сложить с другим и только потом превратить в число ———

interface Sum {
  n: number;
  s: number;
  lo: number;
  hi: number;
}
interface Acc {
  all: number;
  values: { n: number; /** Сумма есть, а курса на день операции не было. */ lost: number; by: Map<string | null, Sum> }[];
}
const emptyAcc = (size: number): Acc => ({ all: 0, values: Array.from({ length: size }, () => ({ n: 0, lost: 0, by: new Map() })) });
function join(list: Acc[], size: number): Acc {
  const out = emptyAcc(size);
  for (const a of list) {
    out.all += a.all;
    a.values.forEach((v, i) => {
      const to = out.values[i];
      to.n += v.n;
      to.lost += v.lost;
      for (const [code, x] of v.by) {
        const y = to.by.get(code);
        to.by.set(code, y ? { n: y.n + x.n, s: y.s + x.s, lo: Math.min(y.lo, x.lo), hi: Math.max(y.hi, x.hi) } : { ...x });
      }
    });
  }
  return out;
}
const NULL = '\u0000';
const keyOf = (...keys: (string | null)[]) => keys.map((k) => k ?? NULL).join('\u0001');

/**
 * Один запрос на все уровни сразу: видимость строк проверяется один раз, итоги считаются по самим записям, а не по сложенным группам.
 * Запись с двумя значениями попадает в обе группы, но в итог один раз.
 */
async function collect(db: Db, p: Prepared, range: Range | null): Promise<{ total: Acc; first: Map<string, Acc>; second: Map<string, Acc>; cells: Map<string, Acc>; cut: boolean }> {
  const { groups, values, s } = p;
  const currencies = [...new Map(values.flatMap((v) => (v.currency ? [[v.currency.key, v.currency.sql] as const] : []))).entries()];
  const name = (x: string) => db(x);
  const columns = [
    ...groups.map((g, i) => db`, ${g.sql} as ${name(`g${i}`)}`),
    ...currencies.map(([, sql], i) => db`, ${sql} as ${name(`c${i}`)}`),
    ...values.flatMap((v, i) => [
      ...(v.test ? [db`, ${v.test} as ${name(`f${i}`)}`] : []),
      ...(v.sql ? [db`, ${v.sql} as ${name(`v${i}`)}`] : []),
      ...(v.fixed ? [db`, ${v.column!.sql} as ${name(`w${i}`)}`] : []),
    ]),
  ];
  const sets = groups.length === 2 ? [[], [0], [1], [0, 1]] : groups.length ? [[], [0]] : [[]];
  const branches: Fragment[] = [];
  sets.forEach((set, k) => {
    for (const c of [-1, ...currencies.keys()]) {
      const mine = (v: Value) => (c < 0 ? !v.currency : v.currency?.key === currencies[c][0]);
      if (c >= 0 && !values.some(mine)) continue;
      const key = (i: number) => (!set.includes(i) ? db`null::text` : groups[i].field.many ? db`${name(`u${i}`)}.v` : db`src.${name(`g${i}`)}`);
      const by = [...set.map(key), ...(c < 0 ? [] : [db`src.${name(`c${c}`)}`])];
      const out = values.map((v, i) => {
        if (!mine(v)) return db`, null::bigint, null::bigint, null::numeric, null::numeric, null::numeric, null::bigint`;
        const x = db`src.${name(`v${i}`)}`;
        const only = v.test ? db`filter (where src.${name(`f${i}`)})` : db``;
        if (!v.sql) return db`, count(*) ${only}, null::bigint, null::numeric, null::numeric, null::numeric, 0::bigint`;
        const lost = v.fixed ? db`count(*) filter (where ${x} is null and src.${name(`w${i}`)} is not null ${v.test ? db`and src.${name(`f${i}`)}` : db``})` : db`0::bigint`;
        return db`, count(*) ${only}, count(${x}) ${only}, sum(${x}) ${only}, min(${x}) ${only}, max(${x}) ${only}, ${lost}`;
      });
      branches.push(f(db`(select ${k}::int, ${key(0)}, ${key(1)}, ${c < 0 ? db`null::text` : db`src.${name(`c${c}`)}`}, ${c < 0}::boolean, count(*) ${out}
        from src ${all(db, set.filter((i) => groups[i].field.many).map((i) => db`left join lateral unnest(src.${name(`g${i}`)}) as ${name(`u${i}`)}(v) on true `))}
        ${by.length ? db`group by ${by.map((x, i) => (i ? db`, ${x}` : x))}` : db``} order by count(*) desc limit ${GROUPS_MAX + 1})`));
    }
  });
  const list = await afresh(db`with src as materialized (select 1 as one ${all(db, columns)} from ${s.from} where ${p.where} and ${within(db, p, range)}) ${branches.map((b, i) => (i ? db` union all ${b}` : b))}`).values();

  const found = sets.map(() => new Map<string, Acc>());
  for (const r of list) {
    const [set, k0, k1, code, plain, size] = r as [number, string | null, string | null, string | null, boolean, number];
    const key = sets[set].length === 2 ? keyOf(k0, k1) : sets[set].length ? keyOf(sets[set][0] ? k1 : k0) : '';
    let acc = found[set].get(key);
    if (!acc) found[set].set(key, (acc = emptyAcc(values.length)));
    if (plain) acc.all = Number(size);
    values.forEach((v, i) => {
      const [n, filled, sum, lo, hi, lost] = r.slice(6 + i * 6, 12 + i * 6).map((x) => (x === null ? null : Number(x)));
      if (n === null) return;
      acc!.values[i].n += n;
      acc!.values[i].lost += lost ?? 0;
      if (filled) acc!.values[i].by.set(v.currency ? code : v.code, { n: filled, s: sum!, lo: lo!, hi: hi! });
    });
  }
  const map = (x: number[]) => found[sets.findIndex((y) => y.join() === x.join())] ?? new Map<string, Acc>();
  return { total: map([]).get('') ?? emptyAcc(values.length), first: map([0]), second: map([1]), cells: map([0, 1]), cut: found.some((m) => m.size > GROUPS_MAX) };
}

// ——— Числа ———

class Money {
  readonly rates = new Map<string, number | null>();
  private target: string | null;
  private set: string | null;
  constructor(target: string | null, set: string | null) {
    this.target = target;
    this.set = set;
  }
  rate(from: string): number | null {
    if (!this.rates.has(from)) this.rates.set(from, rateNow(from, this.target!, this.set));
    return this.rates.get(from)!;
  }
  cell(v: Value, x: Acc['values'][number], fn: Fn, all: number, whole: number): Cell {
    if (fn === 'count') return [{ c: null, v: x.n }];
    if (fn === 'share') {
      // Со своим условием: какая часть группы ему подходит. Без условия: какую часть целого составляет группа.
      const base = v.test ? all : whole;
      return base ? [{ c: null, v: (x.n / base) * 100 }] : [];
    }
    const one = (s: Sum) => (fn === 'sum' ? s.s : fn === 'avg' ? s.s / s.n : fn === 'min' ? s.lo : s.hi);
    if (kindOf(v.column!.field) !== 'money') return [...x.by.values()].map((s) => ({ c: null, v: one(s) }));
    // Основную валюту ещё не выбрали, и у суммы её нет: отдаём обычное число, 2 200, а не 220 000 минимальных единиц.
    if (!this.target || v.fixed) return [...x.by].filter(([, s]) => s.n).map(([c, s]): Amount => ({ c, v: c === null ? toMajor(Math.round(one(s)), null) : Math.round(one(s)) })).sort((a, b) => String(a.c).localeCompare(String(b.c)));
    const known = [...x.by].flatMap(([code, s]) => {
      const rate = this.rate(code!);
      if (rate === null) return [];
      const to = (n: number) => convertMinor(n, code!, this.target!, rate);
      return [{ n: s.n, s: to(s.s), lo: to(s.lo), hi: to(s.hi) }];
    });
    if (!known.length) return [];
    const total = known.reduce((a, b) => ({ n: a.n + b.n, s: a.s + b.s, lo: Math.min(a.lo, b.lo), hi: Math.max(a.hi, b.hi) }));
    return [{ c: this.target, v: Math.round(one(total)) }];
  }
  /** Что не вошло в суммы. */
  missing(values: Value[], total: Acc): ReportResult['missing'] {
    let count = 0;
    const codes = new Set<string>();
    total.values.forEach((x, i) => {
      const v = values[i];
      let own = x.lost;
      if (this.target && v.column && kindOf(v.column.field) === 'money' && !v.fixed) for (const [code, s] of x.by) if (this.rate(code!) === null) { own += s.n; codes.add(code!); }
      count = Math.max(count, own);
    });
    return count ? { count, codes: [...codes].sort() } : null;
  }
  used(values: Value[]): ReportResult['rates'] {
    const money = values.filter((v) => v.column && kindOf(v.column.field) === 'money');
    if (!this.target || !money.length) return null;
    const book = rateBook();
    const set = book.sets.find((x) => x.id === this.set) ?? book.sets.find((x) => x.key === 'main');
    const at = (code: string) => (code === book.main ? null : (set && book.at[set.id]?.[code]) ?? null);
    const list = [...this.rates].filter(([from, rate]) => rate !== null && from !== this.target).map(([from, rate]) => ({ from, rate: rate!, at: at(from) ?? at(this.target!) }));
    const fixed = money.every((v) => v.fixed);
    return fixed || list.length ? { to: this.target, set: set?.name ?? '', fixed, list } : null;
  }
}
/** Число для порядка и места. Разные валюты приводятся к одной, чтобы сравнение имело смысл; без курса сравнивается то, что есть. */
function weight(cell: Cell | undefined, target: string | null): number {
  if (!cell?.length) return -Infinity;
  if (cell.length === 1 || target) return cell[0].v;
  const main = mainCurrency();
  return cell.reduce((sum, x) => {
    const rate = main && x.c ? rateNow(x.c, main) : null;
    return sum + (rate ? convertMinor(x.v, x.c!, main!, rate) : 0);
  }, 0);
}

// ——— Подписи групп ———

const PICK: Record<string, string> = { process: 'processes', kind: 'process_kinds', account: 'accounts', category: 'categories', project: 'projects', company: 'companies', role: 'roles', rateSet: 'rate_sets', grade: 'grades', chat: 'telegram_groups' };
async function labelKeys(db: Db, p: Prepared, g: Group, keys: (string | null)[]): Promise<Map<string | null, { label: string; color?: string }>> {
  const out = new Map<string | null, { label: string; color?: string }>([[null, { label: tr('Не заполнено') }]]);
  const ids = keys.filter((k): k is string => k !== null);
  const { field } = g;
  const kind = kindOf(field);
  const put = (list: Iterable<{ id: string; name: string }>) => { for (const x of list) out.set(x.id, { label: x.name }); };
  if (g.step) for (const k of ids) out.set(k, { label: stepLabel(k, g.step) });
  else if (kind === 'bool') put([{ id: 'true', name: tr('Да') }, { id: 'false', name: tr('Нет') }]);
  else if (kind === 'list' || kind === 'multi') for (const o of field.options ?? []) out.set(o.id, { label: o.label, ...(o.color ? { color: o.color } : {}) });
  else if (kind === 'user' || kind === 'team') put(await db<{ id: string; name: string }[]>`select id, name from ${db(kind === 'user' ? 'users' : 'teams')} where id::text = any(${ids})`);
  else if (kind === 'link') put(Object.entries(await labelsFor(db, p.user, [{ ...field, id: 'x' } as FieldDef], [{ x: ids }])).map(([id, name]) => ({ id, name })));
  else if (field.pick === 'base') {
    for (const b of await db<{ id: string; name: string }[]>`select id, name from bases where id::text = any(${ids})`) out.set(b.id, { label: baseGrant(p.user.access, b.id).view === 'none' ? tr('База, которая вам не открыта') : b.name });
  } else if (field.pick && PICK[field.pick]) put(await db<{ id: string; name: string }[]>`select id, name from ${db(PICK[field.pick])} where id::text = any(${ids})`);
  else if (p.s.labels) put(Object.entries(await p.s.labels(db, field.id, ids)).map(([id, name]) => ({ id, name })));
  for (const k of ids) if (!out.has(k)) out.set(k, { label: kind === 'text' && !field.pick || kind === 'currency' ? k : tr('Удалено') });
  return out;
}

/**
 * Подпись группы по тексту это значение строки: отчёт по имени клиента отдаёт весь столбец. Поэтому каждая подпись на счету как строка в списке,
 * и сверх предела роли её не показывают. Одинаковое значение у многих строк считается один раз.
 */
async function openKeys<K extends string | null>(db: Db, p: Prepared, g: Group, keys: K[]): Promise<{ keys: K[]; limit: string | null }> {
  const texts = keys.filter((k) => k !== null) as string[];
  if (!p.s.sight || g.step || g.field.pick || kindOf(g.field) !== 'text' || !texts.length) return { keys, limit: null };
  const rows = new Map((await afresh(db<{ k: string; id: string }[]>`select distinct on (k) k, id from (select ${g.sql} as k, ${p.s.id}::text as id from ${p.s.from} where ${p.where} and ${within(db, p, p.range)}) x where k = any(${texts}) order by k, id`)).map((r) => [r.k, r.id]));
  const seen = await takeViews(db, p.user, p.s.sight.base, p.s.sight.grant, 'list', texts.flatMap((k) => rows.get(k) ?? []));
  if (seen.limit && !seen.ids.size) throw new AppError(429, 'limit', seen.limit.text);
  return { keys: keys.filter((k) => k === null || seen.ids.has(rows.get(k)!)), limit: seen.limit?.text ?? null };
}

// ——— Отчёт ———

/** Все шаги дат подряд, чтобы на графике были и пустые дни. */
function dates(range: Range | null, step: DateStep, known: (string | null)[]): string[] {
  const own = known.filter((k): k is string => k !== null).sort();
  const from = range ? startOf(range.from, step) : own[0];
  const to = range ? range.to : own.at(-1);
  const out: string[] = [];
  if (!from || !to) return out;
  for (let d = from; d <= to; d = nextStep(d, step)) {
    if (out.length >= POINTS_MAX) throw bad(tr('За этот период получается слишком много точек. Выберите недели или месяцы'));
    out.push(d);
    // Последний шаг: у 31.12.9999 следующего нет.
    if (d === to) break;
  }
  return out;
}

/** Кого показать в сравнении, даже если за период он ничего не сделал: тех, у кого своя цель и чьё имя человеку открыто. */
async function planned(db: Db, p: Prepared, field: SourceField, keys: string[]): Promise<string[]> {
  if (!keys.length) return [];
  const everyone = isAdmin(p.user.access) || !!p.s.everyone;
  const reach = reachOf(p.user.access);
  const list = kindOf(field) === 'user'
    ? await db`select id from users where id::text = any(${keys}) and status = 'active' and (${everyone} or id = ${p.user.id} or team_id = any(${reach}::uuid[]))`
    : await db`select id from teams where id::text = any(${keys}) and archived_at is null and (${everyone} or id = any(${reach}::uuid[]))`;
  return list.map((x) => x.id as string);
}

export async function runReport(db: Db, user: SessionUser, config: ReportConfig, override?: Partial<Period>): Promise<ReportResult> {
  const p = await prepare(db, user, config, override);
  const { groups, values, s } = p;
  if (config.view === 'line' && groups[0] && !groups[0].step) throw bad(tr('Линия строится по датам: первой группой выберите дату'));
  const money = new Money(p.target, config.rateSetId);
  const now = await collect(db, p, p.range);
  const before = p.prev ? await collect(db, p, p.prev) : null;
  const cellsOf = (a: Acc | null | undefined, whole: Acc): Cell[] => values.map((v, i) => money.cell(v, (a ?? emptyAcc(values.length)).values[i], v.measure.fn, a?.all ?? 0, whole.all));
  const good = (m: Measure) => m.good ?? 'up';
  const goal = config.goal && values.some((v) => v.measure.id === config.goal!.measure) ? config.goal : null;

  const out: ReportResult = {
    view: config.view, source: config.source, range: p.range, prevRange: p.prev, groups: groups.map((g) => ({ field: g.field, ...(g.step ? { step: g.step } : {}) })),
    measures: values.map(({ measure: m, column }) => ({ id: m.id, name: m.name, fn: m.fn, field: column?.field ?? null, good: good(m) })),
    rows: [], columns: [], rest: null, total: cellsOf(now.total, now.total), prevTotal: before && cellsOf(before.total, before.total), goal: null, funnel: null,
    rates: null, missing: null, hidden: p.hidden, partial: !isAdmin(p.user.access) && s.everyone === false, count: now.total.all, may: { export: s.mayExport },
  };
  if (config.view === 'funnel') out.funnel = await funnel(db, p);
  if (goal) out.goal = goalFor(goal, '*', p.range);

  if (groups.length) {
    const [g, h] = groups;
    let keys: (string | null)[] = [...now.first.keys()].map((k) => (k === NULL ? null : k));
    const at = (k: string | null) => now.first.get(keyOf(k));
    let past = new Map<string | null, string | null>();
    if (g.step) {
      const line = dates(p.range, g.step, keys);
      // Прошлый период накладывается по порядку: первый день к первому дню.
      if (p.prev) past = new Map(line.map((d, i) => [d, nextStep(startOf(p.prev!.from, g.step!), g.step!, i)]));
      keys = [...line, ...(keys.includes(null) ? [null] : [])];
    } else if (config.view === 'rating') {
      keys = keys.filter((k) => k !== null);
      const own = goal ? [...new Set(goal.plan.map((x) => x.key))].filter((k) => k !== '*' && !keys.includes(k)) : [];
      keys.push(...(await planned(db, p, g.field, own)));
    }
    const names = await labelKeys(db, p, g, keys);
    const rank = (k: string | null) => weight(money.cell(values[0], (at(k) ?? emptyAcc(values.length)).values[0], values[0].measure.fn, at(k)?.all ?? 0, now.total.all), p.target);
    const byName = (a: string | null, b: string | null) => (a === null ? 1 : b === null ? -1 : g.field.options ? order(g.field, a) - order(g.field, b) : names.get(a)!.label.localeCompare(names.get(b)!.label, locale()));
    const down = config.view === 'rating' && good(values[0].measure) === 'down';
    if (!g.step) keys.sort(config.sort === 'name' ? byName : (a, b) => { const [x, y] = [rank(a), rank(b)]; return x === y ? byName(a, b) : down ? x - y : y > x ? 1 : -1; });

    const limit = g.step || config.view === 'rating' ? Math.max(config.limit, g.step ? POINTS_MAX + 1 : 500) : config.limit;
    // Одна лишняя группа вместо «Остальные: 1» честнее.
    const fits = await openKeys(db, p, g, keys.length > limit + 1 ? keys.slice(0, limit) : keys);
    const shown = fits.keys;
    const own = new Set(shown);
    const tail = keys.filter((k) => !own.has(k));
    out.limit = fits.limit;
    const rowOf = (k: string | null): ResultRow => {
      const was = before && (g.step ? (past.has(k) ? before.first.get(keyOf(past.get(k)!)) : undefined) : before.first.get(keyOf(k)));
      return { key: k, ...names.get(k)!, cells: cellsOf(at(k), now.total), ...(before ? { prev: cellsOf(was, before.total) } : {}), ...(g.step && k && k > p.today && !p.ahead ? { future: true } : {}) };
    };
    out.rows = shown.map(rowOf);
    const rest = tail.length ? join(tail.flatMap((k) => at(k) ?? []), values.length) : null;
    if (rest) out.rest = { key: REST, label: tr('Остальные: {n}', { n: tail.length }), count: tail.length, cells: cellsOf(rest, now.total), ...(before ? { prev: cellsOf(join(tail.flatMap((k) => before.first.get(keyOf(k)) ?? []), values.length), before.total) } : {}) };

    if (h) {
      let second: (string | null)[] = [...now.second.keys()].map((k) => (k === NULL ? null : k));
      const labels = await labelKeys(db, p, h, second);
      if (h.step) second = [...dates(p.range, h.step, second), ...(second.includes(null) ? [null] : [])];
      for (const k of second) if (k && h.step && !labels.has(k)) labels.set(k, { label: stepLabel(k, h.step) });
      const size = (k: string | null) => weight(money.cell(values[0], (now.second.get(keyOf(k)) ?? emptyAcc(values.length)).values[0], values[0].measure.fn, now.second.get(keyOf(k))?.all ?? 0, now.total.all), p.target);
      if (!h.step) second.sort((a, b) => (h.field.options && config.view !== 'table' ? (a === null ? 1 : b === null ? -1 : order(h.field, a) - order(h.field, b)) : size(b) - size(a)));
      const max = h.step ? POINTS_MAX : (COLUMNS_MAX[config.view] ?? 200);
      const open = await openKeys(db, p, h, second.length > max + 1 ? second.slice(0, max) : second);
      const head = open.keys;
      const rare = second.filter((k) => !head.includes(k));
      out.limit ??= open.limit;
      const column = (k: string | null): ReportResult['columns'][number] => ({ key: k, ...labels.get(k)!, cells: cellsOf(now.second.get(keyOf(k)), now.total) });
      out.columns = head.map(column);
      if (rare.length) out.columns.push({ key: REST, label: tr('Остальные: {n}', { n: rare.length }), cells: cellsOf(join(rare.flatMap((k) => now.second.get(keyOf(k)) ?? []), values.length), now.total) });
      const parts = (own: (string | null)[]): Record<string, Cell[]> => Object.fromEntries([...head.map((k) => [k, [k]] as const), ...(rare.length ? [[REST, rare] as const] : [])].flatMap(([key, list]) => {
        const got = own.flatMap((a) => list.flatMap((b) => now.cells.get(keyOf(a, b)) ?? []));
        return got.length ? [[key ?? '', cellsOf(got.length === 1 ? got[0] : join(got, values.length), now.total)] as const] : [];
      }));
      out.rows.forEach((r, i) => (r.parts = parts([shown[i]])));
      if (out.rest) out.rest.parts = parts(tail);
    }
    if (config.view === 'rating') {
      const scores = out.rows.map((r) => weight(r.cells[0], p.target));
      out.rows.forEach((r, i) => {
        // Одному сравниваться не с кем: первое место из одного ничего не значит.
        r.place = out.rows.length > 1 && scores[i] !== -Infinity ? 1 + scores.filter((x) => (down ? x < scores[i] : x > scores[i])).length : null;
        if (goal) r.goal = goalFor(goal, r.key!, p.range);
      });
      if (goal) out.goal = out.rows.reduce<number | null>((sum, r) => (r.goal === null || r.goal === undefined ? sum : (sum ?? 0) + r.goal), null);
    }
    if (now.cut) throw bad(tr('Групп больше {n}. Добавьте условие или сгруппируйте по другому полю', { n: GROUPS_MAX }));
  }
  if (goal && out.goal !== null) {
    // Цель написана в обычных единицах, а суммы в ответе идут в минимальных.
    const v = values.find((x) => x.measure.id === goal.measure)!;
    const code = p.target ?? v.code;
    // Без валюты и суммы в ответе идут обычными числами.
    if (code && v.column && kindOf(v.column.field) === 'money') {
      out.goal = toMinor(out.goal, code);
      for (const r of out.rows) if (r.goal !== null && r.goal !== undefined) r.goal = toMinor(r.goal, code);
    }
  }
  // Воронка считает записи, а не показатели: курсы к ней не относятся.
  if (config.view !== 'funnel') Object.assign(out, { rates: money.used(values), missing: money.missing(values, now.total) });
  return out;
}
const order = (field: SourceField, k: string) => { const i = field.options!.findIndex((o) => o.id === k); return i < 0 ? 1e6 : i; };

function stagesOf(p: Prepared): { id: string; label: string }[] {
  const { funnel: fu } = p.config;
  const known = p.s.info.stages.find((x) => x.field === fu?.field);
  if (!fu || !known || !p.s.funnel) throw closed();
  return fu.stages.flatMap((id) => known.list.find((x) => x.id === id) ?? []);
}
async function funnel(db: Db, p: Prepared): Promise<FunnelStage[]> {
  const stages = stagesOf(p);
  const { reach, now } = p.s.funnel!(p.config.funnel!.field, stages.map((x) => x.id));
  const list = await afresh(db<{ reach: number | null; now: number | null; n: number }[]>`select reach, now, count(*) as n from (select ${reach} as reach, ${now} as now from ${p.s.from} where ${p.where} and ${within(db, p, p.range)}) x group by 1, 2`);
  const color = (id: string) => p.s.columns.get(p.config.funnel!.field)?.field.options?.find((o) => o.id === id)?.color;
  const sum = (test: (x: { reach: number | null; now: number | null }) => boolean) => list.filter(test).reduce((a, x) => a + Number(x.n), 0);
  return stages.map((x, i) => ({ key: x.id, label: x.label, ...(color(x.id) ? { color: color(x.id) } : {}), count: sum((r) => (r.reach ?? 0) > i), now: sum((r) => r.now === i + 1) }));
}

// ——— Записи за числом ———

export interface DrillQuery {
  /** Ключи групп по порядку. undefined: любая группа, null: поле не заполнено. */
  keys: (string | null | undefined)[];
  measure?: string;
  /** Этап воронки: кто до него дошёл. */
  stage?: string;
  limit: number;
  offset: number;
}
export async function drillReport(db: Db, user: SessionUser, config: ReportConfig, q: DrillQuery, override?: Partial<Period>): Promise<DrillResult> {
  const p = await prepare(db, user, config, override);
  const { s } = p;
  const v = q.measure ? p.values.find((x) => x.measure.id === q.measure) : p.values[0];
  if (!v) throw closed();
  const keys = p.groups.map((g, i) => {
    const k = q.keys[i];
    if (k === undefined) return db``;
    if (g.field.many) return k === null ? db`and cardinality(${g.sql}) = 0` : db`and ${k} = any(${g.sql})`;
    return k === null ? db`and ${g.sql} is null` : db`and ${g.sql} = ${k}`;
  });
  let stage = db``;
  if (q.stage) {
    const list = stagesOf(p).map((x) => x.id);
    if (!list.includes(q.stage)) throw closed();
    stage = db`and ${s.funnel!(config.funnel!.field, list).reach} > ${list.indexOf(q.stage)}`;
  }
  const where = f(db`${p.where} and ${within(db, p, p.range)} ${all(db, keys)} ${v.test ? db`and ${v.test}` : db``} ${v.column ? db`and ${v.column.sql} is not null` : db``} ${stage}`);
  const [{ total }] = await afresh(db<{ total: number }[]>`select count(*) as total from ${s.from} where ${where}`);
  const shown = [...new Map([p.date, ...p.groups.map((g) => s.columns.get(g.field.id)!), ...(v.column ? [v.column] : [])].map((c) => [c.field.id, c])).values()];
  const near = v.column?.field.currencyField ? s.columns.get(v.column.field.currencyField) : undefined;
  const read = near && !shown.includes(near) ? [...shown, near] : shown;
  const list = await afresh(db`select ${s.id}::text as id ${read.map((c, i) => db`, ${c.sql} as ${db(`x${i}`)}`)} from ${s.from} where ${where} order by ${s.order} limit ${q.limit} offset ${q.offset}`);
  const seen = s.sight ? await takeViews(db, user, s.sight.base, s.sight.grant, 'list', list.map((r) => r.id as string)) : null;
  if (seen?.limit && !seen.ids.size) throw new AppError(429, 'limit', seen.limit.text);
  const open = seen ? list.filter((r) => seen.ids.has(r.id)) : list;
  const titles = await s.present(db, open.map((r) => r.id));
  const items = open.map((r) => ({
    id: r.id as string, title: titles.get(r.id)?.title ?? '…', link: titles.get(r.id)?.link ?? null,
    data: Object.fromEntries(read.flatMap((c, i) => {
      const x = r[`x${i}`] as Json | Date | undefined;
      return x === null || x === undefined ? [] : [[c.field.id, x instanceof Date ? x.toISOString() : x]];
    })) as RowData,
  }));
  const fields = shown.map((c) => c.field);
  const labels: Record<string, string> = await labelsFor(db, user, fields.filter((x) => kindOf(x) === 'link'), items.map((r) => r.data));
  for (const c of p.groups) if (s.labels && !c.field.options) Object.assign(labels, await s.labels(db, c.field.id, items.flatMap((r) => (typeof r.data[c.field.id] === 'string' ? [r.data[c.field.id] as string] : []))));
  return { total: Number(total), fields, items: items as DrillResult['items'], labels };
}

/** Личные поля в отчёте: просмотр попадает в журнал, как и просмотр самой базы. */
export async function auditReport(sql: Sql, user: SessionUser, config: ReportConfig): Promise<void> {
  if (config.source !== 'base' || !config.of) return;
  const s = await getSource('base').open(sql, user, config.of);
  const used = new Set([config.period.field, ...config.groups.map((g) => g.field), ...config.measures.flatMap((m) => [m.field, ...fieldsInFilter(m.filter)]), ...fieldsInFilter(config.filter), config.funnel?.field]);
  const fields = s.sight!.fields.filter((x) => used.has(x.id) && x.personal);
  if (fields.length) await auditPersonal(sql, user, { ...s.sight!, fields }, 'base', s.sight!.base.id, s.sight!.base.name);
}

