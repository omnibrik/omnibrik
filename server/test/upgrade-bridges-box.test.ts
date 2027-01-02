// Мосты в Docker: постоянный процесс коробки (deploy/box.ts), его помощник и присмотр настоящие, а вместо CRM и моста маленькие программы.
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import type { BridgeJob, BridgePulse, BridgesFile } from '@crm/shared/upgrade/bridges';
import { filesIn, PROGRAM } from '../scripts/release/stage.ts';
import { databaseUrl, root } from '../src/config.ts';
import { APP, entry, fakeBridge, packList, PRIVATE, socketName } from './upgrade-bridges-kit.ts';
import { freePort, newKey } from './upgrade-kit.ts';

const dir = mkdtempSync(resolve(import.meta.dirname, '.files-'));
const at = (...x: string[]) => resolve(dir, ...x);
const [key, v1, v2, broken] = [newKey(), fakeBridge('0.2612.0'), fakeBridge('0.2701.0'), fakeBridge('0.2702.0', 'crash')];
const sockets = { bridge: socketName(dir, 'b'), crm: socketName(dir, 'c'), pulse: at('pulse.json') };
const second = { bridge: socketName(dir, 'b2'), crm: socketName(dir, 'c2'), pulse: at('pulse2.json') };
let port = 0;
let box: ChildProcess | null = null;
let log = '';
const json = <T>(path: string): T | null => {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T;
  } catch {
    return null;
  }
};
const state = () => json<BridgesFile>(at('data/system/state/bridges.json'));
const pulse = (of = sockets) => json<BridgePulse>(of.pulse);
const until = async (what: string, ok: () => unknown, seconds = 90) => {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(100)) if (await ok()) return;
  throw new Error(`Не дождались: ${what}\n${log.slice(-3000)}`);
};
const crm = (path: string) => fetch(`http://127.0.0.1:${port}${path}`, { headers: { connection: 'close' } }).then((r) => r.ok, () => false);
const die = (of = sockets) => new Promise<void>((done) => request({ socketPath: of.bridge, path: '/die' }, () => done()).on('error', () => done()).end());
async function up(env: NodeJS.ProcessEnv = { CRM_BOX_BRIDGE_USER: 'crmb' }): Promise<void> {
  box = spawn(process.execPath, [at('image/deploy/box.ts')], {
    cwd: at('image'), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    env: { ...process.env, NODE_TEST_CONTEXT: undefined, DATABASE_URL: databaseUrl('postgres'), CRM_DATA: at('data'), CRM_PORT: String(port), CRM_BOX_WORK: resolve(import.meta.dirname, 'upgrade-bridges-helper.ts'), BOX_KEY: key.open, BOX_SOCKETS: JSON.stringify({ wa: sockets, tg: second }), BOX_PID: at('helper.pid'), ...env },
  });
  for (const x of [box.stdout!, box.stderr!]) x.on('data', (d) => (log += d));
  await until('CRM ответила', () => crm('/api/health'));
}
async function down(): Promise<void> {
  const child = box;
  box = null;
  if (!child || child.exitCode !== null) return;
  const gone = new Promise((done) => child.on('exit', done));
  child.send('stop');
  await gone;
}
function begin(a: object): string {
  const id = randomUUID();
  mkdirSync(at('data/ask'), { recursive: true });
  writeFileSync(at('data/ask', `${id}.json`), JSON.stringify({ id, by: 'Анна', kind: 'bridge', net: 'wa', ...a }));
  return id;
}
async function ask(a: { net?: 'wa' | 'tg'; [key: string]: unknown }): Promise<BridgeJob> {
  const id = begin(a);
  const last = () => state()?.last[a.net ?? 'wa'];
  await until('служба закончила', () => last()?.id === id);
  return last()!;
}

