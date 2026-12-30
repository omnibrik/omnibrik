// Одно и то же число в отчёте, списке операций, сводке, бюджете, движении денег и выгрузке. Своя модель считает его отдельно.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import ExcelJS from 'exceljs';
import { emptyReport, goalFor, previousRange, rangeOf, type DateStep, type PeriodKind, type ReportConfig, type ReportResult } from '@crm/shared/report';
import { ratesChanged } from '../src/core/rates.ts';
import { testApp, type Client, type TestApp } from './helpers.ts';
import { ok } from './motivation-kit.ts';

let t: TestApp;
let [fin, dir]: Client[] = [];
let base = '';
/** Пояс, где сейчас другой день, чем в Гринвиче: полсуток туда или обратно. */
const ZONE = new Date().getUTCHours() >= 10 ? 'Pacific/Kiritimati' : 'Pacific/Pago_Pago';
const local = (d: Date) => d.toLocaleDateString('sv-SE', { timeZone: ZONE });
const TODAY = local(new Date());
let state = Number(process.env.CHECK_SEED ?? 77);
const random = () => ((state = (Math.imul(state, 1103515245) + 12345) >>> 0) / 2 ** 32);
const upTo = (n: number) => Math.floor(random() * n);
const shift = (d: string, n: number) => new Date(Date.parse(d) + n * 86_400_000).toISOString().slice(0, 10);
/** Сколько долларов стоит единица и сколько у неё знаков. */
const COIN = { USD: [1, 100], EUR: [1.17, 100], JPY: [0.0064, 1], KWD: [3.25, 1000] } as const;
type Code = keyof typeof COIN;
const CODES = Object.keys(COIN) as Code[];
const dollars = (n: number, c: Code) => Math.round((n / COIN[c][1]) * COIN[c][0] * 100 + 1e-9);
interface Item { day: string; code: Code; amount: number }
const rows: Item[] = [];
const ops: (Item & { kind: string; category: string; dead: boolean })[] = [];
const FIRST = { monday: 1, sunday: 0, saturday: 6 };
const startOf = (d: string, step: DateStep, first: keyof typeof FIRST) => {
  const [y, m] = [d.slice(0, 4), Number(d.slice(5, 7))];
  if (step === 'week') for (let x = d; ; x = shift(x, -1)) if (new Date(x).getUTCDay() === FIRST[first]) return x;
  return { day: d, month: `${d.slice(0, 7)}-01`, quarter: `${y}-${['01', '04', '07', '10'][Math.ceil(m / 3) - 1]}-01`, year: `${y}-01-01` }[step];
};

before(async () => {
  t = await testApp();
  [fin, dir] = [await t.user({ roles: ['finance'] }), await t.user({ roles: ['findir'] })];
  await t.sql`insert into settings (key, value) values ('workdays', ${t.sql.json({ timezone: ZONE })})`;
  ok(await dir.put('/finance/main', { currency: 'USD' }));
  ok(await dir.post('/finance/currencies', { codes: ['JPY', 'KWD'] }));
  const [set] = await t.sql`select id from rate_sets where key = 'main'`;
  for (const c of CODES.slice(1)) await t.sql`insert into rates (set_id, code, rate, at) values (${set.id}, ${c}, ${COIN[c][0]}, now() - interval '900 days')`;
  await t.sql.begin((tx) => ratesChanged(tx));
  await t.settle();
  base = ok(await t.admin.post('/bases', { name: 'Сделки' })).id;
  await t.sql`update fields set required = false where base_id = ${base}`;
  await t.sql`insert into fields (id, base_id, name, type, config, position) values ('c_sum', ${base}, 'Сумма', 'money', '{"currencyField":"c_cur"}', 1), ('c_cur', ${base}, 'Валюта', 'currency', '{}', 2), ('c_at', ${base}, 'Когда', 'datetime', '{}', 3)`;
  const made = Array.from({ length: 400 }, () => {
    // Половина рядом с полуночью компании: на ней и видно чужой пояс.
    const at = new Date(Date.now() - upTo(380 * 86_400) * 1000);
    if (random() < 0.5) at.setTime(at.getTime() - ((at.getTime() - Date.parse(`${local(at)}T00:00:00Z`)) % 86_400_000) + (upTo(3) - 1) * 60_000 - (ZONE === 'Pacific/Kiritimati' ? 14 : -11) * 3_600_000);
    const code = CODES[upTo(4)];
    return { at, code, amount: 1 + upTo(5_000_000) };
  }).filter((x) => x.at.getTime() < Date.now());
  for (const x of made) rows.push({ day: local(x.at), code: x.code, amount: x.amount });
  await t.sql`insert into rows (base_id, no, data) select ${base}, i, d::jsonb from unnest(${made.map((x) => JSON.stringify({ c_sum: x.amount, c_cur: x.code, c_at: x.at.toISOString() }))}::text[]) with ordinality x(d, i)`;

  const accounts: Record<string, string> = {};
  for (const c of CODES) accounts[c] = ok(await dir.post('/finance/accounts', { name: `Счёт ${c}`, currency: c })).id;
  const cats = { income: await t.id('categories', 'sales'), expense: await t.id('categories', 'other_expense').catch(async () => (await t.sql`select id from categories where kind = 'expense' and key is distinct from 'salary' limit 1`)[0].id) };
  for (let i = 0; i < 160; i++) {
    const [kind, code] = [random() < 0.6 ? 'income' : 'expense', CODES[upTo(4)]] as ['income' | 'expense', Code];
    const x = { kind, code, category: cats[kind], day: shift(TODAY, -upTo(random() < 0.5 ? 28 : 200)), amount: 1 + upTo(900_000), dead: random() < 0.1 };
    const id = ok(await fin.post('/finance/operations', { kind, date: x.day, accountId: accounts[code], categoryId: x.category, amount: x.amount / COIN[code][1] })).id as string;
    if (x.dead) ok(await fin.post(`/finance/operations/${id}/cancel`, { reason: 'Проверка' }));
    ops.push(x);
  }
});
after(async () => {
  ok(await t.admin.put('/choices/weekStart', { value: 'monday' }));
  await t.close();
});

