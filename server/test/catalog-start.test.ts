// Каталог говорит до создания, кто запустит процесс, чего ему не хватит и есть ли уже такой, а после создания помнит, что осталось сделать.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EVERYONE, type CatalogPlan } from '@crm/shared/config/catalog';
import { agent } from './agent-kit.ts';
import { everythingAllowed, makeKey } from './api-kit.ts';
import { draft, make, need, ok, plan, stand } from './catalog-kit.ts';
import type { TestApp } from './helpers.ts';

const role = async (t: TestApp, name: string, caps: string[] = []): Promise<string> => {
  const { id } = await ok(t.admin.post('/roles', { name }));
  for (const x of caps) await ok(t.admin.put('/grants', { roleId: id, object: 'cap', objectId: x, rights: true }));
  return id;
};
const person = async (t: TestApp, name: string, roleId: string) => { const u = await t.user({ roles: [], name }); await t.sql`insert into user_roles (user_id, role_id) values (${u.id}, ${roleId})`; return u; };
const publish = async (t: TestApp, id: string) => { const [{ draft_rev: rev }] = await t.sql`select draft_rev from processes where id = ${id}`; return t.admin.post(`/processes/${id}/publish`, { rev }); };
/** Кому открыт запуск процесса, по названиям ролей. */
const starters = async (t: TestApp, id: string): Promise<string[]> => (await t.sql`select r.name from grants g join roles r on r.id = g.role_id where g.object = 'process' and g.object_id = ${id} and (g.rights ->> 'start')::boolean order by r.name`).map((r) => r.name);

test('процесс для каждого сотрудника открывается всем ролям, остальные ждут ответа', async () => {
  const t = await stand();
  const cook = await role(t, 'Повар');
  await role(t, 'Курьер');
  const start = (p: CatalogPlan) => p.start!;
  const off = start(await plan(t.admin, 'day_off'));
  assert.deepEqual([off.every, off.value, off.ready, off.options.map((o) => o.label).sort()], [true, [EVERYONE], ['Управляющий'], ['Курьер', 'Повар']]);
  const made = await make(t.admin, 'day_off');
  assert.deepEqual(await starters(t, made.id), ['Курьер', 'Повар', 'Управляющий']);
  // Повар действительно видит кнопку и подаёт заявку.
  assert.equal((await publish(t, made.id)).status, 200);
  const anna = await person(t, 'Анна', cook);
  await ok(anna.post(`/processes/${made.id}/start`, { data: { vc_kind: 'rest', vc_from: '2030-03-01', vc_to: '2030-03-05' } }));

  // Кнопка не для всех: предлагают роли на выбор, сама никому не открывается.
  const sale = start(await plan(t.admin, 'contract_ok'));
  assert.deepEqual([sale.every, sale.value], [false, []]);
  const picked = await make(t.admin, 'contract_ok', { start: ['Повар'] });
  assert.ok((await starters(t, picked.id)).includes('Повар') && !(await starters(t, picked.id)).includes('Курьер'));
  // Ответ «никому» тоже ответ.
  const nobody = await make(t.admin, 'trip', { start: [] });
  assert.ok(!(await starters(t, nobody.id)).includes('Повар'));
  // Запускается по ссылке, по дате или самой системой: спрашивать не о чем.
  for (const id of ['candidate', 'probation', 'promotion']) assert.equal((await plan(t.admin, id)).start, null, id);
  assert.equal((await t.admin.post('/catalog/day_off/plan', { start: ['Такой роли нет'] })).status, 400);
});

test('запустить некому: об этом сказано до создания, а тот, кто прав не меняет, открыть никому не может', async () => {
  const t = await stand();
  await role(t, 'Повар');
  // Роли процесса оставили пустыми: новых ролей, которые могли бы его запустить, не появится.
  const p = await plan(t.admin, 'trip', { use: { 'roles.owner': '', 'roles.accountant': '' }, start: [] });
  assert.deepEqual([p.start!.ready, p.start!.value], [[], []]);
  assert.ok(p.notes.some((x) => /^Запускать этот процесс сможет только администратор.*Выберите, кто его запускает/.test(x)), p.notes.join('\n'));
  const builder = await person(t, 'Настройщик', await role(t, 'Настройщик', ['processes', 'bases']));
  const his = await plan(builder, 'trip', { use: { 'roles.owner': '', 'roles.accountant': '' } });
  assert.deepEqual([his.start!.may, his.start!.value], [false, []]);
  assert.ok(his.notes.some((x) => /может тот, кто меняет их права/.test(x)), his.notes.join('\n'));
});