before(async () => {
  port = await freePort();
  for (const [path, from] of filesIn(root, PROGRAM)) cpSync(from, at('image', path));
  for (const name of ['CHANGELOG.md', 'CHANGELOG.ru.md']) writeFileSync(at('image', name), '# News\n\n## 1.5.0, 2027-01-01\n\nCheck\n');
  // CRM: отвечает людям, открывает вход мосту и записывает, что ей видно в окружении.
  writeFileSync(at('image/server/src/main.ts'), `import { rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
// После упавшей остаётся файл сокета: настоящая CRM его тоже убирает сама. В Windows это канал, и файла у него нет.
const hears = ${JSON.stringify([sockets.crm, second.crm])};
if (process.platform !== 'win32') for (const x of hears) rmSync(x, { force: true });
writeFileSync(${JSON.stringify(at('crm-env.json'))}, JSON.stringify(Object.keys(process.env)));
createServer((q, r) => (q.url === '/die' ? process.exit(9) : r.end('{"ok":true}'))).listen(Number(process.env.CRM_PORT), '127.0.0.1');
for (const x of hears) createServer((q, r) => { q.resume(); r.end('{}'); }).listen(x);
process.on('message', (m) => m === 'stop' && process.exit(0)).on('disconnect', () => process.exit(0));
`);
  // Правила копий помощник спрашивает у программы, а базы у этой CRM нет.
  writeFileSync(at('image/server/src/modules/system/inner.ts'), `console.log('@crm ' + JSON.stringify({ timezone: 'UTC', today: '2027-01-01', mayBackup: false, try: 'never', days: 7, weeks: 0, months: 0 }));\n`);
  mkdirSync(at('data/bridges'), { recursive: true });
  writeFileSync(at('data/bridges/bridges.json'), packList(1, { wa: [entry('0.2702.0', broken), entry('0.2701.0', v2), entry('0.2612.0', v1)], tg: [entry('0.2612.0', v1, {}, 'tg')] }, key.secret));
  writeFileSync(at('data/bridges/mautrix-telegram-0.2612.0-amd64'), v1);
  for (const [version, body] of [['0.2612.0', v1], ['0.2701.0', v2], ['0.2702.0', broken]] as const) writeFileSync(at('data/bridges', `mautrix-whatsapp-${version}-amd64`), body);
});
after(async () => {
  await down();
  rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
});

test('без пользователя моста ставить нельзя: служба говорит об этом сама, CRM работает', async () => {
  await up({ CRM_BOX_BRIDGE_USER: '' });
  await until('обход', () => state());
  assert.equal(state()!.off, existsSync('/.dockerenv') ? 'image' : 'folder');
  const job = await ask({ do: 'install', version: '0.2612.0' });
  assert.equal(job.result, 'failed');
  assert.match(job.error!.text, /CRM запущена из папки|Образ Docker/);
  assert.ok(!existsSync(at('data/system/bridges/wa')) && (await crm('/api/health')));
  await down();
});

test('новый образ: мост ставится по просьбе CRM и работает рядом с ней', async () => {
  await up();
  await until('можно ставить', () => state()?.off === null);
  const job = await ask({ do: 'install', version: '0.2612.0' });
  assert.equal(job.result, 'ok', `${JSON.stringify(job.error)}\n${log.slice(-3000)}`);
  await until('пульс', pulse);
  assert.ok(existsSync(at('data/system/bridges/wa/0.2612.0/LICENSE')));
  assert.ok(json<{ asToken: string }>(at('data/system/state/bridge-wa.json'))!.asToken);
  assert.deepEqual(json<string[]>(at('crm-env.json'))!.filter((x) => x.startsWith('CRM_BOX')), [], 'своих переменных коробка CRM не показывает');
  for (const x of PRIVATE) assert.ok(!log.includes(x), 'личного в журнале контейнера нет');
});

test('упала CRM: её поднимают, а мост не трогают. Упал мост: поднимают его, CRM не трогают', async () => {
  const first = pulse()!.startedAt;
  await crm('/die');
  await until('CRM вернулась', () => crm('/api/health'));
  await sleep(500);
  assert.equal(pulse()!.startedAt, first, log.slice(-2000));
  const marks = () => log.split('CRM остановилась').length + log.split('CRM stopped').length;
  const before = marks();
  await die();
  await until('новый мост', () => pulse() && pulse()!.startedAt !== first);
  assert.equal(marks(), before);
});

test('второй мост в том же контейнере: свои папки и процесс. Упал или убрали один, другой работает', async () => {
  const first = pulse()!.startedAt;
  assert.match((await ask({ net: 'tg', do: 'install', version: '0.2612.0' })).error!.text, /Сначала впишите ключи Телеграма/);
  writeFileSync(at('data/bridges/app-tg.json'), JSON.stringify(APP));
  const job = await ask({ net: 'tg', do: 'install', version: '0.2612.0' });
  assert.equal(job.result, 'ok', `${JSON.stringify(job.error)}\n${log.slice(-3000)}`);
  await until('пульс второго', () => pulse(second));
  assert.ok(existsSync(at('data/system/bridges/tg/0.2612.0/mautrix-telegram')) && existsSync(at('data/system/bridge-data/tg/config.json')));
  const started = pulse(second)!.startedAt;
  await die(second);
  await until('второй поднялся', () => pulse(second) && pulse(second)!.startedAt !== started);
  assert.equal(pulse()!.startedAt, first, 'первый ничего не заметил');
  // Контейнер перезапустили: поднимаются оба.
  await down();
  assert.deepEqual([pulse(), pulse(second)], [null, null]);
  await up();
  await until('работают оба', () => pulse() && pulse(second));
  const again = pulse()!.startedAt;
  assert.equal((await ask({ net: 'tg', do: 'remove' })).result, 'ok');
  assert.deepEqual([pulse(second), existsSync(at('data/system/bridge-data/tg')), existsSync(at('data/system/bridges/wa/0.2612.0')), pulse()!.startedAt], [null, false, true, again]);
  for (const x of [...PRIVATE, APP.hash]) assert.ok(!log.includes(x), 'личного и ключей в журнале контейнера нет');
});

