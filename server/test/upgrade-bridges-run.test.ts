// Мосты: присмотр за программой, журнал без людей, файл настройки, служба systemd и просьбы в общей очереди.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { BRIDGE_MEMORY, BRIDGE_NEVER, BRIDGES, needsApp, type BridgeDoor } from '@crm/shared/upgrade/bridges';
import { allows, bridgeConfig, bridgeUnit, bridgeUser, dnsOf, FINAL, READY_NETS, siteConf } from '../../deploy/lib/bridge-files.ts';
import { cleanLine } from '../../deploy/lib/bridge-log.ts';
import type { Hands } from '../../deploy/lib/hands.ts';
import { tend } from '../../deploy/lib/tend.ts';
import { root } from '../src/config.ts';
import { migrate } from '../src/db.ts';
import { APP, bridgeBench, entry, fakeBridge, PRIVATE, type BridgeBench } from './upgrade-bridges-kit.ts';
import { bench } from './upgrade-kit.ts';

let t: BridgeBench;
const v1 = fakeBridge('0.2612.0');
before(async () => {
  t = await bridgeBench();
  t.give(1, [entry('0.2612.0', v1)], { '0.2612.0': v1 });
});
after(() => t?.shut());

const line = (x: object) => cleanLine(JSON.stringify({ level: 'info', time: '2027-01-01T00:00:00Z', ...x }));

test('разборщик журнала пропускает только свои фразы и значения строгого вида', () => {
  assert.equal(line({ message: 'Initializing bridge', version: 'v0.2612.0', name: 'Ivan' }).text, 'info Initializing bridge | v0.2612.0');
  assert.equal(line({ level: 'warn', message: 'Access', method: 'PUT', status_code: 503, duration: 12.4, url: '/_matrix/app/v1/77010001122' }).text, 'warn Access | PUT, 503, 12 ms');
  assert.equal(line({ message: 'Access', method: 'GET', status_code: 200 }).text, null, 'своими же вопросами о здоровье журнал не засоряем');
  assert.equal(line({ level: 'error', message: 'Request failed', component: 'whatsmeow', error: 'PUT /rooms/!77010001122@s.whatsapp.net: M_FORBIDDEN (HTTP 403): Ivan, connection refused' }).text, 'error Request failed | whatsmeow, error: HTTP 403; M_FORBIDDEN; connection refused');
  assert.equal(line({ level: 'error', message: 'Не вышло: Ivan', error: 'M_IVANOV' }).text, 'error other, 14 chars | error: 8 chars');
  assert.equal(line({ message: 'Matrix room created' }).text, null, 'ход переписки в журнал не идёт');
  assert.deepEqual(cleanLine('panic: Ivan Petrov 77010001122'), { text: 'panic panic', sign: null });
  for (const x of ['', 'Ivan Petrov', 'null', '[1]', '"Ivan"', '\tivan.go:5']) assert.equal(cleanLine(x).text, null);
});
test('ни имени, ни номера, ни текста, в каком бы поле они ни стояли', () => {
  const fields = ['message', 'level', 'error', 'api_hash', 'req', 'name', 'component', 'db_section', 'method', 'version', 'time', 'from', 'to', 'sender', 'chat', 'action', 'push_name', 'Ivan'];
  for (const secret of [...PRIVATE, '+7 701 000-11-22', 'M_IVAN', 'GET Ivan', 'v77010001122', '120363000000000000@g.us', APP.hash, `api_hash=${APP.hash}`, 'rpc error code 400: Ivan', 'rpc error code 7701: IVAN_PETROV', 'rpc error code 400: 77010001122', 'FLOOD_WAIT Ivan']) for (const f of fields) for (const level of ['info', 'error']) {
    const { text } = line({ level, message: 'Request failed', status_code: 77010001122, duration: 77010001122, [f]: secret });
    assert.ok(!text || (!text.includes(secret) && !/Ivan|Иван|\d{5}|@/.test(text)), `${f}: ${text}`);
  }
});
test('два признака, за которыми следит CRM: выход не удался и сервис просит реже', () => {
  assert.equal(line({ level: 'error', message: 'Failed to log out', error: 'x' }).sign, 'logout');
  assert.equal(line({ level: 'error', message: 'Failed to get group info', error: 'info query returned status 429: rate-overlimit' }).sign, 'limited');
  assert.equal(line({ level: 'warn', message: 'Failed to fetch 77010001122: info query returned status 429: rate-overlimit' }).sign, 'limited');
  assert.equal(line({ level: 'error', message: 'x', error: 'chat 7429@s.whatsapp.net not found' }).sign, null);
});
test('то же у Телеграма: код отказа виден, срок и слова рядом с ним нет, выход и ограничение замечены', () => {
  const failed = (error: string, message = 'failed to send message to Telegram') => line({ level: 'error', component: 'telegram_client', message, error });
  assert.deepEqual(failed('failed to send to 77010001122: rpc error code 400: USER_PRIVACY_RESTRICTED'), { text: 'error failed to send message to Telegram | telegram_client, error: rpc error code 400: USER_PRIVACY_RESTRICTED', sign: null });
  assert.deepEqual(failed('rpc error code 420: FLOOD_WAIT (23)'), { text: 'error failed to send message to Telegram | telegram_client, error: rpc error code 420: FLOOD_WAIT', sign: 'limited' });
  for (const code of ['420: FLOOD_PREMIUM_WAIT (5)', '400: PEER_FLOOD']) assert.equal(failed(`rpc error code ${code}`).sign, 'limited');
  assert.equal(line({ level: 'warn', message: 'Flood wait error while getting difference', wait: 30 }).sign, 'limited');
  for (const x of ['FLOOD_WAIT', 'клиент написал: rpc error code 1: FLOOD_WAIT', 'rpc error code 400: FLOOD_WAITING_ROOM']) assert.equal(failed(x).sign, null, x);
  assert.deepEqual(failed('rpc error code 401: AUTH_KEY_UNREGISTERED', 'failed to logout on Telegram'), { text: 'error failed to logout on Telegram | telegram_client, error: rpc error code 401: AUTH_KEY_UNREGISTERED', sign: 'logout' });
  assert.equal(line({ level: 'warn', component: 'qr login', message: 'Login client exited with error', error: 'x' }).text, 'warn Login client exited with error | qr login, error: 1 chars');
});

