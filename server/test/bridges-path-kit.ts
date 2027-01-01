// Стенд для сквозных проверок мостов: настоящие страницы CRM, служба (deploy/lib/bridges.ts) и присмотр (deploy/bridge-run.ts). Поддельные только GitHub и сами программы мостов: к мессенджерам никто не обращается.
// Мостов может быть несколько сразу, у каждого свой процесс, папки и сокеты, как на сервере.
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import type { NumberView } from '@crm/shared/messengers';
import { BRIDGES, readBridgeAsk, type BridgeDo, type BridgeNet, type BridgesFile, type BridgesPage, type BridgeView } from '@crm/shared/upgrade/bridges';
import { FINAL } from '../../deploy/lib/bridge-files.ts';
import { BridgeState, readyBridge, serveBridge, type BridgeHands } from '../../deploy/lib/bridges.ts';
import type { Hands } from '../../deploy/lib/hands.ts';
import { config } from '../src/config.ts';
import { trust } from '../src/modules/bridges/list.ts';
import { hub } from '../src/modules/system/source.ts';
import { ok, settle } from './channels-kit.ts';
import { testApp, type TestApp } from './helpers.ts';
import type { News } from './messengers-kit.ts';
import { packList, socketName, type Entries } from './upgrade-bridges-kit.ts';
import { newKey } from './upgrade-kit.ts';

/** Программа версии: сам мост лежит в bridges-program.ts, версия отличается строкой. broken: сразу падает. */
export const program = (version: string, broken = false): Buffer => Buffer.from(`// мост ${version}\n${broken ? 'process.exit(3);' : `await import('${pathToFileURL(resolve(import.meta.dirname, 'bridges-program.ts')).href}');`}\n`);

