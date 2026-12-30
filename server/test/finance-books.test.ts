import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { needOpenMonth, postOperation } from '../src/core/ledger.ts';
import { testApp, type Client, type TestApp } from './helpers.ts';

let t: TestApp;
let fin: Client;
let dir: Client;
let card = '';
let cash = '';
let [sales, other] = ['', ''];
const ok = <T>(r: { status: number; body: T }): T => {
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
};
const balance = async (id: string) => ok(await fin.get('/finance/accounts')).find((a: any) => a.id === id).balance;
const spend = (o: object) => fin.post('/finance/operations', { kind: 'expense', date: '2026-11-10', accountId: card, categoryId: other, amount: '10', ...o });

before(async () => {
  t = await testApp();
  fin = await t.user({ roles: ['finance'] });
  dir = await t.user({ roles: ['findir'] });
  ok(await dir.put('/finance/main', { currency: 'USD' }));
  await t.settle();
  card = ok(await dir.post('/finance/accounts', { name: 'Карта', currency: 'USD', opening: '100,50' })).id;
  cash = ok(await dir.post('/finance/accounts', { name: 'Кошелёк', kind: 'wallet', currency: 'USDT' })).id;
  sales = await t.id('categories', 'sales');
  other = await t.id('categories', 'Прочие расходы');
});
after(() => t.close());

test('остаток после дохода, расхода, перевода и отмены', async () => {
  ok(await fin.post('/finance/operations', { kind: 'income', date: '2026-11-02', accountId: card, categoryId: sales, amount: '1 000' }));
  const cost = ok(await spend({ amount: 200.25 }));
  assert.equal(await balance(card), 90_025);
  assert.equal((await fin.post('/finance/operations', { kind: 'transfer', date: '2026-11-03', accountId: card, toAccountId: cash, amount: '100' })).status, 400, 'без курса и без второй суммы перевод не проходит');
  ok(await fin.post('/finance/operations', { kind: 'transfer', date: '2026-11-03', accountId: card, toAccountId: cash, amount: '100', toAmount: '99,5' }));
  assert.deepEqual([await balance(card), await balance(cash)], [80_025, 99_500_000]);
  assert.equal((await fin.post(`/finance/operations/${cost.id}/cancel`, { reason: ' ' })).status, 400);
  ok(await fin.post(`/finance/operations/${cost.id}/cancel`, { reason: 'Ошиблись суммой' }));
  assert.equal((await fin.post(`/finance/operations/${cost.id}/cancel`, { reason: 'Ещё раз' })).status, 409);
  assert.equal(await balance(card), 100_050);
  const list = ok(await fin.get('/finance/operations?text=ошиблись'));
  assert.deepEqual([list.total, list.items[0].cancelReason, list.totals.expense], [1, 'Ошиблись суммой', 0]);
  const flow = ok(await fin.get('/finance/cashflow?from=2026-11&to=2026-11'));
  assert.deepEqual([flow.income, flow.expense, flow.missing], [[100_000], [0], 0]);
  assert.deepEqual(flow.currencies.map((c: any) => [c.currency, c.opening, c.transfers[0], c.closing[0]]), [['USD', 10_050, -10_000, 100_050], ['USDT', 0, 99_500_000, 99_500_000]]);
});

test('права: операции видят и проводят только с правом', async () => {
  const lead = await t.user({ roles: ['lead'], team: 'Команда 1' });
  assert.equal((await lead.get('/finance/operations')).status, 403);
  assert.equal((await lead.get('/finance/cashflow?from=2026-11&to=2026-11')).status, 403);
  assert.equal((await dir.post('/finance/operations', { kind: 'expense', date: '2026-11-10', accountId: card, categoryId: other, amount: 1 })).status, 403, 'финдиректор смотрит, но не проводит');
  assert.equal((await fin.post('/finance/accounts', { name: 'Свой', currency: 'USD' })).status, 403);
  assert.equal((await fin.post('/finance/months/2026-11/close')).status, 403);
  const settings = await t.user({ roles: ['junior'] });
  await t.sql`insert into grants (role_id, object, object_id, rights) select id, 'cap', 'finance_settings', 'true' from roles where key = 'junior'`;
  assert.deepEqual(ok(await settings.get('/finance/accounts')).map((a: any) => a.balance), [null, null, null], 'настройщик не видит денег');
  await t.sql`delete from grants where object_id = 'finance_settings' and role_id = (select id from roles where key = 'junior')`;
});

