// Стенд коробки: настоящие процессы, постоянный (deploy/box.ts), помощник и сама CRM. Образ здесь это папка с программой.
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { emptyDef, type TaskStep } from '@crm/shared/process';
import type { Backup, Job, SystemFile } from '@crm/shared/upgrade/system';
import { basesFor } from '../../deploy/lib/box-hands.ts';
import type { Mark } from '../../deploy/lib/box.ts';
import { packRelease } from '../scripts/release/pack.ts';
import { filesIn, PROGRAM } from '../scripts/release/stage.ts';
import { databaseUrl, root } from '../src/config.ts';
import { connect, migrate, type Sql } from '../src/db.ts';
import { seed } from '../src/seed/index.ts';
import { freePort, newKey } from './upgrade-kit.ts';

const PASSWORD = 'проверка-2026';
export interface BoxStand {
  dir: string;
  /** Рабочая база и соседние. */
  names: ReturnType<typeof basesFor>;
  root: Sql;
  log: () => string;
  /** Кладёт на место образа программу этой версии с добавленными миграциями. */
  image: (version: string, migrations?: Record<string, string>) => void;
  /** Собирает выпуск и кладёт туда, куда его кладёт CRM. */
  release: (version: string, migrations: Record<string, string>) => Promise<string>;
  up: () => Promise<void>;
  down: () => Promise<void>;
  /** Выключили свет: никто ничего не успел закончить. */
  kill: () => Promise<void>;
  call: <T = any>(method: string, url: string, body?: unknown) => Promise<T>;
  login: () => Promise<unknown>;
  version: () => Promise<string>;
  /** Просьба к службе. wait: дождаться ответа. */
  ask: (a: object, wait?: boolean) => Promise<Job>;
  until: (what: string, ok: () => unknown, seconds?: number) => Promise<void>;
  read: <T>(name: string) => T | null;
  mark: () => Mark;
  state: () => SystemFile;
  backups: () => Backup[];
  history: () => Job[];
  /** Что видели люди во время перехода. */
  seen: Set<string>;
  /** Что вместо CRM отвечала программам служба, по порядку. */
  said: () => string[];
  /** Заявка «Две задачи», первая задача ждёт. */
  start: () => Promise<void>;
  status: () => Promise<string>;
  shut: () => Promise<void>;
}

