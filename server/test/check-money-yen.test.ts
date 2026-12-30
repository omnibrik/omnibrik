// Первая основная валюта с другой точностью: у иены нет копеек. Сменилась запись, а не деньги: 1 500 остались тысячей пятьюстами.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { ProcessDef } from '@crm/shared/process';
import { addAccrual } from '../src/core/ledger.ts';
import { rateNow } from '../src/core/rates.ts';
import { testApp, type Client, type TestApp } from './helpers.ts';
import { ok, publish, start } from './motivation-kit.ts';

let t: TestApp;
let dir: Client;
before(async () => {
  t = await testApp();
  dir = await t.user({ roles: ['findir'] });
});
after(() => t.close());
const main = async (currency: string) => dir.put('/finance/main', { currency });

test('до первых денег валюту можно менять сколько угодно, курсы не мешают', async () => {
  const [set] = await t.sql`select id from rate_sets where key = 'main'`;
  ok(await main('USD'));
  ok(await dir.put('/finance/rates', { setId: set.id, code: 'EUR', rate: '1,25' }));
  ok(await dir.put('/finance/rates', { setId: set.id, code: 'KZT', rate: '0,002' }));
  await t.settle();
  ok(await main('EUR'));
  await t.settle();
  // 1 EUR = 1,25 USD, значит 1 USD = 0,8 EUR, а 1 KZT = 0,002 USD = 0,0016 EUR.
  assert.ok(Math.abs(rateNow('USD', 'EUR')! - 0.8) < 1e-12 && Math.abs(rateNow('KZT', 'EUR')! - 0.0016) < 1e-12, `${rateNow('USD', 'EUR')} ${rateNow('KZT', 'EUR')}`);
  const r = await main('JPY');
  assert.deepEqual([r.status, /Нет курса JPY к EUR/.test(r.body.error.message)], [400, true], 'введённое человеком молча не пропадает');
  assert.equal((await t.sql`select count(*)::int as n from rates`)[0].n > 0, true);
});

test('суммы без валюты переписываются под новую точность: строки, история, заявки, процессы, условия', async () => {
  await t.sql`delete from rates`;
  await t.sql`delete from settings where key = 'currency'`;
  await t.settle();
  const { refreshMoney } = await import('../src/core/rates.ts');
  await refreshMoney(t.sql);

  const base = ok(await t.admin.post('/bases', { name: 'Товары', fields: [] })).id as string;
  const [title] = await t.sql`select id from fields where base_id = ${base}`;
  const field = async (name: string, config: object = {}) => ok(await t.admin.post(`/bases/${base}/fields`, { name, type: 'money', ...config })).id as string;
  const [price, dollars] = [await field('Цена'), await field('В долларах', { currency: 'USD' })];
  const row = ok(await t.admin.post(`/bases/${base}/rows`, { data: { [title.id]: 'Чай', [price]: '1500', [dollars]: '9,99' } })).row.id as string;
  ok(await t.admin.patch(`/rows/${row}`, { version: 1, data: { [price]: '2500' } }));
  const view = ok(await t.admin.post(`/bases/${base}/views`, { name: 'Дорогие', type: 'table', shared: false, config: { filter: { match: 'all', items: [{ field: price, op: 'gt', value: 200_000 }, { field: dollars, op: 'gt', value: 500 }] } } })).id as string;
  const process = await publish(t, 'Закупка', {
    form: [{ id: 'cost', name: 'Стоимость', type: 'money' }, { id: 'coin', name: 'Валюта', type: 'currency' }, { id: 'fee', name: 'Сбор', type: 'money', currencyField: 'coin' }],
    steps: [
      { id: 'cents', kind: 'condition', question: 'Сбор больше пятидесяти центов?', branches: [{ id: 'c1', label: 'Да', rule: { match: 'all', items: [{ id: 'a', field: 'data.coin', op: 'eq', value: 'USD' }, { id: 'b', field: 'data.fee', op: 'gt', value: 50 }] }, steps: [] }, { id: 'c2', label: 'Нет', rule: null, steps: [] }] },
      { id: 'big', kind: 'condition', question: 'Дорого?', branches: [
        { id: 'yes', label: 'Да', rule: { match: 'all', items: [{ field: 'data.cost', op: 'gt', value: 10_000_000 }] }, steps: [{ id: 'ok', kind: 'approval', who: { kind: 'user', userId: dir.id }, action: 'решает', form: [], due: null, late: 'remind', watchers: [] }] },
        { id: 'no', label: 'Нет', rule: null, steps: [{ id: 'do', kind: 'task', who: { kind: 'user', userId: dir.id }, action: 'покупает', form: [], due: null, late: 'remind', watchers: [] }] },
      ] },
      { id: 'pay', kind: 'money', op: 'accrual', categoryId: null, accountId: null, amount: { value: 70_000 }, who: { kind: 'starter' }, comment: '' },
    ],
  } as unknown as Partial<ProcessDef>);
  const old = await start(t.admin, process, { cost: '1500' });
  await addAccrual(t.sql, { userId: dir.id, kind: 'bonus', amount: 70_000, createdBy: null });

  ok(await main('JPY'));
  const [saved] = await t.sql`select data from rows where id = ${row}`;
  assert.deepEqual([saved.data[price], saved.data[dollars]], [2500, 999]);
  const changes = (await t.sql`select changes from row_history where row_id = ${row} order by id`).map((h) => h.changes[price]);
  assert.deepEqual(changes, [[null, 1500], [1500, 2500]]);
  assert.deepEqual((await t.sql`select config from views where id = ${view}`)[0].config.filter.items.map((x: { value: number }) => x.value), [2000, 500]);
  assert.equal((await t.sql`select data from requests where id = ${old}`)[0].data.cost, 1500);
  assert.equal((await t.sql`select amount from accruals`)[0].amount, 700);
  const [def] = await t.sql`select v.def, p.draft from processes p join process_versions v on v.process_id = p.id where p.id = ${process}`;
  for (const d of [def.def, def.draft]) assert.deepEqual([d.steps[1].branches[0].rule.items[0].value, d.steps[2].amount.value, d.steps[0].branches[0].rule.items[1].value], [100_000, 700, 0.5]);
  assert.deepEqual((await t.sql`select currency from accounts where name = 'Основной'`)[0].currency, 'JPY');

  // Работающий сервер уже держал прежнюю версию процесса в памяти.
  const stepOf = async (cost: string) => {
    const id = await start(t.admin, process, { cost });
    await t.settle();
    return (await t.sql`select step_id from tasks where request_id = ${id}`).map((x) => x.step_id);
  };
  assert.deepEqual(await stepOf('100001'), ['ok']);
  assert.deepEqual(await stepOf('99999'), ['do']);
  // Пороги начальных процессов: «больше 100 000» остались ста тысячами.
  const limits: number[] = [];
  const scan = (v: unknown): void => {
    if (typeof v !== 'object' || v === null) return;
    const x = v as Record<string, unknown>;
    if (['data.pay_sum', 'data.hr_rate'].includes(String(x.field)) && x.op === 'gt') limits.push(x.value as number);
    Object.values(x).forEach(scan);
  };
  for (const p of await t.sql`select draft from processes`) scan(p.draft);
  assert.deepEqual(limits, [100_000, 100_000]);
});
