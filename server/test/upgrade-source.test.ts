// Новые версии с GitHub: открытое хранилище, закрытое с ключом доступа, ссылка на файл для человека, загрузка кусками, кому показывать кнопку «Обновить».
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import type { SystemView } from '@crm/shared/upgrade/system';
import { config } from '../src/config.ts';
import { writeFeed } from '../src/modules/system/release.ts';
import { fileUrl, hub, placeOf } from '../src/modules/system/source.ts';
import { hurrySystem, systemTick } from '../src/modules/system/tick.ts';
import { ownVersion } from '../src/modules/system/version.ts';
import { needRelease, trust } from '../src/modules/system/versions.ts';
import { packRelease } from '../scripts/release/pack.ts';
import { testApp, type Client, type TestApp } from './helpers.ts';
import { newKey } from './upgrade-kit.ts';

let t: TestApp;
let dir: string;
let junior: Client;
const own = newKey();
const was = { hub: { ...hub }, systemDir: config.systemDir, dataDir: config.dataDir, inner: config.innerHosts, trust: { ...trust } };
const [major, minor] = ownVersion().version.split('.').map(Number);
const NEXT = `${major}.${minor + 1}.0`;
const NAME = `crm-${NEXT}.tar`;
const TOKEN = 'github_pat_проверка'.replace(/[^\x21-\x7e]/g, 'x');
let body: Buffer;
let feed: string;

/** Подставной GitHub: страницы, API и отдельный сервер, с которого он отдаёт сами файлы. */
const asked: string[] = [];
const servers: Server[] = [];
/** open: хранилище открыто всем. expired: у ключа доступа вышел срок. hold: ответ задерживается, пока не отпустят. */
const github: { open: boolean; expired: boolean; hold: Promise<void> | null } = { open: true, expired: false, hold: null };
const listen = (name: string, answer: (req: IncomingMessage, res: ServerResponse) => void) => new Promise<string>((done) => {
  const s = createServer((req, res) => {
    asked.push(`${name} ${req.url} ${req.headers.authorization ? 'с ключом' : 'без ключа'} ${req.headers['user-agent']}`);
    answer(req, res);
  }).listen(0, '127.0.0.1', () => done(`http://127.0.0.1:${(s.address() as AddressInfo).port}`));
  servers.push(s);
});
const go = (res: ServerResponse, to: string) => void res.writeHead(302, { location: to }).end();
const none = (res: ServerResponse, status = 404) => void res.writeHead(status).end('{}');

const ok = (r: { status: number; body: any }) => {
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
};
const fails = (r: { status: number; body: any }, status: number, like: RegExp) => {
  assert.equal(r.status, status, JSON.stringify(r.body));
  assert.match(r.body.error.message, like);
};
const state = async (): Promise<SystemView> => ok(await t.admin.get('/system'));

