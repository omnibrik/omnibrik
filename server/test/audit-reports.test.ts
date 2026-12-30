// Подписи групп это значения строк: отчёт по текстовому полю отдаёт столбец базы, поэтому он на том же счету, что и список.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { emptyReport, type ReportConfig, type ReportResult } from '@crm/shared/report';
import type { BaseGrant } from '@crm/shared/rights';
import { NOBODY } from './guard-kit.ts';
import { testApp, type Client, type TestApp } from './helpers.ts';

let t: TestApp;
let base: string;
let n = 0;
const ok = <T = any>(r: { status: number; body: T }): T => {
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
};
async function person(rights: Partial<BaseGrant>): Promise<Client> {
  const [r] = await t.sql<{ id: string }[]>`insert into roles (name) values (${`Отчёты ${++n}`}) returning id`;
  await t.sql`insert into grants (role_id, object, object_id, rights) values (${r.id}, 'base', ${base}, ${t.sql.json({ ...NOBODY, ...rights } as never)}), (${r.id}, 'cap', 'reports', 'true')`;
  const c = await t.user({ roles: [] });
  await t.sql`insert into user_roles (user_id, role_id) values (${c.id}, ${r.id})`;
  return c;
}
const report = (groups: string[], more: Partial<ReportConfig> = {}): ReportConfig => ({ ...emptyReport('base', base), view: 'table', period: { field: null, kind: 'all' }, limit: 200, measures: [{ id: 'n', name: 'Сколько', fn: 'count', field: null }], groups: groups.map((field) => ({ field })), ...more });
const run = (c: Client, config: ReportConfig) => c.post<ReportResult>('/data/reports/run', { config });
const names = (r: ReportResult) => r.rows.filter((x) => /^Клиент/.test(x.label)).map((x) => x.label);
const counted = async (c: Client) => (await t.sql`select coalesce(sum(n), 0)::int as n from view_counts where user_id = ${c.id} and kind = 'list'`)[0].n;

before(async () => {
  t = await testApp();
  [{ id: base }] = await t.sql<{ id: string }[]>`insert into bases (name) values ('Клиенты отчёта') returning id`;
  const config = { options: [{ id: 'a', label: 'Новый' }, { id: 'b', label: 'Старый' }] };
  for (const [id, name, type, c] of [['r_name', 'Имя', 'text', {}], ['r_city', 'Город', 'text', {}], ['r_kind', 'Вид', 'list', config]] as const) await t.sql`insert into fields (id, base_id, name, type, config) values (${id}, ${base}, ${name}, ${type}, ${t.sql.json(c)})`;
  for (let i = 1; i <= 30; i++) ok(await t.admin.post(`/bases/${base}/rows`, { data: { r_name: `Клиент ${i}`, r_city: i % 2 ? 'Берген' : 'Порту', r_kind: i % 3 ? 'a' : 'b' } }));
});
after(() => t.close());

test('подписи текстового поля считаются просмотрами и останавливаются на пределе', async () => {
  const u = await person({ limits: { list: { hour: 10, day: 10 } } });
  const r = ok(await run(u, report(['r_name'])));
  assert.equal(names(r).length, 10, 'показано не больше предела');
  assert.equal(r.rest?.count, 20);
  assert.match(r.limit ?? '', /предел/);
  assert.equal(r.total[0][0].v, 30, 'итог считается по всем');
  assert.equal(await counted(u), 10);
  // Тот же отчёт ещё раз показывает то же и второй раз не считается.
  assert.deepEqual(names(ok(await run(u, report(['r_name'])))), names(r));
  // Перебрать остальных условием нельзя: ни группой, ни второй группой, ни списком.
  const rest = report(['r_name'], { filter: { match: 'all', items: names(r).map((value, i) => ({ id: `c${i}`, field: 'r_name', op: 'ne', value })) } });
  assert.equal((await run(u, rest)).status, 429);
  const across = await run(u, { ...rest, view: 'pivot', groups: [{ field: 'r_kind' }, { field: 'r_name' }] });
  assert.ok(across.status === 429 || !across.body.columns.some((c) => /^Клиент/.test(c.label)), JSON.stringify(across.body).slice(0, 400));
  assert.equal(ok(await u.post(`/bases/${base}/query`, {})).rows.length, 10);
});
test('варианты списка, числа и тот, у кого предела нет, работают как раньше', async () => {
  const [u, free] = [await person({ limits: { list: { hour: 1, day: 1 } } }), await person({})];
  const kinds = ok(await run(u, report(['r_kind'])));
  assert.deepEqual([kinds.rows.length, kinds.limit ?? null], [2, null]);
  assert.equal(await counted(u), 0, 'сами строки по ним не узнать');
  const all = ok(await run(free, report(['r_name'])));
  assert.deepEqual([names(all).length, all.limit ?? null], [30, null]);
  assert.equal(await counted(free), 30, 'без предела просмотр тоже виден тем, кто следит');
  // Город повторяется у всех: это два значения, а не тридцать строк.
  const other = await person({ limits: { list: { hour: 2, day: 2 } } });
  assert.equal(ok(await run(other, report(['r_city']))).rows.length, 2);
  assert.equal(await counted(other), 2);
});
