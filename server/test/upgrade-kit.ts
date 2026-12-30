// Стенд обновления: настоящий ход службы (deploy/lib), настоящие процессы CRM и местная база. Вместо systemd, Caddy и pg_dump: свои руки.
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { generateKeyPairSync, randomBytes, type KeyObject } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Phrase } from '@crm/shared/i18n';
import { emptyDef, type TaskStep } from '@crm/shared/process';
import type { Hands, Held, RunOptions } from '../../deploy/lib/hands.ts';
import { buildApp } from '../src/app.ts';
import { AppError } from '../src/core/errors.ts';
import { databaseUrl, root } from '../src/config.ts';
import { connect, migrate, migrationFiles, type Sql } from '../src/db.ts';
import { COMMANDS, type Given } from '../src/modules/system/inner.ts';
import { publicOf } from '../src/modules/system/release.ts';
import { seed } from '../src/seed/index.ts';
import { packBase, readBase, unpackBase, writeBase } from '../scripts/release/base.ts';
import { packRelease } from '../scripts/release/pack.ts';
import { filesIn, PROGRAM } from '../scripts/release/stage.ts';

export const newKey = (): { secret: KeyObject; open: string } => {
  const { privateKey } = generateKeyPairSync('ed25519');
  return { secret: privateKey, open: publicOf(privateKey) };
};
export const freePort = (): Promise<number> => new Promise((done) => {
  const s = createServer().listen(0, '127.0.0.1', () => {
    const { port } = s.address() as AddressInfo;
    s.close(() => done(port));
  });
});

export interface Bench {
  h: Hands;
  key: ReturnType<typeof newKey>;
  dir: string;
  /** Рабочая база. */
  sql: () => Sql;
  /** Собирает выпуск из нынешнего кода с дополнительными миграциями и кладёт туда, куда его положила бы CRM. */
  release: (version: string, migrations?: Record<string, string>, o?: { key?: KeyObject; from?: string }) => Promise<string>;
  /** Что служба делала с сервером, по порядку. */
  did: string[];
  port: number;
  /** Вывод CRM, команд программы и самой службы. */
  text: () => string;
  shut: () => Promise<void>;
}

/**
 * version: какая программа стоит вначале. Её код это нынешний код, у версий различаются только миграции.
 * real: программы лежат целиком и работают отдельными процессами, как на сервере. Без него всё идёт в этом процессе: то же самое, но в десять раз быстрее.
 */
