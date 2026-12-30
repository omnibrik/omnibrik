// Личное наружу разрешает администратор, и разрешает для определённого адреса. Сменил адрес кто-то другой: разрешение кончилось.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { ok, publish, step } from './portal-kit.ts';
import { testApp, type Client, type TestApp } from './helpers.ts';

let t: TestApp;
let u: Client;
let process: string;
before(async () => {
  t = await testApp();
  process = await publish(t, { start: { kind: 'button' }, title: 'Разбор обращения', teams: null, form: [], steps: [step('notify', { id: 'n1', who: { kind: 'starter' }, text: '1' })] } as never) as unknown as string;
  const { id } = await ok<{ id: string }>(t.admin.post('/roles', { name: 'Настройщик' }));
  await ok(t.admin.put('/grants', { roleId: id, object: 'cap', objectId: 'settings', rights: true }));
  u = await t.user({ roles: [] });
  await t.sql`insert into user_roles (user_id, role_id) values (${u.id}, ${id})`;
});
after(() => t.close());

const allow = (target: string) => t.sql`insert into give_permits (process_id, target, ref) values (${process}, ${target}, 'data.phone') on conflict do nothing`;
const allowed = async (target: string) => (await t.sql`select 1 from give_permits where target = ${target}`).length > 0;

test('другой поставщик ИИ получает личное только после нового разрешения', async () => {
  const ai = (url: string, model = 'one') => ({ enabled: true, provider: 'other', url, model, key: 'k-1', limit: null, priceIn: null, priceOut: null });
  await ok(t.admin.put('/ai', ai('https://ai.example.com/v1')));
  await allow('ai');
  await ok(u.put('/ai', ai('https://ai.example.com/v1', 'two')));
  assert.ok(await allowed('ai'), 'тот же адрес: ничего не изменилось');
  await ok(u.put('/ai', ai('https://other.example.net/v1')));
  assert.ok(!(await allowed('ai')));
  await allow('ai');
  await ok(t.admin.put('/ai', ai('https://ai.example.com/v1')));
  assert.ok(await allowed('ai'), 'администратор решает сам');
});
test('другой адрес сервиса тоже', async () => {
  const { id } = await ok<{ id: string }>(t.admin.post('/connections', { name: 'Рассылка', url: 'https://mcp.example.com/mcp', auth: 'none' }));
  await allow(id);
  await ok(u.patch(`/connections/${id}`, { about: 'Письма клиентам', url: 'https://mcp.example.com/v2' }));
  assert.ok(await allowed(id));
  await ok(u.patch(`/connections/${id}`, { url: 'https://other.example.net/mcp' }));
  assert.ok(!(await allowed(id)));
});
