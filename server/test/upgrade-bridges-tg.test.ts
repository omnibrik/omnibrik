// Второй мост рядом с первым: ключи приложения Телеграма, установка, обновление, возврат и удаление. WhatsApp всё это время работает и ничего не замечает. Программы мостов поддельные, остальное настоящее.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { BRIDGE_NEVER } from '@crm/shared/upgrade/bridges';
import { readyBridge, serveBridge, tendBridges } from '../../deploy/lib/bridges.ts';
import { APP, bridgeBench, entry, fakeBridge, packList, PRIVATE, type BridgeBench } from './upgrade-bridges-kit.ts';

let t: BridgeBench;
beforeEach(async () => { t = await bridgeBench(); });
afterEach(() => t.shut());

const wa1 = fakeBridge('0.2612.0');
/** Программы разные, поэтому и суммы у них разные. */
const tg = (...x: Parameters<typeof fakeBridge>) => Buffer.concat([Buffer.from('// Телеграм\n'), fakeBridge(...x)]);
const [tg1, tg2] = [tg('0.2612.0'), tg('0.2701.0')];
const tgEntry = (version: string, body: Buffer) => entry(version, body, {}, 'tg');
const good = (job: { result: unknown; error: unknown }) => assert.equal(job.result, 'ok', `${JSON.stringify(job.error)}\n${t.log()}`);
const give = (no: number, ...list: [string, Buffer][]) => {
  t.give(no, { wa: [entry('0.2612.0', wa1)], tg: list.map(([version, body]) => tgEntry(version, body)) }, Object.fromEntries(list), 'tg');
  t.give(no, { wa: [entry('0.2612.0', wa1)], tg: list.map(([version, body]) => tgEntry(version, body)) }, { '0.2612.0': wa1 });
};
/** Оба стоят и на связи. */
async function both(): Promise<void> {
  give(1, ['0.2612.0', tg1]);
  t.giveApp(APP);
  good(await t.ask('install', '0.2612.0'));
  good(await t.ask('install', '0.2612.0', {}, 'tg'));
  await t.until('оба на связи', () => t.crm.written === 1 && t.crmTg.written === 1);
}
/** Всё, что у моста WhatsApp могло бы поменяться от работы с соседом. */
const wa = () => JSON.stringify([t.pulse()!.startedAt, t.seen().pid, t.runs(), t.door(), readFileSync(resolve(t.dir, 'bridge/wa/config.json'), 'utf8'), readdirSync(resolve(t.dir, 'programs/wa')), t.state().nets.wa, t.state().last.wa]);

test('без ключей приложения отказ до скачивания, и на диске ничего не остаётся', async () => {
  let asked = 0;
  t.b.fetch = async () => { asked++; return new Response(new Uint8Array(tg1)); };
  t.give(1, { tg: [tgEntry('0.2612.0', tg1)] });
  const bads: unknown[] = [undefined, 'мусор', '{"net":"tg","id":31415926,"hash":"0f1e2d', { ...APP, net: 'wa' }, { ...APP, id: '31415926' }, { ...APP, id: 0 }, { ...APP, hash: APP.hash.toUpperCase() }, { ...APP, hash: `${APP.hash}0` }, { ...APP, proxy: 'evil.test' }, [APP], null];
  for (const x of bads) {
    t.giveApp(x);
    const job = await t.ask('install', '0.2612.0', {}, 'tg');
    assert.deepEqual([job.result, job.stage], ['failed', 'check'], JSON.stringify(x));
    assert.match(job.error!.text, /Сначала впишите ключи Телеграма.*my\.telegram\.org/);
  }
  assert.deepEqual([asked, t.did, t.state().nets, t.door('tg'), t.has('programs/tg'), t.has('bridge/tg')], [0, [], {}, null, false, false]);
  // Вписали: та же просьба проходит, программу сервер скачивает у её авторов.
  t.giveApp(APP);
  good(await t.ask('install', '0.2612.0', {}, 'tg'));
  assert.equal(asked, 1);
});

