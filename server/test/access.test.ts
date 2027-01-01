import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
// Приложение загружается первым: модули ссылаются на него по кругу.
import { testApp, type Client, type Reply, type TestApp } from './helpers.ts';
import { emptyDef, type ProcessDef, type Step } from '@crm/shared/process';
import { everything } from '@crm/shared/fields';
import { FULL_BASE, NO_BASE } from '@crm/shared/rights';
import { createRow } from '../src/core/rows.ts';

let t: TestApp;
let hr: Client;
const role: Record<string, string> = {};
const team: Record<string, string> = {};
before(async () => {
  t = await testApp();
  for (const r of ['admin', 'junior', 'tester', 'lead', 'hr', 'findir', 'sales']) role[r] = await t.id('roles', r);
  // Роль без собственных прав: её HR выдаёт сам.
  role.intern = (await t.sql`insert into roles (key, name) values ('intern', 'Стажёр') returning id`)[0].id;
  for (const n of [1, 2, 3, 4]) team[n] = await t.id('teams', `Команда ${n}`);
  hr = await t.user({ roles: ['hr'], name: 'Ольга Кадрова' });
});
after(() => t.close());

const ok = async <T = any>(r: Promise<Reply<T>>): Promise<T> => {
  const x = await r;
  assert.equal(x.status, 200, JSON.stringify(x.body));
  return x.body;
};
const statusOf = async (id: string) => (await t.sql`select status from users where id = ${id}`)[0].status;
const login = (name: string, password: string) => t.app.inject({ method: 'POST', url: '/api/login', payload: { login: name, password } });
let n = 0;
async function publish(def: Partial<ProcessDef>): Promise<string> {
  const full = { ...emptyDef(), ...def };
  const name = `Проверка ${++n}`;
  const [p] = await t.sql<{ id: string }[]>`insert into processes (kind_id, name, draft, published) values (${await t.id('process_kinds', 'hr')}, ${name}, ${t.sql.json(full as never)}, 1) returning id`;
  await t.sql`insert into process_versions (process_id, version, name, def) values (${p.id}, 1, ${name}, ${t.sql.json(full as never)})`;
  return p.id;
}
const value = (v: unknown) => ({ kind: 'value', value: v }) as never;
const action = (id: string, inputs: Record<string, unknown>): Step => ({ id: 'act', kind: 'action', action: id, inputs: Object.fromEntries(Object.entries(inputs).map(([k, v]) => [k, value(v)])) }) as never;
const task = (userId: string): Step => ({ id: 'do', kind: 'task', who: { kind: 'user', userId }, action: 'делает работу', form: [], due: null, late: 'remind', watchers: [] }) as never;
const request = async (id: string) => (await t.sql`select status, error, steps, data from requests where id = ${id}`)[0];

test('HR нанимает людей, но не выше своих прав', async () => {
  const made = await ok(hr.post('/users', { name: 'Петров Иван Сергеевич', roleIds: [role.intern], teamId: team[1] }));
  assert.equal(made.login, 'petrov.ivan');
  assert.equal((await ok(hr.post('/users', { name: 'Петров Иван', roleIds: [role.intern] }))).login, 'petrov.ivan2', 'тёзка получает свой логин');
  const entered = await login(made.login, made.password);
  assert.equal(entered.statusCode, 200);
  const cookie = String(entered.headers['set-cookie']).split(';')[0];
  assert.equal((await t.app.inject({ url: '/api/directory', headers: { cookie } })).statusCode, 403, 'до смены временного пароля доступен только его ввод');

  for (const r of ['admin', 'findir']) assert.equal((await hr.post('/users', { name: 'Кто-то', roleIds: [role[r]] })).status, 403, r);
  assert.equal((await hr.patch(`/users/${made.id}`, { roleIds: [role.intern, role.findir] })).status, 403);

  // Роль внутри прав HR выдать можно, а чуть шире нельзя: скрытое от HR поле в роли открыто.
  const staff = await t.id('bases', 'staff');
  const { id: clerk } = await ok(t.admin.post('/roles', { name: 'Помощник HR' }));
  await ok(t.admin.put('/grants', { roleId: clerk, object: 'base', objectId: staff, rights: { ...NO_BASE, view: 'team' } }));
  await ok(hr.patch(`/users/${made.id}`, { roleIds: [role.intern, clerk] }));
  await ok(t.admin.put('/grants', { roleId: role.hr, object: 'base', objectId: staff, rights: { ...FULL_BASE, hidden: ['st_docs'] } }));
  await ok(hr.patch(`/users/${made.id}`, { roleIds: [role.intern] }));
  assert.equal((await hr.patch(`/users/${made.id}`, { roleIds: [clerk] })).status, 403);
  await ok(t.admin.put('/grants', { roleId: role.hr, object: 'base', objectId: staff, rights: FULL_BASE }));

  // Рядовой сотрудник список людей не меняет и не читает.
  const junior = await t.user({ roles: ['junior'] });
  assert.equal((await junior.get('/users')).status, 403);
  assert.equal((await junior.post('/users', { name: 'Кто-то', roleIds: [role.intern] })).status, 403);
});

