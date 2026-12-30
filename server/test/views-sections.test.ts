// Разделы, меню ролей, главная и поиск: каждый видит только своё.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { MenuEntry } from '@crm/shared/menu';
import { emptyReport, type SearchGroup } from '@crm/shared/report';
import { testApp, type Client, type TestApp } from './helpers.ts';

let t: TestApp;
let orders: string;
let goods: string;
let sales: Client;
let lead: Client;
const ok = <T extends { status: number; body: any }>(r: T): any => {
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
};
const none = { view: 'none', create: false, edit: 'none', remove: 'none', import: false, export: false, hidden: [], readonly: [] };
const grant = async (role: string, object: string, objectId: string, rights: object | null) => ok(await t.admin.put('/grants', { roleId: await t.id('roles', role), object, objectId, rights }));
const paths = (menu: MenuEntry[]): string[] => menu.flatMap((e) => (e.items ? [`[${e.name}`, ...paths(e.items), ']'] : [e.path ?? e.external ?? `start:${e.start}`]));
const all = { match: 'all', items: [] };
const number = (filter: object = all) => ({ ...emptyReport('base', orders), view: 'number', period: { field: null, kind: 'all' }, filter });

before(async () => {
  t = await testApp();
  [orders, goods] = [await t.id('bases', 'orders'), await t.id('bases', 'goods')];
  await grant('sales', 'base', orders, { ...none, view: 'own', create: true, edit: 'own', hidden: ['ord_contact'] });
  sales = await t.user({ roles: ['sales'], team: 'Команда 1', name: 'Анна Продавец' });
  lead = await t.user({ roles: ['lead'], team: 'Команда 1', name: 'Вера Тимлид' });
  await t.sql`insert into rows (base_id, no, owner_id, team_id, data) values
    (${orders}, 501, ${sales.id}, null, '{"ord_buyer":"Кофейня Ёлка","ord_contact":"тайный@пример","ord_type":"key"}'),
    (${orders}, 502, ${t.admin.id}, null, '{"ord_buyer":"Кофейня Север","ord_contact":"север@пример"}'),
    (${goods}, 501, ${t.admin.id}, null, '{"good_name":"Кофейный ключ 100%","good_content":"секретный код"}')`;
});
after(() => t.close());

test('раздел: без права не открывается по прямому адресу, закрытые блоки не видны и ничего не раскрывают', async () => {
  const blocks = [
    { id: 'a', kind: 'base', baseId: orders, view: 'board', field: 'ord_type', filter: all, columns: ['ord_buyer', 'ord_contact'] },
    { id: 'b', kind: 'base', baseId: goods, title: 'Тайные товары' },
    { id: 'c', kind: 'report', config: number() },
    { id: 'd', kind: 'report', title: 'По контакту', config: number({ match: 'all', items: [{ id: '1', field: 'ord_contact', op: 'filled' }] }) },
    { id: 'e', kind: 'text', text: 'Привет' }, { id: 'f', kind: 'form', baseId: orders, fields: ['ord_buyer'] }, { id: 'g', kind: 'tasks' }, { id: 'h', kind: 'base', baseId: null },
    { id: 'i', kind: 'base', baseId: orders, filter: { match: 'all', items: [{ id: '1', field: 'ord_contact', op: 'has', value: 'север' }] } },
  ];
  const { id } = ok(await t.admin.post('/sections', { name: 'Продажи', blocks }));
  for (const c of [sales, lead]) assert.equal((await c.get(`/sections/${id}`)).status, 404);
  assert.equal((await sales.post(`/data/sections/${id}/c/run`)).status, 404);
  assert.ok(!paths(ok(await sales.get('/me')).menu).includes(`/s/${id}`));

  await grant('sales', 'section', id, { view: true });
  const page = ok(await sales.get(`/sections/${id}`));
  assert.deepEqual(page.blocks.map((b: { id: string }) => b.id), ['a', 'c', 'e', 'f', 'g']);
  assert.deepEqual([page.blocks[0].columns, page.blocks[1].config, page.edit, page.closed], [['ord_buyer'], null, false, []]);
  assert.ok(!JSON.stringify(page).includes('Тайные'));
  assert.ok(paths(ok(await sales.get('/me')).menu).includes(`/s/${id}`), 'новый раздел сам встал в обычное меню');
  // Числа каждый видит свои, закрытый блок не считается и по прямому адресу.
  assert.equal(ok(await sales.post(`/data/sections/${id}/c/run`)).total[0][0].v, 1);
  assert.equal(ok(await t.admin.post(`/data/sections/${id}/c/run`)).total[0][0].v, 2);
  assert.equal((await sales.post(`/data/sections/${id}/d/run`)).status, 403);
  assert.equal((await sales.get(`/sections/${id}?edit=1`)).body.edit, false);
});

