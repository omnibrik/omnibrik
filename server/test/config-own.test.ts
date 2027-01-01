// Готовое решение на системе, которую компания уже вела сама: своё узнаётся, закрытое не открывается, а мимо ничего не работает.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, test } from 'node:test';
import type { CatalogMade, CatalogPlan } from '@crm/shared/config/catalog';
import type { ConfigDoc, Plan } from '@crm/shared/config/doc';
import { testApp, type Client, type TestApp } from './helpers.ts';

type Field = { name: string; type: string; base?: string; required?: boolean };
type Base = { name: string; fields: Record<string, Field> };
const old = JSON.parse(readFileSync(resolve(import.meta.dirname, 'templates-1.3.0.json'), 'utf8')) as Record<string, ConfigDoc>;

const stands: TestApp[] = [];
const stand = async (): Promise<TestApp> => { const t = await testApp({ empty: true }); stands.push(t); return t; };
// Каждая система держит свои соединения с базой: оставить их открытыми до конца файла значит однажды занять все.
afterEach(async () => { for (const t of stands.splice(0)) await t.close(); });

const ok = async <T = any>(r: Promise<{ status: number; body: T }>): Promise<T> => {
  const { status, body } = await r;
  assert.ok(status < 300, `${status} ${JSON.stringify(body)}`);
  return body;
};
const plan = (t: TestApp, target: object): Promise<Plan> => ok(t.admin.post('/config/plan', { publish: true, ...target }));
async function install(t: TestApp, target: object): Promise<Plan> {
  const p = await plan(t, target);
  assert.deepEqual(p.problems, []);
  if (p.changes.length) await ok(t.admin.post('/config/apply', { publish: true, ...target, stamp: p.stamp }));
  return p;
}
async function fromCatalog(t: TestApp, id: string, body: object = {}): Promise<CatalogMade & { plan: CatalogPlan }> {
  const p = await ok<CatalogPlan>(t.admin.post(`/catalog/${id}/plan`, body));
  assert.deepEqual(p.plan.problems, []);
  return { ...(await ok(t.admin.post(`/catalog/${id}/create`, { ...body, stamp: p.plan.stamp }))), plan: p };
}
async function publish(t: TestApp, id: string): Promise<void> {
  const [{ draft_rev: rev }] = await t.sql`select draft_rev from processes where id = ${id}`;
  await ok(t.admin.post(`/processes/${id}/publish`, { rev }));
}
const now = async (t: TestApp): Promise<{ bases: Record<string, Base>; roles: Record<string, { name: string }>; rights: Record<string, any>; processes: Record<string, any> }> => (await ok(t.admin.post('/config/export', {}))).parts;
const called = (list: Record<string, { name: string }>) => Object.values(list).map((x) => x.name);
const makeBase = async (t: TestApp, name: string): Promise<{ id: string; title: string }> => {
  const { id } = await ok(t.admin.post('/bases', { name, icon: 'users' }));
  return { id, title: (await ok(t.admin.get(`/bases/${id}/structure`))).fields.find((f: any) => f.type === 'text').id };
};
const makeField = async (t: TestApp, base: string, body: object): Promise<string> => (await ok(t.admin.post(`/bases/${base}/fields`, body))).id;
const addRow = async (t: TestApp, base: string, data: object): Promise<string> => (await ok(t.admin.post(`/bases/${base}/rows`, { data }))).row.id;
/** Поле и база по ключам документа. */
const baseId = async (t: TestApp, key: string): Promise<string> => (await t.sql`select object_id as id from config_keys where scope = 'bases' and key = ${key}`)[0].id;
const fieldId = async (t: TestApp, base: string, key: string): Promise<string> => (await t.sql`select object_id as id from config_keys where scope = ${`bases/${base}/fields`} and key = ${key}`)[0].id;
async function withRole(t: TestApp, name: string): Promise<Client> {
  const u = await t.user({ roles: [] });
  await t.sql`insert into user_roles (user_id, role_id) select ${u.id}, id from roles where name = ${name}`;
  return u;
}

