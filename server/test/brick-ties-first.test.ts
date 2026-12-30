// Первый вход: подсказку видит только тот, кто сидит у себя, а временный пароль просят один раз.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { config } from '../src/config.ts';
import { isPrivate } from '../src/modules/auth/near.ts';
import { ok } from './bricks-kit.ts';
import { testApp, type TestApp } from './helpers.ts';

let t: TestApp;
before(async () => { t = await testApp({ empty: true }); });
after(() => t.close());

test('подсказка о первом входе не уходит в интернет: ни прямо, ни через прокси, о котором сервер не знает', async () => {
  await t.sql`update users set must_change_password = true`;
  const first = async (remoteAddress: string, headers: Record<string, string> = {}) => (await t.app.inject({ url: '/api/signin/options', remoteAddress, headers: { host: 'localhost:4000', ...headers } })).json().first === true;
  assert.deepEqual([await first('127.0.0.1'), await first('::1'), await first('192.168.1.20', { host: '192.168.1.5:4000' }), await first('10.0.0.7', { host: 'crm.local' })], [true, true, true, true]);
  assert.deepEqual([await first('203.0.113.9'), await first('2001:db8::1')], [false, false]);
  assert.equal(await first('127.0.0.1', { 'x-forwarded-for': '203.0.113.9' }), false, 'прокси на том же сервере');
  assert.equal(await first('172.17.0.1', { host: 'crm.example.com' }), false, 'Docker подставляет свой адрес вместо адреса человека');
  assert.deepEqual(['127.0.0.1', '::ffff:10.1.2.3', '172.32.0.1', '100.64.0.1', 'fe80::1%eth0', 'мусор'].map(isPrivate), [true, true, false, false, true, false]);
  assert.equal(config.trustProxy, false);
  await t.sql`update users set must_change_password = false`;
});

test('временный пароль второй раз не спрашивают, пока вход свежий, а повторить его новым нельзя', async () => {
  const [role] = await t.sql<{ id: string }[]>`select id from roles order by position limit 1`;
  const made = await ok(t.admin.post('/users', { name: 'Новый Человек', roleIds: [role.id] }));
  const login = async () => {
    const r = await t.app.inject({ method: 'POST', url: '/api/login', payload: { login: made.login, password: made.password } });
    return String(r.headers['set-cookie']).split(';')[0];
  };
  const change = async (cookie: string, payload: object) => (await t.app.inject({ method: 'POST', url: '/api/me/password', headers: { cookie, 'x-crm': '1' }, payload }));
  const cookie = await login();
  assert.equal((await change(cookie, { next: made.password })).json().error.message, 'Новый пароль совпадает с текущим');
  await t.sql`update sessions set proved_at = now() - interval '1 day'`;
  assert.ok((await change(cookie, { next: 'мой-собственный-пароль' })).json().error.fields.current, 'вкладку оставили на сутки');
  assert.equal((await change(cookie, { current: 'неверный', next: 'мой-собственный-пароль' })).statusCode, 400);
  const again = await login();
  assert.equal((await change(again, { next: 'мой-собственный-пароль' })).statusCode, 200);
  // Свой, уже не временный пароль без прежнего не сменить.
  const own = String((await t.app.inject({ method: 'POST', url: '/api/login', payload: { login: made.login, password: 'мой-собственный-пароль' } })).headers['set-cookie']).split(';')[0];
  assert.ok((await change(own, { next: 'ещё-один-пароль-123' })).json().error.fields.current);
});
