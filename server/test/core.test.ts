import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { calc, exprError } from '@crm/shared/expr';
import { holds, parseValue, type Filter, type RowData } from '@crm/shared/fields';
import { emptyDef, type ProcessDef } from '@crm/shared/process';
import { baseGrant, FULL_BASE, inScope, NO_BASE, processGrant, type Access } from '@crm/shared/rights';
import { validate, type World } from '@crm/shared/validate';
import { on } from '../src/core/events.ts';
import { orderSql, searchSql, whereSql } from '../src/core/filter-sql.ts';
import { addAccrual, cancelOperation, postOperation } from '../src/core/ledger.ts';
import { createRow, deleteRow, loadFields, restoreRow, updateRow } from '../src/core/rows.ts';
import { testApp, type TestApp } from './helpers.ts';

let t: TestApp;
before(async () => {
  t = await testApp();
});
after(() => t.close());
const system = { userId: null };

test('значения полей приводятся к виду для хранения', () => {
  const v = (type: string, raw: unknown, extra = {}) => parseValue({ id: 'x', name: 'x', type, ...extra } as never, raw as never);
  assert.deepEqual(v('money', '1 500,50'), { ok: true, value: 150050 });
  assert.deepEqual(v('money', 0.1 + 0.2), { ok: true, value: 0 });
  assert.deepEqual(v('date', '05.03.2026'), { ok: true, value: '2026-03-05' });
  assert.equal(v('date', '31.02.2026').ok, false);
  assert.deepEqual(v('phone', '+1 (201) 555-12-34'), { ok: true, value: '+12015551234' });
  assert.equal(v('url', 'javascript:alert(1)').ok, false);
  assert.deepEqual(v('list', 'активен', { options: [{ id: 'a', label: 'Активен' }] }), { ok: true, value: 'a' });
  // Процесс положил в список составное значение, например файл: в причине отказа нет «[object Object]».
  const options = [{ id: 'a', label: 'Активен' }, { id: 'b', label: 'Закрыт' }];
  for (const [type, raw] of [['list', { id: '1' }], ['list', [{ id: '1' }]], ['multi', { id: '1' }], ['multi', ['a', { id: '1' }]], ['currency', { code: 'USD' }]] as const) {
    const r = v(type, raw, { options });
    assert.match(r.ok ? 'принято' : r.error, /^Выберите /, `${type} ${JSON.stringify(raw)}`);
  }
  assert.deepEqual(v('multi', ['a', 'Закрыт'], { options }), { ok: true, value: ['a', 'b'] });
  assert.deepEqual(v('list', 'нет такого', { options }), { ok: false, error: 'Нет варианта «нет такого»' });
  assert.equal(holds('ne', undefined, 'a'), true);
  assert.equal(holds('eq', undefined, false), true);
});

test('формулы считают и не выполняют код', () => {
  const data: Record<string, number | string> = { sum: 200_000, name: 'Ключ' };
  const f = (s: string) => calc(s, (r) => data[r]);
  assert.equal(f('если({sum} > 100000; {sum} * 1%; 500)'), 2000);
  assert.equal(f('2 + 3 * 4 ^ 2'), 50);
  assert.equal(f('округлить(10 / 3; 2)'), 3.33);
  assert.equal(f('{name} = "ключ" и не пусто({name})'), true);
  assert.equal(f('дней("2026-02-27"; "2026-03-01")'), 2);
  assert.match(exprError('constructor("x")')!, /Нет функции/);
  assert.match(exprError('1 +')!, /не закончена/);
  assert.throws(() => f('1 / 0'), /ноль/);
});

test('права складываются, область ограничивает чужое', () => {
  const role = (o: object) => ({ roleId: 'r', admin: false, caps: [], bases: {}, kinds: {}, processes: {}, sections: {}, reports: {}, ...o });
  const a: Access = {
    userId: 'u', teamId: 't',
    roles: [role({ bases: { b: { ...NO_BASE, view: 'own', hidden: ['x', 'y'] } } }), role({ bases: { '*': { ...NO_BASE, view: 'team', hidden: ['y'] } }, kinds: { k: { start: true, watch: 'own', edit: false } } })] as never,
  };
  assert.deepEqual([baseGrant(a, 'b').view, baseGrant(a, 'b').hidden], ['team', ['y']]);
  assert.equal(baseGrant(a, 'b').create, false);
  assert.equal(processGrant(a, 'p', 'k').start, true);
  assert.equal(processGrant(a, 'p', 'другой').start, false);
  assert.equal(inScope(a, 'team', 'чужой', 't'), true);
  assert.equal(inScope(a, 'own', 'чужой', 't'), false);
  assert.deepEqual(baseGrant({ ...a, roles: [{ ...a.roles[0], admin: true }] }, 'b'), FULL_BASE);
});

