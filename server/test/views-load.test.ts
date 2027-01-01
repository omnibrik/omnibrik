// Скорость на 100 000 строк и заявок. Числа печатаются, чтобы их было видно в отчёте.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { addDays } from '@crm/shared/report';
import { ourToday } from '@crm/shared/zone';
import { emptyReport, type ReportConfig } from '@crm/shared/report';
import { ratesChanged } from '../src/core/rates.ts';
import { testApp, type Client, type TestApp } from './helpers.ts';

let t: TestApp;
let base: string;
let seller: Client;
before(async () => {
  t = await testApp();
  await t.sql`insert into settings (key, value) values ('currency', '"USD"')`;
  await t.sql.begin((tx) => ratesChanged(tx));
  base = (await t.admin.post('/bases', { name: 'Большая' })).body.id;
  const field = (id: string, name: string, type: string, config: object, position: number) => t.sql`insert into fields (id, base_id, name, type, config, position) values (${id}, ${base}, ${name}, ${type}, ${t.sql.json(config as never)}, ${position})`;
  await field('b_name', 'Имя', 'text', {}, 1);
  await field('b_status', 'Статус', 'list', { options: ['a', 'b', 'c', 'd'].map((id) => ({ id, label: `Статус ${id}` })) }, 2);
  await field('b_sum', 'Сумма', 'money', { currencyField: 'b_cur' }, 3);
  await field('b_cur', 'Валюта', 'currency', {}, 4);
  await field('b_date', 'Дата', 'date', {}, 5);
  await field('b_note', 'Заметка', 'long', {}, 6);
  await field('b_phone', 'Телефон', 'phone', {}, 7);
  seller = await t.user({ roles: ['sales'], team: 'Команда 1' });
  const people = await Promise.all(Array.from({ length: 8 }, (_, i) => t.user({ roles: ['sales'], team: `Команда ${1 + (i % 4)}` })));
  await t.admin.put('/grants', { roleId: await t.id('roles', 'sales'), object: 'base', objectId: base, rights: { view: 'own', create: true, edit: 'own', remove: 'none', import: false, export: false, hidden: ['b_note'], readonly: [] } });
  const ids = [seller.id, ...people.map((p) => p.id)];
  // Большие указатели строятся по готовым строкам в разы быстрее, чем пополняются по одной.
  const heavy = await t.sql<{ indexname: string; indexdef: string }[]>`select indexname, indexdef from pg_indexes where indexname in ('rows_rough', 'rows_data', 'requests_rough')`;
  assert.equal(heavy.length, 3);
  for (const x of heavy) await t.sql.unsafe(`drop index ${x.indexname}`);
  await t.sql`insert into rows (base_id, no, owner_id, created_at, data)
    select ${base}, n, (${ids}::uuid[])[1 + n % ${ids.length}], now() - make_interval(mins => n * 5), jsonb_build_object('b_name', 'Клиент ' || (n * 7919 % 100000), 'b_phone', '+1201' || lpad(n::text, 7, '0'),
      'b_status', (array['a','b','c','d'])[1 + n % 4], 'b_sum', n * 31 % 500000, 'b_cur', (array['USD','EUR','KZT'])[1 + n % 3], 'b_date', (current_date - n % 365)::text, 'b_note', 'Перезвонить позже, интересуется подпиской номер ' || n)
    from generate_series(1, 100000) n`;
  const process = await t.id('processes', 'assignment');
  await t.sql`insert into requests (process_id, version, title, status, starter_id, team_id, created_at, finished_at)
    select ${process}, 1, 'Поручение: покупатель ' || n, (array['done','active','failed'])[1 + n % 3], (${ids}::uuid[])[1 + n % ${ids.length}], (select team_id from users where id = (${ids}::uuid[])[1 + n % ${ids.length}]), now() - make_interval(mins => n * 5), case when n % 3 <> 1 then now() - make_interval(mins => n * 5 - 60) end
    from generate_series(1, 100000) n`;
  await t.sql`insert into tasks (request_id, step_id, kind, title, assignee_id, status, created_at, due_at, done_at, done_by)
    select id, 'as_do', 'task', title, starter_id, case when status = 'active' then 'open' else 'done' end, created_at, created_at + interval '30 min', finished_at, case when finished_at is not null then starter_id end from requests`;
  for (const x of heavy) await t.sql.unsafe(x.indexdef);
  await t.sql`analyze`;
});
after(() => t.close());

