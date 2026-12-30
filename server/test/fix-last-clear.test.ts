// Шаг «Строка в базе» умеет очистить поле: конструктор, публикация, пробный запуск, настоящая заявка, документ настройки и агент.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { advance, startRun, type RunWorld } from '@crm/shared/dry-run';
import { everything, type FieldDef, type Json, type RowData } from '@crm/shared/fields';
import { emptyDef, type RecordStep } from '@crm/shared/process';
import { validate } from '@crm/shared/validate';
import { processValues } from '@crm/shared/values';
import { agent } from './agent-kit.ts';
import { draft, makeBase, ok, publish, start, testApp, view, when, type TestApp } from './bricks-kit.ts';
import { loadUser } from '../src/core/access.ts';
import { exprEnv } from '../src/core/rates.ts';
import { loadWorld } from '../src/modules/processes/world.ts';

let t: TestApp;
before(async () => {
  t = await testApp();
});
after(() => t?.close());

const EMPTY = { value: null };
const update = (baseId: string, set: RecordStep['set'], o: Partial<RecordStep> = {}): RecordStep => ({ id: 'free', kind: 'record', op: 'update', baseId, target: 'ref:data.item', filter: everything, set, ...o });
const nameOf = async (id: string) => (await t.sql<{ name: string }[]>`select name from bases where id = ${id}`)[0].name;

test('очищенное поле пустеет, даже если эта же правка его прячет, а остальное не меняется', async () => {
  const b = await makeBase(t, { Велосипед: { type: 'text' }, Статус: { type: 'text' }, 'У кого': { type: 'user' }, До: { type: 'date' }, Залог: { type: 'number' } });
  await ok(t.admin.patch(`/fields/${b.f.До}`, { showWhen: when(b.f.Статус, 'eq', 'Выдан') }));
  const row = await b.add({ Велосипед: 'Горный', Статус: 'Выдан', 'У кого': t.admin.id, До: '2026-05-01', Залог: 5 });
  const form = [{ id: 'item', name: 'Велосипед', type: 'link' as const, linkBaseId: b.id, required: true }];
  const steps = [update(b.id, [{ fieldId: b.f.Статус, value: { value: 'Свободен' } }, { fieldId: b.f['У кого'], op: 'clear', value: EMPTY }, { fieldId: b.f.До, op: 'clear', value: EMPTY }])];
  const id = await publish(t, { form, steps });
  const request = await start(t.admin, id, { data: { item: [row] } });
  assert.deepEqual([(await view(t, request)).status, await b.row(row)], ['done', { Велосипед: 'Горный', Статус: 'Свободен', 'У кого': undefined, До: undefined, Залог: 5 }]);
  const [past] = await t.sql<{ changes: Record<string, [Json, Json]> }[]>`select changes from row_history where row_id = ${row} and event = 'change'`;
  assert.deepEqual(past.changes[b.f.До], ['2026-05-01', null], 'история помнит, что там было');

  // Пробный запуск показывает то же самое, саму строку не трогая.
  const def = { ...emptyDef(), form, steps };
  const w = await loadWorld(t.sql, (await loadUser(t.sql, t.admin.id))!.access);
  const held: RowData = { [b.f.Велосипед]: 'Горный', [b.f.Статус]: 'Выдан', [b.f.До]: '2026-05-01', [b.f['У кого']]: t.admin.id, [b.f.Залог]: 5 };
  const world: RunWorld = { def, values: processValues(def, w), env: exprEnv, show: (_f: FieldDef | undefined, v: Json | undefined) => String(v ?? ''), row: () => held };
  let s = advance(startRun(world), world, { values: { 'data.item': [row] } });
  while (s.current) s = advance(s, world);
  assert.equal(s.values[`step.free.${b.f.До}`], null);
  assert.match(s.log.find((x) => x.id === 'free')!.note!, /До: очистить/);
});

