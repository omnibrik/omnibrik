// Формула с курсом в базе: когда она пересчитывается.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { FieldDef } from '@crm/shared/fields';
import { movingFormulas, usesRate } from '@crm/shared/formula';
import { fullAccess } from '@crm/shared/operations';
import { agent } from './agent-kit.ts';
import { edit, makeBase, ok, testApp, turn, type TestApp } from './bricks-kit.ts';
import { refreshFormulas } from '../src/modules/bases/trash.ts';

let t: TestApp;
let b: TestApp;
let main = '';
before(async () => {
  t = await testApp();
  b = await testApp({ empty: true });
  await ok(t.admin.put('/finance/main', { currency: 'USD' }));
  main = (await t.sql<{ id: string }[]>`select id from rate_sets where key = 'main'`)[0].id;
  await rate(2);
});
after(async () => {
  await t?.close();
  await b?.close();
});

const rate = async (n: number) => {
  await ok(t.admin.put('/finance/rates', { setId: main, code: 'EUR', rate: n, sure: true }));
  await turn(t);
};
const formula = async (baseId: string, name: string, expr: string, more: object = {}): Promise<FieldDef> => ok(t.admin.post(`/bases/${baseId}/fields`, { name, type: 'formula', expr, ...more }));
const value = async (rowId: string, fieldId: string) => (await t.sql<{ v: unknown }[]>`select data -> ${fieldId} as v from rows where id = ${rowId}`)[0].v;
const convert = (id: string) => `конвертация({${id}}; "EUR"; "USD")`;

test('узнаём курс в формуле на любом языке, а в тексте и названии поля нет', () => {
  assert.deepEqual(['курс("EUR"; "USD")', '{a} * Rate ("EUR"; "USD")', 'convert({a}; "EUR"; "USD")', '{a} * 2', '"курс(" + {a}', '{курс(} * 2', 'округлить({a})'].map(usesRate), [true, true, true, false, false, false, false]);
  const f = (id: string, expr: string, daily?: boolean): FieldDef => ({ id, name: id, type: 'formula', expr, ...(daily ? { daily } : {}) });
  const fields = [f('old', 'курс("EUR"; "USD")'), f('new', 'курс("EUR"; "USD")', true), f('sum', '{new} * 2'), f('day', 'today()'), f('far', '{old} + 1')];
  assert.deepEqual([...movingFormulas(fields)].sort(), ['day', 'new', 'sum']);
});

test('обычно сумма остаётся по курсу дня правки: ни новый курс, ни сутки, ни соседняя формула её не меняют', async () => {
  const base = await makeBase(t, { Сумма: { type: 'number' } });
  const f = await formula(base.id, 'В долларах', convert(base.f.Сумма));
  assert.equal(f.daily, undefined);
  await formula(base.id, 'Сегодня', 'сегодня()', { resultType: 'date' });
  const row = await base.add({ Сумма: 10 });
  assert.equal(await value(row, f.id), 20);
  await rate(3);
  await refreshFormulas(t.sql);
  const twin = await formula(base.id, 'Ещё', '{' + base.f.Сумма + '} + 1');
  await ok(t.admin.patch(`/fields/${twin.id}`, { expr: `{${base.f.Сумма}} + 2` }));
  assert.deepEqual([await value(row, f.id), await value(row, twin.id)], [20, 12]);
  await ok(edit(t, row, { [base.f.Сумма]: 11 }));
  assert.equal(await value(row, f.id), 33, 'правка строки берёт нынешний курс');
  await rate(2);
});