const door: BridgeDoor = { net: 'wa', bridge: '/run/b.sock', crm: '/x/crm.sock', pulse: '/run/p.json', needs: '/x/n.json', asToken: 'AS', hsToken: 'HS', shared: 'SH', prefix: 'cmd-1' };
test('файл настройки: группы, статусы и история закрыты, запреты CRM дописаны, имя честное', () => {
  const c = bridgeConfig(door, { at: '', numbers: 1, online: 1, deny: [{ chat: '120@g.us', receiver: null }, { chat: '7@s.whatsapp.net', receiver: '12025550123' }] }, { data: '/var/lib/crm-bridge/main-wa', crm: '/run/crm-hs/crm.sock' });
  assert.deepEqual([c.network.os_name, c.network.browser_name], ['Omnibrik CRM', 'unknown']);
  assert.deepEqual([c.network.enable_status_broadcast, c.network.disable_view_once, c.network.max_member_sync, c.network.history_sync.max_initial_conversations, c.backfill.enabled], [false, true, 0, 0, false]);
  assert.deepEqual([c.bridge.portal_event_buffer, c.homeserver.retry_limit, c.homeserver.address], [64, 8, 'unix:/run/crm-hs/crm.sock']);
  const { list } = c.bridge.portal_create_filter;
  assert.deepEqual([list[0], list.at(-2), list.at(-1)], ['status@broadcast', '120@g.us', { id: '7@s.whatsapp.net', receiver: '12025550123' }]);
  assert.equal(bridgeConfig(door, null, { data: '/d', crm: '/c' }).bridge.portal_create_filter.list.length, 5, 'CRM ещё ничего не просила: постоянные запреты уже стоят');
  assert.deepEqual([c.appservice.as_token, c.appservice.hs_token, c.provisioning.shared_secret, c.double_puppet.secrets['crm.local']], ['AS', 'HS', 'SH', 'as_token:AS']);
});

