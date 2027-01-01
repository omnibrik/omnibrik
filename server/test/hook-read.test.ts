// Разбор чужих сообщений без базы: пути, значения, условия, подсказки, подпись и тело запроса.
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';
import type { FieldDef, Json } from '@crm/shared/fields';
import { fieldFor, findPath, inItem, itemsAt, leavesOf, misfit, onceKey, readHook, readNumber, readWhen, suggestFields, suggestOnce, suggestSign, suggestTakes, type HookMessage } from '@crm/shared/hook';
import { told } from '@crm/shared/i18n';
import { setCurrencies } from '@crm/shared/money';
import type { FormField, HookSign, HookStart, HookTake } from '@crm/shared/process';
import { expandForm, messageOf, parseBody, rawOf } from '../src/modules/engine/hook/parse.ts';
import { wrongSender } from '../src/modules/engine/hook/sign.ts';

setCurrencies([{ code: 'USD', symbol: '$', digits: 2 }, { code: 'JPY', symbol: '¥', digits: 0 }] as never, 'USD');
const msg = (body: Json, o: Partial<HookMessage> = {}): HookMessage => ({ body, query: {}, headers: {}, ...o });
const order = msg({
  id: 'evt_1', type: 'order.created', created_at: '2026-12-31T20:30:00Z',
  customer: { id: 77, first_name: 'Анна', last_name: 'Ли', phone: '+1 (202) 555-01-23', email: 'ANNA@example.com', 'user.name': 'anna' },
  items: [{ name: 'Стол', qty: 1, price: 120.5, tags: ['дерево'] }, { name: 'Стул', qty: 4, price: '30' }],
  total: 24050, currency: 'usd', paid: true, note: null, empty: [],
}, { query: { source: 'shop' }, headers: { 'x-topic': 'orders/create' } });
const env = { zone: 'Asia/Almaty', base: (): FieldDef[] | undefined => undefined };
const read = (form: Partial<FormField>[], take: HookTake[], m = order, more: Partial<HookStart> = {}, item?: number) => readHook(form.map((f) => ({ name: f.id, ...f }) as FormField), { kind: 'webhook', take, ...more }, m, env, item === undefined ? undefined : itemsAt(m, more.each!)[item]);

test('пути: вложенное, список, элемент по имени, адрес, заголовок и точка внутри ключа', () => {
  const at = (path: string, m = order) => findPath(m, path);
  assert.deepEqual(at('customer.phone')!.values, ['+1 (202) 555-01-23']);
  assert.deepEqual(at('items.*.name'), { values: ['Стол', 'Стул'], many: true });
  assert.deepEqual(at('items.1.name'), { values: ['Стул'], many: false });
  assert.deepEqual(at('customer.user\\.name')!.values, ['anna']);
  assert.deepEqual([at('@query.source')!.values, at('@headers.X-Topic')!.values], [['shop'], ['orders/create']]);
  assert.equal((at('@body')!.values[0] as any).id, 'evt_1');
  assert.deepEqual([at('нет.такого'), at('customer.phone.0'), at('customer.constructor'), at('__proto__')], [null, null, null, null]);
  const answers = msg({ field_data: [{ name: 'email', values: ['a@b.co'] }, { name: 'как вас зовут?', values: ['Нина'] }] });
  assert.deepEqual(at('field_data.[name=email].values', answers), { values: ['a@b.co'], many: true });
  assert.deepEqual(at('field_data.[name=нет].values', answers), null);
  // Один элемент сервис прислал без списка.
  assert.deepEqual(at('items.*.name', msg({ items: { name: 'Один' } })), { values: ['Один'], many: true });
  assert.deepEqual([inItem('items.*.id', 'items', { path: 'items.2' }), inItem('id', 'items', { path: 'items.2' }), inItem('*.id', '@body', { path: '1' }), inItem('items2.*.id', 'items', { path: 'items.1' })], ['items.2.id', 'id', '1.id', 'items2.*.id']);
});

