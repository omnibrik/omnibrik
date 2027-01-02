// Мосты глазами CRM: где их не поставить и почему, подписанный список, просьбы к службе, что замечает сама CRM, обновление без человека, операции агента.
// Службы здесь нет: её файлы пишет проверка. Весь путь с настоящей службой в bridges-path.test.ts.
import assert from 'node:assert/strict';

import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { BRIDGE_MEMORY, BRIDGE_REQUESTS, type BridgeAsk, type BridgeJob, type BridgesFile, type BridgesPage } from '@crm/shared/upgrade/bridges';
import { config } from '../src/config.ts';
import { hear } from '../src/core/bus.ts';
import { trust } from '../src/modules/bridges/list.ts';
import { numbersIn, pulseOf } from '../src/modules/bridges/state.ts';
import { bridgesIdle, bridgesTick, hurryBridges, patience } from '../src/modules/bridges/work.ts';
import { hub } from '../src/modules/system/source.ts';
import { makeKey } from './api-kit.ts';
import { ok } from './channels-kit.ts';
import { testApp, type Client, type TestApp } from './helpers.ts';
import { APP, entry, packList, type Entries } from './upgrade-bridges-kit.ts';
import { newKey } from './upgrade-kit.ts';

const dir = mkdtempSync(resolve(import.meta.dirname, '.files-'));
const at = (...x: string[]) => resolve(dir, ...x);
const [key, alien] = [newKey(), newKey()];
/** Мостов три, и у каждой работы сказано, чей он. Сколько аккаунтов у Телеграма, решает проверка. */
let accounts = 0;
const was = { systemDir: config.systemDir, dataDir: config.dataDir, inner: config.innerHosts, messengers: config.messengers, hub: { ...hub }, trust: { ...trust }, patience: { ...patience } };
const [v12, v13, tg12, ig12] = [Buffer.from('программа 12'), Buffer.from('программа 13'), Buffer.from('программа Телеграма'), Buffer.from('программа Instagram')];
/** Одна версия у каждого из остальных. */
const others: Record<string, Buffer> = { '/mautrix/telegram/releases/download/v0.2612.0/mautrix-telegram-amd64': tg12, '/mautrix/meta/releases/download/v0.2612.0/mautrix-instagram-amd64': ig12 };
let list = '';
/** Что отдаёт страница авторов. */
let programs: Record<string, Buffer> = {};
const asked: string[] = [];
const github = createServer((req, res) => {
  asked.push(`${req.url} ${req.headers['user-agent']} ${req.headers.authorization ?? ''}`.trim());
  const body = req.url === '/our/crm/releases/download/bridges/bridges.json' ? list : programs[/\/v([\d.]+)\/mautrix-whatsapp-amd64$/.exec(req.url!)?.[1] ?? ''] ?? others[req.url!];
  return body ? void res.end(body) : void res.writeHead(404).end();
});

let t: TestApp;
let junior: Client;
let file: BridgesFile;
let n = 0;
/** Служба написала о себе. Время файла двигаем сами: на Windows две записи подряд могут получить одно и то же. */
const write = (change: (f: BridgesFile) => void = () => {}) => {
  change(file);
  writeFileSync(at('state/bridges.json'), JSON.stringify(file));
  const when = new Date(Date.now() + ++n);
  utimesSync(at('state/bridges.json'), when, when);
};
const stands = (version: string, previous: string | null = null, on = true) => write((f) => void (f.nets.wa = { version, since: '2027-01-01T00:00:00.000Z', previous, on }));
const job = (id: string, what: BridgeJob['do'], more: Partial<BridgeJob> = {}): BridgeJob => ({ id, net: 'wa', do: what, from: null, to: null, startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(), stage: 'wait', result: 'ok', error: null, by: null, ...more });
const pulse = (alive: boolean, signs: object = {}, memory = 47, startedAt = new Date().toISOString()) => {
  writeFileSync(at('state/bridge-wa.json'), JSON.stringify({ net: 'wa', bridge: '', crm: at('нет', 'crm.sock'), pulse: at('pulse.json'), needs: at('needs.json'), asToken: '', hsToken: '', shared: '', prefix: '' }));
  writeFileSync(at('pulse.json'), JSON.stringify({ at: new Date(alive ? Date.now() : 0).toISOString(), startedAt, version: '0.2612.0', memory, signs }));
};
const page = (): Promise<BridgesPage> => ok(t.admin.get('/bridges'));
const wa = async () => (await page()).bridges[0];
const tg = async () => (await page()).bridges.find((b) => b.net === 'tg')!;
const asks = (): BridgeAsk[] => (existsSync(at('data/ask')) ? readdirSync(at('data/ask')) : []).map((x) => JSON.parse(readFileSync(at('data/ask', x), 'utf8')) as BridgeAsk);
/** Дежурный процесс прошёл круг и всё, что он начал, закончилось. */
const tick = async () => {
  hurryBridges();
  await bridgesTick(t.sql);
  await bridgesIdle();
  await new Promise((done) => setTimeout(done, 30));
  await bridgesTick(t.sql);
  await bridgesIdle();
};
const ask = (body: object, who = t.admin) => who.post('/bridges/wa/ask', body);
const why = (r: { body: any }): string => r.body.error.message;
const notices = async (who = t.admin) => (await t.sql<{ text: string }[]>`select text from notifications where user_id = ${who.id} order by created_at, id`).map((x) => x.text);
const publish = (no: number, entries: Entries, secret = key.secret) => void (list = packList(no, entries, secret));
const putApp = (body: object, who = t.admin) => who.put('/bridges/tg/app', body);
const appAt = () => at('data/bridges/app-tg.json');
const both = (more: object = {}) => [entry('0.2613.0', v13, more), entry('0.2612.0', v12)];

