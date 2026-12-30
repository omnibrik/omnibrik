// Система начата до того, как появились «Аванс сотруднику» и «Увольнение»: сравнение добавляет их и не трогает то, что компания настроила сама.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { Plan } from '@crm/shared/config/doc';
import { testApp, type TestApp } from './helpers.ts';
import { ok } from './motivation-kit.ts';

let t: TestApp;
before(async () => {
  t = await testApp();
  const old = t.sql`(select id from processes where key in ('advance', 'dismissal'))`;
  await t.sql`delete from grants where object = 'process' and object_id in (select id::text from processes where key in ('advance', 'dismissal'))`;
  await t.sql`delete from process_versions where process_id in ${old}`;
  await t.sql`delete from processes where key in ('advance', 'dismissal')`;
  // Компания убрала у ролей лишние, на её взгляд, права.
  await t.sql`delete from grants where object = 'cap' and object_id in ('finance_close', 'payroll_approve')`;
});
after(() => t.close());

test('в старую систему приходят только два процесса и права на них', async () => {
  const caps = async () => (await t.sql`select role_id, object_id from grants where object = 'cap' order by 1, 2`).map((g) => `${g.role_id} ${g.object_id}`);
  const before = await caps();
  const body = { templateId: 'payouts', publish: true };
  const plan = ok(await t.admin.post<Plan>('/config/plan', body));
  assert.deepEqual(plan.problems, []);
  assert.deepEqual(plan.changes.filter((c) => c.part !== 'rights').map((c) => [c.part, c.kind, c.title]), [['processes', 'add', 'Процесс «Аванс сотруднику»'], ['processes', 'add', 'Процесс «Увольнение»']]);
  ok(await t.admin.post('/config/apply', { ...body, stamp: plan.stamp }));
  assert.deepEqual((await t.sql`select key, published from processes where key in ('advance', 'dismissal') order by key`).map((p) => [p.key, p.published]), [['advance', 1], ['dismissal', 1]]);
  assert.deepEqual(await caps(), before, 'остальные права ролей прежние');
  assert.deepEqual(ok(await t.admin.post<Plan>('/config/plan', body)).changes, [], 'второй раз добавлять нечего');
});
