// Список мостов у владельца проекта: сверка с авторами, подпись, отправка на GitHub. Ключ временный, GitHub свой.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { bridgeFor, bridgeIn, bridgeRefusal, BRIDGES, readBridgeList, type BridgeList, type BridgeNet } from '@crm/shared/upgrade/bridges';
import { RELEASE_KEYS } from '@crm/shared/upgrade/keys';
import { LIST, needNext, needSame, sendBridges, signBridges } from '../scripts/release/bridges.ts';
import { hub } from '../scripts/release/send.ts';
import { readFeed, writeFeed } from '../src/modules/system/release.ts';
import { root } from '../src/config.ts';
import { READY_NETS } from '../../deploy/lib/bridge-files.ts';
import { newKey } from './upgrade-kit.ts';

const key = newKey();
const list: BridgeList = { ...LIST, at: '2027-01-01' };
const copy = (fn: (l: BridgeList) => void): BridgeList => {
  const l = structuredClone(list);
  fn(l);
  return l;
};
const wa = (l: BridgeList) => l.nets.wa![0];
const real = { ...hub };
/** Что просили у GitHub, по порядку. */
const asked: string[] = [];
let assets: { id: number; name: string; size: number; state: string; text?: string }[] = [];
let made: Record<string, unknown> | null = null;
/** Что лежит у авторов, по хранилищам. */
let authors: Record<string, object[]> = {};
const server = createServer((req, res) => {
  let text = '';
  req.on('data', (x) => (text += x)).on('end', () => {
    const at = req.url!.replace(/\?.*/, '');
    asked.push(`${req.method} ${req.url}`);
    const give = (x: unknown, code = 200) => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(x));
    const release = () => ({ id: 1, html_url: 'https://github.test/x', assets });
    if (at.startsWith('/repos/mautrix/')) return give({ assets: authors[at.split('/')[3]] ?? [] });
    if (req.method === 'GET') return made ? give(release()) : give({}, 404);
    if (req.method === 'DELETE') { assets = assets.filter((a) => a.id !== Number(at.split('/').at(-1))); return give(null, 200); }
    if (req.method === 'PATCH') { const a = assets.find((x) => x.id === Number(at.split('/').at(-1)))!; a.name = (JSON.parse(text) as { name: string }).name; return give(a); }
    if (at.endsWith('/assets')) { const a = { id: assets.length + 10, name: new URL(req.url!, 'http://x').searchParams.get('name')!, size: Buffer.byteLength(text), state: 'uploaded', text }; assets.push(a); return give(a); }
    made = JSON.parse(text) as Record<string, unknown>;
    give(release());
  });
});
before(async () => {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  Object.assign(hub, { api: at, uploads: at });
});
after(() => {
  Object.assign(hub, real);
  server.close();
});

test('первая запись: подписывается, читается службой и ставится на amd64', async () => {
  const text = await signBridges(list, key.secret);
  const { list: l } = await readBridgeList(text, [key.open]);
  assert.deepEqual(l, list);
  const r = bridgeFor(l, 'wa', { crm: '1.5.0', arch: 'amd64' })!;
  assert.equal(r.version, '0.2612.0');
  assert.equal(r.files.amd64!.sha256, '6b13460edc879e3da698e8ff88f4b99f8f26c296d05cfec46595a1ae11ac7078');
  assert.match(bridgeRefusal(r, { crm: '1.5.0', arch: 'arm64' })!.text, /процессора/, 'непроверенный процессор не обещаем');
  assert.ok((await readBridgeList(text, RELEASE_KEYS)).wrong, 'временный ключ настоящие CRM не примут');
});

test('в списке есть все мосты, которые умеет служба, и только со страниц их авторов', async () => {
  assert.deepEqual(Object.keys(LIST.nets).sort(), [...READY_NETS].sort());
  for (const [net, all] of Object.entries(list.nets) as [BridgeNet, (typeof list.nets)['wa'] & object][]) for (const r of all) {
    const { home, program } = BRIDGES[net];
    assert.equal(r.source, `${home}/tree/v${r.version}`);
    for (const [arch, f] of Object.entries(r.files)) assert.equal(f.url, `${home}/releases/download/v${r.version}/${program}-${arch}`);
  }
  const tg = bridgeIn(list, 'tg', '0.2612.0')!;
  assert.deepEqual([tg.files.amd64!.size, tg.files.amd64!.sha256], [59_725_936, 'e531139934eecac58e7286f5534d99e52864d7a5e987660e4177500972b97c2b']);
  assert.equal(bridgeFor(list, 'tg', { crm: '1.4.9', arch: 'amd64' }), null, 'старая CRM Телеграма не умеет');
  assert.match(bridgeRefusal(tg, { crm: '1.5.0', arch: 'arm64' })!.text, /процессора/);
});

