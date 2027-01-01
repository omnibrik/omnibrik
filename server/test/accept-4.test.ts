// Приёмка, пункт 4. Платёж на 150 000 проходит автора, финдиректора и финансиста. После оплаты операция появляется в финансовом отчёте.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { ourToday } from '@crm/shared/zone';
import { decide, hire, lead, mine, ok, only, request, shut, start, testApp, work, type Person, type TestApp } from './accept-kit.ts';

let t: TestApp;
let [author, findir, finance, junior]: Person[] = [];
let payment = '';
let account = '';
const month = ourToday().slice(0, 7);
before(async () => {
  t = await testApp();
  [author, findir, finance, junior] = [await hire(t, 'Автор Платежа', ['lead'], 'Команда 1'), await hire(t, 'Финдиректор', ['findir']), await hire(t, 'Финансист', ['finance']), await hire(t, 'Джун', ['junior'], 'Команда 1')];
  await lead(t, 'Команда 1', author);
  await ok(findir.put('/finance/main', { currency: 'USD' }));
  await t.settle();
  payment = await t.id('processes', 'payment');
  account = await t.id('accounts', 'Основной');
  await ok(finance.post('/finance/operations', { kind: 'income', accountId: account, categoryId: await t.id('categories', 'Прочие доходы'), amount: '500 000', date: `${month}-01`, comment: 'Вклад владельца' }));
});
after(() => t.close());
const report = async () => ok(finance.get(`/finance/cashflow?from=${month}&to=${month}`));
const expense = async (name: string) => (await report()).rows.find((r: any) => r.name === name)?.total ?? 0;
const balance = async () => (await ok(finance.get('/finance/accounts'))).find((a: any) => a.id === account).balance;

test('150 000: автор, финдиректор, финансист, и только потом деньги', async () => {
  const id = await start(author, payment);
  assert.deepEqual([(await mine(findir, id)).length, (await mine(finance, id)).length], [0, 0], 'пока автор не заполнил, решать нечего');
  await work(t, author, id, { pay_sum: '150 000', pay_what: 'Новые ноутбуки' });

  // Финансист платить ещё не может: сначала решение.
  assert.equal((await mine(finance, id)).length, 0);
  const task = await only(t, findir, id);
  assert.equal(task.kind, 'approval');
  // Ни автор, ни джун, ни финансист за финдиректора не решат даже прямым запросом.
  for (const who of [author, junior, finance]) await shut(who.post(`/tasks/${task.id}/decide`, { ok: true }), 'чужое решение');
  await decide(t, findir, id, true);

  assert.deepEqual([await expense('Прочие расходы'), await balance()], [0, 50_000_000], 'решение ещё не деньги');
  await work(t, finance, id, {});
  const done = await request(author, id);
  assert.equal(done.status, 'done');
  assert.deepEqual(done.log.filter((l) => ['done', 'approved'].includes(l.kind)).map((l) => l.person), ['Автор Платежа', 'Финдиректор', 'Финансист'], 'в истории видно, кто что сделал');

  // Отчёт, остаток счёта и список операций говорят одно и то же.
  assert.equal(await expense('Прочие расходы'), 15_000_000);
  const r = await report();
  assert.deepEqual([r.currency, r.expense, r.net, r.currencies.map((c: any) => [c.currency, c.closing])], ['USD', [15_000_000], [35_000_000], [['USD', [35_000_000]]]]);
  assert.equal(await balance(), 35_000_000);
  const [op] = (await ok(finance.get('/finance/operations'))).items;
  assert.deepEqual([op.kind, op.amount, op.comment, op.requestId ?? op.request?.id], ['expense', 15_000_000, 'Новые ноутбуки', id]);
});

test('100 000 и меньше идёт сразу финансисту, отказ возвращает автору с причиной, второй раз деньги не уходят', async () => {
  const small = await start(author, payment);
  await work(t, author, small, { pay_sum: '100 000', pay_what: 'Ровно граница' });
  assert.deepEqual([(await mine(findir, small)).length, (await mine(finance, small)).length], [0, 1]);
  await ok(author.post(`/requests/${small}/cancel`, { comment: 'Передумали' }));

  const id = await start(author, payment);
  await work(t, author, id, { pay_sum: '150 000,01', pay_what: 'Слишком дорого' });
  await decide(t, findir, id, false, 'Найдите дешевле');
  const back = await only(t, author, id);
  assert.equal((await ok(author.get(`/tasks/${back.id}`))).returnedWith, 'Найдите дешевле');
  await work(t, author, id, { pay_sum: '120 000', pay_what: 'Нашли дешевле' });
  await decide(t, findir, id, true);
  const pay = await only(t, finance, id);
  await finance.post(`/tasks/${pay.id}/take`);
  // Двойное нажатие «Оплачено».
  const twice = await Promise.all([1, 2, 3].map(() => finance.post(`/tasks/${pay.id}/complete`, { data: {} })));
  assert.deepEqual(twice.map((x) => x.status).sort(), [200, 409, 409]);
  await t.settle();
  assert.equal(await expense('Прочие расходы'), 27_000_000, 'первый платёж и этот, один раз');
});

test('отчёт о деньгах открыт не всем', async () => {
  for (const who of [author, junior]) for (const url of [`/finance/cashflow?from=${month}&to=${month}`, '/finance/operations', '/finance/accounts']) await shut(who.get(url), url);
});
