// Запуск CRM там, где нет systemd: в Docker или в своей папке на сервере.
//   node deploy/box.ts
// Держит CRM работающей, на время перехода сам показывает страницу «Обновляемся» и будит помощника (box-work.ts) по просьбе CRM или раз в 15 минут.
// Умеет мало намеренно: в Docker он меняется только вместе с образом, а вся работа службы приходит с новой версией CRM.
// Нет программ pg_dump и pg_restore: копий и обновлений кнопкой не будет, остальное работает как обычно.
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { tr } from '@crm/shared/i18n';
import type { BridgeNet, BridgesFile } from '@crm/shared/upgrade/bridges';
import { FINAL } from './lib/bridge-files.ts';
import { boxOf, crmEnv, findTools, nodeOf, programNow, readMark, speak, toolOf, type Box } from './lib/box.ts';

const b: Box = (() => {
  try {
    return boxOf();
  } catch (e) {
    // База не запущена или пользователь назван с ошибкой: понятной строки достаточно.
    console.error((e as Error).message);
    process.exit(1);
  }
})();
speak(b.root);
/** Другой помощник нужен только проверкам. */
const helper = process.env.CRM_BOX_WORK;
const boot = randomUUID();
const PATIENCE = 35_000;
const ROUND = 15 * 60_000;

let crm: ChildProcess | null = null;
/** Помощники. Обычно один, а настройку упавшему мосту собирает ещё один, короткий. */
const works = new Set<ChildProcess>();
let door: Server | null = null;
/** Идёт переход: вместо CRM отвечает страница «Обновляемся». */
let closed = true;
let stopping = false;
/** Отвечала ли CRM хоть раз с этого запуска. */
let worked = false;
let off: string | null = helper || findTools() ? null : 'tools';

// ——— Страница «Обновляемся» ———

