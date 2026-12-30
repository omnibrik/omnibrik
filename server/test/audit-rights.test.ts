// Права не расширяются в обход: деньги чужих компаний, скрытые значения и пределы просмотров.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { NO_BASE, type BaseGrant, type Cap } from '@crm/shared/rights';
import { testApp, type Client, type TestApp } from './helpers.ts';

let t: TestApp;
let [main, other, base]: string[] = [];
const ok = <T = any>(r: { status: number; body: T }): T => {
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
};
let n = 0;
/** Роль мимо маршрутов: у того, кого проверяем, права уже такие. */
async function role(caps: Cap[], grants: [object: string, objectId: string, rights: object][] = []): Promise<string> {
  const id = ok(await t.admin.post('/roles', { name: `Проверка ${++n}` })).id as string;
  for (const c of caps) await t.sql`insert into grants (role_id, object, object_id, rights) values (${id}, 'cap', ${c}, 'true')`;
  for (const [object, objectId, rights] of grants) await t.sql`insert into grants (role_id, object, object_id, rights) values (${id}, ${object}, ${objectId}, ${t.sql.json(rights as never)})`;
  return id;
}
async function person(...roles: string[]): Promise<Client> {
  const c = await t.user({ roles: [] });
  for (const id of roles) await t.sql`insert into user_roles (user_id, role_id) values (${c.id}, ${id})`;
  return c;
}
const cap = (c: Client, roleId: string, objectId: string) => c.put('/grants', { roleId, object: 'cap', objectId, rights: true });
const only = (...ids: string[]): [string, string, object] => ['companies', '*', { only: ids }];

before(async () => {
  t = await testApp();
  ok(await t.admin.put('/finance/main', { currency: 'USD' }));
  main = (await t.sql`select id from companies where main`)[0].id;
  other = ok(await t.admin.post('/finance/companies', { name: 'Вторая' })).id;
  base = await t.id('bases', 'services');
});
after(() => t.close());

test('право на деньги нельзя выдать роли, которой открыты чужие компании', async () => {
  const manager = await role(['roles', 'users']);
  const u = await person(manager, await role(['finance_view'], [only(main)]));
  assert.equal((await cap(u, manager, 'finance_view')).status, 403, 'себе: через вторую роль открылись бы все компании');
  const fresh = ok(await u.post('/roles', { name: 'Новая роль' })).id;
  assert.equal((await cap(u, fresh, 'finance_view')).status, 403, 'новой роли без ограничения');
  ok(await u.put('/grants', { roleId: fresh, object: 'companies', objectId: '*', rights: { only: [main] } }));
  ok(await cap(u, fresh, 'finance_view'));
  assert.equal((await u.put('/grants', { roleId: fresh, object: 'companies', objectId: '*', rights: { only: [main, other] } })).status, 403);
  assert.equal((await u.put('/grants', { roleId: fresh, object: 'companies', objectId: '*', rights: null })).status, 403);
});

test('компании открывают по каждому праву на деньги отдельно', async () => {
  // Личные данные открыты во всех компаниях, а деньги только в одной.
  const u = await person(await role(['roles', 'personal']), await role(['finance_view'], [only(main)]));
  const theirs = await role(['finance_view'], [only(main)]);
  assert.equal((await u.put('/grants', { roleId: theirs, object: 'companies', objectId: '*', rights: null })).status, 403);
  assert.equal((await u.put('/grants', { roleId: theirs, object: 'companies', objectId: '*', rights: { only: [other] } })).status, 403);
  ok(await u.put('/grants', { roleId: theirs, object: 'companies', objectId: '*', rights: { only: [] } }));
});

test('роль с деньгами чужих компаний не выдать, не скопировать, и пароль её владельца не сбросить', async () => {
  const wide = await role(['finance_view']);
  const u = await person(await role(['roles', 'users'], [['base', '*', { ...NO_BASE, view: 'all', reveal: 'all' }]]), await role(['finance_view'], [only(main)]));
  const target = await person(wide);
  assert.equal((await u.post('/users', { name: 'Новый Человек', roleIds: [wide] })).status, 403);
  assert.equal((await u.post('/roles', { name: 'Копия', copyFrom: wide })).status, 403);
  assert.equal((await u.post(`/users/${target.id}/password`, {})).status, 403);
});

const grant = (o: Partial<BaseGrant>): BaseGrant => ({ ...NO_BASE, view: 'all', ...o });
test('снять отдельное правило базы нельзя, если общее открывает скрытое шире', async () => {
  const theirs = await role([], [['base', '*', grant({ reveal: 'all' })], ['base', base, grant({ reveal: 'none' })]]);
  const mine = await role(['bases'], [['base', '*', grant({ reveal: 'all' })], ['base', base, grant({ reveal: 'none' })]]);
  const u = await person(mine);
  assert.equal((await u.put('/grants', { roleId: mine, object: 'base', objectId: base, rights: null })).status, 403, 'себе');
  assert.equal((await u.put('/grants', { roleId: theirs, object: 'base', objectId: base, rights: null })).status, 403, 'другой роли');
  // Закрыть скрытое можно всегда, оставить как было тоже.
  ok(await u.put('/grants', { roleId: theirs, object: 'base', objectId: base, rights: grant({ reveal: 'none', create: true }) }));
});
test('пределы просмотров своей роли не снять отдельным правилом', async () => {
  const limits = { list: { hour: 10, day: 20 }, card: { hour: 5, day: 10 } };
  const mine = await role(['bases'], [['base', '*', grant({ limits })]]);
  const u = await person(mine);
  assert.equal((await u.put('/grants', { roleId: mine, object: 'base', objectId: base, rights: grant({}) })).status, 403, 'отдельное правило без пределов');
  ok(await u.put('/grants', { roleId: mine, object: 'base', objectId: base, rights: grant({ limits, create: true }) }));
  assert.equal((await u.put('/grants', { roleId: mine, object: 'base', objectId: base, rights: grant({ limits: { list: { hour: 1000, day: 2000 } } }) })).status, 403);
  // Снять отдельное правило можно: общее даёт те же пределы.
  ok(await u.put('/grants', { roleId: mine, object: 'base', objectId: base, rights: null }));
});