test('файл настройки WhatsApp байт в байт такой, с каким мост проверен на живом номере', () => {
  const at = { data: '/var/lib/crm-bridge/main-wa', crm: '/run/crm-hs/crm.sock' };
  const live: BridgeDoor = { net: 'wa', bridge: '/run/crm-bridge/main-wa/bridge.sock', crm: '/var/lib/crm/main/data/bridge/wa/crm.sock', pulse: '/run/crm-bridge/main-wa/pulse.json', needs: '/var/lib/crm/main/data/bridge/wa/needs.json', asToken: 'AS', hsToken: 'HS', shared: 'SH', prefix: 'cmd-1' };
  const deny = [{ chat: '120363000000000001@g.us', receiver: null }, { chat: '12025550124@s.whatsapp.net', receiver: '12025550123' }];
  assert.equal(JSON.stringify(bridgeConfig(live, { at: '', numbers: 1, online: 1, deny }, at), null, 1), readFileSync(resolve(root, 'server/test/bridge-wa.json'), 'utf8').replaceAll('\r\n', '\n').trimEnd());
  // Новая сеть описывается целиком: без своей настройки её мост не запустить.
  assert.throws(() => bridgeConfig({ ...live, net: 'x' }, null, at), /Настройки для моста x нет/);
  for (const net of READY_NETS) assert.ok(BRIDGE_NEVER[net]?.length, `${net}: постоянные запреты не названы`);
});

test('файл настройки Телеграма: старого не берёт, коды входа закрыты, имя честное, без ключей не собирается', () => {
  const at = { data: '/var/lib/crm-bridge/main-tg', crm: '/run/crm-hs/crm.sock' };
  const live: BridgeDoor = { net: 'tg', bridge: '/run/crm-bridge/main-tg/bridge.sock', crm: '/var/lib/crm/main/data/bridge/tg/crm.sock', pulse: '/run/crm-bridge/main-tg/pulse.json', needs: '/var/lib/crm/main/data/bridge/tg/needs.json', asToken: 'AS', hsToken: 'HS', shared: 'SH', prefix: 'cmd-1' };
  const c = bridgeConfig(live, { at: '', numbers: 1, online: 1, deny: [{ chat: 'user:5011111111', receiver: '5022222222' }, { chat: 'channel:1200000009', receiver: null }] }, at, APP);
  assert.equal(JSON.stringify(c, null, 1), readFileSync(resolve(root, 'server/test/bridge-tg.json'), 'utf8').replaceAll('\r\n', '\n').trimEnd());
  assert.equal(c.bridge.portal_create_filter.list[0], 'user:777000');
  assert.throws(() => bridgeConfig(live, null, at), /нужны ключи приложения/);
  // Своё у сети только имя бота, её раздел и догрузка: остальное одинаково у всех мостов.
  const wa = bridgeConfig({ ...live, net: 'wa' }, null, at) as Record<string, any>;
  const own = bridgeConfig(live, null, at, APP) as Record<string, any>;
  for (const key of Object.keys(own).filter((x) => !['network', 'backfill', 'appservice', 'bridge'].includes(x))) assert.deepEqual(own[key], wa[key], key);
  for (const key of Object.keys(own.bridge).filter((x) => x !== 'portal_create_filter')) assert.deepEqual(own.bridge[key], wa.bridge[key], key);
  for (const net of READY_NETS) assert.ok(/^[a-z]+bot$/.test(bridgeConfig({ ...live, net }, null, at, needsApp(net) ? APP : null).appservice.bot.username) && BRIDGES[net].program, net);
});

