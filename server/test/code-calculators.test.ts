// Калькуляторы: расчёт, доступ, версии, шаг процесса и единая настройка.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { CALCULATOR_SAMPLES, sampleDef } from '@crm/shared/calculator-samples';
import { calcDefaults, calculateNow, calculatorProblems, type CalculatorDef } from '@crm/shared/calculator';
import type { FieldDef } from '@crm/shared/fields';
import { setCurrencies } from '@crm/shared/money';
import { emptyDef, type CalculatorStep } from '@crm/shared/process';
import type { TaskCard, TaskDetail } from '@crm/shared/runtime';
// Стенд первым: вместе с ним загружаются все модули в нужном порядке.
import { testApp, type Client, type TestApp } from './helpers.ts';
import { codeIdle } from '../src/modules/engine/code/step.ts';

let t: TestApp;
let empty: TestApp;
before(async () => {
  t = await testApp();
  empty = await testApp({ empty: true });
});
after(async () => {
  await t?.close();
  await empty?.close();
});
const ok = async (r: Promise<{ status: number; body: any }>) => {
  const x = await r;
  assert.equal(x.status, 200, JSON.stringify(x.body));
  return x.body;
};
const f = (id: string, name: string, type: FieldDef['type'], more: Partial<FieldDef> = {}): FieldDef => ({ id, name, type, ...more });
/** Комиссия: формула и, по желанию, строка кодом. */
const fee = (withCode = false): CalculatorDef => ({
  fields: [{ id: 'sum', name: 'Сумма', type: 'money', required: true }, { id: 'percent', name: 'Процент', type: 'number', default: 10 }],
  lines: [
    { id: 'fee', name: 'Комиссия', type: 'money', expr: '{sum} * {percent}%', show: 'big' },
    withCode
      ? { id: 'total', name: 'Итого', type: 'money', expr: '', show: 'big', code: { inputs: [{ name: 'sum', ref: 'sum' }, { name: 'fee', ref: 'fee' }], text: 'console.log("сумма", input.sum);\nreturn input.sum + input.fee;' } }
      : { id: 'total', name: 'Итого', type: 'money', expr: '{sum} + {fee}', show: 'big' },
  ],
  note: '',
});
const role = async (key: string, grants: [string, string, unknown][]): Promise<Client> => {
  const [r] = await t.sql<{ id: string }[]>`insert into roles (key, name) values (${key}, ${key}) returning id`;
  for (const [object, id, rights] of grants) await t.sql`insert into grants (role_id, object, object_id, rights) values (${r.id}, ${object}, ${id}, ${t.sql.json(rights as never)})`;
  return t.user({ roles: [key], team: 'Команда 1' });
};

test('готовые примеры считают верно, а формула видит только строки выше', () => {
  setCurrencies([{ code: 'USD', name: 'Доллар', symbol: '$', digits: 2 }, { code: 'USDT', name: 'USDT', symbol: 'USDT', digits: 6 }, { code: 'KZT', name: 'Тенге', symbol: '₸', digits: 2 }], 'USD');
  const env = { rate: (a: string, b: string) => (a === 'USDT' && b === 'KZT' ? 500 : a === b ? 1 : null) };
  const run = (id: string, data: object) => {
    const def = sampleDef(CALCULATOR_SAMPLES.find((s) => s.id === id)!);
    assert.deepEqual(calculatorProblems(def), {});
    return calculateNow(def, { ...calcDefaults(def), ...data } as never, env)!;
  };
  const x = run('exchange', { from: 'USDT', to: 'KZT', sum: 100_000_000 });
  assert.deepEqual([x.values.our, x.values.pay, x.values.profit, x.errors], [490, 4_900_000, 100_000, {}]);
  const y = run('exchange', { from: 'KZT', to: 'USD', sum: 100 });
  assert.match(y.errors.rate, /Нет курса KZT к USD/);
  assert.match(y.errors.pay, /Не посчитана строка «Курс для клиента»/);
  assert.deepEqual([run('commission', { volume: 5_000_000 }).values.commission, run('commission', { volume: 20_000_000 }).values.commission], [100_000, 600_000]);
  const z = run('deal', { buy: 1000, sell: 1500, count: 4, costs: 500 });
  assert.deepEqual([z.values.profit, z.values.margin], [1500, 25]);
  const def = fee();
  assert.match(calculatorProblems({ ...def, lines: def.lines.toReversed() }).total, /считается ниже/);
  assert.match(calculatorProblems({ ...def, lines: [{ ...def.lines[0], expr: '{нет} + 1' }] }).fee, /Нет поля или строки «нет»/);
});

