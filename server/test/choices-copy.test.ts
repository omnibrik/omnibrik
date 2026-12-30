// Правила пробной копии: кто переносит изменения в работу и когда забытая копия удаляется сама.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { CopyCompare } from '@crm/shared/sandbox';
import { makeIdle, removeIdle } from '../src/modules/sandbox/make.ts';
import { ok, publish } from './bricks-kit.ts';
import { copyApp, type CopyApp, type Tab } from './sandbox-kit.ts';

let t: CopyApp;
let [boss, builder]: Tab[] = [];
let deal: string;
const choose = (id: string, value: unknown) => ok(t.admin.put(`/choices/${id}`, { value }));

before(async () => {
  t = await copyApp();
  await t.sql`insert into roles (key, name) values ('builder', 'Сборщик')`;
  await t.sql`insert into grants (role_id, object, object_id, rights) select id, 'cap', c, 'true' from roles, unnest(array['sandbox', 'settings', 'processes']) c where key = 'builder'`;
  await t.sql`insert into grants (role_id, object, object_id, rights) select id, 'kind', '*', ${t.sql.json({ start: true, watch: 'all', edit: true })} from roles where key = 'builder'`;
  boss = t.tab(t.admin.cookie);
  builder = t.tab((await t.user({ roles: ['builder'], name: 'Сборщик' })).cookie);
  deal = await publish(t, { steps: [{ id: 'do', kind: 'task', who: { kind: 'starter' }, action: 'готовит', form: [], due: null, late: 'remind', watchers: [] }] as never });
  assert.equal((await t.make(boss)).status, 'ready');
});
after(() => t.close());

test('изменения переносит любой, кому открыта копия, или только администратор', async () => {
  await boss.enter();
  await ok(boss.patch(`/processes/${deal}`, { name: 'Новое имя из копии' }));
  await boss.leave();
  const seen = await ok<CopyCompare>(builder.get('/copy/changes'));
  // Новое имя меняет и место в списке, поэтому изменений два. Переносим само имя.
  const renamed = seen.changes.find((x) => x.path.startsWith('processes.'));
  assert.ok(renamed && !('adminOnly' in seen));
  const body = { take: { [renamed.path]: 'all' }, publish: [] };
  const plan = async (who: Tab) => (await ok(who.post('/copy/plan', body))).stamp;
  assert.equal((await builder.put('/choices/copyApply', { value: 'admin' })).status, 403);
  await choose('copyApply', 'admin');
  assert.equal((await ok<CopyCompare>(builder.get('/copy/changes'))).adminOnly, true);
  assert.equal((await builder.post('/copy/apply', { ...body, stamp: await plan(builder) })).status, 403);
  await choose('copyApply', 'all');
  await ok(builder.post('/copy/apply', { ...body, stamp: await plan(builder) }));
  assert.equal((await t.sql`select name from processes where id = ${deal}`)[0].name, 'Новое имя из копии');
});

test('забытая копия хранится, пока её не удалят, или столько дней, сколько решила компания', async () => {
  const there = async () => (await t.sql`select 1 from sandbox_copy`).length === 1;
  await t.sql`update sandbox_copy set used_at = now() - interval '40 days'`;
  await removeIdle(t.sql);
  assert.equal(await there(), true, 'обычный ответ: хранить');
  assert.equal((await builder.put('/choices/copyDays', { value: 1 })).status, 403);
  await choose('copyDays', 60);
  await removeIdle(t.sql);
  assert.equal(await there(), true);
  await choose('copyDays', 30);
  await removeIdle(t.sql);
  await makeIdle();
  assert.equal(await there(), false);
  assert.match((await t.sql`select text from notifications where user_id = ${t.admin.id} order by created_at desc limit 1`)[0].text, /не заходили 30 дней/);
});