before(async () => {
  dir = mkdtempSync(resolve(import.meta.dirname, '.files-'));
  for (const x of ['state', 'data']) mkdirSync(resolve(dir, x));
  t = await testApp();
  junior = await t.user({ roles: ['junior'] });
  const news = { en: [{ version: NEXT, date: '2027-02-01', about: 'Check', parts: [] }] };
  const made = await packRelease({ version: NEXT, date: '2027-02-01', from: '1.0.0', platform: 'linux-x64', node: '26.0.0', news, migrations: [], links: {}, files: new Map([['a.txt', Buffer.alloc(300_000, 'x')]]), exec: () => false, install: Buffer.from('') }, resolve(dir, NAME), own.secret);
  body = readFileSync(resolve(dir, NAME));
  feed = writeFeed({ product: 'crm', news, releases: [{ version: NEXT, date: '2027-02-01', from: '1.0.0', platform: 'linux-x64', file: NAME, bytes: body.length, sha256: made.sha256 }] }, own.secret);
  const files: Record<string, Buffer | string> = { '/versions.json': feed, [`/${NAME}`]: body };
  const store = await listen('файлы', (req, res) => (files[req.url!] ? void res.end(files[req.url!]) : none(res)));
  const web = await listen('страницы', async (req, res) => {
    await github.hold;
    if (!github.open) return none(res);
    if (req.url === '/our/crm/releases/latest/download/versions.json') return go(res, `/our/crm/releases/download/v${NEXT}/versions.json`);
    const m = /^\/our\/crm\/releases\/download\/v([\d.]+)\/([\w.-]+)$/.exec(req.url!);
    return m && m[1] === NEXT ? go(res, `${store}/${m[2]}`) : none(res);
  });
  const api = await listen('api', (req, res) => {
    if (github.expired || req.headers.authorization !== `Bearer ${TOKEN}`) return none(res, 401);
    if (req.url === '/repos/our/crm/releases/latest' || req.url === `/repos/our/crm/releases/tags/v${NEXT}`) return void res.end(JSON.stringify({ assets: ['versions.json', NAME].map((name, i) => ({ name, url: `${api}/repos/our/crm/releases/assets/${i}` })) }));
    const m = /assets\/(\d)$/.exec(req.url!);
    if (!m || req.headers.accept !== 'application/octet-stream') return none(res);
    return go(res, `${store}/${['versions.json', NAME][Number(m[1])]}`);
  });
  Object.assign(hub, { web, api, repo: 'our/crm' });
  config.innerHosts = [...was.inner, ...[store, web, api].map((x) => new URL(x).host)];
  Object.assign(config, { systemDir: resolve(dir, 'state'), dataDir: resolve(dir, 'data') });
  Object.assign(trust, { keys: [own.open], platform: 'linux-x64' });
  writeFileSync(resolve(dir, 'state/state.json'), JSON.stringify({ version: ownVersion().version, since: new Date().toISOString(), seenAt: new Date().toISOString(), previous: null, job: null }));
});
after(async () => {
  for (const s of servers) {
    s.close();
    s.closeAllConnections();
  }
  Object.assign(hub, was.hub);
  Object.assign(config, { systemDir: was.systemDir, dataDir: was.dataDir, innerHosts: was.inner });
  Object.assign(trust, was.trust);
  await t.close();
  rmSync(dir, { recursive: true, force: true });
});

test('адрес хранилища понимается в любом виде, а файл берётся из выпуска своей версии', () => {
  const feedAt = `${hub.web}/our/crm/releases/latest/download/versions.json`;
  for (const x of ['github', `${hub.web}/our/crm`, `${hub.web}/our/crm/`, `${hub.web}/our/crm.git`, `${hub.web}/our/crm/releases`, `${hub.web}/our/crm/releases/latest`, feedAt]) assert.deepEqual(placeOf(x), { feed: feedAt, repo: 'our/crm' }, x);
  assert.equal(fileUrl(placeOf('github')!, { version: '1.4.0', file: 'crm-1.4.0.tar' }), `${hub.web}/our/crm/releases/download/v1.4.0/crm-1.4.0.tar`);
  assert.deepEqual(placeOf('https://example.com/crm/versions.json'), { feed: 'https://example.com/crm/versions.json', repo: null });
  assert.equal(fileUrl(placeOf('https://example.com/crm/versions.json')!, { version: '1.4.0', file: 'files/crm-1.4.0.tar' }), 'https://example.com/crm/files/crm-1.4.0.tar');
  assert.equal(placeOf(''), null);
});

test('открытое хранилище: версию видно без настройки, кнопка только у тех, кому о ней сообщают', async () => {
  const before = await state();
  assert.deepEqual([before.source, before.repo, before.project, before.token, before.release], ['github', 'our/crm', 'our/crm', false, null]);
  assert.deepEqual(ok(await t.admin.get('/system/version')).next, null);
  assert.equal(ok(await t.admin.post('/system/look')).release.version, NEXT);
  const { release } = await state();
  assert.deepEqual([release?.version, release?.ready, release?.url, release?.page], [NEXT, false, `${hub.web}/our/crm/releases/download/v${NEXT}/${NAME}`, `${hub.web}/our/crm/releases/tag/v${NEXT}`]);
  assert.deepEqual(ok(await t.admin.get('/system/version')).next, { version: NEXT, care: false, fix: false });
  assert.equal(ok(await junior.get('/system/version')).next, null, 'сотруднику обновление не предлагают');
  const [note] = await t.sql`select link from notifications where user_id = ${t.admin.id} and text like ${`Вышла версия ${NEXT}%`}`;
  assert.equal(note.link, '/settings/system?update');
  await needRelease(t.sql, NEXT);
  assert.equal((await state()).release?.ready, true, 'файл скачан и подпись верна');
  assert.ok(asked.length >= 5 && asked.every((x) => x.endsWith('без ключа CRM')), asked.join('\n'));
  rmSync(resolve(dir, 'data/releases'), { recursive: true });
});

