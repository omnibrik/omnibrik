// Названия шагов для людей: вместо {{ссылки}} стоит значение заявки, а где его не знают, многоточие.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { testApp, type TestApp, ok, publish, start } from './bricks-kit.ts';

let t: TestApp;
before(async () => { t = await testApp(); });
after(() => t?.close());
const form = [{ id: 'what', name: 'Что', type: 'text' as const }];
const task = (id: string, action: string, more: object = {}) => ({ id, kind: 'task', who: { kind: 'starter' }, action, form: [], due: null, late: 'remind', watchers: [], ...more }) as never;

test('список заявок и сама заявка: у задачи её название, у ожидания многоточие, скобок нет нигде', async () => {
  const steps = [{ id: 'p', kind: 'parallel', join: 'all', branches: [
    { id: 'a', label: 'А', rule: null, steps: [task('t', 'чинит {{data.what}}')] },
    { id: 'b', label: 'Б', rule: null, steps: [{ id: 'w', kind: 'wait', title: 'Подождать {{data.what}}', mode: 'time', due: { n: 1, unit: 'day' }, until: null, filter: { match: 'all', items: [] } }] },
  ] }] as never;
  const p = await publish(t, { form, steps });
  const id = await start(t.admin, p, { data: { what: 'стул' } });
  const { items } = await ok(t.admin.get('/requests?limit=5'));
  assert.equal(items.find((x: { id: string }) => x.id === id).now, 'Чинит стул, Подождать …');
  const card = await ok(t.admin.get(`/requests/${id}`));
  assert.ok(!JSON.stringify([card.now, card.log ?? card.history ?? []]).includes('{{'), JSON.stringify(card.now));
  assert.equal((await t.sql`select 1 from request_log where request_id = ${id} and text like '%{{%'`).length, 0);
});

test('возврат и отказ пишут в историю название шага без скобок', async () => {
  const p = await publish(t, { form, steps: [task('t', 'чинит {{data.what}}'), { id: 'ok', kind: 'approval', who: { kind: 'starter' }, action: 'проверяет {{data.what}}', form: [], mode: 'one', due: null, reject: 't', watchers: [] } as never] });
  const id = await start(t.admin, p, { data: { what: 'стул' } });
  const open = async () => (await t.sql<{ id: string }[]>`select id from tasks where request_id = ${id} and status = 'open'`)[0].id;
  await ok(t.admin.post(`/tasks/${await open()}/complete`, { data: {} }));
  await ok(t.admin.post(`/tasks/${await open()}/decide`, { ok: false, comment: 'ещё раз' }));
  const log = (await t.sql<{ text: string }[]>`select text from request_log where request_id = ${id} order by id`).map((x) => x.text);
  assert.ok(log.some((x) => /возвращена на шаг «Чинит …»/.test(x)), log.join('\n'));
  assert.deepEqual(log.filter((x) => x.includes('{{')), []);
});
