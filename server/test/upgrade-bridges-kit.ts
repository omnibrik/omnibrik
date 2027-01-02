// Стенд службы мостов: настоящий ход работ (deploy/lib/bridges.ts), настоящий присмотр отдельным процессом (deploy/bridge-run.ts), а мост и CRM маленькие и свои. К самим мессенджерам никто не обращается.
// Мостов может быть три сразу: всё, что не называет сеть, говорит о WhatsApp.
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes, sign, type KeyObject } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { appFile, BRIDGES, BRIDGES_FILE, bridgesToSign, type BridgeDo, type BridgeDoor, type BridgeJob, type BridgeNet, type BridgePulse, type BridgesFile } from '@crm/shared/upgrade/bridges';
import { FINAL } from '../../deploy/lib/bridge-files.ts';
import { readyBridge, serveBridge, type BridgeHands, type BridgeWork } from '../../deploy/lib/bridges.ts';
import type { Hands } from '../../deploy/lib/hands.ts';
import { newKey } from './upgrade-kit.ts';

/** Как ведёт себя поддельная программа. ok: работает. crash: сразу падает. mute: не отвечает. lost: отвечает, но номера на связь не выходят. */
export type How = 'ok' | 'crash' | 'mute' | 'lost';
/** Личное, которое настоящий мост пишет в свой журнал. */
export const PRIVATE = ['Иван Петров', 'Ivan Petrov', '77010001122', '77010001122@s.whatsapp.net', 'привет, это секрет'];
/** Ключи приложения Телеграма. Выдуманные: за ними никого нет. */
export const APP = { net: 'tg' as const, id: 31415926, hash: '0f1e2d3c4b5a69788796a5b4c3d2e1f0' };
/** Программа без расширения: рядом лежит package.json с type: module, поэтому Node читает её как модуль. base: какой вид базы она пишет, с более новым не работает. */
export const fakeBridge = (version: string, how: How = 'ok', base = 1): Buffer => Buffer.from(`// мост ${version}
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
const log = (x) => console.log(JSON.stringify({ level: 'info', time: new Date().toISOString(), ...x }));
/** Подробные строки настоящий пишет, только когда их просит настройка. */
const fine = (x) => cfg.logging.min_level === 'debug' && log({ level: 'debug', ...x });
if (process.argv[2] !== '-n' || process.argv[3] !== '-c') process.exit(1);
const cfg = JSON.parse(readFileSync(process.argv[4], 'utf8'));
const app = cfg.network.api_hash;
// Так же без ключей закрывается и настоящий.
if (cfg.appservice.bot.username === 'telegrambot' && !app) process.exit(11);
const db = cfg.database.uri.replace(/^file:/, '').replace(/\\?.*/, '');
const was = existsSync(db) ? JSON.parse(readFileSync(db, 'utf8')) : { base: 0, runs: [] };
if (was.base > ${base}) { log({ level: 'fatal', message: 'Failed to initialize database', error: 'unsupported database schema version: currently on v9' }); process.exit(15); }
writeFileSync(db, JSON.stringify({ base: ${base}, runs: [...was.runs, '${version}'] }));
if ('${how}' === 'crash') process.exit(3);
writeFileSync(db.replace('bridge.db', 'seen.json'), JSON.stringify({ pid: process.pid, parent: process.ppid, env: Object.keys(process.env), ticks: process.env.MAUTRIX_EVENT_HANDLING_TIMEOUT_TICKS, list: cfg.bridge.portal_create_filter.list, app: cfg.network.api_id ?? null }));
log({ message: 'Initializing bridge', version: 'v${version}', name: 'Ivan Petrov' });
log({ message: 'Starting user login', user_login_id: '77010001122' });
for (const x of [...${JSON.stringify(PRIVATE)}, ...(app ? [app, 'api_id ' + cfg.network.api_id + ' api_hash ' + app] : [])]) { log({ message: x }); log({ level: 'error', message: 'Failed to handle ' + x, error: x, name: x, component: x, method: x, status_code: x, duration: x }); fine({ message: 'Handling remote event', portal_id: x, ghost_name: x, error: x }); fine({ message: x }); console.log(x); console.error('panic: ' + x); }
const server = createServer((req, res) => {
  if (req.url === '/_matrix/mau/ready') return res.writeHead(200).end();
  if (req.url === '/say') { let t = ''; req.on('data', (x) => (t += x)).on('end', () => { log(JSON.parse(t)); res.end(); }); return; }
  if (req.url === '/die') process.exit(7);
  res.writeHead(404).end();
});
if ('${how}' !== 'mute') server.listen(cfg.appservice.hostname);
else setInterval(() => {}, 1000);
request({ socketPath: cfg.homeserver.address.replace('unix:', ''), path: '/_crm/state', method: 'POST', headers: { authorization: 'Bearer ' + cfg.appservice.as_token } }).on('error', () => {}).end(JSON.stringify({ state_event: '${how}' === 'lost' ? 'CONNECTING' : 'CONNECTED' }));
process.on('SIGTERM', () => { rmSync(cfg.appservice.hostname, { force: true }); process.exit(0); });
`);

