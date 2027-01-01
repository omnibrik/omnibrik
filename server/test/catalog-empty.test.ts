// Каждый процесс каталога на пустой системе: становится черновиком, проходит проверку и отменяется. Идёт пару минут, поэтому живёт отдельным файлом.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { HistoryItem, Plan } from '@crm/shared/config/doc';
import { awake, done, draft, everything, issues, later, listOf, make, ok, stand } from './catalog-kit.ts';

test('на пустой системе каждый процесс становится черновиком, ничего не запускает и отменяется', async () => {
  const a = await stand();
  const was = await everything(a);
  for (const x of await listOf(a)) {
    await awake(a);
    const made = await make(a.admin, x.id);
    assert.deepEqual(made.blanks, [], x.id);
    const row = await draft(a, made.id);
    assert.equal(row.published, null, x.id);
    assert.deepEqual((await issues(a, made.id)).filter((i) => !later.test(i.text)), [], x.id);
    if (x.id !== 'review_ask') await done(a, made.id);
  }
  const [{ n }] = await a.sql`select count(*)::int as n from requests`;
  assert.equal(n, 0);
  // Общее не повторяется: вторые «Клиенты» или второй «Менеджер» запутали бы всех.
  const now = await everything(a);
  for (const part of ['bases', 'roles', 'kinds', 'categories', 'accounts']) {
    const names = Object.values(now.parts[part] as Record<string, { name: string; kind?: string }>).map((v) => `${v.name.toLowerCase()} ${part === 'categories' ? v.kind : ''}`);
    assert.deepEqual(names.filter((v, i) => names.indexOf(v) !== i), [], part);
  }
  // Второй раз ничего, кроме самого процесса, не создаётся, а название не совпадает с первым.
  const again = await make(a.admin, 'review_ask', { open: { 'roles.manager': [], 'roles.owner': [] } });
  assert.deepEqual(again.plan.plan.changes.map((c) => c.part), ['processes']);
  assert.notEqual(again.name, 'Отзыв после работы');

  const [{ id: last, label, source }] = (await ok(a.admin.get('/config/history'))).items as HistoryItem[];
  assert.deepEqual([label, source], [`Каталог: ${again.name}`, 'template']);
  const back = await ok<Plan>(a.admin.post('/config/plan', { undo: last }));
  await ok(a.admin.post('/config/apply', { undo: last, stamp: back.stamp }));
  assert.ok(!Object.keys((await everything(a)).parts.processes as object).includes(again.key));
  assert.equal(Object.keys(was.parts.processes as object).length, 0);
});