test('роль, которой контакты видеть нельзя, не увидит их и в своей базе компании, а телефон и почта не задваиваются', async () => {
  for (const [template, role] of [['shop', 'Склад'], ['workshop', 'Мастер'], ['agency', 'Специалист']] as const) {
    const t = await stand();
    const clients = await makeBase(t, 'Клиенты');
    const phone = await makeField(t, clients.id, { name: 'Мобильный', type: 'phone' });
    await makeField(t, clients.id, { name: 'Второй номер', type: 'phone' });
    const mail = await makeField(t, clients.id, { name: 'E-mail', type: 'email' });
    // Телефон, который вели простым текстом, и то, о чём шаблон знать не может.
    const extra = [await makeField(t, clients.id, { name: 'Телефон жены', type: 'text' }), await makeField(t, clients.id, { name: 'Паспорт', type: 'text' })];
    await addRow(t, clients.id, { [clients.title]: 'Анна', [phone]: '+77010000001', [mail]: 'a@example.com', [extra[0]]: '+77010000002', [extra[1]]: 'N 123456' });
    await install(t, { templateId: template });
    const list = Object.values((await now(t)).bases).filter((b) => b.name === 'Клиенты');
    assert.equal(list.length, 1);
    const kinds = Object.values(list[0].fields).map((f) => f.type);
    assert.deepEqual([kinds.filter((k) => k === 'phone').length, kinds.filter((k) => k === 'email').length], [2, 1], template);
    const who = await withRole(t, role);
    const seen = JSON.stringify(await ok(who.post(`/bases/${clients.id}/query`, {})));
    assert.ok(seen.includes('Анна'), template);
    for (const secret of ['+77010000001', '77010000001', 'a@example.com', '+77010000002', '123456']) assert.ok(!seen.includes(secret), `${template}: ${role} видит ${secret}`);
  }
});

test('сначала процесс из каталога на своей базе, потом шаблон: база одна, и процесс на ней работает', async () => {
  const t = await stand();
  const orders = await makeBase(t, 'Заказы');
  await makeField(t, orders.id, { name: 'Сумма', type: 'money' });
  await makeField(t, orders.id, { name: 'Номер отправления', type: 'text' });
  await makeField(t, orders.id, { name: 'Статус', type: 'list', options: ['Новый', 'Собирается', 'Отправлен', 'Получен', 'Отменён'].map((label) => ({ label })) });
  const made = await fromCatalog(t, 'order');
  await publish(t, made.id);
  await install(t, { templateId: 'shop' });
  const { bases, processes } = await now(t);
  assert.deepEqual(called(bases).filter((n) => /^Заказы/.test(n)), ['Заказы']);
  assert.deepEqual(called(processes).filter((n) => /^Обработка заказа/.test(n)), ['Обработка заказа']);
  // Статусы и сумма остались своими: второй «Суммы» нет.
  const own = Object.values(bases).find((b) => b.name === 'Заказы')!;
  const names = Object.values(own.fields).map((f) => f.name);
  assert.equal(new Set(names).size, names.length, names.join());
  await addRow(t, orders.id, { [orders.title]: 'Торт', [await fieldByName(t, orders.id, 'Сумма')]: 500_000 });
  await t.settle();
  assert.equal((await t.sql`select 1 from requests`).length, 1);
  // Отчёт и доска шаблона считают по своим вариантам списка, а не по тем, которых в базе нет.
  const { reports } = (await ok(t.admin.post('/config/export', {}))).parts;
  const { field, stages } = Object.values<any>(reports).find((r) => r.name === 'Воронка заказов').config.funnel;
  const status = own.fields[field] as unknown as { name: string; options: { id: string; label: string }[] };
  assert.deepEqual([status.name, stages.map((id: string) => status.options.find((o) => o.id === id)?.label)], ['Статус', ['Новый', 'Собирается', 'Отправлен', 'Получен']]);
  assert.equal(status.options.length, 7);
  assert.deepEqual((await plan(t, { templateId: 'shop' })).changes, []);
});
const fieldByName = async (t: TestApp, base: string, name: string): Promise<string> => (await ok(t.admin.get(`/bases/${base}/structure`))).fields.find((f: any) => f.name === name).id;