test('доступ по ролям, код только с правом, чужая правка не затирается', async () => {
  const builder = await role('calc_builder', [['cap', 'sections', true]]);
  const { id } = await ok(builder.post('/calculators', { name: 'Комиссия', def: fee() }));
  const refused = await builder.post('/calculators', { name: 'С кодом', def: fee(true) });
  assert.equal(refused.status, 403);
  assert.equal((await builder.patch(`/calculators/${id}`, { def: fee(true) })).status, 403);
  assert.equal((await builder.post('/calculators/try', { def: fee(true), data: { sum: 100 } })).status, 403);

  const reader = await role('calc_reader', []);
  assert.deepEqual((await reader.get('/calculators')).body, []);
  assert.equal((await reader.get(`/calculators/${id}`)).status, 404);
  assert.equal((await reader.post(`/calculators/${id}/run`, { data: {} })).status, 404);
  assert.equal((await reader.post('/calculators', { name: 'Моё', def: fee() })).status, 403);
  const roleId = await t.id('roles', 'calc_reader');
  await ok(builder.put('/grants', { roleId, object: 'calculator', objectId: id, rights: { view: true } }));
  assert.equal((await reader.get('/calculators')).body.length, 1);

  const coded = (await ok(t.admin.patch(`/calculators/${id}`, { version: 1, def: fee(true) }))).version;
  assert.equal(coded, 2);
  assert.equal((await builder.patch(`/calculators/${id}`, { version: 1, def: fee() })).status, 409);
  // Название и формулы рядом с чужим кодом менять можно.
  await ok(builder.patch(`/calculators/${id}`, { version: 2, name: 'Комиссия менеджера' }));
  const [log] = await t.sql`select data from audit_log where action = 'change_code' and entity = 'calculator' and entity_id = ${id}`;
  assert.match(log.data.diff, /\+ return input\.sum \+ input\.fee;/);

  const seen = (await reader.get(`/calculators/${id}`)).body;
  assert.equal(seen.def.lines[1].code.text, '', 'текст кода читателю не нужен');
  const r = await ok(reader.post(`/calculators/${id}/run`, { data: { sum: '100,50', percent: 10 } }));
  assert.deepEqual([r.values.fee, r.values.total, r.log], [1005, 11_055, undefined]);
});

