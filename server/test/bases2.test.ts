// Сводные поля и поля из связанной строки.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { kit, ok, where, type Made } from './bases2-kit.ts';
import { testApp, type Client, type TestApp } from './helpers.ts';

let t: TestApp;
let k: ReturnType<typeof kit>;
let clients: Made;
let orders: Made;
let paid: string;
before(async () => {
  t = await testApp();
  k = kit(t);
  await k.currency('USD', { EUR: 2 });
  clients = await k.base('Покупатели', [{ name: 'Телефон', type: 'phone' }, { name: 'Почта', type: 'email', mask: 2 }, { name: 'Паспорт', type: 'text', personal: true }]);
  orders = await k.base('Покупки', [
    { name: 'Клиент', type: 'link', linkBaseId: clients.id }, { name: 'Сумма', type: 'money' }, { name: 'Дата', type: 'date' },
    { name: 'Оплата', type: 'list', options: [{ label: 'Оплачен' }, { label: 'Ждёт' }] },
  ]);
  paid = ok(await t.admin.get(`/bases/${orders.id}`)).fields.find((f: any) => f.id === orders.f['Оплата']).options[0].id;
});
after(() => t.close());

test('сумма, количество и последняя дата верны после правки, удаления и возврата связанной строки', async () => {
  await k.addField(clients, { name: 'Заказов', type: 'rollup', via: orders.f['Клиент'], back: true, op: 'count' });
  await k.addField(clients, { name: 'Оплачено', type: 'rollup', via: orders.f['Клиент'], op: 'sum', of: orders.f['Сумма'], where: where(orders.f['Оплата'], 'eq', paid) });
  await k.addField(clients, { name: 'Последний', type: 'rollup', via: orders.f['Клиент'], op: 'max', of: orders.f['Дата'] });
  await k.addField(clients, { name: 'Скидка', type: 'formula', resultType: 'number', expr: `если({${clients.f['Оплачено']}} >= 100; 10; 0)` });
  await k.addField(orders, { name: 'Телефон клиента', type: 'lookup', via: orders.f['Клиент'], of: clients.f['Телефон'] });
  const [a, b] = [await k.add(t.admin, clients, { Название: 'Анна', Телефон: '+12010000001' }), await k.add(t.admin, clients, { Название: 'Борис', Телефон: '+12010000002' })];
  assert.deepEqual([a.data[clients.f['Заказов']], a.data[clients.f['Оплачено']], a.data[clients.f['Последний']]], [0, 0, undefined], 'без заказов это ноль, а даты просто нет');

  const x = await k.add(t.admin, orders, { Название: '1', Клиент: [a.id], Сумма: '150', Дата: '2026-05-01', Оплата: 'Оплачен' });
  assert.equal(x.data[orders.f['Телефон клиента']], '+12010000001', 'своя связь считается сразу при записи');
  const y = await k.add(t.admin, orders, { Название: '2', Клиент: [a.id], Сумма: '70', Дата: '2026-06-01', Оплата: 'Ждёт' });
  await t.settle();
  const look = async (id: string) => {
    const { data } = ok(await t.admin.get(`/rows/${id}`)).row;
    return [data[clients.f['Заказов']], data[clients.f['Оплачено']], data[clients.f['Последний']] ?? null, data[clients.f['Скидка']]];
  };
  assert.deepEqual(await look(a.id), [2, 15_000, '2026-06-01', 10]);

  await k.edit(t.admin, orders, y.id, { Оплата: 'Оплачен', Сумма: '30,50' });
  await t.settle();
  assert.deepEqual(await look(a.id), [2, 18_050, '2026-06-01', 10]);
  ok(await t.admin.del(`/rows/${x.id}`));
  await t.settle();
  assert.deepEqual(await look(a.id), [1, 3050, '2026-06-01', 0], 'формула от сводного поля пересчиталась вместе с ним');
  ok(await t.admin.post(`/rows/${x.id}/restore`));
  await t.settle();
  assert.deepEqual(await look(a.id), [2, 18_050, '2026-06-01', 10]);

  // Заказ перешёл другому клиенту: меняются оба.
  await k.edit(t.admin, orders, y.id, { Клиент: [b.id] });
  await t.settle();
  assert.deepEqual([await look(a.id), await look(b.id)], [[1, 15_000, '2026-05-01', 10], [1, 3050, '2026-06-01', 0]]);
  assert.equal(await k.value(t.admin, orders, y.id, 'Телефон клиента'), '+12010000002');

  // Клиента правят, удаляют и возвращают: заказ это видит. Версия строки от пересчёта не растёт, чужая правка не теряется.
  const was = ok(await t.admin.get(`/rows/${y.id}`)).row.version;
  await k.edit(t.admin, clients, b.id, { Телефон: '+12019999999' });
  await t.settle();
  assert.equal(await k.value(t.admin, orders, y.id, 'Телефон клиента'), '+12019999999');
  ok(await t.admin.del(`/rows/${b.id}`));
  await t.settle();
  assert.equal(await k.value(t.admin, orders, y.id, 'Телефон клиента'), undefined);
  await k.edit(t.admin, orders, y.id, { Сумма: '40' });
  ok(await t.admin.post(`/rows/${b.id}/restore`));
  await t.settle();
  assert.deepEqual(await look(b.id), [1, 4000, '2026-06-01', 0], 'пока клиент лежал в корзине, его заказ изменился');
  assert.equal(ok(await t.admin.get(`/rows/${y.id}`)).row.version, was + 1);

  // Человек, импорт и процесс такое поле не записывают.
  assert.equal((await t.admin.patch(`/rows/${a.id}`, { version: ok(await t.admin.get(`/rows/${a.id}`)).row.version, data: { [clients.f['Заказов']]: 99 } })).status, 403);
  // Фильтр, порядок и сумма по базе работают как у обычного поля.
  const q = ok(await t.admin.post(`/bases/${clients.id}/query`, { filter: where(clients.f['Оплачено'], 'gt', 5000), sort: [{ field: clients.f['Оплачено'], desc: true }] }));
  assert.deepEqual(q.rows.map((r: any) => r.id), [a.id]);
  assert.deepEqual(ok(await t.admin.post(`/bases/${clients.id}/totals`, { fields: [clients.f['Оплачено']] }))[clients.f['Оплачено']], [{ currency: 'USD', sum: 19_000 }]);
});

