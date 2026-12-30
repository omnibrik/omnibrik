// Приёмка, пункт 1. Администратор создаёт роль и сотрудника. Сотрудник входит и видит только разрешённое, в том числе при прямом обращении к серверу.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { add, base, browser, end, enter, everyPage, hire, ok, openBase, openProcess, publish, role, shut, start, starter, task, testApp, type Person, type TestApp } from './accept-kit.ts';

let t: TestApp;
let roleId = '';
let vera: Person;
const b = {} as Record<'orders' | 'secret', { id: string; f: Record<string, string> }>;
const row = {} as Record<'mine' | 'foreign' | 'closed', string>;
let open = '';
let hidden = '';
let foreign = '';
before(async () => {
  t = await testApp();
  b.orders = await base(t, 'Заказы склада', { Адрес: { type: 'text' }, 'Закупочная цена': { type: 'number' }, 'Телефон клиента': { type: 'phone', mask: 4 } as never });
  b.secret = await base(t, 'Поставщики', { Условия: { type: 'text' } });
  const kind = await t.id('process_kinds', 'sales');
  open = await publish(t, 'Собрать заказ', kind, { steps: [task('s', starter, 'собирает заказ'), end('e', 'Собран')] });
  hidden = await publish(t, 'Премии отдела', kind, { form: [{ id: 'sum', name: 'Премия', type: 'number' }], title: 'Премия {{data.sum}}', steps: [task('s', starter, 'считает премию'), end('e', 'Посчитано')] });
  foreign = await start(t.admin, hidden, { sum: 77_123 });
  row.foreign = await add(t.admin, b.orders.id, { [b.orders.f.Название]: 'Чужой заказ 555', [b.orders.f['Закупочная цена']]: 31_415, [b.orders.f['Телефон клиента']]: '+12025550188' });
  row.closed = await add(t.admin, b.secret.id, { [b.secret.f.Название]: 'Тайный поставщик', [b.secret.f['Условия']]: 'Скидка сорок' });
});
after(() => t.close());

test('роль и сотрудник заводятся на экране, временный пароль действует один раз', async () => {
  roleId = await role(t, 'Кладовщик');
  await openBase(t, roleId, b.orders.id, { view: 'own', create: true, edit: 'own', hidden: [b.orders.f['Закупочная цена']] });
  await openProcess(t, roleId, open, { start: true, watch: 'own' });

  const made = await ok(t.admin.post('/users', { name: 'Пробный Вход', login: 'trial', roleIds: [roleId], teamId: null }));
  const first = await enter(t, 'trial', made.password);
  assert.equal(first.statusCode, 200);
  const early = browser(t, made.id, String(first.headers['set-cookie']).split(';')[0]);
  // Пока временный пароль не сменили, не открывается даже разрешённое.
  for (const url of ['/bases', '/tasks', '/directory', `/bases/${b.orders.id}`]) assert.equal((await early.get(url)).status, 403, url);
  await ok(early.post('/me/password', { current: made.password, next: 'совсем-новый-пароль' }));
  assert.equal((await early.get('/bases')).status, 200);
  assert.equal((await enter(t, 'trial', made.password)).statusCode, 401, 'старый временный пароль больше не подходит');

  vera = await hire(t, 'Вера Кладовщик', ['Кладовщик']);
  const me = await ok(vera.get('/me'));
  assert.deepEqual([me.name, me.access.roles.map((r: any) => [r.roleId, r.admin, r.caps])], ['Вера Кладовщик', [[roleId, false, []]]]);
});

test('на экранах только разрешённое: одна база, один процесс, свои строки, скрытого поля нет', async () => {
  assert.deepEqual((await ok(vera.get('/bases'))).bases.map((x: any) => x.name), ['Заказы склада']);
  assert.deepEqual((await ok(vera.get('/processes'))).map((x: any) => x.name), ['Собрать заказ']);
  row.mine = await add(vera, b.orders.id, { [b.orders.f.Название]: 'Мой заказ', [b.orders.f['Адрес']]: 'Набережная, 1' });
  const list = await ok(vera.post(`/bases/${b.orders.id}/query`, {}));
  assert.deepEqual([list.total, list.rows.map((r: any) => r.id)], [1, [row.mine]]);
  assert.ok(!(await ok(vera.get(`/bases/${b.orders.id}`))).fields.some((f: any) => f.name === 'Закупочная цена'), 'поля нет даже в списке полей');
  const r = await start(vera, open);
  assert.deepEqual((await ok(vera.get('/requests'))).items.map((x: any) => x.id), [r], 'чужая заявка в списке не видна');
});