test('числа и даты от сервисов', () => {
  assert.deepEqual(['1,234.56', '1.234,56', '1 234,56 ₽', '$99', '-5', '12.5', '1,5', '1.234.567', '', 'много', '12a4', true, {}].map((x) => readNumber(x as Json)), [1234.56, 1234.56, 1234.56, 99, -5, 12.5, 1.5, 1234567, null, null, null, null, null]);
  const when = (v: Json, as?: 'dmy' | 'mdy', zone = 'Asia/Almaty') => { const r = readWhen(v, zone, as); return r && [r.date, r.at]; };
  assert.deepEqual(when('2026-12-31T20:30:00Z'), ['2027-01-01', '2026-12-31T20:30:00.000Z'], 'день по часам компании');
  assert.deepEqual(when('2026-12-31T00:00:00.000Z', undefined, 'America/New_York'), ['2026-12-31', '2026-12-31T00:00:00.000Z'], 'полночь по Гринвичу это просто день');
  assert.deepEqual(when('2026-12-31 10:00:00'), ['2026-12-31', '2026-12-31T05:00:00.000Z'], 'без пояса это время компании');
  assert.deepEqual([when(1798765432)![1], when('1798765432000')![1], when(1798765432.5)![1]], ['2027-01-01T01:03:52.000Z', '2027-01-01T01:03:52.000Z', '2027-01-01T01:03:52.500Z']);
  assert.deepEqual([when('31.12.2026')![0], when('31.12.2026 09:05')![1], when('12/31/2026')![0], when('03/04/2026', 'mdy')![0], when('03/04/2026', 'dmy')![0], when('20261231')![0]], ['2026-12-31', '2026-12-31T04:05:00.000Z', '2026-12-31', '2026-03-04', '2026-04-03', '2026-12-31']);
  assert.deepEqual([when('Thu, 31 Dec 2026 10:00:00 GMT')![1], when('Dec 31, 2026')![0], when('2026-12-31T10:00:00+0300')![1], when('12/31/2026 2:05 PM')![1]], ['2026-12-31T10:00:00.000Z', '2026-12-31', '2026-12-31T07:00:00.000Z', '2026-12-31T09:05:00.000Z']);
  for (const x of ['2026-02-30', '99.99.2026', 'завтра', '', '12', null, {}, '2026-12-31 25:00', '1e400']) assert.equal(when(x as Json), null, JSON.stringify(x));
});

test('значения ложатся в поля разных видов, а чего прочитать нельзя, остаётся пустым с причиной', () => {
  const r = read([
    { id: 'name', type: 'text' }, { id: 'phone', type: 'phone' }, { id: 'mail', type: 'email' }, { id: 'sum', type: 'money', currencyField: 'cur' }, { id: 'cur', type: 'currency' }, { id: 'day', type: 'date' }, { id: 'at', type: 'datetime' },
    { id: 'paid', type: 'bool' }, { id: 'goods', type: 'long' }, { id: 'n', type: 'number' }, { id: 'qty', type: 'number' }, { id: 'last', type: 'text' }, { id: 'tags', type: 'multi', options: [{ id: 'w', label: 'Дерево' }, { id: 'm', label: 'Металл' }] }, { id: 'all', type: 'long' }, { id: 'none', type: 'text' },
  ], [
    { field: 'name', path: 'customer.first_name' }, { field: 'name', path: 'customer.last_name' }, { field: 'phone', path: 'customer.phone' }, { field: 'mail', path: 'customer.email' }, { field: 'sum', path: 'total', as: 'minor' }, { field: 'cur', path: 'currency' },
    { field: 'day', path: 'created_at' }, { field: 'at', path: 'created_at' }, { field: 'paid', path: 'paid' }, { field: 'goods', path: 'items.*.name' }, { field: 'n', path: 'items', list: 'count' }, { field: 'qty', path: 'items.*.qty', list: 'sum' }, { field: 'last', path: 'items.*.name', list: 'last' },
    { field: 'tags', path: 'items.0.tags' }, { field: 'all', path: 'items.0' }, { field: 'none', path: 'note' },
  ]);
  assert.deepEqual(r.notes, []);
  assert.deepEqual(r.data, {
    cur: 'usd', name: 'Анна Ли', phone: '+1 (202) 555-01-23', mail: 'ANNA@example.com', sum: 24050, day: '2027-01-01', at: '2026-12-31T20:30:00.000Z', paid: true, goods: 'Стол, Стул', n: 2, qty: 5, last: 'Стул', tags: ['дерево'], all: '{"name":"Стол","qty":1,"price":120.5,"tags":["дерево"]}',
  });
  // Сумма в основных единицах уходит строкой: сколько у валюты знаков, решит сама форма.
  assert.equal(read([{ id: 'sum', type: 'money' }], [{ field: 'sum', path: 'items.0.price' }]).data.sum, '120.5');
  const odd = msg({ phone: 'нет', sum: 'договорная', cur: 'XXX', when: 'скоро', obj: { a: 1 }, list: [1, 'два'], colors: ['Дерево', 'Стекло'], long: 'я'.repeat(3000) });
  const bad = read([{ id: 'phone', type: 'phone' }, { id: 'sum', type: 'money', currencyField: 'cur' }, { id: 'cur', type: 'currency' }, { id: 'when', type: 'date' }, { id: 'obj', type: 'phone' }, { id: 'n', type: 'number' }, { id: 'c', type: 'multi', options: [{ id: 'w', label: 'Дерево' }] }, { id: 'long', type: 'text' }],
    [{ field: 'phone', path: 'phone' }, { field: 'sum', path: 'sum' }, { field: 'cur', path: 'cur' }, { field: 'when', path: 'when' }, { field: 'obj', path: 'obj' }, { field: 'n', path: 'list', list: 'sum' }, { field: 'c', path: 'colors' }, { field: 'long', path: 'long' }], odd);
  assert.deepEqual(Object.keys(bad.data).sort(), ['c', 'long']);
  assert.deepEqual([bad.data.c, (bad.data.long as string).length], [['Дерево'], 1000]);
  assert.deepEqual(bad.notes.map((x) => x.field).sort(), ['c', 'cur', 'n', 'obj', 'phone', 'sum', 'when']);
  assert.match(bad.notes.find((x) => x.field === 'sum')!.text, /Валюту этой суммы/, 'сумма без своей валюты не становится суммой в основной');
});

