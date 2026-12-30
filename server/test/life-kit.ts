// Стенд для life.test.ts: настоящие процессы сервера на своей базе, общие часы, которые можно переводить, сбои и сторонний сервис.
// Работают люди: каждый входит своим паролем и шлёт те же запросы, что браузер. Мимо сервера в базу пишутся только часы.
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttp, type ServerResponse } from 'node:http';
import { createServer, type AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { databaseUrl } from '../src/config.ts';
import { connect, type Sql } from '../src/db.ts';
import { openClock } from '../src/modules/sandbox/clock.ts';

export interface Reply<T = any> {
  /** 0: соединение оборвалось, и чем закончился запрос, неизвестно. */
  status: number;
  body: T;
}
export interface Server {
  n: number;
  port: number;
  child: ChildProcess;
  text: string;
  up: boolean;
  /** Живёт по общим часам. */
  timed: boolean;
  gone: Promise<unknown>;
}
export interface Person {
  id: string;
  login: string;
  name: string;
  password: string;
  cookie: string;
  roles: Set<string>;
  team: string | null;
  works: boolean;
  /** Права меняются прямо сейчас: ответы этой минуты могли собраться по прежним. */
  moving: boolean;
}

/** Случайность с зерном: одно зерно даёт один порядок решений. */
export function chance(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let x = Math.imul(state ^ (state >>> 15), 1 | state);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 2 ** 32;
  };
  const int = (n: number) => Math.floor(next() * n);
  return { next, int, one: <T>(list: readonly T[]): T => list[int(list.length)], odds: (share: number) => next() < share };
}
export type Chance = ReturnType<typeof chance>;

const freePort = () => new Promise<number>((done) => {
  const s = createServer().listen(0, '127.0.0.1', () => {
    const { port } = s.address() as AddressInfo;
    s.close(() => done(port));
  });
});
export async function until<T>(what: string | (() => string), seconds: number, look: () => Promise<T | null | undefined | false> | T | null | undefined | false): Promise<T> {
  // Часы проверки идут как настоящие: переводят только серверы и базу.
  for (const stop = performance.now() + seconds * 1000; performance.now() < stop; await sleep(20)) {
    const x = await look();
    if (x) return x;
  }
  assert.fail(`Не дождались: ${typeof what === 'string' ? what : what()}`);
}

// ——— Сторонний сервис ———

export type Mood = 'fine' | 'slow' | 'error' | 'junk' | 'hang' | 'cut';
/** Чужой сервис с характером: отвечает сразу, медленно, ошибкой, мусором, молчит или рвёт связь. */
export async function service(port = 0) {
  let mood: Mood = 'fine';
  const got: { path: string; body: any; at: number }[] = [];
  const server = createHttp((req, res) => {
    const parts: Buffer[] = [];
    req.on('data', (x) => parts.push(x)).on('error', () => {}).on('end', () => {
      const text = Buffer.concat(parts).toString('utf8');
      let body: any = text;
      try { body = JSON.parse(text); } catch { /* не всё, что приходит, это JSON */ }
      got.push({ path: req.url ?? '', body, at: Date.now() });
      void answer(res, req.url ?? '', body);
    });
  });
  const pages = new Map<string, (body: any) => unknown>();
  async function answer(res: ServerResponse, path: string, body: any) {
    const say = (status: number, x: string) => { res.writeHead(status, { 'content-type': 'application/json' }).end(x); };
    if (mood === 'cut') return void res.destroy();
    if (mood === 'hang') return void setTimeout(() => res.destroy(), 20_000).unref();
    if (mood === 'error') return say(500, '{"error":"болеем"}');
    if (mood === 'junk') return say(200, '<html>\u0000 не JSON {{');
    if (mood === 'slow') await sleep(1500);
    const page = [...pages].find(([start]) => path.startsWith(start))?.[1];
    say(200, JSON.stringify(page ? page(body) : { ok: true }));
  }
  await new Promise<void>((done, fail) => server.on('error', fail).listen(port, '127.0.0.1', done));
  server.unref();
  return {
    url: `http://service.test:${(server.address() as AddressInfo).port}`, got, pages,
    be: (x: Mood) => void (mood = x), mood: () => mood,
    close: () => new Promise<void>((done) => { server.closeAllConnections(); server.close(() => done()); }),
  };
}

// ——— Серверы, база и часы ———

/** Так сервер говорит об оборванной связи с базой. В минуту сбоя это правда, в остальное время ошибка. */
const BROKEN = /CONNECTION_|ECONNRESET|ECONNREFUSED|terminating connection|57P0|Connection terminated|write EPIPE|Связь с базой|CONNECT_TIMEOUT|cannot connect now/;

