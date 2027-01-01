// Основную валюту пропустили в мастере, а деньги уже ходят. Первый выбор возможен всегда, и прошлое входит в итоги.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { addDays } from '@crm/shared/report';
import { ourToday } from '@crm/shared/zone';
import { emptyReport, type ReportResult } from '@crm/shared/report';
import { addAccrual, postOperation } from '../src/core/ledger.ts';
import { providers, ratesIdle, type Prices } from '../src/modules/finance/providers.ts';
import { testApp, type Client, type TestApp } from './helpers.ts';
import { close, ok, publish } from './motivation-kit.ts';

let t: TestApp;
let [fin, dir]: Client[] = [];
let [seeded, own, cash]: string[] = [];
let deal = '';
const asked: string[] = [];
/** Сколько евро стоит доллар: 0,80 и ещё по сотой за каждый день месяца. */
const usd = (date: string) => 0.8 + Number(date.slice(8)) / 100;
const day = (back: number) => addDays(ourToday(), -back);

before(async () => {
  t = await testApp();
  providers.frankfurter = {
    ...providers.frankfurter,
    load: async (_codes, main) => ({ in: main, prices: (main === 'EUR' ? { USD: { rate: 0.5, asOf: day(0) } } : {}) as Prices['prices'] }),
    past: async (codes, main, from, to) => {
      asked.push(`${codes.join()} ${main} ${from} ${to}`);
      const out = [];
      for (let d = from; d <= to; d = new Date(Date.parse(d) + 86_400_000).toISOString().slice(0, 10)) out.push({ date: d, code: 'USD', rate: usd(d) });
      return codes.includes('USD') && main === 'EUR' ? out : [];
    },
  };
  [fin, dir] = [await t.user({ roles: ['finance', 'junior'] }), await t.user({ roles: ['findir'] })];
  seeded = await t.id('accounts', 'Основной');
});
after(() => t.close());

const report = async (source: string, field: string, more: object = {}) => ok(await t.admin.post('/data/reports/run', { config: { ...emptyReport(source), view: 'number', period: { field: null, kind: 'all' }, measures: [{ id: 's', name: 'Сумма', fn: 'sum', field }], ...more } })) as ReportResult;
const settle = async () => {
  await t.settle();
  await ratesIdle();
  await t.settle();
};

test('до выбора валюты отчёт показывает 2 200, а не 220 000', async () => {
  own = ok(await dir.post('/finance/accounts', { name: 'Долларовый, выбран человеком', currency: 'USD' })).id;
  cash = ok(await dir.post('/finance/accounts', { name: 'Ждёт основную', currency: null, opening: 0 })).id;
  await addAccrual(t.sql, { userId: fin.id, kind: 'bonus', amount: 220_000, createdBy: null });
  assert.deepEqual((await report('accruals', 'amount')).total, [[{ c: null, v: 2200 }]]);
  const plan = { measure: 's', per: 'month', plan: [{ key: '*', from: '2026-01-01', value: 5000 }] };
  assert.equal((await report('accruals', 'amount', { goal: plan, period: { field: 'date', kind: 'month', offset: 0 } })).goal, 5000, 'цель в тех же единицах');
});

test('первый выбор проходит при операциях, начислениях, закрытом месяце и закрытых заявках', async () => {
  const sales = await t.id('categories', 'sales');
  const past = async (back: number, amount: number) => postOperation(t.sql, { kind: 'income', accountId: seeded, amount, categoryId: sales, date: day(back), userId: null });
  await past(70, 100_000);
  await past(3, 33_333);
  await t.sql`insert into closed_months (month, closed_by) values (date_trunc('month', ${day(70)}::date), ${dir.id})`;
  deal = await publish(t, 'Сделка без валюты', { title: 'Сделка', form: [{ id: 'sum', name: 'Сумма', type: 'money' }], steps: [{ id: 'do', kind: 'task', who: { kind: 'starter' }, action: 'делает', form: [], due: null, late: 'remind', watchers: [] }] });
  await close(t, t.admin, deal, { sum: '750,25' });
  assert.equal((await t.sql`select 1 from request_sums`).length, 0, 'до выбора сумму не в чем считать');

  ok(await dir.put('/finance/main', { currency: 'EUR' }));
  assert.equal(asked.length, 1, 'все прошлые дни одним запросом');
  const list = await t.sql`select date, amount, main_amount from operations order by date`;
  assert.deepEqual(list.map((o) => o.main_amount), [Math.round(100_000 * usd(day(70))), Math.round(33_333 * usd(day(3)))], 'по курсу дня операции, закрытый месяц тоже');
  await settle();
  const accounts = new Map((await t.sql`select id, currency, opening_main from accounts`).map((a) => [a.id, a]));
  assert.equal(accounts.get(seeded)!.currency, 'USD', 'на счёте уже есть доллары');
  assert.equal(accounts.get(own)!.currency, 'USD', 'валюту выбрал человек');
  assert.equal(accounts.get(cash)!.currency, 'EUR', 'счёт ждал основную');
  const [sum] = await t.sql`select amount, currency, main_amount from request_sums`;
  assert.deepEqual({ ...sum }, { amount: 75_025, currency: 'EUR', main_amount: 75_025 });
  assert.deepEqual((await report('accruals', 'amount')).total, [[{ c: 'EUR', v: 220_000 }]], '2 200 остались двумя тысячами двумястами, но уже евро');
  const total = (await report('operations', 'amount', { currency: 'EUR' })).total;
  assert.deepEqual(total, [[{ c: 'EUR', v: Math.round(100_000 * usd(day(70))) + Math.round(33_333 * usd(day(3))) }]]);
});

test('операция задним числом входит в итог, даже если курса на тот день ещё не было', async () => {
  asked.length = 0;
  const sales = await t.id('categories', 'sales');
  const r = ok(await fin.post('/finance/operations', { kind: 'income', date: day(20), accountId: own, categoryId: sales, amount: '10,01' })) as { unrated: boolean };
  assert.equal(r.unrated, false);
  assert.deepEqual(asked, [`USD EUR ${day(20)} ${day(20)}`]);
  assert.equal((await t.sql`select main_amount from operations where date = ${day(20)}`)[0].main_amount, Math.round(1001 * usd(day(20))));
  ok(await fin.post('/finance/operations', { kind: 'income', date: day(18), accountId: own, categoryId: sales, amount: '1' }));
  assert.equal(asked.length, 1, 'курс двухдневной давности ещё годится');
});

test('с деньгами выбранную валюту уже не сменить, и ответ подсказывает выход', async () => {
  const r = await dir.put('/finance/main', { currency: 'USD' });
  assert.equal(r.status, 409);
  assert.match(r.body.error.message, /операции, начисления.*Отчёт можно смотреть в любой валюте/);
  ok(await dir.put('/finance/main', { currency: 'EUR' }));
});
