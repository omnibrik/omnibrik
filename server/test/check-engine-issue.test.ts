// Выдача строк, когда запросы идут одновременно в три процесса одного сервера (CRM_PROCESSES=3).
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { after, before, test } from 'node:test';
import { everything } from '@crm/shared/fields';
import type { IssueStep, ProcessDef } from '@crm/shared/process';
import { makeBase, ok, publish, testApp, type Client, type TestApp } from './bricks-kit.ts';

let t: TestApp;
let dir = '';
let child: ChildProcess;
let port = 0;
let text = '';
before(async () => {
  dir = mkdtempSync(resolve(import.meta.dirname, '.files-'));
  t = await testApp();
  await ok(t.admin.put('/finance/main', { currency: 'USD' }));
  await t.sql`update rate_sets set sources = '{}'`; // настоящий сервер сразу пошёл бы за курсами в сеть
  const [{ name }] = await t.sql<{ name: string }[]>`select current_database() as name`;
  port = await new Promise<number>((done) => { const s = createServer().listen(0, '127.0.0.1', () => { const at = (s.address() as AddressInfo).port; s.close(() => done(at)); }); });
  child = spawn(process.execPath, [resolve(import.meta.dirname, '../src/main.ts')], { env: { ...process.env, CRM_DB: name, CRM_DATA: dir, CRM_PORT: String(port), CRM_PROCESSES: '3', CRM_DB_POOL: '6' }, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  for (const out of [child.stdout!, child.stderr!]) out.on('data', (x) => (text += x));
  await until(() => { assert.equal(child.exitCode, null, text.slice(-2000)); return (text.match(/Сервер работает/g)?.length ?? 0) >= 3; }, 'три процесса не запустились', 60);
});
after(async () => {
  if (child?.exitCode === null) {
    const gone = new Promise((done) => child.on('exit', done));
    child.send('stop');
    await gone;
  }
  await t?.close();
  rmSync(dir, { recursive: true, force: true });
});

async function until(check: () => boolean | Promise<boolean>, why: string, seconds = 20): Promise<void> {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(50)) if (await check()) return;
  assert.fail(why);
}
/** Каждый запрос идёт новым соединением, поэтому попадает то в один процесс, то в другой. */
async function call(method: string, url: string, as: Client, body?: unknown): Promise<{ status: number; body: any }> {
  const r = await fetch(`http://127.0.0.1:${port}/api${url}`, { method, headers: { cookie: as.cookie, 'x-crm': '1', connection: 'close', ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: r.status, body: await r.json().catch(() => null) };
}
const issue = (o: Partial<IssueStep> & { baseId: string }): IssueStep => ({ id: 'i', kind: 'issue', filter: everything, who: { kind: 'starter' }, perTake: 1, perDay: null, repeat: 'once', scope: [], cooldownDays: null, order: 'old', returnHours: null, short: 'partial', exclusive: true, editable: [], ...o });
/** После выдачи заявка ждёт человека: строки остаются на руках. */
const hold = { id: 'z', kind: 'task', who: { kind: 'starter' }, action: 'z', form: [], due: null, late: 'remind', watchers: [] } as const;
const start = (p: string, n: number, people: Client[], data: (i: number) => object = () => ({})) => Promise.all(Array.from({ length: n }, async (_, i) => (await ok(call('POST', `/processes/${p}/start`, people[i % people.length], { data: data(i) }))).requestId as string));
const given = (ids: string[]) => t.sql<{ row_id: string; scope_key: string; status: string; user_id: string }[]>`select row_id, scope_key, status, user_id from issued_rows where request_id = any(${ids}::uuid[])`;

test('ни одна строка не достаётся двоим, а нехватка видна', async () => {
  const b = await makeBase(t, { Имя: { type: 'text' } });
  await t.sql`insert into rows (base_id, no, data) select ${b.id}, 1000 + n, jsonb_build_object(${b.f.Имя}::text, 'строка ' || n) from generate_series(1, 100) n`;
  const p = await publish(t, { steps: [issue({ baseId: b.id, perTake: 3 }), hold] } as Partial<ProcessDef>);
  const ids = await start(p, 45, [t.admin]);
  const list = await given(ids);
  assert.equal(list.length, 100, 'выданы все строки, хотя просили 135');
  assert.equal(new Set(list.map((x) => x.row_id)).size, 100);
  // Половину заявок отменяют, и в тот же миг приходят новые: возвращённое достаётся им, снова по одному разу.
  const [back] = await Promise.all([Promise.all(ids.slice(0, 20).map((id) => call('POST', `/requests/${id}/cancel`, t.admin, {}))), sleep(0)]);
  assert.ok(back.every((x) => x.status === 200));
  const fresh = await start(p, 30, [t.admin]);
  const live = (await given([...ids, ...fresh])).filter((x) => x.status === 'active');
  assert.equal(new Set(live.map((x) => x.row_id)).size, live.length);
  assert.equal(live.length, 100);
});

test('«по одной в сервис»: в один сервис строка попадает один раз, в разные сколько угодно', async () => {
  const services = await makeBase(t, { Имя: { type: 'text' } });
  const [one, two] = [await services.add({ Имя: 'Первый' }), await services.add({ Имя: 'Второй' })];
  const b = await makeBase(t, { Имя: { type: 'text' } });
  await t.sql`insert into rows (base_id, no, data) select ${b.id}, 1000 + n, jsonb_build_object(${b.f.Имя}::text, 'строка ' || n) from generate_series(1, 20) n`;
  // Заявка сразу заканчивается: строка обработана и свободна для другого сервиса.
  const p = await publish(t, { form: [{ id: 'svc', name: 'Сервис', type: 'link', linkBaseId: services.id, required: true }], steps: [issue({ baseId: b.id, repeat: 'scoped', scope: ['data.svc'] })] } as Partial<ProcessDef>);
  const ids = await start(p, 60, [t.admin], (i) => ({ svc: [i % 2 ? one : two] }));
  const list = await given(ids);
  assert.equal(new Set(list.map((x) => `${x.row_id} ${x.scope_key}`)).size, list.length, 'строка ушла в сервис второй раз');
  assert.equal(list.length, 40, 'каждая из 20 строк побывала в обоих сервисах');
});

test('дневной лимит держится, даже когда заявки приходят разом и от разных людей', async () => {
  const b = await makeBase(t, { Имя: { type: 'text' } });
  await t.sql`insert into rows (base_id, no, data) select ${b.id}, 1000 + n, jsonb_build_object(${b.f.Имя}::text, 'строка ' || n) from generate_series(1, 200) n`;
  const people = await Promise.all(Array.from({ length: 3 }, () => t.user({ roles: ['tester'], team: 'Команда 1' })));
  const p = await publish(t, { steps: [issue({ baseId: b.id, perTake: 2, perDay: 7, who: { kind: 'role', roleId: await t.id('roles', 'tester'), team: await t.id('teams', 'Команда 1') } })] } as Partial<ProcessDef>);
  const list = await given(await start(p, 30, [t.admin]));
  const by = Map.groupBy(list, (x) => x.user_id);
  assert.deepEqual([...by.values()].map((x) => x.length).sort(), people.map(() => 7));
});

test('пояс компании, который сменили в одном процессе, знают все три', async () => {
  const { workdays } = await ok(call('GET', '/settings', t.admin));
  await ok(call('PUT', '/settings', t.admin, { workdays: { ...workdays, timezone: 'Pacific/Kiritimati' } }));
  await until(async () => (await Promise.all(Array.from({ length: 12 }, () => call('GET', '/directory', t.admin)))).every((x) => x.body.timezone === 'Pacific/Kiritimati'), 'пояс дошёл не до всех', 5);
});