test('строки базы из списка, отдельная заявка на элемент, условия и номер', () => {
  const base: FieldDef[] = [{ id: 'b1', name: 'Название', type: 'text' }, { id: 'b2', name: 'Цена', type: 'money', currency: 'USD' }];
  const form = [{ id: 'goods', name: 'Товары', type: 'link', linkBaseId: 'base' }] as FormField[];
  const start: HookStart = { kind: 'webhook', take: [{ field: 'goods', path: 'items', rows: { set: [{ field: 'b1', path: 'items.*.name' }, { field: 'b2', path: 'items.*.price' }], key: 'b1' } }] };
  assert.deepEqual(readHook(form, start, order, { ...env, base: () => base }).rows, [{ field: 'goods', baseId: 'base', key: 'b1', list: [{ b1: 'Стол', b2: '120.5' }, { b1: 'Стул', b2: '30' }] }]);

  const each: HookStart = { kind: 'webhook', each: 'items', take: [], once: 'id', accept: [{ path: 'items.*.qty', op: 'gt', value: 2 }, { path: 'type', op: 'in', value: 'order.created, order.paid' }] };
  const [table, chair] = itemsAt(order, 'items');
  assert.deepEqual([misfit(each, order, table)?.path, misfit(each, order, chair)], ['items.*.qty', null]);
  assert.deepEqual([onceKey(each, order, chair), onceKey({ ...each, once: 'items.*.name' }, order, chair), onceKey({ kind: 'webhook', once: 'customer.id' }, order), onceKey({ kind: 'webhook', once: 'customer' }, order), onceKey({ kind: 'webhook', once: 'нет' }, order), onceKey({ kind: 'webhook' }, order)], ['evt_1#1', 'Стул', '77', null, null, null]);
  assert.equal(read([{ id: 'x', type: 'text' }], [{ field: 'x', path: 'items.*.name' }], order, { each: 'items' }, 1).data.x, 'Стул');

  const rule = (path: string, op: string, value?: Json) => misfit({ kind: 'webhook', accept: [{ path, op: op as never, ...(value === undefined ? {} : { value }) }] }, order) === null;
  assert.deepEqual(['да', 'true', true, 'нет', 'false', 'мимо'].map((v) => rule('paid', 'eq', v)), [true, true, true, false, false, false], 'сервис прислал true, а человек пишет словами');
  assert.deepEqual([rule('paid', 'ne', 'да'), rule('paid', 'ne', 'нет')], [false, true]);
  assert.deepEqual([rule('total', 'eq', '24050'), rule('paid', 'eq', 'true'), rule('paid', 'eq', true), rule('type', 'has', 'ORDER'), rule('items.*.name', 'eq', 'Стул'), rule('items.*.name', 'ne', 'Стул'), rule('note', 'empty'), rule('note', 'filled'), rule('нет', 'ne', 'x'), rule('нет', 'eq', 'x'), rule('total', 'lt', 10)], [true, true, true, true, true, false, true, false, true, false, false]);
});

