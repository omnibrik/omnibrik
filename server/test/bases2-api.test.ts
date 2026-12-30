// Похожие строки, объединение и сводные поля глазами ключа API и ИИ-агента.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { agent } from './agent-kit.ts';
import { all, everythingAllowed, makeKey, matches, testApp, type Key, type TestApp } from './api-kit.ts';
import { kit, ok, type Made } from './bases2-kit.ts';

let t: TestApp;
let k: ReturnType<typeof kit>;
let key: Key;
let people: Made;
let orders: Made;
before(async () => {
  t = await testApp();
  k = kit(t);
  await k.currency('USD');
  people = await k.base('Гости', [{ name: 'Телефон', type: 'phone' }, { name: 'Город', type: 'text' }, { name: 'Паспорт', type: 'text', personal: true }]);
  orders = await k.base('Визиты', [{ name: 'Гость', type: 'link', linkBaseId: people.id }, { name: 'Сумма', type: 'money', currency: 'USD' }]);
  await k.addField(people, { name: 'Потратил', type: 'rollup', via: orders.f['Гость'], back: true, op: 'sum', of: orders.f['Сумма'] });
  await k.addField(orders, { name: 'Паспорт гостя', type: 'lookup', via: orders.f['Гость'], of: people.f['Паспорт'] });
  key = await makeKey(t, t.admin, everythingAllowed);
  // Местную запись номера понимает только выбранная страна.
  ok(await t.admin.put('/choices/phoneCountry', { value: 'GB' }));
});
after(() => t.close());

test('ключ находит похожие строки, объединяет их и возвращает обратно', async () => {
  const a = await k.add(t.admin, people, { Название: 'Анна', Телефон: '+442071112233' });
  const b = await k.add(t.admin, people, { Название: 'Анна К.', Телефон: '020 7111 2233', Город: 'Лондон' });
  await k.add(t.admin, orders, { Гость: [b.id], Сумма: 12_50 });
  await t.settle();
  const found = await key.ok('rows.doubles', { base: 'Гости', by: ['телефон'] });
  assert.deepEqual([found.total, found.items[0].rows.map((r: any) => r.no), found.items[0].exact], [1, [a.no, b.no], false]);
  const merged = await key.ok('rows.merge', { base: 'Гости', row: a.no, other: b.no, take: { Название: 'other' } });
  await t.settle();
  assert.deepEqual([merged.id, merged.fields.Название, merged.fields.Город], [a.id, 'Анна К.', 'Лондон']);
  assert.deepEqual((await key.ok('rows.get', { row: a.id })).fields.Потратил, { amount: 12.5, currency: 'USD' });
  assert.equal((await key.ok('rows.doubles', { base: 'Гости', by: ['Телефон'] })).total, 0);
  await key.ok('rows.restore', { rows: [b.id] });
  await t.settle();
  assert.equal((await key.ok('rows.get', { row: a.id })).fields.Название, 'Анна');
  assert.deepEqual((await key.ok('rows.get', { row: b.id })).fields.Потратил, { amount: 12.5, currency: 'USD' });
  // Ошибки понятные, названия полей в них человеческие.
  for (const [input, why] of [[{ row: a.id, other: a.id }, /./], [{ row: a.id, other: b.id, take: { Потратил: 'other' } }, /Потратил/], [{ row: a.id, other: b.id, take: { Неизвестное: 'other' } }, /Неизвестное/]] as const) {
    const r = await key.call('rows.merge', input);
    assert.ok(r.status >= 400 && r.status < 500, JSON.stringify(r.body));
    assert.match(JSON.stringify(r.body), why);
    await matches(t, 'rows.merge', r.status, r.body);
  }
  assert.equal((await key.call('rows.doubles', { base: 'Гости', by: ['Потратил'] })).status, 400);
});

test('ключу без права удалять объединение закрыто, личное поле закрыто и через связанную строку', async () => {
  const [a, b] = [await k.add(t.admin, people, { Название: 'Борис', Паспорт: 'N0011' }), await k.add(t.admin, people, { Название: 'Борис' })];
  const visit = await k.add(t.admin, orders, { Гость: [a.id] });
  const writer = await makeKey(t, t.admin, { scopes: all('write', 'bases') });
  assert.equal((await writer.call('rows.merge', { row: a.id, other: b.id })).status, 403);
  const about = await writer.ok('bases.get', { base: 'Визиты' });
  const gathered = about.fields.find((f: any) => f.type === 'lookup');
  assert.ok(!gathered || gathered.personal, 'личное остаётся личным');
  assert.ok(!JSON.stringify(await writer.ok('rows.get', { row: visit.id })).includes('N0011'));
  assert.ok(!JSON.stringify(await writer.ok('rows.find', { base: 'Визиты' })).includes('N0011'));
  assert.ok(JSON.stringify(await key.ok('rows.get', { row: visit.id })).includes('N0011'));
  // Записать в поле, которое считает система, нельзя.
  assert.ok((await key.call('rows.update', { items: [{ row: a.id, fields: { Потратил: 5 } }] })).status >= 400);
  const described = (await key.ok('bases.get', { base: 'Гости' })).fields.find((f: any) => f.name === 'Потратил');
  assert.deepEqual([described.type, described.result, described.readonly, described.currency], ['rollup', 'money', true, 'USD']);
});

test('агент создаёт сводное поле по примеру из справки', async () => {
  const a = await agent(t, t.admin, everythingAllowed);
  const guide = String(await a.ok('get_guide', { topic: 'formulas' }));
  // В начальном наполнении база с ключом orders уже есть, поэтому здесь у примера свои ключи.
  const example = JSON.parse(guide.slice(guide.indexOf('{', guide.indexOf('lookup:')), guide.lastIndexOf('}') + 1).replaceAll('orders', 'proba_orders').replaceAll('clients', 'proba_clients'));
  const { proba_clients: c, proba_orders: o } = example.parts.bases;
  const doc = { version: 1, parts: { bases: {
    proba_clients: { name: 'Клиенты примера', fields: { imya: { name: 'Имя', type: 'text' }, telefon: { name: 'Телефон', type: 'phone' }, ...c.fields } },
    proba_orders: { name: 'Заказы примера', fields: { nomer: { name: 'Номер', type: 'text' }, klient: { name: 'Клиент', type: 'link', base: 'bases.proba_clients' }, summa: { name: 'Сумма', type: 'number' }, oplachen: { name: 'Оплачен', type: 'bool' }, ...o.fields } },
  } } };
  assert.deepEqual(ok(await t.admin.post('/config/plan', { doc })).problems, []);
});