export interface PathBench {
  t: TestApp;
  at: (...x: string[]) => string;
  /** Журнал службы и присмотра. */
  log: () => string;
  state: () => BridgesFile;
  /** Какие файлы просили у GitHub. */
  asked: string[];
  page: () => Promise<BridgesPage>;
  bridge: (net: BridgeNet) => Promise<BridgeView>;
  number: (id: string) => Promise<NumberView>;
  until: <T>(what: string, get: () => Promise<T>, seconds?: number) => Promise<Exclude<T, false | null | undefined>>;
  /** Просит службу и ждёт, пока она закончит. */
  ask: (net: BridgeNet, what: BridgeDo, version?: string) => Promise<BridgeView>;
  rest: (net: BridgeNet) => Promise<BridgeView>;
  /** Говорит с самим поддельным мостом: bridges-program.ts. */
  tell: (net: BridgeNet, x: object) => Promise<any>;
  says: (net: BridgeNet, own: string, news: News) => Promise<void>;
  publish: (no: number, list: Entries) => Promise<BridgesPage>;
  notices: () => Promise<string[]>;
  /** Процесс присмотра за мостом. null: не работает. */
  pid: (net: BridgeNet) => number | null;
  close: () => Promise<void>;
}
/** programs: что отдаёт GitHub, по сетям и версиям. */
export async function pathBench(programs: Partial<Record<BridgeNet, Record<string, Buffer>>>): Promise<PathBench> {
  const dir = mkdtempSync(resolve(import.meta.dirname, '.files-'));
  const at = (...x: string[]) => resolve(dir, ...x);
  const key = newKey();
  const was = { systemDir: config.systemDir, dataDir: config.dataDir, inner: config.innerHosts, hub: { ...hub }, trust: { ...trust } };
  const nets = Object.keys(programs) as BridgeNet[];
  let list = '';
  const asked: string[] = [];
  const github = createServer((req, res) => {
    asked.push(req.url!);
    const file = nets.flatMap((net) => Object.entries(programs[net]!).map(([version, body]) => ({ url: new URL(`${BRIDGES[net].home}/releases/download/v${version}/${BRIDGES[net].program}-amd64`).pathname, body }))).find((x) => x.url === req.url);
    const body = req.url === '/our/crm/releases/download/bridges/bridges.json' ? list : file?.body;
    return body ? void res.end(body) : void res.writeHead(404).end();
  });

  // ——— Служба: та же, что на сервере, только вместо systemd обычный процесс ———

  const ways = Object.fromEntries(nets.map((net) => [net, { bridge: socketName(dir, `bridge-${net}`), crm: socketName(dir, `crm-${net}`), pulse: at('run', `pulse-${net}.json`), needs: at('data/bridge', net, 'needs.json') }])) as Record<BridgeNet, { bridge: string; crm: string; pulse: string; needs: string }>;
  const children = new Map<BridgeNet, ChildProcess>();
  /** Сколько раз останавливали. Запуск, который до остановки не успел, уже не нужен: иначе мостов стало бы два, а сокет у них один. */
  const stops = new Map<BridgeNet, number>();
  let log = '';
  const h = { site: 'test', keys: [key.open], paths: { state: at('state'), data: at('data'), temp: at('temp'), backups: at('backups') }, current: async () => '1.5.0', log: (x: string) => void (log += `${x}\n`) } as unknown as Hands;
  const end = async (net: BridgeNet) => {
    stops.set(net, (stops.get(net) ?? 0) + 1);
    const c = children.get(net);
    children.delete(net);
    if (!c || c.exitCode !== null || c.signalCode !== null) return;
    const gone = new Promise((done) => c.on('close', done));
    // Он мог как раз закрываться сам.
    if (c.connected) c.send('stop', () => {});
    await gone;
  };
  const hands: BridgeHands = {
    off: null, arch: 'amd64', list: at('нет'), others: async () => [], logs: (net) => `sudo crm logs test ${net}`,
    at: (net) => ({ programs: at('programs', net), data: at('bridge', net), before: at('bridge', `${net}.before`), seen: ways[net].crm, door: ways[net] }),
    async setup(net) { for (const x of [at('bridge', net), at('data/bridge', net)]) mkdirSync(x, { recursive: true }); },
    give: async () => {}, copy: async (from, to) => cpSync(from, to, { recursive: true }), stop: end, keep: async () => {},
    async start(net) {
      if (children.has(net)) return;
      const go = async () => {
        const mine = stops.get(net);
        await readyBridge(h, hands, net);
        if (mine !== stops.get(net)) return;
        const c = spawn(process.execPath, [resolve(import.meta.dirname, '../../deploy/bridge-run.ts'), at('bridge', net, 'run.json')], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], env: { ...process.env, NODE_TEST_CONTEXT: undefined } });
        for (const out of [c.stdout!, c.stderr!]) out.on('data', (x) => (log += x));
        children.set(net, c);
        c.on('close', (code) => setTimeout(() => void (children.get(net) === c && !FINAL.includes(code ?? 0) && go().catch((e) => (log += `${e}\n`))), 50));
      };
      await go();
    },
    async forget(net) { rmSync(at('data/bridge', net), { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); },
    // Программу скачивает CRM: службе в сеть ходить незачем.
    fetch: async () => { throw new Error('служба пошла в сеть'); },
    free: async () => 100 * 1024 ** 3, open: (x) => [process.execPath, x], run: { every: 150, patience: 60_000 }, waits: { start: 30, update: 60, calm: 0.5 },
  };
  let over = false;
  const service = async (): Promise<void> => {
    for (; !over; await sleep(50)) for (const name of existsSync(at('data/ask')) ? readdirSync(at('data/ask')) : []) {
      const a = readBridgeAsk(JSON.parse(readFileSync(at('data/ask', name), 'utf8')));
      rmSync(at('data/ask', name));
      assert.ok(a, 'служба не поняла просьбу CRM');
      await serveBridge(h, hands, a);
    }
  };

  for (const x of ['state', 'data', 'run', 'temp']) mkdirSync(at(x), { recursive: true });
  await new Promise<void>((done) => github.listen(0, '127.0.0.1', done));
  const web = `http://127.0.0.1:${(github.address() as AddressInfo).port}`;
  const t = await testApp();
  Object.assign(config, { systemDir: at('state'), dataDir: at('data'), innerHosts: [web.slice(7)] });
  Object.assign(hub, { web, repo: 'our/crm' });
  Object.assign(trust, { keys: [key.open], own: at('own-list.json') });
  await new BridgeState(h, hands).change(() => {});
  const working = service();

  const page = (): Promise<BridgesPage> => ok(t.admin.get('/bridges'));
  const bridge = async (net: BridgeNet): Promise<BridgeView> => (await page()).bridges.find((b) => b.net === net)!;
  const until: PathBench['until'] = async (what, get, seconds = 60) => {
    for (const stop = Date.now() + seconds * 1000; Date.now() < stop; await sleep(50)) {
      await settle(t);
      const x = await get();
      if (x) return x as Exclude<typeof x, false | null | undefined>;
    }
    throw new Error(`Не дождались: ${what}\n${JSON.stringify(await page(), null, 1)}\n${log.slice(-3000)}`);
  };
  const rest = (net: BridgeNet) => until('служба закончила', async () => { const b = await bridge(net); return !b.job && b; }, 120);
  const tell = (net: BridgeNet, x: object): Promise<any> => new Promise((done, fail) => request({ socketPath: `${ways[net].bridge}-say`, method: 'POST' }, (r) => {
    let text = '';
    r.on('data', (d) => (text += d)).on('end', () => (r.statusCode === 200 ? done(JSON.parse(text)) : fail(new Error(text))));
  }).on('error', fail).end(JSON.stringify(x)));
  return {
    t, at, log: () => log, asked, page, bridge, until, rest, tell,
    state: () => JSON.parse(readFileSync(at('state/bridges.json'), 'utf8')) as BridgesFile,
    number: (id) => ok(t.admin.get(`/messengers/${id}`)),
    async ask(net, what, version) {
      await ok(t.admin.post(`/bridges/${net}/ask`, { do: what, ...(version ? { version } : {}) }));
      return rest(net);
    },
    async says(net, own, news) { assert.equal((await tell(net, { do: 'says', own, news })).status, 200); },
    publish(no, entries) {
      list = packList(no, entries, key.secret);
      return ok<BridgesPage>(t.admin.post('/bridges/look'));
    },
    notices: async () => (await t.sql<{ text: string }[]>`select text from notifications where user_id = ${t.admin.id} order by created_at`).map((n) => n.text),
    pid: (net) => children.get(net)?.pid ?? null,
    async close() {
      over = true;
      await working;
      for (const net of [...children.keys()]) await end(net);
      await t.close();
      Object.assign(config, { systemDir: was.systemDir, dataDir: was.dataDir, innerHosts: was.inner });
      Object.assign(hub, was.hub);
      Object.assign(trust, was.trust);
      github.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    },
  };
}