test('шаг процесса: сервер считает сам, подделанный результат не проходит, правка калькулятора не меняет работающий процесс', async () => {
  const { id } = await ok(t.admin.post('/calculators', { name: 'Для процесса', def: fee() }));
  const step = (o: Partial<CalculatorStep> = {}): CalculatorStep => ({
    id: 'calc', kind: 'calculator', who: { kind: 'starter' }, action: 'считает комиссию', calculatorId: id, due: null, late: 'remind', watchers: [],
    inputs: [{ key: 'sum', value: { ref: 'data.deal' } }, { key: 'percent', field: { ...f('f_percent', 'Процент', 'number', { required: true }), default: { value: 10 } } }],
    outputs: [{ key: 'fee', field: f('f_fee', 'Комиссия', 'money') }, { key: 'total', field: f('f_total', 'Итого', 'money') }], ...o,
  });
  const make = async (s: CalculatorStep) => {
    const p = await ok(t.admin.post('/processes', { kindId: await t.id('process_kinds', 'services'), name: 'Сделка', def: {
      ...emptyDef(), form: [f('deal', 'Сумма сделки', 'money')], steps: [s, { id: 'last', kind: 'task', who: { kind: 'starter' }, action: 'проверяет', form: [], due: null, late: 'remind', watchers: [] }],
    } }));
    return { id: p.id as string, r: await t.admin.post(`/processes/${p.id}/publish`, { rev: 1 }) };
  };
  assert.match((await make(step({ inputs: [] }))).r.body.error.fields.calc, /Не указано, откуда взять поле калькулятора «Сумма»/);
  assert.match((await make(step({ outputs: [{ key: 'net', field: f('q', 'Что-то', 'number') }] }))).r.body.error.fields.calc, /нет строки для поля «Что-то»/);
  const p = await make(step());
  assert.equal(p.r.status, 200, JSON.stringify(p.r.body));

  const u = await t.user({ roles: ['lead'], team: 'Команда 1' });
  const begin = async (processId: string): Promise<{ request: string; task: TaskDetail }> => {
    const { requestId } = await ok(u.post(`/processes/${processId}/start`, { data: { deal: '1 000' } }));
    const card = (await u.get<TaskCard[]>('/tasks')).body.find((x) => x.requestId === requestId)!;
    return { request: requestId, task: (await u.get<TaskDetail>(`/tasks/${card.id}`)).body };
  };
  const first = await begin(p.id);
  assert.deepEqual([first.task.calculator!.fixed, first.task.calculator!.fields, first.task.values.f_percent, first.task.form.map((x) => x.id)], [{ sum: 100_000 }, { percent: 'f_percent' }, 10, ['f_percent']]);

  // Формула изменилась после публикации: работающий процесс считает по-старому.
  await ok(t.admin.patch(`/calculators/${id}`, { def: { ...fee(), lines: [{ ...fee().lines[0], expr: '0' }, fee().lines[1]] } }));
  await ok(u.post(`/tasks/${first.task.id}/complete`, { data: { f_percent: 20, f_fee: 99_999_900, f_total: 1, fee: 5, total: 5, sum: 1, deal: 1 } }));
  const done = (await u.get(`/requests/${first.request}`)).body;
  assert.deepEqual([done.data.f_fee, done.data.f_total, done.data.deal, done.data.f_percent], [20_000, 120_000, 100_000, 20]);

  // С кодом: пока он работает, заявка ждёт, потом идёт дальше с тем же результатом.
  await ok(t.admin.patch(`/calculators/${id}`, { def: fee(true) }));
  const coded = await make(step());
  assert.equal(coded.r.status, 200, JSON.stringify(coded.r.body));
  const second = await begin(coded.id);
  assert.equal(second.task.calculator!.def.lines[1].code!.text, '');
  const view = await ok(u.post(`/tasks/${second.task.id}/calculate`, { data: { percent: 5, sum: 1 } }));
  assert.equal(view.values.total, 105_000, 'значение из заявки не подменить и в предпросмотре');
  await ok(u.post(`/tasks/${second.task.id}/complete`, { data: { f_percent: 5, f_total: 1 } }));
  for (let i = 0; i < 3; i++) {
    await t.settle();
    await codeIdle();
  }
  const after = (await t.admin.get(`/requests/${second.request}`)).body;
  assert.deepEqual([after.status, after.data.f_total], ['active', 105_000], after.error);
  assert.deepEqual(after.log.find((l: any) => l.output)?.output, ['сумма 1000']);
});

