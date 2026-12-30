// Процесс пробной копии: рабочий сервер запускает его сам, разговаривает с ним по местному каналу и останавливает после простоя.
// Процессов у рабочего сервера бывает несколько, а копия одна. Запускает её тот, кто держит замок copy, остальные берут адрес из базы.
// Что бы ни случилось с копией, рабочий сервер получает отсюда только понятную ошибку.
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import type { Json } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { config, root } from '../../config.ts';
import { hear, hold, tellAll, type Hold } from '../../core/bus.ts';
import { AppError } from '../../core/errors.ts';
import { openSecret, sealSecret } from '../../core/security.ts';
import type { Sql } from '../../db.ts';
import { markUsed } from './store.ts';

/** Сколько копия работает без дела. */
export const idle = { ms: 30 * 60_000 };
const START = 60_000;
/** Столько падений за столько времени: дальше копия сама не поднимается. */
const CRASHES = 3;
const WINDOW = 5 * 60_000;

export const INNER = 'x-crm-copy';
export const copyDir = (): string => resolve(config.dataDir, 'copy');

/** Замок держит тот процесс, который копию запустил. Процесс исчез: база отпускает замок сама, и копию запустит другой. */
const LOCK = 'copy';
interface Place {
  pipe: string;
  secret: string;
}
interface Running extends Place {
  child: ChildProcess;
  ready: Promise<void>;
  up: boolean;
}
/** Копия, которую запустил этот процесс. */
let now: Running | null = null;
/** Копия, которую запустил другой процесс. */
let far: Place | null = null;
let base: Sql | null = null;
let used = 0;
let stopping = false;
const crashes: number[] = [];
let last = '';
/** Кто ждёт запуска, не запуская сам: открытые вкладки с живыми обновлениями. */
const sleepers = new Set<() => void>();

const wakeAll = () => {
  for (const wake of sleepers) wake();
  sleepers.clear();
};
const down = (text: string) => new AppError(503, 'copy_down', text);
export const isUp = (): boolean => !!now?.up || !!far;

async function find(): Promise<void> {
  if (now || !base) return void (far = null);
  const [c] = await base<{ pipe: string | null; secret: Uint8Array | null }[]>`select pipe, secret from sandbox_copy`;
  const secret = c?.secret && readable(c.secret);
  far = !now && c?.pipe && secret ? { pipe: c.pipe, secret } : null;
  if (far) wakeAll();
}
/** Адрес, оставшийся от сервера с другим ключом, уже ничей: из-за него сервер не должен отказаться запускаться. */
function readable(sealed: Uint8Array): string | null {
  try {
    return openSecret(sealed);
  } catch {
    return null;
  }
}
/** Рабочий сервер запустился: дальше этот процесс знает, где копия. */
export async function open(sql: Sql): Promise<void> {
  base = sql;
  // Прошлый запуск мог оборваться и оставить адрес, по которому никто не ответит.
  await abandoned(sql);
  await find();
}
/** Копию никто не держит: записанный адрес уже ничей. */
async function abandoned(sql: Sql): Promise<boolean> {
  const mine = await hold(sql, LOCK);
  if (!mine) return false;
  await sql`update sandbox_copy set pipe = null, secret = null where pipe is not null`;
  await mine.release();
  return true;
}
hear('copy-up', find, { again: true });
hear('copy-down', () => void (far = null));
hear('copy-stop', () => halt());
hear('copy-crash', () => void crashes.push(Date.now()));
hear('copy-forgive', () => void (crashes.length = 0));

/** Адрес базы копии на том же сервере PostgreSQL. */
export const copyUrl = (sql: Sql, name: string): string => {
  const o = (sql as unknown as { options: { host: string[]; port: number[]; user: string; pass: string | null; path?: string } }).options;
  const who = `${encodeURIComponent(o.user)}${o.pass ? `:${encodeURIComponent(o.pass)}` : ''}`;
  return o.path ? `postgres://${who}@localhost/${name}?host=${encodeURIComponent(o.path.replace(/\/\.s\.PGSQL\.\d+$/, ''))}` : `postgres://${who}@${o.host.map((h, i) => `${h.includes(':') ? `[${h}]` : h}:${o.port[i] ?? o.port[0]}`).join(',')}/${name}`;
};

