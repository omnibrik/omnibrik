// Первый день новой компании: мастер закончен, когда пройден последний шаг, а не когда нажали последнюю кнопку.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { ok, testApp, type TestApp } from './bricks-kit.ts';

let t: TestApp;
before(async () => {
  t = await testApp({ empty: true });
});
after(() => t?.close());

test('мастер открывается сам, пока есть непройденные шаги, и больше не перехватывает «Главную» после последнего', async () => {
  const put = (body: object) => ok(t.admin.put('/config/setup', body));
  assert.equal((await put({ fresh: true, done: ['brand', 'currency'], skipped: ['template'] })).fresh, true);
  assert.equal((await ok(t.admin.get('/config/setup'))).fresh, true, 'остался шаг «Первые люди»');
  assert.equal((await put({ done: ['brand', 'currency', 'people'] })).fresh, false);
  assert.deepEqual(await ok(t.admin.get('/config/setup')), { fresh: false, done: ['brand', 'currency', 'people'], skipped: ['template'] });
  // Пропущенный шаг доделали позже: мастер от этого сам не возвращается.
  assert.equal((await put({ done: ['brand', 'currency', 'template', 'people'], skipped: [] })).fresh, false);
});