test('служба systemd: свой пользователь, группа CRM, закрытые папки, те же коды отказа', () => {
  const text = readFileSync(resolve(root, 'deploy/files/crm-bridge@.service'), 'utf8');
  assert.equal(/^RestartPreventExitStatus=(.*)$/m.exec(text)![1], FINAL.join(' '));
  assert.ok(!/^(PartOf|BindsTo|Requires)=/m.test(text), 'упавшая CRM не должна ронять мост: он держит непереданное');
  for (const x of ['NoNewPrivileges=yes', 'CapabilityBoundingSet=', 'ProtectSystem=strict', 'UMask=0007', 'StateDirectoryMode=0700', 'RuntimeDirectoryMode=0750', 'Restart=on-failure']) assert.match(text, new RegExp(`^${x}$`, 'm'));
  for (const x of ['/var/lib/crm', '/etc/crm', '/var/backups/crm', '/run/postgresql']) assert.ok(/^InaccessiblePaths=(.*)$/m.exec(text)![1].split(' ').includes(`-${x}`));
  assert.deepEqual([bridgeUnit('main', 'wa'), bridgeUser('main', 'wa')], ['crm-bridge@main-wa.service', 'crmb_main-wa']);
  assert.deepEqual([bridgeUnit('main', 'tg'), bridgeUser('main', 'tg')], ['crm-bridge@main-tg.service', 'crmb_main-tg']);
  // Предел памяти, который показывает экран, тот же, что стоит в службе. Снимка памяти упавшей программы не остаётся: в нём были бы ключи.
  assert.equal(Number(/^MemoryMax=(\d+)M$/m.exec(text)![1]), BRIDGE_MEMORY);
  assert.match(text, /^LimitCORE=0$/m);
  assert.match(readFileSync(resolve(root, 'compose.yml'), 'utf8'), /^ {4}ulimits:\r?\n {6}core: 0$/m);
  assert.ok(bridgeUser('a'.repeat(20), 'wa').length <= 32, 'длиннее имя пользователя Linux не примет');
  const own = siteConf('main', 'wa', dnsOf('# nameserver 8.8.8.8\nsearch x\nnameserver 10.0.0.2\nnameserver fe80::1%eth0\nnameserver нет\n'));
  assert.match(own, /^Group=crm_main$/m);
  assert.match(own, /^BindReadOnlyPaths=\/var\/lib\/crm\/main\/data\/bridge\/wa:\/run\/crm-hs$/m);
  assert.match(own, /^IPAddressAllow=10\.0\.0\.2 fe80::1$/m);
  assert.deepEqual([allows(), allows('all'), allows(' ALL '), allows('official'), allows('off'), allows('alll')], [true, true, true, false, false, false]);
});

test('просьба к мосту идёт раньше долгой копии, непонятная не выполняется, в просьбы CRM она не попадает', async () => {
  const c = await bench();
  try {
    await c.h.base.create(c.h.names.main);
    await migrate(c.sql());
    const h: Hands = { ...c.h, paths: { ...c.h.paths, state: t.h.paths.state, data: t.h.paths.data }, keys: t.h.keys, current: async () => '1.5.0', run: (_v, ...x) => c.h.run('1.0.0', ...x), hold: (_v, base) => c.h.hold('1.0.0', base), log: t.h.log };
    const dir = resolve(t.dir, 'data/ask');
    mkdirSync(dir, { recursive: true });
    const put = (first: string, a: object) => {
      const id = first + randomUUID().slice(1);
      writeFileSync(resolve(dir, `${id}.json`), JSON.stringify({ id, by: 'Анна', ...a }));
      return id;
    };
    // Ключи приложения лежат рядом с файлами компании, а в копию попадать не должны: в ней есть база, где они запечатаны.
    t.giveApp(APP);
    put('0', { kind: 'backup' });
    put('1', { kind: 'bridge', net: 'wa', do: 'install', version: '0.2612.0', url: 'https://evil.test' });
    const id = put('f', { kind: 'bridge', net: 'wa', do: 'install', version: '0.2612.0' });
    await tend(h, t.b);
    assert.deepEqual(readdirSync(dir), []);
    assert.deepEqual([t.state().last.wa!.id, t.state().last.wa!.result], [id, 'ok'], t.log());
    const log = t.log();
    assert.ok(log.indexOf('bridge wa install: wait') < log.indexOf('backup: try'), log);
    assert.match(log, /Непонятная просьба: 1/);
    const history = JSON.parse(readFileSync(resolve(t.dir, 'state/history.json'), 'utf8')) as { kind: string }[];
    assert.ok(history.every((j) => j.kind !== 'bridge'), 'история обновлений только о CRM');
    const copies = readdirSync(c.h.paths.backups, { recursive: true, withFileTypes: true }).filter((e) => e.isFile());
    assert.ok(copies.some((e) => e.name === 'db.dump'), 'копия сделана');
    for (const e of copies) assert.ok(!/^app-|^bridge/.test(e.name) && !readFileSync(resolve(e.parentPath, e.name)).includes(APP.hash), e.name);
  } finally {
    await c.shut();
  }
});

