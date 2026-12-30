// Рост: сроки хранения, предупреждения, общие замки, чтение списков и то, что не должно замедляться вместе с настройкой.
import assert from 'node:assert/strict';
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { SERVER_DEFAULT, type ServerRules, type ServerRulesView, type ServerState } from '@crm/shared/health';
import type { TaskStep } from '@crm/shared/process';
import { makeBase, ok, publish, testApp, type TestApp } from './bricks-kit.ts';
import { config } from '../src/config.ts';
import { loadUser } from '../src/core/access.ts';
import { ifFree, hold, inTurn, tooOften } from '../src/core/bus.ts';
import { drain, emit, runOne } from '../src/core/events.ts';
import { listedSql, seesSql } from '../src/modules/engine/read.ts';
import { problemsOf, serverState, tellProblems } from '../src/modules/health/state.ts';
import { sweepOld, sweepTime } from '../src/modules/health/sweep.ts';

let t: TestApp;
let dir: string;
const own = config.dataDir;
before(async () => {
  dir = config.dataDir = mkdtempSync(resolve(import.meta.dirname, '.files-'));
  t = await testApp();
});
after(async () => {
  await t.close();
  config.dataDir = own;
  rmSync(dir, { recursive: true, force: true });
});

const task = (id: string, o: Partial<TaskStep> = {}): TaskStep => ({ id, kind: 'task', who: { kind: 'starter' }, action: 'делает работу', form: [], due: null, late: 'remind', watchers: [], ...o });
/** Какие запросы ушли в базу, пока шла работа. */
async function queries(work: () => Promise<unknown>): Promise<string[]> {
  const list: string[] = [];
  const options = (t.sql as unknown as { options: { debug: unknown } }).options;
  options.debug = (_id: number, text: string) => list.push(text);
  await work().finally(() => (options.debug = false));
  return list;
}
const rules = (p: { keep?: Partial<ServerRules['keep']>; warn?: Partial<ServerRules['warn']>; sweep?: Partial<ServerRules['sweep']> }) => ({
  keep: { ...SERVER_DEFAULT.keep, ...p.keep }, warn: { ...SERVER_DEFAULT.warn, ...p.warn }, sweep: { ...SERVER_DEFAULT.sweep, ...p.sweep },
});

test('показ таблицы, новая строка и запуск заявки не сравнивают настройку', async () => {
  const base = await makeBase(t, { Имя: { type: 'text' } } as never);
  const p = await publish(t, { title: 'Дело', steps: [task('x')] });
  const [before] = await t.sql`select (select count(*)::int from config_keys) as keys, (select count(*)::int from config_history) as history`;
  const seen = await queries(async () => {
    await ok(t.admin.post(`/bases/${base.id}/query`, { limit: 50 }));
    await base.add({ Имя: 'Анна' } as never);
    await ok(t.admin.post(`/processes/${p}/start`, { data: {} }));
  });
  assert.ok(seen.length > 5, 'запросы записались');
  assert.deepEqual(seen.filter((q) => /config_keys|config_history/.test(q)), []);
  // Запуск читает один свой процесс, а не все подряд.
  assert.deepEqual(seen.filter((q) => /\bfrom processes\b/.test(q) && !/\bwhere\b/.test(q)), []);
  const [after] = await t.sql`select (select count(*)::int from config_keys) as keys, (select count(*)::int from config_history) as history`;
  assert.deepEqual(after, before);

  // А правка настройки сравнивается по-прежнему.
  await ok(t.admin.post(`/bases/${base.id}/fields`, { name: 'Телефон', type: 'phone' }));
  assert.equal((await t.sql`select count(*)::int as n from config_history`)[0].n > before.history, true);
});

test('сорок запусков процесса без короткого имени проходят все', async () => {
  const p = await publish(t, { title: 'Разом', steps: [task('x')] });
  await t.sql`delete from config_keys where object_id = ${p}`;
  const people = await Promise.all(Array.from({ length: 4 }, () => t.user({ roles: ['admin'] })));
  const all = await Promise.all(Array.from({ length: 40 }, (_, i) => people[i % 4].post(`/processes/${p}/start`, { data: {} })));
  assert.deepEqual([...new Set(all.map((r) => r.status))], [200], JSON.stringify(all.find((r) => r.status !== 200)?.body));
  assert.equal(new Set(all.map((r) => r.body.requestId)).size, 40);
});