function start(sql: Sql, db: string, mine: Hold): Running {
  const secret = randomBytes(24).toString('hex');
  const id = randomBytes(6).toString('hex');
  // Канал вместо порта: к нему не подключиться по сети, и он не займёт чужой порт.
  const pipe = process.platform === 'win32' ? `\\\\.\\pipe\\crm-copy-${id}` : resolve(tmpdir(), `crm-copy-${id}.sock`);
  mkdirSync(copyDir(), { recursive: true });
  // Чужие переменные окружения копии не нужны: среди них бывают ключи.
  const env = Object.fromEntries(['PATH', 'Path', 'HOME', 'USERPROFILE', 'SYSTEMROOT', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'TMPDIR', 'TZ', 'LANG', 'ProgramFiles', 'PGSSLMODE', 'CRM_OFFICE'].flatMap((k) => (process.env[k] === undefined ? [] : [[k, process.env[k]]])));
  const child = spawn(process.execPath, ['--max-old-space-size=512', '--import', pathToFileURL(resolve(root, 'server/src/core/outside-lock.ts')).href, resolve(root, 'server/src/main.ts')], {
    cwd: root, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    env: { ...env, DATABASE_URL: copyUrl(sql, db), CRM_SANDBOX: '1', CRM_DATA: copyDir(), CRM_TRUST_PROXY: '1', CRM_URL: config.publicUrl, CRM_INNER_HOSTS: config.innerHosts.join(','), CRM_COPY_PIPE: pipe, CRM_COPY_SECRET: secret } as NodeJS.ProcessEnv,
  });
  const r: Running = { child, pipe, secret, up: false, ready: Promise.resolve() };
  // Замок потерян вместе со связью: копию уже мог запустить другой процесс, а двух быть не должно.
  mine.gone.addEventListener('abort', () => child.kill('SIGKILL'), { once: true });
  child.stderr!.setEncoding('utf8').on('data', (text: string) => {
    last = `${last}${text}`.slice(-4000);
    process.stderr.write(text.replace(/^(?=.)/gm, '[копия] '));
  });
  r.ready = new Promise<void>((done, fail) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      fail(down(tr('Пробная копия не запустилась за минуту. Попробуйте ещё раз')));
    }, START);
    child.on('message', (m) => {
      if (m !== 'ready') return;
      clearTimeout(timer);
      sql`update sandbox_copy set pipe = ${pipe}, secret = ${sealSecret(secret)}`.then(() => {
        r.up = true;
        wakeAll();
        tellAll('copy-up');
        done();
      }, fail);
    });
    child.on('error', (e) => {
      last = e.message;
      clearTimeout(timer);
      if (now === r) now = null;
      fail(down(tr('Пробную копию не удалось запустить')));
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      const own = stopping;
      if (!own) console.error(tr('Пробная копия остановилась сама, код {code}', { code: code ?? '' }));
      // Сначала адрес, потом замок: взявший замок не должен увидеть прежний адрес.
      void sql`update sandbox_copy set pipe = null, secret = null where pipe = ${pipe}`.catch(() => {}).then(() => mine.release()).catch(() => {}).then(() => {
        if (now === r) now = null;
        tellAll('copy-down');
        if (!own) tellAll('copy-crash');
        fail(down(tr('Пробная копия остановилась с ошибкой. Рабочая система не задета')));
      });
    });
  });
  r.ready.catch(() => {});
  return r;
}