test('роль с отметкой HR выдаёт при приёме, но не себе и не тем, у кого роли шире', async () => {
  const lead = await ok(hr.post('/users', { name: 'Нанятый тимлид', roleIds: [role.lead] }));
  const [note] = await t.sql`select text, kind from notifications where user_id = ${t.admin.id} order by created_at desc limit 1`;
  assert.deepEqual([note.text, note.kind], ['Ольга Кадрова выдаёт роль «Руководитель команды» сотруднику Нанятый тимлид', 'system']);
  assert.deepEqual((await t.sql`select user_id, data ->> 'roleId' as role from audit_log where action = 'grant_role' and entity_id = ${lead.id}`).map((x) => [x.user_id, x.role]), [[hr.id, role.lead]]);

  for (const r of ['lead', 'intern', 'admin']) assert.equal((await hr.patch(`/users/${hr.id}`, { roleIds: [role.hr, role[r]] })).status, 403, `себе: ${r}`);
  assert.equal((await hr.patch(`/users/${lead.id}`, { roleIds: [role.lead, role.tester] })).status, 403, 'у тимлида роль уже шире, чем у HR');
  assert.equal((await hr.post(`/users/${lead.id}/password`)).status, 403, 'отметка не открывает вход за тимлида');

  // Отметку ставит только администратор и не на всякую роль. Опасное право, появившееся позже, её отключает.
  const keeper = await t.sql`insert into roles (key, name) values ('marker', 'Управляет ролями') returning id`;
  await t.sql`insert into grants (role_id, object, object_id, rights) values (${keeper[0].id}, 'cap', 'roles', 'true')`;
  const marker = await t.user({ roles: ['marker'] });
  assert.equal((await marker.patch(`/roles/${role.intern}`, { hireable: true })).status, 403);
  assert.equal((await marker.patch(`/roles/${role.intern}`, { about: 'Учится' })).status, 200);
  for (const id of [role.admin, role.findir, keeper[0].id]) assert.equal((await t.admin.patch(`/roles/${id}`, { hireable: true })).status, 400);
  await ok(t.admin.put('/grants', { roleId: role.tester, object: 'cap', objectId: 'settings', rights: true }));
  assert.equal((await hr.post('/users', { name: 'Кто-то', roleIds: [role.tester] })).status, 403);
  await ok(t.admin.put('/grants', { roleId: role.tester, object: 'cap', objectId: 'settings', rights: null }));
  await ok(hr.post('/users', { name: 'Нанятый тестировщик', roleIds: [role.tester] }));
});

test('HR не трогает администраторов и не получает пароль человека с правами шире своих', async () => {
  const boss = await t.user({ roles: ['admin'], name: 'Второй администратор' });
  for (const path of ['password', 'block', 'dismiss']) assert.equal((await hr.post(`/users/${boss.id}/${path}`)).status, 403, path);
  assert.equal((await hr.patch(`/users/${boss.id}`, { name: 'Другое имя' })).status, 403);
  assert.equal((await hr.put(`/users/${boss.id}/away`, { from: '2099-01-01', until: '2099-01-09', substituteId: null })).status, 403);
  assert.equal((await boss.get('/me')).status, 200, 'вход администратора не закрыт');

  const findir = await t.user({ roles: ['findir'] });
  assert.equal((await hr.post(`/users/${findir.id}/password`)).status, 403);
  const { users } = await ok(hr.get('/users'));
  const can = (id: string) => users.filter((u: any) => u.id === id).map((u: any) => [u.mayChange, u.mayReset])[0];
  assert.deepEqual([can(boss.id), can(findir.id)], [[false, false], [true, false]]);

  // Кто управляет ролями, но не администратор, тоже не выдаёт общих прав, которых у него нет.
  await t.sql`insert into roles (key, name) values ('keeper', 'Хранитель ролей')`;
  await t.sql`insert into grants (role_id, object, object_id, rights) select id, 'cap', c, 'true' from roles, unnest(array['roles', 'users']) c where key = 'keeper'`;
  const keeper = await t.user({ roles: ['keeper'] });
  assert.equal((await keeper.patch(`/users/${keeper.id}`, { roleIds: [await t.id('roles', 'keeper'), role.tester] })).status, 403, 'свои роли не меняет');
  const helper = await t.user({ roles: ['intern'] });
  assert.equal((await keeper.patch(`/users/${helper.id}`, { roleIds: [role.findir] })).status, 403);
  assert.equal((await keeper.post('/roles', { name: 'Копия', copyFrom: role.findir })).status, 403);
  await ok(keeper.patch(`/users/${helper.id}`, { roleIds: [role.tester] }));
  await ok(t.admin.post(`/users/${boss.id}/dismiss`));
});

