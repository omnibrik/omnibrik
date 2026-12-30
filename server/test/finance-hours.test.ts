import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { testApp, type Client, type TestApp } from './helpers.ts';
import { registerHours } from '../src/core/ledger.ts';
import { createRow } from '../src/core/rows.ts';
import { countFinal } from '../src/modules/finance/dismissal.ts';
import { hoursCost } from '../src/modules/finance/payroll.ts';

let t: TestApp;
let [fin, dir, ann, bob]: Client[] = [];
/** Одобренные и неодобренные часы по дням. */
const book = new Map<string, Record<string, [hours: number, waiting: number]>>();
const MONTH = '2026-11';
const ok = <T>(r: { status: number; body: T }): T => {
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
};
const sheet = async () => ok(await fin.get(`/finance/payrolls/${MONTH}`));
const line = async (c: Client) => (await sheet()).people.find((p: any) => p.userId === c.id);
const connect = () => registerHours(async (_db, userId, from, to) => {
  const days = Object.entries(book.get(userId) ?? {}).filter(([d]) => d >= from && d <= to).map(([, x]) => x);
  return { hours: days.reduce((s, d) => s + d[0], 0), waiting: days.reduce((s, d) => s + d[1], 0) };
});

before(async () => {
  t = await testApp();
  [fin, dir, ann, bob] = [await t.user({ roles: ['finance'] }), await t.user({ roles: ['findir'] }), await t.user({ roles: ['junior'], name: 'Анна' }), await t.user({ roles: ['junior'], name: 'Боб' })];
  await t.sql`insert into settings (key, value) values ('workdays', ${t.sql.json({ days: [1, 2, 3, 4, 5], from: '09:00', to: '18:00', holidays: [], timezone: 'UTC' })})`;
  ok(await dir.put('/finance/main', { currency: 'USD' }));
  await t.settle();
  const staff = await t.id('bases', 'staff');
  await t.sql.begin(async (tx) => {
    await createRow(tx, staff, { st_name: 'Анна', st_status: 'works', st_user: ann.id }, { userId: null });
    await createRow(tx, staff, { st_name: 'Боб', st_status: 'works', st_user: bob.id, st_rate: '2100' }, { userId: null });
  });
});
after(async () => {
  registerHours(null);
  await t.close();
});

test('пока учёта времени нет, оплата за час не предлагается', async () => {
  assert.equal(ok(await dir.get('/finance/pay-schemes')).hours, false);
  assert.match(JSON.stringify((await dir.post('/finance/pay-schemes', { name: 'Почасовая', monthly: false, hourly: true, rate: '10' })).body), /нет учёта времени/);
  ok(await dir.post('/finance/pay-schemes', { name: 'Оклад', monthly: true, hourly: false }));
});

test('ставка сменилась посреди месяца, доли часа и неодобренные часы', async () => {
  connect();
  const hourly = ok(await dir.post('/finance/pay-schemes', { name: 'Почасовая', monthly: false, hourly: true, rate: '10,10' })).id;
  const both = ok(await dir.post('/finance/pay-schemes', { name: 'Оклад и часы', monthly: true, hourly: true })).id;
  assert.equal((await dir.post('/finance/pay-terms', { userId: ann.id, schemeId: hourly, from: '2026-11-01' })).status, 403, 'ставки назначает тот, кто собирает зарплату');
  ok(await fin.post('/finance/pay-terms', { userId: ann.id, schemeId: hourly, from: '2026-11-01' }));
  ok(await fin.post('/finance/pay-terms', { userId: ann.id, schemeId: hourly, from: '2026-11-16', rate: '12,5' }));
  assert.equal((await fin.post('/finance/pay-terms', { userId: bob.id, schemeId: both, from: '2026-11-16' })).status, 400, 'без ставки за час не назначить');
  ok(await fin.post('/finance/pay-terms', { userId: bob.id, schemeId: both, from: '2026-11-16', rate: 20 }));
  book.set(ann.id, { '2026-11-13': [7.25, 0], '2026-11-15': [1.1, 0], '2026-11-16': [2.5, 3.5], '2026-12-01': [8, 0] });
  book.set(bob.id, { '2026-11-10': [8, 0], '2026-11-20': [1.5, 0] });

  ok(await fin.post('/finance/payrolls', { month: MONTH }));
  const a = await line(ann);
  assert.deepEqual(a.lines.map((l: any) => [l.kind, l.hours, l.price, l.amount]), [['hours', 8.35, 1010, 8434], ['hours', 2.5, 1250, 3125]]);
  assert.deepEqual([a.base, a.total], [0, 11_559]);
  const b = await line(bob);
  assert.deepEqual([b.base, b.days, b.total], [210_000, 21, 213_000], 'оклад за весь месяц, часы только с дня, когда их начали оплачивать');
  assert.match((await sheet()).payroll.warnings.join(), /Анна: 3,5 ч ещё не одобрено/);
  assert.equal(hoursCost(1.1, 150), 165);
  assert.equal(hoursCost(1.005, 1000), 1005);
});

test('утверждённая ведомость держит суммы, поздние часы видны, прошлое не переписать', async () => {
  const p = (await sheet()).payroll;
  ok(await fin.post(`/finance/payrolls/${p.id}/review`));
  ok(await dir.post(`/finance/payrolls/${p.id}/approve`, { rev: (await sheet()).payroll.rev }));
  book.get(ann.id)!['2026-11-16'] = [6, 0];
  book.get(bob.id)!['2026-11-20'] = [1, 0];
  assert.equal((await line(ann)).total, 11_559);
  const { schemes } = ok(await fin.get('/finance/pay-schemes'));
  const id = schemes.find((s: any) => s.name === 'Почасовая').id;
  assert.equal((await fin.post('/finance/pay-terms', { userId: ann.id, schemeId: id, from: '2026-11-20', rate: 99 })).status, 409);
  assert.match(JSON.stringify((await dir.patch(`/finance/pay-schemes/${id}`, { monthly: true })).body), /уже платят людям/);
  ok(await dir.patch(`/finance/pay-schemes/${id}`, { rate: 15 }));
  const f = (await t.sql.begin((tx) => countFinal(tx, { userId: ann.id, lastDay: '2026-12-04' }))) as any;
  assert.equal(f.total, 10_000, 'в расчёт входят неоплаченные часы по назначенной ставке: 8 ч по 12,50');
  ok(await fin.post('/finance/payrolls', { month: '2026-12' }));
  assert.match(ok(await fin.get('/finance/payrolls/2026-12')).payroll.warnings.join(), /Анна: за ноябрь 2026 одобрено ещё 3,5 ч.*Боб: за ноябрь 2026 оплачено на 0,5 ч больше/);
});