test('список заявок показывает каждой роли то же, что открывает карточка', async () => {
  const roles = (await t.sql<{ id: string; key: string }[]>`select id, key from roles where key is not null order by position`);
  const teams = (await t.sql<{ name: string }[]>`select name from teams where archived_at is null order by created_at limit 2`).map((x) => x.name);
  const people = await Promise.all(roles.flatMap((r) => teams.map((team) => t.user({ roles: [r.key], team }))));
  const watcher = roles.find((r) => r.key === 'hr')!;
  const list = [
    await publish(t, { title: 'Своё', steps: [task('x')] }),
    await publish(t, { title: 'Коллеге', steps: [task('x', { who: { kind: 'user', userId: people[3].id } })] }),
    await publish(t, { title: 'Роли', steps: [task('x', { who: { kind: 'role', roleId: roles.find((r) => r.key === 'tester')!.id, team: 'any' } })] }),
    await publish(t, { title: 'С наблюдателем', steps: [task('x', { watchers: [watcher.id] })] }),
  ];
  await t.sql`insert into grants (role_id, object, object_id, rights) select r.id, 'process', p::uuid, ${t.sql.json({ start: true })} from roles r cross join unnest(${list}::text[]) p on conflict (role_id, object, object_id) do update set rights = grants.rights || excluded.rights`;
  await Promise.all(people.flatMap((u, i) => [u.post(`/processes/${list[i % 4]}/start`, { data: {} }), u.post(`/processes/${list[(i + 1) % 4]}/start`, { data: {} })]));
  await t.settle();
  const [{ n: total }] = await t.sql<{ n: number }[]>`select count(*)::int as n from requests`;
  const sizes = new Set<number>();
  for (const { id } of [...people, t.admin]) {
    const u = (await loadUser(t.sql, id))!;
    const ids = async (where: Awaited<ReturnType<typeof seesSql>>['where']) => (await t.sql<{ id: string }[]>`select r.id from requests r join processes p on p.id = r.process_id where ${where} order by r.id`).map((r) => r.id);
    const card = await ids((await seesSql(t.sql, u)).where);
    assert.deepEqual(await ids((await listedSql(t.sql, u)).where), card, `роли: ${u.roleIds.map((x) => roles.find((r) => r.id === x)?.key).join()}`);
    sizes.add(card.length);
  }
  assert.ok(total > 10 && sizes.size > 2 && Math.min(...sizes) < total, `всего ${total}, видно ${[...sizes].join()}`);
});

test('массовая правка: значения в связанной базе верны, а считаются они один раз', async () => {
  const clients = await makeBase(t, { Имя: { type: 'text' } } as never);
  const orders = await makeBase(t, { Сумма: { type: 'number' }, Клиент: { type: 'link', linkBaseId: clients.id } } as never) as { id: string; f: Record<string, string> };
  const total = (await ok(t.admin.post(`/bases/${clients.id}/fields`, { name: 'Итого', type: 'rollup', from: orders.id, via: orders.f.Клиент, op: 'sum', of: orders.f.Сумма }))).id;
  const people = (await t.sql<{ id: string }[]>`insert into rows (base_id, no, data) select ${clients.id}, i, '{}' from generate_series(1, 100) i returning id`).map((r) => r.id);
  // Первые двести заказов у одного клиента, остальные у ста разных.
  const ids = (await t.sql<{ id: string }[]>`insert into rows (base_id, no, data) select ${orders.id}, i, jsonb_build_object(${orders.f.Сумма}::text, 1, ${orders.f.Клиент}::text, jsonb_build_array((${people}::text[])[case when i <= 200 then 1 else i - 200 end])) from generate_series(1, 300) i returning id`).map((r) => r.id);
  await drain(t.sql, 5000);
  await ok(t.admin.post(`/bases/${orders.id}/bulk`, { ids, action: 'edit', data: { [orders.f.Сумма]: 5 } }));
  await t.sql`delete from outbox where kind <> 'rollup' and done_at is null`;
  let runs = 0;
  while (await runOne(t.sql)) runs++;
  assert.ok(runs <= 3, `пересчётов ${runs} на 300 правок`);
  const sums = await t.sql<{ id: string; n: number }[]>`select id, (data ->> ${total})::int as n from rows where base_id = ${clients.id}`;
  assert.deepEqual([sums.length, new Set(sums.map((x) => `${x.id === people[0]} ${x.n}`))], [100, new Set(['true 1005', 'false 5'])]);
});