test('последний администратор остаётся, даже если двое снимают друг друга одновременно', async () => {
  for (const [path, body] of [['block', null], ['dismiss', null], ['roles', [role.junior]]] as const) {
    const second = await t.user({ roles: ['admin'], name: `Администратор ${path}` });
    const act = (who: Client, whom: string) => (path === 'roles' ? who.patch(`/users/${whom}`, { roleIds: body }) : who.post(`/users/${whom}/${path}`));
    const results = await Promise.all([act(t.admin, second.id), act(second, t.admin.id)]);
    const active = await t.sql`select u.id from users u join user_roles ur on ur.user_id = u.id where ur.role_id = ${role.admin} and u.status = 'active'`;
    assert.equal(active.length, 1, path);
    assert.equal(results.filter((r) => r.status === 200).length, 1, path);
    // Возвращаем первого администратора: его вход нужен дальше.
    await t.sql`update users set status = 'active' where id = ${t.admin.id}`;
    await t.sql`insert into user_roles values (${t.admin.id}, ${role.admin}) on conflict do nothing`;
    await t.sql`update users set status = 'dismissed' where id = ${second.id}`;
    if ((await t.admin.get('/me')).status !== 200) {
      const [s] = await t.sql`select password_hash from users where id = ${second.id}`;
      await t.sql`update users set password_hash = ${s.password_hash} where id = ${t.admin.id}`;
      const { headers } = await login('admin', 'проверка-2026');
      const token = String(headers['set-cookie']).split(';')[0].split('=')[1];
      // Клиент стенда держит старую куку: переносим на неё новый вход.
      const { tokenHash } = await import('../src/core/security.ts');
      await t.sql`update sessions set token_hash = ${tokenHash(t.admin.cookie.split('=')[1])} where token_hash = ${tokenHash(token)}`;
    }
  }
  const refused = await t.admin.patch(`/users/${t.admin.id}`, { roleIds: [role.junior] });
  assert.equal(refused.status, 409);
  assert.match(refused.body.error.message, /последний администратор/);
  assert.equal((await t.admin.post(`/users/${t.admin.id}/block`)).status, 400, 'себя заблокировать нельзя');
});