test('список в списке и пустые элементы: каждая заявка берёт своё, и ничего не теряется', () => {
  const m = msg({ orders: [{ no: 'A', items: [{ name: 'А1' }, { name: 'А2', parts: [{ sku: 'x' }, null, { sku: 'y' }] }] }, null, { no: 'Б', items: [{ name: 'Б1' }] }, { no: 'В', items: { name: 'В1' } }] });
  const list = itemsAt(m, 'orders.*.items');
  assert.deepEqual(list.map((x) => [x.path, x.at]), [['orders.0.items.0', '0.0'], ['orders.0.items.1', '0.1'], ['orders.2.items.0', '2.0'], ['orders.3.items.0', '3.0']]);
  const start: Partial<HookStart> = { each: 'orders.*.items' };
  const form = [{ id: 'x', type: 'text' as const }, { id: 'no', type: 'text' as const }, { id: 'sku', type: 'text' as const }];
  const take: HookTake[] = [{ field: 'x', path: 'orders.*.items.*.name' }, { field: 'no', path: 'orders.*.no' }, { field: 'sku', path: 'orders.*.items.*.parts.*.sku' }];
  assert.deepEqual(list.map((_, i) => read(form, take, m, start, i).data), [{ x: 'А1', no: 'A' }, { x: 'А2', no: 'A', sku: 'x, y' }, { x: 'Б1', no: 'Б' }, { x: 'В1', no: 'В' }]);
  // Номер заказа один на все его товары: второй товар того же заказа это не повтор.
  const own: HookStart = { kind: 'webhook', ...start, once: 'orders.*.no' };
  assert.deepEqual(list.map((x) => onceKey(own, m, x)), ['A#0.0', 'A#0.1', 'Б#2.0', 'В#3.0']);
  assert.deepEqual(list.map((x) => misfit({ kind: 'webhook', ...start, accept: [{ path: 'orders.*.no', op: 'eq', value: 'Б' }] }, m, x) === null), [false, false, true, false]);

  // Пустой элемент не сдвигает соседей: раньше «Б» пропадал, а вместо него появлялась пустая заявка.
  const gap = msg({ items: [null, { name: 'А' }, '', { name: 'Б' }] });
  assert.deepEqual(itemsAt(gap, 'items').map((_, i) => read([form[0]], [{ field: 'x', path: 'items.*.name' }], gap, { each: 'items' }, i).data.x), ['А', 'Б']);
  const base: FieldDef[] = [{ id: 'b1', name: 'Название', type: 'text' }];
  const goods = [{ id: 'goods', name: 'Товары', type: 'link', linkBaseId: 'base' }] as FormField[];
  assert.deepEqual(readHook(goods, { kind: 'webhook', take: [{ field: 'goods', path: 'items', rows: { set: [{ field: 'b1', path: 'items.*.name' }] } }] }, gap, { ...env, base: () => base }).rows[0].list, [{ b1: 'А' }, { b1: 'Б' }]);
  assert.deepEqual([itemsAt(gap, 'нет'), itemsAt(msg([{ a: 1 }, { a: 2 }]), '@body').map((x) => x.path), itemsAt(msg({ items: { a: 1 } }), 'items').map((x) => x.path)], [[], ['0', '1'], ['items.0']]);
});