test('мост Телеграма встаёт рядом с WhatsApp: свои программа, ключи и настройка, а тот ничего не замечает', async () => {
  give(1, ['0.2612.0', tg1]);
  t.giveApp(APP);
  good(await t.ask('install', '0.2612.0'));
  await t.until('WhatsApp на связи', () => t.crm.online === 1);
  const before = wa();
  good(await t.ask('install', '0.2612.0', {}, 'tg'));
  await t.until('Телеграм на связи', () => t.crmTg.online === 1);
  assert.equal(wa(), before);
  const home = resolve(t.dir, 'programs/tg/0.2612.0');
  assert.deepEqual(readdirSync(home).sort(), ['LICENSE', 'SOURCE.txt', 'mautrix-telegram']);
  assert.match(readFileSync(resolve(home, 'SOURCE.txt'), 'utf8'), /github\.com\/mautrix\/telegram\/tree\/v0\.2612\.0/);
  const [c, d] = [t.config('tg'), t.door('tg')!];
  assert.deepEqual([c.network.api_id, c.network.api_hash, c.appservice.bot.username], [APP.id, APP.hash, 'telegrambot']);
  assert.deepEqual(c.bridge.portal_create_filter.list, BRIDGE_NEVER.tg, 'коды входа закрыты до первого запуска');
  assert.ok(['asToken', 'hsToken', 'shared', 'prefix', 'bridge', 'crm', 'pulse', 'needs'].every((k) => d[k as 'bridge'] !== t.door()![k as 'bridge']), 'ничего общего у них нет');
  assert.ok(!JSON.stringify(t.config()).includes(APP.hash), 'ключи Телеграма другому мосту не достались');
  if (process.platform !== 'win32') assert.equal(statSync(resolve(t.dir, 'bridge/tg/config.json')).mode & 0o777, 0o600);
  // Поддельная программа нарочно пишет ключи в журнал.
  for (const x of [...PRIVATE, APP.hash, String(APP.id)]) assert.ok(!t.log().includes(x), `в журнал попало: ${x}`);
  for (const path of ['state/bridges.json', 'state/bridge-tg.json', 'bridge/tg/run.json']) assert.ok(!readFileSync(resolve(t.dir, path), 'utf8').includes(APP.hash), path);
});

test('обновление, возврат, остановка и удаление одного моста другого не трогают', async () => {
  await both();
  const before = wa();
  const broken = tg('0.2702.0', 'crash');
  give(2, ['0.2702.0', broken], ['0.2701.0', tg2], ['0.2612.0', tg1]);
  good(await t.ask('update', '0.2701.0', {}, 'tg'));
  assert.deepEqual([t.state().nets.tg!.version, t.state().nets.tg!.previous, t.runs('tg')!.runs], ['0.2701.0', '0.2612.0', ['0.2612.0', '0.2701.0']]);
  const failed = await t.ask('update', '0.2702.0', {}, 'tg');
  assert.equal(failed.result, 'undone', t.log());
  assert.deepEqual([t.state().nets.tg!.version, t.config('tg').network.api_hash], ['0.2701.0', APP.hash]);
  good(await t.ask('back', undefined, {}, 'tg'));
  assert.equal(t.state().nets.tg!.version, '0.2612.0');
  good(await t.ask('stop', undefined, {}, 'tg'));
  assert.equal(t.pulse('tg'), null);
  good(await t.ask('start', undefined, {}, 'tg'));
  good(await t.ask('remove', undefined, {}, 'tg'));
  assert.deepEqual([t.state().nets.tg, t.door('tg'), t.has('bridge/tg'), readdirSync(resolve(t.dir, 'programs/tg')), t.has('data/bridges/app-tg.json')], [undefined, null, false, [], true], 'ключи приложения остаются: второй раз их не спросят');
  assert.equal(wa(), before);
  assert.deepEqual(t.did.filter((x) => !x.startsWith('tg ')), ['start 0.2612.0', 'enable'], 'WhatsApp запускали один раз, при установке');
  good(await t.ask('install', '0.2701.0', {}, 'tg'));
  // И наоборот.
  const mine = [t.pulse('tg')!.startedAt, t.seen('tg').pid];
  good(await t.ask('restart'));
  good(await t.ask('remove'));
  assert.deepEqual([t.pulse('tg')!.startedAt, t.seen('tg').pid, t.state().nets.tg!.version], [...mine, '0.2701.0']);
});

test('новая версия ответила, а аккаунт на связь не вышел: прежняя возвращается, и сказано об аккаунтах, а не о номерах', async () => {
  await both();
  t.b.waits = { start: 15, update: 3, calm: 0.5 };
  const lost = tg('0.2701.0', 'lost');
  give(2, ['0.2701.0', lost], ['0.2612.0', tg1]);
  const job = await t.ask('update', '0.2701.0', {}, 'tg');
  assert.equal(job.result, 'undone', t.log());
  assert.match(JSON.stringify(job.error), /аккаунты за .* не вернулись на связь/);
  assert.equal(t.state().nets.tg!.version, '0.2612.0');
});

test('сменили ключи: новые берутся с перезапуском. Файл пропал или испорчен: мост работает с прежними', async () => {
  await both();
  const before = wa();
  const next = { ...APP, id: 27182818, hash: 'a1b2c3d4e5f60718293a4b5c6d7e8f90' };
  t.giveApp(next);
  good(await t.ask('restart', undefined, {}, 'tg'));
  assert.deepEqual([t.config('tg').network.api_id, t.config('tg').network.api_hash, t.seen('tg').app], [next.id, next.hash, next.id]);
  for (const x of [undefined, '{"net":"tg","id":27', { ...next, hash: 'короткий' }]) {
    t.giveApp(x);
    good(await t.ask('restart', undefined, {}, 'tg'));
    assert.deepEqual([t.config('tg').network.api_id, t.config('tg').network.api_hash], [next.id, next.hash]);
  }
  assert.equal(wa(), before);
});

