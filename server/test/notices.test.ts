import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { emptyDef, type ProcessDef } from '@crm/shared/process';
import { on } from '../src/core/events.ts';
import { testApp, type TestApp } from './helpers.ts';

let t: TestApp;
before(async () => {
  t = await testApp();
});
after(() => t.close());

/** Опубликованный процесс прямо в базе: от имени author. */
async function publish(author: string, def: Partial<ProcessDef>): Promise<string> {
  const full = t.sql.json({ ...emptyDef(), title: 'Проверка', ...def } as never);
  const kind = await t.id('process_kinds', 'services');
  const [p] = await t.sql<{ id: string }[]>`insert into processes (kind_id, name, draft, published, created_by) values (${kind}, 'Проверка', ${full}, 1, ${author}) returning id`;
  await t.sql`insert into process_versions (process_id, version, name, def) values (${p.id}, 1, 'Проверка', ${full})`;
  return p.id;
}

test('автор процесса видит все его заявки, но не может его менять; список ответственных важнее автора', async () => {
  const author = await t.user({ roles: ['junior'], team: 'Команда 1' });
  const other = await t.user({ roles: ['junior'], team: 'Команда 2' });
  const id = await publish(author.id, { steps: [{ id: 'a', kind: 'task', who: { kind: 'starter' }, action: 'делает', form: [], due: null, late: 'remind', watchers: [] }] });
  const started = await t.admin.post(`/processes/${id}/start`, { data: {} });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  await t.settle();
  assert.equal((await author.get(`/requests/${started.body.requestId}`)).status, 200);
  assert.notEqual((await other.get(`/requests/${started.body.requestId}`)).status, 200);
  assert.equal((await author.get('/directory')).body.processes.find((p: { id: string }) => p.id === id).grant.edit, false);
  await t.sql`update processes set owner_ids = ${[other.id]}::uuid[] where id = ${id}`;
  assert.equal((await other.get(`/requests/${started.body.requestId}`)).status, 200);
  assert.notEqual((await author.get(`/requests/${started.body.requestId}`)).status, 200);
});

test('у уведомлений есть вид, а о закрытии заявки приходит ровно одно событие', async () => {
  const worker = await t.user({ roles: ['tester'], team: 'Команда 3' });
  const finished: { requestId: string; status: string }[] = [];
  const noticed: string[] = [];
  on('request_finished', async (_tx, p) => void finished.push(p));
  on('notified', async (_tx, p) => void noticed.push(...p.ids));
  const id = await publish(t.admin.id, { steps: [{ id: 'a', kind: 'task', who: { kind: 'user', userId: worker.id }, action: 'делает', form: [], due: null, late: 'remind', watchers: [] }] });
  const { requestId } = (await t.admin.post(`/processes/${id}/start`, { data: {} })).body;
  await t.settle();
  const [mine] = await t.sql`select id, kind, link from notifications where user_id = ${worker.id}`;
  assert.equal(mine.kind, 'task');
  assert.match(mine.link, /^\/tasks\//);
  assert.ok(noticed.includes(mine.id));
  const task = mine.link.split('/')[2];
  const results = await Promise.all([1, 2, 3].map(() => worker.post(`/tasks/${task}/complete`, { data: {} })));
  assert.equal(results.filter((r) => r.status === 200).length, 1);
  await t.settle();
  assert.deepEqual(finished.filter((f) => f.requestId === requestId).map((f) => f.status), ['done']);
});