// Перед обновлением данные моста копирует cp вместе с владельцами файлов.
const linux = { skip: process.platform === 'win32' && 'в Windows нет cp, а контейнер всегда Linux' };
test('помощника убили посреди обновления моста: прежняя версия возвращается сразу, а не через четверть часа', linux, async () => {
  const id = begin({ do: 'update', version: '0.2701.0' });
  await until('новая версия запущена', () => state()?.job?.stage === 'wait' && pulse()?.version === '0.2701.0');
  process.kill(Number(readFileSync(at('helper.pid'), 'utf8')), 'SIGKILL');
  await until('работу отменили', () => state()?.last.wa?.id === id, 30);
  assert.deepEqual([state()!.last.wa!.result, state()!.nets.wa!.version, state()!.job], ['undone', '0.2612.0', null]);
  await until('работает прежний мост', () => pulse()?.version === '0.2612.0');
});

test('присмотр убили посреди работы с мостом: записать падение некому, но мост поднимают, не дожидаясь всего срока', linux, async () => {
  const id = begin({ do: 'update', version: '0.2701.0' });
  // Пульс присмотр пишет сразу, а мост называет своего присмотра, только когда запустится сам: до этого в файле прежний, которого уже нет.
  const watcher = () => json<{ parent: number }>(at('data/system/bridge-data/wa/seen.json'))?.parent ?? 0;
  const alive = (pid: number) => { try { return !!pid && process.kill(pid, 0); } catch { return false; } };
  await until('новая версия запущена', () => state()?.job?.stage === 'wait' && pulse()?.version === '0.2701.0' && alive(watcher()));
  const { startedAt } = pulse()!;
  process.kill(watcher(), 'SIGKILL');
  await until('её подняли снова', () => pulse()?.version === '0.2701.0' && pulse()!.startedAt !== startedAt, 18);
  assert.equal(state()!.job?.id, id, 'работа ещё идёт');
  await until('служба закончила', () => state()?.last.wa?.id === id);
  await until('работает прежний мост', () => pulse()?.version === '0.2612.0');
});

test('новая версия падает: мост поднимают снова и несколько раз, а потом возвращают прежний, не дожидаясь всего срока', linux, async () => {
  const job = await ask({ do: 'update', version: '0.2702.0' });
  assert.equal(job.result, 'undone');
  assert.match(JSON.stringify(job.error), /сразу закрывается/);
  await until('работает прежний мост', () => pulse()?.version === '0.2612.0');
});

test('перезапуск контейнера: включённый мост поднимается сам, выключенный нет', async () => {
  await down();
  assert.equal(pulse(), null, 'вместе с контейнером остановился и мост');
  await up();
  await until('мост поднялся', pulse);
  assert.equal((await ask({ do: 'stop' })).result, 'ok');
  assert.equal(pulse(), null);
  await down();
  await up();
  await sleep(3000);
  assert.equal(pulse(), null);
  assert.equal((await ask({ do: 'remove' })).result, 'ok');
  assert.ok(!existsSync(at('data/system/bridge-data/wa')) && !existsSync(at('data/system/state/bridge-wa.json')) && !existsSync(at('data/bridge/wa')));
  await down();
});

test('пароль базы остался из примера: мост не поставить, и сказано, что сменить', async () => {
  const user = 'crm';
  for (const [password, off] of [['crm-only-inside', 'password'], ['', 'password'], [user, 'password'], ['Qh7vM2pLx9', null]] as const) {
    rmSync(at('data/system/state/bridges.json'), { force: true });
    await up({ CRM_BOX_BRIDGE_USER: 'crmb', DATABASE_URL: `postgres://${user}:${password}@127.0.0.1:1/crm` });
    await until('обход', () => state());
    assert.equal(state()!.off, off, password);
    if (password === 'crm-only-inside') {
      const job = await ask({ do: 'install', version: '0.2612.0' });
      assert.equal(job.result, 'failed');
      assert.match(job.error!.text, /CRM_DB_PASSWORD/);
    }
    await down();
  }
});
