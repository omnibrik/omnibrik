// Тестовый стенд: своя пустая база на каждый файл тестов, запросы идут мимо сети.
import { randomBytes } from 'node:crypto';
import { readdirSync, rmSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { after } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.ts';
import { databaseUrl } from '../src/config.ts';
import { drain, runTicks } from '../src/core/events.ts';
import { hashPassword } from '../src/core/security.ts';
import { connect, migrate, type Sql } from '../src/db.ts';
import { providers, ratesIdle } from '../src/modules/finance/providers.ts';
import { hub } from '../src/modules/system/source.ts';
import { seed } from '../src/seed/index.ts';

// Какие адреса трогают проверки: hits.ts.
if (process.env.CRM_HITS) await import('./hits.ts');
// Портить запросы проверки, когда она закончится: every-replay.ts.
const later = process.env.CRM_FUZZ ? await import('./every-replay.ts') : null;

// Источник курсов включён с первого дня, а тестам сеть не нужна: он отвечает, что ничего не знает.
for (const id of Object.keys(providers)) providers[id] = { ...providers[id], load: async (_codes, main) => ({ in: main, prices: {} }), past: async () => [] };
// О новых версиях система сразу спрашивает GitHub. Проверкам и это ни к чему: кому нужно, поднимет свой.
hub.repo = null;

/** Проверки закончились, а процесс не выходит: он называет, что его держит, и выходит сам. Иначе прогон молча висел бы до общего предела времени. */
const LATE = 90_000;
if (process.env.NODE_TEST_CONTEXT && !later) after(() => void setTimeout(() => {
  const open = (process as unknown as { _getActiveHandles: () => { constructor: { name: string }; localPort?: number; remotePort?: number }[] })._getActiveHandles();
  console.error(`Проверки закончились, а процесс не выходит. Его держат: ${[...open.map((x) => [x.constructor.name, x.localPort, x.remotePort].filter(Boolean).join(' ')), ...process.getActiveResourcesInfo()].join(', ')}`);
  process.exit(1);
}, LATE).unref());

const PASSWORD = 'проверка-2026';
let hash: string | undefined;

export interface Reply<T = any> {
  status: number;
  body: T;
}
export interface Client {
  id: string;
  get: <T = any>(url: string) => Promise<Reply<T>>;
  post: <T = any>(url: string, body?: unknown) => Promise<Reply<T>>;
  put: <T = any>(url: string, body?: unknown) => Promise<Reply<T>>;
  patch: <T = any>(url: string, body?: unknown) => Promise<Reply<T>>;
  del: <T = any>(url: string, body?: unknown) => Promise<Reply<T>>;
  /** Для файлов и необычных запросов. */
  cookie: string;
}
export interface TestApp {
  app: FastifyInstance;
  sql: Sql;
  admin: Client;
  /** Создаёт сотрудника с ролями по ключам ('lead', 'junior', …) и сразу входит. */
  user: (o: { roles: string[]; team?: string; name?: string }) => Promise<Client>;
  /** id по ключу или названию: await t.id('bases', 'services'), await t.id('teams', 'Команда 1'). */
  id: (table: 'roles' | 'bases' | 'process_kinds' | 'processes' | 'teams' | 'categories' | 'accounts', name: string) => Promise<string>;
  /** Дождаться обработки всех событий и таймеров. */
  settle: () => Promise<void>;
  close: () => Promise<void>;
}

const OLD = 3 * 3_600_000;
/** Прогон оборвали на середине: от него остались база и папка с файлами. Убирает их следующий прогон, если к ним три часа никто не подходил. */
async function sweep(root: Sql): Promise<void> {
  const [lock] = await root<{ mine: boolean }[]>`select pg_try_advisory_lock(715999) as mine`;
  if (!lock.mine) return;
  try {
    const old = await root<{ name: string }[]>`select datname as name from pg_database d where datname ~ '^crm_test_[0-9a-f]{10}$' and not exists (select 1 from pg_stat_activity a where a.datname = d.datname)
      and (pg_stat_file('base/' || oid || '/PG_VERSION', true)).modification < now() - ${OLD} * interval '1 millisecond' limit 20`;
    for (const { name } of old) await root.unsafe(`drop database if exists ${name}`);
    for (const name of readdirSync(import.meta.dirname).filter((x) => x.startsWith('.files-'))) {
      const dir = resolve(import.meta.dirname, name);
      if (Date.now() - statSync(dir).mtimeMs > OLD) rmSync(dir, { recursive: true, force: true });
    }
  } catch {
    // Прав на чужие базы может не быть, а папку в эту секунду убирает другой прогон. Проверкам это не мешает.
  } finally {
    await root`select pg_advisory_unlock(715999)`;
  }
}

/** Ответ без номеров записей: в случайном номере бывают любые цифры, и проверка «суммы 5000 здесь нет» изредка падала бы сама собой. */
export const noIds = (x: unknown): string => (typeof x === 'string' ? x : JSON.stringify(x)).replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi, '');

