// Несколько настоящих процессов сервера на одной базе: то же, что в работе, когда CRM_PROCESSES больше одного.
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { after, before, test } from 'node:test';
import type { TaskStep } from '@crm/shared/process';
import { makeBase, ok, publish, testApp, type TestApp } from './bricks-kit.ts';
import type { Client, Reply } from './helpers.ts';

let t: TestApp;
let dir: string;
let dbName: string;
before(async () => {
  dir = mkdtempSync(resolve(import.meta.dirname, '.files-'));
  t = await testApp();
  [{ name: dbName }] = await t.sql<{ name: string }[]>`select current_database() as name`;
  // Настоящий сервер сразу пошёл бы за курсами в сеть.
  await t.sql`update rate_sets set sources = '{}'`;
  await ok(t.admin.put('/finance/main', { currency: 'KZT' }));
});
after(async () => {
  await Promise.all(running.map((s) => s.stop()));
  await t.close();
  rmSync(dir, { recursive: true, force: true });
});

const freePort = () => new Promise<number>((done) => {
  const s = createServer().listen(0, '127.0.0.1', () => {
    const { port } = s.address() as AddressInfo;
    s.close(() => done(port));
  });
});
interface Server {
  port: number;
  child: ChildProcess;
  log: () => string;
  gone: Promise<number | null>;
  stop: () => Promise<unknown>;
  call: (method: string, url: string, as?: Client | null, body?: unknown) => Promise<Reply>;
}
const running: Server[] = [];
async function serve(processes = 1): Promise<Server> {
  const port = await freePort();
  const child = spawn(process.execPath, [resolve(import.meta.dirname, '../src/main.ts')], {
    env: { ...process.env, CRM_DB: dbName, CRM_DATA: dir, CRM_PORT: String(port), CRM_PROCESSES: String(processes), CRM_DB_POOL: '4' }, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  let text = '';
  for (const out of [child.stdout!, child.stderr!]) out.on('data', (x) => (text += x));
  const gone = new Promise<number | null>((done) => child.on('exit', done));
  const s: Server = {
    port, child, log: () => text, gone,
    async stop() {
      if (child.exitCode === null && child.connected) child.send('stop');
      return gone;
    },
    async call(method, url, as = t.admin, body) {
      const r = await fetch(`http://127.0.0.1:${port}/api${url}`, { method, headers: { ...(as ? { cookie: as.cookie } : {}), 'x-crm': '1', connection: 'close', ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      return { status: r.status, body: await r.json().catch(() => null) };
    },
  };
  running.push(s);
  const failed = () => `сервер не запустился:\n${text.slice(-2000)}`;
  await until(() => {
    assert.equal(child.exitCode, null, failed());
    return (text.match(/Сервер работает/g)?.length ?? 0) >= processes;
  }, failed, 60);
  return s;
}
async function until(check: () => boolean | Promise<boolean>, why: string | (() => string), seconds = 15): Promise<void> {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(50)) if (await check()) return;
  assert.fail(typeof why === 'string' ? why : why());
}
/** Вкладка браузера: слушает живые обновления этого процесса. */
async function openTab(s: Server, as: Client): Promise<{ topics: string[]; close: () => void }> {
  const stop = new AbortController();
  const r = await fetch(`http://127.0.0.1:${s.port}/api/stream`, { headers: { cookie: as.cookie }, signal: stop.signal });
  assert.equal(r.status, 200);
  const topics: string[] = [];
  void (async () => {
    for await (const part of r.body!.pipeThrough(new TextDecoderStream())) for (const m of part.matchAll(/data: (.+)/g)) topics.push(JSON.parse(m[1]).topic);
  })().catch(() => {});
  return { topics, close: () => stop.abort() };
}

const task = (id: string): TaskStep => ({ id, kind: 'task', who: { kind: 'user', userId: t.admin.id }, action: 'делает работу', form: [], due: null, late: 'remind', watchers: [] });
/** Заявки ждут на шаге «Подождать», а потом срок наступает сразу у всех. Каждая обязана пойти дальше ровно один раз. */
async function fireTimers(p: string, n: number, on: Server[]): Promise<void> {
  const ids = await Promise.all(Array.from({ length: n }, async (_, i) => (await ok(on[i % on.length].call('POST', `/processes/${p}/start`, t.admin, { data: {} }))).requestId as string));
  await until(async () => (await t.sql`select 1 from timers where request_id = any(${ids}::uuid[]) and done_at is null`).length === n, 'заявки не дошли до ожидания');
  await t.sql`update timers set fire_at = now() where request_id = any(${ids}::uuid[]) and done_at is null`;
  await until(async () => (await t.sql`select 1 from tasks where request_id = any(${ids}::uuid[])`).length >= n, 'таймеры не сработали', 20);
  await sleep(1500);
  const [x] = await t.sql`select count(*)::int as tasks, count(distinct request_id)::int as requests from tasks where request_id = any(${ids}::uuid[])`;
  assert.deepEqual([x.tasks, x.requests], [n, n], 'таймер сработал дважды');
}

test('три процесса работают как один', { timeout: 150_000 }, async (c) => {
  const waiting = await publish(t, { title: 'Ждём', steps: [{ id: 'w', kind: 'wait', mode: 'time', due: { n: 5, unit: 'hour' }, until: null, filter: { match: 'all', items: [] } }, task('x')] } as never);
  const daily = await publish(t, { start: { kind: 'schedule', every: 'day', day: 1, time: '10:00' }, title: 'По расписанию', steps: [task('x')] } as never);
  const link = await publish(t, { start: { kind: 'link' }, title: 'Анкета', form: [{ id: 'name', name: 'Имя', type: 'text' }], steps: [task('x')] } as never);
  const base = await makeBase(t, { Имя: { type: 'text' } } as never);
  const all = await Promise.all([serve(), serve(), serve()]);
  const [a, b] = all;

  await c.test('живое обновление приходит из другого процесса', async () => {
    const tabs = await Promise.all(all.map((s) => openTab(s, t.admin)));
    await sleep(200);
    await ok(b.call('POST', `/bases/${base.id}/rows`, t.admin, { data: { [(base.f as Record<string, string>).Имя]: 'Анна' } }));
    await until(() => tabs.every((x) => x.topics.includes(`rows:${base.id}`)), 'обновление дошло не до всех', 10);
    for (const x of tabs) x.close();
  });

  await c.test('курс и язык, изменённые в одном, действуют в других', async () => {
    const [set] = (await ok(a.call('GET', '/rates'))).sets as { id: string }[];
    for (const rate of [510.5, 498]) {
      await ok(a.call('PUT', '/finance/rates', t.admin, { setId: set.id, code: 'USD', rate, sure: true }));
      for (const s of all) await until(async () => (await s.call('GET', '/rates')).body.rates[set.id]?.USD === rate, `курс не стал ${rate}`, 5);
    }

    // У кого свой язык не выбран, с тем система говорит на языке компании.
    for (const lang of ['en', 'ru']) {
      await ok(b.call('PUT', '/brand', t.admin, { lang }));
      for (const s of all) await until(async () => (await s.call('GET', '/me')).body.lang === lang, `язык не стал ${lang}`, 5);
    }
  });

  await c.test('частота обращений считается на всех', async () => {
    const [{ token }] = await t.sql<{ token: string }[]>`select token from process_links where process_id = ${link}`;
    let passed = 0;
    for (let i = 0; i < 90; i++) if ((await all[i % 3].call('GET', `/start/${token}`, null)).status === 200) passed++;
    assert.ok(passed >= 60 && passed <= 66, `прошло ${passed} из 90 при пределе 60`);
  });

  await c.test('таймер и расписание срабатывают один раз', async () => {
    await fireTimers(waiting, 12, all);
    await t.sql`update timers set fire_at = now() where process_id = ${daily} and kind = 'schedule' and done_at is null`;
    const started = async () => (await t.sql`select 1 from requests where process_id = ${daily}`).length;
    await until(async () => (await started()) > 0, 'расписание не сработало');
    await sleep(2500);
    assert.equal(await started(), 1, 'расписание сработало дважды');
    assert.equal((await t.sql`select 1 from timers where process_id = ${daily} and kind = 'schedule' and done_at is null and fire_at > now()`).length, 1, 'следующий запуск назначен один раз');
  });

  await c.test('дежурный процесс пропал: его дело берёт другой', async () => {
    const duty = async () => (await t.sql<{ pid: number }[]>`select pid from server_processes where duty and seen_at > now() - interval '15 seconds'`).map((x) => x.pid);
    await until(async () => (await duty()).length === 1, 'дежурного не видно');
    const [pid] = await duty();
    const lost = all.find((s) => s.child.pid === pid)!;
    lost.child.kill('SIGKILL');
    await lost.gone;
    await fireTimers(waiting, 6, all.filter((s) => s !== lost));
  });
  await Promise.all(all.map((s) => s.stop()));
});

test('присмотр: упавший процесс заменяется, остановка ждёт начатый запрос', { timeout: 120_000 }, async () => {
  const base = await makeBase(t, { Имя: { type: 'text' } } as never);
  const name = (base.f as Record<string, string>).Имя;
  const rowId = await base.add({ Имя: 'до' } as never);
  await t.sql`delete from server_processes`;
  const s = await serve(2);
  const pids = async () => (await t.sql<{ pid: number }[]>`select pid from server_processes order by started_at`).map((x) => x.pid);
  await until(async () => (await pids()).length === 2, 'процессов не два');
  const [first] = await pids();
  process.kill(first, 'SIGKILL');
  await until(() => s.log().includes('остальные работают'), 'падение не замечено');
  // Второй процесс принимает запросы, пока заменяют первый.
  for (let i = 0; i < 10; i++) assert.deepEqual((await s.call('GET', '/health', null)).body, { ok: true });
  await until(async () => (await pids()).filter((x) => x !== first).length === 2, 'замена не появилась', 40);
  await until(() => (s.log().match(/Сервер работает/g)?.length ?? 0) === 3, 'новый процесс не принимает запросы', 20);

  // Правка ждёт строку, которую держит чужая транзакция. В это время сервер просят остановиться.
  let release = () => {};
  const held = t.sql.begin(async (tx) => {
    await tx`select 1 from rows where id = ${rowId} for update`;
    await new Promise<void>((done) => (release = done));
  });
  const [{ version }] = await t.sql<{ version: number }[]>`select version from rows where id = ${rowId}`;
  await sleep(100);
  const edit = s.call('PATCH', `/rows/${rowId}`, t.admin, { version, data: { [name]: 'после' } });
  await until(async () => (await t.sql`select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`).length > 0, 'правка не начала ждать');
  s.child.send('stop');
  await sleep(1000);
  assert.equal(s.child.exitCode, null, 'сервер остановился, не дождавшись запроса');
  release();
  await held;
  assert.equal((await edit).status, 200);
  assert.equal(await s.gone, 0, s.log().slice(-1500));
  assert.equal((await base.row(rowId) as Record<string, unknown>).Имя, 'после');
  assert.deepEqual((await pids()).filter((x) => x !== first), [], 'процессы отметились об уходе');
});
