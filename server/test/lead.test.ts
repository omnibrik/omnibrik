// Что открыто руководителю о людях его команд. Решают отметки в роли, а не код.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { addDays } from '@crm/shared/report';
import { ourToday } from '@crm/shared/zone';
import type { Plan } from '@crm/shared/config/doc';
import { toMinor } from '@crm/shared/money';
import { emptyCommission, type Growth, type PeopleReply } from '@crm/shared/motivation';
import { leadMay, type LeadGrant } from '@crm/shared/rights';
import { refreshLang } from '../src/core/lang.ts';
import { loadUser } from '../src/core/access.ts';
import { narrow } from '../src/core/operations.ts';
import { createRow } from '../src/core/rows.ts';
import { testApp, type Client, type TestApp } from './helpers.ts';
import { close, DEAL, ok, publish } from './motivation-kit.ts';

let t: TestApp;
let [lead, ann]: Client[] = [];
let [role, sheetId] = ['', ''];
const month = ourToday().slice(0, 7);
const kzt = (n: number) => toMinor(n, 'KZT');
const day = (shift: number) => addDays(ourToday(), shift);
const plain = (s: string | null) => s?.replace(/\s/g, ' ');

const allow = async (rights: LeadGrant | null) => ok(await t.admin.put('/grants', { roleId: role, object: 'lead', objectId: '*', rights }));
const growth = async () => ok(await lead.get<Growth>(`/motivation/people/${ann.id}`));
const sheet = async () => ok(await lead.get(`/finance/payrolls/${month}`)).people[0];
const card = async () => ok(await lead.get(`/finance/payrolls/${sheetId}/people/${ann.id}`));

before(async () => {
  t = await testApp();
  await t.sql`insert into settings (key, value) values ('workdays', ${t.sql.json({ days: [1, 2, 3, 4, 5, 6, 7], from: '09:00', to: '18:00', holidays: [], timezone: 'UTC' })})`;
  // Пояс записан мимо программы: без этого «сегодня» здесь считалось бы по часам компьютера, и ночью дни разошлись бы.
  await refreshLang(t.sql);
  lead = await t.user({ roles: ['lead'], team: 'Команда 1', name: 'Тимлид' });
  await t.sql`update teams set lead_id = ${lead.id} where name = 'Команда 1'`;
  ann = await t.user({ roles: ['sales'], team: 'Команда 1', name: 'Анна' });
  role = await t.id('roles', 'lead');
  ok(await t.admin.put('/settings/time', { activity: true, shifts: false, off: [], maxShift: 14 }));
  ok(await t.admin.put('/finance/main', { currency: 'KZT' }));
  await t.settle();
  await t.sql.begin(async (tx) => createRow(tx, await t.id('bases', 'staff'), { st_name: 'Анна', st_status: 'works', st_user: ann.id, st_rate: '250000' }, { userId: null }));
  const deal = await publish(t, 'Быстрая сделка', DEAL);
  const made = ok<any>(await t.admin.post('/motivation/rules', { name: 'Процент со сделки', def: { ...emptyCommission(), processes: [deal], of: ['data.sum'], rate: 7 } })).id;
  ok(await t.admin.post(`/motivation/rules/${made}/on`));
  await close(t, ann, deal, { cur: 'KZT', sum: '1000' });
  ok(await t.admin.post('/finance/payrolls', { month }));
  sheetId = ok(await t.admin.get(`/finance/payrolls/${month}`)).payroll.id;
});
after(() => t?.close());

test('без отметок видны суммы, но не ставки и не оклады', async () => {
  const g = await growth();
  assert.deepEqual([g.rates, g.commissions[0].amount, g.commissions[0].how, g.total, g.moneyHidden], [null, kzt(70), null, kzt(70), undefined]);
  const p = await sheet();
  assert.deepEqual([p.total, p.base, p.baseFull, p.lines.map((l: any) => l.kind)], [null, null, null, ['percent']]);
  assert.ok(!JSON.stringify(await card()).includes('7%'), 'по какой ставке посчитано, не видно и в начислениях');
  assert.equal(ok(await lead.get<PeopleReply>('/motivation/people')).people[0].commission, kzt(70));
});

test('отметка открывает ставку комиссии, другая оклад', async () => {
  await allow({ rates: true });
  const g = await growth();
  assert.deepEqual([g.rates?.length, plain(g.commissions[0].how)], [1, '7% от 1 000 ₸']);
  assert.ok(JSON.stringify(await card()).includes('7%'));
  assert.equal((await sheet()).total, null, 'ставка комиссии оклад не открывает');
  await allow({ rates: true, pay: true });
  const p = await sheet();
  assert.ok(p.baseFull === kzt(250_000) && p.total > 0 && p.lines.some((l: any) => l.kind === 'salary'));
  assert.equal((await lead.get(`/finance/payrolls/${month}/export`)).status, 403, 'всю ведомость отметка руководителя не открывает');
});