test('закрытое хранилище: без ключа понятный отказ, ключ уходит только GitHub и нигде не виден', async () => {
  github.open = false;
  fails(await t.admin.post('/system/look'), 400, /выпусков пока нет, или оно закрыто/);
  fails(await t.admin.put('/settings/system', { token: 'с пробелом и буквами' }), 400, /./);
  ok(await t.admin.put('/settings/system', { token: `${TOKEN}1` }));
  fails(await t.admin.post('/system/look'), 400, /не принял ключ доступа/);
  ok(await t.admin.put('/settings/system', { token: TOKEN }));
  asked.length = 0;
  assert.equal(ok(await t.admin.post('/system/look')).release.version, NEXT);
  await needRelease(t.sql, NEXT);
  assert.equal((await state()).release?.ready, true);
  assert.ok(asked.filter((x) => x.startsWith('api')).every((x) => x.includes('с ключом')), asked.join('\n'));
  assert.ok(asked.filter((x) => x.startsWith('файлы')).length === 2 && asked.filter((x) => x.startsWith('файлы')).every((x) => x.includes('без ключа')), asked.join('\n'));
  assert.ok(!JSON.stringify(await state()).includes(TOKEN));
  assert.ok(!JSON.stringify(await t.sql`select * from settings`).includes(TOKEN) && !JSON.stringify(await t.sql`select * from audit_log`).includes(TOKEN));
  assert.equal((await state()).token, true);
  ok(await t.admin.put('/settings/system', { token: null }));
  assert.equal((await state()).token, false);
  assert.equal((await state()).source, 'github', 'ключ меняют отдельно от адреса');
  fails(await junior.put('/settings/system', { token: TOKEN }), 403, /./);
  rmSync(resolve(dir, 'data/releases'), { recursive: true });
  github.open = true;
});

test('у ключа вышел срок: администратор узнаёт об этом сам и один раз', async () => {
  Object.assign(github, { open: false, expired: false });
  ok(await t.admin.put('/settings/system', { token: TOKEN }));
  ok(await t.admin.post('/system/look'));
  const notes = async () => (await t.sql<{ text: string; link: string }[]>`select text, link from notifications where user_id = ${t.admin.id} and text like 'CRM больше не узнаёт%'`);
  /** Прошли сутки, пора спросить снова. Ждёт, пока ответ запишется. */
  const nextDay = async () => {
    await t.sql`update settings set value = value || ${t.sql.json({ checkedAt: new Date(Date.now() - 2 * 86_400_000).toISOString() })} where key = 'system_known'`;
    hurrySystem();
    await systemTick(t.sql);
    for (let i = 0; i < 600; i++, await sleep(50)) if (Date.now() - Date.parse((await state()).checkedAt!) < 60_000) break;
    await sleep(200);
  };
  await nextDay();
  assert.equal((await notes()).length, 0, 'ключ действует, говорить не о чем');
  github.expired = true;
  await nextDay();
  assert.match((await state()).checkError!, /не принял ключ доступа к хранилищу our\/crm: у него вышел срок/);
  await nextDay();
  const said = await notes();
  assert.equal(said.length, 1, JSON.stringify(said));
  assert.match(said[0].text, /вышел срок/);
  assert.equal(said[0].link, '/settings/system');
  // Хранилище открыли, а просроченный ключ так и остался вписан.
  github.open = true;
  asked.length = 0;
  await nextDay();
  const now = await state();
  assert.deepEqual([now.checkError, now.release?.version, now.token], [null, NEXT, true]);
  rmSync(resolve(dir, 'data/releases'), { recursive: true, force: true });
  await needRelease(t.sql, NEXT);
  assert.equal((await state()).release?.ready, true, 'файл тоже скачался');
  assert.ok(asked.filter((x) => !x.startsWith('api')).every((x) => x.includes('без ключа')), asked.join('\n'));
  rmSync(resolve(dir, 'data/releases'), { recursive: true });
  ok(await t.admin.put('/settings/system', { token: null }));
  github.expired = false;
});

