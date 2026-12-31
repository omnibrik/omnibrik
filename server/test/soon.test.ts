// «Ближайшие N дней»: в отборах баз, в условиях процесса и в периоде отчёта. Считаются по часам компании.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { ConfigDoc, Plan } from '@crm/shared/config/doc';
import { cleanFilter, fieldStates, holds, MAX_SOON, opsFor, soonAsDates, soonDays, soonRange, type FieldDef } from '@crm/shared/fields';
import { emptyReport, previousRange, rangeOf, reportProblem, type ReportConfig, type ReportResult } from '@crm/shared/report';
import { setZone } from '@crm/shared/zone';
import { agent } from './agent-kit.ts';
import { finished, makeBase, ok, publish, start, testApp, when, type TestApp } from './bricks-kit.ts';

const ZONE = 'Pacific/Kiritimati';
let t: TestApp;
let b: Awaited<ReturnType<typeof makeBase<'Имя' | 'День' | 'Миг'>>>;
/** День по часам компании, где уже завтра. */
const day = (n: number) => new Date(Date.now() + 14 * 3_600_000 + n * 86_400_000).toISOString().slice(0, 10);

before(async () => {
  t = await testApp();
  await ok(t.admin.put('/settings', { workdays: { days: [1, 2, 3, 4, 5], from: '09:00', to: '18:00', holidays: [], timezone: ZONE } }));
  b = await makeBase(t, { Имя: { type: 'text' }, День: { type: 'date' }, Миг: { type: 'datetime' } });
  for (const [Имя, n] of [['вчера', -1], ['сегодня', 0], ['через 7', 7], ['через 8', 8]] as const) await b.add({ Имя, День: day(n), Миг: `${day(n)}T00:30:00+14:00` });
  await b.add({ Имя: 'пусто' });
});
after(() => t?.close());

const names = async (filter: object, field = b.f.Имя) => (await ok(t.admin.post(`/bases/${b.id}/query`, { filter, sort: [{ field: '@no' }] }))).rows.map((r: any) => r.data[field]);

test('правило само по себе: сегодня входит, последний день входит, мусор не подходит', () => {
  const now = new Date('2026-03-10T23:30:00Z');
  assert.deepEqual(soonRange(3, 'UTC', now), { from: '2026-03-10', to: '2026-03-13' });
  assert.deepEqual(soonRange(0, 'Asia/Tokyo', now), { from: '2026-03-11', to: '2026-03-11' }, 'в Токио уже завтра');
  const at = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
  assert.deepEqual([-1, 0, 5, 6].map((n) => holds('soon', at(n), 5, 'UTC')), [false, true, true, false]);
  assert.equal(holds('soon', new Date().toISOString(), '0', 'UTC'), true);
  for (const bad of [null, '', -1, 1.5, 'скоро', MAX_SOON + 1, {}]) assert.equal(soonDays(bad), null, String(bad));
  assert.equal(holds('soon', 'не дата', 5, 'UTC'), false);
  assert.ok(opsFor({ id: 'd', name: 'Дата', type: 'date' }).includes('soon'));
  assert.ok(!opsFor({ id: 'n', name: 'Число', type: 'number' }).includes('soon'));
  const fields: FieldDef[] = [{ id: 'd', name: 'Дата', type: 'date' }];
  assert.equal(cleanFilter({ match: 'all', items: [{ id: 'c', field: 'd', op: 'soon', value: '7' }] }, fields).items.length, 1);
});

