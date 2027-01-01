// Приёмка, пункт 14. ИИ-агент по описанию собирает рабочий процесс и оставляет черновик. Данных людей в его ответах нет.
// Агент подключён с обычными разрешениями и работает настоящим клиентом MCP. Процесс из его черновика потом проходят живые люди.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { ourToday } from '@crm/shared/zone';
import { agent, type AgentClient } from './agent-kit.ts';
import { add, decide, hire, lead, mine, ok, only, request, shut, start, testApp, work, type Person, type TestApp } from './accept-kit.ts';

let t: TestApp;
let a: AgentClient;
let [boss, seller]: Person[] = [];
/** Всё это лежит в системе, пока агент работает. */
const PRIVATE = ['Алевтина Заречная', 'Пантелей Дубравин', 'Покупатель Незабудкин', '+12025550163', '5550163', '918273', '9 182,73', 'Тайная премия', 'klyuch-7391'];
before(async () => {
  t = await testApp();
  [boss, seller] = [await hire(t, 'Алевтина Заречная', ['lead'], 'Команда 1'), await hire(t, 'Пантелей Дубравин', ['sales'], 'Команда 1')];
  await lead(t, 'Команда 1', boss);
  await ok(t.admin.put('/finance/main', { currency: 'USD' }));
  await t.settle();
  await add(seller, await t.id('bases', 'orders'), { ord_buyer: 'Покупатель Незабудкин', ord_amount: '9182.73', ord_contact: '+12025550163' });
  await ok(t.admin.post('/finance/operations', { kind: 'income', accountId: await t.id('accounts', 'Основной'), categoryId: await t.id('categories', 'Прочие доходы'), amount: '9182.73', date: ourToday(), comment: 'Тайная премия' }));
  await ok(t.admin.post('/secrets', { name: 'Доставка', value: 'klyuch-7391' }));
  await start(boss, await t.id('processes', 'assignment'), { as_who: seller.id, as_what: 'Тайная премия для Незабудкина' });
  a = await agent(t, t.admin, {});
});
after(() => t.close());

/** Просьба владельца словами: «Возврат товара: менеджер описывает, что случилось, тимлид решает, если больше 100 $, иначе сразу возвращаем деньги». */
const DEF = {
  start: 'button', title: 'Возврат: {{data.Что случилось}}',
  form: [{ name: 'Что случилось', type: 'text', required: true }, { name: 'Сумма возврата', type: 'money', required: true }],
  steps: [
    { id: 'big', kind: 'condition', question: 'Больше 100?', branches: [
      { label: 'Да', rule: [{ field: 'data.Сумма возврата', op: 'gt', value: 100 }], steps: [{ id: 'boss', kind: 'approval', who: 'Руководитель команды', action: 'решает, возвращать ли деньги', reject: null }] },
      { label: 'Нет', rule: null, steps: [] },
    ] },
    { id: 'pay', kind: 'task', who: { kind: 'starter' }, action: 'возвращает {{data.Сумма возврата}}', form: [{ name: 'Чек возврата', type: 'file' }] },
    { id: 'spent', kind: 'money', op: 'expense', categoryId: 'Прочие расходы', accountId: 'Основной', amount: { ref: 'data.Сумма возврата' }, comment: 'Возврат' },
  ],
};
let id = '';

test('агент узнаёт устройство системы, собирает процесс, прогоняет вхолостую и оставляет черновик', async () => {
  await a.ok('get_guide');
  await a.ok('get_guide', { topic: 'steps' });
  const { parts } = await a.ok('get_structure');
  assert.ok(parts.processes && parts.roles);
  const made = await a.ok('create_process', { name: 'Возврат товара', about: 'Клиент вернул товар', kind: 'Продажи', def: DEF });
  assert.deepEqual(made.issues, []);
  const small = await a.ok('simulate_process', { process: 'Возврат товара', answers: { start: { values: { 'Что случилось': 'Брак', 'Сумма возврата': 40 } } } });
  const big = await a.ok('simulate_process', { process: 'Возврат товара', answers: { start: { values: { 'Что случилось': 'Брак', 'Сумма возврата': 400 } } } });
  assert.deepEqual([small.finished, big.finished, small.path.some((x: any) => x.step === 'boss'), big.path.some((x: any) => x.step === 'boss')], [true, true, false, true]);

  // Опубликовать он не может: такого инструмента у него нет, и процесс людям не виден.
  assert.ok(!(await a.tools()).includes('publish_process'));
  id = await t.id('processes', 'Возврат товара');
  const seen = await ok(t.admin.get(`/processes/${id}`));
  assert.deepEqual([seen.published, seen.def.steps.map((s: any) => s.id)], [null, ['big', 'pay', 'spent']]);
  assert.ok(!(await ok(seller.get('/processes'))).some((p: any) => p.id === id));
  await shut(seller.post(`/processes/${id}/start`, { data: {} }), 'черновик не запустить');
});

test('во всех ответах агенту нет ни имён, ни строк, ни сумм, ни секретов', async () => {
  // Любопытный агент: читает всю настройку, каждый процесс и пробует инструменты для данных.
  const { parts } = await a.ok('get_structure');
  for (const [part, { items }] of Object.entries<any>(parts)) if (part !== 'processes') await a.ok('get_config', { pick: [part] });
    else for (const key of Object.keys(items)) await a.ok('get_process', { process: key });
  await a.ok('get_changes', { limit: 50 });
  for (const tool of ['read', 'write', 'run', 'find_operations', 'what_is_stuck']) assert.ok(!(await a.tools()).includes(tool), tool);
  const everything = a.seen.join('\n');
  assert.ok(everything.length > 50_000, 'ответы записаны');
  assert.deepEqual(PRIVATE.filter((x) => everything.includes(x)), []);
});

test('человек публикует черновик кнопкой, и люди проходят процесс до денег', async () => {
  const { rev } = await ok(t.admin.get(`/processes/${id}`));
  await ok(t.admin.post(`/processes/${id}/publish`, { rev }));
  await t.settle();
  const [what, sum] = (await ok(t.admin.get(`/processes/${id}`))).def.form.map((f: any) => f.id);
  const r = await start(seller, id, { [what]: 'Не подошёл размер', [sum]: '250' });
  assert.equal((await mine(seller, r)).length, 0);
  assert.equal((await only(t, boss, r)).kind, 'approval');
  await decide(t, boss, r, true);
  await work(t, seller, r);
  assert.equal((await request(seller, r)).status, 'done');
  const [op] = (await ok(t.admin.get('/finance/operations'))).items;
  assert.deepEqual([op.kind, op.amount], ['expense', 25_000]);
});