const sum = { id: 's', name: 'Сумма', fn: 'sum', field: 'c_sum' } as const;
const config = (source: string, of: string | null, more: Partial<ReportConfig>): ReportConfig => ({ ...emptyReport(source, of), view: 'table', limit: 500, sort: 'name', period: { field: null, kind: 'all' }, measures: [sum], ...more }) as ReportConfig;
const run = async (c: ReportConfig) => ok(await t.admin.post('/data/reports/run', { config: c })) as ReportResult;
const total = (list: Item[]) => {
  const by = new Map<Code, number>();
  for (const x of list) by.set(x.code, (by.get(x.code) ?? 0) + x.amount);
  return [...by].map(([c, v]) => ({ c, v })).sort((a, b) => a.c.localeCompare(b.c));
};

test('группы по дням, неделям, месяцам, кварталам и годам сходятся с моделью и в сумме дают итог', async () => {
  for (const first of Object.keys(FIRST) as (keyof typeof FIRST)[]) {
    ok(await t.admin.put('/choices/weekStart', { value: first }));
    for (const step of ['day', 'week', 'month', 'quarter', 'year'] as const) {
      if (first !== 'monday' && step !== 'week') continue;
      const r = await run(config('base', base, { currency: null, groups: [{ field: 'c_at', step }] }));
      const expected = new Map<string, Item[]>();
      for (const x of rows) expected.set(startOf(x.day, step, first), [...(expected.get(startOf(x.day, step, first)) ?? []), x]);
      const got = r.rows.filter((x) => x.cells[0].length && x.cells[0].some((a) => a.v));
      assert.deepEqual(got.map((x) => [x.key, x.cells[0]]), [...expected].sort(([a], [b]) => a.localeCompare(b)).map(([k, list]) => [k, total(list)]), `${first}, ${step}`);
      assert.deepEqual(r.total[0], total(rows), `${first}, ${step}: итог`);
    }
  }
});

test('прошлый период такой же длины, а незаконченный сравнивается с той же частью прошлого', async () => {
  for (const first of ['sunday', 'monday'] as const) {
    ok(await t.admin.put('/choices/weekStart', { value: first }));
    for (const [kind, len] of [['week', 7], ['days7', 7], ['days30', 30]] as const) {
      const r = await run(config('base', base, { currency: null, period: { field: 'c_at', kind }, compare: 'prev' }));
      const from = kind === 'week' ? startOf(TODAY, 'week', first) : shift(TODAY, 1 - len);
      const days = Math.round((Date.parse(TODAY) - Date.parse(from)) / 86_400_000) + 1;
      const within = (a: string, b: string) => total(rows.filter((x) => x.day >= a && x.day <= b));
      assert.deepEqual([r.total[0], r.prevTotal![0]], [within(from, shift(from, len - 1)), within(shift(from, -len), shift(from, -len + days - 1))], `${kind}, ${first}`);
    }
  }
  ok(await t.admin.put('/choices/weekStart', { value: 'monday' }));
});