/** from: готовая компания, которую сложил keep(): её база и порт стороннего сервиса, он записан в процессах. */
export async function openLife(o: { start: Date; log?: boolean; from?: { name: string; port: number; ahead: number; files: string } }) {
  const name = `crm_test_${randomBytes(5).toString('hex')}`;
  const dir = mkdtempSync(resolve(import.meta.dirname, '.files-'));
  // Ключ, которым закрыты пароли и секреты, лежит в папке данных.
  if (o.from) cpSync(o.from.files, dir, { recursive: true });
  const root = connect(databaseUrl('postgres'), 1);
  await root.unsafe(`create database ${name}${o.from ? ` template ${o.from.name}` : ''}`);
  await root.unsafe(`alter database ${name} set search_path = public, copy, pg_catalog`);
  // Одно соединение: его видно по номеру, и обрывы его не задевают.
  const sql = connect(databaseUrl(name), 1);
  const real = Date;
  // Готовая компания живёт дальше с того мига, на котором её сложили.
  let ahead = o.from ? o.from.ahead - real.now() : o.start.getTime() - real.now();
  if (!o.from) await openClock(sql);
  // Проверка сама живёт по настоящим часам, openClock их не сдвинул: в базе пока ноль.
  await sql`update copy.clock set shift = make_interval(secs => ${ahead / 1000})`;
  const [{ pid: own }] = await sql<{ pid: number }[]>`select pg_backend_pid() as pid`;

  const servers: Server[] = [];
  const outside = await service(o.from?.port);
  let n = 0;
  /** До этого мига ответы и журнал могут говорить об оборванной связи. */
  let trouble = 0;
  const shaken = (ms = 4000) => void (trouble = Math.max(trouble, performance.now() + ms));
  const calm = () => performance.now() > trouble && (!servers.length || servers.some((s) => s.up));
  /** Строки журнала сервера, которых быть не должно. */
  const bad: string[] = [];
  const now = () => real.now() + ahead;

  async function up(more: Record<string, string> = {}): Promise<Server> {
    const port = await freePort();
    const child = spawn(process.execPath, ['--expose-gc', '--max-old-space-size=700', '--import', pathToFileURL(resolve(import.meta.dirname, 'life-clock.ts')).href, resolve(import.meta.dirname, '../src/main.ts')], {
      env: { ...process.env, CRM_DB: name, CRM_DATA: dir, CRM_PORT: String(port), CRM_PROCESSES: '1', CRM_DB_POOL: '6', CRM_TRUST_PROXY: '1', ...more }, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true,
    });
    const s: Server = { n: ++n, port, child, text: '', up: false, timed: false, gone: new Promise((done) => child.on('exit', done)) };
    child.on('error', () => {});
    // С этого мига процесс живёт по общим часам: их переводят вместе с остальными, даже если он ещё не принимает запросы.
    child.on('message', async (m: { life?: string }) => {
      if (m?.life !== 'hello') return;
      await turning;
      s.child.send({ life: 'start', ahead }, () => {});
      s.timed = true;
    });
    child.stdout!.on('data', (x) => (s.text += x));
    child.stderr!.setEncoding('utf8').on('data', (x: string) => {
      s.text += x;
      if (o.log) process.stderr.write(x);
      // Базу пробной копии удаляют вместе с копией: её процесс может успеть написать об оборванной связи.
      if ((calm() && !x.includes('[копия]')) || !BROKEN.test(x)) bad.push(`сервер ${s.n}: ${x.slice(0, 1800)}`);
    });
    child.on('exit', () => (s.up = s.timed = false));
    servers.push(s);
    await until(() => `сервер не запустился:\n${s.text.slice(-3000)}`, 90, () => {
      if (child.exitCode !== null) assert.fail(`сервер не запустился:\n${s.text.slice(-3000)}`);
      return /Сервер работает/.test(s.text);
    });
    s.up = true;
    return s;
  }
  const alive = () => servers.filter((s) => s.up);
  /** Питание пропало: процесс не успевает ничего сказать и доделать. */
  async function kill(s: Server): Promise<void> {
    shaken();
    s.up = s.timed = false;
    s.child.kill('SIGKILL');
    await s.gone;
  }
  async function stop(s: Server): Promise<void> {
    const from = performance.now();
    s.up = s.timed = false;
    if (s.child.exitCode === null && s.child.connected) s.child.send('stop');
    const timer = setTimeout(() => s.child.kill('SIGKILL'), 28_000);
    await s.gone;
    clearTimeout(timer);
    if (performance.now() - from > 10_000) bad.push(`сервер ${s.n} останавливался ${Math.round((performance.now() - from) / 1000)} с: ${s.text.slice(-300)}`);
  }
  /** Обрывает соединения со своей базой: все или часть. */
  async function cut(share = 1): Promise<number> {
    shaken();
    const r = await root<{ pid: number }[]>`select pid, pg_terminate_backend(pid) from pg_stat_activity where datname = ${name} and pid <> ${own} and random() < ${share}`;
    return r.length;
  }
  /** Сказать всем процессам и дождаться ответа каждого. */
  const ask = <T>(list: Server[], m: object, want: string): Promise<T[]> => Promise.all(list.map((s) => new Promise<T>((done, fail) => {
    const hear = (x: any) => { if (x?.life === want) { s.child.off('message', hear); s.child.off('exit', lost); done(x); } };
    const lost = () => { s.child.off('message', hear); fail(new Error('процесс исчез')); };
    s.child.on('message', hear).on('exit', lost).send(m, () => {});
  })));
  let turns = 0;
  /** Переводит часы вперёд у базы и серверов в один миг, когда никто ничего не делает. */
  let turning: Promise<void> = Promise.resolve();
  const move = (to: Date | number): Promise<void> => (turning = turnClocks(to));
  async function turnClocks(to: Date | number): Promise<void> {
    const next = Math.max(ahead, Number(to) - real.now());
    for (;;) {
      const file = resolve(dir, `turn-${++turns}`);
      const list = servers.filter((s) => s.timed);
      const free = ask(list, {}, 'free').catch(() => {});
      await ask(list, { life: 'hold', file }, 'held');
      const [{ busy }] = await sql<{ busy: number }[]>`select count(*)::int as busy from pg_stat_activity where datname = ${name} and pid <> ${own} and (xact_start is not null or state = 'active')`;
      if (!busy) {
        const by = `${(next - ahead) / 1000} seconds`;
        await sql.begin(async (tx) => {
          await tx`update copy.clock set shift = make_interval(secs => ${next / 1000})`;
          // Входить паролем каждое утро незачем: сеанс живёт дальше, а недавнее подтверждение входа стареет, как у всех.
          await tx`update sessions set created_at = created_at + ${by}::interval, seen_at = seen_at + ${by}::interval, expires_at = expires_at + ${by}::interval, second_at = second_at + ${by}::interval`;
        });
        ahead = next;
      }
      writeFileSync(`${file}.new`, String(ahead));
      renameSync(`${file}.new`, file);
      await free;
      rmSync(file, { force: true });
      if (!busy) return;
      await sleep(15);
    }
  }
  const memory = async () => (await ask<{ heap: number }>(alive(), { life: 'memory' }, 'memory')).map((x, i) => ({ n: alive()[i].n, heap: x.heap }));

  /** Один запрос к случайному живому процессу. address: откуда пришёл человек без входа. */
  let turn = 0;
  async function send(method: string, url: string, x: { cookie?: string; body?: unknown; address?: string; on?: Server; headers?: Record<string, string>; form?: FormData } = {}): Promise<Reply & { ms: number; cookies: string[] }> {
    const list = alive();
    const s = x.on ?? list[turn++ % Math.max(1, list.length)];
    const from = performance.now();
    if (!s) return { status: 0, body: null, ms: 0, cookies: [] };
    try {
      const r = await fetch(`http://127.0.0.1:${s.port}${url.startsWith('/api') ? '' : '/api'}${url}`, {
        method, signal: AbortSignal.timeout(60_000),
        headers: { 'x-crm': '1', connection: 'close', ...(x.cookie ? { cookie: x.cookie } : {}), ...(x.address ? { 'x-forwarded-for': x.address } : {}), ...(x.body === undefined ? {} : { 'content-type': 'application/json' }), ...x.headers },
        ...(x.form ? { body: x.form } : x.body === undefined ? {} : { body: JSON.stringify(x.body) }),
      });
      const text = await r.text();
      let body: any = text;
      if (r.headers.get('content-type')?.includes('json')) body = JSON.parse(text);
      return { status: r.status, body, ms: performance.now() - from, cookies: r.headers.getSetCookie() };
    } catch (e) {
      const cause = (e as { cause?: { code?: string; message?: string }; name?: string });
      return { status: 0, body: { error: { code: 'lost', message: `${cause.name} ${cause.cause?.code ?? cause.cause?.message ?? ''}` } }, ms: performance.now() - from, cookies: [] };
    }
  }

  async function close(): Promise<void> {
    await Promise.all(servers.map((s) => (s.up ? stop(s) : s.child.exitCode === null && s.child.kill('SIGKILL'))));
    await outside.close();
    await sql.end({ timeout: 2 });
    await root.unsafe(`drop database if exists ${name}_copy with (force)`);
    await root.unsafe(`drop database ${name} with (force)`);
    await root.end();
    rmSync(dir, { recursive: true, force: true });
  }
  /** Складывает компанию в базу с этим именем, чтобы следующие зёрна начинали с неё. */
  async function keep(as: string, files: string): Promise<{ name: string; port: number; ahead: number; files: string }> {
    await Promise.all(alive().map(stop));
    await sql`update server_processes set seen_at = seen_at - interval '1 hour'`;
    await sql.end();
    await root.unsafe(`drop database if exists ${as} with (force)`);
    await root.unsafe(`create database ${as} template ${name}`);
    rmSync(files, { recursive: true, force: true });
    cpSync(dir, files, { recursive: true });
    return { files, name: as, port: Number(new URL(outside.url).port), ahead: now() };
  }
  const password = () => /[:].*[:]\s*(\S+)\s*$/s.exec(readFileSync(resolve(dir, 'admin.txt'), 'utf8'))![1];
  return { name, dir, sql, root, outside, servers, alive, up, kill, stop, cut, move, now, memory, send, close, keep, bad, calm, shaken, firstPassword: password };
}
export type Stand = Awaited<ReturnType<typeof openLife>>;
export type { Sql };
