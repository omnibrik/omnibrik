// Остатки против своей модели на целых числах: случайные операции, переводы, отмены, прошлые даты, закрытые месяцы, архив счетов, две компании.
// Сколько действий: CHECK_STEPS (обычно 600), с какого числа начинать случайность: CHECK_SEED.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { ourToday } from '@crm/shared/zone';
import { testApp, type Client, type TestApp } from './helpers.ts';

let t: TestApp;
let fin: Client;
let dir: Client;
const ok = <T>(r: { status: number; body: T }): T => {
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
};
const STEPS = Number(process.env.CHECK_STEPS ?? 600);
let state = Number(process.env.CHECK_SEED ?? 20261229);
const random = () => ((state = (Math.imul(state, 1103515245) + 12345) >>> 0) / 2 ** 32);
const upTo = (n: number) => Math.floor(random() * n);
const pick = <T>(list: T[]): T => list[upTo(list.length)];

const DIGITS: Record<string, number> = { USD: 2, EUR: 2, JPY: 0, KWD: 3, USDT: 6, BTC: 8 };
/** Дробь a/b, округлённая до целого: половина вверх. */
const half = (a: bigint, b: bigint) => (2n * a + b) / (2n * b);
const scaled = (s: string): [bigint, bigint] => {
  const [a, b = ''] = s.split('.');
  return [BigInt(a + b), 10n ** BigInt(b.length)];
};
interface Rate { code: string; day: string; rate: string }
interface Op { id: string; kind: string; date: string; from: string; to: string | null; amount: bigint; got: bigint; main: bigint | null; dead: boolean }
const rates: Rate[] = [];
const ops: Op[] = [];
const accounts = new Map<string, { currency: string; company: string; opening: bigint; archived: boolean }>();
const closed = new Set<string>();
const today = ourToday();
const rateOn = (code: string, day: string): [bigint, bigint] | null => {
  if (code === 'USD') return [1n, 1n];
  // Внутри одного дня действует записанный последним.
  const list = rates.filter((r) => r.code === code && r.day <= day);
  const last = list.reduce<Rate | null>((a, b) => (a && a.day > b.day ? a : b), null);
  return last && scaled(last.rate);
};
const convert = (amount: bigint, from: string, to: string, day: string): bigint | null => {
  const [a, b] = [rateOn(from, day), rateOn(to, day)];
  if (!a || !b) return null;
  return half(amount * a[0] * b[1] * 10n ** BigInt(DIGITS[to]), a[1] * b[0] * 10n ** BigInt(DIGITS[from]));
};
const major = (n: bigint, code: string) => {
  const s = String(n).padStart(DIGITS[code] + 1, '0');
  return DIGITS[code] ? `${s.slice(0, -DIGITS[code])}.${s.slice(-DIGITS[code])}` : s;
};
const balanceOf = (id: string, before = '9999') => ops.filter((o) => !o.dead && o.date < before).reduce((s, o) => s + (o.from === id ? (o.kind === 'income' ? o.amount : -o.amount) : 0n) + (o.to === id ? o.got : 0n), accounts.get(id)!.opening);

let [sales, other, second, set] = ['', '', '', ''];
const day = () => {
  const d = new Date(Date.UTC(2026, upTo(12), 1 + upTo(28))).toISOString().slice(0, 10);
  return d > today ? today : d;
};
const newAccount = async (currency: string, company?: string) => {
  const opening = random() < 0.5 ? 0n : BigInt(upTo(1e6));
  const r = ok(await dir.post('/finance/accounts', { name: `Счёт ${accounts.size + 1}`, currency, opening: major(opening, currency), ...(company ? { companyId: company } : {}) }));
  accounts.set(r.id, { currency, company: company ?? 'main', opening, archived: false });
};