before(async () => {
  for (const x of ['state', 'data']) mkdirSync(at(x));
  await new Promise<void>((done) => github.listen(0, '127.0.0.1', done));
  const web = `http://127.0.0.1:${(github.address() as AddressInfo).port}`;
  t = await testApp();
  junior = await t.user({ roles: ['junior'] });
  numbersIn.set('tg', async () => ({ all: accounts, online: 0 }));
  Object.assign(config, { innerHosts: [web.slice(7)], dataDir: at('data') });
  Object.assign(hub, { web, repo: 'our/crm' });
  Object.assign(trust, { keys: [key.open], own: at('own.json') });
});
beforeEach(async () => {
  Object.assign(config, { systemDir: at('state'), messengers: 'all', sandbox: false });
  Object.assign(patience, was.patience);
  for (const x of ['data/ask', 'data/bridges', 'own.json', 'pulse.json', 'state/bridge-wa.json', 'state/bridge-ig.json']) rmSync(at(x), { recursive: true, force: true });
  file = { off: null, arch: 'amd64', listNo: 0, nets: {}, job: null, last: {} };
  write();
  programs = { '0.2612.0': v12, '0.2613.0': v13 };
  list = '';
  accounts = 0;
  await t.sql`delete from settings where key in ('bridges', 'choices', 'bridge_app')`;
  await t.sql`delete from notifications`;
});
after(async () => {
  await t.close();
  Object.assign(config, { systemDir: was.systemDir, dataDir: was.dataDir, innerHosts: was.inner, messengers: was.messengers });
  Object.assign(hub, was.hub);
  Object.assign(trust, was.trust);
  github.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

test('где мост не поставить: причина на странице, в подключении и в ответе на просьбу одна и та же', async () => {
  for (const r of [junior.get('/bridges'), junior.post('/bridges/look'), ask({ do: 'install' }, junior)]) assert.equal((await r).status, 403);
  assert.equal((await t.admin.post('/bridges/x/ask', { do: 'install' })).status, 404);
  const cases: [string, () => void, RegExp][] = [
    ['plain', () => void (config.systemDir = ''), /без службы на сервере/], ['folder', () => write((f) => void (f.off = 'folder')), /запущена из папки/], ['image', () => write((f) => void (f.off = 'image')), /в папке с compose\.yml: git pull, потом docker compose build --pull, потом docker compose up -d/],
    ['arch', () => write((f) => void (f.off = 'arch')), /процессора/], ['closed', () => void (config.messengers = 'official'), /только официальные/], ['closed', () => void (config.messengers = 'off'), /мессенджеры выключены/], ['copy', () => void (config.sandbox = true), /пробной копии/],
  ];
  for (const [id, set, like] of cases) {
    Object.assign(config, { systemDir: at('state'), messengers: 'all', sandbox: false });
    write((f) => void (f.off = null));
    set();
    const p = await page();
    assert.equal(p.off?.id, id);
    assert.match(p.off!.text, like);
    assert.equal(p.bridges[0].state, 'none');
    for (const r of [ask({ do: 'install' }), t.admin.post('/bridges/look')]) {
      assert.equal((await r).status, 400, id);
      assert.match(why(await r), like);
    }
    const way = (await ok(t.admin.get('/channels'))).messengers.find((m: any) => m.id === 'whatsapp').ways.find((w: any) => w.channel === 'whatsapp_bridge');
    if (config.messengers === 'all') assert.equal(way.obstacle, p.off!.text);
    else assert.equal(way.state, 'off');
  }
  assert.deepEqual(asks(), []);
});

test('Docker: пока служба после обновления не сказала, можно ли здесь ставить мосты, подключение не предлагают. На Ubuntu ждать нечего', async () => {
  // Так лежат данные и состояние у коробки: deploy/lib/box.ts. Служба Ubuntu держит их рядом, и просьба разбудит её сразу.
  const box = at('data/system/state');
  mkdirSync(box, { recursive: true });
  config.systemDir = box;
  const p = await page();
  assert.equal(p.off?.id, 'checking');
  assert.match(p.off!.text, /ещё проверяет.*15 минут/);
  assert.match(why(await ask({ do: 'install' })), /ещё проверяет/);
  writeFileSync(resolve(box, 'bridges.json'), JSON.stringify(file));
  assert.equal((await page()).off, null);
  config.systemDir = at('state');
  rmSync(at('state/bridges.json'));
  assert.equal((await page()).off, null, 'Ubuntu');
});

test('список: чужая подпись, старый номер и пустое место не проходят, хороший виден сразу, о компании не спрашивают ничего', async () => {
  assert.deepEqual([(await wa()).next, (await page()).list.no], [null, null]);
  assert.match(why(await ask({ do: 'install' })), /Списка проверенных версий ещё нет/);
  list = '';
  assert.match(why(await t.admin.post('/bridges/look')), /Проверенных версий здесь пока не опубликовали/);
  assert.match((await page()).list.error!, /не опубликовали/);
  publish(5, both(), alien.secret);
  assert.match(why(await t.admin.post('/bridges/look')), /Подпись списка мостов не сходится/);
  publish(5, both());
  const p = await ok<BridgesPage>(t.admin.post('/bridges/look'));
  assert.deepEqual([p.list.no, p.list.error, p.bridges[0].next?.version, p.bridges[0].next?.bytes, p.bridges[0].program.version], [5, null, '0.2613.0', v13.length, '0.2613.0']);
  assert.match(p.bridges[0].program.source!, /v0\.2613\.0$/);
  publish(4, both());
  assert.match(why(await t.admin.post('/bridges/look')), /старый список мостов, номер 4, а CRM уже видела номер 5/);
  assert.equal((await wa()).next?.version, '0.2613.0', 'прежний список остался');
  assert.ok(asked.every((x) => / CRM$/.test(x)), asked.join('\n'));
  // Администратор принёс службе более новый список: из старого предлагать нельзя.
  write((f) => void (f.listNo = 6));
  assert.equal((await wa()).next, null);
  // Такой же пришёл и с самой CRM: он новее, берём его.
  writeFileSync(at('own.json'), packList(7, [entry('0.2612.0', v12)], key.secret));
  assert.deepEqual([(await page()).list.no, (await wa()).next?.version], [7, '0.2612.0']);
});

test('просьба: файл скачан и сверен, службе ушли только нужные поля, вторая ждёт первую', async () => {
  publish(1, both());
  await ok(t.admin.post('/bridges/look'));
  for (const what of ['start', 'stop', 'restart', 'update', 'back', 'remove']) assert.match(why(await ask({ do: what })), /не поставлен/);
  assert.match(why(await ask({ do: 'install', version: '0.9999.0' })), /нет в списке проверенных/);
  const { id, version } = await ok(ask({ do: 'install' }));
  assert.equal(version, '0.2613.0');
  assert.deepEqual([(await wa()).state, (await wa()).job?.stage], ['busy', 'loading']);
  assert.equal((await ask({ do: 'install' })).status, 409);
  await tick();
  assert.deepEqual(asks(), [{ id, kind: 'bridge', net: 'wa', do: 'install', version: '0.2613.0', by: (await t.sql`select name from users where id = ${t.admin.id}`)[0].name }]);
  assert.deepEqual(readFileSync(at('data/bridges/mautrix-whatsapp-0.2613.0-amd64')), v13);
  assert.equal(readFileSync(at('data/bridges/bridges.json'), 'utf8'), list, 'список служба проверит сама');
  assert.equal((await wa()).job?.stage, 'waits');
  await tick();
  assert.equal(asks().length, 1, 'второй раз просьба не уходит');
  // Служба взялась, потом закончила.
  rmSync(at('data/ask'), { recursive: true });
  write((f) => void (f.job = job(id, 'install', { to: '0.2613.0', stage: 'place', result: null, finishedAt: null })));
  assert.deepEqual([(await wa()).job?.stage, (await wa()).job?.text], ['place', 'Служба ставит программу моста. Обычно это пара минут.']);
  assert.equal((await ask({ do: 'stop' })).status, 409);
  pulse(true);
  write((f) => { f.job = null; f.last.wa = job(id, 'install', { to: '0.2613.0' }); f.nets.wa = { version: '0.2613.0', since: '', previous: null, on: true }; });
  assert.deepEqual([(await wa()).state, (await wa()).job?.stage, (await wa()).job?.text], ['busy', 'wait', 'Служба ставит программу моста. Обычно это пара минут.'], 'CRM услышит об этом через секунду, а до тех пор рассказ не откатывается назад');
  await tick();
  await tick();
  const b = await wa();
  assert.deepEqual([b.state, b.job, b.error, b.memory, b.next], ['on', null, null, 47, null]);
  assert.deepEqual(readdirSync(at('data/bridges')), ['bridges.json']);
  assert.deepEqual(await notices(), ['WhatsApp. Программа моста поставлена. Теперь подключите номер: откройте страницу «Каналы» и покажите код телефону']);
  assert.equal((await t.sql`select 1 from audit_log where action in ('ask_service', 'bridge') and entity = 'system'`).length, 2);
});

test('подменённый файл и обрыв до службы не доходят, причина остаётся на странице, повторить можно сразу', async () => {
  publish(1, both());
  await ok(t.admin.post('/bridges/look'));
  for (const [body, like] of [[Buffer.from('подмена!!!!!'), /не совпал с проверенным/], [Buffer.alloc(5000), /связь с GitHub прервалась/], [undefined, /ответила ошибкой 404/]] as const) {
    programs = body ? { '0.2613.0': body } : {};
    await ok(ask({ do: 'install' }));
    await tick();
    assert.deepEqual(asks(), []);
    const b = await wa();
    assert.deepEqual([b.state, b.job], ['none', null]);
    assert.match(b.error!, like);
    assert.ok((await notices()).some((x) => like.test(x)));
    assert.deepEqual(readdirSync(at('data/bridges')), ['bridges.json'], 'недокачанного на диске нет');
  }
  programs = { '0.2613.0': v13 };
  await ok(ask({ do: 'install' }));
  assert.equal((await wa()).error, null);
  await tick();
  assert.equal(asks().length, 1);
});

test('служба молчит: через два часа человек узнаёт, что проверить, а забытая просьба уже не выполнится', async () => {
  stands('0.2612.0');
  await ok(ask({ do: 'restart' }));
  await tick();
  assert.equal(asks().length, 1);
  assert.equal((await wa()).job?.text, 'Передаём просьбу службе на сервере.');
  patience.service = -1;
  await tick();
  assert.deepEqual(asks(), []);
  assert.match((await wa()).error!, /Служба на сервере не взялась за работу.*sudo crm check/);
  patience.service = was.patience.service;
  assert.equal((await ask({ do: 'restart' })).status, 200);
});

test('мост упал: администраторы узнают один раз. CRM долго молчала: тоже. Чужим об этом не говорят', async () => {
  stands('0.2612.0');
  pulse(false);
  await tick();
  assert.equal((await wa()).state, 'down');
  assert.deepEqual(await notices(), [], 'сначала ждём: после перезагрузки сервера он поднимается сам');
  patience.down = 0;
  await tick();
  await tick();
  assert.deepEqual(await notices(), ['Программа моста не работает: сообщения из WhatsApp не приходят и не уходят. Откройте «Каналы» и перезапустите её']);
  pulse(true, { silent: '2027-01-01T10:00:00.000Z' });
  await tick();
  await tick();
  assert.equal((await wa()).state, 'on');
  assert.match((await notices())[1], /CRM не отвечала программе моста дольше 15 минут, и часть сообщений из WhatsApp/);
  assert.equal((await notices()).length, 2);
  assert.deepEqual(await notices(junior), []);
  // Выключил человек: это не поломка.
  await t.sql`delete from notifications`;
  stands('0.2612.0', null, false);
  rmSync(at('pulse.json'));
  await tick();
  await tick();
  assert.deepEqual([(await wa()).state, await notices()], ['off', []]);
  assert.match(why(await ask({ do: 'update' })), /выключен/);
});

test('мост упал и поднялся раньше, чем CRM посмотрела: экран всё равно обновится', async () => {
  let told = 0;
  hear('push', (p: { topic: string } | null) => void (p?.topic === 'messengers' && told++));
  stands('0.2612.0');
  pulse(true);
  await tick();
  await tick();
  const before = told;
  await tick();
  assert.equal(told, before, 'ничего не поменялось, и тревожить экраны незачем');
  await new Promise((done) => setTimeout(done, 5));
  // Запущен заново: для CRM он и не падал, но экран мог успеть показать «не работает».
  const since = new Date().toISOString();
  pulse(true, {}, 0, since);
  await tick();
  assert.ok(told > before);
  // Сколько он занимает, известно не сразу. Узнали: показываем, а не ждём, пока страницу откроют заново.
  assert.equal((await wa()).memory, null);
  const quiet = told;
  pulse(true, {}, 47, since);
  await tick();
  assert.ok(told > quiet);
  assert.equal((await wa()).memory, 47);
});

test('новая версия: о ней сказано один раз. Срочная и отозванная громче. Без человека ставится, только если разрешили, и один раз', async () => {
  stands('0.2612.0');
  pulse(true);
  publish(1, both());
  await ok(t.admin.post('/bridges/look'));
  await tick();
  await tick();
  assert.deepEqual(await notices(), ['Проверена новая версия программы моста для WhatsApp: 0.2613.0. Обновить её можно на странице «Каналы»']);
  assert.deepEqual(asks(), [], 'сама не ставится');
  publish(2, [entry('0.2613.0', v13, { urgent: true, why: { ru: 'WhatsApp сменил вход', en: 'WhatsApp changed the login' } }), entry('0.2612.0', v12, { mark: 'stop', why: { ru: 'Номера отключаются', en: 'Numbers get disconnected' } })]);
  await ok(t.admin.post('/bridges/look'));
  await tick();
  const b = await wa();
  assert.deepEqual([b.next?.urgent, b.next?.why, b.stopped], [true, 'WhatsApp сменил вход', 'Номера отключаются']);
  assert.match((await notices())[1], /Срочно обновите программу моста для WhatsApp до версии 0\.2613\.0/);
  await ok(t.admin.put('/choices/updateHours', { value: { from: '00:00', to: '23:59' } }));
  await ok(t.admin.put('/choices/bridgeUpdates', { value: true }));
  await tick();
  const [a] = asks();
  assert.deepEqual([a.do, a.version, a.by], ['update', '0.2613.0', null]);
  // Не заработала: вернулась прежняя, и больше система её сама не пробует.
  rmSync(at('data/ask'), { recursive: true });
  write((f) => void (f.last.wa = job(a.id, 'update', { from: '0.2612.0', to: '0.2613.0', result: 'undone', error: { text: '{why}. Работает прежняя версия', params: { why: 'Мост запускается и сразу закрывается, код 3' } } })));
  await tick();
  await tick();
  assert.deepEqual(asks(), []);
  assert.match((await wa()).error!, /код 3\. Работает прежняя версия/);
  // Какая версия не прижилась, видно и на кнопке: её не предлагают как новую.
  assert.deepEqual([(await wa()).failed?.do, (await wa()).failed?.version], ['update', '0.2613.0']);
  assert.match((await notices()).at(-1)!, /^WhatsApp\. Обновить программу моста: не вышло\. Мост запускается/);
  assert.equal((await ask({ do: 'update' })).status, 200, 'а человек может');
});

test('прежняя версия отозвана: кнопки возврата нет, и просьбу CRM не примет. Списка нет: вернуться можно', async () => {
  stands('0.2613.0', '0.2612.0');
  assert.equal((await wa()).previous, '0.2612.0');
  publish(2, [entry('0.2613.0', v13), entry('0.2612.0', v12, { mark: 'stop' })]);
  await ok(t.admin.post('/bridges/look'));
  assert.equal((await wa()).previous, null);
  const r = await ask({ do: 'back' });
  assert.deepEqual([r.status, why(r)], [400, 'Эту версию моста больше не ставят: с ней нашли неполадки']);
  assert.deepEqual(asks(), []);
  await t.sql`delete from settings where key = 'bridges'`;
  assert.equal((await ask({ do: 'back' })).status, 200);
});

test('ИИ-агент: видит мост и номера, ставит и перезапускает, номер заводит настройкой, а войти в него просит человека', async () => {
  publish(1, both());
  await ok(t.admin.post('/bridges/look'));
  const reader = await makeKey(t, t.admin, { scopes: { messengers: { '*': 'read' } } });
  const boss = await makeKey(t, t.admin, { scopes: { messengers: { '*': 'write' } } });
  const s = await reader.ok('bridges.state');
  assert.deepEqual([s.obstacle, s.bridges[0].state, s.bridges[0].new_version, s.bridges[0].program], [null, 'none', '0.2613.0', 'mautrix-whatsapp']);
  for (const op of ['bridges.look', 'bridges.install', 'bridges.update', 'bridges.back', 'bridges.remove']) assert.equal((await reader.call(op, {})).status, 403, op);
  assert.equal((await boss.ok('bridges.look')).bridges[0].new_version, '0.2613.0');
  const { id } = await boss.ok('bridges.install', { net: 'wa', version: '0.2612.0' });
  await tick();
  assert.deepEqual(asks().map((a) => [a.id, a.version]), [[id, '0.2612.0']]);
  assert.equal((await reader.ok('bridges.state')).bridges[0].working.do, 'install');
  assert.equal((await boss.call('bridges.install', { net: 'zz' })).status, 400);
  await t.sql`delete from settings where key = 'bridges'`;
  stands('0.2612.0', '0.2611.0');
  assert.ok((await boss.ok('bridges.run', { net: 'wa', do: 'restart' })).id);
  // Номер заводят настройкой, а войти в него может только человек.
  const doc = { version: (await ok(t.admin.post('/config/export', {}))).version, parts: { channels: { whatsapp: { channel: 'whatsapp_bridge', name: 'Продажи', data: { vanish: 'keep', calls: 'note' } } } } };
  const plan = await ok(t.admin.post('/config/plan', { doc }));
  const done = await ok(t.admin.post('/config/apply', { doc, stamp: plan.stamp }));
  assert.match(JSON.stringify(done), /номер ещё не вошёл/);
  const { items } = await reader.ok('messengers.numbers');
  assert.deepEqual(items.map((x: any) => [x.name, x.state, x.vanish, x.calls, x.phone, x.agreed]), [['Продажи', 'new', 'keep', 'note', '', null]]);
  const fields = (await reader.ok('messengers.list')).channels.find((c: any) => c.id === 'whatsapp_bridge').fields;
  assert.deepEqual(fields.map((f: any) => [f.id, f.options.map((o: any) => o.value)]), [['vanish', ['wipe', 'keep']], ['calls', ['wait', 'note', 'off']]]);
  assert.deepEqual((await ok(t.admin.post('/config/export', {}))).parts.channels.whatsapp.data, { vanish: 'keep', calls: 'note' });
});

// ——— Ключи приложения Телеграма ———

/** Слово во всех таблицах базы. */
async function inBase(word: string): Promise<string[]> {
  const tables = await t.sql<{ name: string }[]>`select format('%I.%I', schemaname, tablename) as name from pg_tables where schemaname not in ('pg_catalog', 'information_schema')`;
  const found: string[] = [];
  for (const { name } of tables) if ((await t.sql.unsafe(`select 1 from ${name} r where r::text like '%${word}%' limit 1`)).length) found.push(name);
  return found;
}

test('ключи: вписать может только право на настройки и после свежего входа, перепутанные и чужие узнаём сразу', async () => {
  assert.equal((await putApp(APP, junior)).status, 403);
  assert.equal((await junior.del('/bridges/tg/app')).status, 403);
  assert.equal((await t.admin.put('/bridges/wa/app', { id: APP.id, hash: APP.hash })).status, 404, 'WhatsApp они не нужны');
  await t.sql`update sessions set proved_at = now() - interval '1 day'`;
  for (const r of [putApp({ id: APP.id, hash: APP.hash }), t.admin.del('/bridges/tg/app')]) assert.equal((await r).body.error.code, 'prove');
  await t.sql`update sessions set proved_at = now()`;
  const cases: [object, RegExp][] = [
    [{}, /число из строки App api_id/], [{ id: APP.id }, /из строки App api_hash/], [{ id: APP.hash, hash: String(APP.id) }, /перепутаны местами/], [{ id: 'моё приложение', hash: APP.hash }, /"id":"App api_id это число/], [{ id: 1.5, hash: APP.hash }, /"id":"App api_id это число/],
    [{ id: 0, hash: APP.hash }, /"id":"App api_id это число/], [{ id: 9_999_999_999, hash: APP.hash }, /"id":"App api_id это число/], [{ id: APP.id, hash: APP.hash.slice(1) }, /"hash":"В App api_hash ровно 32 знака, а здесь 31/], [{ id: APP.id, hash: `${APP.hash.slice(1)}ы` }, /"hash":"App api_hash это 32 знака/],
    [{ id: 2040, hash: APP.hash }, /"id":"Это ключи чужой программы/], [{ id: APP.id, hash: '0'.repeat(32) }, /чужой программы/],
  ];
  for (const [body, like] of cases) {
    const r = await putApp(body);
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.match(JSON.stringify(r.body.error), like);
  }
  assert.deepEqual([(await tg()).app, existsSync(appAt()), 'app' in (await wa())], [null, false, false]);
  config.messengers = 'official';
  assert.match(why(await putApp({ id: APP.id, hash: APP.hash })), /только официальные/);
});

test('ключи: в базе запечатаны, службе лежат файлом, наружу видно только номер, кто и когда', async (c) => {
  const said: string[] = [];
  for (const name of ['log', 'error', 'warn'] as const) c.mock.method(console, name, (...x: unknown[]) => void said.push(x.map(String).join(' ')));
  // Скопировали с пробелом и большими буквами: это те же ключи.
  const p = await ok<BridgesPage>(putApp({ id: ` ${APP.id} `, hash: ` ${APP.hash.toUpperCase()}\n` }));
  const b = p.bridges.find((x) => x.net === 'tg')!;
  const [{ name }] = await t.sql<{ name: string }[]>`select name from users where id = ${t.admin.id}`;
  assert.deepEqual([b.app?.id, b.app?.by, Date.now() - Date.parse(b.app!.at) < 60_000, Object.keys(b.app!).length], [APP.id, name, true, 3]);
  assert.deepEqual(JSON.parse(readFileSync(appAt(), 'utf8')), APP);
  if (process.platform !== 'win32') assert.equal(statSync(appAt()).mode & 0o777, 0o600);
  await tick();
  const key = await makeKey(t, t.admin, { scopes: { messengers: { '*': 'write' } } });
  const answers = [p, await page(), await key.ok('bridges.state'), await ok(t.admin.get('/channels')), await ok(t.admin.post('/config/export', {})), await ok(t.admin.get('/audit'))].map((x) => JSON.stringify(x));
  for (const x of [...answers, ...said]) assert.ok(!x.includes(APP.hash), 'api_hash вышел наружу');
  assert.deepEqual(await inBase(APP.hash), []);
  assert.ok(!answers[4].includes(String(APP.id)), 'в перенос настройки ключи не идут');
  const [line] = await t.sql<{ title: string; data: object }[]>`select title, data from audit_log where title like 'Ключи приложения%' order by id desc limit 1`;
  assert.deepEqual([line.title, line.data], ['Ключи приложения вписаны: Телеграм', { net: 'tg' }]);
  assert.equal((await key.ok('bridges.state')).bridges.find((x: any) => x.net === 'tg').needs_keys, false);
});

test('ключи: без них программу не поставить, с ними файл лежит раньше просьбы, а после восстановления из копии кладётся снова', async () => {
  publish(1, { wa: both(), tg: [entry('0.2612.0', tg12, {}, 'tg')] });
  await ok(t.admin.post('/bridges/look'));
  const install = () => t.admin.post('/bridges/tg/ask', { do: 'install' });
  assert.match(why(await install()), /Сначала впишите ключи Телеграма/);
  await ok(putApp({ id: APP.id, hash: APP.hash }));
  await tick();
  rmSync(appAt());
  await ok(install());
  // Обычный круг, не первый после запуска: файл кладёт сама просьба.
  await bridgesTick(t.sql);
  await bridgesIdle();
  assert.deepEqual(asks().map((a) => [a.net, a.do, a.version]), [['tg', 'install', '0.2612.0']]);
  assert.deepEqual(JSON.parse(readFileSync(appAt(), 'utf8')), APP);
  assert.deepEqual(readFileSync(at('data/bridges/mautrix-telegram-0.2612.0-amd64')), tg12);
  assert.ok(!JSON.stringify(asks()).includes(APP.hash) && !JSON.stringify(asks()).includes(String(APP.id)), 'в самой просьбе ключей нет');
  // База из копии, папка данных новая: CRM запустилась и положила файл сама.
  rmSync(at('data/bridges'), { recursive: true });
  await tick();
  assert.deepEqual(JSON.parse(readFileSync(appAt(), 'utf8')), APP);
  // Пробная копия в общую папку не пишет.
  rmSync(appAt());
  config.sandbox = true;
  await tick();
  assert.equal(existsSync(appAt()), false);
});

test('ключи: сервер сменил файл secret.key, и прочитать их нечем. Страница просит вписать заново, прежний файл цел', async () => {
  await ok(putApp({ id: APP.id, hash: APP.hash }));
  await t.sql`update settings set value = jsonb_set(value, '{tg,sealed}', ${t.sql.json(Buffer.alloc(60, 7).toString('base64'))}) where key = 'bridge_app'`;
  await tick();
  assert.equal((await tg()).app, null);
  assert.deepEqual(JSON.parse(readFileSync(appAt(), 'utf8')), APP, 'мост пока работает с ними');
  await ok(putApp({ id: APP.id, hash: APP.hash }));
  assert.equal((await tg()).app?.id, APP.id);
});

test('ключи сменили: работающий мост перезапустится, выключенный и не поставленный не трогаем. Служба занята: не сохраняется ничего', async () => {
  const next = { id: 27182818, hash: 'a1b2c3d4e5f60718293a4b5c6d7e8f90' };
  await ok(putApp({ id: APP.id, hash: APP.hash }));
  await tick();
  assert.deepEqual(asks(), []);
  const set = (on: boolean) => write((f) => void (f.nets.tg = { version: '0.2612.0', since: '', previous: null, on }));
  set(false);
  await ok(putApp(next));
  await tick();
  assert.deepEqual(asks(), []);
  set(true);
  stands('0.2612.0');
  await ok(ask({ do: 'restart' }));
  assert.equal((await putApp({ id: APP.id, hash: APP.hash })).status, 409);
  await tick();
  assert.deepEqual([asks().map((a) => a.net), (await tg()).app?.id, JSON.parse(readFileSync(appAt(), 'utf8')).id], [['wa'], next.id, next.id]);
  rmSync(at('data/ask'), { recursive: true });
  write((f) => void (f.last.wa = job('', 'restart')));
  await t.sql`delete from settings where key = 'bridges'`;
  await ok(putApp({ id: APP.id, hash: APP.hash }));
  await tick();
  assert.deepEqual([asks().map((a) => [a.net, a.do]), JSON.parse(readFileSync(appAt(), 'utf8')).id], [[['tg', 'restart']], APP.id]);
  assert.equal((await wa()).state, 'down', 'о соседнем мосте просьбы нет');
});

test('ключи убирают последними: сначала аккаунты и программу', async () => {
  await ok(putApp({ id: APP.id, hash: APP.hash }));
  const drop = () => t.admin.del('/bridges/tg/app');
  write((f) => void (f.nets.tg = { version: '0.2612.0', since: '', previous: null, on: true }));
  assert.match(why(await drop()), /Сначала уберите программу моста/);
  accounts = 1;
  assert.match(why(await t.admin.post('/bridges/tg/ask', { do: 'remove' })), /Сначала отключите аккаунты/);
  write((f) => void delete f.nets.tg);
  assert.match(why(await drop()), /Сначала отключите аккаунты/);
  accounts = 0;
  const p = await ok<BridgesPage>(drop());
  assert.deepEqual([p.bridges.find((b) => b.net === 'tg')!.app, existsSync(appAt())], [null, false]);
  await ok(drop());
  const titles = (await t.sql<{ title: string }[]>`select title from audit_log where title like 'Ключи приложения убраны%'`).map((x) => x.title);
  assert.deepEqual(titles, ['Ключи приложения убраны: Телеграм'], 'второй раз убирать нечего, и записи нет');
});

test('мост Instagram: ключей не просит, ставится как остальные, а отметки о «Запросах» читаются как чужой файл', async () => {
  publish(1, { wa: both(), ig: [entry('0.2612.0', ig12, {}, 'ig')] });
  await ok(t.admin.post('/bridges/look'));
  const ig = async () => (await page()).bridges.find((b) => b.net === 'ig')!;
  assert.deepEqual([(await ig()).channel, (await ig()).program.name, 'app' in (await ig())], ['instagram_bridge', 'mautrix-instagram', false]);
  assert.equal((await t.admin.put('/bridges/ig/app', { id: APP.id, hash: APP.hash })).status, 404);
  await ok(t.admin.post('/bridges/ig/ask', { do: 'install' }));
  await tick();
  assert.deepEqual(asks().map((a) => [a.net, a.do, a.version]), [['ig', 'install', '0.2612.0']]);
  assert.deepEqual(readFileSync(at('data/bridges/mautrix-instagram-0.2612.0-amd64')), ig12);
  const key = await makeKey(t, t.admin, { scopes: { messengers: { '*': 'read' } } });
  assert.deepEqual((await key.ok('bridges.state')).bridges.filter((b: any) => b.net === 'ig').map((b: any) => [b.channel, b.needs_keys]), [['instagram_bridge', false]]);
  // Пульс пишется от имени чужой программы. Нет поля: служба ещё прежняя, пустой список: «Запросов» не было.
  const beat = async (more: object) => {
    writeFileSync(at('state/bridge-ig.json'), JSON.stringify({ net: 'ig', pulse: at('pulse-ig.json') }));
    writeFileSync(at('pulse-ig.json'), JSON.stringify({ at: '', startedAt: '', version: '0.2612.0', memory: 50, signs: {}, ...more }));
    return (await pulseOf('ig'))!.requests;
  };
  const day = (n: number) => new Date(Date.UTC(2027, 0, n)).toISOString();
  assert.deepEqual([await beat({}), await beat({ requests: [] }), await beat({ requests: [day(1), 'Иван Петров', 5, null, day(2)] })], [undefined, [], [day(1), day(2)]]);
  for (const requests of ['мусор', { length: 3 }, null]) assert.deepEqual(await beat({ requests }), []);
  assert.deepEqual(await beat({ requests: ['Jan 3 2027 00:00:00 GMT (Иван Петров)'] }), [day(3)], 'слова рядом со временем дальше не идут');
  assert.deepEqual(await beat({ requests: Array.from({ length: 1000 }, (_, i) => day(i + 1)) }), Array.from({ length: BRIDGE_REQUESTS }, (_, i) => day(981 + i)));
});

test('мост Instagram: работающую программу перезапускают не чаще раза в час, лежащую когда угодно', async () => {
  write((f) => void (f.nets.ig = { version: '0.2612.0', since: '', previous: null, on: true }));
  const ig = async () => (await page()).bridges.find((b) => b.net === 'ig')!;
  const boss = await makeKey(t, t.admin, { scopes: { messengers: { '*': 'write' } } });
  const beat = (started: number, at_ = Date.now()) => {
    writeFileSync(at('state/bridge-ig.json'), JSON.stringify({ net: 'ig', pulse: at('pulse-ig.json') }));
    writeFileSync(at('pulse-ig.json'), JSON.stringify({ at: new Date(at_).toISOString(), startedAt: new Date(started).toISOString(), version: '0.2612.0', memory: 60, signs: {} }));
  };
  beat(Date.now() - 10 * 60_000);
  const left = (Date.parse((await ig()).rest!) - Date.now()) / 60_000;
  assert.ok(left > 49 && left <= 51, String(left));
  const r = await t.admin.post('/bridges/ig/ask', { do: 'restart' });
  assert.deepEqual([r.status, /^Программа запущена недавно и работает\. Перезапустить её можно с .+ не прощает$/.test(why(r))], [409, true]);
  assert.equal((await boss.call('bridges.run', { net: 'ig', do: 'restart' })).status, 409, 'и агенту тоже');
  assert.equal(asks().length, 0);
  // У остальных сетей перерыва нет.
  stands('0.2612.0');
  pulse(true);
  assert.equal((await wa()).rest, undefined);
  beat(Date.now() - 61 * 60_000);
  assert.equal((await ig()).rest, undefined);
  await ok(t.admin.post('/bridges/ig/ask', { do: 'restart' }));
  await t.sql`delete from settings where key = 'bridges'`;
  // Запущена минуту назад и больше не отвечает: ждать нечего.
  beat(Date.now() - 60_000, 0);
  assert.equal((await ig()).rest, undefined);
  await ok(t.admin.post('/bridges/ig/ask', { do: 'restart' }));
});

test('второй мост: страница говорит, сколько памяти свободно. Работы двух мостов не путаются', async () => {
  assert.deepEqual([(await wa()).room, (await tg()).room], [undefined, undefined]);
  stands('0.2612.0');
  const { room } = await tg();
  assert.ok(room!.free > 0 && room!.most === BRIDGE_MEMORY);
  // Сколько обычно занимает программа, у каждой сети своё.
  assert.deepEqual([room!.usual, (await page()).bridges.find((b) => b.net === 'ig')!.room!.usual], ['100', '80–120']);
  assert.equal((await wa()).room, undefined, 'этот уже стоит');
  pulse(true);
  write((f) => { f.nets.tg = { version: '0.2612.0', since: '', previous: null, on: true }; f.job = { ...job('11111111-1111-4111-8111-111111111111', 'restart', { result: null, finishedAt: null }), net: 'tg' }; });
  assert.deepEqual([(await wa()).state, (await wa()).job, (await tg()).state, (await tg()).job?.text], ['on', null, 'busy', 'Служба перезапускает программу моста.']);
  // Телеграм упал, WhatsApp работает: сказано о том, кто упал.
  patience.down = 0;
  write((f) => void (f.job = null));
  await tick();
  await tick();
  assert.deepEqual(await notices(), ['Программа моста не работает: сообщения из Телеграма не приходят и не уходят. Откройте «Каналы» и перезапустите её']);
  write((f) => void (f.last.tg = { ...job('22222222-2222-4222-8222-222222222222', 'install', { to: '0.2612.0' }), net: 'tg' }));
  await tick();
  assert.equal((await notices()).filter((x) => x === 'Телеграм. Программа моста поставлена. Теперь подключите аккаунт на странице «Каналы»').length, 1);
});
