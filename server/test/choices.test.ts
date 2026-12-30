// Правила компании: ответ меняет поведение, менять его может не каждый, документ настройки и страница говорят об одном и том же.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { CHOICE_IDS, choiceDef, choicesOf, dangerOf, tellChoice, wrongChoice, type ChoicesReply } from '@crm/shared/choices';
import type { Plan } from '@crm/shared/config/doc';
import { createRow } from '../src/core/rows.ts';
import { testApp, type Client, type TestApp } from './helpers.ts';
import { ok } from './motivation-kit.ts';

let t: TestApp;
let [boss, dir, lead, ann]: Client[] = [];
const month = new Date().toISOString().slice(0, 7);
const day = (shift: number) => new Date(Date.now() + shift * 86_400_000).toISOString().slice(0, 10);
const choose = async (id: string, value: unknown) => ok(await t.admin.put(`/choices/${id}`, { value }));

before(async () => {
  t = await testApp();
  [boss, dir] = [await t.user({ roles: ['finance'], name: 'Финансист' }), await t.user({ roles: ['findir'], name: 'Финдиректор' })];
  lead = await t.user({ roles: ['lead'], team: 'Команда 1', name: 'Тимлид' });
  ann = await t.user({ roles: ['sales'], team: 'Команда 1', name: 'Анна' });
  await t.sql`update teams set lead_id = ${lead.id} where name = 'Команда 1'`;
  ok(await dir.put('/finance/main', { currency: 'EUR' }));
  ok(await t.admin.put('/settings/time', { activity: true, shifts: false, off: [], maxShift: 14 }));
  await t.settle();
  await t.sql.begin(async (tx) => createRow(tx, await t.id('bases', 'staff'), { st_name: 'Анна', st_status: 'works', st_user: ann.id, st_rate: '250000' }, { userId: null }));
});
after(() => t?.close());

test('каждый вопрос описан полностью, а обычный ответ ему подходит', () => {
  for (const id of CHOICE_IDS) {
    const d = choiceDef(id);
    assert.equal(wrongChoice(id, d.usual), null, id);
    assert.ok(d.ask.endsWith('?') && tellChoice(id, d.usual), id);
    assert.equal(dangerOf(id, d.usual), null, `${id}: обычный ответ не должен быть опасным`);
    for (const key of Object.keys(d.danger ?? {})) {
      const past = /^([<>])(\d+)$/.exec(key);
      const value = past ? Number(past[2]) + (past[1] === '>' ? 1 : -1) : key === 'true' ? true : key === 'false' ? false : key === 'null' ? null : d.kind === 'number' ? Number(key) : key;
      assert.equal(wrongChoice(id, value), null, `${id}: ${key}`);
      assert.ok(dangerOf(id, value), `${id}: ${key}: предупреждение не показывается`);
      if (past) assert.equal(dangerOf(id, Number(past[2])), null, `${id}: сам порог ещё не опасен`);
    }
  }
  assert.equal(choicesOf({ payrollSelf: 'да', freeTaskTell: 0, baseViews: 'edit' }).payrollSelf, false, 'неподходящее заменяется обычным');
});

test('ведомость: один человек собирает и утверждает, только если так решила компания', async () => {
  await t.sql`insert into user_roles (user_id, role_id) select ${dir.id}, id from roles where key = 'finance' on conflict do nothing`;
  ok(await dir.post('/finance/payrolls', { month }));
  const sheet = async () => ok(await dir.get(`/finance/payrolls/${month}`));
  const { id } = (await sheet()).payroll;
  ok(await dir.post(`/finance/payrolls/${id}/review`));
  assert.equal((await sheet()).can.approve, false);
  assert.equal((await dir.post(`/finance/payrolls/${id}/approve`, { rev: (await sheet()).payroll.rev })).status, 403);
  await choose('payrollSelf', true);
  assert.equal((await sheet()).can.approve, true);
  ok(await dir.post(`/finance/payrolls/${id}/approve`, { rev: (await sheet()).payroll.rev }));
});