test('прямые запросы мимо экрана: чужое не читается, не меняется и не выгружается', async () => {
  const { id } = b.orders;
  const price = b.orders.f['Закупочная цена'];
  const cases: [string, () => Promise<{ status: number; body: any }>][] = [
    ['чужая строка', () => vera.get(`/rows/${row.foreign}`)],
    ['история чужой строки', () => vera.get(`/rows/${row.foreign}/history`)],
    ['правка чужой строки', () => vera.patch(`/rows/${row.foreign}`, { data: { [b.orders.f['Адрес']]: 'подмена' }, version: 1 })],
    ['удаление чужой строки', () => vera.del(`/rows/${row.foreign}`)],
    ['удаление своей строки: такого права не давали', () => vera.del(`/rows/${row.mine}`)],
    ['скрытое поле в своей строке', () => vera.patch(`/rows/${row.mine}`, { data: { [price]: 1 }, version: 1 })],
    ['выгрузка базы', () => vera.post(`/bases/${id}/export`, { format: 'csv' })],
    ['импорт', () => vera.post(`/bases/${id}/import`, {})],
    ['закрытая база', () => vera.get(`/bases/${b.secret.id}`)],
    ['строки закрытой базы', () => vera.post(`/bases/${b.secret.id}/query`, {})],
    ['строка закрытой базы', () => vera.get(`/rows/${row.closed}`)],
    ['закрытый процесс', () => vera.get(`/processes/${hidden}`)],
    ['запуск закрытого процесса', () => vera.post(`/processes/${hidden}/start`, { data: {} })],
    ['чужая заявка', () => vera.get(`/requests/${foreign}`)],
    ['отмена чужой заявки', () => vera.post(`/requests/${foreign}/cancel`, { comment: 'x' })],
    ['сотрудники', () => vera.get('/users')],
    ['журнал', () => vera.get('/audit')],
    ['операции', () => vera.get('/finance/operations')],
    ['ведомости', () => vera.get('/finance/payrolls')],
    ['настройки', () => vera.get('/settings')],
    ['секреты', () => vera.get('/secrets')],
    ['права себе', () => vera.put('/grants', { roleId, object: 'cap', objectId: 'finance_view', rights: true })],
    ['роль администратора себе', async () => vera.patch(`/users/${vera.id}`, { roleIds: [await t.id('roles', 'admin')] })],
    ['новая роль', () => vera.post('/roles', { name: 'Хитрая' })],
    ['новая база', () => vera.post('/bases', { name: 'Хитрая' })],
    ['новый процесс', async () => vera.post('/processes', { kindId: await t.id('process_kinds', 'sales'), name: 'Хитрый' })],
  ];
  const wrong: string[] = [];
  for (const [what, call] of cases) {
    const x = await call();
    if (![400, 403, 404].includes(x.status) || (x.status === 400 && what !== 'скрытое поле в своей строке')) wrong.push(`${what}: ${x.status} ${JSON.stringify(x.body).slice(0, 150)}`);
  }
  assert.deepEqual(wrong, []);
  const kept = await ok(t.admin.get(`/rows/${row.foreign}`));
  assert.deepEqual([kept.row.data[b.orders.f['Адрес']] ?? null, kept.row.data[price]], [null, 31_415], 'чужая строка цела');
});

test('условием, поиском и порядком скрытое тоже не узнать', async () => {
  const { id } = b.orders;
  const price = b.orders.f['Закупочная цена'];
  const filter = { match: 'all', items: [{ id: '1', field: price, op: 'eq', value: 31_415 }] };
  for (const body of [{ filter }, { sort: [{ field: price }] }, { group: price }]) {
    const x = await vera.post(`/bases/${id}/query`, body);
    assert.ok(x.status !== 200 || !JSON.stringify(x.body).includes(row.foreign), JSON.stringify(x.body).slice(0, 300));
  }
  for (const word of ['Чужой', '31415', 'Тайный', '77123', '0188']) assert.ok(!/Чужой заказ|Тайный поставщик|Премия 77/.test(JSON.stringify(await ok(vera.get(`/search?q=${encodeURIComponent(word)}`)))), word);
});

test('каждый адрес чтения с настоящими номерами чужого: в ответах нет ничего закрытого', async () => {
  // Кладовщик подставляет во все адреса сервера номера, которые мог подсмотреть.
  const known = [row.foreign, row.closed, b.orders.id, b.secret.id, open, hidden, foreign, t.admin.id, roleId];
  const wrong: string[] = [];
  const { asked, answered } = await everyPage(t, vera, known, (url, status, body) => {
    for (const word of ['Чужой заказ 555', '31415', 'Тайный поставщик', 'Скидка сорок', '77123', '77 123', '5550188', 'Закупочная цена']) if (body.includes(word)) wrong.push(`${url}: «${word}»`);
    if (status >= 500) wrong.push(`${url}: ${status}`);
  });
  assert.ok(asked > 900, `адресов: ${asked}`);
  assert.deepEqual(wrong, []);
  assert.ok(answered > 30, `ответили ${answered}`);
});

test('права забрали: разрешённое закрывается со следующего запроса', async () => {
  assert.equal((await vera.get(`/bases/${b.orders.id}`)).status, 200);
  await ok(t.admin.put('/grants', { roleId, object: 'base', objectId: b.orders.id, rights: null }));
  await shut(vera.get(`/bases/${b.orders.id}`));
  await shut(vera.get(`/rows/${row.mine}`));
});