test('пульс: память, версия, признаки из журнала. Упавший мост поднимается снова', async () => {
  await t.until('пульс', () => t.pulse());
  const first = t.pulse()!.startedAt;
  assert.equal(await t.tell('/say', { level: 'error', message: 'Failed to log out', error: '77010001122' }), 200);
  await t.until('признак', () => t.pulse()?.signs.logout);
  await t.tell('/die');
  await t.until('новый запуск', () => t.pulse() && t.pulse()!.startedAt !== first);
  // Первые секунды программа ещё почти ничего не заняла: «2 МБ» на странице обманули бы.
  assert.equal(t.pulse()!.memory, 0);
  if (process.platform === 'linux') await t.until('память известна', () => t.pulse()!.memory > 10);
  const falls = JSON.parse(readFileSync(resolve(t.dir, 'bridge/wa/falls.json'), 'utf8')) as { code: number }[];
  assert.deepEqual(falls.map((f) => f.code), [7]);
});

test('присмотр убили: мост уходит вместе с ним, второй на той же базе не появляется', { skip: process.platform !== 'linux' && 'так умеет только Linux' }, async () => {
  await t.until('мост работает', async () => (await t.tell('/_matrix/mau/ready')) === 200);
  const { pid, parent } = t.seen();
  const alive = () => { try { process.kill(pid, 0); return !/^State:\s*Z/m.test(readFileSync(`/proc/${pid}/status`, 'utf8')); } catch { return false; } };
  assert.ok(alive());
  process.kill(parent, 'SIGKILL');
  await t.until('прежний мост ушёл', () => !alive(), 3);
  await t.until('поднялся новый', () => t.seen().pid !== pid && t.pulse());
  assert.match(readFileSync(`/proc/${t.seen().pid}/status`, 'utf8'), /^NoNewPrivs:\s*1$/m);
});

test('CRM молчит: мост останавливается до её возвращения и потом говорит об этом. Короткий сбой он пережидает', async () => {
  await t.until('мост работает', async () => (await t.tell('/_matrix/mau/ready')) === 200);
  const was = t.pulse()!.startedAt;
  t.crm.status = 503;
  await t.until('два удара пульса', () => Date.now() - Date.parse(was) > 400);
  t.crm.status = 200;
  await new Promise((done) => setTimeout(done, 600));
  assert.deepEqual([t.pulse()!.startedAt, t.pulse()!.signs.silent], [was, undefined], 'перезапуска не было');
  await t.crm.close();
  await t.until('мост остановлен', () => !t.pulse());
  assert.equal(await t.tell('/_matrix/mau/ready'), 0);
  await new Promise((done) => setTimeout(done, 1500));
  assert.equal(t.pulse(), null, 'пока CRM лежит, мост не запускают');
  await t.crm.open();
  await t.until('мост вернулся', () => t.pulse()?.signs.silent);
  assert.ok(t.pulse()!.startedAt > was);
});