test('кого человек назвал в каталоге, того берёт и шаблон, но общих прав с этим не даёт', async () => {
  const t = await stand();
  for (const name of ['Продажник', 'Сборка', 'Главный кассир']) await ok(t.admin.post('/roles', { name }));
  await makeBase(t, 'Заказы');
  await fromCatalog(t, 'order', { use: { 'roles.manager': 'Продажник', 'roles.packer': 'Сборка' } });
  await fromCatalog(t, 'purchase', { use: { 'roles.owner': 'Главный кассир' } });
  const p = await install(t, { templateId: 'shop' });
  const { roles, rights, processes, bases } = await now(t);
  assert.deepEqual([called(roles).filter((n) => ['Менеджер', 'Склад'].includes(n)), called(bases).filter((n) => /^Заказы/.test(n))], [[], ['Заказы']]);
  // Черновик, который не меняли, вместе с шаблоном начинает работать. Другой остаётся черновиком, и об этом сказано заранее.
  assert.deepEqual([processes.order.published, processes.purchase.published], [true, false]);
  assert.deepEqual(p.warnings.filter((w) => w.kind === 'note' && w.path?.startsWith('processes.')).map((w) => /^Процесс «(.+?)» у вас уже есть, но это черновик/.exec(w.text)?.[1]), ['Закупка товара']);
  const key = (name: string) => Object.entries(roles).find(([, r]) => r.name === name)![0];
  assert.ok(rights[key('Продажник')].bases.zakazy.create);
  // «Входящие» это тоже общее право: роль его не получает, и об этом сказано до установки.
  assert.equal(rights[key('Продажник')].inbox ?? 'none', 'none');
  assert.ok(p.warnings.some((w) => w.kind === 'note' && w.text.startsWith('Роль «Продажник» получит задачи из шаблона, но переписка с клиентами ей не откроется')), JSON.stringify(p.warnings));
  // Финансы шаблона получает новая роль: согласовать закупку это ещё не видеть все деньги.
  assert.deepEqual(rights[key('Главный кассир')]?.caps ?? [], []);
  assert.ok(rights[key('Управляющий')].caps.includes('finance_view'));
  assert.deepEqual((await plan(t, { templateId: 'shop' })).changes, []);
});

test('процесс из каталога остался без базы: шаблон ставит рядом свой, рабочий', async () => {
  const t = await stand();
  await fromCatalog(t, 'order', { use: { 'bases.orders': '' } });
  const p = await install(t, { templateId: 'shop' });
  assert.ok(p.warnings.some((w) => /работает не с базой «Заказы».+«Обработка заказа \(Магазин и заказы\)»/.test(w.text)), JSON.stringify(p.warnings));
  await addRow(t, await baseId(t, 'orders'), { [await fieldId(t, await baseId(t, 'orders'), 'so_what')]: 'Торт', [await fieldId(t, await baseId(t, 'orders'), 'so_sum')]: 500_000 });
  await t.settle();
  assert.equal((await t.sql`select 1 from requests`).length, 1);
  assert.deepEqual((await plan(t, { templateId: 'shop' })).changes, []);
});