test('операция одновременно с закрытием месяца', async () => {
  // Операция начата и держит месяц: закрытие ждёт её, а не проскакивает мимо.
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let started!: () => void;
  const inside = new Promise<void>((r) => (started = r));
  const posting = t.sql.begin(async (tx) => {
    await needOpenMonth(tx, '2026-10-05');
    started();
    await gate;
    return postOperation(tx, { kind: 'expense', date: '2026-10-05', accountId: card, categoryId: other, amount: 100, userId: fin.id });
  });
  await inside;
  let closed = false;
  const closing = dir.post('/finance/months/2026-10/close').then((r) => ((closed = true), r));
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(closed, false, 'закрытие ждёт начатую операцию');
  release();
  await posting;
  ok(await closing);
  assert.equal((await spend({ date: '2026-10-06' })).status, 409);

  // Много операций и закрытие разом: в закрытом месяце ничего не появляется позже закрытия.
  const all = await Promise.all([...Array.from({ length: 12 }, () => spend({ date: '2026-09-15', amount: 1 })), dir.post('/finance/months/2026-09/close'), ...Array.from({ length: 12 }, () => spend({ date: '2026-09-15', amount: 1 }))]);
  const passed = all.filter((r) => r.status === 200 && r.body.no).length;
  const [{ late }] = await t.sql`select count(*) as late from operations o join closed_months c on c.month = date_trunc('month', o.date)::date where o.created_at > c.closed_at and o.date >= '2026-09-01' and o.date < '2026-10-01'`;
  const [{ n }] = await t.sql`select count(*) as n from operations where date = '2026-09-15'`;
  assert.deepEqual([late, n], [0, passed]);

  const [old] = await t.sql`select id from operations where date = '2026-10-05'`;
  assert.equal((await fin.post(`/finance/operations/${old.id}/cancel`, { reason: 'Нет' })).status, 409, 'и отменить в закрытом месяце нельзя');
  ok(await dir.post('/finance/months/2026-10/open'));
  ok(await fin.post(`/finance/operations/${old.id}/cancel`, { reason: 'Теперь можно' }));
  const [log] = await t.sql`select user_id from audit_log where action = 'open_month' and entity_id = '2026-10'`;
  assert.equal(log.user_id, dir.id);
  ok(await dir.post('/finance/months/2026-09/open'));
});

test('бюджет: план, факт и копия с прошлого месяца', async () => {
  ok(await dir.put('/finance/budget', { month: '2026-11', categoryId: other, amount: '500' }));
  ok(await dir.put('/finance/budget', { month: '2026-11', categoryId: sales, amount: '3000' }));
  ok(await dir.put('/finance/budget', { month: '2026-12', categoryId: other, amount: '700' }));
  ok(await spend({ amount: 40 }));
  assert.equal(ok(await dir.post('/finance/budget/copy', { month: '2026-12' })).copied, 1, 'заполненную статью копия не трогает');
  const plan = async (m: string) => ok(await fin.get(`/finance/budget?month=${m}`)).items.filter((c: any) => c.plan !== null).map((c: any) => [c.name, c.plan, c.fact]);
  assert.deepEqual(await plan('2026-11'), [['Продажи', 300_000, 100_000], ['Прочие расходы', 50_000, 4000]]);
  assert.deepEqual(await plan('2026-12'), [['Продажи', 300_000, 0], ['Прочие расходы', 70_000, 0]]);
  assert.equal((await fin.put('/finance/budget', { month: '2026-11', categoryId: other, amount: 1 })).status, 403);
});

test('счёт с деньгами и валюта с суммами защищены', async () => {
  assert.equal((await dir.post(`/finance/accounts/${card}/archive`)).status, 409);
  assert.equal((await dir.patch(`/finance/accounts/${card}`, { currency: 'EUR' })).status, 409);
  assert.equal((await dir.patch('/finance/currencies/USDT', { digits: 2 })).status, 409);
  assert.equal((await dir.post('/finance/currencies/USD/archive')).status, 409);
  assert.equal((await dir.put('/finance/main', { currency: 'KZT' })).status, 409, 'операции уже есть');
  ok(await dir.post('/finance/currencies', { code: 'chf', name: 'Франк', symbol: '₣', digits: 2 }));
  ok(await dir.patch('/finance/currencies/CHF', { digits: 4 }));
  ok(await dir.post('/finance/currencies/CHF/archive'));
});

test('выгрузка в Excel отдаёт файл', async () => {
  for (const url of ['/finance/operations/export', '/finance/cashflow/export?from=2026-10&to=2026-12']) {
    const r = await t.app.inject({ method: 'GET', url: `/api${url}`, headers: { cookie: fin.cookie } });
    assert.equal(r.statusCode, 200);
    assert.equal(r.rawPayload.subarray(0, 2).toString(), 'PK', url);
  }
});