test('проверка процесса находит удалённые поля и пустые настройки', () => {
  const world: World = { base: () => [{ id: 'f', name: 'Поле', type: 'text' }], role: () => true, user: () => true, team: () => true, process: () => true, category: () => true, account: () => true, secret: () => false, action: () => undefined };
  const def: ProcessDef = {
    ...emptyDef(),
    form: [{ id: 'sum', name: 'Сумма', type: 'money' }],
    steps: [
      { id: 'c', kind: 'condition', question: 'Много?', branches: [{ id: 'b1', label: 'Да', rule: { match: 'all', items: [{ id: 'r', field: 'data.sum', op: 'gt', value: 1 }] }, steps: [] }, { id: 'b2', label: 'Нет', rule: null, steps: [] }] },
      { id: 'n', kind: 'notify', who: { kind: 'starter' }, text: 'Готово: {{data.sum}}' },
    ],
  };
  assert.deepEqual(validate(def, world), []);
  assert.deepEqual(validate({ ...def, form: [] }, world).map((i) => i.stepId), ['c', 'n']);
});

test('строки: номер, формула, дубли, версия, корзина и событие', async () => {
  const { sql } = t;
  const base = await t.id('bases', 'orders');
  await sql`insert into fields (id, base_id, name, type, config) values ('ord_fee', ${base}, 'Комиссия', 'formula', ${sql.json({ expr: '{ord_amount} * 2%', resultType: 'money' })})`;
  await sql`update fields set is_unique = true where id = 'ord_contact'`;
  const events: string[] = [];
  on('row', async (_tx, e) => void events.push(e.event));

  const row = await sql.begin((tx) => createRow(tx, base, { ord_buyer: ' Анна ', ord_amount: '1 000,50', ord_contact: 'A1', чужое: 1 }, system)) as any;
  assert.deepEqual([row.no, row.data], [1, { ord_buyer: 'Анна', ord_amount: 100050, ord_contact: 'A1', ord_fee: 2001 }]);
  await assert.rejects(sql.begin((tx) => createRow(tx, base, { ord_buyer: 'Б', ord_contact: 'A1' }, system)), /уже есть в строке № 1/);
  await assert.rejects(sql.begin((tx) => createRow(tx, base, { ord_buyer: '' }, system)), /обязательные/);

  const next = await sql.begin((tx) => updateRow(tx, row.id, { ord_amount: 0.5, ord_contact: null }, system, { version: 1 })) as any;
  assert.equal(next.data.ord_contact, undefined);
  await assert.rejects(sql.begin((tx) => updateRow(tx, row.id, { ord_amount: 5 }, system, { version: 1 })), /уже изменил/);
  await sql.begin((tx) => deleteRow(tx, row.id, system));
  await sql.begin((tx) => restoreRow(tx, row.id, system));
  await t.settle();
  assert.deepEqual(events, ['create', 'change', 'delete', 'create']);
  const history = await sql`select event from row_history where row_id = ${row.id} order by id`;
  assert.deepEqual(history.map((h) => h.event), ['create', 'change', 'delete', 'restore']);
});

test('два одинаковых уникальных значения не проходят даже одновременно', async () => {
  const base = await t.id('bases', 'partners');
  const results = await Promise.allSettled(Array.from({ length: 6 }, () => t.sql.begin((tx) => createRow(tx, base, { pt_name: 'ООО Ромашка' }, system))));
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
});