test('публикация: обязательное поле очистить нельзя, а пустое значение подсказывает, как очистить', async () => {
  const b = await makeBase(t, { Имя: { type: 'text', required: true }, Статус: { type: 'text' }, Причина: { type: 'text' }, Число: { type: 'number' } });
  await ok(t.admin.patch(`/fields/${b.f.Причина}`, { requiredWhen: when(b.f.Статус, 'eq', 'Отказ') }));
  const form = [{ id: 'item', name: 'Строка', type: 'link' as const, linkBaseId: b.id }];
  const issues = await (await draft(t, { form, steps: [
    update(b.id, [{ fieldId: b.f.Имя, op: 'clear', value: EMPTY }]), update(b.id, [{ fieldId: b.f.Статус, value: EMPTY }], { id: 'none' }),
  ] })).issues();
  assert.match(issues, /free: .*Поле «Имя» обязательное, очистить его нельзя/);
  assert.match(issues, /none: .*Не заполнено: Статус.*Очистить/s);

  // Обязательное по условию: публикация предупреждает, а заявка останавливается с понятной причиной.
  const steps = [update(b.id, [{ fieldId: b.f.Причина, op: 'clear', value: EMPTY }])];
  const told = validate({ ...emptyDef(), form, steps }, await loadWorld(t.sql, (await loadUser(t.sql, t.admin.id))!.access));
  assert.deepEqual(told.map((x) => [x.stepId, x.warn, /«Причина» бывает обязательным/.test(x.text)]), [['free', true, true]]);
  const id = await publish(t, { form, steps });
  const row = await b.add({ Имя: 'А', Статус: 'Отказ', Причина: 'дорого' });
  const stuck = await view(t, await start(t.admin, id, { data: { item: [row] } }));
  assert.equal(stuck.status, 'error');
  assert.match(stuck.error!, /Причина/);
  assert.equal((await b.row(row)).Причина, 'дорого');
});

test('новая строка: «Очистить» не даёт подставить начальное значение', async () => {
  const b = await makeBase(t, { Имя: { type: 'text' }, Статус: { type: 'text', initial: { value: 'Новый' } } });
  const make = (set: RecordStep['set']) => publish(t, { steps: [update(b.id, set, { op: 'create', target: 'source' })] });
  const [usual, bare] = [await make([{ fieldId: b.f.Имя, value: { value: 'А' } }]), await make([{ fieldId: b.f.Имя, value: { value: 'Б' } }, { fieldId: b.f.Статус, op: 'clear', value: EMPTY }])];
  for (const p of [usual, bare]) await start(t.admin, p);
  const rows = await t.sql<{ name: string; status: string | null }[]>`select data ->> ${b.f.Имя} as name, data ->> ${b.f.Статус} as status from rows where base_id = ${b.id} order by no`;
  assert.deepEqual(rows.map((r) => [r.name, r.status]), [['А', 'Новый'], ['Б', null]]);
});

test('агент очищает поле словами, а документ настройки переносит это целиком', async () => {
  const b = await makeBase(t, { Имя: { type: 'text' }, 'У кого сейчас': { type: 'text' }, 'Вернуть до': { type: 'date' }, Статус: { type: 'text' } });
  const base = await nameOf(b.id);
  const a = await agent(t, t.admin, { extras: ['publish'] });
  assert.match((await a.call('get_guide', { topic: 'steps', name: 'record' })).text, /clear/);
  const made = await a.ok('create_process', { name: 'Возврат', kind: 'Работа', new_kind: true, def: {
    form: [{ name: 'Что вернули', type: 'link', base }],
    steps: [{ id: 'vernut', kind: 'record', op: 'update', baseId: base, target: 'ref:data.Что вернули', set: { Статус: 'Свободен', 'У кого сейчас': { op: 'clear' }, 'Вернуть до': { op: 'clear' } } }],
  } });
  assert.deepEqual(made.issues, []);
  const [{ draft: def }] = await t.sql<{ draft: any }[]>`select draft from processes where name = 'Возврат'`;
  assert.deepEqual(def.steps[0].set, [{ fieldId: b.f.Статус, value: { value: 'Свободен' } }, { fieldId: b.f['У кого сейчас'], op: 'clear', value: EMPTY }, { fieldId: b.f['Вернуть до'], op: 'clear', value: EMPTY }]);
  const doc = await ok(t.admin.post('/config/export', {}));
  assert.deepEqual((await ok(t.admin.post('/config/plan', { doc }))).changes, []);
  const mine = Object.values<any>(doc.parts.processes).find((p) => p.name === 'Возврат')!;
  assert.deepEqual(mine.def.steps[0].set.slice(1).map((x: any) => x.op), ['clear', 'clear']);
});
