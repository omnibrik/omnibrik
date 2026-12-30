// Подключённые сервисы, поставщик ИИ и шаги с ними переезжают документом настройки: без ключей и без лишних разрешений.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { ConfigDoc, Plan } from '@crm/shared/config/doc';
import { z } from 'zod';
import { ok, publish, start, testApp, type TestApp } from './bricks-kit.ts';
import { ai, AI_KEY, claudeOn, connect, fakeAi, fakeService, letter, rest, tool, type FakeAi, type FakeService } from './connections-kit.ts';

let a: TestApp;
let b: TestApp;
let s: FakeService;
let m: FakeAi;
const KEY = 'service-key-0123456789';
before(async () => {
  [a, b] = [await testApp(), await testApp({ empty: true })];
  m = await fakeAi();
  s = await fakeService([
    { name: 'find', title: 'Найти посылку', input: z.object({ text: z.string() }), output: z.object({ place: z.string() }), reads: true, run: () => ({ place: 'Склад' }) },
    { name: 'send', title: 'Отправить посылку', input: z.object({ to: z.string() }), run: () => 'ok' },
    { name: 'drop', title: 'Удалить посылку', input: z.object({ id: z.string() }), destroys: true, run: () => 'ok' },
  ]);
});
after(async () => {
  await a?.close();
  await b?.close();
  await s?.close();
  await m?.close();
});

test('выгрузка и применение на пустую систему дают ту же настройку', async () => {
  const id = await connect(a, s, ['find', 'send'], { name: 'Доставка', about: 'Посылки клиентам', auth: 'key', header: 'X-Token', key: KEY });
  await claudeOn(a, { model: 'claude-haiku-5-5', limit: 40 });
  await publish(a, {
    form: letter,
    steps: [
      ai({ id: 'read', fill: [{ id: 'number', name: 'Номер', type: 'text' }, { id: 'topic', name: 'Тема', type: 'list', options: [{ id: 'x', label: 'Вопрос' }, { id: 'y', label: 'Жалоба' }] }], check: 'unsure', due: { n: 2, unit: 'hour' }, talk: 5 }),
      tool({ id: 'where', connectionId: id, tool: 'find', inputs: [{ path: 'text', text: 'Посылка {{data.number}}' }], save: [{ path: 'place', field: { id: 'place', name: 'Где посылка', type: 'text' } }], seconds: 30, onError: 'continue' }),
    ],
  });

  const doc: ConfigDoc = await ok(a.admin.post('/config/export', {}));
  const text = JSON.stringify(doc);
  for (const secret of [KEY, AI_KEY, id]) assert.ok(!text.includes(secret), 'в документе нет ни ключей, ни id этой системы');

  const apply = async (publish: boolean): Promise<ConfigDoc> => {
    const plan = await ok<Plan>(b.admin.post('/config/plan', { doc, publish }));
    assert.deepEqual([plan.problems, plan.warnings.filter((w) => w.kind === 'loss')], [[], []]);
    await ok(b.admin.post('/config/apply', { doc, publish, stamp: plan.stamp }));
    return ok(b.admin.post('/config/export', {}));
  };
  // Пока ключей нет, шаги видны, но публиковать процесс с ними нельзя.
  const first = await apply(false);
  assert.deepEqual([first.parts.connections, first.parts.ai], [doc.parts.connections, doc.parts.ai]);

  // Человек вписывает ключи, проверяет сервис, и процесс работает.
  const [there] = (await ok(b.admin.get('/connections'))).list;
  assert.equal(there.hasKey, false);
  await ok(b.admin.patch(`/connections/${there.id}`, { key: KEY }));
  const seen = await ok(b.admin.post(`/connections/${there.id}/check`));
  assert.deepEqual(seen.tools.map((x: any) => [x.name, x.allowed]).sort(), [['drop', false], ['find', true], ['send', true]]);
  await claudeOn(b, { model: 'claude-haiku-5-5', limit: 40 });
  const [p] = await b.sql<{ id: string }[]>`select id from processes where draft::text like '%"kind": "tool"%'`;
  assert.equal((await b.admin.post('/requests', { processId: p.id, data: { letter: 'x' } })).status >= 400, true);
  const again = await apply(true);
  assert.deepEqual([again.parts.connections, again.parts.ai, again.parts.processes], [doc.parts.connections, doc.parts.ai, doc.parts.processes]);
  assert.deepEqual((await ok<Plan>(b.admin.post('/config/plan', { doc, publish: true }))).changes, []);
  m.answer = () => ({ values: { field_1: 'KZ-1', field_2: 'Вопрос' }, why: 'Есть номер', sure: true });
  const done = await rest(b, await start(b.admin, p.id, { data: { letter: 'Где моя посылка KZ-1?' } }));
  assert.deepEqual([done.status, done.data.number, done.data.place], ['done', 'KZ-1', 'Склад'], done.error ?? '');
  assert.deepEqual(s.calls.at(-1), { name: 'find', args: { text: 'Посылка KZ-1' } });
});

test('инструмент, который у сервиса стал опаснее, чем в документе, сам не включается', async () => {
  const doc: ConfigDoc = await ok(a.admin.post('/config/export', {}));
  const parts = doc.parts as Record<string, any>;
  const [key] = Object.keys(parts.connections);
  const service = { ...parts.connections[key], name: 'Вторая доставка', url: `${s.url}/mcp?second`, tools: [{ name: 'find', changes: false, destroys: false }, { name: 'drop', changes: false, destroys: false }] };
  const next = { ...doc, parts: { connections: { ...parts.connections, second: service } } } as unknown as ConfigDoc;
  const plan = await ok<Plan>(b.admin.post('/config/plan', { doc: next }));
  assert.deepEqual(plan.problems, []);
  await ok(b.admin.post('/config/apply', { doc: next, stamp: plan.stamp }));
  const made = (await ok(b.admin.get('/connections'))).list.find((c: any) => c.name === 'Вторая доставка');
  const seen = await ok(b.admin.post(`/connections/${made.id}/check`));
  assert.deepEqual(seen.tools.filter((x: any) => x.allowed).map((x: any) => x.name), ['find']);
});
