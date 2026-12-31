// Приёмка, пункт 30. Склад, подписки и рассылка ставятся на работающую систему из готовых решений. В них нет ни строки кода: конструктор открывает и публикует их сам.
// Последние штуки одновременно продают много людей: остаток не уходит в минус и сходится с числом продаж. Полный ход каждого решения: bricks-templates.test.ts.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { Plan } from '@crm/shared/config/doc';
import type { ProcessDef, Step } from '@crm/shared/process';
import { kindGroups } from '@crm/shared/steps';
import { finished, ok, start, testApp, turn, type Client, type TestApp } from './bricks-kit.ts';
import { makeKey } from './api-kit.ts';

let t: TestApp;
before(async () => {
  t = await testApp();
});
after(() => t.close());

const inside = (steps: Step[]): Step[] => steps.flatMap((s) => [s, ...('branches' in s ? (s.branches ?? []).flatMap((b) => inside(b.steps)) : [])]);
const add = async (base: string, data: object): Promise<string> => (await ok(t.admin.post(`/bases/${await t.id('bases', base)}/rows`, { data }))).row.id;

test('три готовых решения ложатся на работающую систему, ничего в ней не меняя, и целиком собраны из шагов конструктора', async () => {
  const count = async () => (await t.sql`select (select count(*) from grants) as grants, (select count(*) from roles) as roles, (select count(*) from bases) as bases, (select count(*) from processes) as processes`)[0];
  const was = await count();
  const own = JSON.stringify(await t.sql`select id, name, draft from processes order by id`);
  for (const templateId of ['stock', 'subscriptions', 'newsletter']) {
    const body = { templateId, publish: true };
    const plan = await ok<Plan>(t.admin.post('/config/plan', body));
    assert.deepEqual(plan.problems, [], templateId);
    await ok(t.admin.post('/config/apply', { ...body, stamp: plan.stamp }));
    await turn(t);
  }
  const now = await count();
  assert.ok(now.bases >= was.bases + 4 && now.processes >= was.processes + 4, JSON.stringify(now));
  assert.equal(JSON.stringify(await t.sql`select id, name, draft from processes where id = any(${JSON.parse(own).map((p: { id: string }) => p.id)}::uuid[]) order by id`), own, 'прежние процессы не тронуты');

  // Каталог конструктора без «Кода»: каждый шаг решений взят отсюда.
  const usual = new Set<string>(kindGroups(true).flatMap((g) => g.kinds.map((x) => x.kind)).filter((kind) => kind !== 'code'));
  for (const key of ['stock_arrival', 'stock_sale', 'stock_check', 'renewal', 'newsletter']) {
    const id = await t.id('processes', key);
    const p = await ok(t.admin.get(`/processes/${id}`));
    const def = p.def as ProcessDef;
    const kinds = inside(def.steps).map((s) => s.kind);
    assert.ok(kinds.length > 1, key);
    assert.deepEqual(kinds.filter((x) => !usual.has(x)), [], `${key}: шаги не из каталога`);
    assert.ok(!/"kind":"code"|acme|"module"/.test(JSON.stringify(def)), key);
    // Конструктор открывает его, сохраняет и публикует без замечаний.
    const { rev } = await ok(t.admin.put(`/processes/${id}/draft`, { rev: p.rev, def: { ...def, title: `${def.title} ` } }));
    await ok(t.admin.post(`/processes/${id}/publish`, { rev }));
  }
  await turn(t);
});

test('пятьдесят продаж разом при остатке 60: сотрудники, программа по ключу и приход идут вместе, минуса нет ни на миг', { timeout: 120_000 }, async () => {
  const lamp = await add('stock_goods', { gd_name: 'Лампа', gd_price: '15', gd_min: 5 });
  const [arrival, sale] = [await t.id('processes', 'stock_arrival'), await t.id('processes', 'stock_sale')];
  await finished(t, await start(t.admin, arrival, { data: { in_goods: [lamp], in_count: 60 } }));
  const left = async () => Number((await t.sql`select data ->> 'gd_left' as n from rows where id = ${lamp}`)[0].n);
  assert.equal(await left(), 60);
  // Самое низкое значение остатка за всё время записывает сама база, а не проверка между запросами.
  await t.sql`create table low (n numeric)`;
  await t.sql.unsafe(`create function note_low() returns trigger language plpgsql as $$ begin if new.data ? 'gd_left' then insert into low values ((new.data ->> 'gd_left')::numeric); end if; return new; end $$; create trigger note_low after update on rows for each row execute function note_low();`);

  const sellers: Client[] = [t.admin, ...(await Promise.all(Array.from({ length: 4 }, () => t.user({ roles: ['admin'] }))))];
  const key = await makeKey(t, t.admin, { scopes: { processes: { '*': 'write' }, bases: { '*': 'read' } } });
  const sell = async (i: number): Promise<string> => {
    const data = { sa_goods: [lamp], sa_count: 1 + (i % 3), sa_way: 'here' };
    if (i % 5) return start(sellers[i % 5], sale, { data });
    const rest = await formOf(sale);
    return (await key.ok('requests.start', { process: sale, fields: { [rest.goods]: 'Лампа', [rest.count]: data.sa_count, [rest.way]: rest.here } })).id;
  };
  const ids = await Promise.all([...Array.from({ length: 50 }, (_, i) => sell(i)), start(t.admin, arrival, { data: { in_goods: [lamp], in_count: 3 } })]);
  for (const id of ids) await finished(t, id);
  const done = await t.sql<{ n: number; status: string }[]>`select (data ->> 'sa_count')::int as n, status from requests where process_id = ${sale}`;
  assert.equal(done.length, 50);
  const sold = done.filter((r) => r.status === 'done').reduce((s, r) => s + r.n, 0);
  const now = await left();
  assert.equal(now, 63 - sold, `продано ${sold}, осталось ${now}`);
  assert.ok(now >= 0 && now < 3, `осталось ${now}: продали всё, что могли`);
  assert.ok(done.some((r) => r.status === 'failed'), 'кому-то не хватило');
  const [{ low, n }] = await t.sql<{ low: number; n: number }[]>`select min(n)::float as low, count(*)::int as n from low`;
  assert.ok(low >= 0 && n >= 20, `самый низкий остаток ${low}, записей ${n}`);
  // Доход записан ровно за проданное.
  const [{ sum }] = await t.sql<{ sum: number }[]>`select coalesce(sum(o.amount), 0)::int as sum from operations o join requests r on r.id = o.request_id where r.process_id = ${sale} and o.kind = 'income'`;
  assert.equal(sum, sold * 1500);
});

/** Названия полей формы: программа по ключу пишет их словами, как видит человек. */
async function formOf(id: string): Promise<Record<string, string>> {
  const { def } = await ok(t.admin.get(`/processes/${id}`));
  const by = (key: string) => def.form.find((f: { id: string }) => f.id === key);
  return { goods: by('sa_goods').name, count: by('sa_count').name, way: by('sa_way').name, here: by('sa_way').options.find((o: { id: string }) => o.id === 'here').label };
}
