// Отчёты: права смотрящего, валюты, периоды, воронка, записи за числом, выгрузка и рассылка.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { addDays } from '@crm/shared/report';
import { ourToday } from '@crm/shared/zone';
import ExcelJS from 'exceljs';
import { emptyReport, type ReportConfig, type ReportResult } from '@crm/shared/report';
import { refreshLang } from '../src/core/lang.ts';
import { runTicks } from '../src/core/events.ts';
import { ratesChanged } from '../src/core/rates.ts';
import { testApp, type Client, type TestApp } from './helpers.ts';

let t: TestApp;
/** База со своими полями и строками двух команд. */
let deals: string;
let one: Client;
let two: Client;
let lead: Client;
let boss: Client;
const ok = <T extends { status: number; body: any }>(r: T): any => {
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
};
const day = (n: number) => addDays(ourToday(), n);
const report = (of: string | null, more: Partial<ReportConfig> = {}, source = 'base'): ReportConfig => ({ ...emptyReport(source, of), period: { field: null, kind: 'all' }, ...more });
const count = { id: 'n', name: 'Сколько', fn: 'count', field: null } as const;
const sum = { id: 's', name: 'Сумма', fn: 'sum', field: 'd_sum' } as const;
const grant = async (role: string, object: string, objectId: string, rights: object | null) => ok(await t.admin.put('/grants', { roleId: await t.id('roles', role), object, objectId, rights }));
const view = { view: 'none', create: false, edit: 'none', remove: 'none', import: false, export: false, hidden: [], readonly: [] };
const save = async (config: ReportConfig, roles: string[] = [], name = 'Отчёт') => {
  const { id } = ok(await t.admin.post('/reports', { name, config }));
  for (const r of roles) await grant(r, 'report', id, { view: true });
  return id as string;
};
const run = async (c: Client, id: string, body: object = {}): Promise<ReportResult> => ok(await c.post(`/data/reports/${id}/run`, body));
const look = (r: ReportResult) => Object.fromEntries(r.rows.map((x) => [x.label, x.cells.map((c) => (!c.length ? null : c[0].c ? c.map((a) => `${a.v} ${a.c}`).join(' + ') : c[0].v))]));

before(async () => {
  t = await testApp();
  await t.sql`insert into settings (key, value) values ('currency', '"USD"')`;
  await t.sql`insert into settings (key, value) values ('workdays', ${t.sql.json({ timezone: 'UTC' })})`;
  // Пояс записан мимо программы: без этого «сегодня» здесь считалось бы по часам компьютера, и ночью дни разошлись бы.
  await refreshLang(t.sql);
  const [{ id: set }] = await t.sql`select id from rate_sets where key = 'main'`;
  await t.sql`insert into rates (set_id, code, rate, at) values (${set}, 'EUR', 2, now() - interval '1 day')`;
  await t.sql.begin((tx) => ratesChanged(tx));
  await t.settle();
  deals = ok(await t.admin.post('/bases', { name: 'Сделки' })).id;
  await t.sql`update fields set required = false where base_id = ${deals}`;
  const field = (id: string, name: string, type: string, config: object, position: number) => t.sql`insert into fields (id, base_id, name, type, config, position) values (${id}, ${deals}, ${name}, ${type}, ${t.sql.json(config as never)}, ${position})`;
  await field('d_stage', 'Этап', 'list', { options: [{ id: 'new', label: 'Новая' }, { id: 'talk', label: 'Переговоры' }, { id: 'won', label: 'Продана' }] }, 1);
  await field('d_sum', 'Сумма', 'money', { currencyField: 'd_cur' }, 2);
  await field('d_cur', 'Валюта', 'currency', {}, 3);
  await field('d_day', 'День', 'date', {}, 4);
  await field('d_secret', 'Секрет', 'text', {}, 5);
  [one, two] = [await t.user({ roles: ['sales'], team: 'Команда 1', name: 'Анна' }), await t.user({ roles: ['sales'], team: 'Команда 2', name: 'Борис' })];
  lead = await t.user({ roles: ['lead'], team: 'Команда 1', name: 'Вера' });
  boss = await t.user({ roles: ['findir'], name: 'Глеб' });
  await grant('sales', 'base', deals, { ...view, view: 'own', create: true, edit: 'own', hidden: ['d_secret'] });
  await grant('lead', 'base', deals, { ...view, view: 'team' });
  const add = async (c: Client, data: object) => ok(await c.post(`/bases/${deals}/rows`, { data })).row.id as string;
  await add(one, { d_stage: 'new', d_sum: 10_000, d_cur: 'USD', d_day: day(0) });
  const row = await add(one, { d_stage: 'new', d_sum: 5_000, d_cur: 'EUR', d_day: day(0) });
  await add(two, { d_stage: 'won', d_sum: 70_000, d_cur: 'USD', d_day: day(-40) });
  await add(two, { d_stage: 'talk', d_sum: 1_000, d_cur: 'KZT', d_day: day(-40) });
  await t.sql`update rows set data = data || '{"d_secret":"тайна"}' where base_id = ${deals}`;
  // Сделка дошла до продажи и вернулась в начало.
  for (const d_stage of ['won', 'new']) ok(await one.patch(`/rows/${row}`, { data: { d_stage }, version: (await t.sql`select version from rows where id = ${row}`)[0].version }));
});
after(() => t.close());