test('закрытая база и закрытое поле дают прочерк, а не число', async () => {
  const [client] = ok(await t.admin.post(`/bases/${clients.id}/query`, { limit: 1 })).rows;
  await k.addField(orders, { name: 'Почта клиента', type: 'lookup', via: orders.f['Клиент'], of: clients.f['Почта'] });
  await k.addField(orders, { name: 'Паспорт клиента', type: 'lookup', via: orders.f['Клиент'], of: clients.f['Паспорт'] });
  const sees = async (c: Client, base: Made) => ok(await c.get(`/bases/${base.id}`));
  const names = (list: { name: string }[]) => list.map((f) => f.name).sort();
  const closed = async (c: Client, base: Made, field: string, row: string) => {
    const b = await sees(c, base);
    assert.ok(names(b.dashed).includes(field), `«${field}» показан прочерком`);
    // Прочерк стоит там же, где стояло бы значение.
    const whole = (await sees(t.admin, base)).fields.map((x: { id: string }) => x.id);
    assert.equal(b.dashed.find((x: { name: string }) => x.name === field).after, whole[whole.indexOf(base.f[field]) - 1]);
    assert.ok(!names(b.fields).includes(field));
    assert.ok(!(base.f[field] in ok(await c.get(`/rows/${row}`)).row.data));
    for (const body of [{ filter: where(base.f[field], 'gt', 1) }, { sort: [{ field: base.f[field] }] }]) assert.equal((await c.post(`/bases/${base.id}/query`, body)).status, 400, 'ни фильтр, ни порядок не подскажут');
    assert.deepEqual(ok(await c.post(`/bases/${base.id}/totals`, { fields: [base.f[field]] })), {});
  };

  await k.grant('hr', clients.id, { view: 'all', edit: 'all', export: true });
  const hr = await t.user({ roles: ['hr'] });
  await closed(hr, clients, 'Оплачено', client.id);
  // Формула от закрытого тоже закрыта, а в выгрузке этих колонок нет.
  assert.ok(!names((await sees(hr, clients)).fields).includes('Скидка'));
  const file = await t.app.inject({ method: 'POST', url: `/api/bases/${clients.id}/export`, headers: { cookie: hr.cookie, 'x-crm': '1' }, payload: { format: 'csv' } });
  assert.match(file.body.split('\n')[0], /Телефон/);
  assert.doesNotMatch(file.body, /Оплачено|Заказов/);

  // База открыта, но скрыто поле условия: сумма оплаченных рассказала бы, какие заказы оплачены.
  await k.grant('hr', orders.id, { view: 'all', hidden: [orders.f['Оплата']] });
  await closed(hr, clients, 'Оплачено', client.id);
  assert.ok(names((await sees(hr, clients)).fields).includes('Заказов'));
  // Открыты только свои строки: число рассказало бы о чужих. Автор поля может это разрешить.
  await k.grant('hr', orders.id, { view: 'own' });
  await closed(hr, clients, 'Заказов', client.id);
  ok(await t.admin.patch(`/fields/${clients.f['Заказов']}`, { partial: true }));
  assert.ok(names((await sees(hr, clients)).fields).includes('Заказов'));
  await k.grant('hr', orders.id, { view: 'all' });
  assert.ok(names((await sees(hr, clients)).fields).includes('Оплачено'));

  // Личное остаётся личным, а скрытая часть почты приходит уже за точками и лежит так даже в базе данных.
  const row = await k.add(t.admin, clients, { Название: 'Вера', Почта: 'vera.long@mail.test', Паспорт: 'N1234567' });
  const order = await k.add(t.admin, orders, { Название: 'В', Клиент: [row.id] });
  assert.equal(order.data[orders.f['Почта клиента']], 've•••@mail.test');
  assert.equal(order.data[orders.f['Паспорт клиента']], 'N1234567');
  const [{ data }] = await t.sql`select data::text as data from rows where id = ${order.id}`;
  assert.ok(!data.includes('vera.long'));
  const f = ok(await t.admin.get(`/bases/${orders.id}`)).fields.find((x: any) => x.id === orders.f['Паспорт клиента']);
  assert.equal(f.personal, true);
});

