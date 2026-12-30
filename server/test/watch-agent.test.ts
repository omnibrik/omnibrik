import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { emptyDef } from '@crm/shared/process';
import type { StuckPage, WatchProcesses } from '@crm/shared/watch';
import { agent, all, testApp, type TestApp } from './agent-kit.ts';
import { checkCases } from '../src/modules/watch/check.ts';

let [t, b]: TestApp[] = [];
const ok = <T = any>(r: { status: number; body: T }): T => {
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
};
before(async () => {
  t = await testApp();
  b = await testApp({ empty: true });
});
after(async () => {
  await t?.close();
  await b?.close();
});

/** Два процесса: заявки одного стоят десять дней. */
async function two(): Promise<{ id: string; name: string; requestId: string }[]> {
  const kindId = await t.id('process_kinds', 'sales');
  const out = [];
  for (const name of ['Возврат денег', 'Доставка']) {
    const def = { ...emptyDef(), steps: [{ id: 'call', kind: 'task', who: { kind: 'starter' }, action: 'звонит клиенту', form: [], due: null, late: 'remind', watchers: [] }] };
    const { id } = ok(await t.admin.post('/processes', { kindId, name, def }));
    ok(await t.admin.post(`/processes/${id}/publish`, { rev: 1 }));
    out.push({ id, name, requestId: ok(await t.admin.post(`/processes/${id}/start`, { data: {} })).requestId as string });
  }
  await t.sql`update request_stays set came_at = now() - interval '10 days', from_at = now() - interval '10 days'`;
  await checkCases(t.sql);
  return out;
}

test('агент видит те же случаи, что и человек, может напомнить, а закрытое ключу не видит', async () => {
  const [a, c] = await two();
  const boss = await agent(t, t.admin, { scopes: all('write', 'processes') });
  const mine = await boss.ok('what_is_stuck');
  const screen = ok<StuckPage>(await t.admin.get('/watch/requests'));
  assert.deepEqual(mine.items.map((x: any) => [x.id, x.why, x.details, x.task]).sort(), screen.items.map((x) => [x.requestId, x.why, x.text, x.tasks[0].id]).sort());
  assert.deepEqual([mine.total, mine.open, mine.people[0].count], [2, 2, 2]);
  const health = await boss.ok('read', { operation: 'processes.health', input: {} });
  assert.deepEqual(health.items.map((x: any) => [x.process.name, x.stuck]).sort(), ok<WatchProcesses>(await t.admin.get('/watch/processes')).items.map((x) => [x.name, x.stuck]).sort());

  // Ключ одного процесса: ни второго процесса, ни его заявок, ни людей без отдельного разрешения.
  const one = await agent(t, t.admin, { scopes: { processes: { [a.id]: 'read' } } });
  const text = JSON.stringify([await one.ok('what_is_stuck'), await one.ok('read', { operation: 'processes.health', input: {} })]);
  assert.ok(text.includes(a.requestId) && !text.includes(c.name) && !text.includes(c.requestId));
  await boss.fails('read', { operation: 'people.busy', input: {} }, /Сотрудники/);
  const hr = await agent(t, t.admin, { scopes: { ...all('read', 'processes'), ...all('read', 'people') } });
  const { people } = await hr.ok('read', { operation: 'people.busy', input: {} });
  assert.equal(people.find((p: any) => p.id === t.admin.id).tasks.length, 2);
  assert.ok(!(await hr.tools()).includes('write'), 'ключу для чтения запись не предлагают');

  const junior = await t.user({ roles: ['junior'], team: 'Команда 1', name: 'Юля' });
  ok(await t.admin.post(`/tasks/${mine.items[0].task}/reassign`, { userId: junior.id }));
  const done = await boss.ok('write', { operation: 'tasks.remind', input: { tasks: [mine.items[0].task], note: 'Клиент ждёт' } });
  assert.deepEqual(done.done, [mine.items[0].task]);
  assert.equal((await t.sql`select 1 from notifications where user_id = ${junior.id} and text like '%Клиент ждёт%'`).length, 1);
});

test('правила присмотра переносятся документом, откат возвращает как было', async () => {
  const [p] = ok(await t.admin.get('/processes')).filter((x: any) => x.name === 'Возврат денег');
  ok(await t.admin.put(`/watch/rules/${p.id}`, { rules: { hours: 8, returns: 1, tell: 'daily' } }));
  const read = async (x: TestApp) => ok<any>(await x.admin.post('/config/export')).parts.watch;
  const from = await read(t);
  assert.deepEqual(from, { processes: { 'processes.vozvrat_deneg': { hours: 8, returns: 1, tell: 'daily' } } });

  const doc = ok<any>(await t.admin.post('/config/export'));
  const plan = async (x: TestApp, body: object) => ok<any>(await x.admin.post('/config/plan', body));
  const first = await plan(b, { doc });
  assert.deepEqual(first.problems, []);
  assert.match(JSON.stringify(first.changes.find((x: any) => x.part === 'watch')), /больше 8 рабочих часов/);
  ok(await b.admin.post('/config/apply', { doc, stamp: first.stamp }));
  await b.settle();
  assert.deepEqual(await read(b), from);
  assert.deepEqual((await plan(b, { doc })).changes, []);

  // Правка документом меняет только названное. Откат возвращает правило по умолчанию.
  const edit = { version: 1, parts: { watch: { processes: { 'processes.dostavka': { hours: 24 } } } } };
  const e = await plan(b, { doc: edit });
  ok(await b.admin.post('/config/apply', { doc: edit, stamp: e.stamp }));
  assert.deepEqual((await read(b)).processes, { ...from.processes, 'processes.dostavka': { hours: 24 } }, 'своё только то, что назвали');
  const undo = ok<any>(await b.admin.get('/config/history')).items[0].id;
  const back = await plan(b, { undo });
  assert.match(JSON.stringify(back.changes), /как у всех/);
  ok(await b.admin.post('/config/apply', { undo, stamp: back.stamp }));
  assert.deepEqual(await read(b), from);
});