test('агент и программа узнают, кому процесс не откроется, и открывают его параметром', async () => {
  const t = await stand();
  await ok(t.admin.post('/roles', { name: 'Управляющий' }));
  await role(t, 'Повар');
  const a = await agent(t, t.admin, { extras: ['roles'] });
  const card = await a.ok('process_catalog', { process: 'day_off' });
  assert.equal(card.needs.find((n: { ref: string }) => n.ref === 'roles.owner').value !== '+', true);
  // Роль уже была, и сама она процесс не увидит: рядом сказано, чем это открыть.
  assert.ok(card.notes.some((x: string) => x.includes('Роль «Управляющий» этот процесс не увидит') && x.includes('open { "roles.owner": ["process"] }')), card.notes.join('\n'));
  assert.ok(card.notes.some((x: string) => x.includes('"*"')), card.notes.join('\n'));
  assert.deepEqual([card.starts.every, card.starts.ready], [true, []]);
  const made = await a.ok('create_from_catalog', { process: 'day_off', open: { 'roles.owner': ['process'] }, start: ['Повар'] });
  const [{ id }] = await t.sql`select id from processes where key = ${made.key}`;
  assert.deepEqual(await starters(t, id), ['Повар', 'Управляющий']);
  assert.ok(made.todo.some((x: string) => /^Назначьте людей на роль «Управляющий»/.test(x)), made.todo.join('\n'));
  const key = await makeKey(t, t.admin, everythingAllowed);
  const mine = await key.ok('catalog.card', { process: 'trip' });
  assert.ok(mine.notes.some((x: string) => x.includes('open { "roles.owner": ["process"] }')) && mine.todo.length > 0);
  // Открыли всем: говорить об этом больше нечего.
  const all = await key.ok('catalog.card', { process: 'trip', start: ['*'] });
  assert.deepEqual([all.starts.value, all.notes], [['*'], []]);
});

test('агент не предлагает создавать то, что не создастся', async () => {
  const t = await stand();
  // Ключу не дали менять роли, а процессу нужны новые.
  const a = await agent(t, t.admin, { extras: [] });
  const card = await a.ok('process_catalog', { process: 'review_ask' });
  assert.ok(card.problems.length > 0, JSON.stringify(card).slice(0, 400));
  const { text } = await a.call('process_catalog', { process: 'review_ask' });
  assert.ok(/Создать пока нельзя/.test(text) && !/Создать черновик: /.test(text), text.slice(-400));
});

test('процесс-спутник назван заранее и в отказе публикации, а второй раз тот же процесс не заводят', async () => {
  const t = await stand();
  const first = await make(t.admin, 'meeting');
  assert.ok(first.todo.some((x) => x.includes('Опубликуйте и процесс «Поручение сотруднику»')), first.todo.join('\n'));
  const refused = await publish(t, first.id);
  assert.ok(refused.status >= 400 && JSON.stringify(refused.body).includes('Сначала опубликуйте процесс «Поручение сотруднику»'), JSON.stringify(refused.body));
  // Спутник уже лежит черновиком: каталог ведёт к нему, а не к третьему такому же.
  const p = await plan(t.admin, 'errand');
  assert.deepEqual([p.twin?.name, p.twin?.published], ['Поручение сотруднику', false]);
  assert.equal((await publish(t, p.twin!.id)).status, 200);
  assert.equal((await plan(t.admin, 'errand')).twin?.published, true);
  assert.equal((await publish(t, first.id)).status, 200);
  // Второй процесс, которому нужно то же поручение, берёт готовое.
  const project = await make(t.admin, 'project_start');
  assert.ok(!project.todo.some((x) => x.includes('Опубликуйте и процесс')), project.todo.join('\n'));
  assert.equal((await t.sql`select 1 from processes where name like 'Поручение сотруднику%'`).length, 1);
});

test('без основной валюты зарплатный процесс предупреждает и не начинается', async () => {
  const t = await stand();
  const made = await make(t.admin, 'advance');
  const wants = 'Сначала выберите основную валюту: «Финансы», «Настройки»';
  assert.ok(made.todo.includes(wants), made.todo.join('\n'));
  const published = await publish(t, made.id);
  assert.equal(published.status, 200, JSON.stringify(published.body));
  const ask = () => t.admin.post(`/processes/${made.id}/start`, { data: { ad_sum: 100_00 } });
  assert.match(JSON.stringify((await ask()).body), new RegExp(wants.slice(0, 32)), 'остановили до первого согласования');
  assert.equal((await t.sql`select 1 from requests`).length, 0);
  await ok(t.admin.put('/finance/main', { currency: 'USD' }));
  await ok(ask());
  assert.ok(!(await plan(t.admin, 'advance')).todo.includes(wants));
});

test('похожая роль сама не подставляется, но о ней спрашивают', async () => {
  const t = await stand();
  await role(t, 'Директор');
  await role(t, 'Ресепшн');
  const owner = need(await plan(t.admin, 'day_off'), 'roles.owner');
  assert.deepEqual([owner.value, owner.maybe], ['+', 'Директор']);
  const desk = need(await plan(t.admin, 'visit_link'), 'roles.desk');
  if (desk) assert.deepEqual([desk.value, desk.maybe], ['+', 'Ресепшн']);
});

test('в базе уже есть строки: сказано, какое новое поле заполнить, чтобы их выбирали', async () => {
  const t = await stand();
  const { id } = await ok(t.admin.post('/bases', { name: 'Услуги', icon: 'list' }));
  const { fields } = await ok(t.admin.get(`/bases/${id}/structure`));
  const title = fields.find((f: { type: string }) => f.type === 'text').id;
  const before = await plan(t.admin, 'visit_link');
  assert.ok(before.todo.some((x) => x.startsWith('Добавьте строки в базу «Услуги»')), before.todo.join('\n'));
  await ok(t.admin.post(`/bases/${id}/rows`, { data: { [title]: 'Стрижка' } }));
  const after = await plan(t.admin, 'visit_link');
  assert.ok(after.todo.some((x) => /^В базе «Услуги» заполните у нынешних строк поле «Показывать клиентам»/.test(x)), after.todo.join('\n'));
  assert.ok((await draft(t, (await make(t.admin, 'visit_link')).id)).draft.form.length);
});