test('увольнение сразу закрывает вход, передаёт задачи и освобождает строки', async () => {
  const lead = await t.user({ roles: ['lead'], team: 'Команда 2', name: 'Тимлид' });
  await ok(t.admin.patch(`/teams/${team[2]}`, { leadId: lead.id }));
  const deputy = await t.user({ roles: ['junior'], team: 'Команда 2', name: 'Заместитель' });
  const leaver = await t.user({ roles: ['junior'], team: 'Команда 2', name: 'Уходящий' });
  const plain = await t.user({ roles: ['junior'], team: 'Команда 2', name: 'Без заместителя' });
  await ok(leaver.put(`/users/${leaver.id}/away`, { from: null, until: null, substituteId: deputy.id }));

  const [base] = await t.sql<{ id: string }[]>`select id from bases where key = 'staff'`;
  const card = await ok(hr.post(`/users/${leaver.id}/card`));
  assert.deepEqual(await ok(hr.post(`/users/${leaver.id}/card`)), card, 'вторая карточка не заводится');
  assert.equal(card.baseId, base.id);

  const mine = await publish({ steps: [task(leaver.id)] });
  const other = await publish({ steps: [task(plain.id)] });
  const [a, b] = [await ok(t.admin.post(`/processes/${mine}/start`, { teamId: team[2] })), await ok(t.admin.post(`/processes/${other}/start`, { teamId: team[2] }))];
  // Строка, выданная без задачи: заявка ждёт другого человека.
  const services = await t.id('bases', 'services');
  await t.sql.begin((tx) => createRow(tx, services, { srv_name: 'Выданный сервис' }, { userId: null, silent: true }));
  const issuing = await publish({ steps: [{ id: 'give', kind: 'issue', baseId: services, filter: everything, who: { kind: 'user', userId: leaver.id }, perTake: 1, perDay: null, repeat: 'once', scope: [], cooldownDays: null, order: 'old', returnHours: null, short: 'partial', exclusive: false, editable: [] } as never, task(lead.id)] });
  await ok(t.admin.post(`/processes/${issuing}/start`, { teamId: team[2] }));
  assert.deepEqual(await ok(hr.get(`/users/${leaver.id}/work`)), { tasks: 1, rows: 1, leads: [], dialogs: 0, shifts: 0, owns: [], ahead: [] });

  assert.equal((await leaver.get('/me')).status, 200);
  await ok(hr.post(`/users/${leaver.id}/dismiss`));
  assert.equal((await leaver.get('/me')).status, 401, 'следующий же запрос отклонён');
  assert.equal((await login((await t.sql`select login from users where id = ${leaver.id}`)[0].login, 'проверка-2026')).statusCode, 403);
  await ok(hr.post(`/users/${plain.id}/block`));
  await t.settle();
  const owner = async (requestId: string) => (await t.sql`select assignee_id from tasks where request_id = ${requestId} and status = 'open'`)[0].assignee_id;
  assert.equal(await owner(a.requestId), deputy.id, 'задача у заместителя');
  assert.equal(await owner(b.requestId), lead.id, 'без заместителя задача у тимлида');
  assert.deepEqual((await t.sql`select status from issued_rows where user_id = ${leaver.id}`).map((r) => r.status), ['returned']);
  assert.equal((await t.sql`select data ->> 'st_status' as s from rows where id = ${card.id}`)[0].s, 'dismissed');

  // Команду с людьми в архив не убрать, а уволенный этому не мешает. Перевод снимает тимлида.
  assert.equal((await t.admin.post(`/teams/${team[2]}/archive`)).status, 409);
  await ok(t.admin.patch(`/users/${lead.id}`, { teamId: team[3] }));
  assert.equal((await t.sql`select lead_id from teams where id = ${team[2]}`)[0].lead_id, null);
  await ok(hr.patch(`/users/${deputy.id}`, { teamId: null }));
  await ok(hr.patch(`/users/${plain.id}`, { teamId: null }));
  await ok(t.admin.post(`/teams/${team[2]}/archive`));
  assert.equal((await hr.patch(`/users/${deputy.id}`, { teamId: team[2] })).status, 400, 'в архивную команду не перевести');

  await ok(hr.post(`/users/${leaver.id}/return`));
  assert.deepEqual([(await t.sql`select status, team_id from users where id = ${leaver.id}`)[0]].map((u) => [u.status, u.team_id]), [['active', null]]);
});

test('отделы: два встречных переноса не создают круг, руководитель видит вложенные команды', async () => {
  const make = async (name: string, parentId: string | null = null) => (await ok(t.admin.post('/teams', { name, parentId }))).id;
  const [a, b] = [await make('Отдел А'), await make('Отдел Б')];
  const c = await make('Группа', b);
  assert.equal((await t.admin.patch(`/teams/${b}`, { parentId: c })).status, 400);
  assert.equal((await t.admin.patch(`/teams/${b}`, { parentId: b })).status, 400);
  const results = await Promise.all([t.admin.patch(`/teams/${a}`, { parentId: c }), t.admin.patch(`/teams/${b}`, { parentId: a })]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 400]);
  await ok(t.admin.patch(`/teams/${a}`, { parentId: null }));
  await ok(t.admin.patch(`/teams/${b}`, { parentId: a }));

  const head = await t.user({ roles: ['lead'], team: 'Отдел А', name: 'Руководитель' });
  const deep = await t.user({ roles: ['junior'], team: 'Группа', name: 'Глубокий' });
  assert.deepEqual((await ok(head.get('/away'))).team, []);
  await ok(t.admin.patch(`/teams/${a}`, { leadId: head.id }));
  assert.deepEqual((await ok(head.get('/away'))).team.map((x: any) => x.id), [deep.id]);
  await ok(head.put(`/users/${deep.id}/away`, { from: '2099-01-01', until: '2099-01-02', substituteId: null }));
  assert.equal((await hr.patch(`/teams/${c}`, { leadId: hr.id })).status, 403, 'себя тимлидом не назначить');

  const refused = await t.admin.post(`/teams/${a}/archive`);
  assert.equal(refused.status, 409);
  assert.match(refused.body.error.message, /Отдел Б/);
  await ok(t.admin.patch(`/users/${deep.id}`, { teamId: null }));
  await ok(t.admin.post(`/teams/${c}/archive`));
  await ok(t.admin.post(`/teams/${b}/archive`));
  await ok(t.admin.post(`/teams/${c}/restore`));
  assert.equal((await t.sql`select parent_id from teams where id = ${c}`)[0].parent_id, null, 'отдел в архиве, команда вернулась наверх');
});