test('правка раздела: чужое закрытое содержимое сохраняется, два человека не затирают друг друга', async () => {
  await grant('hr', 'cap', 'sections', true as never);
  const hr = await t.user({ roles: ['hr'] });
  const { id } = ok(await t.admin.post('/sections', { name: 'Общий', blocks: [{ id: 'a', kind: 'base', baseId: orders }, { id: 'b', kind: 'text', text: 'Было' }] }));
  const card = ok(await hr.get(`/sections/${id}?edit=1`));
  assert.deepEqual([card.closed, card.blocks[0].baseId], [['a'], undefined]);
  ok(await hr.patch(`/sections/${id}`, { version: card.version, blocks: [{ ...card.blocks[0], width: 'half' }, { ...card.blocks[1], text: 'Стало' }] }));
  const after = ok(await t.admin.get(`/sections/${id}?edit=1`));
  assert.deepEqual(after.blocks.map((b: any) => [b.baseId ?? b.text, b.width]), [[orders, 'half'], ['Стало', 'full']]);
  assert.equal((await t.admin.patch(`/sections/${id}`, { version: card.version, blocks: [] })).status, 409);
  assert.equal((await hr.post('/sections', { name: 'Хитрый', blocks: [{ id: 'a', kind: 'base', baseId: goods }] })).status, 403, 'закрытую базу в блок не поставить');
  assert.match((await t.admin.post('/sections', { name: 'Форма', blocks: [{ id: 'a', kind: 'form', baseId: orders, title: 'Новый заказ', fields: ['ord_type'] }] })).body.error.message, /«Новый заказ».*«Покупатель»/);
  ok(await t.admin.del(`/sections/${id}`));
  assert.ok(!paths(ok(await t.admin.get('/me')).menu).includes(`/s/${id}`));
});

test('меню ролей: группы, скрытие, просмотр глазами роли и «Настройки» у администратора', async () => {
  const { id } = ok(await t.admin.post('/sections', { name: 'Склад' }));
  const [salesRole, leadRole, assignment, payment] = [await t.id('roles', 'sales'), await t.id('roles', 'lead'), await t.id('processes', 'assignment'), await t.id('processes', 'payment')];
  await grant('sales', 'section', id, { view: true });
  const item = (key: string, more: object) => ({ id: key, ...more });
  const items = [
    item('g', { kind: 'group', name: 'Работа', closed: true, items: [item('o', { kind: 'base', baseId: orders, name: 'Мои заказы' }), item('x', { kind: 'base', baseId: goods }), item('t', { kind: 'page', page: 'tasks', hiddenFor: [salesRole] })] }),
    item('s', { kind: 'section', sectionId: id }), item('p', { kind: 'process', processId: assignment, open: 'start' }), item('q', { kind: 'process', processId: payment }), item('u', { kind: 'url', name: 'Сайт', url: 'https://example.com/' }), item('f', { kind: 'page', page: 'finance' }),
  ];
  for (const url of ['javascript:alert(1)', 'data:text/html,1', 'example']) assert.equal((await t.admin.put('/menu', { items: [item('u', { kind: 'url', name: 'Сайт', url })] })).status, 400, url);
  assert.equal((await sales.put('/menu', { items })).status, 403);
  ok(await t.admin.put('/menu', { items, homes: [{ roleId: salesRole, sectionId: id }] }));

  const mine = ok(await sales.get('/me'));
  assert.deepEqual(paths(mine.menu), ['[Работа', `/bases/${orders}`, ']', `/s/${id}`, `start:${assignment}`, 'https://example.com/']);
  assert.deepEqual([mine.menu[0].items[0].name, mine.menu[0].closed, mine.home], ['Мои заказы', true, id]);
  // Спрятанное в меню открывается по прямому адресу: меню права не меняет.
  ok(await sales.get('/tasks'));
  const boss = ok(await t.admin.get('/me'));
  assert.equal(paths(boss.menu).at(-1), '/settings', 'администратора без настроек не оставить');
  assert.equal(boss.home, null);
  const seen = ok(await t.admin.post('/data/menu', { roleId: leadRole }));
  assert.deepEqual(paths(seen.menu), ['[Работа', `/bases/${orders}`, '/tasks', ']', `start:${assignment}`, `/requests?process=${payment}`, 'https://example.com/']);
  // Обе роли видят задачи: одна прячет, другая нет.
  const both = await t.user({ roles: ['sales', 'lead'] });
  assert.ok(paths(ok(await both.get('/me')).menu).includes('/tasks'));

  const { id: fresh } = ok(await t.admin.post('/sections', { name: 'Новый' }));
  assert.ok(!paths(ok(await t.admin.get('/me')).menu).includes(`/s/${fresh}`), 'в своё меню новое само не лезет');
  ok(await t.admin.post('/menu/add', { kind: 'section', id: fresh }));
  ok(await t.admin.post('/menu/add', { kind: 'section', id: fresh }));
  assert.equal(paths(ok(await t.admin.get('/me')).menu).filter((p) => p === `/s/${fresh}`).length, 1);
  ok(await t.admin.del('/menu'));
  assert.ok(paths(ok(await sales.get('/me')).menu).includes('/tasks'));
});

