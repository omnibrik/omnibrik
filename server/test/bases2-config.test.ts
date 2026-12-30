// Сводные поля и поля для поиска дублей в едином документе настройки.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { Plan } from '@crm/shared/config/doc';
import { kit, ok, where, type Made } from './bases2-kit.ts';
import { testApp, type Client, type TestApp } from './helpers.ts';

let a: TestApp;
let b: TestApp;
before(async () => {
  [a, b] = await Promise.all([testApp(), testApp({ empty: true })]);
});
after(async () => {
  await a?.close();
  await b?.close();
});
const plan = async (c: Client, body: object): Promise<Plan> => ok(await c.post('/config/plan', body));
const apply = async (c: Client, body: object) => {
  const p = await plan(c, body);
  assert.deepEqual(p.problems, []);
  return ok(await c.post('/config/apply', { ...body, stamp: p.stamp }));
};
const all = async (c: Client) => ok(await c.post('/config/export', {}));

test('сводное поле, поле из связанной строки и поля дублей переносятся на пустую систему', async () => {
  const k = kit(a);
  await k.currency('USD');
  // Базы и поля создаются вперемешку: сводное поле первой базы считает по второй, а вторая берёт поле из первой.
  const people = await k.base('Клиенты сети', [{ name: 'Телефон', type: 'phone' }, { name: 'Почта', type: 'email' }]);
  const orders = await k.base('Заказы сети', [{ name: 'Клиент', type: 'link', linkBaseId: people.id }, { name: 'Сумма', type: 'money', currency: 'USD' }, { name: 'Оплачен', type: 'bool' }, { name: 'Дата', type: 'date' }]);
  await k.addField(people, { name: 'Заказано', type: 'rollup', via: orders.f['Клиент'], back: true, op: 'sum', of: orders.f['Сумма'], where: where(orders.f['Оплачен'], 'eq', true) });
  await k.addField(people, { name: 'Заказов', type: 'rollup', via: orders.f['Клиент'], back: true, op: 'count', partial: true });
  await k.addField(people, { name: 'Последний заказ', type: 'rollup', via: orders.f['Клиент'], back: true, op: 'last', of: orders.f['Сумма'], by: orders.f['Дата'] });
  await k.addField(people, { name: 'Скидка', type: 'formula', expr: `{${people.f['Заказов']}} * 2`, resultType: 'number' });
  await k.addField(orders, { name: 'Телефон клиента', type: 'lookup', via: orders.f['Клиент'], of: people.f['Телефон'] });
  ok(await a.admin.patch(`/bases/${people.id}`, { doubles: [people.f['Телефон'], people.f['Почта']] }));

  const from = await all(a.admin);
  const doc = from.parts.bases;
  const [clients, sales] = [Object.values<any>(doc).find((x) => x.name === 'Клиенты сети'), Object.values<any>(doc).find((x) => x.name === 'Заказы сети')];
  assert.deepEqual(clients.doubles, ['telefon', 'pochta']);
  const total = Object.values<any>(clients.fields).find((x) => x.name === 'Заказано');
  assert.deepEqual([total.type, total.op, total.of, total.where.items[0].field], ['rollup', 'sum', 'summa', 'oplachen']);
  assert.equal(Object.values<any>(sales.fields).find((x) => x.name === 'Телефон клиента').of, 'telefon');
  for (const id of [...Object.values(people.f), ...Object.values(orders.f), people.id, orders.id]) assert.ok(!JSON.stringify([clients, sales]).includes(id), `в выгрузке остался id ${id}`);

  await apply(b.admin, { doc: from, publish: true });
  assert.equal(JSON.stringify(await all(b.admin), null, 1), JSON.stringify(from, null, 1));
  const again = await plan(b.admin, { doc: from, publish: true });
  assert.deepEqual([again.changes, again.problems], [[], []]);

  // На новой системе поля сразу считают.
  const kb = kit(b);
  const read = async (name: string): Promise<Made> => {
    const id = await b.id('bases', name);
    const { fields, titleField } = ok(await b.admin.get(`/bases/${id}`));
    return { id, f: { ...Object.fromEntries(fields.map((f: any) => [f.name, f.id])), Название: titleField } };
  };
  const [p, o] = [await read('Клиенты сети'), await read('Заказы сети')];
  const client = await kb.add(b.admin, p, { Название: 'Анна', Телефон: '+12010000001' });
  const order = await kb.add(b.admin, o, { Клиент: [client.id], Сумма: 5000, Оплачен: true });
  await kb.add(b.admin, o, { Клиент: [client.id], Сумма: 700 });
  await b.settle();
  assert.deepEqual([await kb.value(b.admin, p, client.id, 'Заказано'), await kb.value(b.admin, p, client.id, 'Заказов'), await kb.value(b.admin, p, client.id, 'Скидка'), await kb.value(b.admin, o, order.id, 'Телефон клиента')], [5000, 2, 4, '+12010000001']);
  assert.equal(ok(await b.admin.post(`/data/bases/${p.id}/similar`, { data: { [p.f['Телефон']]: '+1 (201) 000-00-01' } })).rows.length, 1);

  // Правка через документ пересчитывает строки.
  const key = Object.entries<any>(doc).find(([, x]) => x.name === 'Клиенты сети')![0];
  const field = Object.entries<any>(clients.fields).find(([, x]) => x.name === 'Заказано')![0];
  delete clients.fields[field].where;
  clients.fields[field].op = 'max';
  await apply(b.admin, { doc: { version: from.version, parts: { bases: { [key]: { ...clients, fields: { [field]: { ...clients.fields[field], where: null } } } } } } });
  await b.settle();
  assert.equal(await kb.value(b.admin, p, client.id, 'Заказано'), 5000);
  assert.equal((await b.sql`select op from (select config ->> 'op' as op from fields where id = ${p.f['Заказано']}) x`)[0].op, 'max');
});

test('ошибка в сводном поле документа названа словами, и ничего не меняется', async () => {
  const wrong = (props: object) => ({ doc: { version: 1, parts: { bases: { test_a: { name: 'Проба', fields: { nazvanie: { name: 'Название', type: 'text' }, itogo: { name: 'Итого', type: 'rollup', ...props } } } } } } });
  for (const props of [{}, { via: 'net_polya', op: 'count' }, { via: 'nazvanie', op: 'count' }]) {
    const body = wrong(props);
    const p = await plan(b.admin, body);
    assert.ok(p.problems.length, JSON.stringify(props));
    assert.equal((await b.admin.post('/config/apply', { ...body, stamp: p.stamp })).status, 422);
  }
  assert.equal((await b.sql`select 1 from bases where name = 'Проба'`).length, 0);
});