test('даты прошлого периода: високосный февраль, разная длина месяцев, концы недель', () => {
  const prev = (kind: PeriodKind, today: string, compare: 'prev' | 'year') => {
    const x = previousRange({ kind }, rangeOf({ kind }, today)!, compare, today);
    return [x.from, x.to];
  };
  assert.deepEqual(prev('last_month', '2029-03-10', 'year'), ['2028-02-01', '2028-02-29'], 'в феврале прошлого года был лишний день');
  assert.deepEqual(prev('last_month', '2028-03-10', 'year'), ['2027-02-01', '2027-02-28']);
  assert.deepEqual(prev('last_month', '2026-04-10', 'prev'), ['2026-02-01', '2026-02-28']);
  assert.deepEqual(prev('month', '2026-03-30', 'prev'), ['2026-02-01', '2026-02-28'], '30 марта против всего короткого февраля');
  assert.deepEqual(prev('month', '2026-03-10', 'prev'), ['2026-02-01', '2026-02-10']);
  assert.deepEqual(prev('quarter', '2026-12-31', 'year'), ['2025-10-01', '2025-12-31']);
  const custom = previousRange({ kind: 'custom' }, { from: '2028-02-10', to: '2028-02-28' }, 'year', '2028-06-01');
  assert.deepEqual(custom, { from: '2027-02-10', to: '2027-02-28' });
  // Цель на неделю и на месяц: сумма дневных долей равна целой цели.
  for (const [per, from, to] of [['week', '2026-12-28', '2027-01-03'], ['month', '2028-02-01', '2028-02-29'], ['quarter', '2026-10-01', '2026-12-31']] as const) {
    const goal = { measure: 's', per, plan: [{ key: '*', from: '2020-01-01', value: 1000 }] };
    let days = 0;
    for (let d: string = from; d <= to; d = shift(d, 1)) days += goalFor(goal, '*', { from: d, to: d })!;
    assert.ok(Math.abs(days - 1000) < 1e-6 && Math.abs(goalFor(goal, '*', { from, to })! - 1000) < 1e-9, per);
  }
});

test('операции: отчёт, список, сводка, бюджет, движение денег и файл показывают одно число', async () => {
  const [from, to] = [`${TODAY.slice(0, 7)}-01`, TODAY];
  const inMain = (kind: string, a: string, b: string) => ops.filter((o) => !o.dead && o.kind === kind && o.day >= a && o.day <= b).reduce((s, o) => s + dollars(o.amount, o.code), 0);
  const [income, expense] = [inMain('income', from, to), inMain('expense', from, to)];
  const list = ok(await fin.get(`/finance/operations?from=${from}&to=${to}`));
  assert.deepEqual([list.totals.income, list.totals.expense], [income, expense], 'список операций');
  const over = ok(await fin.get('/finance/overview'));
  assert.deepEqual([over.month, over.flow.income, over.flow.expense], [TODAY.slice(0, 7), income, expense], 'сводка');
  const plan = ok(await fin.get(`/finance/budget?month=${TODAY.slice(0, 7)}`)).items as { kind: string; fact: number }[];
  assert.deepEqual(['income', 'expense'].map((k) => plan.filter((c) => c.kind === k).reduce((s, c) => s + c.fact, 0)), [income, expense], 'бюджет');
  const flow = ok(await fin.get(`/finance/cashflow?from=${TODAY.slice(0, 7)}&to=${TODAY.slice(0, 7)}`));
  assert.deepEqual([flow.income[0], flow.expense[0], flow.net[0]], [income, expense, income - expense], 'движение денег');
  const money = { id: 's', name: 'Сумма', fn: 'sum', field: 'amount' } as const;
  const only = (kind: string) => ({ match: 'all' as const, items: [{ id: 'c', field: 'type', op: 'eq' as const, value: kind }] });
  const byDay = await run(config('operations', null, { filter: only('income'), measures: [money], period: { field: 'date', kind: 'month' }, groups: [{ field: 'date', step: 'day' }] }));
  assert.equal(byDay.total[0][0]?.v ?? 0, income, 'отчёт');
  assert.equal(byDay.rows.reduce((s, r) => s + (r.cells[0][0]?.v ?? 0), 0), income, 'по дням');

  const id = ok(await t.admin.post('/reports', { name: 'Доход', config: config('operations', null, { filter: only('income'), measures: [money], groups: [{ field: 'date', step: 'month' }] }) })).id as string;
  const x = await t.app.inject({ method: 'POST', url: `/api/data/reports/${id}/export`, headers: { cookie: t.admin.cookie, 'x-crm': '1' }, payload: {} });
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(x.rawPayload as never);
  const cells: unknown[][] = [];
  book.worksheets[0].eachRow((r) => void cells.push((r.values as unknown[]).slice(1)));
  const all = inMain('income', '2000-01-01', '2100-01-01');
  const saved = ok(await t.admin.post(`/data/reports/${id}/run`, {})) as ReportResult;
  assert.equal(saved.total[0][0].v, all);
  assert.equal(Math.round(cells.slice(1, 1 + saved.rows.length).reduce((s, r) => s + Number(r[1] ?? 0), 0) * 100), all, `файл: ${JSON.stringify(cells.slice(-2))}`);
});