test('два человека видят в одном отчёте разные числа, а закрытый отчёт не открывается', async () => {
  const id = await save(report(deals, { groups: [{ field: '@owner' }], measures: [count, sum] }), ['sales', 'lead']);
  assert.deepEqual(look(await run(one, id)), { Анна: [2, '20000 USD'] });
  assert.deepEqual(look(await run(two, id)), { Борис: [2, '70000 USD'] });
  assert.deepEqual(look(await run(lead, id)), { Анна: [2, '20000 USD'] });
  const all = await run(t.admin, id);
  assert.deepEqual(look(all), { Борис: [2, '70000 USD'], Анна: [2, '20000 USD'] });
  assert.deepEqual(all.missing, { count: 1, codes: ['KZT'] }, 'отчёт говорит, что тенге не вошли');
  assert.deepEqual([all.rates?.to, all.rates?.list.map((x) => [x.from, x.rate])], ['USD', [['EUR', 2]]]);
  assert.deepEqual([(await run(one, id)).partial, all.partial], [true, false], 'неполный отчёт сам говорит, что он неполный');

  const stranger = await t.user({ roles: ['junior'] });
  assert.equal((await stranger.post(`/data/reports/${id}/run`)).status, 404);
  assert.equal((await stranger.get(`/reports/${id}`)).status, 404);
  assert.deepEqual(ok(await stranger.get('/reports')), []);
  // Отчёт открыт, а база нет: данных он не раскрывает.
  await grant('junior', 'report', id, { view: true });
  assert.equal((await stranger.post(`/data/reports/${id}/run`)).status, 403);
  assert.deepEqual(ok(await stranger.get('/reports')), []);
  assert.equal(ok(await one.get(`/reports/${id}`)).config, null, 'описание отчёта видит только тот, кто его меняет');
  assert.equal((await one.post('/data/reports/run', { config: report(deals) })).status, 403);
});

test('скрытое поле нельзя ни сгруппировать, ни посчитать, ни использовать в условии', async () => {
  const filter = (field: string) => ({ match: 'all' as const, items: [{ id: '1', field, op: 'eq' as const, value: 'тайна' }] });
  const bad = [
    report(deals, { groups: [{ field: 'd_secret' }] }), report(deals, { filter: filter('d_secret') }), report(deals, { measures: [{ ...count, filter: filter('d_secret') }] }),
    report(deals, { groups: [{ field: 'd_stage' }, { field: 'd_secret' }], view: 'pivot' }),
  ];
  for (const c of bad) {
    const id = await save(c, ['sales']);
    for (const path of ['run', 'rows', 'export']) assert.equal((await one.post(`/data/reports/${id}/${path}`, {})).status, 403, path);
    ok(await t.admin.post(`/data/reports/${id}/run`, {}));
  }
  // Один показатель закрыт, остальные считаются.
  const id = await save(report(deals, { measures: [count, { ...count, id: 'x', name: 'С тайной', filter: filter('d_secret') }], view: 'number' }), ['sales']);
  const r = await run(one, id);
  assert.deepEqual([r.hidden, r.measures.map((m) => m.id)], [1, ['n']]);
  // Право собирать отчёты прав на данные не добавляет.
  assert.equal((await t.admin.post('/data/reports/run', { config: report(deals, { groups: [{ field: 'd_nope' }] }) })).status, 400);
});