test('отбор базы и сохранённый вид: дата и время, часы компании, странные значения', async () => {
  assert.deepEqual(await names(when(b.f.День, 'soon', 7)), ['сегодня', 'через 7']);
  assert.deepEqual(await names(when(b.f.День, 'soon', 0)), ['сегодня']);
  assert.deepEqual(await names(when(b.f.Миг, 'soon', 7)), ['сегодня', 'через 7'], 'полпервого ночи у компании это ещё вчера по Гринвичу');
  assert.deepEqual(await names(when('@created', 'soon', 0)), ['вчера', 'сегодня', 'через 7', 'через 8', 'пусто']);
  for (const bad of [-1, 1.5, 'скоро', 99_999]) assert.notEqual((await names(when(b.f.День, 'soon', bad)).catch(() => ['отказ'])).length, 2, String(bad));
  const { id } = await ok(t.admin.post(`/bases/${b.id}/views`, { name: 'На неделе', type: 'table', shared: true, config: { filter: when(b.f.День, 'soon', 7) } }));
  assert.ok(id);
  const doc: ConfigDoc = await ok(t.admin.post('/config/export', {}));
  assert.match(JSON.stringify(doc.parts.bases), /"op":"soon","field":"den","value":7/);
  assert.deepEqual((await ok<Plan>(t.admin.post('/config/plan', { doc }))).changes, []);
});

test('условие в процессе: строка из ближайших дней находится, далёкая нет', async () => {
  const find = (n: number) => publish(t, { steps: [{ id: 'f', kind: 'record', op: 'find', baseId: b.id, target: 'filter', filter: { match: 'all', items: [{ id: 'c', field: b.f.День, op: 'soon', value: n }, { id: 'd', field: b.f.Имя, op: 'eq', value: 'через 8' }] } as never, set: [] }] });
  const found = async (n: number) => {
    const request = await start(t.admin, await find(n));
    await finished(t, request);
    return !!(await t.sql<{ state: any }[]>`select state from requests where id = ${request}`)[0] && JSON.stringify(await t.sql`select text from request_log where request_id = ${request}`);
  };
  assert.notEqual((await found(8) as string).replace(/\s/g, ''), (await found(7) as string).replace(/\s/g, ''));
});

test('форма по ссылке: поле по ближайшим дням показано одинаково у компании и у посетителя из другого пояса', async () => {
  const form = [
    { id: 'visit', name: 'Когда', type: 'date' as const, required: true },
    { id: 'at', name: 'Во сколько', type: 'datetime' as const },
    { id: 'phone', name: 'Телефон', type: 'text' as const, required: true, showWhen: when('visit', 'soon', 0) },
    { id: 'gate', name: 'Подъезд', type: 'text' as const, showWhen: { match: 'any', items: [when('at', 'soon', 1), when('visit', 'soon', 0)] } as never },
  ];
  const link = await publish(t, { start: { kind: 'link' }, form, steps: [{ id: 'tell', kind: 'notify', who: { kind: 'user', userId: t.admin.id }, text: 'Новая' }] });
  const [{ token }] = await t.sql<{ token: string }[]>`select token from process_links where process_id = ${link}`;
  const ask = await publish(t, { steps: [{ id: 'say', kind: 'task', who: { kind: 'external', label: 'Клиент' }, action: 'отвечает', form, due: null, late: 'remind', watchers: [] }] });
  const request = await start(t.admin, ask);
  const [task] = await t.sql<{ token: string }[]>`select token from tasks where request_id = ${request}`;
  const seen = (page: any, data: object) => {
    // Часы посетителя отстают от компании больше чем на сутки.
    setZone('Pacific/Pago_Pago');
    try {
      return [...fieldStates(page.form, data as never).hidden].sort();
    } finally {
      setZone(ZONE);
    }
  };
  for (const url of [`/start/${token}`, `/x/${task.token}`]) {
    const page = (await t.app.inject({ url: `/api${url}` })).json();
    assert.doesNotMatch(JSON.stringify(page.form), /soon/, url);
    assert.deepEqual(seen(page, { visit: day(0) }), [], url);
    assert.deepEqual(seen(page, { visit: day(1), at: `${new Date(Date.parse(`${day(1)}T23:30:00+14:00`)).toISOString()}` }), ['phone'], url);
    assert.deepEqual(seen(page, { visit: day(-1), at: new Date(Date.parse(`${day(2)}T00:30:00+14:00`)).toISOString() }), ['gate', 'phone'], url);
    const send = (data: object) => t.app.inject({ method: 'POST', url: `/api${url}`, headers: { 'x-crm': '1' }, payload: { data } });
    assert.match((await send({ visit: day(0) })).body, /обязательные/, 'сервер требует ровно то поле, которое посетитель видит');
    assert.equal((await send({ visit: day(0), phone: '1' })).statusCode, 200);
  }
  // Остальные условия и нелепое число дней правило не трогает.
  const odd = { match: 'all' as const, items: [{ id: 'a', field: 'visit', op: 'filled' as const }, { id: 'b', field: 'visit', op: 'soon' as const, value: 'скоро' }] };
  assert.deepEqual(soonAsDates(odd, form, ZONE), odd);
});