test('раз в сутки по новому курсу: вся база порциями, без истории и версии, вместе со всем, что из неё считается', async () => {
  const base = await makeBase(t, { Сумма: { type: 'number' } });
  const f = await formula(base.id, 'В долларах', convert(base.f.Сумма), { daily: true });
  const twice = await formula(base.id, 'Вдвойне', `{${f.id}} * 2`);
  const row = await base.add({ Сумма: 10 });
  const other = await makeBase(t, { Имя: { type: 'text' }, Связь: { type: 'link', linkBaseId: base.id } });
  const total = await ok(t.admin.post(`/bases/${other.id}/fields`, { name: 'Итого', type: 'rollup', via: other.f.Связь, op: 'sum', of: f.id }));
  const far = await other.add({ Имя: 'а', Связь: [row] });
  await t.sql`insert into rows (base_id, no, data) select ${base.id}, 1000 + n, jsonb_build_object(${base.f.Сумма}::text, 1, ${f.id}::text, 2, ${twice.id}::text, 4) from generate_series(1, 1200) n`;
  const gone = await base.add({ Сумма: 7 });
  await ok(t.admin.del(`/rows/${gone}`));
  await turn(t);
  assert.deepEqual([await value(row, f.id), await value(far, total.id)], [20, 20]);
  const mark = async () => (await t.sql`select version, updated_at, (select count(*)::int from row_history where row_id = ${row}) as n from rows where id = ${row}`)[0];
  const before = await mark();
  const events = (await t.sql`select coalesce(max(id), 0) as id from outbox`)[0].id;

  await rate(3);
  assert.equal(await value(row, f.id), 20, 'сам новый курс ещё ничего не меняет');
  await refreshFormulas(t.sql);
  const [{ n, sums }] = await t.sql`select count(*)::int as n, count(*) filter (where (data ->> ${f.id})::numeric = 3 and (data ->> ${twice.id})::numeric = 6)::int as sums from rows where base_id = ${base.id} and no > 1000 and data ->> ${base.f.Сумма} = '1'`;
  assert.deepEqual([n, sums], [1200, 1200]);
  assert.deepEqual([await value(row, f.id), await value(row, twice.id), await value(gone, f.id)], [30, 60, 21]);
  assert.deepEqual(await mark(), before, 'человек строку не менял');
  assert.equal((await t.sql`select 1 from outbox where id > ${events} and kind = 'row'`).length, 0, 'процессы от пересчёта не запускаются');
  await turn(t);
  assert.equal(await value(far, total.id), 30, 'итог в другой базе пересчитан следом');
  await rate(2);
});

test('строку в этот миг правят: остальные не ждут, а её пересчёт дожидается', async () => {
  const base = await makeBase(t, { Сумма: { type: 'number' } });
  const f = await formula(base.id, 'В долларах', convert(base.f.Сумма), { daily: true });
  const rows = [await base.add({ Сумма: 1 }), await base.add({ Сумма: 2 })];
  await rate(4);
  let free = () => {};
  const held = t.sql.begin(async (tx) => { await tx`select 1 from rows where id = ${rows[0]} for update`; await new Promise<void>((go) => (free = go)); });
  await new Promise((go) => setTimeout(go, 50));
  const work = refreshFormulas(t.sql);
  for (let i = 0; i < 1500 && (await value(rows[1], f.id)) !== 8; i++) await new Promise((go) => setTimeout(go, 20));
  assert.deepEqual([await value(rows[0], f.id), await value(rows[1], f.id)], [2, 8]);
  free();
  await held;
  await work;
  assert.equal(await value(rows[0], f.id), 4);
  await rate(2);
});

test('ответ меняют на ходу, без курса он не сохраняется, документ настройки его переносит, агент меняет', async () => {
  const base = await makeBase(t, { Сумма: { type: 'number' } });
  const f = await formula(base.id, 'В долларах', convert(base.f.Сумма));
  const row = await base.add({ Сумма: 10 });
  await rate(5);
  assert.equal((await ok(t.admin.patch(`/fields/${f.id}`, { daily: true }))).daily, true);
  assert.equal(await value(row, f.id), 50, 'включили слежение: курс сразу нынешний');
  assert.equal((await ok(t.admin.patch(`/fields/${f.id}`, { name: 'USD' }))).daily, true, 'другая правка ответ не трогает');

  const doc = await ok(t.admin.post('/config/export', {}));
  const plan = await ok(b.admin.post('/config/plan', { doc }));
  assert.deepEqual(plan.problems, []);
  await ok(b.admin.post('/config/apply', { doc, stamp: plan.stamp }));
  assert.deepEqual((await b.sql`select config -> 'daily' as daily from fields where name = 'USD' and type = 'formula'`).map((x) => x.daily), [true]);
  assert.deepEqual((await ok(b.admin.post('/config/plan', { doc }))).changes, []);

  const [{ name }] = await t.sql<{ name: string }[]>`select name from bases where id = ${base.id}`;
  const ai = await agent(t, t.admin, { full: { ...fullAccess(), ask: [] } });
  const set = (daily: boolean, expr?: string) => ai.ok('apply_config', { doc: { parts: { bases: { [name]: { fields: { USD: { daily, ...(expr ? { expr } : {}) } } } } } } });
  await set(false);
  const now = async () => (await t.sql`select config -> 'daily' as daily from fields where id = ${f.id}`)[0].daily;
  assert.equal(await now(), null);
  await set(true);
  assert.equal(await now(), true);
  assert.match(JSON.stringify(await set(true, '1 + 1')), /нет курса, поэтому daily не действует/);
  assert.equal(await now(), null);
  await rate(2);
});