export const shaOf = (x: Buffer): string => createHash('sha256').update(x).digest('hex');
export const entry = (version: string, body: Buffer, more: object = {}, net: BridgeNet = 'wa') => {
  const { home, program } = BRIDGES[net];
  return { version, date: '2026-12-16', mark: 'ok', urgent: false, why: {}, crm: '1.0.0', source: `${home}/tree/v${version}`, files: { amd64: { url: `${home}/releases/download/v${version}/${program}-amd64`, size: body.length, sha256: shaOf(body) } }, ...more };
};
/** Версии по сетям. Просто список: это WhatsApp. */
export type Entries = object[] | Partial<Record<BridgeNet, object[]>>;
export const packList = (no: number, list: Entries, key: KeyObject): string => {
  const signed = JSON.stringify({ no, at: '2027-01-01', nets: Array.isArray(list) ? { wa: list } : list });
  return JSON.stringify({ signed, sign: sign(null, bridgesToSign(signed), key).toString('base64') });
};
/** Имя для сокета: в Windows это канал, там права и удаление файла не нужны. */
export const socketName = (dir: string, name: string): string => (process.platform === 'win32' ? `\\\\.\\pipe\\crm-${randomBytes(6).toString('hex')}-${name}` : resolve(dir, `${name}.sock`));

/** CRM глазами моста: отвечает на всё и раз в миг пишет, сколько номеров на связи. */
export class FakeCrm {
  server: Server | null = null;
  /** Каким кодом отвечать. */
  status = 200;
  online = 0;
  readonly socket: string;
  readonly needs: string;
  private timer: NodeJS.Timeout | null = null;
  constructor(socket: string, needs: string) {
    this.socket = socket;
    this.needs = needs;
  }
  /** Сколько номеров на связи по последнему записанному файлу: служба верит ему, а пишется он реже, чем меняется счёт. */
  written = -1;
  private told = (deny: object[] = this.deny) => {
    if (!existsSync(resolve(this.needs, '..'))) return;
    writeFileSync(this.needs, JSON.stringify({ at: new Date().toISOString(), deny, numbers: 1, online: this.online }));
    this.written = this.online;
  };
  deny: object[] = [];
  async open(): Promise<void> {
    this.server = createServer((req, res) => {
      let text = '';
      req.on('data', (x) => (text += x)).on('end', () => { if (req.url === '/_crm/state') this.online = text.includes('"CONNECTED"') ? 1 : 0; });
      res.writeHead(this.status, { 'content-type': 'application/json' }).end('{}');
    });
    await new Promise<void>((done) => this.server!.listen(this.socket, done));
    this.timer = setInterval(() => this.told(), 100);
  }
  async close(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    const s = this.server;
    this.server = null;
    s?.closeAllConnections();
    await new Promise<void>((done) => (s ? s.close(() => done()) : done()));
  }
}

