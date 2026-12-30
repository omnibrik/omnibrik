// Пробная копия, когда у сервера несколько процессов: она одна, вход в неё не срывается, два создания разом не идут, остановка доходит до всех.
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { after, before, test } from 'node:test';
import { sealSecret } from '../src/core/security.ts';
import { databaseUrl } from '../src/config.ts';
import { connect } from '../src/db.ts';
import { testApp, type TestApp } from './helpers.ts';
import { freePort } from './upgrade-kit.ts';

let t: TestApp;
let dir: string;
let base: string;
let port: number;
let child: ChildProcess;
let log = '';
const ends: Promise<unknown>[] = [];
async function serve(): Promise<ChildProcess> {
  const p = spawn(process.execPath, [resolve(import.meta.dirname, '../src/main.ts')], {
    env: { ...process.env, NODE_TEST_CONTEXT: undefined, CRM_DB: base, CRM_DATA: dir, CRM_PORT: String(port), CRM_PROCESSES: '2', CRM_DB_POOL: '4' }, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true,
  });
  let own = '';
  for (const out of [p.stdout!, p.stderr!]) out.on('data', (x) => { own += x; log += x; });
  ends.push(new Promise((done) => p.on('exit', done)));
  await until(() => (own.match(/Сервер работает/g)?.length ?? 0) >= 2, 60);
  return p;
}
async function until(ok: () => boolean | Promise<boolean>, seconds = 40): Promise<void> {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(100)) if (await ok()) return;
  assert.fail(`Не дождались:\n${log.slice(-3000)}`);
}
/** connection: close: каждый запрос может попасть к любому из процессов. */
async function call(method: string, url: string, jar: Map<string, string>, body?: unknown, copy = false) {
  const r = await fetch(`http://127.0.0.1:${port}/api${url}`, {
    method, headers: { 'x-crm': '1', 'x-copy': copy ? '1' : '0', connection: 'close', cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '), ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  for (const line of r.headers.getSetCookie()) {
    const [k, v] = line.split(';')[0].split('=');
    if (v) jar.set(k, v);
    else jar.delete(k);
  }
  return { status: r.status, body: (await r.json().catch(() => null)) as any };
}
const jar = () => new Map([t.admin.cookie.split('=') as [string, string]]);
const place = async () => (await t.sql<{ status: string; pipe: string | null; made_at: Date }[]>`select status, pipe, made_at from sandbox_copy`)[0];
const ready = async () => { await until(async () => (await place())?.status !== 'making', 120); assert.equal((await place()).status, 'ready', log.slice(-3000)); };

before(async () => {
  dir = mkdtempSync(resolve(import.meta.dirname, '.files-'));
  t = await testApp({ empty: true });
  [{ name: base }] = await t.sql<{ name: string }[]>`select current_database() as name`;
  await t.sql`update rate_sets set sources = '{}'`;
  port = await freePort();
  child = await serve();
});
after(async () => {
  if (child?.connected) child.send('stop');
  await Promise.all(ends);
  const root = connect(databaseUrl('postgres'), 1);
  await root.unsafe(`drop database if exists "${base}_copy" with (force)`);
  await root.end();
  await t.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

test('два создания разом: идёт одно, второе получает понятный ответ', async () => {
  const all = await Promise.all(Array.from({ length: 6 }, () => call('POST', '/copy', jar(), { rows: 'none' })));
  assert.deepEqual(all.map((r) => r.status).sort(), [200, 409, 409, 409, 409, 409]);
  assert.match(all.find((r) => r.status === 409)!.body.error.message, /Копия уже создаётся/);
  await ready();
});

test('копия одна на все процессы, и вход в неё не срывается', async () => {
  const { pipe } = await place();
  assert.ok(pipe, 'адрес копии виден всем процессам');
  const mine = jar();
  const { ticket } = (await call('POST', '/copy/enter', mine, {})).body;
  assert.equal((await call('POST', '/sandbox/enter', mine, { ticket }, true)).status, 200);
  const seen = await Promise.all(Array.from({ length: 24 }, () => call('GET', '/me', mine, undefined, true)));
  assert.deepEqual([...new Set(seen.map((r) => `${r.status} ${r.body.name}`))].length, 1, JSON.stringify(seen.map((r) => r.body).slice(0, 2)));
  assert.equal(seen[0].status, 200);
  assert.equal((await place()).pipe, pipe, 'второй процесс свою копию не запускал');
  const inside = await t.sql<{ n: number }[]>`select count(distinct client_addr::text || client_port)::int as n from pg_stat_activity where datname = ${`${base}_copy`}`;
  assert.ok(inside[0].n > 0 && inside[0].n <= 12, `соединений с базой копии: ${inside[0].n}`);
});

test('удаление останавливает копию, кто бы её ни запустил, и новую можно создать сразу', async () => {
  for (let i = 0; i < 2; i++) {
    const r = await call('DELETE', '/copy', jar());
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(await place(), undefined);
    assert.equal((await t.sql`select 1 from pg_database where datname = ${`${base}_copy`}`).length, 0);
    const again = await call('POST', '/copy', jar(), { rows: 'none' });
    assert.equal(again.status, 200, JSON.stringify(again.body));
    await ready();
  }
});

test('сервер упал вместе с копией: после запуска она поднимается заново, записанный адрес никого не сбивает', async () => {
  // Адрес, по которому никто не отвечает: так бывает после внезапного выключения.
  child.send('stop');
  await ends.at(-1);
  assert.equal((await place()).pipe, null, 'остановка убирает адрес');
  // Ключ сервера лежит в его папке, а не в папке проекта.
  assert.equal(readFileSync(resolve(dir, 'secret.key')).length, 32);
  await t.sql`update sandbox_copy set pipe = 'нет-такого-канала', secret = ${sealSecret('чужое')}`;
  child = await serve();
  const mine = jar();
  await until(async () => (await call('POST', '/copy/enter', mine, {})).status === 200);
  assert.notEqual((await place()).pipe, 'нет-такого-канала');
});