test('права роли действуют на следующий же запрос, удаление роли переводит людей', async () => {
  const { id } = await ok(t.admin.post('/roles', { name: 'Складской', color: 'brown', copyFrom: role.sales }));
  const grants = async (r: string) => (await ok(t.admin.get(`/roles/${r}`))).grants.map((g: any) => JSON.stringify(g)).sort();
  assert.deepEqual(await grants(id), await grants(role.sales), 'копия повторяет права');
  const worker = await t.user({ roles: ['junior'] });
  await ok(t.admin.patch(`/users/${worker.id}`, { roleIds: [id] }));
  assert.equal((await worker.get('/audit')).status, 403);
  await ok(t.admin.put('/grants', { roleId: id, object: 'cap', objectId: 'audit', rights: true }));
  assert.equal((await worker.get('/audit')).status, 200);
  await ok(t.admin.put('/grants', { roleId: id, object: 'cap', objectId: 'audit', rights: null }));
  assert.equal((await worker.get('/audit')).status, 403);

  const asked = await t.admin.post(`/roles/${id}/delete`, {});
  assert.equal(asked.status, 400);
  assert.ok(asked.body.error.fields.moveTo);
  await ok(t.admin.post(`/roles/${id}/delete`, { moveTo: role.junior }));
  assert.deepEqual((await ok(worker.get('/me'))).access.roles.map((r: any) => r.roleId), [role.junior]);
  // Роль, которая согласует платежи, молча исчезнуть не может.
  const used = await t.admin.post(`/roles/${role.findir}/delete`, { moveTo: role.junior });
  assert.equal(used.status, 409);
  assert.match(used.body.error.message, /Согласование платежа/);
  assert.equal((await t.admin.post(`/roles/${role.admin}/delete`, {})).status, 400);
});