export interface BridgeBench {
  dir: string;
  h: Hands;
  b: BridgeHands;
  key: ReturnType<typeof newKey>;
  crm: FakeCrm;
  /** Вход CRM для мостов Телеграма и Instagram: сокет у каждой сети свой. */
  crmTg: FakeCrm;
  crmIg: FakeCrm;
  /** Что служба делала с мостом, по порядку. О чужой сети: с её именем впереди. */
  did: string[];
  log: () => string;
  state: () => BridgesFile;
  door: (net?: BridgeNet) => BridgeDoor | null;
  pulse: (net?: BridgeNet) => BridgePulse | null;
  /** Что видела программа при запуске. */
  seen: (net?: BridgeNet) => { pid: number; parent: number; env: string[]; ticks: string; list: unknown[]; app: number | null };
  runs: (net?: BridgeNet) => { base: number; runs: string[] } | null;
  config: (net?: BridgeNet) => any;
  /** Кладёт список и файлы туда, куда их кладёт CRM. */
  give: (no: number, list: Entries, files?: Record<string, Buffer>, net?: BridgeNet) => void;
  /** Кладёт ключи приложения туда же. undefined: убирает файл. */
  giveApp: (x?: unknown) => void;
  ask: (what: BridgeDo, version?: string, o?: BridgeWork, net?: BridgeNet) => Promise<BridgeJob>;
  has: (path: string) => boolean;
  until: (what: string, ok: () => unknown, seconds?: number) => Promise<void>;
  /** Запрос к поддельному мосту. */
  tell: (path: string, body?: object, net?: BridgeNet) => Promise<number>;
  /** Свет выключили: мост мёртв, служба забыла, что делала. */
  kill: () => Promise<void>;
  shut: () => Promise<void>;
}
export async function bridgeBench(): Promise<BridgeBench> {
  // Внутри server/test: отсюда Node видит package.json с type: module.
  const dir = mkdtempSync(resolve(import.meta.dirname, '.files-'));
  const at = (...x: string[]) => resolve(dir, ...x);
  for (const x of ['state', 'data/bridges', 'data/bridge/wa', 'data/bridge/tg', 'data/bridge/ig', 'temp', 'run']) mkdirSync(at(x), { recursive: true });
  const key = newKey();
  const waysOf = (net: BridgeNet) => ({ bridge: socketName(at('run'), `bridge-${net}`), crm: socketName(at('run'), `crm-${net}`), pulse: at(`run/pulse-${net}.json`), needs: at('data/bridge', net, 'needs.json') });
  const ways = Object.fromEntries((Object.keys(BRIDGES) as BridgeNet[]).map((net) => [net, waysOf(net)])) as Record<BridgeNet, ReturnType<typeof waysOf>>;
  const [crm, crmTg, crmIg] = (['wa', 'tg', 'ig'] as const).map((net) => new FakeCrm(ways[net].crm, ways[net].needs));
  const children = new Map<BridgeNet, ChildProcess>();
  let text = '';
  const did: string[] = [];
  const wipe = (path: string) => rmSync(path, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  const json = <T>(path: string): T | null => {
    try {
      return JSON.parse(readFileSync(at(path), 'utf8')) as T;
    } catch {
      return null;
    }
  };
  const h = { site: 'test', keys: [key.open], paths: { state: at('state'), data: at('data'), temp: at('temp'), backups: at('backups') }, current: async () => '1.5.0', log: (x: string) => void (text += `${x}\n`) } as unknown as Hands;
  const note = (net: BridgeNet, what: string) => void did.push(net === 'wa' ? what : `${net} ${what}`);
  const end = async (net: BridgeNet) => {
    const c = children.get(net);
    children.delete(net);
    if (!c || c.exitCode !== null || c.signalCode !== null) return;
    const gone = new Promise((done) => c.on('close', done));
    // Упавший уходит сам: канал к нему уже закрыт, а о выходе ещё не сказано.
    if (c.connected) c.send('stop', () => {});
    await gone;
  };
  const b: BridgeHands = {
    off: null, arch: 'amd64', list: at('own-list.json'), others: async () => [], logs: (net) => `sudo crm logs main ${net}`,
    at: (net) => ({ programs: at('programs', net), data: at('bridge', net), before: at('bridge', `${net}.before`), seen: ways[net].crm, door: ways[net] }),
    async setup(net) { mkdirSync(at('bridge', net), { recursive: true }); mkdirSync(at('data/bridge', net), { recursive: true }); },
    give: async () => {},
    copy: async (from, to) => cpSync(from, to, { recursive: true }),
    async start(net) {
      if (children.has(net)) return;
      note(net, `start ${json<BridgesFile>('state/bridges.json')!.nets[net]!.version}`);
      const go = async (after?: ChildProcess) => {
        await readyBridge(h, b, net);
        // Пока собирали настройку, мост остановили: такого запуска никто уже не ждёт и не остановит.
        if (children.get(net) !== after) return;
        const c = spawn(process.execPath, [resolve(import.meta.dirname, '../../deploy/bridge-run.ts'), at('bridge', net, 'run.json')], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], env: { ...process.env, NODE_TEST_CONTEXT: undefined, DATABASE_URL: 'postgres://тайна' } });
        for (const out of [c.stdout!, c.stderr!]) out.on('data', (x) => (text += x));
        children.set(net, c);
        // Как systemd: упавшего поднимает снова, кроме тех кодов, с которыми это бесполезно.
        c.on('close', (code) => setTimeout(() => void (children.get(net) === c && !FINAL.includes(code ?? 0) && go(c).catch((e) => (text += `${e}\n`))), 50));
      };
      await go();
    },
    async stop(net) { note(net, 'stop'); await end(net); },
    async keep(net, on) { note(net, on ? 'enable' : 'disable'); },
    async forget(net) { note(net, 'forget'); wipe(at('data/bridge', net)); },
    fetch: async () => { throw new Error('сети нет'); },
    free: async () => 100 * 1024 ** 3,
    open: (program) => [process.execPath, program], run: { every: 150, patience: 1200 }, waits: { start: 15, update: 20, calm: 0.5 },
  };
  for (const c of [crm, crmTg, crmIg]) await c.open();
  const bench: BridgeBench = {
    dir, h, b, key, crm, crmTg, crmIg, did, log: () => text,
    state: () => json<BridgesFile>('state/bridges.json')!, door: (net = 'wa') => json<BridgeDoor>(`state/bridge-${net}.json`), pulse: (net = 'wa') => json<BridgePulse>(`run/pulse-${net}.json`), seen: (net = 'wa') => json(`bridge/${net}/seen.json`)!, runs: (net = 'wa') => json(`bridge/${net}/bridge.db`), config: (net = 'wa') => json(`bridge/${net}/config.json`),
    give(no, list, files = {}, net = 'wa') {
      writeFileSync(at('data/bridges', BRIDGES_FILE), packList(no, list, key.secret));
      for (const [version, body] of Object.entries(files)) writeFileSync(at('data/bridges', `${BRIDGES[net].program}-${version}-amd64`), body);
    },
    giveApp(x) {
      const path = at('data/bridges', appFile('tg'));
      if (x === undefined) rmSync(path, { force: true });
      else writeFileSync(path, typeof x === 'string' ? x : JSON.stringify(x));
    },
    ask: (what, version, o = {}, net = 'wa') => serveBridge(h, b, { net, do: what, by: 'Анна', ...(version ? { version } : {}), ...o }),
    has: (path) => existsSync(at(path)),
    async until(what, ok, seconds = 20) {
      for (const stop = Date.now() + seconds * 1000; Date.now() < stop; await sleep(50)) if (await ok()) return;
      throw new Error(`Не дождались: ${what}\n${text.slice(-3000)}`);
    },
    async tell(path, body, net = 'wa') {
      const { request } = await import('node:http');
      return new Promise((done) => request({ socketPath: ways[net].bridge, path, method: body ? 'POST' : 'GET' }, (r) => { r.resume(); done(r.statusCode!); }).on('error', () => done(0)).end(body && JSON.stringify(body)));
    },
    async kill() {
      for (const net of [...children.keys()]) await end(net);
    },
    async shut() {
      await bench.kill();
      for (const c of [crm, crmTg, crmIg]) await c.close();
      wipe(dir);
    },
  };
  return bench;
}