test('файл кусками: повтор куска не портит файл, сбой заметен, последний кусок проверяет подпись', async () => {
  const send = async (id: string, at: number, part: Buffer, last: boolean) => {
    const head = Buffer.from('--x\r\ncontent-disposition: form-data; name="file"; filename="crm.tar"\r\ncontent-type: application/x-tar\r\n\r\n');
    const r = await t.app.inject({ method: 'POST', url: `/api/system/releases?id=${id}&at=${at}&last=${last ? 1 : 0}`, headers: { cookie: t.admin.cookie, 'x-crm': '1', 'content-type': 'multipart/form-data; boundary=x' }, payload: Buffer.concat([head, part, Buffer.from('\r\n--x--\r\n')]) });
    return { status: r.statusCode, body: r.json() };
  };
  const id = randomUUID();
  const [a, b] = [Math.floor(body.length / 3), Math.floor((body.length / 3) * 2)];
  assert.deepEqual(ok(await send(id, 0, body.subarray(0, a), false)), { version: null });
  fails(await send(id, b, body.subarray(b), true), 409, /Загрузка прервалась/);
  ok(await send(id, a, body.subarray(a, b), false));
  ok(await send(id, a, body.subarray(a, b), false));
  assert.deepEqual(ok(await send(id, b, body.subarray(b), true)), { version: NEXT });
  assert.equal((await state()).release?.ready, true);
  const bad = Buffer.from(body);
  bad[bad.length >> 1] ^= 1;
  fails(await send(randomUUID(), 0, bad, true), 400, /./);
});

test('файл собран для другой системы: о версии говорим, а кнопкой её не ставим', async () => {
  rmSync(resolve(dir, 'data/releases'), { recursive: true, force: true });
  ok(await t.admin.post('/system/look'));
  trust.platform = 'linux-arm64';
  try {
    const other = { their: 'linux-x64', ours: 'linux-arm64' };
    const { release } = await state();
    assert.deepEqual([release?.version, release?.other], [NEXT, other]);
    assert.equal(ok(await t.admin.get('/system/version')).next.version, NEXT);
    fails(await t.admin.post('/system/asks', { kind: 'update', version: NEXT }), 400, /собран для другой системы: linux-x64, а здесь linux-arm64/);
  } finally {
    trust.platform = 'linux-x64';
  }
  assert.equal((await state()).release?.other, null);
});

test('место сменили, пока шёл ответ: прежний ответ не запоминается', async () => {
  let letGo = () => {};
  github.hold = new Promise((done) => (letGo = done));
  asked.length = 0;
  const going = t.admin.post('/system/look');
  while (!asked.length) await sleep(10);
  ok(await t.admin.put('/settings/system', { source: '' }));
  letGo();
  await going;
  github.hold = null;
  const after = await state();
  assert.deepEqual([after.release, after.checkedAt], [null, null]);
  ok(await t.admin.put('/settings/system', { source: 'github' }));
});

test('своё место, никуда и снова GitHub', async () => {
  ok(await t.admin.put('/settings/system', { source: '' }));
  const none = await state();
  assert.deepEqual([none.source, none.repo], ['', null]);
  fails(await t.admin.post('/system/look'), 400, /не выбрано/);
  fails(await t.admin.put('/settings/system', { source: 'http://example.com/versions.json' }), 400, /https/);
  assert.equal(ok(await t.admin.put('/settings/system', { source: 'https://example.com/versions.json' })).source, 'https://example.com/versions.json');
  assert.equal(ok(await t.admin.put('/settings/system', { source: 'github' })).source, 'github');
  assert.equal((await state()).repo, 'our/crm');
});