test('валюты: каждая отдельно, в одной и по курсу на день операции', async () => {
  const id = await save(report(deals, { currency: null, groups: [{ field: 'd_stage' }], measures: [sum, { ...sum, id: 'a', name: 'Средняя', fn: 'avg' }, { ...sum, id: 'm', name: 'Больше всего', fn: 'max' }], sort: 'name' }));
  const apart = await run(t.admin, id);
  assert.deepEqual(look(apart), { Новая: ['5000 EUR + 10000 USD', '5000 EUR + 10000 USD', '5000 EUR + 10000 USD'], Переговоры: ['1000 KZT', '1000 KZT', '1000 KZT'], Продана: ['70000 USD', '70000 USD', '70000 USD'] });
  assert.equal(apart.rates, null);
  const joined = ok(await t.admin.post('/data/reports/run', { config: report(deals, { currency: 'EUR', groups: [{ field: 'd_stage' }], measures: [sum, { ...sum, id: 'a', name: 'Средняя', fn: 'avg' }], sort: 'name' }) }));
  assert.deepEqual(look(joined), { Новая: ['10000 EUR', '5000 EUR'], Переговоры: [null, null], Продана: ['35000 EUR', '35000 EUR'] });

  const [account, category] = [await t.id('accounts', 'Основной').catch(() => null), await t.id('categories', 'sales')];
  const [{ id: acc }] = account ? [{ id: account }] : await t.sql`insert into accounts (name, currency) values ('Касса', 'EUR') returning id`;
  await t.sql`insert into operations (date, kind, amount, account_id, category_id, main_amount, created_by) values (${day(0)}, 'income', 1000, ${acc}, ${category}, 1500, ${t.admin.id}), (${day(0)}, 'expense', 400, ${acc}, null, 600, ${t.admin.id})`;
  const money = report(null, { groups: [{ field: 'type' }], measures: [{ id: 's', name: 'Сумма', fn: 'sum', field: 'amount' }, { id: 'f', name: 'Итого', fn: 'sum', field: 'flow' }], sort: 'name' }, 'operations');
  const r = ok(await boss.post('/data/reports/run', { config: money }));
  assert.deepEqual(look(r), { Доход: ['1500 USD', '1500 USD'], Расход: ['600 USD', '-600 USD'] });
  assert.deepEqual([r.rates.fixed, r.total[1]], [true, [{ c: 'USD', v: 900 }]]);
  assert.equal((await one.post(`/data/reports/${await save(money, ['sales'])}/run`)).status, 403);
});

test('даты: пустые дни, прошлый период, записи за числом', async () => {
  const id = await save(report(deals, { period: { field: 'd_day', kind: 'days30' }, compare: 'prev', view: 'line', groups: [{ field: 'd_day', step: 'day' }], measures: [count] }));
  const r = await run(t.admin, id);
  assert.equal(r.rows.length, 30);
  assert.deepEqual([r.rows.at(-1)!.cells[0][0].v, r.rows[0].cells[0][0].v], [2, 0]);
  assert.deepEqual([r.total[0][0].v, r.prevTotal![0][0].v], [2, 2]);
  assert.equal(r.rows[19].prev![0][0].v, 2, 'сорок дней назад это двадцатый день прошлых тридцати');
  const got = ok(await t.admin.post(`/data/reports/${id}/rows`, { keys: [day(0)] }));
  assert.deepEqual([got.total, got.items.length, got.items[0].link.startsWith(`/bases/${deals}?row=`)], [2, 2, true]);
  assert.equal(ok(await t.admin.post(`/data/reports/${id}/rows`, { keys: [day(-1)] })).total, 0);
  assert.equal((await run(t.admin, id, { period: { kind: 'custom', from: day(-41), to: day(-39) } })).total[0][0].v, 2);
  assert.equal((await t.admin.post(`/data/reports/${id}/run`, { period: { kind: 'custom', from: day(0), to: day(-3) } })).status, 400);
  // Месяц с шагом в месяц: одна точка, а не тридцать.
  assert.equal(ok(await t.admin.post('/data/reports/run', { config: report(deals, { period: { field: null, kind: 'month' }, view: 'line', groups: [{ field: '@created', step: 'month' }] }) })).rows.length, 1);
});

test('воронка помнит пройденные этапы, сводная складывает обе стороны', async () => {
  const id = await save(report(deals, { view: 'funnel', funnel: { field: 'd_stage', stages: ['new', 'talk', 'won'] } }));
  const { funnel } = await run(t.admin, id);
  assert.deepEqual(funnel!.map((s) => [s.label, s.count, s.now]), [['Новая', 4, 2], ['Переговоры', 3, 1], ['Продана', 2, 1]]);
  assert.equal(ok(await t.admin.post(`/data/reports/${id}/rows`, { stage: 'won' })).total, 2);

  const pivot = ok(await t.admin.post('/data/reports/run', { config: report(deals, { view: 'pivot', groups: [{ field: '@owner' }, { field: 'd_stage' }], measures: [count] }) })) as ReportResult;
  assert.deepEqual(pivot.columns.map((c) => [c.label, c.cells[0][0].v]), [['Новая', 2], ['Переговоры', 1], ['Продана', 1]]);
  const boris = pivot.rows.find((r) => r.label === 'Борис')!;
  assert.deepEqual(Object.values(boris.parts!).map((c) => c[0][0].v), [1, 1]);
});

