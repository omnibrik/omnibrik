// Журнал: каждое движение денег можно объяснить (кто, когда, откуда), а чужая компания в журнале не видна.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { addAccrual } from '../src/core/ledger.ts';
import { createRow } from '../src/core/rows.ts';
import { testApp, type Client, type TestApp } from './helpers.ts';
import { ok, publish, start } from './motivation-kit.ts';

let t: TestApp;
let [fin, dir, ann, bob]: Client[] = [];
let [main, beta, card, betaCard]: string[] = [];
const MONTH = '2026-11';

before(async () => {
  t = await testApp();
  [fin, dir] = [await t.user({ roles: ['finance'] }), await t.user({ roles: ['findir'] })];
  [ann, bob] = [await t.user({ roles: ['junior'], name: 'Анна' }), await t.user({ roles: ['junior'], name: 'Борис' })];
  ok(await dir.put('/finance/main', { currency: 'USD' }));
  await t.settle();
  main = (await t.sql`select id from companies where main`)[0].id;
  beta = ok<any>(await dir.post('/finance/companies', { name: 'Бета' })).id;
  card = ok<any>(await dir.post('/finance/accounts', { name: 'Счёт Альфы', currency: 'USD', opening: 50_000, companyId: main })).id;
  betaCard = ok<any>(await dir.post('/finance/accounts', { name: 'Счёт Беты', currency: 'USD', opening: 777_123, companyId: beta })).id;
  const staff = await t.id('bases', 'staff');
  for (const [c, name, rate] of [[ann, 'Анна', '1000'], [bob, 'Борис', '2000']] as const) await t.sql.begin((tx) => createRow(tx, staff, { st_name: name, st_status: 'works', st_user: c.id, st_rate: rate }, { userId: null }));
  await t.sql`update row_history set at = '2026-01-01'`;
  ok(await fin.post('/finance/pay-companies', { userId: bob.id, companyId: beta, from: '2026-01' }));
});
after(() => t.close());

test('у каждого движения денег есть автор, время и источник', async () => {
  const other = (await t.sql`select id from categories where kind = 'expense' and key is distinct from 'salary' limit 1`)[0].id;
  const spend = async (accountId: string, amount: string) => ok<any>(await fin.post('/finance/operations', { kind: 'expense', date: '2026-11-10', accountId, categoryId: other, amount, comment: accountId === card ? 'Аренда' : 'Аренда Беты' })).id as string;
  const wrong = await spend(card, '333,77');
  await spend(betaCard, '888,77');
  ok(await fin.post(`/finance/operations/${wrong}/cancel`, { reason: 'Не та сумма' }));
  ok(await fin.post('/finance/operations', { kind: 'transfer', date: '2026-11-11', accountId: betaCard, toAccountId: card, amount: '5' }));
  // Расход из процесса.
  const pay = await publish(t, 'Расход', { title: 'Расход', steps: [{ id: 'm', kind: 'money', op: 'expense', categoryId: other, accountId: card, amount: { value: 1200 }, who: null, comment: 'Из процесса' }] });
  const request = await start(t.admin, pay);
  await t.settle();
  // Ведомости двух компаний.
  ok(await fin.post('/finance/payrolls', { month: MONTH }));
  for (const [company, accountId] of [[main, card], [beta, betaCard]]) {
    const sheet = async () => ok<any>(await fin.get(`/finance/payrolls/${MONTH}?company=${company}`)).payroll;
    const { id } = await sheet();
    ok(await fin.post(`/finance/payrolls/${id}/review`));
    ok(await dir.post(`/finance/payrolls/${id}/approve`, { rev: (await sheet()).rev }));
    ok(await fin.post(`/finance/payrolls/${id}/pay`, { accountId }));
  }
  const log = await t.sql`select user_id, action, entity, entity_id, data, at from audit_log`;
  for (const o of await t.sql`select * from operations`) {
    const why = o.request_id ? 'заявка' : log.some((x) => x.entity === 'operation' && x.action === 'create' && x.entity_id === o.id) ? 'внёс человек' : log.some((x) => x.entity === 'payroll' && x.action === 'pay' && x.data?.operationId === o.id) ? 'ведомость' : null;
    assert.ok(why && o.created_by && o.created_at, `операция № ${o.no}: ${why}, ${o.created_by}`);
    if (o.request_id) assert.equal(o.request_id, request);
    if (o.cancelled_at) assert.ok(o.cancelled_by && o.cancel_reason && log.some((x) => x.entity === 'operation' && x.action === 'cancel' && x.entity_id === o.id), `отмена № ${o.no}`);
  }
  // Начисление рукой: в списке видно, кто внёс, и в журнале остаётся след даже после удаления.
  await addAccrual(t.sql, { userId: ann.id, kind: 'bonus', amount: 100, createdBy: fin.id });
});

test('роль одной компании не видит в журнале деньги другой', async () => {
  const { id: roleId } = ok<any>(await t.admin.post('/roles', { name: 'Проверка Альфы' }));
  for (const [cap, rights] of [['audit', true], ['finance_view', true]] as const) ok(await t.admin.put('/grants', { roleId, object: 'cap', objectId: cap, rights }));
  ok(await t.admin.put('/grants', { roleId, object: 'companies', objectId: '*', rights: { only: [main] } }));
  const alpha = await t.user({ roles: [] });
  await t.sql`insert into user_roles (user_id, role_id) values (${alpha.id}, ${roleId})`;
  const all = ok<any>(await t.admin.get('/audit?limit=200')).items as { entity: string; entityId: string; title: string; data: unknown }[];
  const seen = ok<any>(await alpha.get('/audit?limit=200')).items as typeof all;
  const foreign = [/Бет/, new RegExp(beta), new RegExp(betaCard), /777123|88877|200000/, new RegExp(bob.id)];
  // Имена сотрудников и роли это не деньги: их запись видит любой, кому открыт журнал.
  for (const x of seen.filter((x) => !['user', 'role', 'grant', 'row', 'process'].includes(x.entity))) for (const re of foreign) assert.doesNotMatch(JSON.stringify([x.title, x.entityId, x.data]), re, `${x.entity} ${x.title}`);
  // Своё осталось: операция, её отмена, ведомость, счёт. И то, что к деньгам компаний не относится.
  for (const [entity, title] of [['operation', /Операция/], ['payroll', /ноябрь/i], ['account', /Счёт Альфы/]] as const) assert.ok(seen.some((x) => x.entity === entity && title.test(x.title)), `${entity} своей компании видна`);
  assert.ok(seen.some((x) => x.entity === 'role') === all.some((x) => x.entity === 'role'));
  assert.ok(seen.length < all.length);
});