export async function boxStand(): Promise<BoxStand> {
  const key = newKey();
  const main = `crm_test_${randomBytes(5).toString('hex')}`;
  const names = basesFor(main);
  const dir = mkdtempSync(resolve(import.meta.dirname, '.files-'));
  mkdirSync(resolve(dir, 'data'));
  const port = await freePort();
  const rootSql = connect(databaseUrl('postgres'), 1);
  let box: ChildProcess | null = null;
  let log = '';
  let cookie = '';
  let requestId = '';
  const seen = new Set<string>();
  const said: string[] = [];
  const wipe = (path: string) => rmSync(path, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });

  const read = <T>(name: string): T | null => {
    try {
      return JSON.parse(readFileSync(resolve(dir, 'data/system', name), 'utf8')) as T;
    } catch {
      return null;
    }
  };
  // Предел с запасом: на занятой машине переход идёт минуту и больше, а ждать лишнего не приходится.
  const until = async (what: string, ok: () => unknown, seconds = 300): Promise<void> => {
    for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(100)) if (await ok()) return;
    throw new Error(`Не дождались: ${what}\n${log.slice(-3000)}`);
  };
  const look = async (path: string): Promise<void> => {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, { headers: { connection: 'close' } }).catch(() => null);
    if (r?.status !== 503) return;
    const text = await r.text();
    // В миг остановки за страницу отвечает ещё сама CRM: «закрываюсь». Такой ответ живёт доли секунды.
    if (/"statusCode":503/.test(text)) return;
    const page = /Обновляемся/.test(text);
    if (!page) said.push(text);
    seen.add(`${path} ${r.headers.get('content-type')} ${page ? 'страница' : 'ответ программе'}`);
  };
  const healthy = async (): Promise<boolean> => {
    const r = await fetch(`http://127.0.0.1:${port}/api/health`, { headers: { connection: 'close' } }).catch(() => null);
    if (r?.status === 503) said.push(await r.text().catch(() => ''));
    return !!r?.ok;
  };
  const withBase = async <T>(work: (sql: Sql) => Promise<T>): Promise<T> => {
    const sql = connect(databaseUrl(main), 3);
    try {
      return await work(sql);
    } finally {
      await sql.end({ timeout: 2 });
    }
  };
  const history = () => read<Job[]>('state/history.json') ?? [];
  const call: BoxStand['call'] = async (method, url, body) => {
    const r = await fetch(`http://127.0.0.1:${port}/api${url}`, { method, headers: { 'x-crm': '1', cookie, connection: 'close', ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const set = r.headers.getSetCookie().find((x) => x.startsWith('crm_session='));
    if (set) cookie = set.split(';')[0];
    const out = await r.json();
    assert.ok(r.ok, `${method} ${url}: ${JSON.stringify(out)}`);
    return out as never;
  };

  await rootSql.unsafe(`create database ${main}`);
  // Базу вела прежняя версия без службы обновлений.
  await withBase(async (sql) => {
    await migrate(sql);
    await seed(sql, { password: PASSWORD });
    await sql`update users set must_change_password = false`;
    await sql`update rate_sets set sources = '{}'`;
    // Настоящий сервер сразу спросил бы GitHub о новых версиях.
    await sql`insert into settings (key, value) values ('system', '{"source":""}')`;
  });

  const stand: BoxStand = {
    dir, names, root: rootSql, log: () => log, read, until, seen, said: () => said.filter(Boolean), history, call,
    image(version, migrations = {}) {
      wipe(resolve(dir, 'image'));
      for (const [path, from] of filesIn(root, PROGRAM)) cpSync(from, resolve(dir, 'image', path));
      for (const [name, text] of Object.entries(migrations)) writeFileSync(resolve(dir, 'image/server/migrations', name), text);
      for (const name of ['CHANGELOG.md', 'CHANGELOG.ru.md']) writeFileSync(resolve(dir, 'image', name), `# News\n\n## ${version}, 2027-01-01\n\nCheck\n`);
    },
    async release(version, migrations) {
      const files = new Map<string, string | Buffer>(filesIn(root, PROGRAM));
      for (const [name, text] of Object.entries(migrations)) files.set(`server/migrations/${name}`, Buffer.from(text));
      mkdirSync(resolve(dir, 'data/releases'), { recursive: true });
      const name = `crm-${version}.tar`;
      await packRelease({ version, date: '2027-01-01', from: '1.0.0', platform: 'test-x64', node: '26.0.0', news: { en: [{ version, date: '2027-01-01', about: 'Check', parts: [] }] }, migrations: [], files, exec: () => false, links: {}, install: Buffer.from('#!/bin/sh\n') }, resolve(dir, 'data/releases', name), key.secret);
      return name;
    },
    async up() {
      const child = spawn(process.execPath, [resolve(dir, 'image/deploy/box.ts')], {
        cwd: resolve(dir, 'image'), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        env: { ...process.env, NODE_TEST_CONTEXT: undefined, DATABASE_URL: databaseUrl(main), CRM_DATA: resolve(dir, 'data'), CRM_PORT: String(port), CRM_DB_POOL: '4', CRM_SEED: 'full', CRM_BOX_WORK: resolve(import.meta.dirname, 'box-helper.ts'), BOX_KEY: key.open },
      });
      for (const x of [child.stdout!, child.stderr!]) x.on('data', (d) => (log += d));
      box = child;
      await until('CRM ответила', () => {
        assert.equal(child.exitCode, null, log.slice(-3000));
        return healthy();
      });
    },
    async down() {
      const child = box;
      box = null;
      if (!child || child.exitCode !== null || child.signalCode !== null) return;
      const gone = new Promise((done) => child.on('exit', done));
      child.send('stop');
      await gone;
    },
    async kill() {
      const child = box!;
      box = null;
      const gone = new Promise((done) => child.on('exit', done));
      child.kill('SIGKILL');
      await gone;
      // Дети замечают, что хозяина нет, и уходят сами. CRM успевает закончить начатое.
      await until('порт свободен', () => fetch(`http://127.0.0.1:${port}/`).then(() => false, () => true), 60);
    },
    login: () => call('POST', '/login', { login: 'admin', password: PASSWORD }),
    version: async () => (await call('GET', '/system/version')).version,
    async ask(a, wait = true) {
      const id = randomUUID();
      mkdirSync(resolve(dir, 'data/ask'), { recursive: true });
      writeFileSync(resolve(dir, 'data/ask', `${id}.json`), JSON.stringify({ id, by: 'Анна', ...a }));
      if (wait) await until('служба закончила', async () => {
        await Promise.all([look('/'), look('/api/me')]);
        return history().some((j) => j.id === id);
      });
      return history().find((j) => j.id === id)!;
    },
    mark: () => read<Mark>('box.json')!,
    state: () => read<SystemFile>('state/state.json')!,
    backups: () => read<Backup[]>('state/backups.json') ?? [],
    async start() {
      const task = (id: string): TaskStep => ({ id, kind: 'task', who: { kind: 'starter' }, action: `делает ${id}`, form: [], due: null, late: 'remind', watchers: [] });
      const [kind] = (await call('GET', '/directory')).kinds;
      const { id } = await call('POST', '/processes', { kindId: kind.id, name: 'Две задачи', def: { ...emptyDef(), title: 'Проверка', steps: [task('one'), task('two')] } });
      await call('POST', `/processes/${id}/publish`, { rev: 1 });
      requestId = (await call('POST', `/processes/${id}/start`, { data: {} })).requestId;
    },
    status: () => withBase(async (sql) => (await sql<{ status: string }[]>`select status from requests where id = ${requestId}`)[0].status),
    async shut() {
      await stand.down();
      for (const name of Object.values(names)) await rootSql.unsafe(`drop database if exists ${name} with (force)`);
      await rootSql.end({ timeout: 2 });
      wipe(dir);
    },
  };
  return stand;
}
/** Миграции выдуманных версий. Каждая следующая знает прежние. */
export const FIRST = { '2000_first.sql': 'create table first_extra (id int);' };
export const NEXT = { ...FIRST, '2001_next.sql': 'create table next_extra (id int);' };