test('«1,299»: у суммы это тысячи, у числа предупреждение, а выбор человека решает', () => {
  setCurrencies([{ code: 'USD', symbol: '$', digits: 2 }, { code: 'JPY', symbol: '¥', digits: 0 }, { code: 'KWD', symbol: 'KD', digits: 3 }] as never, 'USD');
  const one = (type: 'money' | 'number', v: Json, as?: HookTake['as'], more: Partial<FormField> = {}) => { const r = read([{ id: 'n', type, ...more }], [{ field: 'n', path: 'v', ...(as ? { as } : {}) }], msg({ v })); return [r.data.n, r.notes.map((x) => !!x.soft)]; };
  for (const v of ['1,299', '$1,299', '1.299', '1 299', '1,299.00', '1.299,00', '1299']) assert.deepEqual(one('money', v), ['1299', []], v);
  assert.deepEqual([one('money', '12,000')[0], one('money', '$1,299')[0], one('money', '-1,299')[0], one('money', '1,299.00')[0]], ['12000', '1299', '-1299', '1299']);
  assert.deepEqual([one('money', '0.125')[0], one('money', '1234.567')[0], one('money', '12.5')[0], one('money', 1.299)[0]], ['0.125', '1234.567', '12.5', '1.299'], 'ноль впереди, четыре знака до точки и число без кавычек это точно дробь');
  assert.deepEqual([one('money', '1.299', undefined, { currency: 'KWD' })[0], one('money', '1,299', 'minor')[0], one('money', '1,299', 'comma')[0]], ['1.299', 1299, '1.299'], 'у динара три знака после точки');
  assert.deepEqual([one('number', '1,299'), one('number', '1.299'), one('number', '1,299', 'point'), one('number', '1.299', 'point'), one('number', '1.299', 'comma'), one('number', '1,5')], [[1.299, [true]], [1.299, [true]], [1299, []], [1.299, []], [1299, []], [1.5, []]]);
  assert.match(read([{ id: 'n', type: 'number' }], [{ field: 'n', path: 'v' }], msg({ v: '1,299' })).notes[0].text, /прочитано как дробь/);
  const list = msg({ items: [{ p: '1,299' }, { p: '2,000' }] });
  assert.equal(read([{ id: 'n', type: 'money' }], [{ field: 'n', path: 'items.*.p', list: 'sum' }], list).data.n, '3299');
  assert.deepEqual(leavesOf(msg({ a: '1,299', b: '12.5', c: 1.299, token: '1,299' })).map((l) => l.vague), [',', undefined, undefined, undefined], 'закрытое ничего о себе не говорит');
  setCurrencies([{ code: 'USD', symbol: '$', digits: 2 }, { code: 'JPY', symbol: '¥', digits: 0 }] as never, 'USD');
});

test('список пришедшего понятен человеку, ключи и закрытое спрятаны', () => {
  const list = leavesOf(msg({ customer: { phone: '+12025550123', name: 'Анна' }, token: 'сам секрет', items: [{ sku: 'a' }, { sku: 'b', color: 'red' }], tags: ['x', 'y'], none: null, answers: [{ question: 'Город', answer: 'Рим' }, { question: 'Почта', answer: 'a@b.co' }] }, { headers: { 'x-id': '7' }, query: { from: 'site' } }), (p) => p === 'customer.name');
  const by = (path: string) => list.find((l) => l.path === path);
  assert.deepEqual(by('customer.phone'), { path: 'customer.phone', name: 'phone', place: 'customer', kind: 'phone', text: '+12025550123' });
  assert.deepEqual([by('customer.name')!.text, by('customer.name')!.shut, by('token')!.text, by('token')!.shut], ['', true, '', true]);
  assert.deepEqual([by('items')!.kind, by('items')!.n, by('items.*.sku')!.text, by('items.*.color')!.text, by('tags')!.text, by('none')!.kind], ['rows', 2, 'a', 'red', 'x, y', 'empty']);
  assert.deepEqual([by('answers.[question=Город].answer')!.name, by('answers.[question=Почта].answer')!.kind, by('@headers.x-id')!.text, by('@query.from')!.text], ['Город', 'email', '7', 'site']);
  // Глубокое и огромное не вешает и не раздувает экран.
  let deep: Json = 1;
  for (let i = 0; i < 150; i++) deep = { a: deep };
  assert.ok(leavesOf(msg(deep)).length <= 1);
  assert.equal(leavesOf(msg(Object.fromEntries(Array.from({ length: 5000 }, (_, i) => [`k${i}`, i])))).length, 300);
});

