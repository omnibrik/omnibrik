// Выбор мышкой, что из сообщения в какое поле положить: что при этом получается в настройке и как она потом читается.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FieldDef } from '@crm/shared/fields';
import { itemsAt, leavesOf, readHook, suggestTakes, type HookMessage } from '@crm/shared/hook';
import { setCurrencies } from '@crm/shared/money';
import { emptyDef, type FormField, type HookStart } from '@crm/shared/process';
import { validate } from '@crm/shared/validate';
import { insideOf, isMany, isVague, pick, rowsFrom, sourcesOf, thousands, withoutLost, withTake, type Setup } from '../../web/src/pages/processes/builder/hook/model.ts';

setCurrencies([{ code: 'USD', name: 'Доллар', symbol: '$', digits: 2 }], 'USD');
const f = (id: string, name: string, type: FieldDef['type'], more: Partial<FormField> = {}): FormField => ({ id, name, type, ...more });
const m: HookMessage = {
  body: {
    id: 'evt_1', customer: { first_name: 'Анна', last_name: 'Проверкина', phone: '+12025550123' }, total: 1099, date: '03/04/2026', tags: ['новый', 'срочно'],
    items: [{ name: 'Чайник', price: 700, parts: [{ no: 1 }, { no: 2 }] }, { name: 'Кружка', price: 399, parts: [{ no: 3 }] }],
  },
  query: {}, headers: { 'x-topic': 'order' },
};
const leaves = leavesOf(m);
const leaf = (path: string) => leaves.find((l) => l.path === path)!;
const goods = [f('g_name', 'Название', 'text'), f('g_price', 'Цена', 'money'), f('g_file', 'Фото', 'file')];
const read = (s: Setup, item?: number) => readHook(s.form, s.start, m, { zone: 'UTC', base: (id) => (id === 'goods' ? goods : id === 'people' ? [f('p_phone', 'Телефон', 'phone')] : undefined) }, item === undefined ? undefined : itemsAt(m, s.start.each!)[item]);
const empty = (): Setup => ({ start: { kind: 'webhook' }, form: [f('who', 'Клиент', 'text'), f('sum', 'Сумма', 'money'), f('no', 'Номер', 'number')] });

test('значение кладётся в поле, в текст складывается несколько, в остальных полях новое заменяет прежнее', () => {
  let s = pick(empty(), leaf('customer.first_name'), 'f:who');
  s = pick(s, leaf('customer.last_name'), 'f:who');
  s = pick(s, leaf('total'), 'f:sum');
  assert.equal(read(s).data.who, 'Анна Проверкина');
  s = pick(s, leaf('items.*.price'), 'f:sum');
  assert.deepEqual(s.start.take!.map((t) => t.path), ['customer.first_name', 'customer.last_name', 'items.*.price'], 'у суммы одно место');
  s = pick(s, leaf('items'), 'f:no');
  assert.equal(read(s).data.no, 2, 'список объектов в числовое поле это их количество');
  // Повторный выбор того же ничего не удваивает.
  assert.deepEqual(pick(s, leaf('items'), 'f:no').start, s.start);
  s = pick(s, leaf('customer.last_name'), 'none');
  assert.equal(read(s).data.who, 'Анна');
  assert.deepEqual(pick(s, leaf('total'), 'f:нет такого'), s, 'поле успели удалить');
});

test('всё убрали: в настройке не остаётся ничего, процесс снова принимает простой JSON', () => {
  const s = pick(pick(empty(), leaf('total'), 'f:sum'), leaf('total'), 'none');
  assert.deepEqual(JSON.parse(JSON.stringify(s.start)), { kind: 'webhook' });
  assert.deepEqual(withTake({ kind: 'webhook', each: 'items', once: 'id' }, [], { each: undefined }), { kind: 'webhook', once: 'id' });
  const start: HookStart = { kind: 'webhook', once: 'id', take: [{ field: 'who', path: 'a' }, { field: 'sum', path: 'b' }] };
  assert.deepEqual(withoutLost(start, [f('sum', 'Сумма', 'money')]), { kind: 'webhook', once: 'id', take: [{ field: 'sum', path: 'b' }] });
  assert.equal(withoutLost(start, empty().form), start, 'поля на месте, менять нечего');
  assert.deepEqual(withoutLost(start, []), { kind: 'webhook', once: 'id' });
});

test('новое поле получает понятное название и вид, одинаковых названий не бывает', () => {
  let s: Setup = { start: { kind: 'webhook' }, form: [] };
  for (const p of ['customer.phone', 'date', 'tags', 'items', 'total', 'id']) s = pick(s, leaf(p), 'new');
  s = pick(s, { ...leaf('customer.phone'), path: 'customer.mobile_phone' }, 'new');
  assert.deepEqual(s.form.map((x) => [x.name, x.type]), [['Телефон', 'phone'], ['Date', 'date'], ['Tags', 'text'], ['Количество', 'number'], ['Сумма', 'money'], ['Id', 'text'], ['Телефон 2', 'phone']]);
  assert.equal(read(s).data[s.form[2].id], 'новый, срочно');
  assert.equal(read(s).data[s.form[3].id], 2);
  assert.deepEqual([isVague(leaf('date')), isVague(leaf('id'))], [true, false]);
});

test('как читать «1,299»: на экране видно то же, что сделает сервер', () => {
  const sample = leavesOf({ body: { a: '1,299', b: '1.299' }, query: {}, headers: {} });
  const [money, number] = [f('s', 'Сумма', 'money'), f('n', 'Число', 'number')];
  assert.deepEqual([thousands(money, sample[0], {}), thousands(number, sample[0], {})], [true, false]);
  assert.deepEqual([[sample[0], 'point'], [sample[0], 'comma'], [sample[1], 'point'], [sample[1], 'comma']].map(([l, as]) => thousands(number, l as never, { as } as never)), [true, false, false, true]);
});