/** empty: система без начального наполнения, как перед мастером первого запуска. */
export async function testApp(o: { empty?: boolean } = {}): Promise<TestApp> {
  const name = `crm_test_${randomBytes(5).toString('hex')}`;
  const [root, sql] = [connect(databaseUrl('postgres'), 1), connect(databaseUrl(name), 12)];
  try {
    return await launch(o, name, root, sql);
  } catch (e) {
    // Открытые соединения не дали бы прогону закончиться: он висел бы молча вместо того, чтобы назвать ошибку.
    await sql.end({ timeout: 2 });
    await root.unsafe(`drop database if exists ${name} with (force)`).catch(() => {});
    await root.end({ timeout: 2 });
    throw e;
  }
}
async function launch(o: { empty?: boolean }, name: string, root: Sql, sql: Sql): Promise<TestApp> {
  await sweep(root);
  await root.unsafe(`create database ${name}`);
  await migrate(sql);
  // Проверки считают и в валютах, которых в новой системе сразу нет: их включает человек.
  await sql`insert into currencies (code, name, symbol, digits, position) values ('KZT', null, '₸', 2, 7), ('RUB', null, '₽', 2, 8)`;
  await seed(sql, { password: PASSWORD, empty: o.empty });
  await sql`update users set must_change_password = false`;
  const app = await buildApp(sql);
  await app.ready();
  hash ??= await hashPassword(PASSWORD);

  const client = async (login: string): Promise<Client> => {
    const r = await app.inject({ method: 'POST', url: '/api/login', payload: { login, password: PASSWORD } });
    if (r.statusCode !== 200) throw new Error(`Вход ${login}: ${r.body}`);
    const cookie = String(r.headers['set-cookie']).split(';')[0];
    const [{ id }] = await sql<{ id: string }[]>`select id from users where login = ${login}`;
    const call = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE') => async (url: string, body?: unknown): Promise<Reply> => {
      const x = await app.inject({ method, url: `/api${url}`, headers: { cookie: self.cookie, 'x-crm': '1' }, ...(body === undefined ? {} : { payload: body as object }) });
      // Когда доверие к сеансу растёт, сервер выдаёт ему новый номер. Браузер запомнил бы его сам.
      const next = x.cookies.find((c) => c.name === 'crm_session' && c.value);
      if (next) self.cookie = `crm_session=${next.value}`;
      let parsed: unknown = x.body;
      if (String(x.headers['content-type']).includes('json')) parsed = x.json();
      return { status: x.statusCode, body: parsed };
    };
    const self: Client = { id, cookie, get: call('GET'), post: call('POST'), put: call('PUT'), patch: call('PATCH'), del: call('DELETE') };
    return self;
  };

  let n = 0;
  const stand: TestApp = {
    app,
    sql,
    admin: await client('admin'),
    user: async ({ roles, team, name: title }) => {
      const login = `u${++n}`;
      const [u] = await sql<{ id: string }[]>`insert into users (login, name, password_hash, must_change_password, team_id)
        values (${login}, ${title ?? `Сотрудник ${n}`}, ${hash!}, false, ${team ? sql`(select id from teams where name = ${team})` : null}) returning id`;
      await sql`insert into user_roles (user_id, role_id) select ${u.id}, id from roles where key = any(${roles})`;
      return client(login);
    },
    id: async (table, key) => {
      const [r] = table === 'teams' || table === 'accounts'
        ? await sql<{ id: string }[]>`select id from ${sql(table)} where name = ${key}`
        : await sql<{ id: string }[]>`select id from ${sql(table)} where key = ${key} or name = ${key}`;
      if (!r) throw new Error(`Нет ${table}: ${key}`);
      return r.id;
    },
    settle: async () => {
      for (let i = 0; i < 5; i++) {
        await drain(sql);
        await runTicks(sql);
      }
      await drain(sql);
    },
    close: async () => {
      let odd: unknown;
      await later?.replay(stand).catch((e: unknown) => void (odd = e));
      await ratesIdle();
      await app.close();
      await sql.end({ timeout: 2 });
      await root.unsafe(`drop database ${name} with (force)`);
      await root.end();
      if (odd) throw odd;
    },
  };
  return stand;
}