test('процесс «Приём на работу» создаёт вход, но не выше прав того, кто его запустил', async () => {
  const lead = await t.user({ roles: ['lead'], team: 'Команда 4', name: 'Принимающий тимлид' });
  await t.sql`update teams set lead_id = ${lead.id} where id = ${team[4]}`;
  const hiring = await t.id('processes', 'hiring');
  const form = { hr_job: 'Стажёр', hr_team: team[4], hr_rate: '500', hr_date: '2026-01-15' };
  const hire = async (name: string, roleId: string) => {
    const r = await ok(hr.post(`/processes/${hiring}/start`, { data: { ...form, hr_name: name, hr_role: roleId } }));
    const [decision] = await t.sql`select id from tasks where request_id = ${r.requestId} and status = 'open' and kind = 'approval'`;
    assert.equal((await lead.post(`/tasks/${decision.id}/take`)).status, 200);
    await ok(lead.post(`/tasks/${decision.id}/decide`, { ok: true }));
    await t.settle();
    return request(r.requestId);
  };
  const people = async () => (await t.sql`select count(*) as n from users`)[0].n;
  for (const r of ['admin', 'findir']) {
    const before = await people();
    const stopped = await hire(`Хитрый ${r}`, role[r]);
    assert.equal(stopped.status, 'error');
    assert.match(stopped.error, /может выдать/);
    assert.equal(await people(), before);
  }

  const done = await hire('Новая Анна', role.intern);
  assert.notEqual(done.status, 'error', done.error);
  const { userId, login: name } = done.steps.hr_user;
  assert.equal(name, 'novaya.anna');
  assert.equal((await t.sql`select count(*) as n from rows where data ->> 'st_user' = ${userId} and deleted_at is null`)[0].n, 1, 'карточка одна и связана со входом');

  // Пароль видит один раз и только тот, кто запустил заявку.
  const [note] = await t.sql`select user_id, link from notifications where link like '/people/password/%' order by created_at desc limit 1`;
  assert.equal(note.user_id, hr.id);
  const slip = `/password-slips/${note.link.split('/').at(-1)}`;
  assert.equal((await t.admin.post(`${slip}/open`)).status, 404);
  assert.equal((await ok(hr.get(slip))).password, undefined);
  const opened = await Promise.all([hr.post(`${slip}/open`), hr.post(`${slip}/open`)]);
  assert.deepEqual(opened.map((r) => r.status).sort(), [200, 404]);
  const { password } = opened.find((r) => r.status === 200)!.body;
  assert.equal((await login(name, password)).statusCode, 200);
  assert.equal(await traces(password), '', 'пароля нет нигде в базе');

  // Остальные действия подчиняются тем же правилам, даже если процесс собрал администратор.
  const block = await publish({ steps: [action('user.block', { userId: t.admin.id })] });
  const r = await request((await ok(hr.post(`/processes/${block}/start`))).requestId);
  assert.match(r.error, /только администратор/);
  const self = await publish({ steps: [action('user.dismiss', { userId: hr.id })] });
  assert.match((await request((await ok(hr.post(`/processes/${self}/start`))).requestId)).error, /Себя уволить нельзя/);
  const move = await publish({ steps: [action('user.move', { userId, teamId: team[1] }), { ...action('user.block', { userId }), id: 'b' } as Step, { ...action('user.unblock', { userId }), id: 'u' } as Step] });
  assert.equal((await request((await ok(hr.post(`/processes/${move}/start`))).requestId)).status, 'done');
  const [moved] = await t.sql`select u.team_id, r.data ->> 'st_team' as card_team, r.team_id as row_team from users u join rows r on r.data ->> 'st_user' = u.id::text where u.id = ${userId}`;
  assert.deepEqual([moved.team_id, moved.card_team, moved.row_team], [team[1], team[1], team[1]]);
  assert.equal(await statusOf(userId), 'active');
  // Без права на людей процесс ничего не делает, кто бы его ни собрал.
  await t.sql`insert into grants (role_id, object, object_id, rights) values (${role.lead}, 'process', ${block}, ${t.sql.json({ start: true, watch: 'own', edit: false })})`;
  assert.match((await request((await ok(lead.post(`/processes/${block}/start`))).requestId)).error, /нет права управлять сотрудниками/);
});

/** Ищет текст во всех таблицах базы. */
async function traces(text: string): Promise<string> {
  const tables = await t.sql<{ name: string }[]>`select table_name as name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`;
  const found: string[] = [];
  for (const { name } of tables) {
    const [x] = await t.sql`select 1 from ${t.sql(name)} x where strpos(x::text, ${text}) > 0 or strpos(x::text, ${Buffer.from(text).toString('hex')}) > 0 limit 1`;
    if (x) found.push(name);
  }
  return found.join(', ');
}