test('покупатели не попадают в базу P2P, где новую строку проверяет старший смены', async () => {
  const t = await stand();
  await install(t, { doc: old.p2p });
  for (const templateId of ['shop', 'workshop']) await install(t, { templateId });
  const { bases } = await now(t);
  assert.deepEqual(Object.keys(bases.p2p_clients.fields).filter((k) => k.startsWith('cl_')), []);
  assert.ok('cl_phone' in bases.clients.fields);
  const [base, name] = [await baseId(t, 'clients'), await fieldId(t, await baseId(t, 'clients'), 'cl_name')];
  for (const [i] of [1, 2].entries()) await addRow(t, base, { [name]: 'Анна', [await fieldId(t, base, 'cl_phone')]: `+7701000000${i}` });
  await t.settle();
  assert.equal((await t.sql`select 1 from requests`).length, 0);
  // И в каталоге на неё показывают, но сами её не берут.
  const u = await stand();
  await install(u, { doc: old.p2p });
  const p = await ok<CatalogPlan>(u.admin.post('/catalog/lead_new/plan', {}));
  assert.equal(p.needs.find((n) => n.ref === 'bases.clients')!.value, '+');
});

test('роль с чужим ключом не получает прав шаблона: сначала видно, что шаблон действительно ставили', async () => {
  for (const name of ['Head', 'Owner']) {
    const t = await stand();
    await ok(t.admin.post('/roles', { name, about: 'Наша роль' }));
    const p = await install(t, { templateId: 'shop' });
    const key = name.toLowerCase();
    const { roles, rights } = await now(t);
    assert.ok(!p.changes.some((c) => c.path === `rights.${key}`), name);
    assert.ok(called(roles).includes('Управляющий'));
    assert.deepEqual([roles[key].name, rights[key]?.caps ?? []], [name, []]);
    assert.deepEqual((await plan(t, { templateId: 'shop' })).changes, []);
  }
  // Агентство 1.3.0 ставили: его «Руководитель», даже переименованный, это тот же «Управляющий».
  const t = await stand();
  await install(t, { doc: old.agency });
  await install(t, { doc: { version: 1, parts: { roles: { head: { name: 'Босс' } } } } });
  await install(t, { templateId: 'shop' });
  assert.deepEqual(called((await now(t)).roles).filter((n) => /Управляющий|Босс|Руководитель/.test(n)), ['Босс']);
});

test('поле старого шаблона возвращается из корзины вместе с данными, а не заводится вторым', async () => {
  const t = await stand();
  await install(t, { doc: old.shop });
  const clients = await baseId(t, 'clients');
  const [name, phone, address] = [await fieldId(t, clients, 'sc_name'), await fieldId(t, clients, 'sc_phone'), await fieldId(t, clients, 'sc_address')];
  const row = await addRow(t, clients, { [name]: 'Анна', [phone]: '+77010000001', [address]: 'Абая 1' });
  await ok(t.admin.del(`/fields/${address}`));
  await install(t, { templateId: 'shop' });
  const { fields } = (await now(t)).bases.clients;
  assert.deepEqual([fields.sc_address?.name, 'cl_address' in fields], ['Адрес', false]);
  assert.equal((await t.sql`select data from rows where id = ${row}`)[0].data[address], 'Абая 1');
  assert.deepEqual((await plan(t, { templateId: 'shop' })).changes, []);

  // Поле убрали, а под тем же названием завели своё: шаблон берёт его и старое не трогает.
  const u = await stand();
  await install(u, { doc: old.shop });
  const base = await baseId(u, 'clients');
  await ok(u.admin.del(`/fields/${await fieldId(u, base, 'sc_address')}`));
  await makeField(u, base, { name: 'Адрес', type: 'text' });
  await install(u, { templateId: 'shop' });
  assert.equal(Object.values((await now(u)).bases.clients.fields).filter((f) => /^Адрес/.test(f.name)).length, 1);
  // А если под этим названием лежит другое, новое поле встаёт рядом под уточнённым названием.
  const w = await stand();
  await install(w, { doc: old.shop });
  const there = await baseId(w, 'clients');
  await ok(w.admin.del(`/fields/${await fieldId(w, there, 'sc_address')}`));
  await makeField(w, there, { name: 'Адрес', type: 'number' });
  await install(w, { templateId: 'shop' });
  assert.deepEqual(Object.values((await now(w)).bases.clients.fields).filter((f) => /^Адрес/.test(f.name)).map((f) => f.type).sort(), ['number', 'text']);
  assert.deepEqual((await plan(w, { templateId: 'shop' })).changes, []);
  // То же с полем нынешнего шаблона: его ключ занят тем, что в корзине, и второе поле узнаётся по следующему.
  await ok(w.admin.del(`/fields/${await fieldId(w, there, 'cl_address')}`));
  await install(w, { templateId: 'shop' });
  assert.deepEqual((await plan(w, { templateId: 'shop' })).changes, []);
  const z = await stand();
  await install(z, { templateId: 'shop' });
  const last = await baseId(z, 'clients');
  await ok(z.admin.del(`/fields/${await fieldId(z, last, 'cl_address')}`));
  await makeField(z, last, { name: 'Адрес', type: 'number' });
  await install(z, { templateId: 'shop' });
  assert.deepEqual((await plan(z, { templateId: 'shop' })).changes, []);
});

