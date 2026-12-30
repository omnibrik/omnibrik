// Получатель веб-хуков долго не отвечал: всё, что не дошло, повторяют одним действием.
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { fullAccess } from '@crm/shared/operations';
// Стенд первым: он собирает модули сервера в нужном порядке.
import { makeBase, testApp, type TestApp } from './api-kit.ts';
import { agent } from './agent-kit.ts';
import { ok } from './bricks-kit.ts';
import { drain, runTicks } from '../src/core/events.ts';
import { hooksIdle } from '../src/modules/api/hooks.ts';
import { network } from '../src/modules/engine/http.ts';

let t: TestApp;
let base: Awaited<ReturnType<typeof makeBase>>;
let server: Server;
const real = { ...network };
const got: { path: string; id: string; title: string }[] = [];
const at = (path: string) => got.filter((x) => x.path === path);

before(async () => {
  t = await testApp();
  base = await makeBase(t, 'Поставки', [{ name: 'Название', type: 'text' }]);
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d)).on('end', () => {
      got.push({ path: req.url!, id: String(req.headers['webhook-id']), title: Object.values(JSON.parse(body).data.fields ?? {}).join() });
      res.end('ok');
    });
  });
  await new Promise<void>((go) => server.listen(0, '127.0.0.1', go));
  Object.assign(network, { isInternal: (ip: string) => ip !== '127.0.0.1' && real.isInternal(ip), resolve: async () => [{ address: '127.0.0.1', family: 4 }] });
});
after(async () => {
  Object.assign(network, real);
  server.closeAllConnections();
  server.close();
  await t.close();
});
const flush = async (times = 5) => {
  for (let i = 0; i < times; i++) {
    await drain(t.sql);
    await runTicks(t.sql);
    await hooksIdle();
  }
};
const hook = async (path: string): Promise<string> => (await ok(t.admin.post('/webhooks', { name: path, url: `http://shop.test:${(server.address() as AddressInfo).port}${path}`, events: ['row.created'], bases: [base.id], fields: [base.f['Название']] }))).id;
/** Сутки попыток вышли: всё отправленное лежит как недоставленное. */
const lose = (id: string) => t.sql`update webhook_deliveries set state = 'failed', attempts = 8, error = 'нет связи' where hook_id = ${id}`;

test('повторяется всё недоставленное одного получателя, с прежними номерами и в прежнем порядке', async () => {
  const [one, two] = [await hook('/one'), await hook('/two')];
  for (const name of ['Первая', 'Вторая', 'Третья']) {
    await ok(t.admin.post(`/bases/${base.id}/rows`, { data: { [base.f['Название']]: name } }));
    await flush(2);
  }
  assert.deepEqual([at('/one').length, at('/two').length], [3, 3]);
  await lose(one);
  await lose(two);
  const before = at('/one').map((x) => x.id);
  const failed = async (id: string) => (await ok(t.admin.get('/webhooks'))).find((x: any) => x.id === id).failed;
  assert.equal(await failed(one), 3);
  const due = async () => (await t.sql<{ id: string }[]>`select id from webhook_deliveries where hook_id = ${one} order by next_at`).map((x) => `msg_${x.id.replaceAll('-', '')}`);

  assert.deepEqual(await ok(t.admin.post(`/webhooks/${one}/retry`)), { count: 3 });
  assert.deepEqual(await due(), before, 'очередь в том порядке, в каком всё случилось');
  await flush();
  assert.deepEqual(at('/one').slice(3).map((x) => x.id).sort(), [...before].sort());
  assert.deepEqual([await failed(one), await failed(two), at('/two').length], [0, 3, 3], 'чужое не тронуто');
  assert.deepEqual(await ok(t.admin.post(`/webhooks/${one}/retry`)), { count: 0 }, 'повторять больше нечего');

  await ok(t.admin.patch(`/webhooks/${two}`, { active: false }));
  assert.equal((await t.admin.post(`/webhooks/${two}/retry`)).status, 409, 'выключенному ничего не уходит');
  await ok(t.admin.patch(`/webhooks/${two}`, { active: true }));
  const clerk = await t.user({ roles: ['junior'] });
  assert.equal((await clerk.post(`/webhooks/${two}/retry`)).status, 403);

  const ai = await agent(t, t.admin, { full: fullAccess() });
  const done = await ai.ok('run', { operation: 'hooks.retry', input: { hook: '/two', failed: true } });
  assert.equal(done.count ?? done.result?.count, 3, JSON.stringify(done));
  await flush();
  assert.equal(at('/two').length, 6);
});