test('отдельная заявка на каждый элемент: значения элемента становятся одиночными, вложенный список остаётся списком', () => {
  let s = pick(empty(), leaf('items'), 'each');
  assert.equal(s.start.each, 'items');
  s = pick(s, leaf('items.*.name'), 'f:who');
  assert.deepEqual([read(s, 0).data.who, read(s, 1).data.who], ['Чайник', 'Кружка']);
  assert.deepEqual([isMany(leaf('items.*.name')), isMany(leaf('items.*.name'), 'items'), isMany(leaf('items.*.parts.*.no'), 'items'), isMany(leaf('tags'), 'items'), isMany(leaf('total'), 'items')], [true, false, true, true, false]);
  s = pick(s, leaf('items'), 'none');
  assert.equal('each' in s.start, false);
  // Список пришёл не внутри объекта, а сам по себе.
  const own = leavesOf({ body: [{ name: 'а' }, { name: 'б' }], query: {}, headers: {} });
  assert.deepEqual(own.map((l) => [l.path, isMany(l, '@body')]), [['@body', true], ['*.name', false]]);
  const all = pick(pick(empty(), own[0], 'each'), own[1], 'f:who');
  const two: HookMessage = { body: [{ name: 'а' }, { name: 'б' }], query: {}, headers: {} };
  assert.equal(readHook(all.form, all.start, two, { zone: 'UTC', base: () => undefined }, itemsAt(two, '@body')[1]).data.who, 'б');
  // Список в списке: и сам элемент, и то, что рядом с ним, у заявки одно.
  const near = (path: string) => ({ path, name: path, place: '', kind: 'text' as const, text: '' });
  assert.deepEqual([isMany(near('orders.*.items.*.name'), 'orders.*.items'), isMany(near('orders.*.no'), 'orders.*.items'), isMany(near('orders.*.items.*.parts.*.sku'), 'orders.*.items'), isMany(near('others.*.no'), 'orders.*.items')], [false, false, true, true]);
});

test('строки базы: из списка, из вложенного объекта и из элемента, на который заведена заявка', () => {
  const link = f('goods', 'Товары', 'link', { linkBaseId: 'goods' });
  const sources = sourcesOf(leaves);
  assert.deepEqual(sources, [{ path: 'items', one: false }, { path: 'customer', one: true }], 'список внутри списка не предлагается: неясно, чей он');
  const take = rowsFrom(link.id, goods, leaves, sources[0]);
  assert.deepEqual(take, { field: 'goods', path: 'items', rows: { set: [{ field: 'g_name', path: 'items.*.name' }, { field: 'g_price', path: 'items.*.price' }] } }, 'похожие поля базы заполнены сразу');
  const list = (s: Setup, item?: number) => read(s, item).rows[0].list;
  assert.deepEqual(list({ form: [link], start: { kind: 'webhook', take: [take] } }).map((r) => r.g_name), ['Чайник', 'Кружка']);

  const long = readHook([link], { kind: 'webhook', take: [take] }, { ...m, body: { items: Array.from({ length: 205 }, (_, i) => ({ name: `Т${i}` })) } }, { zone: 'UTC', base: () => goods });
  assert.deepEqual([long.rows[0].list.length, long.notes.map((x) => x.text)], [200, ['взяты первые 200 из 205']], 'лишнее не пропадает молча');

  const who = f('who', 'Клиент', 'link', { linkBaseId: 'people' });
  const one = rowsFrom(who.id, [f('p_phone', 'Телефон', 'phone')], leaves, sources[1]);
  assert.deepEqual(one.rows!.set, [{ field: 'p_phone', path: 'customer.*.phone' }]);
  assert.deepEqual(list({ form: [who], start: { kind: 'webhook', take: [one] } }), [{ p_phone: '+12025550123' }]);

  const inner = sourcesOf(leaves, 'items');
  assert.deepEqual(inner.map((s) => s.path), ['items.*.parts', 'customer', 'items.*']);
  const self = rowsFrom(link.id, goods, leaves, inner[2]);
  assert.deepEqual(list({ form: [link], start: { kind: 'webhook', each: 'items', take: [self] } }, 1).map((r) => r.g_name), ['Кружка']);
  assert.deepEqual(insideOf(leaves, inner[0]).map((l) => l.path), ['items.*.parts.*.no']);
});

test('недописанное не ломает разбор, а проверка перед публикацией называет, чего не хватает', () => {
  const link = f('goods', 'Товары', 'link', { linkBaseId: 'goods' });
  const start: HookStart = { kind: 'webhook', once: '', accept: [{ path: '', op: 'eq' }], take: [{ field: 'goods', path: 'items', rows: { set: [{ field: 'g_name', path: '' }] } }] };
  assert.deepEqual(read({ form: [link], start }).rows[0].list, []);
  const world = { base: () => goods, action: () => undefined, form: () => undefined, processName: () => '', baseName: () => 'Товары', secret: () => true, fits: () => true };
  const said = validate({ ...emptyDef(), start, form: [link], steps: [{ id: 'end', kind: 'end', result: 'done' } as never] }, world as never).map((p) => p.text).join('\n');
  for (const x of [/не выбрано, откуда взять значение/, /Не дописано, какие сообщения брать/, /Не выбран номер, по которому узнаётся повтор/]) assert.match(said, x);
  assert.deepEqual(suggestTakes([f('n', 'items', 'number')], [leaf('items')]), [{ field: 'n', path: 'items', list: 'count' }]);
});