test('одну роль назвали на два места: права одной не затирают права другой', async () => {
  const t = await stand();
  await ok(t.admin.post('/roles', { name: 'Продажник' }));
  await makeBase(t, 'Заказы');
  await fromCatalog(t, 'order', { use: { 'roles.manager': 'Продажник', 'roles.packer': 'Продажник' } });
  await install(t, { templateId: 'shop' });
  const { roles, rights } = await now(t);
  assert.deepEqual(called(roles).filter((n) => ['Менеджер', 'Склад', 'Продажник'].includes(n)).sort(), ['Продажник', 'Склад']);
  const key = Object.entries(roles).find(([, r]) => r.name === 'Продажник')![0];
  assert.deepEqual([rights[key].bases.clients.create, rights.packer.bases.clients.create], [true, false]);
  assert.deepEqual((await plan(t, { templateId: 'shop' })).changes, []);
});

test('на каком бы языке ни смотрел человек, своё узнаётся', async () => {
  const t = await stand();
  await install(t, { templateId: 'shop' });
  await ok(t.admin.post('/roles', { name: 'Ресепшен' }));
  const english = async (url: string, payload: object) => {
    const r = await t.app.inject({ method: 'POST', url: `/api${url}`, headers: { cookie: t.admin.cookie, 'x-crm': '1', 'x-lang': 'en' }, payload });
    assert.ok(r.statusCode < 300, r.body);
    return r.json();
  };
  const own = await stand();
  await ok(own.admin.post('/roles', { name: 'Управляющий' }));
  await ok(own.admin.post('/roles', { name: 'Менеджер' }));
  const clients = await makeBase(own, 'Клиенты');
  await makeField(own, clients.id, { name: 'Адрес', type: 'text' });
  await ok(own.admin.post('/finance/categories', { name: 'Закупки', kind: 'expense' }));
  const ask = async (url: string, payload: object) => (await own.app.inject({ method: 'POST', url: `/api${url}`, headers: { cookie: own.admin.cookie, 'x-crm': '1', 'x-lang': 'en' }, payload })).json();
  const p = (await ask('/catalog/review_ask/plan', {})) as CatalogPlan;
  assert.deepEqual(p.needs.filter((n) => n.part === 'roles' || n.ref === 'bases.clients').filter((n) => n.value === '+' || !n.value).map((n) => n.ref), []);
  const shop = (await ask('/config/plan', { templateId: 'shop', publish: true })) as Plan;
  assert.deepEqual(shop.problems, []);
  assert.deepEqual(shop.changes.filter((c) => c.kind === 'add' && ['roles', 'bases', 'categories'].includes(c.part)).map((c) => c.path).filter((x) => /owner|manager|clients|purchases/.test(x)), []);
  assert.ok(!JSON.stringify(shop.changes.find((c) => c.path === 'bases.klienty')).includes('Address'));
  assert.deepEqual((await english('/config/plan', { templateId: 'shop' })).changes, []);
});