test('поиск: только видимое, по скрытому полю ничего не находится', async () => {
  const find = async (c: Client, q: string) => {
    const groups = ok(await c.get(`/search?q=${encodeURIComponent(q)}`)) as SearchGroup[];
    return Object.fromEntries(groups.map((g) => [g.kind, g.items.map((x) => x.title)]));
  };
  assert.deepEqual((await find(t.admin, 'кофейн')).rows.sort(), ['Кофейный ключ 100%', 'Кофейня Ёлка', 'Кофейня Север']);
  assert.deepEqual((await find(sales, 'КОФЕЙН')).rows, ['Кофейня Ёлка'], 'чужая строка и закрытая база не находятся');
  assert.deepEqual((await find(t.admin, 'тайный@пример')).rows, ['Кофейня Ёлка']);
  assert.equal((await find(sales, 'тайный@пример')).rows, undefined, 'поле «Контакт» от продавца скрыто');
  assert.equal((await find(sales, 'секретный')).rows, undefined);
  assert.deepEqual((await find(t.admin, 'север кофейня')).rows, ['Кофейня Север'], 'слова в любом порядке');
  assert.deepEqual((await find(t.admin, '100%')).rows, ['Кофейный ключ 100%'], 'знак процента это просто знак');
  assert.deepEqual((await find(t.admin, 'ой_ключ')).rows, undefined);
  assert.deepEqual((await find(t.admin, '501')).rows.length, 2);
  assert.deepEqual((await find(sales, '501')).rows, ['Кофейня Ёлка']);
  assert.deepEqual([(await find(sales, 'Вера')).people, (await find(t.admin, 'вера')).people], [undefined, ['Вера Тимлид']]);

  const r = ok(await sales.post(`/processes/${await t.id('processes', 'assignment')}/start`, { data: { as_what: 'Перекрасить вывеску', as_who: sales.id } }));
  const stranger = await t.user({ roles: ['sales'], team: 'Команда 2' });
  assert.equal((await find(sales, 'вывеск')).requests.length, 1);
  assert.equal((await find(sales, String(r.no))).requests.length, 1);
  assert.equal((await find(stranger, 'вывеск')).requests, undefined);
  assert.equal((await find(stranger, String(r.no))).requests, undefined);
  assert.deepEqual((await find(sales, 'поручение')).processes, ['Поручение', 'Поручение']);
});

test('главная: свои задачи и показатели по правам', async () => {
  const mine = ok(await sales.get('/home'));
  assert.equal(mine.tasks.late + mine.tasks.today + mine.tasks.later, 1, 'поручение самому себе');
  assert.deepEqual(mine.numbers.map((n: { id: string }) => n.id), ['mine_done']);
  assert.deepEqual(ok(await lead.get('/home')).numbers.map((n: { id: string }) => n.id), ['mine_done', 'closed', 'open', 'late']);
  const money = await t.user({ roles: ['findir'] });
  const ids = ok(await money.get('/home')).numbers.map((n: { id: string }) => n.id);
  assert.ok(ids.includes('flow') && ids.includes('open'));
  assert.equal(ok(await lead.post('/data/home/open/rows')).total, 1);
  assert.equal((await sales.post('/data/home/flow/rows')).status, 404);
});