test('старое убирается по срокам, свежее и незаконченное остаётся', async () => {
  const u = await t.user({ roles: ['junior'] });
  const p = await publish(t, { title: 'Черновик', steps: [task('x')] });
  await t.sql`insert into outbox (kind, payload, done_at, attempts, error) values ('old', '{}', now() - interval '8 days', 0, null), ('fresh', '{}', now() - interval '6 days', 0, null), ('broken', '{}', now() - interval '8 days', 8, 'сбой'), ('later', '{}', null, 0, null)`;
  await t.sql`update outbox set run_at = now() + interval '30 days' where kind = 'later'`;
  await t.sql`insert into notifications (user_id, text, created_at) values (${u.id}, 'давнее', now() - interval '200 days')`;
  await t.sql`insert into notifications (id, user_id, text, created_at) select uuidv7(interval '-200 days' + i * interval '1 second'), ${u.id}, 'давнее', now() - interval '200 days' from generate_series(1, 250) i`;
  await t.sql`insert into notifications (user_id, text) values (${u.id}, 'сегодня')`;
  await t.sql`insert into drafts (user_id, process_id, updated_at) values (${u.id}, ${p}, now() - interval '200 days')`;
  await t.sql`insert into audit_log (at, action, entity, title) values (now() - interval '15 months', 'change', 'проба', 'давно'), (now() - interval '11 months', 'change', 'проба', 'недавно')`;
  const kinds = async () => (await t.sql<{ kind: string }[]>`select kind from outbox where kind in ('old', 'fresh', 'broken', 'later') order by kind`).map((x) => x.kind);
  const notes = async () => (await t.sql<{ text: string }[]>`select distinct text from notifications where user_id = ${u.id} and text in ('давнее', 'сегодня') order by text`).map((x) => x.text);
  const log = async () => (await t.sql<{ title: string }[]>`select title from audit_log where entity = 'проба' order by at`).map((x) => x.title);

  // Уборка только по ночам, а сейчас день.
  await ok(t.admin.put('/settings/server', rules({ sweep: { hours: { from: '22:00', to: '06:00' }, portion: 100 } })));
  await t.sql`insert into settings (key, value) values ('workdays', '{"timezone": "UTC"}') on conflict (key) do update set value = settings.value || excluded.value`;
  await sweepOld(t.sql, new Date('2026-06-01T12:00:00Z'));
  assert.equal((await kinds()).length, 4);
  await sweepOld(t.sql, new Date('2026-06-01T23:00:00Z'));
  assert.deepEqual(await kinds(), ['broken', 'fresh', 'later']);
  assert.deepEqual(await notes(), ['сегодня'], 'порция меньше, чем накопилось, а убралось всё');
  assert.equal((await t.sql`select 1 from drafts where process_id = ${p}`).length, 0);
  assert.deepEqual(await log(), ['давно', 'недавно'], 'журнал хранится всегда, пока срок не назначили');

  assert.equal((await t.admin.put('/settings/server', rules({ keep: { audit: 6 } }))).status, 400, 'журнал нельзя укоротить до полугода');
  assert.equal((await t.admin.put('/settings/server', rules({ sweep: { hours: { from: '05:00', to: '05:00' } } }))).status, 400);
  assert.equal((await u.put('/settings/server', rules({}))).status, 403);
  await ok(t.admin.put('/settings/server', rules({ keep: { audit: 12 } })));
  await sweepOld(t.sql);
  assert.deepEqual(await log(), ['недавно']);
  assert.deepEqual([sweepTime({ from: '22:00', to: '06:00' }, 23 * 60), sweepTime({ from: '22:00', to: '06:00' }, 7 * 60), sweepTime({ from: '02:00', to: '05:00' }, 5 * 60), sweepTime(null, 0)], [true, false, false, true]);
});

test('сроки и предупреждения входят в документ настройки и откатываются', async () => {
  await ok(t.admin.put('/settings/server', rules({ keep: { trash: 60 } })));
  const lead = await t.id('roles', 'lead');
  const doc = { version: 1, parts: { server: { keep: { trash: 5 }, warn: { disk: null, roles: ['roles.lead'] } } } };
  const plan = await ok(t.admin.post('/config/plan', { doc }));
  assert.deepEqual(plan.problems, []);
  assert.match(JSON.stringify(plan.changes), /Корзина, дней: 60 → 5|орзина[^"]*60[^"]*5/);
  assert.ok(plan.warnings.length, 'о потере старого сказано заранее');
  const { historyId } = await ok(t.admin.post('/config/apply', { doc, stamp: plan.stamp }));
  const now = async () => (await ok<ServerRulesView>(t.admin.get('/settings/server'))).rules;
  assert.deepEqual([(await now()).keep.trash, (await now()).keep.notices, (await now()).warn.disk, (await now()).warn.roles], [5, 180, null, [lead]]);
  const back = await ok(t.admin.post('/config/plan', { undo: historyId }));
  await ok(t.admin.post('/config/apply', { undo: historyId, stamp: back.stamp }));
  assert.deepEqual([(await now()).keep.trash, (await now()).warn.disk, (await now()).warn.roles], [60, 10, []]);

  // Срок корзины действует сразу и на экране, и в уборке.
  const base = await makeBase(t, { Имя: { type: 'text' } } as never);
  const row = await base.add({ Имя: 'Старая' } as never);
  await ok(t.admin.del(`/rows/${row}`));
  await t.sql`update rows set deleted_at = now() - interval '40 days' where id = ${row}`;
  const trash = await ok(t.admin.get(`/bases/${base.id}/trash`));
  assert.deepEqual([trash.days, trash.rows.length], [60, 1]);
});

