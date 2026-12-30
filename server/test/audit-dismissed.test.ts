// Уволенный или сменивший пароль теряет всё сразу: сеанс, ключи, календарь и просмотр кабинета глазами клиента.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { loginOf } from './signin-kit.ts';
import { Browser, kit, nextIp, ok } from './portal-kit.ts';
import { testApp, type TestApp } from './helpers.ts';

let t: TestApp;
let k: Awaited<ReturnType<typeof kit>>;
let role: string;
before(async () => {
  t = await testApp();
  k = await kit(t);
  await k.save();
  await k.invite(k.anna);
  role = (await ok(t.admin.post('/roles', { name: 'Настройщик' })) as { id: string }).id;
  for (const [object, objectId, rights] of [['cap', 'settings', true], ['cap', 'agents', true], ['base', k.base.id, { view: 'all', create: true, edit: 'all', remove: 'none', import: false, export: false, hidden: [], readonly: [] }]] as const) {
    await ok(t.admin.put('/grants', { roleId: role, object, objectId, rights }));
  }
});
after(() => t.close());

async function person() {
  const c = await t.user({ roles: [] });
  await t.sql`insert into user_roles (user_id, role_id) values (${c.id}, ${role})`;
  const b = new Browser(t, { ip: nextIp() });
  await ok(b.login(await loginOf(t, c.id)));
  await ok(b.post('/settings/portal/preview', { rowId: k.anna }));
  assert.equal((await b.get('/portal/me')).status, 200);
  const key = await ok<any>(b.post('/keys', { name: 'Выгрузка', rights: { scopes: { bases: { '*': 'read' } }, extras: [] } }));
  const calendar = (await ok<any>(b.post('/calendar/link'))).url as string;
  const byKey = async () => (await t.app.inject({ method: 'POST', url: '/api/v1/me.get', remoteAddress: b.ip, headers: { authorization: `Bearer ${key.token}` }, payload: {} })).statusCode;
  const byLink = async () => (await t.app.inject({ url: new URL(calendar).pathname, remoteAddress: b.ip })).statusCode;
  assert.deepEqual([await byKey(), await byLink()], [200, 200]);
  return { id: c.id, b, byKey, byLink };
}

test('после увольнения не работает ничего из выданного', async () => {
  const p = await person();
  await ok(t.admin.post(`/users/${p.id}/dismiss`));
  assert.equal((await p.b.get('/me')).status, 401);
  assert.deepEqual([await p.byKey(), await p.byLink()], [401, 404]);
  assert.equal((await p.b.get('/portal/me')).status, 401, 'кабинет глазами клиента');
});
test('сброс пароля и выход закрывают и просмотр глазами клиента', async () => {
  const p = await person();
  await ok(t.admin.post(`/users/${p.id}/password`));
  assert.equal((await p.b.get('/portal/me')).status, 401, 'после сброса пароля');
  await t.sql`update users set must_change_password = false where id = ${p.id}`;
  const q = await person();
  await ok(q.b.post('/logout'));
  await t.sql`delete from sessions where user_id = ${q.id}`;
  assert.equal((await q.b.get('/portal/me')).status, 401, 'после выхода');
});