test('разные валюты в одной: каждая строка посчитана точно, сумма строк расходится с итогом меньше чем на полцента за строку', async () => {
  const r = await run(config('base', base, { currency: 'USD', groups: [{ field: 'c_cur' }] }));
  const parts = total(rows).map((x) => [x.c, dollars(x.v, x.c)] as const);
  assert.deepEqual(new Map(r.rows.map((x) => [x.key, x.cells[0][0].v])), new Map(parts));
  assert.ok(Math.abs(r.total[0][0].v - parts.reduce((s, [, v]) => s + v, 0)) <= parts.length / 2);
});

test('порог «сумма больше 1000» считает деньги по курсу, а рядом с выбранной валютой её собственные', async () => {
  const count = { id: 'n', name: 'Сколько', fn: 'count', field: null } as const;
  const over = async (...items: object[]) => (await run(config('operations', null, { view: 'number', measures: [count], filter: { match: 'all', items: items.map((x, i) => ({ id: String(i), ...x })) } as never }))).total[0][0]?.v ?? 0;
  const live = ops.filter((o) => !o.dead);
  const more = { field: 'amount', op: 'gt', value: 100_000 };
  assert.equal(await over(more), live.filter((o) => dollars(o.amount, o.code) > 100_000).length);
  assert.notEqual(await over(more), live.filter((o) => o.amount / COIN[o.code][1] > 1000).length, 'данные отличают одно от другого');
  for (const code of CODES) assert.equal(await over({ field: 'currency', op: 'eq', value: code }, more), live.filter((o) => o.code === code && o.amount / COIN[code][1] > 1000).length, code);
  // Начисления: 900 EUR это 1 053 $, а 2 000 иен это 12,80 $.
  for (const [amount, currency] of [[90_000, 'EUR'], [2000, 'JPY'], [100_000, null], [100_001, null]] as const) await t.sql`insert into accruals (user_id, kind, amount, currency, date) values (${fin.id}, 'bonus', ${amount}, ${currency}, ${TODAY})`;
  const r = await run(config('accruals', null, { view: 'number', measures: [count], filter: { match: 'all', items: [{ id: 'a', ...more }] } as never }));
  assert.equal(r.total[0][0].v, 2);
});

test('сменили часовой пояс: рассылка отчёта сразу переезжает на то же время нового пояса', async () => {
  const id = ok(await t.admin.post('/reports', { name: 'Утренний', config: config('operations', null, { measures: [{ id: 's', name: 'Сумма', fn: 'sum', field: 'amount' }] }) })).id as string;
  ok(await t.admin.put(`/reports/${id}/schedule`, { schedule: { every: 'day', day: 1, time: '10:00', roleIds: [await t.id('roles', 'findir')] } }));
  const at = async (zone: string) => (await t.sql`select next_at from reports where id = ${id}`)[0].next_at.toLocaleTimeString('en-GB', { timeZone: zone });
  assert.equal(await at(ZONE), '10:00:00');
  const { workdays } = ok(await t.admin.get('/settings')) as { workdays: object };
  ok(await t.admin.put('/settings', { workdays: { ...workdays, timezone: 'Europe/London' } }));
  await t.settle();
  assert.equal(await at('Europe/London'), '10:00:00');
});