export async function bench(version = '1.0.0', real = false): Promise<Bench> {
  const id = randomBytes(5).toString('hex');
  // Внутри server/test: отсюда Node сам находит node_modules проекта.
  const dir = mkdtempSync(resolve(import.meta.dirname, '.files-'));
  const names = { main: `crm_test_${id}`, old: `crm_test_${id}_old`, trial: `crm_test_${id}_trial` };
  const paths = { state: resolve(dir, 'state'), data: resolve(dir, 'data'), backups: resolve(dir, 'backups'), temp: resolve(dir, 'temp') };
  for (const p of Object.values(paths)) mkdirSync(p, { recursive: true });
  mkdirSync(resolve(paths.data, 'releases'));
  const programs = resolve(dir, 'programs');
  const program = (v: string) => resolve(programs, v);
  const put = (v: string, migrations: Record<string, string>) => {
    for (const [path, from] of filesIn(root, real ? PROGRAM : ['server/migrations'])) cpSync(from, resolve(program(v), path));
    for (const [name, text] of Object.entries(migrations)) writeFileSync(resolve(program(v), 'server/migrations', name), text);
    writeFileSync(resolve(program(v), 'release.json'), JSON.stringify({ version: v, news: {} }));
  };
  put(version, {});
  const key = newKey();
  const rootSql = connect(databaseUrl('postgres'), 2);
  const port = await freePort();
  const did: string[] = [];
  let text = '';
  let now = version;
  let server: ChildProcess | null = null;
  let app: { close: () => Promise<unknown>; sql: Sql } | null = null;
  let own: Sql | null = null;
  const dirOf = (v: string) => resolve(program(v), 'server/migrations');
  /** Команда программы в этом же процессе. */
  const inside = async (v: string, base: string, [command, ...args]: string[], o: Omit<Given, 'dir'>) => {
    const sql = connect(databaseUrl(base), 3);
    try {
      return await COMMANDS[command](sql, args, { ...o, dir: dirOf(v) });
    } finally {
      await sql.end({ timeout: 2 });
    }
  };
  const forget = async () => {
    await own?.end({ timeout: 2 });
    own = null;
  };
  /** Как на сервере: перед копированием и переименованием базы снимаются все подключения, в том числе то, что держит замки. */
  const free = async (base: string) => {
    await forget();
    await rootSql`select pg_terminate_backend(pid) from pg_stat_activity where datname = ${base}`;
  };
  const env = (base: string, data: string): NodeJS.ProcessEnv => ({ ...process.env, NODE_TEST_CONTEXT: undefined, DATABASE_URL: databaseUrl(base), CRM_DATA: data, CRM_DB_POOL: '4', CRM_SYSTEM: paths.state });
  const start = (v: string, base: string, args: string[], data = paths.data) => {
    const lock = `file:///${resolve(program(v), 'server/src/core/outside-lock.ts').replaceAll('\\', '/').replace(/^\//, '')}`;
    const child = spawn(process.execPath, ['--import', lock, resolve(program(v), 'server/src/modules/system/inner.ts'), ...args], { cwd: program(v), env: { ...env(base, data), CRM_SANDBOX: '1' }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    child.stderr.on('data', (x) => (text += x));
    let out = '';
    const answer = new Promise<any>((done, fail) => {
      child.stdout.on('data', (x) => {
        out += x;
        const m = /^@crm (.*)$/m.exec(out);
        if (!m || !out.endsWith('\n')) return;
        const r = JSON.parse(m[1]) as { error?: Phrase };
        if (!r?.error) return done(r);
        const e = new AppError(400, 'inner', r.error.text);
        e.phrase = r.error;
        fail(e);
      });
      child.on('exit', (code) => fail(new Error(`Команда ${args[0]} закончилась с кодом ${code}: ${out}\n${text.slice(-3000)}`)));
    });
    answer.catch(() => {});
    return { child, answer };
  };

  const h: Hands = {
    site: 'test', mend: 'crm repair test', names, paths, program, keys: [key.open], platform: 'test-x64',
    current: async () => now,
    async use(v) {
      did.push(`use ${v}`);
      now = v;
    },
    async run<T>(v: string, base: string, args: string[], o: RunOptions = {}): Promise<T> {
      if (!real) return (await inside(v, base, args, { input: async () => o.input ?? '', say: async () => {} })) as T;
      const { child, answer } = start(v, base, args, o.data);
      child.stdin!.end(o.input ?? '');
      return answer;
    },
    async hold(v, base): Promise<Held> {
      if (!real) return new Promise((done, fail) => {
        let free = () => {};
        const input = new Promise<string>((x) => (free = () => x('')));
        const work = inside(v, base, ['measure', '--hold'], { input: () => input, say: async (x) => done({ ...(x as Held), version: v, release: async () => { free(); await work; } }) });
        work.catch(fail);
      });
      const { child, answer } = start(v, base, ['measure', '--hold']);
      const r = (await answer) as Omit<Held, 'release'>;
      return { ...r, release: () => new Promise((done) => { child.on('exit', () => done()); child.stdin!.end(); }) };
    },
    base: {
      exists: async (name) => (await rootSql`select 1 from pg_database where datname = ${name}`).length > 0,
      size: async (name) => (await rootSql<{ n: number }[]>`select pg_database_size(${name}) as n`)[0].n,
      create: async (name) => void (await rootSql.unsafe(`create database ${name}`)),
      copy: async (from, to) => { await free(from); await rootSql.unsafe(`create database ${to} template ${from}`); },
      rename: async (from, to) => { await free(from); await rootSql.unsafe(`alter database ${from} rename to ${to}`); },
      drop: async (name) => { await forget(); await rootSql.unsafe(`drop database if exists ${name} with (force)`); },
      async dump(name, file, snapshot) {
        const sql = connect(databaseUrl(name), 1);
        const names = (await sql<{ name: string }[]>`select name from migrations`).map((m) => m.name).sort().join();
        // Прежнюю базу выгружают уже после перехода, поэтому текст миграций берётся у той программы, которая их знает.
        const dir = readdirSync(programs).map(dirOf).find((d) => migrationFiles(d).sort().join() === names)!;
        writeFileSync(file, packBase(await readBase(sql, dir, snapshot).finally(() => sql.end({ timeout: 2 }))));
      },
      async load(name, file) {
        const sql = connect(databaseUrl(name), 1);
        await writeBase(sql, unpackBase(readFileSync(file))).finally(() => sql.end({ timeout: 2 }));
      },
    },
    async stop() {
      did.push('stop');
      const mine = app;
      app = null;
      await mine?.close();
      await mine?.sql.end({ timeout: 2 });
      const s = server;
      server = null;
      if (!s || s.exitCode !== null) return;
      const gone = new Promise((done) => s.on('exit', done));
      s.send('stop');
      await gone;
    },
    async start() {
      did.push(`start ${now}`);
      if (!real) {
        const sql = connect(databaseUrl(names.main), 5);
        const made = await buildApp(sql);
        app = { close: () => made.close(), sql };
        await made.listen({ port, host: '127.0.0.1' });
        return;
      }
      const child = spawn(process.execPath, [resolve(program(now), 'server/src/main.ts')], { cwd: program(now), env: { ...env(names.main, paths.data), CRM_PORT: String(port), CRM_SEED: 'full' }, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true });
      server = child;
      for (const x of [child.stdout!, child.stderr!]) x.on('data', (d) => (text += d));
      for (let i = 0; i < 1200; i++) {
        if (child.exitCode !== null) throw new Error(`CRM не запустилась: ${text.slice(-2000)}`);
        if (await fetch(`http://127.0.0.1:${port}/api/health`).then((r) => r.ok, () => false)) return;
        await sleep(100);
      }
      throw new Error('CRM не ответила');
    },
    close: async () => void did.push('close'),
    open: async () => void did.push('open'),
    free: async () => 100 * 1024 ** 3,
    give: async () => {},
    away: null,
    boot: async () => 'boot',
    alive: (pid) => pid === process.pid,
    log: (x) => void (text += `${x}\n`),
  };
  return {
    h, key, dir, did, port, text: () => text,
    sql: () => (own ??= connect(databaseUrl(names.main), 3)),
    async release(v, migrations = {}, o = {}) {
      const files = new Map<string, string | Buffer>(filesIn(root, real ? PROGRAM : ['server/migrations']));
      for (const [name, sql] of Object.entries(migrations)) files.set(`server/migrations/${name}`, Buffer.from(sql));
      const to = resolve(paths.data, 'releases', `crm-${v}.tar`);
      await packRelease({ version: v, date: '2027-01-01', from: o.from ?? '1.0.0', platform: 'test-x64', node: '26.0.0', news: { en: [{ version: v, date: '2027-01-01', about: 'Check', parts: [] }] }, migrations: [], files, exec: () => false, links: {}, install: Buffer.from('#!/bin/sh\n') }, to, o.key ?? key.secret);
      return to;
    },
    async shut() {
      await h.stop();
      await forget();
      for (const name of Object.values(names)) await rootSql.unsafe(`drop database if exists ${name} with (force)`);
      await rootSql.end({ timeout: 2 });
      // Windows отпускает файлы закрытого процесса не сразу.
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    },
  };
}


export interface Company extends Bench {
  call: <T = any>(method: string, url: string, body?: unknown) => Promise<T>;
  login: () => Promise<unknown>;
  /** Процесс «Две задачи» и его заявка: первая задача уже сделана. */
  requestId: string;
  finish: (step: string) => Promise<void>;
  status: () => Promise<string>;
}
const PASSWORD = 'проверка-2026';
/** Стенд с работающей компанией и начатой заявкой. */
export async function company(real = false): Promise<Company> {
  const b = await bench('1.0.0', real);
  let cookie = '';
  const call = async <T = any>(method: string, url: string, body?: unknown): Promise<T> => {
    const r = await fetch(`http://127.0.0.1:${b.port}/api${url}`, { method, headers: { 'x-crm': '1', cookie, connection: 'close', ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const set = r.headers.getSetCookie().find((x) => x.startsWith('crm_session='));
    if (set) cookie = set.split(';')[0];
    const out = await r.json();
    assert.ok(r.ok, `${method} ${url}: ${JSON.stringify(out)}`);
    return out as T;
  };
  const task = (id: string): TaskStep => ({ id, kind: 'task', who: { kind: 'starter' }, action: `делает ${id}`, form: [], due: null, late: 'remind', watchers: [] });
  const c: Company = {
    ...b, call, requestId: '', login: () => call('POST', '/login', { login: 'admin', password: PASSWORD }),
    async finish(step) {
      const [t] = await b.sql()<{ id: string }[]>`select id from tasks where request_id = ${c.requestId} and step_id = ${step} and status = 'open'`;
      assert.ok(t, `задача ${step} ждёт`);
      await call('POST', `/tasks/${t.id}/complete`, { data: {} });
    },
    status: async () => (await b.sql()<{ status: string }[]>`select status from requests where id = ${c.requestId}`)[0].status,
  };
  try {
    await b.h.base.create(b.h.names.main);
    const sql = b.sql();
    await migrate(sql);
    await seed(sql, { password: PASSWORD });
    await sql`update users set must_change_password = false`;
    await sql`update rate_sets set sources = '{}'`;
    // Настоящий сервер сразу спросил бы GitHub о новых версиях.
    await sql`insert into settings (key, value) values ('system', '{"source":""}')`;
    await b.h.start();
    await c.login();
    const [kind] = await sql<{ id: string }[]>`select id from process_kinds order by position limit 1`;
    const { id } = await call('POST', '/processes', { kindId: kind.id, name: 'Две задачи', def: { ...emptyDef(), title: 'Проверка', steps: [task('one'), task('two')] } });
    await call('POST', `/processes/${id}/publish`, { rev: 1 });
    c.requestId = (await call('POST', `/processes/${id}/start`, { data: {} })).requestId;
    await c.finish('one');
    return c;
  } catch (e) {
    await b.shut();
    throw e;
  }
}
/** Отпечаток всего содержимого базы: так видно, что возврат вернул её целиком. Не входит то, что сервер меняет сам, пока работает. */
export async function print(sql: Sql): Promise<string> {
  const tables = await sql<{ name: string }[]>`select relname as name from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' and relname <> all('{server_processes,server_problems,sessions,signin_devices,login_attempts,watch_steps}'::name[]) order by 1`;
  const out: string[] = [];
  for (const { name } of tables) out.push(`${name} ${(await sql<{ h: string }[]>`select md5(coalesce(string_agg(t::text, '|' order by t::text), '')) as h from ${sql(name)} t`)[0].h}`);
  return out.join('\n');
}