test('подписи списка мостов и выпусков CRM друг к другу не подходят', async () => {
  const text = await signBridges(list, key.secret);
  assert.throws(() => readFeed(text, [key.open]), /Подпись не сходится/);
  const feed = writeFeed({ product: 'crm', releases: [], news: { en: [] } } as never, key.secret);
  assert.match((await readBridgeList(feed, [key.open])).wrong!.text, /Подпись/);
});

test('опечатка, забытый номер и пропавшая версия останавливают до подписи', async () => {
  for (const wrong of [copy((l) => (wa(l).version = 'v0.2612.0')), copy((l) => (wa(l).files.amd64!.sha256 = 'AB')), copy((l) => (wa(l).date = '16.12.2026')), copy((l) => l.nets.wa!.push({ ...wa(l), version: '0.2701.0' }))]) await assert.rejects(signBridges(wrong, key.secret), /записан с ошибкой/);
  needNext(list, null);
  needNext(list, list);
  const stop = copy((l) => (wa(l).mark = 'stop'));
  assert.throws(() => needNext(stop, list), /поставьте no: 2/);
  needNext({ ...stop, no: 2 }, list);
  assert.throws(() => needNext({ no: 2, nets: { wa: [] } }, list), /wa 0\.2612\.0, tg 0\.2612\.0/);
  assert.throws(() => needNext(list, { ...list, no: 5 }), /меньше прежнего/);
});

test('сумма и размер сверяются со страницей авторов', async () => {
  const [f, g] = [wa(list).files.amd64!, list.nets.tg![0].files.amd64!];
  const fine = { whatsapp: [{ name: 'mautrix-whatsapp-amd64', size: f.size, digest: `sha256:${f.sha256}` }], telegram: [{ name: 'mautrix-telegram-amd64', size: g.size, digest: `sha256:${g.sha256}` }] };
  authors = fine;
  await needSame(list);
  assert.deepEqual(asked.slice(-2), ['GET /repos/mautrix/whatsapp/releases/tags/v0.2612.0', 'GET /repos/mautrix/telegram/releases/tags/v0.2612.0']);
  for (const net of ['whatsapp', 'telegram'] as const) {
    authors = { ...fine, [net]: [{ ...fine[net][0], digest: `sha256:${'0'.repeat(64)}` }] };
    await assert.rejects(needSame(list), /у авторов/);
  }
  authors = {};
  await assert.rejects(needSame(list), /нет файла/);
  await assert.rejects(needSame(copy((l) => (wa(l).files.amd64!.url = 'https://evil.test/x'))), /выпуске авторов/);
});

test('отправка: выпуск не последний, прежний список убирают, когда новый уже дошёл', async () => {
  asked.length = 0;
  await sendBridges('первый', 'o/r', 'key');
  assert.deepEqual([made!.tag_name, made!.prerelease, made!.make_latest], ['bridges', true, 'false']);
  await sendBridges('второй', 'o/r', 'key');
  assert.deepEqual(assets.map((a) => [a.name, a.text]), [['bridges.json', 'второй']]);
  const [up, gone] = [asked.findLastIndex((x) => x.startsWith('POST')), asked.findLastIndex((x) => x.startsWith('DELETE'))];
  assert.ok(up < gone, asked.join('\n'));
});

test('чужим ключом команда не подписывает и файл не трогает', () => {
  const dir = mkdtempSync(resolve(import.meta.dirname, '.files-'));
  try {
    const at = resolve(dir, 'key.pem');
    writeFileSync(at, newKey().secret.export({ type: 'pkcs8', format: 'pem' }));
    const out = resolve(root, 'deploy/files/bridges.json');
    const was = existsSync(out);
    // До ключа команда спрашивает GitHub. Без сети она остановится ещё раньше, и это тоже отказ.
    const r = spawnSync(process.execPath, [resolve(root, 'server/scripts/release/bridges.ts')], { encoding: 'utf8', windowsHide: true, env: { ...process.env, NODE_TEST_CONTEXT: undefined, CRM_RELEASE_KEY: at } });
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr, /нет в RELEASE_KEYS|GitHub|fetch failed/);
    assert.equal(existsSync(out), was);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
