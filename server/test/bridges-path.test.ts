// WhatsApp с обычного номера целиком: «Поставить», вход по коду, сообщение клиента, ответ, обновление моста, неудачное обновление, отключение.
// Настоящие страницы CRM, служба (deploy/lib/bridges.ts) и присмотр (deploy/bridge-run.ts). Поддельные только GitHub и сама программа моста: к WhatsApp никто не обращается.
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import type { NumberView } from '@crm/shared/messengers';
import { readBridgeAsk, type BridgesFile, type BridgesPage, type BridgeView } from '@crm/shared/upgrade/bridges';
import { FINAL } from '../../deploy/lib/bridge-files.ts';
import { BridgeState, readyBridge, serveBridge, type BridgeHands } from '../../deploy/lib/bridges.ts';
import type { Hands } from '../../deploy/lib/hands.ts';
import { config } from '../src/config.ts';
import { trust } from '../src/modules/bridges/list.ts';
import { hub } from '../src/modules/system/source.ts';
import { ok, settle } from './channels-kit.ts';
import { testApp, type TestApp } from './helpers.ts';
import type { News } from './messengers-kit.ts';
import { entry, packList, socketName } from './upgrade-bridges-kit.ts';
import { newKey } from './upgrade-kit.ts';

const OWN = '70000000001';
const dir = mkdtempSync(resolve(import.meta.dirname, '.files-'));
const at = (...x: string[]) => resolve(dir, ...x);
const key = newKey();
const was = { systemDir: config.systemDir, dataDir: config.dataDir, inner: config.innerHosts, hub: { ...hub }, trust: { ...trust } };
/** Программа версии: сам мост лежит в bridges-program.ts, версия отличается строкой. broken: сразу падает. */
const program = (version: string, broken = false) => Buffer.from(`// мост ${version}\n${broken ? 'process.exit(3);' : `await import('${pathToFileURL(resolve(import.meta.dirname, 'bridges-program.ts')).href}');`}\n`);
const programs: Record<string, Buffer> = { '0.2612.0': program('0.2612.0'), '0.2613.0': program('0.2613.0'), '0.2614.0': program('0.2614.0', true) };
let list = '';
const asked: string[] = [];
const github = createServer((req, res) => {
  asked.push(req.url!);
  const m = /^\/mautrix\/whatsapp\/releases\/download\/v([\d.]+)\/mautrix-whatsapp-amd64$/.exec(req.url!);
  const body = req.url === '/our/crm/releases/download/bridges/bridges.json' ? list : m && programs[m[1]];
  return body ? void res.end(body) : void res.writeHead(404).end();
});

// ——— Служба: та же, что на сервере, только вместо systemd обычный процесс ———

const ways = { bridge: socketName(dir, 'bridge'), crm: socketName(dir, 'crm'), pulse: at('run/pulse.json'), needs: at('data/bridge/wa/needs.json') };
let child: ChildProcess | null = null;
/** Сколько раз останавливали. Запуск, который до остановки не успел, уже не нужен: иначе мостов стало бы два, а сокет у них один. */
let stops = 0;
let log = '';
const h = { site: 'test', keys: [key.open], paths: { state: at('state'), data: at('data'), temp: at('temp'), backups: at('backups') }, current: async () => '1.5.0', log: (x: string) => void (log += `${x}\n`) } as unknown as Hands;
const end = async () => {
  stops++;
  const c = child;
  child = null;
  if (!c || c.exitCode !== null || c.signalCode !== null) return;
  const gone = new Promise((done) => c.on('close', done));
  // Он мог как раз закрываться сам.
  if (c.connected) c.send('stop', () => {});
  await gone;
};
const hands: BridgeHands = {
  off: null, arch: 'amd64', list: at('нет'), others: async () => [],
  at: (net) => ({ programs: at('programs', net), data: at('bridge', net), before: at('bridge', `${net}.before`), seen: ways.crm, door: ways }),
  async setup(net) { for (const x of [at('bridge', net), at('data/bridge', net)]) mkdirSync(x, { recursive: true }); },
  give: async () => {}, copy: async (from, to) => cpSync(from, to, { recursive: true }), stop: end, keep: async () => {},
  async start(net) {
    if (child) return;
    const go = async () => {
      const mine = stops;
      await readyBridge(h, hands, net);
      if (mine !== stops) return;
      const c = spawn(process.execPath, [resolve(import.meta.dirname, '../../deploy/bridge-run.ts'), at('bridge', net, 'run.json')], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], env: { ...process.env, NODE_TEST_CONTEXT: undefined } });
      for (const out of [c.stdout!, c.stderr!]) out.on('data', (x) => (log += x));
      child = c;
      c.on('close', (code) => setTimeout(() => void (child === c && !FINAL.includes(code ?? 0) && go().catch((e) => (log += `${e}\n`))), 50));
    };
    await go();
  },
  async forget(net) { rmSync(at('data/bridge', net), { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); },
  // Программу скачивает CRM: службе в сеть ходить незачем.
  fetch: async () => { throw new Error('служба пошла в сеть'); },
  free: async () => 100 * 1024 ** 3, open: (x) => [process.execPath, x], run: { every: 150, patience: 60_000 }, waits: { start: 30, update: 60, calm: 0.5 },
};
let over = false;
async function service(): Promise<void> {
  for (; !over; await sleep(50)) for (const name of readdirSync(at('data')).includes('ask') ? readdirSync(at('data/ask')) : []) {
    const a = readBridgeAsk(JSON.parse(readFileSync(at('data/ask', name), 'utf8')));
    rmSync(at('data/ask', name));
    assert.ok(a, 'служба не поняла просьбу CRM');
    await serveBridge(h, hands, a);
  }
}