const page = readFileSync(resolve(b.root, 'deploy/files/updating.html'));
/** first: с этого запуска CRM ещё не отвечала. По нему проверка контейнера в Dockerfile отличает первый запуск от обновления. */
const answer = () => JSON.stringify({ error: { code: 'updating', message: tr('CRM обновляется. Обычно это занимает несколько минут') }, first: !worked });
async function show(): Promise<void> {
  if (door || crm || stopping) return;
  const server = createServer((req, res) => {
    // Программе нужен JSON, человеку страница.
    const program = /^\/(api\/|mcp\b|\.well-known\/)/.test(req.url ?? '');
    res.writeHead(503, { 'content-type': program ? 'application/json; charset=utf-8' : 'text/html; charset=utf-8', 'retry-after': '20', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', connection: 'close' });
    res.end(program ? answer() : page);
  });
  door = server;
  await new Promise<void>((done, fail) => server.once('error', fail).listen(b.port, b.host, done));
}
async function hide(): Promise<void> {
  const server = door;
  door = null;
  if (!server) return;
  await new Promise<void>((done) => {
    server.close(() => done());
    server.closeAllConnections();
  });
}

// ——— CRM ———

const near = b.host === '0.0.0.0' || b.host === '::' ? '127.0.0.1' : b.host;
const healthy = () => fetch(`http://${near.includes(':') ? `[${near}]` : near}:${b.port}/api/health`, { signal: AbortSignal.timeout(4000) }).then((r) => r.ok, () => false);
let startedAt = 0;
let fails = 0;
/** Запускает нынешнюю версию и ждёт её ответа. limit: секунд. Без него сколько угодно: первый перевод большой базы занимает минуты. */
async function start(limit = Infinity): Promise<void> {
  await hide();
  const at = await programNow(b);
  startedAt = Date.now();
  // В контейнере с мостом файлы CRM видит только она сама.
  const usual = b.bridge ? process.umask(0o077) : null;
  const child = spawn(nodeOf(at), [resolve(at, 'server/src/main.ts')], { ...(b.user ?? {}), cwd: at, env: crmEnv(b, off), stdio: ['ignore', 'inherit', 'inherit', 'ipc'], windowsHide: true });
  if (usual !== null) process.umask(usual);
  crm = child;
  child.on('error', (e) => console.error(e));
  // Событие close приходит и тогда, когда программу не удалось даже запустить.
  child.on('close', (code, signal) => fell(child, signal ?? code));
  for (const end = startedAt + limit * 1000; Date.now() < end; await sleep(250)) {
    if (stopping) return;
    if (crm !== child) throw new Error(tr('CRM остановилась, не успев запуститься. Причина в её журнале'));
    if (!(await healthy())) continue;
    worked = true;
    bridgesUp();
    return;
  }
  throw new Error(tr('CRM запустилась, но не отвечает. Причина в её журнале'));
}
/** CRM остановилась сама. */
function fell(child: ChildProcess, why: string | number | null): void {
  if (crm !== child) return;
  crm = null;
  if (stopping) return;
  if (!worked) {
    console.error(tr('CRM не запустилась, причина написана выше'));
    void leave(1);
    return;
  }
  // Во время перехода решает помощник: он вернёт прежнюю версию.
  if (closed) return void show().catch((e: Error) => console.error(e.message));
  fails = Date.now() - startedAt > 60_000 ? 0 : fails + 1;
  const pause = Math.min(30_000, 500 * 2 ** fails);
  console.error(tr('CRM остановилась ({why}). Запускаем её снова через {value} с', { why: why ?? '', value: pause / 1000 }));
  setTimeout(() => void (stopping || crm || closed || start().catch((e: Error) => console.error(e.message))), pause);
}
async function end(child: ChildProcess | null): Promise<void> {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const gone = new Promise<void>((done) => child.once('close', () => done()));
  if (child.connected) child.send('stop');
  else child.kill('SIGTERM');
  const hard = setTimeout(() => child.kill('SIGKILL'), PATIENCE);
  await gone;
  clearTimeout(hard);
}
/** Начатые действия доходят до конца. Сначала мосты: пока CRM закрывается, принимать сообщения уже некому. */
async function halt(): Promise<void> {
  await Promise.all([...bridges.keys()].map(bridgeStop));
  const child = crm;
  crm = null;
  await end(child);
  if (closed) await show();
}

// ——— Мосты: чужие программы под присмотром bridge-run.ts ———

const bridges = new Map<BridgeNet, ChildProcess>();
const bridgeFails = new Map<BridgeNet, number>();
async function bridgeStart(net: BridgeNet): Promise<void> {
  if (!b.bridge || bridges.has(net) || stopping) return;
  const program = await toolOf(b);
  if (bridges.has(net)) return;
  const startedAt = Date.now();
  const child = spawn(nodeOf(program), ['--max-old-space-size=48', resolve(program, 'deploy/bridge-run.ts'), resolve(b.home, 'bridge-data', net, 'run.json')], {
    // Своё окружение пустое: в нашем лежит пароль базы.
    ...(b.bridge.ids ?? {}), cwd: '/', env: { PATH: process.env.PATH, LANG: 'C.UTF-8' }, stdio: ['ignore', 'inherit', 'inherit', 'ipc'], windowsHide: true,
  });
  bridges.set(net, child);
  child.on('error', (e) => console.error(e.message)).on('close', (code) => {
    if (bridges.get(net) !== child) return;
    bridges.delete(net);
    if (stopping || FINAL.includes(code ?? 0)) return;
    const fails = Date.now() - startedAt > 10 * 60_000 ? 0 : (bridgeFails.get(net) ?? 0) + 1;
    bridgeFails.set(net, fails);
    // За это время служба могла его остановить или заняться им сама: решает то, что записано к этой минуте.
    setTimeout(() => bridgesUp(net), Math.min(300_000, 2500 * 2 ** fails)).unref();
  });
}
async function bridgeStop(net: BridgeNet): Promise<void> {
  const child = bridges.get(net) ?? null;
  bridges.delete(net);
  // Остановили намеренно: прежние падения к следующему запуску не относятся.
  bridgeFails.delete(net);
  await end(child);
}
/** Что записал о мостах помощник. null: мостов здесь ещё не ставили. */
function bridgesNow(): BridgesFile | null {
  try {
    return JSON.parse(readFileSync(resolve(b.home, 'state/bridges.json'), 'utf8')) as BridgesFile;
  } catch {
    return null;
  }
}
/** Включён, и помощник с ним ничего не делает: прерванную работу он сначала отменит и мост запустит сам. */
function isDue(net: BridgeNet): boolean {
  const s = bridgesNow();
  return !!s && !s.off && !!s.nets[net]?.on && s.job?.net !== net;
}
/** Поднимает включённые. CRM не ждёт их и от их поломки не зависит. */
function bridgesUp(only?: BridgeNet): void {
  if (!b.bridge || off || stopping) return;
  for (const net of Object.keys(bridgesNow()?.nets ?? {}) as BridgeNet[]) {
    if (!isDue(net) || bridges.has(net) || (only && only !== net)) continue;
    // Пока собиралась настройка, мост могли выключить или начать обновлять: тогда второй запуск ему только помешает.
    void toolOf(b).then((tool) => help(tool, 'bridge-ready', net)).then((code) => (code === 0 && isDue(net) ? bridgeStart(net) : undefined)).catch((e: Error) => console.error(e.message));
  }
}

// ——— Помощник ———

const WORDS: Record<string, () => Promise<void>> = {
  close: async () => void (closed = true),
  stop: halt,
  start: () => start(120),
  open: async () => void (closed = false),
};
/** bridge-start:wa, bridge-stop:wa. */
function wordOf(text: string): () => Promise<void> {
  const m = /^bridge-(start|stop):([a-z]{1,10})$/.exec(text);
  const net = m?.[2] as BridgeNet;
  if (m && b.bridge) return m[1] === 'start' ? () => bridgeStart(net) : () => bridgeStop(net);
  return WORDS[text] ?? (() => Promise.reject(new Error(`box: ${text}?`)));
}
/** Возвращает код, с которым помощник закончил. */
async function help(program: string, ...args: string[]): Promise<number> {
  const child = spawn(nodeOf(program), [helper ?? resolve(program, 'deploy/box-work.ts'), ...args], {
    cwd: program, stdio: ['ignore', 'inherit', 'inherit', 'ipc'], windowsHide: true,
    env: { ...process.env, CRM_BOX_ROOT: b.root, CRM_BOX_BOOT: boot, CRM_DATA: b.data, CRM_BACKUPS: b.backups, DATABASE_URL: b.base, ...(b.local ? { CRM_BOX_LOCAL: '1' } : {}) },
  });
  works.add(child);
  child.on('message', (m: { id: number; do: string }) => {
    const say = (error?: string) => void (child.connected && child.send({ id: m.id, error }));
    void wordOf(m.do)().then(() => say(), (e: Error) => say(e.message));
  });
  const code = await new Promise<number>((done) => child.on('error', (e) => console.error(e)).on('close', (x) => done(x ?? 1)));
  works.delete(child);
  return code;
}

async function leave(code: number): Promise<never> {
  stopping = true;
  // Переход, который прервался здесь, при следующем запуске отменится: данные вернутся на место.
  for (const x of works) x.kill('SIGTERM');
  await Promise.all([halt(), hide()]);
  process.exit(code);
}
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => void (stopping || leave(0)));
if (process.send) {
  process.on('message', (m) => void (m === 'stop' && !stopping && leave(0)));
  process.on('disconnect', () => void (stopping || leave(0)));
}

/** Просьбы, которые ждут помощника. */
const asks = (): string[] => {
  try {
    return readdirSync(resolve(b.data, 'ask'));
  } catch {
    return [];
  }
};

try {
  if (!off) {
    await show();
    if ((await help(b.root, 'begin')) !== 0) await leave(1);
    if (existsSync(resolve(b.home, 'state/moving.json')) && (await help(await toolOf(b), 'ready')) !== 0) await leave(1);
    off = (await readMark(b))?.off ?? null;
  }
  if (off) console.error(tr('Копий и обновлений кнопкой здесь не будет: нужны программы pg_dump и pg_restore не старее самой базы'));
  closed = false;
  await start();
} catch (e) {
  if ((e as NodeJS.ErrnoException).code === 'EADDRINUSE') console.error(tr('Порт {port} уже занят: похоже, CRM или другая программа уже работает на нём. Остановите её или задайте другой порт, например CRM_PORT={next}', { port: String(b.port), next: String(b.port + 1) }));
  else if (!stopping) console.error((e as Error).message);
  await leave(1);
}

let next = 0;
let first = true;
let broken = 0;
while (!off && !stopping) {
  const before = asks();
  if (Date.now() < next && !before.length) {
    await sleep(1000);
    continue;
  }
  await help(await toolOf(b), 'tend', ...(first ? ['first'] : []));
  first = false;
  if (stopping) break;
  next = Date.now() + ROUND;
  // Помощник не дожил до конца перехода или работы с мостом: следующий вернёт прежнюю версию сразу, а не через четверть часа.
  if (closed || bridgesNow()?.job) next = Date.now() + (broken++ < 3 ? 2000 : ROUND);
  else broken = 0;
  // Просьба осталась неразобранной: следующая попытка через минуту, а не сразу. Ту, что пришла за это время, берём сразу: человек уже ждёт.
  const left = asks();
  if (!closed && before.some((x) => left.includes(x))) await sleep(60_000);
}
