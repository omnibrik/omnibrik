// Каждый процесс каталога без единого ответа: места остаются пустыми, но черновик всё равно открывается, и проверка их называет. Идёт пару минут, поэтому живёт отдельным файлом.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { asked, awake, byHand, done, issues, listOf, make, stand } from './catalog-kit.ts';

test('все места оставили пустыми: появляется только сам процесс', async () => {
  const b = await stand();
  await byHand(b);
  // Без базы остаются пустыми все её места, но черновик всё равно открывается.
  for (const x of await listOf(b)) {
    await awake(b);
    const none = Object.fromEntries((await asked(b, x.id)).needs.filter((n) => !n.must).map((n) => [n.ref, '']));
    // Процесс для каждого сотрудника каталог предлагает открыть всем. Здесь не открывают никому.
    const bare = await make(b.admin, x.id, { use: none, start: [] });
    // Вид процессов пустым не оставить: первый процесс группы приносит его с собой.
    assert.deepEqual(bare.plan.plan.changes.map((c) => c.part).filter((p) => p !== 'kinds'), ['processes'], x.id);
    if (bare.blanks.length) assert.ok((await issues(b, bare.id)).length, x.id);
    await done(b, bare.id);
  }
});