test('деньги в разных валютах складываются только по курсу', async () => {
  const items = await k.base('Счета', [{ name: 'Клиент', type: 'link', linkBaseId: clients.id }, { name: 'Валюта', type: 'currency' }]);
  await k.addField(items, { name: 'Сумма', type: 'money', currencyField: items.f['Валюта'] });
  await k.addField(clients, { name: 'Счетов на', type: 'rollup', via: items.f['Клиент'], op: 'sum', of: items.f['Сумма'], into: 'USD' });
  const c = await k.add(t.admin, clients, { Название: 'Глеб' });
  await k.add(t.admin, items, { Название: '1', Клиент: [c.id], Валюта: 'USD', Сумма: '100' });
  await k.add(t.admin, items, { Название: '2', Клиент: [c.id], Валюта: 'EUR', Сумма: '10' });
  await t.settle();
  assert.equal(await k.value(t.admin, clients, c.id, 'Счетов на'), 12_000, '100 долларов и 10 евро по 2 доллара');
  const tenge = await k.add(t.admin, items, { Название: '3', Клиент: [c.id], Валюта: 'KZT', Сумма: '5' });
  await t.settle();
  assert.equal(await k.value(t.admin, clients, c.id, 'Счетов на'), undefined, 'курса нет: не ноль и не часть суммы');
  ok(await t.admin.del(`/rows/${tenge.id}`));
  await t.settle();
  assert.equal(await k.value(t.admin, clients, c.id, 'Счетов на'), 12_000);
  // Сумма из связанной строки приходит вместе со своей валютой.
  const pays = await k.base('Оплаты', [{ name: 'Счёт', type: 'link', linkBaseId: items.id }]);
  assert.match((await t.admin.post(`/bases/${pays.id}/fields`, { name: 'По счёту', type: 'lookup', via: pays.f['Счёт'], of: items.f['Сумма'] })).body.error.message, /Сначала добавьте поле/);
});

