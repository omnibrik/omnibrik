// Правила о работе: кому уходит задача, когда исполнителя нет, запись денег после ответа ИИ, осторожность ИИ-агента.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { fullAccess } from '@crm/shared/operations';
import type { Step } from '@crm/shared/process';
import { agent } from './agent-kit.ts';
import { draft, ok, publish, start, testApp, type Client, type TestApp } from './bricks-kit.ts';
import { ai, claudeOn, fakeAi, letter, rest, type FakeAi } from './connections-kit.ts';

let t: TestApp;
let m: FakeAi;
let [lead, ann, owner, builder]: Client[] = [];
const choose = (id: string, value: unknown) => ok(t.admin.put(`/choices/${id}`, { value }));
const usual = async () => { await t.sql`delete from settings where key = 'choices'`; };
const refused = async (who: Client, id: string, value: unknown) => assert.equal((await who.put(`/choices/${id}`, { value })).status, 403, id);

before(async () => {
  t = await testApp();
  m = await fakeAi();
  await claudeOn(t);
  lead = await t.user({ roles: ['lead'], team: 'Команда 1', name: 'Лида' });
  await t.sql`update teams set lead_id = ${lead.id} where name = 'Команда 1'`;
  ann = await t.user({ roles: ['sales'], team: 'Команда 1', name: 'Анна' });
  owner = await t.user({ roles: ['sales'], team: 'Команда 2', name: 'Отвечает за процесс' });
  await t.sql`insert into roles (key, name) values ('builder', 'Сборщик')`;
  await t.sql`insert into grants (role_id, object, object_id, rights) select id, 'cap', 'processes', 'true' from roles where key = 'builder'`;
  builder = await t.user({ roles: ['builder'], name: 'Сборщик' });
});
after(async () => {
  await t.close();
  await m.close();
});

test('исполнителя и заместителя нет: задача идёт руководителю, ответственному за процесс или администратору', async () => {
  const gone = await t.user({ roles: ['sales'], team: 'Команда 1', name: 'В отпуске' });
  await t.sql`update users set away_from = current_date - 1, away_until = current_date + 30 where id = ${gone.id}`;
  const p = await publish(t, { steps: [{ id: 'do', kind: 'task', who: { kind: 'user', userId: gone.id }, action: 'звонит', form: [], due: null, late: 'remind', watchers: [] } as Step] });
  await t.sql`update processes set owner_ids = ${[owner.id]} where id = ${p}`;
  const goes = async () => {
    const [team] = await t.sql`select id from teams where name = 'Команда 1'`;
    const r = await start(t.admin, p);
    await t.settle();
    await t.sql`update requests set team_id = ${team.id} where id = ${r}`;
    return (await t.sql`select assignee_id from tasks where request_id = ${r}`)[0].assignee_id;
  };
  assert.equal(await goes(), lead.id);
  await refused(ann, 'taskGone', 'owner');
  await ok(builder.put('/choices/taskGone', { value: 'owner' }));
  assert.equal(await goes(), owner.id);
  await t.sql`update users set status = 'dismissed' where id = ${owner.id}`;
  assert.equal(await goes(), lead.id, 'ответственный уволен: дальше как обычно');
  await t.sql`update users set status = 'active' where id = ${owner.id}`;
  await choose('taskGone', 'admin');
  assert.equal(await goes(), t.admin.id);
  // Пришёл заместитель: правило ни при чём.
  await t.sql`update users set substitute_id = ${ann.id} where id = ${gone.id}`;
  assert.equal(await goes(), ann.id);
  await usual();
});

test('расход после ответа ИИ: обычно решает сотрудник, а начисления и права без него не проходят никогда', async () => {
  const [{ id: category }] = await t.sql`select id from categories where kind = 'expense' and archived_at is null and key is distinct from 'salary' limit 1`;
  const accountId = (await ok(t.admin.post('/finance/accounts', { name: 'Касса', currency: 'USD', opening: 0 }))).id;
  const step = ai({ id: 'x', fill: [{ id: 'sum', name: 'Сумма', type: 'money' }] });
  const spend = { id: 'pay', kind: 'money', op: 'expense', amount: { ref: 'data.sum' }, who: null, comment: 'Чек', categoryId: category, accountId } as Step;
  const bonus = { ...spend, op: 'accrual', who: { kind: 'starter' }, categoryId: null, accountId: null } as Step;
  const issues = async (last: Step) => (await draft(t, { form: letter, steps: [step, last] })).issues();
  assert.match(await issues(spend), /pay: .+деньги.+Подтверждение.+«Правила»/s);
  await refused(lead, 'aiMoney', true);
  await choose('aiMoney', true);
  assert.doesNotMatch(await issues(spend), /решения сотрудника между ними нет/);
  assert.match(await issues(bonus), /pay: .+решения сотрудника между ними нет/s);
  assert.match(await issues({ id: 'd', kind: 'action', action: 'users.dismiss', inputs: {} } as Step), /d: .+решения сотрудника между ними нет/s);

  m.answer = () => ({ values: { field_1: '15' }, why: 'На чеке 15', sure: true });
  const p = await publish(t, { form: letter, steps: [step, spend] });
  const state = async () => rest(t, await start(t.admin, p, { data: { letter: 'Чек из магазина' } }));
  const done = await state();
  assert.equal(done.status, 'done', done.error ?? '');
  assert.equal((await t.sql`select count(*)::int as n from operations where kind = 'expense' and comment like '%Чек%'`)[0].n, 1);
  // Правило вернули: опубликованный процесс останавливается сам, а не пишет дальше.
  await choose('aiMoney', false);
  const stopped = await state();
  assert.equal(stopped.status, 'error');
  assert.match(stopped.error!, /решения сотрудника между ними нет/);
  await usual();
});

test('агент осторожен после чужого текста столько часов и держит столько просьб, сколько решила компания', async () => {
  const c = await agent(t, t.admin, { full: { ...fullAccess(), ask: [] } });
  const name = 'База для агента';
  await c.ok('apply_config', { doc: { parts: { bases: { proba: { name, icon: 'package', title: 'imya', fields: { imya: { name: 'Имя', type: 'text' } } } } } } });
  const ago = (hours: number) => t.sql`update api_keys set foreign_at = now() - make_interval(hours => ${hours}) where id = ${c.id}`;
  const remove = async () => !(await c.call('apply_config', { doc: { remove: ['bases.proba'] }, dry_run: false })).failed;
  const back = async () => { await t.sql`update bases set archived_at = null where name = ${name}`; };
  await ago(2);
  assert.equal(await remove(), false);
  await ago(4);
  assert.equal(await remove(), true, 'обычно три часа');
  await back();
  await choose('agentForeign', 24);
  assert.equal(await remove(), false);
  await ago(25);
  assert.equal(await remove(), true);
  await back();
  await refused(builder, 'agentForeign', 1);

  await choose('agentWaiting', 2);
  const shy = await agent(t, t.admin, { scopes: { config: { '*': 'write' } } });
  const ask = () => shy.call('apply_config', { doc: { remove: ['bases.proba'] }, ask_human: true });
  assert.deepEqual([(await ask()).failed, (await ask()).failed], [false, false]);
  const third = await ask();
  assert.ok(third.failed);
  assert.match(third.text, /уже ждут 2 просьбы/);
  await usual();
  assert.equal((await ask()).failed, false, 'обычно двадцать');
});
