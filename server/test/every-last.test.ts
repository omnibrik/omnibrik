// Полная запись вызовов показала четыре адреса, у которых проверки видели только отказ. Здесь у каждого удачный путь.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { FULL_BASE } from '@crm/shared/rights';
import { testApp, type TestApp } from './helpers.ts';
import { addApp, Browser, fails, loginOf, ok, setup } from './signin-kit.ts';

let t: TestApp;
before(async () => { t = await testApp(); });
after(() => t.close());

test('ставку назначили по ошибке: запись убирают, и действует прежняя, а за утверждённый месяц убрать нельзя', async () => {
  const [fin, dir, ann] = [await t.user({ roles: ['finance'] }), await t.user({ roles: ['findir'] }), await t.user({ roles: ['junior'], name: 'Анна' })];
  await ok(dir.put('/finance/main', { currency: 'USD' }));
  await t.settle();
  const [usual, wrong] = [(await ok(dir.post('/finance/pay-schemes', { name: 'Оклад', monthly: true, hourly: false }))).id, (await ok(dir.post('/finance/pay-schemes', { name: 'Не та схема', monthly: true, hourly: false }))).id];
  await ok(fin.post('/finance/pay-terms', { userId: ann.id, schemeId: usual, from: '2026-01-01' }));
  const { id } = await ok(fin.post('/finance/pay-terms', { userId: ann.id, schemeId: wrong, from: '2026-02-01' }));
  const mine = async () => (await ok(fin.get('/finance/pay-terms'))).filter((x: { userId: string }) => x.userId === ann.id).map((x: { scheme: string }) => x.scheme);
  assert.deepEqual(await mine(), ['Не та схема', 'Оклад']);
  await fails(ann.del(`/finance/pay-terms/${id}`), 403);
  await ok(fin.del(`/finance/pay-terms/${id}`));
  assert.deepEqual(await mine(), ['Оклад']);
  await fails(fin.del(`/finance/pay-terms/${id}`), 404);
  assert.equal((await t.sql`select 1 from audit_log where action = 'delete' and entity = 'pay_term' and entity_id = ${ann.id}`).length, 1);
  const [{ id: company }] = await t.sql`select id from companies where main`;
  const first = (await ok(fin.get('/finance/pay-terms'))).find((x: { userId: string }) => x.userId === ann.id).id;
  await t.sql`insert into payrolls (month, kind, status, company_id) values ('2026-03-01', 'salary', 'approved', ${company})`;
  assert.match((await fails(fin.del(`/finance/pay-terms/${first}`), 409)).body.error.message, /уже утверждена/);
});

test('счёт из архива возвращается и снова принимает деньги', async () => {
  const dir = await t.user({ roles: ['findir'] });
  const { id } = await ok(dir.post('/finance/accounts', { name: 'Старая касса', kind: 'cash', currency: 'EUR' }));
  const now = async () => (await ok(dir.get('/finance/accounts'))).find((x: { id: string }) => x.id === id);
  await ok(dir.post(`/finance/accounts/${id}/archive`));
  assert.equal((await now()).archived, true);
  await ok(dir.post(`/finance/accounts/${id}/restore`));
  assert.equal((await now()).archived, false);
  await fails((await t.user({ roles: ['junior'] })).post(`/finance/accounts/${id}/restore`), 403);
});

test('новые запасные коды отменяют прежние', async () => {
  await setup(t.admin, { ways: ['app'] });
  const { id } = await t.user({ roles: ['junior'] });
  const login = await loginOf(t, id);
  const b = new Browser(t);
  await ok(b.login(login));
  await fails(b.post('/signin/backup'), 400);
  const { codes: old } = await addApp(b);
  const { codes } = await ok(b.post('/signin/backup'));
  assert.deepEqual([codes.length, new Set(codes).size, codes.some((x: string) => old!.includes(x))], [10, 10, false]);
  const other = new Browser(t, { ip: '198.51.100.20' });
  await ok(other.login(login));
  await fails(other.post('/signin/second', { way: 'backup', code: old![0] }), 400);
  await ok(other.post('/signin/second', { way: 'backup', code: codes[0] }));
  assert.ok(await other.inside());
  assert.equal((await ok(b.get('/signin/mine'))).backup, 9);
});

test('права на один объект видны одним списком, и только тому, кто им управляет', async () => {
  const [base, sales] = [await t.id('bases', 'orders'), await t.id('roles', 'sales')];
  await ok(t.admin.put('/grants', { roleId: sales, object: 'base', objectId: base, rights: FULL_BASE }));
  const list = await ok(t.admin.get(`/grants?object=base&objectId=${base}`));
  const own = (Array.isArray(list) ? list : list.grants).find((x: { roleId: string }) => x.roleId === sales);
  assert.deepEqual([own.rights.view, own.rights.edit], ['all', 'all']);
  await fails((await t.user({ roles: ['junior'] })).get(`/grants?object=base&objectId=${base}`), 403);
});
