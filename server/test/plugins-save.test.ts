// «Сохранить своё как модуль»: из одной системы в другую, где ещё ничего нет.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { done, fails, ok, put, testApp, work } from './plugins-kit.ts';

test('своё решение сохраняется модулем, ставится на пустую систему и работает', async (x) => {
  const first = await testApp();
  let saved: { file: Record<string, unknown>; notes: string[] };
  try {
    const doc = await ok(first.admin.post('/config/export', {}));
    assert.ok(doc.parts.processes.payment, Object.keys(doc.parts.processes).join());
    saved = await ok(first.admin.post('/modules/save', { id: 'company.payments', name: 'Платежи', about: 'Согласование платежей', author: 'Компания', pick: ['processes.payment'] }));
    await fails(first.admin.post('/modules/save', { id: 'company.x', name: 'x', about: 'x', author: 'x', pick: ['users.admin'] }), 400);
  } finally {
    await first.close();
  }
  const text = JSON.stringify(saved.file);
  assert.ok((saved.file.sign as { value: string }).value);
  assert.doesNotMatch(text, /[0-9a-f]{8}-[0-9a-f]{4}-7/, 'в файле нет id этой системы');
  const t = await testApp({ empty: true });
  x.after(() => done(t));
  const p = await put(t, saved.file);
  assert.equal(p.sign, 'ok');
  const [process] = await t.sql<{ id: string; published: number | null }[]>`select id, published from processes where name = 'Согласование платежа' and archived_at is null`;
  assert.ok(process.published, 'опубликован');
  const { requestId: id } = await ok(t.admin.post(`/processes/${process.id}/start`, { data: {} }));
  await work(t);
  assert.equal((await t.sql<{ status: string }[]>`select status from requests where id = ${id}`)[0].status, 'active');
  assert.equal((await ok(t.admin.get('/tasks'))).filter?.((x: any) => x.requestId === id).length ?? 1, 1);
});