// ——— Проверка ———

let t: TestApp;
let working: Promise<void>;
const page = (): Promise<BridgesPage> => ok(t.admin.get('/bridges'));
const bridge = async (): Promise<BridgeView> => (await page()).bridges[0];
const number = (id: string): Promise<NumberView> => ok(t.admin.get(`/messengers/${id}`));
async function until<T>(what: string, get: () => Promise<T>, seconds = 60): Promise<Exclude<T, false | null | undefined>> {
  for (const stop = Date.now() + seconds * 1000; Date.now() < stop; await sleep(50)) {
    await settle(t);
    const x = await get();
    if (x) return x as Exclude<T, false | null | undefined>;
  }
  throw new Error(`Не дождались: ${what}\n${JSON.stringify(await page(), null, 1)}\n${log.slice(-3000)}`);
}
const rest = () => until('служба закончила', async () => { const b = await bridge(); return !b.job && b; }, 120);
const ask = async (what: string, version?: string) => {
  await ok(t.admin.post('/bridges/wa/ask', { do: what, ...(version ? { version } : {}) }));
  return rest();
};
const tell = (x: object): Promise<any> => new Promise((done, fail) => request({ socketPath: `${ways.bridge}-say`, method: 'POST' }, (r) => {
  let text = '';
  r.on('data', (d) => (text += d)).on('end', () => (r.statusCode === 200 ? done(JSON.parse(text)) : fail(new Error(text))));
}).on('error', fail).end(JSON.stringify(x)));
const says = async (news: News) => assert.equal((await tell({ do: 'says', own: OWN, news })).status, 200);
const publish = async (no: number, wa: object[]) => {
  list = packList(no, wa, key.secret);
  return ok<BridgesPage>(t.admin.post('/bridges/look'));
};
const notices = async () => (await t.sql<{ text: string }[]>`select text from notifications where user_id = ${t.admin.id} order by created_at`).map((n) => n.text);