test('премия себе, своё время и общие виды: по ответу компании', async () => {
  const bonus = (c: Client) => c.post('/finance/accruals', { userId: c.id, kind: 'bonus', amount: 10, month: lastMonth(), comment: 'За скорость' });
  assert.deepEqual([(await bonus(boss)).status, (await bonus(lead)).status], [200, 403]);
  await choose('bonusSelf', 'nobody');
  assert.equal((await bonus(boss)).status, 403);
  await choose('bonusSelf', 'lead');
  assert.equal((await bonus(lead)).status, 200);

  const fix = async (date: string) => ok(await lead.post('/time/fixes', { day: date, minutes: 180, reason: 'Забыл отметить' })).waiting;
  assert.equal(await fix(day(-1)), true, 'своё время руководитель только просит исправить');
  await choose('timeSelf', 'self');
  assert.equal(await fix(day(-2)), false);
  assert.ok(ok(await lead.get(`/time/sheet?from=${day(-2)}&to=${day(0)}`)).people.some((p: any) => p.id === lead.id && p.manage));

  const services = await t.id('bases', 'services');
  ok(await t.admin.put('/grants', { roleId: await t.id('roles', 'sales'), object: 'base', objectId: services, rights: { view: 'all', create: false, edit: 'none', remove: 'none', import: false, export: false, hidden: [], readonly: [] } }));
  const view = () => ann.post(`/bases/${services}/views`, { name: 'Мои', type: 'table', config: {}, shared: true });
  assert.deepEqual([(await view()).status, ok(await ann.get(`/bases/${services}`)).sharesViews], [403, false]);
  await choose('baseViews', 'edit');
  assert.equal((await view()).status, 403, 'строки этой базы она не меняет');
  await choose('baseViews', 'view');
  assert.deepEqual([(await view()).status, ok(await ann.get(`/bases/${services}`)).sharesViews], [200, true]);
});

test('кто меняет: не каждый, пороги защиты видит только администратор, документ настройки меняет то же самое', async () => {
  assert.equal((await dir.put('/choices/payrollSelf', { value: false })).status, 403);
  assert.equal((await t.admin.put('/choices/payrollSelf', { value: 'yes' })).status, 400);
  assert.equal((await t.admin.put('/choices/toString', { value: true })).status, 400);
  const seen = ok(await ann.get<ChoicesReply>('/choices'));
  assert.ok(!('alertTimes' in seen.values) && seen.values.baseViews === 'view' && !seen.may.length);

  const body = { doc: { version: 1, parts: { choices: { payrollSelf: false, alertNight: null, alertNightHours: { from: '01:00', to: '05:00' } } } } };
  const plan = ok(await t.admin.post<Plan>('/config/plan', body));
  assert.deepEqual([plan.problems, plan.changes[0].lines.length], [[], 3], JSON.stringify(plan.changes));
  assert.ok(plan.changes[0].lines[0].endsWith('Было: да. Станет: нет'), plan.changes[0].lines[0]);
  ok(await t.admin.post('/config/apply', { ...body, stamp: plan.stamp }));
  const now = ok(await t.admin.get<ChoicesReply>('/choices')).values;
  assert.deepEqual([now.payrollSelf, now.alertNight, now.alertNightHours], [false, null, { from: '01:00', to: '05:00' }]);
  const [saved] = await t.sql`select value from settings where key = 'choices'`;
  assert.ok(!('payrollSelf' in saved.value), 'обычный ответ не хранится');
  const risky = ok(await t.admin.post<Plan>('/config/plan', { doc: { version: 1, parts: { choices: { alertsTo: 'none' } } } }));
  assert.ok(risky.warnings.some((w) => w.text.includes('никто не узнает')), 'об опасном ответе план предупреждает');
});

function lastMonth(): string {
  const d = new Date();
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
}
