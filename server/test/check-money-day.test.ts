// День денег идёт по часам компании: на другом краю земли сейчас другое число, а у границы месяца и другой месяц.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { rateAt } from '../src/core/rates.ts';
import { addAccrual, openDay, postOperation } from '../src/core/ledger.ts';
import { emptyReport } from '@crm/shared/report';
import { testApp, type Client, type TestApp } from './helpers.ts';
import { ok } from './motivation-kit.ts';

let t: TestApp;
let [fin, dir]: Client[] = [];
const [utc, hour] = [new Date().toISOString().slice(0, 10), new Date().getUTCHours()];
/** Там сейчас не то число, что по Гринвичу. */
const zone = hour >= 10 ? 'Pacific/Kiritimati' : 'Pacific/Pago_Pago';
const today = new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(new Date());

before(async () => {
  t = await testApp();
  [fin, dir] = [await t.user({ roles: ['finance'] }), await t.user({ roles: ['findir'] })];
  ok(await dir.put('/finance/main', { currency: 'USD' }));
  ok(await dir.post('/finance/currencies', { codes: ['EUR'] }));
  await t.settle();
  ok(await t.admin.put('/settings', { workdays: { days: [1, 2, 3, 4, 5, 6, 7], from: '09:00', to: '18:00', holidays: [], timezone: zone } }));
});
after(() => t.close());

test('операция, начисление, курс и отчёт за сегодня берут число компании', async () => {
  assert.notEqual(today, utc);
  const account = ok(await dir.post('/finance/accounts', { name: 'Счёт', currency: 'USD' })).id;
  const category = await t.id('categories', 'sales');
  const op = await postOperation(t.sql, { kind: 'income', accountId: account, amount: 5000, categoryId: category, userId: null });
  const accrual = await addAccrual(t.sql, { userId: fin.id, kind: 'bonus', amount: 700, createdBy: null });
  assert.deepEqual([(await t.sql`select date from operations where id = ${op}`)[0].date, (await t.sql`select date from accruals where id = ${accrual}`)[0].date], [today, today]);
  assert.equal(ok(await fin.get('/finance/overview')).month, today.slice(0, 7));
  assert.equal(ok(await fin.get('/finance/overview')).flow.income, 5000);

  const report = { ...emptyReport('operations'), view: 'number' as const, period: { field: null, kind: 'today' as const }, measures: [{ id: 's', name: 'Сумма', fn: 'sum' as const, field: 'amount' }] };
  assert.equal(ok(await t.admin.post('/data/reports/run', { config: report })).total[0][0].v, 5000, 'период «сегодня»');
  const same = { ...report, period: { field: null, kind: 'all' as const }, filter: { match: 'all' as const, items: [{ id: 'd', field: 'date', op: 'eq' as const, value: { ref: 'today' } }] } };
  assert.equal(ok(await t.admin.post('/data/reports/run', { config: same })).total[0][0]?.v, 5000, 'условие «равно сегодня»');

  // Курс ввели только что: сегодняшняя операция его видит, вчерашняя нет.
  const set = ok(await dir.get('/finance/rates')).sets.find((s: any) => s.key === 'main').id;
  ok(await dir.put('/finance/rates', { setId: set, code: 'EUR', rate: '1.25' }));
  await t.settle();
  const day = (n: number) => new Date(Date.parse(`${today}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
  assert.deepEqual([(await rateAt(t.sql, 'EUR', 'USD', today)).rate, (await rateAt(t.sql, 'EUR', 'USD', day(-1))).rate], [1.25, null]);
  // Курс, введённый на прошлое число, действует в этот день по часам компании и не раньше.
  ok(await dir.put('/finance/rates', { setId: set, code: 'EUR', rate: '1.2', date: day(-5) }));
  assert.deepEqual(await Promise.all([-6, -5, -1].map(async (n) => (await rateAt(t.sql, 'EUR', 'USD', day(n))).rate)), [null, 1.2, 1.2]);
  assert.equal((await dir.put('/finance/rates', { setId: set, code: 'EUR', rate: '1.2', date: day(1) })).status, 400, 'на завтра курс не вводят');
});

test('зарплата: этот месяц и выплата сегодняшним числом', async () => {
  const account = ok(await dir.get('/finance/accounts')).find((a: any) => a.name === 'Счёт').id;
  const month = today.slice(0, 7);
  ok(await fin.post('/finance/accruals', { userId: dir.id, kind: 'bonus', amount: '10', month, comment: 'За работу' }));
  assert.equal((await t.sql`select date from accruals where user_id = ${dir.id}`)[0].date, today);
  const id = ok(await fin.post('/finance/payrolls', { month })).id;
  ok(await fin.post(`/finance/payrolls/${id}/review`));
  ok(await dir.post(`/finance/payrolls/${id}/approve`, { rev: ok(await dir.get(`/finance/payrolls/${month}`)).payroll.rev }));
  const { operationId } = ok(await fin.post(`/finance/payrolls/${id}/pay`, { accountId: account, date: today }));
  assert.equal((await t.sql`select date from operations where id = ${operationId}`)[0].date, today);
});

test('деньги задним числом: прошлый день остаётся собой, а будущий и день закрытого месяца становятся сегодняшним', async () => {
  const ago = (n: number) => new Date(Date.parse(`${today}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);
  const old = ago(70);
  const at = (day: string) => t.sql.begin((tx) => openDay(tx, day));
  assert.deepEqual([await at(ago(-3)), await at(today), await at(old)], [today, today, old]);
  await t.sql`insert into closed_months (month) values (${`${old.slice(0, 7)}-01`})`;
  assert.deepEqual([await at(old), await at(ago(140))], [today, ago(140)]);
});
