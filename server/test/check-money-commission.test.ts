// Комиссии против счёта на дробях: граница условия, несколько правил сразу, повышение и правка правила посреди месяца, деление, предел, повторы.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { emptyCommission, type CommissionDef } from '@crm/shared/motivation';
import { emit } from '../src/core/events.ts';
import { testApp, type Client, type TestApp } from './helpers.ts';
import { close, DEAL, finish, ok, publish, rowsOf, start } from './motivation-kit.ts';

let t: TestApp;
let [dir, ann, bob]: Client[] = [];
let [deal, pair, line, junior, senior]: string[] = [];
const EUR = 1.17;
/** Округление дроби n/d: половина вверх. */
const half = (n: bigint, d: bigint) => Number((2n * n + d) / (2n * d));
/** Процент от суммы в центах: rate до четырёх знаков, курс до шести. */
const percent = (sum: number, rate: number, fx = 1) => half(BigInt(sum) * BigInt(Math.round(rate * 1e4)) * BigInt(Math.round(fx * 1e6)), 10n ** 12n);
const text = (cents: number) => `${Math.floor(cents / 100)},${String(cents % 100).padStart(2, '0')}`;
const rule = async (name: string, def: Partial<CommissionDef>): Promise<string> => {
  const { id } = ok<any>(await t.admin.post('/motivation/rules', { name, def: { ...emptyCommission(), processes: [deal], of: ['data.sum'], who: 'starter', ...def } }));
  ok(await t.admin.post(`/motivation/rules/${id}/on`));
  return id;
};
const off = async (...ids: string[]) => { for (const id of ids) ok(await t.admin.post(`/motivation/rules/${id}/archive`)); };
const sum = (op: 'lt' | 'gte' | 'gt' | 'lte', value: number) => ({ match: 'all' as const, items: [{ id: 'c', field: 'data.sum', op, value }] });
/** Что начислено по заявке: правило → сумма и валюта. */
const paid = async (request: string) => {
  const names = new Map((await t.sql`select id, name from commission_rules`).map((r) => [r.id, r.name]));
  return Object.fromEntries((await rowsOf(t, request)).map((r) => [names.get(r.rule_id), r.problem ?? `${r.accrued ?? 0} ${r.currency}`]));
};

before(async () => {
  t = await testApp();
  await t.sql`insert into settings (key, value) values ('workdays', ${t.sql.json({ timezone: 'UTC' })})`;
  dir = await t.user({ roles: ['findir'] });
  [ann, bob] = [await t.user({ roles: ['sales'], name: 'Анна' }), await t.user({ roles: ['sales'], name: 'Боб' })];
  ok(await dir.put('/finance/main', { currency: 'USD' }));
  await t.settle();
  const [set] = await t.sql`select id from rate_sets where key = 'main'`;
  ok(await dir.put('/finance/rates', { setId: set.id, code: 'EUR', rate: String(EUR) }));
  await t.settle();
  deal = await publish(t, 'Сделка', DEAL);
  const step = (id: string, userId: string) => ({ id, kind: 'task' as const, who: { kind: 'user' as const, userId }, action: 'делает', form: [], due: null, late: 'remind' as const, watchers: [] });
  pair = await publish(t, 'Вдвоём', { ...DEAL, steps: [step('one', ann.id), step('two', bob.id)] });
  line = ok<any>(await t.admin.post('/motivation/lines', { name: 'Продажи' })).id;
  [junior, senior] = [ok<any>(await t.admin.post('/motivation/grades', { lineId: line, name: 'Джун' })).id, ok<any>(await t.admin.post('/motivation/grades', { lineId: line, name: 'Старший' })).id];
});
after(() => t.close());

test('ровно на границе срабатывает одно правило, а не два и не ноль', async () => {
  const low = await rule('До тысячи', { rate: 5, filter: sum('lt', 100_000) });
  const high = await rule('От тысячи', { rate: 7.5, filter: sum('gte', 100_000) });
  for (const cents of [1, 10, 99_999, 100_000, 100_001, 333_333, 99_999_999]) {
    const expected = cents < 100_000 ? percent(cents, 5) : percent(cents, 7.5);
    assert.deepEqual(await paid(await close(t, ann, deal, { cur: 'USD', sum: text(cents) })), { [cents < 100_000 ? 'До тысячи' : 'От тысячи']: `${expected} USD` }, text(cents));
  }
  await off(low, high);
});