test('состояние: наружу одно слово, о неполадке говорят один раз и тем, кого выбрали', async () => {
  const open = await t.app.inject({ method: 'GET', url: '/api/health' });
  assert.deepEqual([open.statusCode, open.json()], [200, { ok: true }]);
  const lead = await t.user({ roles: ['lead'] });
  assert.equal((await lead.get('/health/state')).status, 403);
  await ok(t.admin.put('/settings/server', rules({ warn: { disk: null } })));
  assert.deepEqual((await ok<ServerState>(t.admin.get('/health/state'))).backup, null);

  const calm = { disk: { free: 50e9, total: 100e9 }, backup: null, queue: { waiting: 0, late: 0, failed: 0 } };
  const w = SERVER_DEFAULT.warn;
  const kinds = (x: Partial<typeof calm> | object, warn = w) => problemsOf({ ...calm, ...x } as never, warn).map((p) => p.kind);
  assert.deepEqual(kinds({}), []);
  const bad = { disk: { free: 5e9, total: 100e9 }, backup: { at: new Date(Date.now() - 40 * 3_600_000).toISOString(), ok: true, bytes: 1, error: null }, queue: { waiting: 900, late: 20, failed: 2 } };
  assert.deepEqual(kinds(bad), ['disk', 'backup', 'queue', 'failed']);
  assert.deepEqual(kinds(bad, { ...w, disk: null, backup: 48, late: 30, failed: 3 }), []);
  assert.deepEqual(kinds({ backup: { ...bad.backup, at: new Date().toISOString(), ok: false } }), ['backup']);

  writeFileSync(resolve(dir, 'backup.json'), JSON.stringify({ at: new Date().toISOString(), ok: false, error: 'нет места' }));
  await t.sql`insert into outbox (kind, payload, run_at) values ('stuck', '{}', now() - interval '20 minutes')`;
  const { found } = await serverState(t.sql);
  assert.deepEqual(found.map((p) => p.kind).sort(), ['backup', 'queue']);
  const told = async (id: string) => (await t.sql`select 1 from notifications where user_id = ${id} and link = '/settings/server'`).length;
  await tellProblems(t.sql, found);
  await tellProblems(t.sql, found);
  assert.deepEqual([await told(t.admin.id), await told(lead.id)], [2, 0]);
  await ok(t.admin.put('/settings/server', rules({ warn: { disk: null, repeat: 1, roles: [await t.id('roles', 'lead')] } })));
  await t.sql`update server_problems set told_at = now() - interval '61 minutes'`;
  await tellProblems(t.sql, found);
  assert.deepEqual([await told(t.admin.id), await told(lead.id)], [2, 2]);
  await t.sql`delete from outbox where kind = 'stuck'`;
});

test('замок держит один, очередь ждёт, общий счёт не зависит от того, кто считает', async () => {
  const first = await hold(t.sql, 'проба');
  assert.ok(first);
  assert.equal(await hold(t.sql, 'проба'), null);
  assert.equal(await ifFree(t.sql, 'проба', async () => 1), null);
  await first.release();
  assert.equal(await ifFree(t.sql, 'проба', async () => 1), 1);
  let [inside, most] = [0, 0];
  await Promise.all(Array.from({ length: 5 }, () => inTurn(t.sql, 'по одному', async () => {
    most = Math.max(most, ++inside);
    await new Promise((go) => setTimeout(go, 20));
    inside--;
  })));
  assert.equal(most, 1);
  const over = [];
  for (let i = 0; i < 5; i++) over.push(await tooOften(t.sql, 'проба', 3));
  assert.deepEqual(over, [false, false, false, true, true]);
});

test('две транзакции помешали друг другу: событие повторяется сразу и попытку не тратит', async () => {
  const { on } = await import('../src/core/events.ts');
  let n = 0;
  on('scale_clash', async (tx) => {
    if (++n < 3) await tx`do $$ begin raise exception 'помешали' using errcode = '40P01'; end $$`;
  });
  await emit(t.sql, 'scale_clash', {});
  await drain(t.sql);
  const [e] = await t.sql`select attempts, error, done_at from outbox where kind = 'scale_clash'`;
  assert.deepEqual([n, e.attempts, e.error, !!e.done_at], [3, 0, null, true]);
});