before(async () => {
  for (const x of ['state', 'data', 'run', 'temp']) mkdirSync(at(x), { recursive: true });
  await new Promise<void>((done) => github.listen(0, '127.0.0.1', done));
  const web = `http://127.0.0.1:${(github.address() as AddressInfo).port}`;
  t = await testApp();
  Object.assign(config, { systemDir: at('state'), dataDir: at('data'), innerHosts: [web.slice(7)] });
  Object.assign(hub, { web, repo: 'our/crm' });
  Object.assign(trust, { keys: [key.open], own: at('own-list.json') });
  await new BridgeState(h, hands).change(() => {});
  working = service();
});
after(async () => {
  over = true;
  await working;
  await end();
  await t.close();
  Object.assign(config, { systemDir: was.systemDir, dataDir: was.dataDir, innerHosts: was.inner });
  Object.assign(hub, was.hub);
  github.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

let id = '';
let dialog = '';
test('программа ставится с кнопки: CRM скачивает её у авторов, служба сверяет и запускает', async () => {
  const first = await publish(1, [entry('0.2612.0', programs['0.2612.0'])]);
  assert.deepEqual([first.off, first.list.no, first.bridges[0].state, first.bridges[0].next?.version], [null, 1, 'none', '0.2612.0']);
  await ok(t.admin.post('/bridges/wa/ask', { do: 'install' }));
  const going = await bridge();
  assert.deepEqual([going.state, going.job?.stage], ['busy', 'loading'], 'ход виден сразу после нажатия');
  const b = await rest();
  assert.deepEqual([b.state, b.version, b.error, b.numbers], ['on', '0.2612.0', null, 0], log);
  assert.match(b.program.source!, /tree\/v0\.2612\.0$/);
  assert.ok(asked.includes('/mautrix/whatsapp/releases/download/v0.2612.0/mautrix-whatsapp-amd64'));
  assert.deepEqual(readdirSync(at('data/bridges')), ['bridges.json'], 'второй экземпляр программы место не занимает');
  assert.ok((await notices()).some((x) => /Программа моста поставлена/.test(x)));
});

test('номер входит по коду, клиент пишет, ответ доходит и прочитан', async () => {
  ({ id } = await ok(t.admin.post('/channels/accounts', { channel: 'whatsapp_bridge', name: 'Отдел продаж', data: { vanish: 'wipe', calls: 'wait' } })));
  await ok(t.admin.post(`/messengers/${id}/login`, { agree: 1, personal: ['+7 777 000 00 55'] }));
  await until('код на экране', async () => (await number(id)).login?.qr && (await tell({})).waiting);
  await tell({ do: 'scan', phone: OWN });
  assert.equal((await until('вход', async () => { const n = await number(id); return n.login?.step === 'done' && n; })).state, 'on');
  await says({ chat: '77770000001@s.whatsapp.net', phone: '77770000001', name: 'Мария', text: 'Здравствуйте, сколько стоит доставка?' });
  ({ id: dialog } = await until('диалог', async () => (await t.sql<{ id: string }[]>`select id from dialogs`)[0]));
  assert.ok(JSON.stringify(await ok(t.admin.get('/inbox'))).includes(dialog), 'диалог во «Входящих»');
  await ok(t.admin.post(`/inbox/${dialog}/messages`, { text: 'Бесплатно', press: 'press-0001' }));
  const sent = await until('доставка', async () => (await ok(t.admin.get(`/inbox/${dialog}`))).messages.find((m: any) => m.text === 'Бесплатно' && m.status === 'delivered'));
  assert.equal(sent.incoming, false);
  assert.equal((await tell({})).reached.length, 1);
  // Личный номер, вписанный до входа, сюда не попадает.
  await tell({ do: 'says', own: OWN, news: { chat: '77770000055@s.whatsapp.net', phone: '77770000055', name: 'Мама', text: 'Купи хлеб' } });
  await settle(t);
  assert.equal((await t.sql`select 1 from client_messages where text = 'Купи хлеб'`).length, 0);
  assert.equal((await bridge()).numbers, 1);
});

test('обновление: номер возвращается на связь, переписка продолжается', async () => {
  const p = await publish(2, [entry('0.2613.0', programs['0.2613.0']), entry('0.2612.0', programs['0.2612.0'])]);
  assert.equal(p.bridges[0].next?.version, '0.2613.0');
  const b = await ask('update');
  assert.deepEqual([b.state, b.version, b.previous, b.error], ['on', '0.2613.0', '0.2612.0', null], log);
  await until('номер на связи', async () => (await number(id)).state === 'on');
  await says({ chat: '77770000001@s.whatsapp.net', text: 'Спасибо!' });
  await until('сообщение после обновления', async () => (await ok(t.admin.get(`/inbox/${dialog}`))).messages.some((m: any) => m.text === 'Спасибо!'));
});

test('новая версия падает: возвращается прежняя, номер подключён, администратор знает', async () => {
  await publish(3, [entry('0.2614.0', programs['0.2614.0']), entry('0.2613.0', programs['0.2613.0']), entry('0.2612.0', programs['0.2612.0'])]);
  const b = await ask('update');
  assert.deepEqual([b.state, b.version], ['on', '0.2613.0'], log);
  assert.match(b.error!, /Работает прежняя версия/);
  assert.ok((await notices()).some((x) => /Обновить программу моста: не вышло/.test(x)));
  await ok(t.admin.post(`/inbox/${dialog}/messages`, { text: 'Мы на месте' }));
  await until('доставка', async () => (await ok(t.admin.get(`/inbox/${dialog}`))).messages.some((m: any) => m.text === 'Мы на месте' && m.status === 'delivered'));
});

test('отключение: пока номер работает, программу не убрать. Потом не остаётся ни её, ни ключей, а переписка на месте', async () => {
  const no = await t.admin.post('/bridges/wa/ask', { do: 'remove' });
  assert.equal(no.status, 400);
  assert.match(no.body.error.message, /Сначала отключите номера/);
  // Выход ждёт свежего рассказа присмотра, а тот в это время пишет его сам.
  assert.deepEqual(await ok(t.admin.post(`/messengers/${id}/logout`)), { clean: true, text: 'Номер отключён от CRM' });
  await ok(t.admin.del(`/channels/accounts/${id}`));
  const b = await ask('remove');
  assert.deepEqual([b.state, b.version, b.numbers], ['none', null, 0], log);
  for (const x of ['bridge/wa', 'state/bridge-wa.json', 'data/bridge/wa', 'programs/wa/0.2613.0']) assert.ok(!existsSync(at(x)), x);
  assert.equal((await ok(t.admin.get(`/inbox/${dialog}`))).messages.length, 4);
  assert.equal((JSON.parse(readFileSync(at('state/bridges.json'), 'utf8')) as BridgesFile).last.wa!.do, 'remove');
});
