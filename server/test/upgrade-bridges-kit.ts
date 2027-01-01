// Стенд службы мостов: настоящий ход работ (deploy/lib/bridges.ts), настоящий присмотр отдельным процессом (deploy/bridge-run.ts), а мост и CRM маленькие и свои. К WhatsApp никто не обращается.
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes, sign, type KeyObject } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { BRIDGES_FILE, bridgesToSign, type BridgeDo, type BridgeDoor, type BridgeJob, type BridgePulse, type BridgesFile } from '@crm/shared/upgrade/bridges';
import { FINAL } from '../../deploy/lib/bridge-files.ts';
import { readyBridge, serveBridge, type BridgeHands, type BridgeWork } from '../../deploy/lib/bridges.ts';
import type { Hands } from '../../deploy/lib/hands.ts';
import { newKey } from './upgrade-kit.ts';

/** Как ведёт себя поддельная программа. ok: работает. crash: сразу падает. mute: не отвечает. lost: отвечает, но номера на связь не выходят. */
export type How = 'ok' | 'crash' | 'mute' | 'lost';
/** Личное, которое настоящий мост пишет в свой журнал. */
export const PRIVATE = ['Иван Петров', 'Ivan Petrov', '77010001122', '77010001122@s.whatsapp.net', 'привет, это секрет'];
/** Программа без расширения: рядом лежит package.json с type: module, поэтому Node читает её как модуль. base: какой вид базы она пишет, с более новым не работает. */
export const fakeBridge = (version: string, how: How = 'ok', base = 1): Buffer => Buffer.from(`// мост ${version}
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
const log = (x) => console.log(JSON.stringify({ level: 'info', time: new Date().toISOString(), ...x }));
if (process.argv[2] !== '-n' || process.argv[3] !== '-c') process.exit(1);
const cfg = JSON.parse(readFileSync(process.argv[4], 'utf8'));
const db = cfg.database.uri.replace(/^file:/, '').replace(/\\?.*/, '');
const was = existsSync(db) ? JSON.parse(readFileSync(db, 'utf8')) : { base: 0, runs: [] };
if (was.base > ${base}) { log({ level: 'fatal', message: 'Failed to initialize database', error: 'unsupported database schema version: currently on v9' }); process.exit(15); }
writeFileSync(db, JSON.stringify({ base: ${base}, runs: [...was.runs, '${version}'] }));
if ('${how}' === 'crash') process.exit(3);
writeFileSync(db.replace('bridge.db', 'seen.json'), JSON.stringify({ pid: process.pid, parent: process.ppid, env: Object.keys(process.env), ticks: process.env.MAUTRIX_EVENT_HANDLING_TIMEOUT_TICKS, list: cfg.bridge.portal_create_filter.list }));
log({ message: 'Initializing bridge', version: 'v${version}', name: 'Ivan Petrov' });
log({ message: 'Starting user login', user_login_id: '77010001122' });
for (const x of ${JSON.stringify(PRIVATE)}) { log({ message: x }); log({ level: 'error', message: 'Failed to handle ' + x, error: x, name: x, component: x, method: x, status_code: x, duration: x }); console.log(x); console.error('panic: ' + x); }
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
export const entry = (version: string, body: Buffer, more: object = {}) => ({ version, date: '2026-12-16', mark: 'ok', urgent: false, why: {}, crm: '1.0.0', source: `https://github.com/mautrix/whatsapp/tree/v${version}`, files: { amd64: { url: `https://github.com/mautrix/whatsapp/releases/download/v${version}/mautrix-whatsapp-amd64`, size: body.length, sha256: shaOf(body) } }, ...more });
export const packList = (no: number, wa: object[], key: KeyObject): string => {
  const signed = JSON.stringify({ no, at: '2027-01-01', nets: { wa } });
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
  private told = (deny: object[] = this.deny) => {
    if (existsSync(resolve(this.needs, '..'))) writeFileSync(this.needs, JSON.stringify({ at: new Date().toISOString(), deny, numbers: 1, online: this.online }));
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
  /** Что служба делала с мостом, по порядку. */
  did: string[];
  log: () => string;
  state: () => BridgesFile;
  door: () => BridgeDoor | null;
  pulse: () => BridgePulse | null;
  /** Что видела программа при запуске. */
  seen: () => { pid: number; parent: number; env: string[]; ticks: string; list: unknown[] };
  runs: () => { base: number; runs: string[] } | null;
  /** Кладёт список и файлы туда, куда их кладёт CRM. */
  give: (no: number, wa: object[], files?: Record<string, Buffer>) => void;
  ask: (what: BridgeDo, version?: string, o?: BridgeWork) => Promise<BridgeJob>;
  has: (path: string) => boolean;
  until: (what: string, ok: () => unknown, seconds?: number) => Promise<void>;
  /** Запрос к поддельному мосту. */
  tell: (path: string, body?: object) => Promise<number>;
  /** Свет выключили: мост мёртв, служба забыла, что делала. */
  kill: () => Promise<void>;
  shut: () => Promise<void>;
}
export async function bridgeBench(): Promise<BridgeBench> {
  // Внутри server/test: отсюда Node видит package.json с type: module.
  const dir = mkdtempSync(resolve(import.meta.dirname, '.files-'));
  const at = (...x: string[]) => resolve(dir, ...x);
  for (const x of ['state', 'data/bridges', 'data/bridge/wa', 'temp', 'run']) mkdirSync(at(x), { recursive: true });
  const key = newKey();
  const ways = { bridge: socketName(at('run'), 'bridge'), crm: socketName(at('run'), 'crm'), pulse: at('run/pulse.json'), needs: at('data/bridge/wa/needs.json') };
  const crm = new FakeCrm(ways.crm, ways.needs);
  let child: ChildProcess | null = null;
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
  const end = async () => {
    const c = child;
    child = null;
    if (!c || c.exitCode !== null || c.signalCode !== null) return;
    const gone = new Promise((done) => c.on('close', done));
    // Упавший уходит сам: канал к нему уже закрыт, а о выходе ещё не сказано.
    if (c.connected) c.send('stop', () => {});
    await gone;
  };
  const b: BridgeHands = {
    off: null, arch: 'amd64', list: at('own-list.json'), others: async () => [],
    at: (net) => ({ programs: at('programs', net), data: at('bridge', net), before: at('bridge', `${net}.before`), seen: ways.crm, door: ways }),
    async setup(net) { mkdirSync(at('bridge', net), { recursive: true }); mkdirSync(at('data/bridge', net), { recursive: true }); },
    give: async () => {},
    copy: async (from, to) => cpSync(from, to, { recursive: true }),
    async start(net) {
      if (child) return;
      did.push(`start ${json<BridgesFile>('state/bridges.json')!.nets[net]!.version}`);
      const go = async (after: ChildProcess | null) => {
        await readyBridge(h, b, net);
        // Пока собирали настройку, мост остановили: такого запуска никто уже не ждёт и не остановит.
        if (child !== after) return;
        const c = spawn(process.execPath, [resolve(import.meta.dirname, '../../deploy/bridge-run.ts'), at('bridge', net, 'run.json')], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], env: { ...process.env, NODE_TEST_CONTEXT: undefined, DATABASE_URL: 'postgres://тайна' } });
        for (const out of [c.stdout!, c.stderr!]) out.on('data', (x) => (text += x));
        child = c;
        // Как systemd: упавшего поднимает снова, кроме тех кодов, с которыми это бесполезно.
        c.on('close', (code) => setTimeout(() => void (child === c && !FINAL.includes(code ?? 0) && go(c).catch((e) => (text += `${e}\n`))), 50));
      };
      await go(null);
    },
    async stop() { did.push('stop'); await end(); },
    async keep(_net, on) { did.push(on ? 'enable' : 'disable'); },
    async forget(net) { did.push('forget'); wipe(at('data/bridge', net)); },
    fetch: async () => { throw new Error('сети нет'); },
    free: async () => 100 * 1024 ** 3,
    open: (program) => [process.execPath, program], run: { every: 150, patience: 1200 }, waits: { start: 15, update: 20, calm: 0.5 },
  };
  await crm.open();
  const bench: BridgeBench = {
    dir, h, b, key, crm, did, log: () => text,
    state: () => json<BridgesFile>('state/bridges.json')!, door: () => json<BridgeDoor>('state/bridge-wa.json'), pulse: () => json<BridgePulse>('run/pulse.json'), seen: () => json('bridge/wa/seen.json')!, runs: () => json('bridge/wa/bridge.db'),
    give(no, wa, files = {}) {
      writeFileSync(at('data/bridges', BRIDGES_FILE), packList(no, wa, key.secret));
      for (const [version, body] of Object.entries(files)) writeFileSync(at('data/bridges', `mautrix-whatsapp-${version}-amd64`), body);
    },
    ask: (what, version, o = {}) => serveBridge(h, b, { net: 'wa', do: what, by: 'Анна', ...(version ? { version } : {}), ...o }),
    has: (path) => existsSync(at(path)),
    async until(what, ok, seconds = 20) {
      for (const stop = Date.now() + seconds * 1000; Date.now() < stop; await sleep(50)) if (await ok()) return;
      throw new Error(`Не дождались: ${what}\n${text.slice(-3000)}`);
    },
    async tell(path, body) {
      const { request } = await import('node:http');
      return new Promise((done) => request({ socketPath: ways.bridge, path, method: body ? 'POST' : 'GET' }, (r) => { r.resume(); done(r.statusCode!); }).on('error', () => done(0)).end(body && JSON.stringify(body)));
    },
    async kill() {
      await end();
    },
    async shut() {
      await end();
      await crm.close();
      wipe(dir);
    },
  };
  return bench;
}
