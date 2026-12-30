// Документ настройки и давний сеанс: важное меняет только тот, кто недавно подтвердил, что это он. Чужое документ и история не показывают.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { HistoryItem } from '@crm/shared/config/doc';
import { ok, publish, step } from './portal-kit.ts';
import { testApp, type Client, type TestApp } from './helpers.ts';

let t: TestApp;
let role: string;
before(async () => {
  t = await testApp();
  role = (await ok<{ id: string }>(t.admin.post('/roles', { name: 'Настройщик' }))).id;
  for (const cap of ['settings', 'processes']) await ok(t.admin.put('/grants', { roleId: role, object: 'cap', objectId: cap, rights: true }));
});
after(() => t.close());

const age = (minutes: number) => t.sql`update sessions set proved_at = now() - make_interval(mins => ${minutes})`;
const apply = async (c: Client, doc: unknown) => {
  const plan = await ok<{ stamp: string }>(c.post('/config/plan', { doc }));
  return c.post('/config/apply', { doc, stamp: plan.stamp });
};
async function person() {
  const c = await t.user({ roles: [] });
  await t.sql`insert into user_roles (user_id, role_id) values (${c.id}, ${role})`;
  return c;
}

test('давний сеанс не меняет важное и через документ настройки', async () => {
  const usual = await t.id('roles', 'junior');
  await age(60);
  for (const parts of [
    { choices: { payrollSelf: true } },
    { rights: { junior: { caps: ['audit'] } } },
    { ai: { url: 'https://ai.example.com/v1', model: 'other' } },
  ]) {
    const r = await apply(t.admin, { version: 1, parts });
    assert.equal(r.status, 403, `${JSON.stringify(parts)}: ${JSON.stringify(r.body)}`);
    assert.equal(r.body.error.code, 'prove');
  }
  assert.equal((await t.sql`select 1 from grants where role_id = ${usual} and object = 'cap' and object_id = 'audit'`).length, 0);
  // Название и цвет роли ничего не открывают.
  assert.equal((await apply(t.admin, { version: 1, parts: { roles: { junior: { about: 'Новый человек' } } } })).status, 200);
  await age(0);
  assert.equal((await apply(t.admin, { version: 1, parts: { choices: { payrollSelf: true } } })).status, 200);
});

test('права, приём и выплаты с давним сеансом просят подтвердить вход', async () => {
  const [junior, admin] = [await t.id('roles', 'junior'), await t.id('roles', 'admin')];
  const someone = await t.user({ roles: ['junior'] });
  await age(60);
  const nobody = '00000000-0000-7000-8000-000000000000';
  for (const [method, url, body] of [
    ['put', '/grants', { roleId: junior, object: 'cap', objectId: 'audit', rights: true }],
    ['patch', `/roles/${junior}`, { hireable: true }],
    ['post', `/roles/${junior}/delete`, { moveTo: admin }],
    ['post', '/users', { name: 'Новый администратор', roleIds: [admin] }],
    ['patch', `/users/${someone.id}`, { roleIds: [admin] }],
    ['patch', `/users/${someone.id}`, { login: 'other' }],
    ['post', `/users/${someone.id}/return`, {}],
    ['post', `/finance/payrolls/${nobody}/approve`, {}],
    ['post', `/finance/payrolls/${nobody}/pay`, {}],
  ] as const) {
    const r = await t.admin[method](url, body);
    assert.equal(r.body?.error?.code, 'prove', `${method} ${url} ${JSON.stringify(body)}: ${r.status} ${JSON.stringify(r.body)}`);
  }
  // Обычная правка карточки не прерывает работу.
  assert.equal((await t.admin.patch(`/users/${someone.id}`, { name: 'Другое имя' })).status, 200);
  await age(0);
});

test('пороги, за которыми следит система, не выгружаются тому, кто их не меняет', async () => {
  const c = await person();
  await ok(t.admin.put('/choices/alertTimes', { value: 7 }));
  const seen = async (who: Client) => {
    const doc = await ok<any>(who.post('/config/export', { pick: ['choices'] }));
    const history = await ok<{ items: HistoryItem[] }>(who.get('/config/history'));
    const plan = await ok<any>(who.post('/config/plan', { doc: { version: 1, parts: { choices: { alertTimes: 9 } } } }));
    return { own: doc.parts.choices, text: JSON.stringify([doc, history.items.filter((h) => h.changes.some((x) => x.part === 'choices')), plan]) };
  };
  const theirs = await seen(c);
  assert.ok(!('alertTimes' in theirs.own) && !('alertNightHours' in theirs.own), JSON.stringify(theirs.own));
  assert.ok('menuEmpty' in theirs.own);
  assert.doesNotMatch(theirs.text, /7 раз/);
  assert.equal((await seen(t.admin)).own.alertTimes, 7);
});

test('история настройки не показывает процессы, которые человеку не открыты', async () => {
  const c = await person();
  await publish(t, { start: { kind: 'button' }, title: 'Тайный процесс', teams: null, form: [], steps: [step('notify', { id: 'n1', who: { kind: 'starter' }, text: 'слово-внутри' })] } as never);
  const text = JSON.stringify((await ok<{ items: HistoryItem[] }>(t.admin.get('/config/history'))).items);
  const [p] = await t.sql`select name from processes order by created_at desc limit 1`;
  assert.ok(text.includes(p.name), 'администратор видит');
  const theirs = JSON.stringify((await ok<{ items: HistoryItem[] }>(c.get('/config/history'))).items);
  assert.ok(!theirs.includes(p.name), theirs.slice(0, 500));
  // Свои правки человек видит и дальше.
  await ok(c.post('/processes', { name: 'Мой процесс', kindId: (await t.sql`select id from process_kinds limit 1`)[0].id }));
  assert.ok(JSON.stringify((await ok<{ items: HistoryItem[] }>(c.get('/config/history'))).items).includes('Мой процесс'));
});
