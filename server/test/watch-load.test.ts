// 50 000 открытых заявок: проверка читает только то, что уже пора, а экраны открываются быстро.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { emptyDef } from '@crm/shared/process';
import { testApp, type TestApp } from './helpers.ts';
import { checkCases, countSteps } from '../src/modules/watch/check.ts';
import { tellCases } from '../src/modules/watch/tell.ts';

let t: TestApp;
const ALL = 50_000;
before(async () => {
  t = await testApp();
  const kindId = await t.id('process_kinds', 'sales');
  const steps = ['a', 'b', 'c', 'd'].map((id) => ({ id, kind: 'task', who: { kind: 'starter' }, action: `делает ${id}`, form: [], due: null, late: 'remind', watchers: [] }));
  for (let i = 0; i < 10; i++) {
    const def = t.sql.json({ ...emptyDef(), steps } as never);
    const [p] = await t.sql`insert into processes (kind_id, name, draft, published, created_by) values (${kindId}, ${`Поток ${i}`}, ${def}, 1, ${t.admin.id}) returning id`;
    await t.sql`insert into process_versions (process_id, version, name, def) values (${p.id}, 1, ${`Поток ${i}`}, ${def})`;
  }
  // Каждая сотая стоит две недели, остальные пришли только что. За плечами у каждой ещё шаг.
  await t.sql`insert into requests (process_id, version, title, starter_id, state, created_at) select p.id, 1, 'Заявка ' || g, ${t.admin.id},
      jsonb_build_object('next', 5, 'visits', '{}'::jsonb, 'workers', '{}'::jsonb, 'autos', 0, 'tokens', jsonb_build_array(jsonb_build_object('id', 4, 'step', 'd', 'visit', 1, 'at', '[]'::jsonb, 'since', now(), 'wait', 'task'))), now() - interval '20 days'
    from (select id, row_number() over () - 1 as n from processes where name like 'Поток %') p join generate_series(1, ${ALL}) g on g % 10 = p.n`;
  await t.sql`insert into request_stays (process_id, request_id, token, step_id, visit, wait, came_at, from_at) select process_id, id, 4, 'd', 1, 'task', x.at, x.at from requests r cross join lateral (select case when r.no % 100 = 0 then now() - interval '14 days' else now() end as at) x`;
  await t.sql`insert into request_stays (process_id, request_id, token, step_id, visit, wait, came_at, from_at, left_at) select process_id, id, s.n, s.step, 1, 'task', x.at, x.at, x.at + interval '3 hours' from requests r cross join (values (1, 'a')) as s(n, step) cross join lateral (select now() - make_interval(hours => (r.no % 700)::int + 4) as at) x`;
  await t.sql`insert into tasks (request_id, step_id, visit, kind, title, assignee_id) select id, 'd', 1, 'task', 'Делает d', ${t.admin.id} from requests where no % 20 = 0`;
  await t.sql`vacuum analyze requests`;
  await t.sql`vacuum analyze request_stays`;
  await t.sql`vacuum analyze tasks`;
});
after(() => t.close());

/** Сколько строк таблицы прочитано с начала. Соединения отдают свой счёт с задержкой до секунды. */
async function reads(): Promise<Record<string, number>> {
  await sleep(1200);
  await Promise.all(Array.from({ length: 12 }, () => t.sql`select pg_stat_force_next_flush(), pg_sleep(0.05)`));
  return Object.fromEntries((await t.sql<{ name: string; n: number }[]>`select relname as name, coalesce(seq_tup_read, 0) + coalesce(idx_tup_fetch, 0) as n from pg_stat_user_tables where relname in ('requests', 'request_stays')`).map((x) => [x.name, Number(x.n)]));
}
const timed = async (fn: () => Promise<unknown>) => { const at = performance.now(); await fn(); return Math.round(performance.now() - at); };

test('проверка поднимает застрявшие и не читает остальные заявки', async (c) => {
  await countSteps(t.sql);
  const start = await reads();
  const first = await timed(() => checkCases(t.sql));
  assert.equal((await t.sql`select 1 from watch_cases where kind = 'slow'`).length, ALL / 100);
  const middle = await reads();
  assert.ok(middle.requests - start.requests < 5_000, `заявок прочитано ${middle.requests - start.requests}`);
  assert.ok(middle.request_stays - start.request_stays < 10_000, `стоянок прочитано ${middle.request_stays - start.request_stays}`);
  await tellCases(t.sql);
  const before = await reads();
  const second = await timed(() => checkCases(t.sql));
  const end = await reads();
  assert.ok(end.requests - before.requests < 100 && end.request_stays - before.request_stays < 500, `повторная проверка: ${end.requests - before.requests} и ${end.request_stays - before.request_stays}`);
  c.diagnostic(`первая проверка ${first} мс, прочитано заявок ${middle.requests - start.requests} и стоянок ${middle.request_stays - start.request_stays}; повторная ${second} мс, ${end.requests - before.requests} и ${end.request_stays - before.request_stays}`);
});

test('экраны на том же объёме', async (c) => {
  for (const url of ['/watch/processes', '/watch/requests', '/watch/requests?why=slow&offset=300', '/watch/people']) {
    assert.equal((await t.admin.get(url)).status, 200);
    const ms = await timed(() => t.admin.get(url));
    c.diagnostic(`${url}: ${ms} мс`);
    assert.ok(ms < 1500, `${url}: ${ms} мс`);
  }
  c.diagnostic(`пересчёт обычного времени: ${await timed(() => countSteps(t.sql))} мс`);
});