test('подсказки: что куда положить, какие поля завести и где номер', () => {
  const f = (id: string, name: string, type: string): FormField => ({ id, name, type }) as FormField;
  const leaves = leavesOf(order);
  const pick = (form: FormField[], list = leaves) => Object.fromEntries(Object.entries(Object.groupBy(suggestTakes(form, list), (t) => t.field)).map(([k, v]) => [k, v!.map((t) => t.path).join('+')]));
  assert.deepEqual(pick([f('a', 'Телефон', 'phone'), f('b', 'Почта', 'email'), f('c', 'Сумма заказа', 'money'), f('d', 'Клиент', 'text'), f('e', 'Паспорт', 'text'), f('g', 'Валюта', 'currency'), f('h', 'Дата', 'date'), f('i', 'Менеджер', 'user')]),
    { a: 'customer.phone', b: 'customer.email', c: 'total', d: 'customer.first_name+customer.last_name', g: 'currency', h: 'created_at' });
  const shop = leavesOf(msg({ order: { number: 1042, amount: '99.90' }, customer: { name: 'Нина', phone: '12025550123' }, product: { name: 'Лампа' }, message: 'Позвоните утром' }));
  assert.deepEqual(pick([f('a', 'Имя клиента', 'text'), f('b', 'Товар', 'text'), f('c', 'Номер заказа', 'text'), f('d', 'Комментарий', 'long'), f('e', 'Телефон', 'phone'), f('g', 'К оплате, сумма', 'money')], shop),
    { a: 'customer.name', b: 'product.name', c: 'order.number', d: 'message', e: 'customer.phone', g: 'order.amount' });
  let n = 0;
  const made = suggestFields(leaves, () => `f${++n}`);
  assert.deepEqual(made.form.map((x) => [x.name, x.type]), [['Имя', 'text'], ['Телефон', 'phone'], ['Почта', 'email'], ['Номер заказа', 'text'], ['Валюта', 'currency'], ['Сумма', 'money'], ['Товары', 'long']]);
  assert.equal(made.form.find((x) => x.type === 'money')!.currencyField, 'f5');
  assert.deepEqual([suggestOnce(leaves), suggestOnce(leavesOf(msg({ order: { id: 5 } }, { headers: { 'webhook-id': 'msg_1' } }))), suggestOnce(leavesOf(msg({ order_id: 5, customer_id: 6 }))), suggestOnce(leavesOf(msg({ text: 'привет' })))], ['id', '@headers.webhook-id', 'order_id', null]);
});

test('тело: JSON, форма, вложенные имена, multipart без файлов и мусор', async () => {
  const body = (text: string | Buffer, type = '') => parseBody(Buffer.from(text), type);
  assert.deepEqual(await body('{"id":12345678901234567890,"n":1.5,"t":"a\\u0000b"}', 'application/json'), { id: '12345678901234567890', n: 1.5, t: 'ab' }, 'длинный номер не округляется');
  assert.deepEqual(await body('customer%5Bname%5D=%D0%90%D0%BD%D0%BD%D0%B0+%D0%9B%D0%B8&items[0][sku]=a&items[1][sku]=b&tags[]=x&tags[]=y&q=1&q=2', 'application/x-www-form-urlencoded'), { customer: { name: 'Анна Ли' }, items: [{ sku: 'a' }, { sku: 'b' }], tags: ['x', 'y'], q: ['1', '2'] });
  assert.deepEqual(await body('payload=%7B%22a%22%3A%7B%22b%22%3A1%7D%7D', 'application/x-www-form-urlencoded; charset=utf-8'), { payload: { a: { b: 1 } } }, 'JSON внутри поля формы');
  assert.deepEqual(await body('--b\r\ncontent-disposition: form-data; name="client[phone]"\r\n\r\n+7 1\r\n--b\r\ncontent-disposition: form-data; name="cv"; filename="cv.pdf"\r\ncontent-type: application/pdf\r\n\r\n%PDF\r\n--b--\r\n', 'multipart/form-data; boundary=b'), { client: { phone: '+7 1' }, cv: 'cv.pdf' });
  assert.deepEqual(await body('\uFEFF[{"a":1}]', 'text/plain'), [{ a: 1 }]);
  assert.deepEqual(expandForm([['__proto__[x]', '1'], ['a[constructor]', '1'], ['a[b]', '2'], ['a', '3']]), { a: [{ b: '2' }, '3'] });
  assert.equal(({} as any).x, undefined);
  for (const [text, type] of [['{"a":', 'application/json'], ['<xml/>', 'application/xml'], ['просто текст', 'text/plain'], ['123', 'application/json'], ['x', 'multipart/form-data; boundary=b'], [`${'['.repeat(300)}${']'.repeat(300)}`, 'application/json'], ['['.repeat(200_000), 'application/json']] as const) await assert.rejects(body(text, type), (e: any) => e.status === 400, text.slice(0, 20));
  await assert.rejects(body(Array.from({ length: 4000 }, (_, i) => `a${i}=1`).join('&'), 'application/x-www-form-urlencoded'), /слишком много/);

  const m = messageOf({}, { host: 'crm', authorization: 'Bearer x', cookie: 'a=b', 'x-topic': 'orders', 'x-my-word': 'тайна', 'x-api-key': 'k' }, { token: 't', a: '1', b: ['1', '2'] }, ['X-My-Word']);
  assert.deepEqual(m, { body: {}, hidden: ['authorization', 'x-my-word', 'x-api-key'], query: { a: '1', b: ['1', '2'] }, headers: { 'x-topic': 'orders' } });
  assert.deepEqual([['x-hub-signature', 'x-hub-signature-256'], ['x-shopify-hmac-sha256'], ['webhook-signature'], ['stripe-signature'], ['authorization'], ['x-shop-token', 'authorization'], []].map((x) => { const s = suggestSign(x) as any; return s && [s.way, s.header ?? s.name]; }),
    [['hmac', 'x-hub-signature-256'], ['hmac', 'x-shopify-hmac-sha256'], ['standard', undefined], ['timed', 'Stripe-Signature'], ['word', 'authorization'], ['word', 'x-shop-token'], null]);
});

