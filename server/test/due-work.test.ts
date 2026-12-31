// Срок «только рабочие часы»: по дням, часам, праздникам и поясу компании. Без отметки срок идёт как раньше.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { ConfigDoc, Plan } from '@crm/shared/config/doc';
import { emptyDef, type Due, type Step, type TaskStep } from '@crm/shared/process';
import { checkDef } from '@crm/shared/publish';
import { agent } from './agent-kit.ts';
import { draft, ok, publish, start, testApp, type TestApp } from './bricks-kit.ts';
import { loadUser } from '../src/core/access.ts';
import { addDue, type Workdays } from '../src/modules/engine/time.ts';
import { loadWorld } from '../src/modules/processes/world.ts';

let t: TestApp;
before(async () => {
  t = await testApp();
});
after(() => t?.close());

const W: Workdays = { days: [1, 2, 3, 4, 5], from: '09:00', to: '18:00', holidays: ['2026-03-09'], timezone: 'Europe/Berlin' };
const at = (from: string, due: Due, w = W) => addDue(new Date(from), due, w).toISOString().slice(0, 16);
const task = (due: Due | null): TaskStep => ({ id: 'do', kind: 'task', who: { kind: 'starter' }, action: 'Отвечает', form: [], due, late: 'remind', watchers: [] });

test('рабочие часы: ночь, выходные, праздник и часовой пояс компании', () => {
  // Пятница 6 марта 2026, 17:30 в Берлине. Понедельник 9 марта праздник.
  const friday = '2026-03-06T16:30:00Z';
  assert.equal(at(friday, { n: 1, unit: 'hour', work: true }), '2026-03-10T08:30');
  assert.equal(at(friday, { n: 30, unit: 'min', work: true }), '2026-03-06T17:00', 'ровно до закрытия');
  assert.equal(at('2026-03-04T02:00:00Z', { n: 15, unit: 'min', work: true }), '2026-03-04T08:15', 'ночная заявка ждёт открытия');
  assert.equal(at('2026-03-04T09:00:00Z', { n: 18, unit: 'hour', work: true }), '2026-03-06T09:00', 'два рабочих дня по девять часов');
  assert.equal(at(friday, { n: 0, unit: 'hour', work: true }), '2026-03-06T16:30');
  // Переход на летнее время: в понедельник открываются в девять по местным, а не по прежнему сдвигу.
  assert.equal(at('2026-03-27T16:30:00Z', { n: 1, unit: 'hour', work: true }), '2026-03-30T07:30');
});

test('без отметки и у дней срок прежний, странная настройка не подвешивает', () => {
  const from = '2026-03-06T16:30:00Z';
  assert.equal(at(from, { n: 1, unit: 'hour' }), '2026-03-06T17:30');
  assert.equal(at(from, { n: 45, unit: 'min', work: false }), '2026-03-06T17:15');
  assert.equal(at(from, { n: 2, unit: 'day', work: true }), at(from, { n: 2, unit: 'day' }), 'дням отметка ни к чему');
  assert.equal(at(from, { n: 1, unit: 'workday', work: true }), at(from, { n: 1, unit: 'workday' }));
  const never = Array.from({ length: 400 }, (_, i) => new Date(Date.UTC(2026, 2, 1) + i * 86_400_000).toISOString().slice(0, 10));
  const began = Date.now();
  assert.ok(new Date(at(from, { n: 100_000, unit: 'hour', work: true })).getTime() > Date.parse(from));
  assert.equal(at(from, { n: 1, unit: 'hour', work: true }, { ...W, holidays: never }), '2027-04-05T08:00', 'первый рабочий день после длинного списка праздников');
  assert.ok(Date.now() - began < 5000);
});

test('срок задачи и ожидание считаются по часам компании, старый процесс по обычным', async () => {
  const day = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  const next = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
  const between = [day, new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10), new Date().toISOString().slice(0, 10)];
  await ok(t.admin.put('/settings', { workdays: { days: [1, 2, 3, 4, 5, 6, 7], from: '10:00', to: '12:00', holidays: between, timezone: 'UTC' } }));
  const due = async (step: Step) => {
    const request = await start(t.admin, await publish(t, { steps: [step] }));
    const [x] = await t.sql<{ due: Date | null }[]>`select due_at as due from tasks where request_id = ${request}`;
    return x?.due ?? (await t.sql<{ at: Date }[]>`select fire_at as at from timers where request_id = ${request} and done_at is null`)[0].at;
  };
  assert.equal((await due(task({ n: 30, unit: 'min', work: true }))).toISOString(), `${next}T10:30:00.000Z`);
  assert.equal((await due({ id: 'w', kind: 'wait', mode: 'time', due: { n: 1, unit: 'hour', work: true }, until: null, filter: { match: 'all', items: [] } })).toISOString(), `${next}T11:00:00.000Z`);
  const plain = (await due(task({ n: 30, unit: 'min' }))).getTime() - Date.now();
  assert.ok(plain > 28 * 60_000 && plain <= 30 * 60_000);
});

test('две меры сразу не публикуются, файл настройки и ИИ-агент знают отметку', async () => {
  assert.match(await (await draft(t, { steps: [task({ n: 1, unit: 'hour', work: true, shift: true })] })).issues(), /Оставьте одно/);
  // Отметка у дней не действует: публиковать можно, но автор об этом узнает.
  const w = await loadWorld(t.sql, (await loadUser(t.sql, t.admin.id))!.access);
  const say = (...steps: Step[]) => checkDef({ ...emptyDef(), steps }, w).issues.map((x) => `${x.warn}: ${x.text}`).join();
  const wait = (due: Due): Step => ({ id: 'w', kind: 'wait', mode: 'time', due, until: null, filter: { match: 'all', items: [] } });
  for (const unit of ['day', 'workday'] as const) assert.match(say(task({ n: 2, unit, work: true })), /true: Отметка «Считать только рабочие часы» действует у минут и часов/);
  assert.match(say(wait({ n: 2, unit: 'day', work: true })), /true: Отметка/);
  assert.equal(say(task({ n: 2, unit: 'hour', work: true })), '');
  assert.equal(say(task({ n: 2, unit: 'day' })), '');
  const kindId = (await t.sql<{ id: string }[]>`select id from process_kinds limit 1`)[0].id;
  assert.equal((await t.admin.post('/processes', { kindId, name: 'Не то', def: { ...emptyDef(), steps: [task({ n: 1, unit: 'hour', work: 'да' as never })] } })).status, 400);
  const doc: ConfigDoc = await ok(t.admin.post('/config/export', {}));
  assert.match(JSON.stringify(doc.parts.processes), /"unit":"min","work":true|"work":true/);
  assert.deepEqual((await ok<Plan>(t.admin.post('/config/plan', { doc, publish: true }))).changes, []);
  const ai = await agent(t, t.admin, {});
  const made = await ai.ok('create_process', { name: 'Быстрый ответ', kind: 'Ответы', new_kind: true, def: { steps: [{ id: 'otvet', kind: 'task', who: 'starter', action: 'отвечает', due: { n: 1, unit: 'hour', work: true } }] } });
  assert.deepEqual(made.issues, []);
  assert.deepEqual((await ai.ok('get_process', { process: made.key })).def.steps[0].due, { n: 1, unit: 'hour', work: true });
  assert.match(String(await ai.ok('get_guide', { topic: 'executors' })), /"work": true/);
});
