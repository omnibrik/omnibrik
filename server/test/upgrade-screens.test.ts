// Проверка после обновления и восстановления: открывает базы и начатые заявки от имени администратора.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { compare, measure, tryScreens } from '../src/modules/system/measure.ts';
import { testApp, type TestApp } from './helpers.ts';

let t: TestApp;
before(async () => { t = await testApp(); });
after(() => t.close());

test('первый администратор ещё не сменил временный пароль: проверка всё равно открывает каждую базу', async () => {
  const before = await measure(t.sql);
  await t.sql`update users set must_change_password = true where login = 'admin'`;
  // Человека с таким паролем система никуда не пускает, и это остаётся как было.
  assert.equal((await t.admin.get('/bases')).status, 403);
  const lines = [...compare(before, await measure(t.sql)), ...(await tryScreens(t.app, t.sql))];
  assert.deepEqual(lines.filter((x) => !x.ok), []);
  const bases = lines.find((x) => x.id === 'bases')!;
  assert.ok(Number(bases.text.params?.n) > 0, 'базы действительно открывались');
});

test('работающего администратора нет: проверка говорит об этом, а не молчит', async () => {
  await t.sql`update users set status = 'dismissed' where id in (select user_id from user_roles join roles on roles.id = role_id where is_admin)`;
  assert.deepEqual((await tryScreens(t.app, t.sql)).map((x) => [x.id, x.ok]), [['screens', false]]);
});