test('подпись: hmac, время в заголовке, Standard Webhooks, Slack и секретное слово', () => {
  const raw = Buffer.from('{"a":1}');
  const now = Math.floor(Date.now() / 1000);
  const mac = (text: string, key: string | Buffer = 'key', as: 'hex' | 'base64' = 'hex', algo = 'sha256') => createHmac(algo, key).update(text).digest(as);
  const ok = (s: HookSign, secret: string, headers: Record<string, string>, o: { query?: Record<string, string>; body?: Json; raw?: Buffer } = {}) => wrongSender(s, secret, { raw: o.raw ?? raw, headers, query: o.query ?? {}, body: o.body ?? { a: 1 } }) === null;
  const hub: HookSign = { way: 'hmac', secret: 's', header: 'X-Hub-Signature-256', algo: 'sha256' };
  assert.deepEqual([ok(hub, 'key', { 'x-hub-signature-256': `sha256=${mac('{"a":1}')}` }), ok(hub, 'key', { 'x-hub-signature-256': mac('{"a":1}', 'key', 'base64') }), ok(hub, 'key', { 'x-hub-signature-256': mac('{"a":2}') }), ok(hub, 'key', {}), ok(hub, 'key', { 'x-hub-signature-256': '' }), ok(hub, 'key', { 'x-hub-signature-256': 'sha256=' })], [true, true, false, false, false, false]);
  assert.ok(ok({ ...hub, algo: 'sha512' }, 'key', { 'x-hub-signature-256': mac('{"a":1}', 'key', 'hex', 'sha512') }));
  const slack: HookSign = { way: 'hmac', secret: 's', header: 'X-Slack-Signature', algo: 'sha256', time: 'X-Slack-Request-Timestamp', over: 'v0:{time}:{body}' };
  const sl = (at: number) => ({ 'x-slack-signature': `v0=${mac(`v0:${at}:{"a":1}`)}`, 'x-slack-request-timestamp': String(at) });
  assert.deepEqual([ok(slack, 'key', sl(now)), ok(slack, 'key', sl(now - 900)), ok(slack, 'key', { 'x-slack-signature': sl(now)['x-slack-signature'] })], [true, false, false]);
  const timed: HookSign = { way: 'timed', secret: 's', header: 'Stripe-Signature' };
  assert.deepEqual([ok(timed, 'whsec_x', { 'stripe-signature': `t=${now},v1=${mac('zzz')},v1=${mac(`${now}.{"a":1}`, 'whsec_x')},v0=1,destination=we_1` }), ok(timed, 'whsec_x', { 'stripe-signature': `t=${now - 400},v1=${mac(`${now - 400}.{"a":1}`, 'whsec_x')}` }), ok(timed, 'whsec_x', { 'stripe-signature': 'мусор' })], [true, false, false]);
  const key = Buffer.from('очень секретный ключ');
  const std = (at: number, id = 'msg_1') => ({ 'webhook-id': id, 'webhook-timestamp': String(at), 'webhook-signature': `v2a,xxx v1,${mac(`msg_1.${at}.{"a":1}`, key, 'base64')}` });
  const standard: HookSign = { way: 'standard', secret: 's' };
  assert.deepEqual([ok(standard, `whsec_${key.toString('base64')}`, std(now)), ok(standard, key.toString('base64'), std(now, 'msg_2')), ok(standard, key.toString('base64'), std(now - 1000)), ok(standard, 'другой', std(now)), ok(standard, key.toString('base64'), {})], [true, false, false, false, false]);
  // Неверно скопированный секрет не превращается молча в короткий ключ.
  const weak = Buffer.from('тайна-не-base64', 'base64');
  assert.ok(!ok(standard, 'тайна-не-base64', { 'webhook-id': 'msg_1', 'webhook-timestamp': String(now), 'webhook-signature': `v1,${mac(`msg_1.${now}.{"a":1}`, weak, 'base64')}` }));
  assert.match(told(wrongSender(standard, 'whsec_c2hvcnQ=', { raw, headers: std(now), query: {}, body: {} })!), /вписан неверно/);
  assert.ok(ok(standard, ` v1,whsec_${key.toString('base64')} `, std(now)), 'лишние пробелы и приставка версии не мешают');
  const word = (where: 'header' | 'query' | 'body', name = 'x-word'): HookSign => ({ way: 'word', secret: 's', in: where, name });
  assert.deepEqual([
    ok(word('header'), 'тайна', { 'x-word': 'тайна' }), ok(word('header', 'Authorization'), 'abc', { authorization: 'Bearer abc' }), ok(word('header', 'Authorization'), 'login:pass', { authorization: `Basic ${Buffer.from('login:pass').toString('base64')}` }), ok(word('header'), 'тайна', { 'x-word': 'тайн' }), ok(word('header'), 'тайна', {}),
    ok(word('query', 'k'), 'q', {}, { query: { k: 'q' } }), ok(word('query', 'k'), 'q', {}, { query: { k: '' } }), ok(word('body', 'secret'), 'b', {}, { body: { secret: 'b' } }), ok(word('body', 'secret'), 'b', {}, { body: [1] }),
  ], [true, true, true, false, false, true, false, true, false]);
});

