// Служба мостов: установка из подписанного списка, обновление с возвратом, прерванная работа, удаление. Программа моста здесь поддельная, остальное настоящее.
import assert from 'node:assert/strict';
import { cpSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { told } from '@crm/shared/i18n';
import { bridgeSays } from '../../deploy/lib/bridge-linux.ts';
import { readyBridge, serveBridge, tendBridges, type BridgeHands } from '../../deploy/lib/bridges.ts';
import { signText } from '../src/modules/system/release.ts';
import { bridgeBench, entry, fakeBridge, packList, PRIVATE, type BridgeBench } from './upgrade-bridges-kit.ts';
import { newKey } from './upgrade-kit.ts';

let t: BridgeBench;
beforeEach(async () => { t = await bridgeBench(); });
afterEach(() => t.shut());

const [v1, v2] = [fakeBridge('0.2612.0'), fakeBridge('0.2701.0')];
const nothing = () => {
  assert.deepEqual([t.state().nets, t.state().job, t.door()], [{}, null, null]);
  assert.ok(!t.has('bridge/wa/bridge.db') && !t.has('programs/wa/0.2612.0'), 'не осталось ни программы, ни данных');
  assert.deepEqual(t.has('programs/wa') ? readdirSync(resolve(t.dir, 'programs/wa')) : [], []);
};
async function installed(): Promise<void> {
  t.give(1, [entry('0.2612.0', v1)], { '0.2612.0': v1 });
  const job = await t.ask('install', '0.2612.0');
  assert.equal(job.result, 'ok', `${JSON.stringify(job.error)}\n${t.log()}`);
  await t.until('номер на связи', () => t.crm.written === 1);
}

test('установка: сверить, положить, запустить, дождаться ответа. Личного в журнале службы нет', async () => {
  await installed();
  const s = t.state();
  assert.deepEqual([s.off, s.arch, s.listNo, s.job, s.nets.wa!.version, s.nets.wa!.previous, s.nets.wa!.on], [null, 'amd64', 1, null, '0.2612.0', null, true]);
  assert.deepEqual([s.last.wa!.do, s.last.wa!.from, s.last.wa!.to, s.last.wa!.stage, s.last.wa!.by], ['install', null, '0.2612.0', 'wait', 'Анна']);
  const home = resolve(t.dir, 'programs/wa/0.2612.0');
  assert.deepEqual(readdirSync(home).sort(), ['LICENSE', 'SOURCE.txt', 'mautrix-whatsapp']);
  assert.deepEqual(readFileSync(resolve(home, 'mautrix-whatsapp')), v1, 'программа не изменена ни на байт');
  assert.match(readFileSync(resolve(home, 'LICENSE'), 'utf8'), /GNU AFFERO GENERAL PUBLIC LICENSE/);
  assert.match(readFileSync(resolve(home, 'SOURCE.txt'), 'utf8'), /github\.com\/mautrix\/whatsapp\/tree\/v0\.2612\.0/);
  const door = t.door()!;
  assert.deepEqual([...new Set([door.asToken, door.hsToken, door.shared, door.prefix])].length, 4, 'ключи случайные и разные');
  assert.ok(door.asToken.length === 64 && door.prefix.startsWith('cmd-'));
  const p = t.pulse()!;
  assert.ok(p.version === '0.2612.0' && Date.now() - Date.parse(p.at) < 5000);
  assert.deepEqual([t.seen().ticks, t.seen().env.filter((x) => /DATABASE|CRM|NODE_/.test(x))], ['80', []], 'чужой программе своего окружения не показываем');
  assert.match(t.log(), /info Initializing bridge \| v0\.2612\.0/);
  for (const x of PRIVATE) assert.ok(!t.log().includes(x), `в журнал попало личное: ${x}`);
  assert.equal(t.did.at(-1), 'enable', 'после перезагрузки сервера поднимется сам');
});

test('чужая сумма, обрыв и нет места: отказ до запуска, на диске ничего не остаётся', async () => {
  const broken = Buffer.from(v1);
  broken[10] ^= 1;
  for (const [body, why] of [[broken, /не совпал с проверенным/], [v1.subarray(0, v1.length - 100), /не совпал с проверенным/], [Buffer.concat([v1, Buffer.from('лишнее')]), /больше проверенного/]] as const) {
    t.give(1, [entry('0.2612.0', v1)], { '0.2612.0': body });
    const job = await t.ask('install', '0.2612.0');
    assert.deepEqual([job.result, job.stage], ['failed', 'check']);
    assert.match(job.error!.text, why);
    nothing();
  }
  t.b.free = async () => 50 * 1024 ** 2;
  assert.match((await t.ask('install', '0.2612.0')).error!.text, /мало места/);
  nothing();
  assert.deepEqual(t.did, [], 'мост не запускали ни разу');
});

test('файла в папке CRM нет: сервер скачивает сам по адресу из списка, обрыв отменяет установку', async () => {
  t.give(1, [entry('0.2612.0', v1)]);
  const asked: string[] = [];
  const answer = (body: BodyInit | ReadableStream, status = 200): BridgeHands['fetch'] => async (url) => {
    asked.push(String(url));
    return new Response(body as BodyInit, { status });
  };
  assert.match((await t.ask('install', '0.2612.0')).error!.text, /связь с GitHub прервалась/);
  t.b.fetch = answer('нет такого', 404);
  assert.match((await t.ask('install', '0.2612.0')).error!.text, /ответила ошибкой/);
  t.b.fetch = answer(new ReadableStream({ start(c) { c.enqueue(v1.subarray(0, 500)); }, pull(c) { c.error(new Error('обрыв')); } }));
  assert.match((await t.ask('install', '0.2612.0')).error!.text, /связь с GitHub прервалась/);
  // Сервер отдаёт без конца: лишнее не пишется.
  t.b.fetch = answer(Buffer.concat([v1, v1, v1]));
  assert.match((await t.ask('install', '0.2612.0')).error!.text, /не совпал с проверенным/);
  nothing();
  t.b.fetch = answer(new Uint8Array(v1));
  assert.equal((await t.ask('install', '0.2612.0')).result, 'ok', t.log());
  assert.deepEqual([...new Set(asked)], ['https://github.com/mautrix/whatsapp/releases/download/v0.2612.0/mautrix-whatsapp-amd64']);
});

for (const [how, why] of [['crash', /^Мост запускается и сразу закрывается, код \d+\. /], ['mute', /^Мост запустился, но не отвечает\. /]] as const) test(`первая установка не вышла, мост ${{ crash: 'падает', mute: 'молчит' }[how]}: сказано, что делать и какой командой увидеть причину`, async () => {
  t.b.waits = { start: how === 'crash' ? 20 : 3, update: 3, calm: 0.5 };
  const bad = fakeBridge('0.2612.0', how);
  t.give(1, [entry('0.2612.0', bad)], { '0.2612.0': bad });
  const job = await t.ask('install', '0.2612.0');
  assert.deepEqual([job.result, job.stage], ['failed', 'wait'], t.log());
  const text = told(job.error!);
  assert.match(text, why);
  assert.match(text, /[^.]\. Подождите минуту и попробуйте ещё раз\. Не помогло: причина видна в журнале, его на сервере показывает команда sudo crm logs main wa$/);
  nothing();
});

test('список: чужая подпись, подпись выпуска CRM, старый номер и отозванная версия не проходят', async () => {
  const at = resolve(t.dir, 'data/bridges/bridges.json');
  const why = async (version = '0.2612.0') => (await t.ask('install', version)).error!.text;
  assert.match(await why(), /Списка проверенных мостов на сервере ещё нет/);
  t.give(5, [entry('0.2612.0', v1)], { '0.2612.0': v1 });
  const good = readFileSync(at, 'utf8');
  writeFileSync(at, packList(5, [entry('0.2612.0', v1)], newKey().secret));
  assert.match(await why(), /Подпись списка мостов не сходится/);
  // Тот же ключ, но слово от выпуска CRM.
  const signed = (JSON.parse(good) as { signed: string }).signed;
  writeFileSync(at, JSON.stringify({ signed, sign: signText(Buffer.from(signed), t.key.secret) }));
  assert.match(await why(), /Подпись списка мостов не сходится/);
  writeFileSync(at, good.replace('0.2612.0', '0.2612.1'));
  assert.match(await why(), /Подпись списка мостов не сходится/);
  writeFileSync(at, good);
  assert.match(await why('0.2619.0'), /нет в списке проверенных/);
  assert.equal(t.state().listNo, 5, 'номер запомнился');
  t.give(4, [entry('0.2612.0', v1)]);
  assert.match(await why(), /старый список мостов/);
  t.give(6, [entry('0.2612.0', v1, { mark: 'stop' })]);
  assert.match(await why(), /больше не ставят/);
  t.give(7, [entry('0.2612.0', v1, { crm: '1.6.0' })]);
  assert.match(await why(), /нужна CRM/);
  nothing();
  // Список CRM испорчен, а тот, что пришёл с программой, цел и новее: берётся он.
  writeFileSync(at, 'мусор');
  writeFileSync(t.b.list, packList(8, [entry('0.2612.0', v1)], t.key.secret));
  assert.equal((await t.ask('install', '0.2612.0')).result, 'ok', t.log());
});

test('администратор принёс файл сам: версию узнаём по сумме, чужой файл не подходит', async () => {
  const mine = resolve(t.dir, 'скачанное');
  const list = resolve(t.dir, 'список.json');
  writeFileSync(list, packList(2, [entry('0.2701.0', v2), entry('0.2612.0', v1)], t.key.secret));
  writeFileSync(mine, 'не мост');
  assert.match((await t.ask('install', undefined, { file: mine, list })).error!.text, /нет в списке проверенных/);
  assert.match((await t.ask('install', undefined, { file: `${mine}-нет`, list })).error!.text, /Файла \{path\} нет/);
  writeFileSync(mine, v1);
  const job = await t.ask('install', undefined, { file: mine, list });
  assert.deepEqual([job.result, job.to], ['ok', '0.2612.0'], t.log());
});

test('выключили свет посреди установки: следующий обход убирает всё, и ставится заново', async () => {
  t.give(1, [entry('0.2612.0', v1)], { '0.2612.0': v1 });
  const half = t.b.start;
  // Служба умерла, не дождавшись ответа моста.
  t.b.start = async (net) => { await half(net); throw new Error('свет'); };
  const real = t.b.forget;
  t.b.forget = async () => { throw new Error('и убрать не успела'); };
  await t.ask('install', '0.2612.0');
  await t.kill();
  const s = t.state();
  s.job = { ...s.last.wa!, result: null, finishedAt: null, error: null };
  delete s.last.wa;
  writeFileSync(resolve(t.dir, 'state/bridges.json'), JSON.stringify(s));
  assert.ok(t.door() && t.has('programs/wa/0.2612.0'), 'следы на месте');
  Object.assign(t.b, { start: half, forget: real });
  await tendBridges(t.h, t.b);
  nothing();
  assert.match(t.state().last.wa!.error!.text, /Работа прервалась/);
  assert.equal((await t.ask('install', '0.2612.0')).result, 'ok', t.log());
});

test('обновление: прежняя программа остаётся, данные те же, копия ключей не хранится', async () => {
  await installed();
  const keys = t.door();
  t.did.length = 0;
  t.give(2, [entry('0.2701.0', v2), entry('0.2612.0', v1)], { '0.2701.0': v2 });
  const job = await t.ask('update', '0.2701.0');
  assert.deepEqual([job.result, job.from, job.to], ['ok', '0.2612.0', '0.2701.0'], `${JSON.stringify(job.error)}\n${t.log()}`);
  assert.deepEqual(t.did, ['disable', 'stop', 'start 0.2701.0', 'enable']);
  assert.deepEqual([t.state().nets.wa!.previous, t.runs()!.runs, t.door()], ['0.2612.0', ['0.2612.0', '0.2701.0'], keys]);
  assert.ok(!t.has('bridge/wa.before'));
  assert.match((await t.ask('update', '0.2612.0')).error!.text, /ставить нечего/, 'старее не ставится');
  // И назад, с нынешними данными.
  const back = await t.ask('back');
  assert.deepEqual([back.result, back.to, t.state().nets.wa!.version, t.state().nets.wa!.previous], ['ok', '0.2612.0', '0.2612.0', null], t.log());
  assert.deepEqual([t.runs()!.runs.at(-1), readdirSync(resolve(t.dir, 'programs/wa'))], ['0.2612.0', ['0.2612.0']]);
  assert.match((await t.ask('back')).error!.text, /Прежней версии моста на сервере нет/);
});

test('прежнюю версию отозвали: вернуться к ней нельзя, а без списка на сервере возврат работает', async () => {
  await installed();
  t.give(2, [entry('0.2701.0', v2), entry('0.2612.0', v1, { mark: 'stop' })], { '0.2701.0': v2 });
  assert.equal((await t.ask('update', '0.2701.0')).result, 'ok', t.log());
  t.did.length = 0;
  const no = await t.ask('back');
  assert.deepEqual([no.result, no.error!.text, t.state().nets.wa!.version, t.did], ['failed', 'Эту версию моста больше не ставят: с ней нашли неполадки', '0.2701.0', []], 'работающий мост не тронули');
  // Сервер без интернета: списка нет или он испорчен, а вернуться там нужнее всего.
  writeFileSync(resolve(t.dir, 'data/bridges/bridges.json'), 'мусор');
  const back = await t.ask('back');
  assert.deepEqual([back.result, t.state().nets.wa!.version], ['ok', '0.2612.0'], t.log());
});

test('сменилась программа службы: мост запускается под новым присмотром, но только пока CRM его слышит', async () => {
  await installed();
  const was = t.seen().parent;
  const asked: string[] = [];
  t.b.outdated = async (net) => { asked.push(net); return true; };
  t.did.length = 0;
  await t.crm.close();
  await tendBridges(t.h, t.b);
  assert.deepEqual([t.did, t.pulse() !== null], [[], true], 'CRM лежит: непереданное держит мост, останавливать его нельзя');
  await t.crm.open();
  await tendBridges(t.h, t.b);
  assert.deepEqual([t.did, asked], [['stop', 'start 0.2612.0'], ['wa', 'wa']]);
  await t.until('мост под новым присмотром', () => t.pulse() && t.seen().parent !== was);
  t.b.outdated = async () => false;
  t.did.length = 0;
  await tendBridges(t.h, t.b);
  assert.deepEqual(t.did, [], 'под нынешним его не трогают');
  await t.ask('stop');
  t.b.outdated = async () => true;
  t.did.length = 0;
  await tendBridges(t.h, t.b);
  assert.deepEqual(t.did, [], 'выключенный человеком так и стоит');
});

test('crm bridge: программа ждёт CRM под живым присмотром, и это не «работает»', () => {
  assert.deepEqual([[true, true, 200], [true, true, 0], [true, true, 503], [true, false, 0], [false, false, 0]].map(([on, active, code]) => bridgeSays(on as boolean, active as boolean, code as number)), ['работает', 'запущен, но пока не отвечает', 'запущен, но пока не отвечает', 'включён, но не работает', 'выключен']);
});

for (const [how, why] of [['crash', /сразу закрывается/], ['mute', /не отвечает/], ['lost', /не вернулись на связь/]] as const) test(`новая версия ${{ crash: 'падает', mute: 'молчит', lost: 'не вернула номера' }[how]}: возвращается прежняя с нынешними данными`, async () => {
  await installed();
  t.b.waits = { start: 15, update: how === 'crash' ? 20 : 3, calm: 0.5 };
  const bad = fakeBridge('0.2701.0', how);
  t.give(2, [entry('0.2701.0', bad)], { '0.2701.0': bad });
  const job = await t.ask('update', '0.2701.0');
  assert.equal(job.result, 'undone', t.log());
  assert.match(JSON.stringify(job.error), why);
  assert.match(job.error!.text, /Работает прежняя версия$/);
  const s = t.state();
  assert.deepEqual([s.nets.wa!.version, s.nets.wa!.on, s.job, t.did.at(-1)], ['0.2612.0', true, null, 'enable']);
  assert.deepEqual([t.runs()!.runs.at(0), t.runs()!.runs.at(-1)], ['0.2612.0', '0.2612.0']);
  assert.ok(t.runs()!.runs.includes('0.2701.0'), 'данные нынешние: новая версия в них уже записала');
  assert.ok(!t.has('bridge/wa.before') && !t.has('programs/wa/0.2701.0'));
  await t.until('прежний мост на связи', () => t.pulse()?.version === '0.2612.0');
});

test('новая версия переделала базу и не заработала: прежняя её не читает, поэтому возвращаются и данные', async () => {
  await installed();
  t.b.waits = { start: 15, update: 3, calm: 0.5 };
  const bad = fakeBridge('0.2701.0', 'mute', 2);
  t.give(2, [entry('0.2701.0', bad)], { '0.2701.0': bad });
  const job = await t.ask('update', '0.2701.0');
  assert.equal(job.result, 'undone', t.log());
  assert.match(job.error!.text, /с данными на миг обновления/);
  assert.deepEqual(t.runs(), { base: 1, runs: ['0.2612.0', '0.2612.0'] });
  assert.ok(!t.has('bridge/wa.before'));
});

test('выключили свет посреди обновления: работает прежняя версия', async () => {
  await installed();
  t.give(2, [entry('0.2701.0', v2)], { '0.2701.0': v2 });
  await t.ask('update', '0.2701.0');
  await t.kill();
  // Новая уже стояла, но служба не успела убедиться, что она работает.
  const s = t.state();
  s.job = { ...s.last.wa!, result: null, finishedAt: null, stage: 'wait' };
  writeFileSync(resolve(t.dir, 'state/bridges.json'), JSON.stringify(s));
  await tendBridges(t.h, t.b);
  assert.deepEqual([t.state().last.wa!.result, t.state().nets.wa!.version, t.state().job], ['undone', '0.2612.0', null], t.log());
  assert.equal(t.runs()!.runs.at(-1), '0.2612.0');
});

test('свет погас, пока возвращали данные: ключи номеров целы, в какой бы миг это ни случилось', async () => {
  await installed();
  t.give(2, [entry('0.2701.0', v2)], { '0.2701.0': v2 });
  await t.ask('update', '0.2701.0');
  await t.kill();
  const [data, before] = ['bridge/wa', 'bridge/wa.before'].map((x) => resolve(t.dir, x));
  const keys = JSON.stringify({ base: 1, runs: ['ключи номеров'] });
  // Нынешние данные уже отодвинуты, а прежние на их место ещё не встали.
  renameSync(data, `${data}.old`);
  cpSync(`${data}.old`, before, { recursive: true });
  writeFileSync(resolve(before, 'bridge.db'), keys);
  const s = t.state();
  s.job = { ...s.last.wa!, result: null, finishedAt: null, stage: 'wait' };
  writeFileSync(resolve(t.dir, 'state/bridges.json'), JSON.stringify(s));
  await tendBridges(t.h, t.b);
  assert.deepEqual([t.state().last.wa!.result, t.state().job], ['undone', null], t.log());
  assert.deepEqual(t.runs()!.runs, ['ключи номеров', '0.2612.0']);
  assert.ok(!t.has('bridge/wa.before') && !t.has('bridge/wa.old'), 'лишних ключей на диске нет');
});

test('файл с запретами не читается: мост запускается с прежними, а не без них', async () => {
  await installed();
  t.crm.deny = [{ chat: '77010009999@s.whatsapp.net', receiver: '77010000001' }, { chat: '120363000000000001@g.us', receiver: null }];
  await t.until('запреты записаны', () => readFileSync(t.crm.needs, 'utf8').includes('77010009999'));
  assert.equal((await t.ask('restart')).result, 'ok', t.log());
  const list = JSON.stringify(t.seen().list);
  assert.match(list, /77010009999/);
  // Свет погас посреди записи. CRM потом запишет файл заново, а мост поднимается раньше неё.
  await t.crm.close();
  writeFileSync(t.crm.needs, '{"at":"2027-01-01","deny":[{"chat":"7701');
  await readyBridge(t.h, t.b, 'wa');
  const config = JSON.parse(readFileSync(resolve(t.dir, 'bridge/wa/config.json'), 'utf8'));
  assert.equal(JSON.stringify(config.bridge.portal_create_filter.list), list);
});

test('CRM лежит: мост не перезапускают и не обновляют, в нём непереданные сообщения', async () => {
  await installed();
  t.give(2, [entry('0.2701.0', v2)], { '0.2701.0': v2 });
  await t.crm.close();
  t.b.waits = { start: 1, update: 1, calm: 0 };
  t.did.length = 0;
  for (const what of ['restart', 'update'] as const) {
    const job = await t.ask(what, what === 'update' ? '0.2701.0' : undefined);
    assert.equal(job.result, 'failed');
    assert.match(job.error!.text, /CRM сейчас не отвечает/);
  }
  assert.deepEqual([t.did, t.state().nets.wa!.version], [[], '0.2612.0']);
});

test('выключить, включить, перезапустить, убрать', async () => {
  await installed();
  t.did.length = 0;
  assert.equal((await t.ask('stop')).result, 'ok');
  assert.deepEqual([t.did, t.state().nets.wa!.on, t.pulse(), t.has('bridge/wa/bridge.db')], [['disable', 'stop'], false, null, true]);
  await tendBridges(t.h, t.b);
  assert.deepEqual(t.did, ['disable', 'stop'], 'выключенный обход не поднимает');
  assert.match((await t.ask('update')).error!.text, /Сначала включите/);
  assert.equal((await t.ask('start')).result, 'ok', t.log());
  assert.equal((await t.ask('restart')).result, 'ok', t.log());
  assert.equal((await t.ask('remove')).result, 'ok');
  nothing();
  assert.equal(t.state().listNo, 1, 'номер списка забывать нельзя');
  for (const what of ['start', 'stop', 'restart', 'update', 'back', 'remove'] as const) assert.match((await t.ask(what)).error!.text, /Мост не поставлен/);
  await assert.rejects(readyBridge(t.h, t.b, 'wa'), /Мост не поставлен/);
});

test('оставили только официальные подключения: мост стоит, данные целы. Разрешили снова: поднимается сам', async () => {
  await installed();
  t.b.off = 'closed';
  await tendBridges(t.h, t.b);
  assert.deepEqual([t.state().off, t.pulse(), t.has('bridge/wa/bridge.db'), t.state().nets.wa!.on], ['closed', null, true, true]);
  assert.match((await t.ask('start')).error!.text, /только официальные/);
  await assert.rejects(readyBridge(t.h, t.b, 'wa'), /только официальные/);
  t.b.off = null;
  await tendBridges(t.h, t.b);
  await t.until('мост поднялся', () => t.pulse());
  // Убрать можно и там, где работать нельзя.
  for (const off of ['closed', 'password'] as const) {
    t.b.off = off;
    assert.equal((await t.ask('stop')).result, 'ok', off);
  }
  assert.match((await t.ask('start')).error!.text, /CRM_DB_PASSWORD/);
  for (const off of ['folder', 'image', 'arch'] as const) {
    t.b.off = off;
    assert.equal((await t.ask('install', '0.2612.0')).result, 'failed', off);
  }
  t.b.off = null;
  assert.match((await serveBridge(t.h, t.b, { net: 'x', do: 'install', version: '0.2612.0', by: null })).error!.text, /ещё не знает/);
});

test('соседняя копия CRM на том же сервере: её программу не стирают', async () => {
  await installed();
  t.b.others = async () => ['0.2612.0'];
  t.give(2, [entry('0.2701.0', v2)], { '0.2701.0': v2 });
  assert.equal((await t.ask('update', '0.2701.0')).result, 'ok', t.log());
  assert.equal((await t.ask('remove')).result, 'ok');
  assert.deepEqual(readdirSync(resolve(t.dir, 'programs/wa')), ['0.2612.0']);
});