before(async () => {
  t = await testApp();
  fin = await t.user({ roles: ['finance'] });
  dir = await t.user({ roles: ['findir'] });
  await t.sql`insert into settings (key, value) values ('workdays', '{"timezone":"UTC"}') on conflict (key) do update set value = excluded.value`;
  ok(await dir.put('/finance/main', { currency: 'USD' }));
  await dir.post('/finance/currencies', { codes: ['EUR', 'JPY', 'KWD', 'USDT', 'BTC'] });
  await t.settle();
  [sales, other] = [await t.id('categories', 'sales'), await t.id('categories', 'Прочие расходы')];
  set = ok(await dir.get('/finance/rates')).sets.find((s: any) => s.key === 'main').id;
  second = ok(await dir.post('/finance/companies', { name: 'Вторая компания' })).id;
  await t.sql`update accounts set archived_at = now()`;
  // У KWD курса сначала нет: такие операции проходят, но в общий итог не входят.
  for (const [code, rate] of [['EUR', '1.0837'], ['JPY', '0.0066413'], ['USDT', '0.9993'], ['BTC', '97123.45']]) {
    ok(await dir.put('/finance/rates', { setId: set, code, rate, date: '2026-01-01', sure: true }));
    rates.push({ code, day: '2026-01-01', rate });
  }
  for (const currency of Object.keys(DIGITS)) await newAccount(currency);
  for (const currency of ['USD', 'EUR', 'JPY']) await newAccount(currency, second);
});
after(() => t.close());

async function step(): Promise<void> {
  const x = random();
  const live = [...accounts].filter(([, a]) => !a.archived).map(([id]) => id);
  if (x < 0.05) {
    const code = pick(['EUR', 'JPY', 'USDT', 'BTC', 'KWD']);
    const near: Record<string, number> = { EUR: 1.08, JPY: 0.0066, USDT: 1, BTC: 97000, KWD: 3.2 };
    const rate = (near[code] * (0.8 + random() * 0.4)).toPrecision(8);
    const d = random() < 0.3 ? today : day();
    ok(await dir.put('/finance/rates', { setId: set, code, rate, ...(d === today ? {} : { date: d }), sure: true }));
    rates.push({ code, day: d, rate: String(Number(rate)) });
  } else if (x < 0.08) {
    const m = `2026-${String(1 + upTo(11)).padStart(2, '0')}`;
    const act = closed.has(m) ? 'open' : 'close';
    ok(await dir.post(`/finance/months/${m}/${act}`));
    act === 'close' ? closed.add(m) : closed.delete(m);
  } else if (x < 0.1) await newAccount(pick(Object.keys(DIGITS)), random() < 0.3 ? second : undefined);
  else if (x < 0.14) {
    const id = pick(live);
    const r = await dir.post(`/finance/accounts/${id}/archive`);
    assert.equal(r.status, balanceOf(id) === 0n ? 200 : 409, 'в архив уходит только пустой счёт');
    if (r.status === 200) accounts.get(id)!.archived = true;
  } else if (x < 0.3 && ops.length) {
    const o = pick(ops);
    const r = await fin.post(`/finance/operations/${o.id}/cancel`, { reason: 'Проверка' });
    const may = !o.dead && !closed.has(o.date.slice(0, 7));
    assert.equal(r.status, may ? 200 : 409, JSON.stringify(r.body));
    if (may) o.dead = true;
  } else {
    const kind = pick(['income', 'income', 'expense', 'expense', 'transfer']);
    const [from, to] = [pick(live), pick(live)];
    if (kind === 'transfer' && from === to) return;
    const [a, b] = [accounts.get(from)!, accounts.get(to)!];
    const currency = random() < 0.35 ? pick(Object.keys(DIGITS)) : a.currency;
    const amount = BigInt(1 + upTo(random() < 0.05 ? 9e14 : random() < 0.3 ? 50 : 5e6));
    const date = day();
    const mainOf = (n: bigint) => convert(n, a.currency, 'USD', date);
    const own = currency === a.currency ? amount : convert(amount, currency, a.currency, date);
    const fixed = kind === 'transfer' && b.currency !== a.currency && random() < 0.5 ? BigInt(1 + upTo(5e6)) : null;
    const got = kind !== 'transfer' ? 0n : (fixed ?? (own === null ? null : b.currency === a.currency ? own : convert(own, a.currency, b.currency, date)));
    const inMain = own === null ? null : mainOf(own);
    // От ста триллионов единиц дробь курса уже не помещается в число: последняя цифра пересчёта у модели и у системы может разойтись.
    if ([amount, own, got, inMain].some((n) => n !== null && n > 10n ** 14n && n <= 9007199254740991n)) return;
    const r = await fin.post('/finance/operations', { kind, date, accountId: from, ...(kind === 'transfer' ? { toAccountId: to } : { categoryId: kind === 'income' ? sales : other }), amount: major(amount, currency), currency, ...(fixed ? { toAmount: major(fixed, b.currency) } : {}) });
    const fits = (n: bigint | null) => n !== null && n > 0n && n <= 9007199254740991n;
    const may = !closed.has(date.slice(0, 7)) && fits(own) && (kind !== 'transfer' || fits(got)) && (inMain === null || inMain <= 9007199254740991n);
    assert.equal(r.status === 200, may, JSON.stringify([r, kind, date, currency, String(amount), a.currency, b.currency, String(own), String(got)]));
    if (may) ops.push({ id: r.body.id, kind, date, from, to: kind === 'transfer' ? to : null, amount: own!, got: got!, main: inMain, dead: false });
  }
}