test('сравнение людей: место, цель, доля выполнения и чужие имена', async () => {
  const goal = { measure: 's', per: 'month' as const, plan: [{ key: '*', from: '2020-01-01', value: 500 }, { key: two.id, from: '2020-01-01', value: 1000 }] };
  const config = report(deals, { view: 'rating', period: { field: null, kind: 'month' }, compare: 'prev', groups: [{ field: '@owner' }], measures: [sum, count], goal });
  const id = await save(config, ['sales', 'lead']);
  const all = await run(t.admin, id);
  assert.deepEqual(all.rows.map((r) => [r.label, r.place, r.goal]), [['Борис', 1, 100_000], ['Анна', 2, 50_000]]);
  const mine = await run(one, id);
  assert.deepEqual(mine.rows.map((r) => [r.label, r.place, r.goal]), [['Анна', null, 50_000]], 'одному сравниваться не с кем, чужих имён нет');
  // Цель есть, а сделок в периоде нет: человек всё равно в списке, но только для тех, кому он виден.
  const old = { period: { kind: 'custom', from: '2024-01-01', to: '2024-01-31' } };
  assert.deepEqual((await run(t.admin, id, old)).rows.map((r) => [r.label, r.cells[1][0].v, r.goal]), [['Борис', 0, 100_000]]);
  assert.deepEqual((await run(one, id, old)).rows, []);
});

test('заявки: чужая команда видна только тем, кому разрешено, скрытые шаги не раскрываются', async () => {
  const process = await t.id('processes', 'assignment');
  const make = async (c: Client, who: string) => ok(await c.post(`/processes/${process}/start`, { data: { as_what: 'Проверить', as_who: who } }));
  await make(one, one.id);
  await make(two, two.id);
  await t.settle();
  const config = report(null, { view: 'rating', groups: [{ field: 'team' }], measures: [count] }, 'requests');
  const id = await save(config, ['sales', 'lead', 'findir']);
  assert.deepEqual(look(await run(boss, id)), { 'Команда 1': [1], 'Команда 2': [1] });
  assert.deepEqual(look(await run(lead, id)), { 'Команда 1': [1] });
  const tasks = await save(report(null, { groups: [{ field: 'step' }], measures: [count, { id: 'h', name: 'Часы', fn: 'avg', field: 'hours' }] }, 'tasks'), ['findir']);
  assert.equal(Object.keys(look(await run(boss, tasks))).length >= 1, true);
  const steps = ok(await boss.get(`/reports/source?source=requests&of=${process}`));
  assert.ok(steps.stages[0].list.length > 1 && steps.fields.some((f: { id: string }) => f.id === 'data.as_what'));
});

test('выгрузка: та же таблица в Excel, запись в журнале, без права на выгрузку базы файла нет', async () => {
  const id = await save(report(deals, { currency: null, groups: [{ field: 'd_stage' }], measures: [count, sum], sort: 'name' }), ['sales']);
  assert.equal((await one.post(`/data/reports/${id}/export`, {})).status, 403);
  const x = await t.app.inject({ method: 'POST', url: `/api/data/reports/${id}/export`, headers: { cookie: t.admin.cookie, 'x-crm': '1' }, payload: {} });
  assert.equal(x.statusCode, 200);
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(x.rawPayload as never);
  const list: unknown[][] = [];
  book.worksheets[0].eachRow((r) => void list.push((r.values as unknown[]).slice(1)));
  assert.deepEqual(list[0], ['Этап', 'Сколько', 'Сумма, EUR', 'Сумма, KZT', 'Сумма, USD']);
  assert.deepEqual(list[1], ['Новая', 2, 50, , 100].map((v) => v ?? undefined));
  assert.equal((await t.sql`select count(*) as n from audit_log where action = 'export' and entity = 'report'`)[0].n, 1);
});

test('рассылка приходит один раз и только тем, кому отчёт открыт', async () => {
  const id = await save(report(deals), ['sales'], 'Утренний');
  const roles = await Promise.all(['sales', 'junior'].map((r) => t.id('roles', r)));
  ok(await t.admin.put(`/reports/${id}/schedule`, { schedule: { every: 'day', day: 1, time: '09:00', roleIds: roles } }));
  assert.deepEqual(ok(await t.admin.get(`/reports/${id}`)).blind, [roles[1]], 'джуны отчёт не видят, об этом сказано');
  await t.sql`update reports set next_at = now() - interval '3 days' where id = ${id}`;
  // Два сервера проверяют расписание одновременно.
  await Promise.all([runTicks(t.sql), runTicks(t.sql), runTicks(t.sql)]);
  await runTicks(t.sql);
  const sent = await t.sql`select user_id, link, kind from notifications where kind = 'report'`;
  assert.deepEqual(sent.map((n) => n.user_id).sort(), [one.id, two.id].sort());
  assert.deepEqual([sent[0].link, sent[0].kind], [`/reports/${id}`, 'report']);
  assert.ok((await t.sql`select next_at > now() as later from reports where id = ${id}`)[0].later);
  ok(await t.admin.del(`/reports/${id}`));
  assert.equal((await t.sql`select next_at from reports where id = ${id}`)[0].next_at, null);
});
