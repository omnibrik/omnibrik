// Часы одобрили, когда ведомость уже утверждена, а у человека в ней не было ни часа: деньги не должны пропасть молча.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { registerHours } from '../src/core/ledger.ts';
import { createRow } from '../src/core/rows.ts';
import { testApp, type Client, type TestApp } from './helpers.ts';
import { ok } from './motivation-kit.ts';
import { pdfText } from './papers-kit.ts';

let t: TestApp;
let [fin, dir, ann]: Client[] = [];
let approved = 0;
before(async () => {
  t = await testApp();
  [fin, dir, ann] = [await t.user({ roles: ['finance'] }), await t.user({ roles: ['findir'] }), await t.user({ roles: ['junior'], name: 'Анна' })];
  ok(await dir.put('/finance/main', { currency: 'USD' }));
  await t.settle();
  await t.sql.begin(async (tx) => createRow(tx, await t.id('bases', 'staff'), { st_name: 'Анна', st_status: 'works', st_user: ann.id, st_rate: '2100' }, { userId: null }));
  await t.sql`update row_history set at = '2026-01-01'`;
  registerHours(async (_db, userId, from, to) => ({ hours: userId === ann.id && from <= '2026-10-20' && to >= '2026-10-20' ? approved : 0, waiting: 0 }));
});
after(async () => {
  registerHours(null);
  await t.close();
});

test('за прошлый месяц часов не было вовсе, одобрили их после утверждения', async () => {
  const both = ok(await dir.post('/finance/pay-schemes', { name: 'Оклад и часы', monthly: true, hourly: true, rate: '10' })).id;
  ok(await fin.post('/finance/pay-terms', { userId: ann.id, schemeId: both, from: '2026-10-01' }));
  ok(await fin.post('/finance/payrolls', { month: '2026-10' }));
  const sheet = async (month: string) => ok(await fin.get(`/finance/payrolls/${month}`)) as any;
  const p = (await sheet('2026-10')).payroll;
  ok(await fin.post(`/finance/payrolls/${p.id}/review`));
  ok(await dir.post(`/finance/payrolls/${p.id}/approve`, { rev: (await sheet('2026-10')).payroll.rev }));
  approved = 12;
  ok(await fin.post('/finance/payrolls', { month: '2026-11' }));
  assert.match((await sheet('2026-11')).payroll.warnings.join(), /Анна: за октябрь 2026 одобрено ещё 12 ч/);
});

test('листок называет день, которым провели выплату, а сводка зовёт утвердить того, кому это разрешено', async () => {
  const sheet = async () => ok(await fin.get('/finance/payrolls/2026-10')) as any;
  const { payroll } = await sheet();
  const account = ok(await dir.post('/finance/accounts', { name: 'Зарплатный', currency: 'USD', opening: 10_000 })).id;
  ok(await fin.post(`/finance/payrolls/${payroll.id}/pay`, { accountId: account, date: '2026-11-05' }));
  const file = await t.app.inject({ url: `/api/finance/payrolls/${payroll.id}/people/${ann.id}/slip`, headers: { cookie: fin.cookie } });
  assert.match(pdfText(file.rawPayload), /Выплачено 05\.11\.2026/);

  // Ведомость собрал администратор. Утвердить свою можно, только если так решила компания, и сводка говорит то же самое.
  const own = ok(await t.admin.post('/finance/payrolls', { month: '2026-09' })).id;
  ok(await t.admin.post(`/finance/payrolls/${own}/review`));
  const mine = async () => ok(await t.admin.get('/finance/overview')).waiting.payrolls.find((p: any) => p.id === own).mine;
  for (const allowed of [true, false]) {
    ok(await t.admin.put('/choices/payrollSelf', { value: allowed }));
    assert.equal(await mine(), allowed);
  }
});