test('фильтры, порядок и поиск в SQL совпадают с проверкой в памяти', async () => {
  const { sql } = t;
  const base = await t.id('bases', 'accounts');
  const list: RowData[] = [
    { acc_name: 'Alpha 100%', acc_status: 'active', acc_country: 'gb' },
    { acc_name: 'beta', acc_status: 'blocked', acc_country: 'pl' },
    { acc_name: 'Гамма', acc_status: 'active' },
  ];
  for (const data of list) await sql.begin((tx) => createRow(tx, base, data, system));
  const fields = await loadFields(sql, base);
  const names = async (filter: Filter, resolve?: (ref: string) => any) =>
    (await sql`select r.data->>'acc_name' as n from rows r where r.base_id = ${base} and ${whereSql(sql, fields, filter, resolve)} order by ${orderSql(sql, fields, [{ field: 'acc_name' }])}`).map((x) => x.n).sort();
  const f = (field: string, op: string, value?: unknown): Filter => ({ match: 'all', items: [{ id: '1', field, op, value } as never] });
  assert.deepEqual(await names(f('acc_status', 'eq', 'active')), ['Alpha 100%', 'Гамма']);
  assert.deepEqual(await names(f('acc_country', 'empty')), ['Гамма']);
  assert.deepEqual(await names(f('acc_country', 'ne', 'gb')), ['beta', 'Гамма']);
  assert.deepEqual(await names(f('acc_name', 'has', '0%')), ['Alpha 100%']);
  assert.deepEqual(await names(f('acc_name', 'eq', 'BETA')), ['beta']);
  assert.deepEqual(await names(f('acc_status', 'in', ['blocked'])), ['beta']);
  assert.deepEqual(await names(f('@no', 'gte', 2)), ['beta', 'Гамма']);
  assert.deepEqual(await names(f('acc_country', 'eq', { ref: 'row.x' }), () => 'pl'), ['beta']);
  assert.deepEqual(await names(f('acc_country', 'eq', { ref: 'row.x' }), () => undefined), []);
  assert.deepEqual(await names({ match: 'any', items: [f('acc_name', 'eq', 'beta'), f('acc_country', 'eq', 'gb')] }), ['Alpha 100%', 'beta']);
  const found = await sql`select r.no from rows r where r.base_id = ${base} and ${searchSql(sql, fields, 'активен гам')}`;
  assert.deepEqual(found.map((x) => x.no), [3]);
});

test('операции: закрытый месяц, статья и отмена', async () => {
  const { sql, admin } = t;
  const [acc] = await sql`insert into accounts (name, currency) values ('Касса', 'USD') returning id`;
  const income = await t.id('categories', 'sales');
  const post = (o: object) => sql.begin((tx) => postOperation(tx, { kind: 'income', accountId: acc.id, amount: 100, categoryId: income, userId: admin.id, ...o })) as Promise<string>;
  const id = await post({ date: '2026-03-10' });
  await assert.rejects(post({ amount: 0 }), /больше нуля/);
  await assert.rejects(post({ kind: 'expense' }), /не подходит/);
  await sql.begin((tx) => cancelOperation(tx, id, admin.id, 'ошибка'));
  await assert.rejects(sql.begin((tx) => cancelOperation(tx, id, admin.id, 'ещё раз')), /уже отменена/);
  await sql`insert into closed_months (month) values ('2026-03-01')`;
  await assert.rejects(post({ date: '2026-03-31' }), /закрыт/);
  await assert.rejects(addAccrual(sql, { userId: admin.id, kind: 'penalty', amount: 100, createdBy: null }), /Штраф/);
});

test('вход, права на маршруты, смена пароля и блокировка', async () => {
  const { app, sql, admin } = t;
  assert.equal((await app.inject({ url: '/api/me' })).statusCode, 401);
  const lead = await t.user({ roles: ['lead'], team: 'Команда 1' });
  const me = await lead.get('/me');
  assert.equal(me.body.name.length > 0, true);
  const dir = (await lead.get('/directory')).body;
  assert.equal(dir.bases.some((b: any) => b.key === 'goods'), false, 'чужая база не видна');
  assert.equal(dir.bases.find((b: any) => b.key === 'staff').fields.some((f: any) => f.personal), false, 'личные поля скрыты');
  assert.equal((await admin.get('/directory')).body.bases.length, 6);

  // Без заголовка x-crm изменить ничего нельзя: защита от чужих сайтов.
  assert.equal((await app.inject({ method: 'POST', url: '/api/logout', headers: { cookie: lead.cookie } })).statusCode, 403);
  for (let i = 0; i < 5; i++) await app.inject({ method: 'POST', url: '/api/login', payload: { login: 'u1', password: 'нет' } });
  assert.equal((await app.inject({ method: 'POST', url: '/api/login', payload: { login: 'u1', password: 'проверка-2026' } })).statusCode, 429);

  await sql`update users set must_change_password = true where id = ${lead.id}`;
  assert.equal((await lead.get('/directory')).body.error.code, 'change_password');
  assert.equal((await lead.post('/me/password', { current: 'проверка-2026', next: 'короткий' })).status, 400);
  assert.equal((await lead.post('/me/password', { current: 'проверка-2026', next: 'новый-надёжный-пароль' })).status, 200);
  assert.equal((await lead.get('/directory')).status, 200);
  await sql`update users set status = 'blocked' where id = ${lead.id}`;
  assert.equal((await lead.get('/me')).status, 401, 'заблокированный теряет доступ сразу');
});