test('«Завести эти поля»: номер заказа не номер события, а товары названиями, а не артикулами', () => {
  let n = 0;
  const made = (body: Json) => { const r = suggestFields(leavesOf(msg(body)), () => `f${++n}`); return r.take.map((x) => x.path); };
  const shop = made({ id: 'evt_1842', type: 'order.paid', order: { number: '1042', total: 10990, customer: { first_name: 'Анна', last_name: 'Петрова', phone: '+1 202 555 0123' }, items: [{ sku: 'K-1', name: 'Чайник', price: 7000 }, { sku: 'K-2', name: 'Кружка', price: 3990 }] } });
  assert.ok(shop.includes('order.number') && !shop.includes('id'), shop.join(' '));
  assert.ok(shop.some((x) => /^order\.items\.\*\.name$/.test(x)) && !shop.some((x) => x.includes('sku')), shop.join(' '));
  assert.ok(made({ id: 'evt_1', order_id: 55, status: 'paid' }).includes('order_id'));
  // Город сервис прислал отдельно от улицы: без него по адресу не доехать. Повторно город из самого адреса не берём.
  const place = (address: string) => { const r = suggestFields(leavesOf(msg({ number: '7', billing: { address_1: address, city: 'Тверь' } })), () => `f${++n}`); return r.form.map((x) => x.name); };
  assert.deepEqual([place('Набережная, 12'), place('г. Тверь, Набережная, 12')], [['Номер заказа', 'Город', 'Адрес'], ['Номер заказа', 'Адрес']]);
  // name внутри товаров это товар. Вторая сумма называется своим именем, а не «Сумма 2».
  const [goods, ship] = ['name', 'shipping_total'].map((x) => leavesOf(msg({ shipping_total: '500.00', items: [{ name: 'Стол' }, { name: 'Стул' }] })).find((l) => l.name === x)!);
  assert.deepEqual([fieldFor(goods).name, fieldFor(ship).name, fieldFor(ship, ['Сумма'])], ['Товар', 'Сумма', { name: 'Shipping total', type: 'money' }]);
  // Названия нет ни у одного товара: артикул лучше, чем ничего.
  const codes = made({ order_id: 55, items: [{ sku: 'K-1' }, { sku: 'K-2' }] });
  assert.ok(codes.some((x) => x.includes('sku')), codes.join(' '));
});

test('испорченный JSON: место ошибки названо строкой и знаком, ключи в сохранённом тексте закрыты', async () => {
  const broken = '{\n  "order": 7,\n  "sum" 5\n}';
  await assert.rejects(parseBody(Buffer.from(broken), 'application/json'), /строка 3, знак 9/);
  const kept = rawOf(Buffer.from('{"login":"a","password":"тайна","order":{"api_key":"k-1","n":7,}'));
  assert.ok(kept.includes('"n":7') && !kept.includes('тайна') && !kept.includes('k-1'), kept);
});