test('поле, из которого считают, не удалить, круг не собрать, а смена вариантов и типа доходит до сводного поля', async () => {
  assert.match((await t.admin.del(`/fields/${orders.f['Сумма']}`)).body.error.message, /Оплачено.*Покупатели/);
  assert.match((await t.admin.del(`/bases/${orders.id}`)).body.error.message, /ссылается|берёт значение/);
  const loop = await t.admin.post(`/bases/${orders.id}/fields`, { name: 'Круг', type: 'lookup', via: orders.f['Клиент'], of: clients.f['Оплачено'] });
  const circle = ok(loop).id;
  assert.match((await t.admin.patch(`/fields/${clients.f['Оплачено']}`, { of: circle })).body.error.message, /само через себя/);
  ok(await t.admin.del(`/fields/${circle}`));
  // Сумма стала числом: сводное поле само стало числовым и пересчиталось.
  const seen = ok(await t.admin.post(`/fields/${orders.f['Сумма']}/convert`, { type: 'number' }));
  ok(await t.admin.post(`/fields/${orders.f['Сумма']}/convert`, { type: 'number', apply: true, lost: seen.lost }));
  await t.settle();
  const f = ok(await t.admin.get(`/bases/${clients.id}`)).fields.find((x: any) => x.id === clients.f['Оплачено']);
  assert.equal(f.resultType, 'number');
  const [anna] = ok(await t.admin.post(`/bases/${clients.id}/query`, { search: 'Анна' })).rows;
  assert.equal(anna.data[clients.f['Оплачено']], 150);
  assert.match((await t.admin.post(`/fields/${orders.f['Сумма']}/convert`, { type: 'text', apply: true, lost: 0 })).body.error.message, /Оплачено/, 'текст складывать нельзя');
});

test('процесс видит свежее значение и запускается, когда сводное поле дошло до условия', async () => {
  const { id: kind } = (await t.sql`select id from process_kinds limit 1`)[0];
  const task = (id: string) => ({ id, kind: 'task', who: { kind: 'starter' }, action: 'Поздравить', form: [], due: null, late: 'remind', watchers: [] });
  const def = {
    start: { kind: 'row', baseId: clients.id, on: 'change', filter: where(clients.f['Заказов'], 'gte', 2) }, title: 'Заказов {{row.' + clients.f['Заказов'] + '}}', form: [], teams: null, steps: [task('s1')],
  };
  const made = await t.admin.post('/processes', { name: 'Постоянный клиент', kindId: kind });
  const p = ok(made).id;
  const cur = ok(await t.admin.get(`/processes/${p}`));
  const { rev } = ok(await t.admin.put(`/processes/${p}/draft`, { def, rev: cur.rev }));

  ok(await t.admin.post(`/processes/${p}/publish`, { rev }));
  await t.settle();
  const c = await k.add(t.admin, clients, { Название: 'Дина' });
  await k.add(t.admin, orders, { Название: 'Д1', Клиент: [c.id] });
  await t.settle();
  assert.equal((await t.sql`select 1 from requests where row_id = ${c.id}`).length, 0);
  await k.add(t.admin, orders, { Название: 'Д2', Клиент: [c.id] });
  await t.settle();
  const list = await t.sql`select title from requests where row_id = ${c.id}`;
  assert.deepEqual(list.map((r) => r.title), ['Заказов 2']);
});