test('выключенное закрыто везде, а просьбы о времени решает тот, кто выше', async () => {
  await allow({ accruals: false });
  const g = await growth();
  assert.deepEqual([g.commissions, g.total, g.moneyHidden], [[], 0, true]);
  assert.equal(ok(await lead.get<PeopleReply>('/motivation/people')).people[0].commission, null);
  assert.equal((await lead.get(`/finance/payrolls/${month}`)).status, 403);
  assert.equal((await lead.get(`/finance/payrolls/${sheetId}/people/${ann.id}`)).status, 403);

  const ask = async (date: string) => {
    ok(await ann.post('/time/fixes', { day: date, minutes: 180, reason: 'Забыла отметить' }));
    return (await t.sql`select user_id from notifications where text like '%просит исправить время%' order by id desc limit 1`)[0].user_id;
  };
  assert.equal(await ask(day(-1)), lead.id);
  await allow({ growth: false, time: false, hours: false, bonus: false });
  assert.equal(await ask(day(-2)), t.admin.id);
  for (const url of ['/motivation/people', `/motivation/people/${ann.id}`, `/motivation/users/${ann.id}/level`, `/time/sheet?from=${day(-2)}&to=${day(0)}`, `/time/people/${ann.id}?from=${day(-2)}&to=${day(0)}`]) assert.equal((await lead.get(url)).status, 403, url);
  assert.equal((await lead.post('/finance/accruals', { userId: ann.id, kind: 'bonus', amount: 10, month, comment: 'За скорость' })).status, 403);
  assert.equal(ok(await ann.get<Growth>('/motivation/me')).commissions.length, 1, 'сам человек своё видит всегда');
  await allow(null);
  ok(await lead.post('/finance/accruals', { userId: ann.id, kind: 'bonus', amount: 10, month, comment: 'За скорость' }));
});

test('открыть можно только открытое себе; то же самое меняет документ настройки; ключ без зарплаты ставок не видит', async () => {
  const [r] = await t.sql<{ id: string }[]>`insert into roles (key, name) values ('keeper', 'Права') returning id`;
  await t.sql`insert into grants (role_id, object, object_id, rights) values (${r.id}, 'cap', 'roles', 'true')`;
  const keeper = await t.user({ roles: ['keeper'] });
  const put = (rights: LeadGrant) => keeper.put('/grants', { roleId: role, object: 'lead', objectId: '*', rights });
  assert.equal((await put({ pay: true })).status, 403);
  assert.equal((await put({ accruals: false })).status, 200);
  assert.equal((await put({})).status, 403, 'вернуть как обычно, значит снова открыть суммы');

  await allow({ rates: true });
  const doc = (parts: object, remove?: string[]) => ({ doc: { version: 1, parts, ...(remove ? { remove } : {}) } });
  const apply = async (body: object): Promise<Plan> => {
    const plan = ok(await t.admin.post<Plan>('/config/plan', body));
    assert.deepEqual(plan.problems, []);
    ok(await t.admin.post('/config/apply', { ...body, stamp: plan.stamp }));
    return plan;
  };
  assert.deepEqual(ok(await t.admin.post('/config/export', { pick: ['rights.lead'] })).parts.rights.lead.lead, { rates: true });
  const plan = await apply(doc({ rights: { lead: { lead: { pay: true, growth: false } } } }));
  const text = JSON.stringify(plan.changes);
  assert.ok(text.includes('включено «Видит оклад') && text.includes('выключено «Видит уровни'), text);
  const saved = async () => (await t.sql`select rights from grants where role_id = ${role} and object = 'lead'`)[0]?.rights;
  assert.deepEqual(await saved(), { rates: true, pay: true, growth: false });

  const user = (await loadUser(t.sql, lead.id))!;
  const seen = async (scopes: object) => leadMay((await narrow(t.sql, user, { scopes, extras: [] } as never, Object.keys(scopes))).access, 'pay');
  assert.deepEqual([await seen({ motivation: { '*': 'read' } }), await seen({ payroll: { '*': 'read' } })], [false, true]);

  await apply(doc({}, ['rates', 'pay', 'growth'].map((x) => `rights.lead.lead.${x}`)));
  assert.equal(await saved(), undefined);
});
