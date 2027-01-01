// Приёмка, пункт 43. Агент одним документом меняет правило компании и отметку руководителя в роли. Действует сразу: у вошедших людей, по ключу, у другого агента. Потом всё возвращается одним откатом.
// Каждое правило и каждая отметка по отдельности: choices.test.ts и lead.test.ts.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { ourToday } from '@crm/shared/zone';
import { fullAccess } from '@crm/shared/operations';
import { createRow } from '../src/core/rows.ts';
import { agent, all, type AgentClient } from './agent-kit.ts';
import { makeKey, testApp, type Client, type Key, type TestApp } from './api-kit.ts';
import { ok } from './bricks-kit.ts';

let t: TestApp;
let robot: AgentClient;
let [lead, ann]: Client[] = [];
/** Ключ и агент самого руководителя: они не шире его. */
let key: Key;
let helper: AgentClient;
const month = ourToday().slice(0, 7);

before(async () => {
  t = await testApp();
  lead = await t.user({ roles: ['lead'], team: 'Команда 1', name: 'Тимлид' });
  ann = await t.user({ roles: ['sales'], team: 'Команда 1', name: 'Анна' });
  await ok(t.admin.patch(`/teams/${await t.id('teams', 'Команда 1')}`, { leadId: lead.id }));
  await ok(t.admin.put('/finance/main', { currency: 'EUR' }));
  await t.settle();
  await t.sql.begin(async (tx) => createRow(tx, await t.id('bases', 'staff'), { st_name: 'Анна', st_status: 'works', st_user: ann.id, st_rate: '250000' }, { userId: null }));
  await ok(t.admin.post('/finance/payrolls', { month }));
  await ok(t.admin.put('/grants', { roleId: await t.id('roles', 'lead'), object: 'cap', objectId: 'agents', rights: true }));
  robot = await agent(t, t.admin, { full: { ...fullAccess(), ask: [] } });
  key = await makeKey(t, lead, { scopes: all('write', 'payroll') });
  helper = await agent(t, lead, { scopes: all('write', 'payroll') });
});
after(() => t?.close());

/** Что сейчас может руководитель всеми путями сразу. */
const now = async () => {
  const sheet = (await ok(lead.get(`/finance/payrolls/${month}`))).people.find((p: { userId?: string; id?: string }) => [p.userId, p.id].includes(ann.id));
  const [api, tool] = [await key.call('payroll.get', { month }), await helper.call('read', { operation: 'payroll.get', input: { month } })];
  const bonus = async (send: () => Promise<{ status: number }>) => (await send()).status === 200;
  return {
    screen: sheet.baseFull !== null, api: /250000/.test(JSON.stringify(api.body)), agent: /250000/.test(tool.text),
    team: (await lead.get(`/motivation/people/${ann.id}`)).status === 200,
    self: await bonus(() => lead.post('/finance/accruals', { userId: lead.id, kind: 'bonus', amount: 1, month, comment: 'За скорость' })),
    selfApi: await bonus(() => key.call('payroll.accrue', { person: 'Тимлид', kind: 'bonus', amount: 1, month, comment: 'За скорость' })),
  };
};
const CLOSED = { screen: false, api: false, agent: false, team: true, self: false, selfApi: false };
const OPEN = { screen: true, api: true, agent: true, team: false, self: true, selfApi: true };

test('один документ агента меняет правило и отметку: действует сразу везде, откат возвращает всё', async () => {
  assert.deepEqual(await now(), CLOSED);
  const doc = { parts: { choices: { bonusSelf: 'lead' }, rights: { lead: { lead: { pay: true, growth: false } } } } };
  const plan = await robot.ok('plan_config', { doc });
  assert.match(JSON.stringify(plan), /премию или штраф самому себе/);
  assert.match(JSON.stringify(plan), /Видит оклад/);
  assert.deepEqual(await now(), CLOSED, 'план ничего не меняет');

  const { history } = await robot.ok('apply_config', { doc });
  // Никто не выходил и не входил заново.
  assert.deepEqual(await now(), OPEN);
  const { values } = await ok(t.admin.get('/choices'));
  assert.equal(values.bonusSelf, 'lead', 'страница «Правила компании» показывает то же');
  const grants = await ok(t.admin.get(`/roles/${await t.id('roles', 'lead')}/grants`)).catch(() => null);
  if (grants) assert.match(JSON.stringify(grants), /"pay":true/);
  const log = await ok(t.admin.get('/config/history'));
  assert.equal((log.items ?? log)[0].id, history, 'в истории устройства это одна запись');

  await robot.ok('undo_config', { history });
  assert.deepEqual(await now(), CLOSED, 'один откат вернул и правило, и отметку');
  // То же самое мышкой: агент и экран меняют одно место.
  await ok(t.admin.put('/choices/bonusSelf', { value: 'lead' }));
  assert.match(JSON.stringify(await robot.ok('get_config', { pick: ['choices'] })), /"bonusSelf":"lead"/);
});