const best = async (fn: () => Promise<{ status: number; body: any }>) => {
  const times: number[] = [];
  let last: any;
  for (let i = 0; i < 3; i++) {
    const from = performance.now();
    const r = await fn();
    times.push(performance.now() - from);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    last = r.body;
  }
  return { ms: Math.round(Math.max(...times)), body: last };
};
const count = { id: 'n', name: 'Сколько', fn: 'count', field: null } as const;

test('100 000 строк: отчёт с группировкой быстрее двух секунд', async (x) => {
  const sum = { id: 's', name: 'Сумма', fn: 'sum', field: 'b_sum' } as const;
  const of = (more: Partial<ReportConfig>, source = 'base', id: string | null = base): ReportConfig => ({ ...emptyReport(source, id), period: { field: null, kind: 'all' }, ...more });
  const cases: [string, ReportConfig][] = [
    ['строки: по статусам, суммы', of({ groups: [{ field: 'b_status' }], measures: [count, sum] })],
    ['строки: по людям и месяцам, две группы', of({ view: 'pivot', groups: [{ field: '@owner' }, { field: 'b_date', step: 'month' }], measures: [sum, count] })],
    ['строки: по дням за год с прошлым годом', of({ view: 'line', groups: [{ field: 'b_date', step: 'day' }], period: { field: 'b_date', kind: 'custom', from: addDays(ourToday(), -360), to: ourToday() }, compare: 'prev', measures: [sum] })],
    ['строки: у каждой своя группа', of({ groups: [{ field: 'b_status' }], measures: [{ ...count, fn: 'share' }, { ...sum, fn: 'avg', id: 'a' }, { ...sum, fn: 'max', id: 'm' }], filter: { match: 'all', items: [{ id: '1', field: 'b_sum', op: 'gt', value: 100 }] } })],
    ['строки: воронка с историей', of({ view: 'funnel', funnel: { field: 'b_status', stages: ['a', 'b', 'c', 'd'] } })],
    ['заявки: по людям с просрочкой и временем', of({ groups: [{ field: 'starter' }], measures: [count, { id: 'l', name: 'Просрочено', fn: 'count', field: null, filter: { match: 'all', items: [{ id: '1', field: 'late', op: 'eq', value: true }] } }, { id: 'h', name: 'Часы', fn: 'avg', field: 'hours' }] }, 'requests', null)],
    ['задачи: по исполнителям', of({ groups: [{ field: 'doer' }], measures: [count, { id: 'h', name: 'Часы', fn: 'avg', field: 'hours' }] }, 'tasks', null)],
    ['задачи: по шагам и неделям', of({ groups: [{ field: 'step' }, { field: 'created', step: 'week' }], measures: [count] }, 'tasks', null)],
  ];
  for (const [name, config] of cases) {
    const { ms } = await best(() => t.admin.post('/data/reports/run', { config }));
    x.diagnostic(`${name}: ${ms} мс`);
    assert.ok(ms < 2000, `${name}: ${ms} мс`);
  }
});

test('100 000 строк и 100 000 заявок: поиск быстрее 300 мс', async (x) => {
  const cases: [string, Client, string, string, number][] = [
    ['редкое имя', t.admin, 'Клиент 77123', 'rows', 1], ['начало телефона', t.admin, '12010012', 'rows', 6], ['слово, которое есть у всех', t.admin, 'клиент', 'rows', 6],
    ['номер', t.admin, '4242', 'rows', 1], ['ничего', t.admin, 'абракадабра', 'rows', 0], ['продавец, свои строки', seller, 'Клиент 77', 'rows', 6], ['продавец, скрытое поле', seller, 'интересуется', 'rows', 0],
    ['заявка по названию', t.admin, 'покупатель 90210', 'requests', 1], ['заявки: слово у всех, свои', seller, 'покупатель', 'requests', 6], ['два слова', t.admin, 'перезвонить 99871', 'rows', 1],
  ];
  for (const [name, who, q, kind, least] of cases) {
    const { ms, body } = await best(() => who.get(`/search?q=${encodeURIComponent(q)}`));
    const found = body.find((g: { kind: string }) => g.kind === kind)?.items.length ?? 0;
    x.diagnostic(`${name}: ${ms} мс, найдено ${found}`);
    assert.ok(least ? found >= least : found === 0, `${name}: найдено ${found}`);
    assert.ok(ms < 300, `${name}: ${ms} мс`);
  }
});