test('период отчёта «Ближайшие дни»: числа, старые отчёты, странные значения и сравнение', async () => {
  const today = '2026-03-10';
  assert.deepEqual(rangeOf({ kind: 'next', days: 7 }, today), { from: today, to: '2026-03-17' });
  assert.deepEqual(rangeOf({ kind: 'next' }, today), { from: today, to: '2026-03-24' }, 'дней не назвали: две недели');
  assert.deepEqual(rangeOf({ kind: 'days7' }, today), { from: '2026-03-04', to: today }, 'прежние периоды не изменились');
  const range = rangeOf({ kind: 'next', days: 6 }, today)!;
  assert.deepEqual(previousRange({ kind: 'next', days: 6 } as never, range, 'prev', today), { from: '2026-03-03', to: '2026-03-09' });
  const config = (period: object): ReportConfig => ({ ...emptyReport('base', b.id), measures: [{ id: 'n', name: 'Сколько', fn: 'count', field: null }], groups: [], period: { field: b.f.День, ...period } as never });
  assert.ok(reportProblem(config({ kind: 'next', days: -3 }), [{ id: b.f.День, name: 'День', type: 'date' }]));
  const run = async (period: object, more: object = {}) => (await ok<ReportResult>(t.admin.post('/data/reports/run', { config: config(period), ...more }))).total[0][0].v;
  assert.equal(await run({ kind: 'next', days: 7 }), 2);
  assert.equal(await run({ kind: 'next', days: 0 }), 1);
  assert.equal(await run({ kind: 'next' }), 3);
  assert.equal((await t.admin.post('/data/reports/run', { config: config({ kind: 'next', days: 1e9 }) })).status, 400);
  assert.equal((await t.admin.post('/data/reports/run', { config: config({ kind: 'next', days: 'скоро' }) })).status, 400);

  const { id } = await ok(t.admin.post('/reports', { name: 'Что впереди', config: config({ kind: 'next', days: 7 }) }));
  assert.equal((await ok<ReportResult>(t.admin.post(`/data/reports/${id}/run`, { period: { kind: 'next', days: 8 } }))).total[0][0].v, 3, 'срок меняют, не меняя отчёт');
  const doc: ConfigDoc = await ok(t.admin.post('/config/export', {}));
  assert.match(JSON.stringify(doc.parts.reports), /"kind":"next"[^}]*"days":7|"days":7[^}]*"kind":"next"/);
  assert.deepEqual((await ok<Plan>(t.admin.post('/config/plan', { doc }))).changes, []);
});

test('ИИ-агент отбирает строки по ближайшим дням и получает понятный отказ', async () => {
  const [{ name }] = await t.sql<{ name: string }[]>`select name from bases where id = ${b.id}`;
  const ai = await agent(t, t.admin, { scopes: { bases: { '*': 'read' } } });
  const got = await ai.ok('read', { operation: 'rows.find', input: { base: name, filter: [{ field: 'День', op: 'soon', value: 7 }] } });
  assert.equal(got.items.length, 2, JSON.stringify(got));
  await ai.fails('read', { operation: 'rows.find', input: { base: name, filter: [{ field: 'День', op: 'soon', value: 'скоро' }] } }, /сколько дней считать ближайшими/);
  await ai.fails('read', { operation: 'rows.find', input: { base: name, filter: [{ field: 'Имя', op: 'soon', value: 3 }] } }, /Имя/);
});