async function compare(): Promise<void> {
  for (const o of await t.sql`select id, amount, to_amount, main_amount, cancelled_at from operations`) {
    const m = ops.find((x) => x.id === o.id)!;
    assert.deepEqual([o.amount, o.to_amount ?? 0, o.main_amount, !!o.cancelled_at], [Number(m.amount), Number(m.got), m.main === null ? null : Number(m.main), m.dead], JSON.stringify([m.kind, m.date, accounts.get(m.from), m.to && accounts.get(m.to)], (_, v) => (typeof v === 'bigint' ? String(v) : v)));
  }
  const list = ok(await fin.get('/finance/accounts')) as any[];
  for (const [id, a] of accounts) assert.equal(list.find((x) => x.id === id).balance, Number(balanceOf(id)), `остаток, ${a.currency}`);
  // Движение денег: начало, обороты и конец каждого месяца, вся система и вторая компания отдельно.
  for (const company of [null, second]) {
    const flow = ok(await fin.get(`/finance/cashflow?from=2026-03&to=2026-12${company ? `&company=${company}` : ''}`));
    const mine = [...accounts].filter(([, a]) => !company || a.company === company);
    for (const currency of Object.keys(DIGITS)) {
      const own = mine.filter(([, a]) => a.currency === currency).map(([id]) => id);
      const at = (before: string) => Number(own.reduce((s, id) => s + balanceOf(id, before), 0n));
      const c = flow.currencies.find((x: any) => x.currency === currency) ?? { opening: 0, closing: flow.months.map(() => 0) };
      assert.deepEqual([c.opening, ...c.closing], ['2026-03-01', ...flow.months.map((m: string) => `${m}-99`)].map(at), `${currency}, ${company ? 'вторая компания' : 'все'}`);
    }
    const sum = (kind: string, m: string) => ops.filter((o) => !o.dead && o.kind === kind && o.date.startsWith(m) && mine.some(([id]) => id === o.from)).reduce((s, o) => s + (o.main ?? 0n), 0n);
    assert.deepEqual([flow.income, flow.expense], [flow.months.map((m: string) => Number(sum('income', m))), flow.months.map((m: string) => Number(sum('expense', m)))]);
    assert.deepEqual(flow.net, flow.months.map((_: string, i: number) => flow.income[i] - flow.expense[i]));
  }
  // Отчёт по операциям: сумма по дням равна итогу и списку операций.
  const config = { source: 'operations', of: null, filter: { match: 'all', items: [] }, period: { field: null, kind: 'custom', from: '2026-01-01', to: '2026-12-31' }, groups: [{ field: 'date', step: 'day' }], measures: [{ id: 'm', name: 'Итог', fn: 'sum', field: 'flow' }], view: 'table', currency: 'main', rateSetId: null, compare: 'none', goal: null, funnel: null, sort: 'value', limit: 500 };
  const r = ok(await t.admin.post('/data/reports/run', { config }));
  const total = Number(ops.filter((o) => !o.dead && o.kind !== 'transfer').reduce((s, o) => s + (o.kind === 'income' ? 1n : -1n) * (o.main ?? 0n), 0n));
  assert.equal(r.total[0][0]?.v ?? 0, total, 'итог отчёта');
  assert.equal(r.rows.reduce((s: number, x: any) => s + (x.cells[0][0]?.v ?? 0), 0), total, 'по дням столько же');
  const { totals } = ok(await fin.get('/finance/operations?limit=1&cancelled=0'));
  assert.deepEqual([totals.income - totals.expense, totals.live], [total, ops.filter((o) => !o.dead).length]);
}

test(`случайный прогон: ${STEPS} действий, остатки и отчёты сходятся с пересчётом с нуля`, async () => {
  for (let i = 1; i <= STEPS; i++) {
    await step();
    if (i % Math.ceil(STEPS / 4) === 0) await compare();
  }
});
