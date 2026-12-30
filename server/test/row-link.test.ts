// Заявка и задача говорят, может ли человек открыть саму строку. Без этого экран показывал ссылку, по которой приходил отказ.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { RequestDetail, TaskDetail } from '@crm/shared/runtime';
import { base, end, hire, ok, openBase, openProcess, publish, role, task, testApp, type TestApp } from './accept-kit.ts';
import { turn } from './bricks-kit.ts';

let t: TestApp;
before(async () => { t = await testApp(); });
after(() => t.close());

test('ссылка на строку есть только у того, кому эта строка открыта', async () => {
  const orders = await base(t, 'Заказы склада', { Адрес: { type: 'text' } });
  const packer = await role(t, 'Комплектовщик');
  await openBase(t, packer, orders.id, { view: 'own' });
  const worker = await hire(t, 'Сборщик', ['Комплектовщик']);
  const id = await publish(t, 'Собрать заказ', await t.id('process_kinds', 'sales'), {
    start: { kind: 'row', baseId: orders.id, on: 'create', filter: { match: 'all', items: [] } }, steps: [task('s', { kind: 'user', userId: worker.id }, 'собирает заказ'), end('e', 'Собран')],
  });
  await openProcess(t, packer, id, { watch: 'all' });
  const make = async (ownerId: string | null): Promise<{ request: RequestDetail; task: TaskDetail }> => {
    const { row } = await ok<{ row: { id: string } }>(t.admin.post(`/bases/${orders.id}/rows`, { data: { [orders.f.Название]: 'Заказ' } }));
    await t.sql`update rows set owner_id = ${ownerId} where id = ${row.id}`;
    await turn(t);
    const [x] = await t.sql<{ id: string; request_id: string }[]>`select x.id, x.request_id from tasks x join requests r on r.id = x.request_id where r.row_id = ${row.id}`;
    return { request: await ok(worker.get(`/requests/${x.request_id}`)), task: await ok(worker.get(`/tasks/${x.id}`)) };
  };
  const foreign = await make(null);
  assert.equal(foreign.request.row?.open, false, 'чужой заказ');
  assert.equal(foreign.task.row?.open, false);
  const own = await make(worker.id);
  assert.equal(own.request.row?.open, true, 'свой заказ');
  assert.equal(own.task.row?.open, true);
});