test('несколько правил, своя валюта выплаты и половина цента', async () => {
  const ids = [await rule('Процент', { rate: 2.25 }), await rule('В долларах', { rate: 1.5, currency: 'USD' }), await rule('За штуку', { how: 'fixed', rate: 3.33, currency: 'EUR' })];
  for (const cents of [200, 1_000, 12_345, 77_777, 999_999, 1_234_567_89]) {
    assert.deepEqual(await paid(await close(t, ann, deal, { cur: 'EUR', sum: text(cents) })), {
      Процент: `${percent(cents, 2.25)} EUR`, 'В долларах': `${percent(cents, 1.5, EUR)} USD`, 'За штуку': '333 EUR',
    }, text(cents));
  }
  await off(...ids);
});

test('повысили посреди месяца и поправили правило: прежние заявки по старой ставке, новые по новой, начатая раньше считается по уровню на закрытии', async () => {
  const id = await rule('По уровню', { rate: 1, lineId: line, rates: { [junior]: 2, [senior]: 4 } });
  const grade = async (gradeId: string) => ok(await t.admin.post(`/motivation/users/${ann.id}/grade`, { lineId: line, gradeId, reason: 'Проверка' }));
  const deal10 = { cur: 'USD', sum: '1000' };
  const none = await paid(await close(t, ann, deal, deal10));
  await grade(junior);
  const first = await close(t, ann, deal, deal10);
  const open = await start(ann, deal, deal10);
  await grade(senior);
  await finish(ann, open);
  await t.settle();
  assert.deepEqual([none, await paid(first), await paid(open)], [{ 'По уровню': '1000 USD' }, { 'По уровню': '2000 USD' }, { 'По уровню': '4000 USD' }]);
  const def = { ...emptyCommission(), processes: [deal], of: ['data.sum'], who: 'starter' as const, rate: 1, lineId: line, rates: { [junior]: 2, [senior]: 6 } };
  ok(await t.admin.patch(`/motivation/rules/${id}`, { name: 'По уровню', def }));
  assert.deepEqual([await paid(await close(t, ann, deal, deal10)), await paid(first), await paid(open)], [{ 'По уровню': '6000 USD' }, { 'По уровню': '2000 USD' }, { 'По уровню': '4000 USD' }]);
  await off(id);
});

test('на двоих: нечётный цент достаётся одному, событие пришло пять раз, а начислено однажды; предел выбирается до цента', async () => {
  const id = await rule('Поровну', { processes: [pair], who: 'doers', rate: 3 });
  const request = await start(ann, pair, { cur: 'USD', sum: '10,10' });
  await finish(ann, request);
  await t.settle();
  await finish(bob, request);
  await t.settle();
  const [p] = await t.sql`select process_id, status from requests where id = ${request}`;
  await t.sql.begin(async (tx) => { for (let i = 0; i < 5; i++) await emit(tx, 'request_finished', { requestId: request, processId: p.process_id, status: p.status }); });
  await t.settle();
  // 3% от 10,10 = 0,303 → 30 центов поровну; от 10,30 = 0,309 → 31 цент: 15 и 16.
  assert.deepEqual((await rowsOf(t, request)).map((r) => r.accrued), [15, 15]);
  const odd = await start(ann, pair, { cur: 'USD', sum: '10,30' });
  await finish(ann, odd);
  await t.settle();
  await finish(bob, odd);
  await t.settle();
  assert.deepEqual((await rowsOf(t, odd)).map((r) => r.accrued).sort(), [15, 16]);
  await off(id);

  const roof = await rule('С пределом', { rate: 10, limit: 25.05, limitCurrency: 'USD' });
  const got: number[] = [];
  for (const s of ['100', '100', '100', '100']) got.push(...(await rowsOf(t, await close(t, bob, deal, { cur: 'USD', sum: s }))).map((r) => r.accrued ?? 0));
  assert.deepEqual([got, got.reduce((a, b) => a + b, 0)], [[1000, 1000, 505, 0], 2505]);
  await off(roof);
});

test('возврат сделки: обратное начисление равно прежнему, второй раз не отменить, предел освобождается', async () => {
  const id = await rule('С возвратом', { rate: 10, limit: 15, limitCurrency: 'USD' });
  const first = await close(t, ann, deal, { cur: 'USD', sum: '100' });
  assert.deepEqual(await paid(await close(t, ann, deal, { cur: 'USD', sum: '100' })), { 'С возвратом': '500 USD' });
  const [row] = await t.sql`select id, accrual_id from commissions where request_id = ${first}`;
  const both = await Promise.all([1, 2, 3].map(() => t.admin.post(`/motivation/commissions/${row.id}/reverse`, { reason: 'Клиент вернул товар' })));
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409, 409]);
  assert.equal(Number((await t.sql`select sum(amount) as n from accruals where request_id = ${first} and user_id = ${ann.id}`)[0].n), 0);
  assert.deepEqual(await paid(await close(t, ann, deal, { cur: 'USD', sum: '100' })), { 'С возвратом': '1000 USD' });
  await off(id);
});
