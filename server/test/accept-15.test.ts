// Приёмка, пункт 15. За закрытую сделку комиссия начисляется один раз по ставке уровня.
// Условия выполнены: процесс «Повышение» дошёл до тимлида, после одобрения ставка выросла. Сделка настоящая: готовый процесс «P2P-сделка».
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { ourToday } from '@crm/shared/zone';
import { emptyCommission } from '@crm/shared/motivation';
import { drain, emit } from '../src/core/events.ts';
import { decide, hire, lead, mine, ok, request, start, testApp, work, type Person, type TestApp } from './accept-kit.ts';

let t: TestApp;
let [boss, anna, findir, finance]: Person[] = [];
let deal = '';
const g = {} as Record<'line' | 'one' | 'two', string>;
const month = ourToday().slice(0, 7);
before(async () => {
  t = await testApp();
  [boss, findir, finance] = [await hire(t, 'Тимлид', ['lead'], 'Команда 1'), await hire(t, 'Финдиректор', ['findir']), await hire(t, 'Финансист', ['finance'])];
  await lead(t, 'Команда 1', boss);
  await ok(findir.put('/finance/main', { currency: 'USD' }));
  await t.settle();
  const { sets } = await ok(findir.get('/finance/rates'));
  await ok(findir.put('/finance/rates', { setId: sets.find((s: any) => s.key === 'main').id, code: 'USDT', rate: '1', sure: true }));
  await t.settle();
  deal = await t.id('processes', 'p2p_deal');
  // Уровни, ставки и условия повышения настраиваются на экране «Мотивация».
  g.line = (await ok(t.admin.post('/motivation/lines', { name: 'Менеджеры', roleId: await t.id('roles', 'sales') }))).id;
  for (const [key, name] of [['one', 'Новичок'], ['two', 'Опытный']] as const) g[key] = (await ok(t.admin.post('/motivation/grades', { lineId: g.line, name }))).id;
  const rule = await ok(t.admin.post('/motivation/rules', { name: 'Процент со сделки', def: { ...emptyCommission(), processes: [deal], who: 'starter', how: 'percent', of: ['data.p2_sum'], rate: 1, lineId: g.line, rates: { [g.two]: 3 } } }));
  await ok(t.admin.post(`/motivation/rules/${rule.id}/on`));
  const up = await ok(t.admin.post('/motivation/promotions', { fromId: g.one, toId: g.two, period: 'grade', items: [{ metric: 'closed', value: 2 }], waitDays: 30 }));
  await ok(t.admin.post(`/motivation/promotions/${up.id}/on`));
  anna = await hire(t, 'Анна Менеджер', ['sales'], 'Команда 1');
  await t.settle();
});
after(() => t.close());

const make = async (sum: string, verdict: 'yes' | 'no' = 'yes'): Promise<string> => {
  const id = await start(anna, deal, { p2_side: 'sell', p2_from: 'USDT', p2_sum: sum, p2_to: 'USD', p2_fee: '1', p2_partner: 'Партнёр', p2_details: 'Счёт' });
  const link = (await request(anna, id)).now.find((x) => x.link)!.link!.split('/').at(-1);
  assert.equal((await t.app.inject({ method: 'POST', url: `/api/x/${link}`, payload: { data: { p2_state: 'paid' } } })).statusCode, 200);
  await t.settle();
  await work(t, anna, id, { p2_got: verdict });
  return id;
};
const earned = async () => (await ok(anna.get('/finance/mine'))).open.map((x: any) => [x.amount, x.currency]);
const level = async () => (await ok(anna.get('/motivation/me'))).lines[0].grade.name;

test('сделка закрыта: начисление одно, по ставке уровня, даже если событие пришло несколько раз', async () => {
  assert.equal(await level(), 'Новичок');
  const id = await make('1000');
  assert.equal((await request(anna, id)).status, 'done');
  assert.deepEqual(await earned(), [[10_000_000, 'USDT']], '1% от 1000 USDT');
  await t.sql.begin(async (tx) => { for (let i = 0; i < 5; i++) await emit(tx, 'request_finished', { requestId: id, processId: deal, status: 'done' }); });
  await Promise.all([drain(t.sql), drain(t.sql), drain(t.sql)]);
  await t.settle();
  assert.equal((await earned()).length, 1);
});

test('отменённая сделка комиссии не даёт и к повышению не приближает', async () => {
  const id = await make('700', 'no');
  await work(t, boss, id, { p2_verdict: 'stop', p2_reason: 'Денег нет' });
  assert.equal((await request(anna, id)).status, 'failed');
  assert.deepEqual([(await earned()).length, (await mine(boss, id)).length], [1, 0]);
  assert.ok(!(await ok(boss.get('/tasks'))).some((x: any) => x.processName === 'Повышение'));
});

test('условие выполнено: «Повышение» пришло тимлиду, до его решения ставка прежняя, после выросла', async () => {
  await make('100');
  const [task] = (await ok(boss.get('/tasks'))).filter((x: any) => x.processName === 'Повышение');
  assert.ok(task, 'процесс запустился сам');
  assert.match(task.requestTitle, /Анна Менеджер, Опытный/);
  assert.ok(!(await ok(anna.get('/tasks'))).some((x: any) => x.processName === 'Повышение'), 'сама себе не решает');
  await make('100');
  assert.deepEqual([await level(), await earned()], ['Новичок', [[10_000_000, 'USDT'], [1_000_000, 'USDT'], [1_000_000, 'USDT']]]);
  assert.equal((await ok(boss.get('/tasks'))).filter((x: any) => x.processName === 'Повышение').length, 1, 'второго предложения о том же нет');

  await decide(t, boss, task.requestId, true);
  assert.equal(await level(), 'Опытный');
  await make('100');
  assert.deepEqual((await earned()).at(-1), [3_000_000, 'USDT'], 'новая сделка по 3%');
  assert.equal((await earned()).filter((x: any) => x[0] === 1_000_000).length, 2, 'прежние не пересчитаны');
  assert.ok((await ok(anna.get('/notifications'))).some((n: any) => /новый уровень: «Опытный»/.test(n.text)));

  // И всё это доходит до ведомости: 10 + 1 + 1 + 3 USDT по курсу 1.
  await ok(finance.post('/finance/payrolls', { month }));
  const sheet = await ok(finance.get(`/finance/payrolls/${month}`));
  assert.equal(sheet.people.find((p: any) => p.userId === anna.id).total, 1500);
});