test('единая настройка: калькулятор, права и шаги переносятся целиком, код без права не проходит', async () => {
  const c = await ok(t.admin.post('/calculators', { name: 'Перенос', about: 'Проверка', icon: 'coins', def: { ...fee(true), fields: [{ ...fee().fields[0], default: 12_345 }, fee().fields[1]] } }));
  await ok(t.admin.put('/grants', { roleId: await t.id('roles', 'lead'), object: 'calculator', objectId: c.id, rights: { view: true } }));
  const made = await ok(t.admin.post('/processes', { kindId: await t.id('process_kinds', 'services'), name: 'С кодом и калькулятором', def: {
    ...emptyDef(), form: [f('day', 'Когда', 'date')], steps: [
      { id: 'js', kind: 'code', inputs: [{ name: 'day', value: { ref: 'data.day' } }], code: 'return { mask: "•••" + input.day.slice(-2) };', outputs: [{ key: 'mask', field: f('mask', 'Маска', 'text') }] },
      { id: 'calc', kind: 'calculator', who: { kind: 'starter' }, action: 'считает', calculatorId: c.id, inputs: [{ key: 'sum', field: f('s', 'Сумма', 'money') }], outputs: [{ key: 'total', field: f('r', 'Итого', 'money') }], due: { ref: 'data.day' }, late: 'lead', watchers: [await t.id('roles', 'lead')] },
    ],
  } }));
  await ok(t.admin.post(`/processes/${made.id}/publish`, { rev: 1 }));

  const from = await ok(t.admin.post('/config/export', {}));
  const doc = from.parts.calculators.perenos;
  assert.equal(doc.fields[0].default, 123.45, 'суммы в документе в основных единицах');
  const steps = from.parts.processes.s_kodom_i_kalkulyatorom.def.steps;
  assert.deepEqual([steps[1].calculatorId, steps[1].version, steps[1].watchers, steps[1].due], ['calculators.perenos', undefined, ['roles.lead'], { ref: 'data.day' }]);

  const apply = async (body: object) => {
    const plan = await ok(empty.admin.post('/config/plan', body));
    assert.deepEqual(plan.problems, []);
    await ok(empty.admin.post('/config/apply', { ...body, stamp: plan.stamp }));
    return plan;
  };
  const plan = await apply({ doc: from, publish: true });
  assert.ok(plan.warnings.some((w: any) => w.kind === 'code' && w.path?.startsWith('processes.')) && plan.warnings.some((w: any) => w.kind === 'code' && /Калькулятор «Перенос»/.test(w.text)));
  // Перенесённые разом процессы созданы в один миг и идут по названию, а не в порядке создания.
  const rows = (d: any) => JSON.stringify({ ...d.parts, processes: Object.fromEntries(Object.entries(d.parts.processes).sort(([a], [b]) => (a < b ? -1 : 1))) }, null, 1).split('\n');
  const [was, now] = [rows(from), rows(await ok(empty.admin.post('/config/export', {})))];
  const at = was.findIndex((x, i) => x !== now[i]);
  assert.deepEqual(at < 0 ? [] : now.slice(Math.max(0, at - 6), at + 6), at < 0 ? [] : was.slice(Math.max(0, at - 6), at + 6), 'документ после переноса тот же');
  assert.equal(now.length, was.length);
  const again = await ok(empty.admin.post('/config/plan', { doc: from, publish: true }));
  assert.deepEqual([again.changes, again.problems], [[], []]);

  // Тот же документ от человека без права на код.
  const u = await role('config_maker', [['cap', 'settings', true], ['cap', 'processes', true], ['cap', 'sections', true], ['kind', '*', { start: true, watch: 'all', edit: true }]]);
  const next = structuredClone(from.parts.processes.s_kodom_i_kalkulyatorom);
  next.def.steps[0].code = 'return { mask: "взлом" };';
  for (const parts of [{ processes: { s_kodom_i_kalkulyatorom: next } }, { calculators: { perenos: { lines: [{ ...doc.lines[1], code: { inputs: [], text: 'return 1' } }] } } }]) {
    const r = await ok(u.post('/config/plan', { doc: { version: 1, parts } }));
    assert.match(JSON.stringify(r.problems), /Добавлять код в процессы/);
  }
});