test('временный пароль и секрет не попадают ни в журнал, ни в ответы', async () => {
  const made = await ok(hr.post('/users', { name: 'Тихий Олег', login: 'OLEG', roleIds: [role.intern] }));
  assert.equal(made.login, 'oleg');
  assert.equal((await hr.post('/users', { name: 'Другой', login: 'oleg', roleIds: [role.intern] })).status, 409);
  for (let i = 0; i < 5; i++) await login('oleg', 'неверный пароль');
  assert.equal((await login('oleg', made.password)).statusCode, 429);
  const reset = await ok(hr.post(`/users/${made.id}/password`));
  assert.equal((await login('oleg', made.password)).statusCode, 401, 'старый пароль не действует');
  assert.equal((await login('oleg', reset.password)).statusCode, 200, 'сброс снимает ожидание');
  for (const p of [made.password, reset.password]) assert.equal(await traces(p), '');

  const value = 'sk-ОченьТайно-98765"x';
  assert.equal((await hr.post('/secrets', { name: 'Курсы', value })).status, 403);
  const made2 = await t.admin.post('/secrets', { name: 'Курсы', value });
  assert.equal(made2.status, 200, JSON.stringify(made2.body));
  assert.equal((await t.admin.post('/secrets', { name: 'Курсы', value: 'другое' })).status, 409, 'случайно не затереть');
  await ok(t.admin.post('/secrets', { name: 'Курсы', value, replace: true }));
  const answers = await Promise.all(['/secrets', '/settings', '/directory', '/audit?limit=200', '/audit/values'].map((url) => t.admin.get(url)));
  for (const r of answers) {
    assert.equal(r.status, 200);
    for (const part of ['ОченьТайно', '98765', made.password, reset.password]) assert.ok(!JSON.stringify(r.body).includes(part));
  }
  assert.equal(await traces('ОченьТайно'), '');
  assert.deepEqual(answers[0].body.map((s: object) => Object.keys(s)), [['name', 'createdAt', 'author', 'usedIn']]);
  const http = { id: 'h', kind: 'http', method: 'GET', url: 'https://example.com', headers: [], body: '', secret: 'Курсы', save: [], onError: 'stop' } as never;
  await publish({ steps: [{ id: 'c', kind: 'condition', branches: [{ id: 'x', name: 'Да', when: null, steps: [http] }] } as never] });
  assert.equal((await t.admin.post('/secrets/delete', { name: 'Курсы' })).status, 409, 'нужный процессу секрет не удалить');
  await ok(t.admin.post('/secrets', { name: 'Лишний', value: 'x' }));
  await ok(t.admin.post('/secrets/delete', { name: 'Лишний' }));
});

test('отпуск указывает сам сотрудник, его тимлид или HR; журнал ищет и листается', async () => {
  const lead = await t.user({ roles: ['lead'], team: 'Команда 1', name: 'Ведущий' });
  const stranger = await t.user({ roles: ['lead'], team: 'Команда 3' });
  const worker = await t.user({ roles: ['junior'], team: 'Команда 1', name: 'Отдыхающий' });
  await ok(t.admin.patch(`/teams/${team[1]}`, { leadId: lead.id }));
  const away = { from: '2099-07-01', until: '2099-07-14', substituteId: lead.id };
  await ok(worker.put(`/users/${worker.id}/away`, away));
  await ok(lead.put(`/users/${worker.id}/away`, { ...away, until: '2099-07-20' }));
  await ok(hr.put(`/users/${worker.id}/away`, { ...away, from: '2099-07-02' }));
  assert.equal((await stranger.put(`/users/${worker.id}/away`, away)).status, 403);
  assert.equal((await worker.put(`/users/${lead.id}/away`, { ...away, substituteId: null })).status, 403);
  for (const wrong of [{ until: '2099-06-01' }, { until: null }, { from: '2020-01-01', until: '2020-01-02' }, { substituteId: worker.id }]) assert.equal((await worker.put(`/users/${worker.id}/away`, { ...away, ...wrong })).status, 400, JSON.stringify(wrong));
  assert.ok((await ok(lead.get('/away'))).team.some((x: any) => x.id === worker.id && x.awayFrom === '2099-07-02'));
  assert.deepEqual((await ok(worker.get('/away'))).team, []);

  const q = `/audit?entity=user&entityId=${worker.id}&action=away`;
  const all = await ok(t.admin.get(q));
  assert.equal(all.items.length, 3);
  assert.equal(all.items[0].userId, hr.id);
  const first = await ok(t.admin.get(`${q}&limit=2`));
  assert.equal(first.more, true);
  const rest = await ok(t.admin.get(`${q}&limit=2&before=${first.items[1].id}`));
  assert.deepEqual([...first.items, ...rest.items], all.items);
  assert.equal((await ok(t.admin.get(`${q}&search=${encodeURIComponent('дыхающ')}`))).items.length, 3);
  assert.equal((await ok(t.admin.get(`${q}&to=2020-01-01`))).items.length, 0);
  assert.equal((await hr.get('/audit')).status, 403);

  const w = { days: [6, 1, 1], from: '10:00', to: '19:00', holidays: ['2026-05-09', '2026-01-01', '2026-01-01'], timezone: 'Asia/Karachi' };
  await ok(t.admin.put('/settings', { workdays: w }));
  assert.deepEqual(await ok(t.admin.get('/settings')), { workdays: { ...w, days: [1, 6], holidays: ['2026-01-01', '2026-05-09'] } });
  for (const wrong of [{ days: [] }, { to: '09:00' }, { timezone: 'Луна/База' }]) assert.equal((await t.admin.put('/settings', { workdays: { ...w, ...wrong } })).status, 400);
});