/** Копия, готовая отвечать. Если она спит, будит её. */
export async function awake(sql: Sql, db: string): Promise<Place> {
  used = Date.now();
  await markUsed(sql);
  for (const until = Date.now() + START + 10_000; ; await sleep(50 + Math.random() * 100)) {
    if (now) {
      const r = now;
      await r.ready;
      return r;
    }
    if (far) return far;
    const mine = await hold(sql, LOCK);
    if (mine) {
      while (crashes.length && crashes[0] < Date.now() - WINDOW) crashes.shift();
      if (crashes.length >= CRASHES) {
        await mine.release();
        throw down(tr('Пробная копия несколько раз подряд остановилась с ошибкой. Рабочая система не задета. Начните копию заново'));
      }
      stopping = false;
      now = start(sql, db, mine);
    } else {
      // Её запускает другой процесс.
      await find();
      if (!now && !far && Date.now() > until) throw down(tr('Пробная копия не запустилась за минуту. Попробуйте ещё раз'));
    }
  }
}
/** По записанному адресу никто не ответил. Если хозяин копии исчез, следующий запрос запустит её заново. */
export async function lost(sql: Sql, place: Place): Promise<void> {
  if (far?.pipe !== place.pipe) return;
  far = null;
  await abandoned(sql);
}
/** Ждёт, пока копию разбудит кто-то другой. */
export function whenUp(signal: AbortSignal): Promise<void> {
  if (isUp()) return Promise.resolve();
  return new Promise((done) => {
    sleepers.add(done);
    signal.addEventListener('abort', () => {
      sleepers.delete(done);
      done();
    }, { once: true });
  });
}
export const touch = (): void => void (used = Date.now());

/** Останавливает копию, если её запустил этот процесс. */
async function halt(): Promise<void> {
  const r = now;
  if (!r) return;
  stopping = true;
  await new Promise<void>((done) => {
    const timer = setTimeout(() => r.child.kill('SIGKILL'), 8000);
    r.child.once('exit', () => {
      clearTimeout(timer);
      done();
    });
    if (r.child.connected) r.child.send('stop', () => {});
    else r.child.kill();
  });
  await r.ready.catch(() => {});
  while (now === r) await sleep(10);
}
/** Останавливает копию, какой бы процесс её ни запустил, и ждёт, пока её не станет. */
export async function stop(sql: Sql): Promise<void> {
  await halt();
  for (const until = Date.now() + 15_000; !(await abandoned(sql)); await sleep(100)) {
    if (Date.now() > until) throw down(tr('Пробная копия не останавливается. Повторите через минуту'));
    tellAll('copy-stop');
  }
  far = null;
}
/** Рабочий сервер останавливается. */
export async function close(): Promise<void> {
  wakeAll();
  await halt();
  base = far = null;
}
/** Копию пересоздали: прошлые падения к ней не относятся. */
export const forgive = (): void => tellAll('copy-forgive');
/** Вызывается каждые несколько секунд. */
export async function rest(sql: Sql): Promise<void> {
  if (!now?.up || Date.now() - used <= idle.ms) return;
  // В копии могли работать через другой процесс: он отмечает это в базе.
  const [c] = await sql<{ busy: boolean }[]>`select used_at > now() - make_interval(secs => ${idle.ms / 1000}) as busy from sandbox_copy`;
  if (!c?.busy) await halt();
  else used = Date.now() - idle.ms + Math.min(idle.ms, 60_000);
}

/** Внутренний разговор рабочего сервера с копией. Снаружи эти адреса закрыты: слово знают только они двое. */
export async function ask<T = Json>(sql: Sql, db: string, method: string, url: string, body?: unknown, timeout = 60_000): Promise<T> {
  const r = await awake(sql, db);
  const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
  const { status, text } = await new Promise<{ status: number; text: string }>((done, fail) => {
    const req = http.request({ socketPath: r.pipe, method, path: `/api/sandbox${url}`, timeout, headers: { [INNER]: r.secret, 'x-crm': '1', ...(payload ? { 'content-type': 'application/json', 'content-length': payload.length } : {}) } }, (res) => {
      const parts: Buffer[] = [];
      res.on('data', (x: Buffer) => parts.push(x)).on('end', () => done({ status: res.statusCode ?? 502, text: Buffer.concat(parts).toString('utf8') })).on('error', fail);
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', fail);
    req.end(payload ?? undefined);
  }).catch(async () => {
    await lost(sql, r);
    throw down(tr('Пробная копия не ответила. Рабочая система не задета, попробуйте ещё раз'));
  });
  used = Date.now();
  const answer = text ? (JSON.parse(text) as { error?: { code: string; message: string; fields?: Record<string, string> } }) : null;
  if (status >= 400) throw new AppError(status, answer?.error?.code ?? 'copy', answer?.error?.message ?? tr('Пробная копия ответила ошибкой'), answer?.error?.fields);
  return answer as T;
}
/** Обрывает копию, как это сделала бы нехватка памяти. Нужно тестам. */
export const crash = (): void => void now?.child.kill('SIGKILL');
