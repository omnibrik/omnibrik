// Условие по связи: «равно» значит то же, что «содержит», и в форме, и в ветке, и в поиске по базе. А сравнение, которое не сработает никогда, называет проверка.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { holds, type Condition, type Filter, type Op } from '@crm/shared/fields';
import { emptyDef, type FormField, type ProcessDef } from '@crm/shared/process';
import { checkDef } from '@crm/shared/publish';
import { loadUser } from '../src/core/access.ts';
import { whereSql } from '../src/core/filter-sql.ts';
import { toField } from '../src/core/rows.ts';
import { loadWorld } from '../src/modules/processes/world.ts';
import { branch as way, condition, end } from '../src/seed/processes.ts';
import { ok, Stand } from './business-kit.ts';
import { publish } from './motivation-kit.ts';

let s: Stand;
let [clients, anna, oleg] = ['', '', ''];
before(async () => {
  s = await Stand.of('solo_practice', []);
  clients = await s.base('clients');
  [anna, oleg] = [await s.add('clients', { cl_name: 'Анна', cl_phone: '+77010000001' }), await s.add('clients', { cl_name: 'Олег', cl_phone: '+77010000002' })];
});
after(() => s?.close());

const all = (field: string, op: Op, value?: unknown): Filter => ({ match: 'all', items: [{ id: '1', field, op, value } as never] });

test('списки сравниваются по общему значению, и порядок сторон не важен', () => {
  for (const [op, value, expected, yes] of [
    ['eq', ['a'], 'a', true], ['eq', ['a'], ['a'], true], ['eq', ['a', 'b'], ['b'], true], ['eq', 'a', ['a'], true], ['eq', ['a'], ['c'], false], ['eq', [], ['a'], false],
    ['ne', ['a'], ['a'], false], ['ne', ['a'], ['b'], true], ['ne', [], ['b'], true], ['in', ['a'], ['b', 'a'], true], ['has', ['a'], ['a'], true], ['eq', 'Да', 'да', true], ['eq', 5, 5, true], ['eq', 5, 6, false],
  ] as const) assert.equal(holds(op, value as never, expected as never), yes, `${op} ${JSON.stringify([value, expected])}`);
});

test('в поиске по базе «равно», «не равно» и «одно из» у связи работают так же, как «содержит»', async () => {
  const visit = async (name: string, client: string | null) => s.add('visits', { vi_name: name, vi_status: 'wait', ...(client ? { vi_client: [client] } : {}) });
  await visit('первая', anna);
  await visit('вторая', oleg);
  await visit('третья', null);
  const base = await s.base('visits');
  const id = (await s.names('visits')).get('vi_client')!;
  const fields = (await s.t.sql`select * from fields where base_id = ${base}`).map(toField);
  const title = (await s.names('visits')).get('vi_name')!;
  const found = async (op: Op, value: unknown) => (await s.t.sql`select r.data ->> ${title} as name from rows r where r.base_id = ${base} and ${whereSql(s.t.sql, fields, all(id, op, value))} order by r.no`).map((r) => r.name);
  for (const op of ['eq', 'has', 'in'] as const) for (const value of [anna, [anna]]) assert.deepEqual(await found(op, value), ['первая'], op);
  assert.deepEqual([await found('in', [anna, oleg]), await found('ne', [anna])], [['первая', 'вторая'], ['вторая', 'третья']]);
});

/** Процесс: два клиента в форме, поле по условию «клиент равен клиенту» и ветка по тому же. */
const link = (id: string, name: string, more: Partial<FormField> = {}): FormField => ({ id, name, type: 'link', linkBaseId: clients, ...more });
const def = (when: Filter): ProcessDef => ({
  ...emptyDef(), title: 'Сверка', form: [link('a', 'Кто платит', { required: true }), link('b', 'Кто пришёл', { required: true }), { id: 'why', name: 'Почему один и тот же', type: 'text', showWhen: when, requiredWhen: when }],
  steps: [condition('c', 'Один и тот же?', way('y', 'Да', { ...when, items: when.items.map((x) => ({ ...x, field: `data.${(x as Condition).field}` })) }, end('one', 'Один', 'ok')), way('n', 'Нет', null))],
});
const said = async (d: ProcessDef) => checkDef(d, await loadWorld(s.t.sql, (await loadUser(s.t.sql, s.t.admin.id))!.access)).issues;

test('форма и ветка понимают «связь равна связи»', async () => {
  const d = def(all('a', 'eq', { ref: 'data.b' }));
  assert.deepEqual(await said(d), []);
  const id = await publish(s.t, 'Сверка', d, 'visits');
  const start = (data: object) => s.t.admin.post(`/processes/${id}/start`, { data });
  // Поле появилось и стало обязательным: раньше такое условие молча не срабатывало.
  assert.equal((await start({ a: [anna], b: [anna] })).status, 400);
  await ok(start({ a: [anna], b: [anna], why: 'Платит сам' }));
  await ok(start({ a: [anna], b: [oleg] }));
  await s.rest();
  assert.deepEqual((await s.t.sql`select result from requests where process_id = ${id} order by created_at, id`).map((r) => r.result === 'Один'), [true, false]);
});

test('сравнение, которое не сработает никогда, проверка называет, но публиковать не мешает', async () => {
  const issues = await said(def(all('a', 'gt', anna)));
  assert.deepEqual([...new Set(issues.map((i) => i.text))], ['Поле «Кто платит» нельзя сравнивать так: «больше». Условие никогда не выполнится, выберите в нём другое сравнение']);
  assert.ok(issues.length >= 2 && issues.every((i) => i.warn), JSON.stringify(issues));
});
