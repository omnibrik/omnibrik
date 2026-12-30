// Людей в команду берут прямо в её окне: правила те же, что при переводе из карточки сотрудника.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { testApp, type Reply, type TestApp } from './helpers.ts';

let t: TestApp;
before(async () => {
  t = await testApp();
});
after(() => t.close());

const ok = async <T = any>(r: Promise<Reply<T>>): Promise<T> => {
  const x = await r;
  assert.equal(x.status, 200, JSON.stringify(x.body));
  return x.body;
};
const person = () => t.user({ roles: ['junior'] });
const teamOf = async (id: string) => (await ok(t.admin.get('/users'))).users.find((u: { id: string }) => u.id === id).teamId;

test('новая команда создаётся сразу с людьми, лишних из неё убирают там же', async () => {
  const [a, b, c] = [await person(), await person(), await person()];
  const { id } = await ok(t.admin.post('/teams', { name: 'Выездная', add: [a.id, b.id] }));
  assert.deepEqual([await teamOf(a.id), await teamOf(b.id)], [id, id]);
  await ok(t.admin.patch(`/teams/${id}`, { add: [c.id], remove: [a.id] }));
  assert.deepEqual([await teamOf(a.id), await teamOf(b.id), await teamOf(c.id)], [null, id, id]);
});

test('пока окно было открыто, человека перевели дальше: из чужой команды он не пропадёт', async () => {
  const a = await person();
  const [one, two] = [(await ok(t.admin.post('/teams', { name: 'Первая', add: [a.id] }))).id, (await ok(t.admin.post('/teams', { name: 'Вторая' }))).id];
  await ok(t.admin.patch(`/users/${a.id}`, { teamId: two }));
  await ok(t.admin.patch(`/teams/${one}`, { remove: [a.id] }));
  assert.equal(await teamOf(a.id), two);
});

test('без права вести сотрудников людей не перевести, а отказ одному отменяет всё сохранение', async () => {
  const a = await person();
  const { id: role } = await ok(t.admin.post('/roles', { name: 'Только команды' }));
  await ok(t.admin.put('/grants', { roleId: role, object: 'cap', objectId: 'teams', rights: true }));
  await t.sql`update roles set key = 'only_teams' where id = ${role}`;
  const only = await t.user({ roles: ['only_teams'] });
  const { id } = await ok(t.admin.post('/teams', { name: 'Закрытая' }));
  const refused = await only.patch(`/teams/${id}`, { name: 'Закрытая 2', add: [a.id] });
  assert.equal(refused.status, 403);
  const lost = await t.admin.patch(`/teams/${id}`, { name: 'Другая', add: [a.id, '00000000-0000-4000-8000-000000000000'] });
  assert.equal(lost.status, 404);
  assert.equal(await teamOf(a.id), null);
  assert.equal((await ok(t.admin.get('/teams'))).find((x: { id: string }) => x.id === id).name, 'Закрытая');
});

test('два перевода одних и тех же людей сразу не запирают друг друга', async () => {
  const people = [await person(), await person(), await person()].map((u) => u.id);
  const [one, two] = [(await ok(t.admin.post('/teams', { name: 'Левая' }))).id, (await ok(t.admin.post('/teams', { name: 'Правая' }))).id];
  const done = await Promise.all([t.admin.patch(`/teams/${one}`, { add: people }), t.admin.patch(`/teams/${two}`, { add: people.toReversed() }), ...people.map((p) => t.admin.patch(`/users/${p}`, { teamId: one }))]);
  assert.deepEqual(done.map((r) => r.status), done.map(() => 200));
  const where = await Promise.all(people.map(teamOf));
  assert.ok(where.every((x) => x === one || x === two));
});

test('нового сотрудника сразу ставят руководить командой: дальше её решения идут ему, а не администратору', async () => {
  const roleId = (await t.sql<{ id: string }[]>`select id from roles where key = 'lead'`)[0].id;
  const leadOf = async (id: string) => (await ok(t.admin.get('/directory'))).teams.find((x: { id: string }) => x.id === id).leadId;
  const { id } = await ok(t.admin.post('/teams', { name: 'Ночная' }));
  const plain = await ok(t.admin.post('/users', { name: 'Просто Человек', roleIds: [roleId], teamId: id }));
  assert.equal(await leadOf(id), null, 'без отметки команда никому не досталась');
  const first = await ok(t.admin.post('/users', { name: 'Анна Первая', roleIds: [roleId], teamId: id, lead: true }));
  assert.equal(await leadOf(id), first.id);
  const second = await ok(t.admin.post('/users', { name: 'Борис Второй', roleIds: [roleId], teamId: id, lead: true }));
  assert.equal(await leadOf(id), second.id);
  const said = async (user: string) => (await t.sql<{ text: string }[]>`select text from notifications where user_id = ${user}`).map((x) => x.text).join(' / ');
  assert.match(await said(second.id), /Вы теперь руководите командой «Ночная»/);
  assert.match(await said(first.id), /Вы больше не руководите командой «Ночная»/);
  assert.equal(await said(plain.id), '');
  // Команду не выбрали: руководить нечем, человек просто создаётся.
  await ok(t.admin.post('/users', { name: 'Без Команды', roleIds: [roleId], lead: true }));
});

test('кто не управляет командами, руководителя вместе с сотрудником не назначит, и сотрудник не появится наполовину', async () => {
  const { id: role } = await ok(t.admin.post('/roles', { name: 'Только люди' }));
  await ok(t.admin.put('/grants', { roleId: role, object: 'cap', objectId: 'users', rights: true }));
  await t.sql`update roles set key = 'only_users' where id = ${role}`;
  const only = await t.user({ roles: ['only_users'] });
  const { id } = await ok(t.admin.post('/teams', { name: 'Чужая' }));
  assert.equal((await only.post('/users', { name: 'Наполовину', roleIds: [role], teamId: id, lead: true })).status, 403);
  assert.equal((await t.sql`select 1 from users where name = 'Наполовину'`).length, 0);
  await ok(only.post('/users', { name: 'Целиком', roleIds: [role], teamId: id }));
});

test('команды стоят в списках по порядку: вторая раньше десятой', async () => {
  for (const name of ['Бригада 10', 'Бригада 2', 'Бригада 1']) await ok(t.admin.post('/teams', { name }));
  const seen = (await ok(t.admin.get('/directory'))).teams.map((x: { name: string }) => x.name).filter((x: string) => x.startsWith('Бригада'));
  assert.deepEqual(seen, ['Бригада 1', 'Бригада 2', 'Бригада 10']);
});
