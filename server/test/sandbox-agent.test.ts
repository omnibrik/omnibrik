// ИИ-агент и пробная копия: одно подключение работает только в ней, другое переносит из неё сделанное обычным apply_config.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { fullAccess, type KeyRights } from '@crm/shared/operations';
import { agent, agentKey, SETUP } from './agent-kit.ts';
import { makeKey } from './api-kit.ts';
import { ok } from './bricks-kit.ts';
import { copyApp, type CopyApp } from './sandbox-kit.ts';

let t: CopyApp;
const ONLY: Partial<KeyRights> = { place: 'copy' };
const live = () => t.sql<{ name: string }[]>`select name from bases order by name`;

before(async () => {
  t = await copyApp();
});
after(() => t.close());

test('пока копии нет, ключ «только копия» не открывает ничего', async () => {
  const key = await agentKey(t.admin, ONLY);
  const r = await t.app.inject({ method: 'POST', url: '/mcp', headers: { authorization: `Bearer ${key.token}`, host: 'localhost:5180', accept: 'application/json, text/event-stream' }, payload: { jsonrpc: '2.0', id: 1, method: 'tools/list' } });
  assert.equal(r.statusCode, 409);
  assert.match(r.body, /открыта только пробная копия/);
});

test('такое подключение дают только агенту и только тот, кому открыта сама копия', async () => {
  const program = await t.admin.post('/keys', { name: 'Сайт', rights: { scopes: {}, extras: [], place: 'copy' } });
  assert.equal(program.status, 400);
  await t.sql`insert into grants (role_id, object, object_id, rights) select id, 'cap', 'agents', 'true' from roles where key = 'junior'`;
  const linker = await t.user({ roles: ['junior'] });
  assert.equal((await linker.post('/keys', { name: 'Агент', source: 'agent', rights: { scopes: SETUP, extras: [], place: 'copy' } })).status, 403);
});

test('агент создаёт копию, работает в ней теми же инструментами, а рабочая система остаётся прежней', async () => {
  const boss = await agent(t, t.admin, { scopes: { ...SETUP, sandbox: { '*': 'remove' } } });
  await boss.fails('write', { operation: 'sandbox.create', input: { rows: 'real' } }, /rows: example/);
  await boss.ok('write', { operation: 'sandbox.create', input: { rows: 'none' } });
  for (;;) {
    const s = await boss.ok('read', { operation: 'sandbox.state', input: {} });
    if (s.status !== 'making') {
      assert.equal(s.status, 'ready', s.error);
      break;
    }
    await new Promise((done) => setTimeout(done, 200));
  }
  await boss.fails('write', { operation: 'sandbox.create', input: {} }, /Копия уже есть/);

  const before = await live();
  const inside = await agent(t, t.admin, ONLY);
  assert.match(inside.client.getInstructions() ?? '', /пробная копия/);
  const doc = { version: 1, parts: { bases: { warranty: { name: 'Гарантии', fields: { title: { name: 'Что сломалось', type: 'text' } } } } } };
  await inside.ok('apply_config', { doc });
  assert.deepEqual(await live(), before, 'в рабочей системе базы те же');
  assert.equal((await t.inside()`select 1 from bases where name = 'Гарантии'`).length, 1);

  // Время и отправки видны изнутри, управление самой копией нет.
  assert.ok((await inside.ok('write', { operation: 'sandbox.time', input: { hours: 72 } })).hoursAhead >= 72);
  assert.deepEqual((await inside.ok('read', { operation: 'sandbox.sent', input: {} })).items, []);
  const crew = await inside.ok('read', { operation: 'sandbox.people', input: {} });
  assert.ok(crew.people.length > 0 && crew.hoursAhead >= 72, JSON.stringify(crew).slice(0, 300));
  // Отвечать не на что: такой отправки в копии нет.
  await inside.fails('write', { operation: 'sandbox.answer', input: { id: 999_999, values: {} } }, /нет|не |нельзя/i);
  await inside.fails('write', { operation: 'sandbox.reply', input: { id: 999_999, text: 'Да' } }, /нет|не |нельзя/i);
  await inside.fails('write', { operation: 'sandbox.remove', input: {} }, /sandbox\.remove/);

  // Перенос идёт обычным путём: документ, проверка, применение.
  const { changes } = await boss.ok('read', { operation: 'sandbox.changes', input: {} });
  assert.deepEqual(changes.map((x: { path: string }) => x.path), ['bases.warranty']);
  const taken = await boss.ok('read', { operation: 'sandbox.doc', input: { take: { 'bases.warranty': 'all' } } });
  await boss.ok('apply_config', { doc: taken.doc });
  assert.ok((await live()).some((b) => b.name === 'Гарантии'));
});

test('полный доступ в копии не даёт ничего в рабочей системе, отзыв действует сразу', async () => {
  const inside = await agent(t, t.admin, { ...ONLY, full: { ...fullAccess(), ask: [] } });
  const made = await inside.ok('run', { operation: 'news.create', input: { title: 'Проверка объявления', text: 'Текст' } });
  assert.ok(made.id);
  assert.equal((await t.sql`select 1 from news where title = 'Проверка объявления'`).length, 0);
  // Тот же ключ через «Попробовать» отвечает рабочая система: прав в ней у него нет.
  const tried = await t.admin.post(`/keys/${inside.id}/try`, { operation: 'rows.find', input: { base: 'Клиенты' } });
  assert.equal(tried.status, 403);
  await ok(t.admin.post(`/keys/${inside.id}/revoke`));
  await assert.rejects(inside.call('get_structure'));
  // Подделать поручительство снаружи нельзя: свои заголовки сервер отбрасывает.
  const forged = await t.app.inject({ method: 'GET', url: '/api/sandbox/inside', headers: { cookie: `${t.admin.cookie}; crm_place=copy`, 'x-crm': '1', 'x-crm-copy': 'x', 'x-crm-copy-key': 'e30=' } });
  assert.equal(forged.statusCode, 404);
});

test('программа с правом удалять убирает копию, а рабочая система остаётся на месте', async () => {
  const before = await live();
  const reader = await makeKey(t, t.admin, { scopes: { sandbox: { '*': 'write' } } });
  assert.equal((await reader.call('sandbox.remove', {})).status, 403);
  const key = await makeKey(t, t.admin, { scopes: { sandbox: { '*': 'remove' } } });
  await key.ok('sandbox.remove');
  assert.equal((await key.ok('sandbox.state')).status, 'none');
  assert.deepEqual(await live(), before);
});