test('ключей не осталось нигде: работающий мост не останавливают, а соседний обход поднимает', async () => {
  await both();
  t.giveApp();
  const config = resolve(t.dir, 'bridge/tg/config.json');
  const c = t.config('tg');
  delete c.network.api_hash;
  writeFileSync(config, JSON.stringify(c));
  t.did.length = 0;
  const pid = t.seen('tg').pid;
  for (const what of ['restart', 'update', 'start'] as const) assert.match((await t.ask(what, what === 'update' ? '0.2701.0' : undefined, {}, 'tg')).error!.text, /Сначала впишите ключи Телеграма/);
  assert.deepEqual([t.did, t.seen('tg').pid, !!t.pulse('tg')], [[], pid, true]);
  await assert.rejects(readyBridge(t.h, t.b, 'tg'), /Сначала впишите ключи Телеграма/);
  // Сервер перезагрузили: один мост подняться не может, второй работает.
  await t.kill();
  await tendBridges(t.h, t.b);
  await t.until('WhatsApp поднялся', () => t.pulse());
  assert.match(t.log(), /Сначала впишите ключи Телеграма/);
  assert.equal(t.pulse('tg'), null);
});

test('выключили свет посреди обновления Телеграма: вернулась прежняя версия, WhatsApp поднялся сам', async () => {
  await both();
  give(2, ['0.2701.0', tg2], ['0.2612.0', tg1]);
  good(await t.ask('update', '0.2701.0', {}, 'tg'));
  await t.kill();
  const s = t.state();
  s.job = { ...s.last.tg!, result: null, finishedAt: null, stage: 'wait' };
  writeFileSync(resolve(t.dir, 'state/bridges.json'), JSON.stringify(s));
  await tendBridges(t.h, t.b);
  assert.deepEqual([t.state().last.tg!.result, t.state().nets.tg!.version, t.state().last.wa!.do, t.state().job], ['undone', '0.2612.0', 'install', null], t.log());
  await t.until('работают оба', () => t.pulse() && t.pulse('tg')?.version === '0.2612.0');
});

test('запреты у каждого моста свои, и без файла от CRM остаются прежние', async () => {
  await both();
  t.crmTg.deny = [{ chat: 'user:5011111111', receiver: '5022222222' }];
  t.crm.deny = [{ chat: '77010009999@s.whatsapp.net', receiver: '77010000001' }];
  await t.until('запреты записаны', () => [t.crm, t.crmTg].every((c) => readFileSync(c.needs, 'utf8').includes(String((c.deny[0] as { chat: string }).chat))));
  good(await t.ask('restart', undefined, {}, 'tg'));
  const list = JSON.stringify(t.seen('tg').list);
  assert.deepEqual(t.seen('tg').list, [...BRIDGE_NEVER.tg!, { id: 'user:5011111111', receiver: '5022222222' }]);
  await t.crmTg.close();
  writeFileSync(t.crmTg.needs, '{"at":"2027-01-01","deny":[{"chat":"user:50');
  await readyBridge(t.h, t.b, 'tg');
  assert.equal(JSON.stringify(t.config('tg').bridge.portal_create_filter.list), list);
});

test('оставили только официальные подключения: стоят оба. Убрать можно и тогда', async () => {
  await both();
  t.b.off = 'closed';
  await tendBridges(t.h, t.b);
  assert.deepEqual([t.pulse(), t.pulse('tg'), t.has('bridge/tg/bridge.db')], [null, null, true]);
  good(await t.ask('remove', undefined, {}, 'tg'));
  t.b.off = null;
  await tendBridges(t.h, t.b);
  await t.until('WhatsApp поднялся', () => t.pulse());
});

test('файл программы принёс администратор: чужой мост по сумме не подойдёт', async () => {
  const mine = resolve(t.dir, 'скачанное');
  const list = resolve(t.dir, 'список.json');
  writeFileSync(list, packList(2, { wa: [entry('0.2612.0', wa1)], tg: [tgEntry('0.2612.0', tg1)] }, t.key.secret));
  t.giveApp(APP);
  writeFileSync(mine, wa1);
  const job = await serveBridge(t.h, t.b, { net: 'tg', do: 'install', by: null, file: mine, list });
  assert.match(job.error!.text, /нет в списке проверенных/);
  assert.match(String(job.error!.params?.url), /mautrix\/telegram\/releases/);
  writeFileSync(mine, tg1);
  good(await serveBridge(t.h, t.b, { net: 'tg', do: 'install', by: null, file: mine, list }));
});
