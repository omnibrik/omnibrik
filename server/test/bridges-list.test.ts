// Мосты, то, что одинаково знают CRM, служба и экран: подписанный список, какую версию ставить, просьба к службе, запреты для моста.
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID, sign, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { AGREEMENTS, MESSENGERS, NUMBER_FIELDS, numberRules, usualNumberRules } from '@crm/shared/messengers';
import { appFile, appLacks, archOf, beats, BRIDGE_MEMORY, bridgeFor, bridgeIn, bridgeRefusal, BRIDGES, bridgesToSign, needsApp, netOf, readBridgeApp, readBridgeAsk, readBridgeList, readBridgeNeeds, type BridgeAsk, type BridgeNet } from '@crm/shared/upgrade/bridges';
import { signText } from '../src/modules/system/release.ts';

const key = () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return { secret: privateKey, open: publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64') };
};
const [own, alien] = [key(), key()];
const file = (x: string) => ({ url: `https://github.com/mautrix/whatsapp/releases/download/${x}`, size: 34_000_000, sha256: x.repeat(64).slice(0, 64) });
const release = (version: string, more: object = {}) => ({ version, date: '2026-12-16', mark: 'ok', urgent: false, why: {}, crm: '1.5.0', source: `https://github.com/mautrix/whatsapp/tree/v${version}`, files: { amd64: file('a') }, ...more });
const list = { no: 3, at: '2027-01-01', nets: { wa: [release('0.2611.0'), release('0.2612.0', { files: { amd64: file('b'), arm64: file('c') }, urgent: true, why: { ru: 'Срочно', en: 'Urgent', xx: 'нет такого языка' } }), release('0.2613.0', { mark: 'stop' })] } };
const pack = (x: unknown, secret: KeyObject = own.secret) => {
  const signed = JSON.stringify(x);
  return JSON.stringify({ signed, sign: sign(null, bridgesToSign(signed), secret).toString('base64') });
};
const read = async (text: string, keys = [own.open]) => (await readBridgeList(text, keys)).wrong?.text ?? 'верно';

test('список принимается только с подписью проекта, сделанной именно для мостов', async () => {
  const good = await readBridgeList(pack(list), ['испорченный ключ', alien.open, own.open]);
  assert.deepEqual(good.list!.nets.wa!.map((r) => [r.version, r.mark]), [['0.2613.0', 'stop'], ['0.2612.0', 'ok'], ['0.2611.0', 'ok']]);
  assert.deepEqual(good.list!.nets.wa![1].why, { ru: 'Срочно', en: 'Urgent' });
  for (const text of [pack(list, alien.secret), pack(list).replace('0.2612.0', '0.2619.0'), JSON.stringify({ signed: JSON.stringify(list), sign: 'AAAA' })]) assert.match(await read(text), /Подпись списка мостов не сходится/);
  assert.match(await read(pack(list), []), /Подпись/, 'без ключа верить нечему');
  // Тот же ключ подписывает и выпуски CRM: подпись одного к другому не подходит.
  const signed = JSON.stringify(list);
  assert.match(await read(JSON.stringify({ signed, sign: signText(Buffer.from(signed), own.secret) })), /Подпись/);
  for (const text of ['<html>', '{}', '[1]', 'null']) assert.match(await read(text), /нет списка мостов/);
});

test('непонятная запись останавливает весь список, а незнакомые сеть и отметка безопасны', async () => {
  const wa = (x: unknown) => read(pack({ ...list, nets: { wa: [x] } }));
  for (const x of [release('v0.2612.0'), release('0.2612.0', { files: { amd64: { ...file('a'), url: 'http://github.com/x' } } }), release('0.2612.0', { files: { amd64: { ...file('a'), sha256: 'AB' } } }), release('0.2612.0', { files: { amd64: { ...file('a'), size: 0 } } }), release('0.2612.0', { source: 'javascript:1' }), null]) assert.match(await wa(x), /записан по-новому/);
  assert.match(await read(pack({ ...list, no: 0 })), /по-новому/);
  const other = await readBridgeList(pack({ ...list, nets: { signal: 'что угодно', wa: [release('0.2612.0', { mark: 'later' })] } }), [own.open]);
  assert.deepEqual([Object.keys(other.list!.nets), other.list!.nets.wa![0].mark], [['wa'], 'stop']);
});

test('ставится самая новая из проверенных, для этой CRM и этого процессора', async () => {
  const { list: l } = await readBridgeList(pack(list), [own.open]);
  const here = { crm: '1.5.0', arch: 'amd64' as const };
  const why = (v: string, o: Parameters<typeof bridgeRefusal>[1] = here) => bridgeRefusal(bridgeIn(l, 'wa', v), o)?.text ?? 'можно';
  assert.equal(bridgeFor(l, 'wa', here)!.version, '0.2612.0', '0.2613.0 отозвана');
  assert.equal(bridgeFor(l, 'wa', here, '0.2611.0')!.version, '0.2612.0');
  assert.equal(bridgeFor(l, 'wa', here, '0.2612.0'), null);
  assert.equal(bridgeFor(l, 'tg', here), null);
  assert.equal(bridgeFor(null, 'wa', here), null);
  assert.equal(why('0.2611.0'), 'можно');
  assert.match(why('0.2613.0'), /больше не ставят/);
  assert.match(why('0.9999.0'), /нет в списке проверенных/);
  assert.match(why('0.2612.0', { ...here, crm: '1.4.9' }), /нужна CRM/);
  assert.match(why('0.2611.0', { ...here, arch: 'arm64' }), /процессора/);
  assert.match(why('0.2612.0', { ...here, arch: null }), /процессора/);
  assert.deepEqual([archOf('x64'), archOf('arm64'), archOf('ia32')], ['amd64', 'arm64', null]);
});

test('служба понимает только точную просьбу', () => {
  const ask: BridgeAsk = { id: randomUUID(), kind: 'bridge', net: 'wa', do: 'install', version: '0.2612.0', by: 'Анна' };
  assert.deepEqual(readBridgeAsk(ask), ask);
  const { version: _version, ...plain } = ask;
  assert.deepEqual(readBridgeAsk({ ...plain, do: 'stop' }), { ...plain, do: 'stop' });
  for (const x of [{ ...ask, url: 'https://evil.test' }, plain, { ...ask, do: 'stop' }, { ...ask, net: '../etc' }, { ...ask, net: 'toString' }, { ...plain, do: 'constructor' }, { ...ask, version: '../1' }, { ...ask, id: 'x' }, { ...ask, kind: 'update' }, { ...ask, by: 'a\nb' }, null, [], 'install']) assert.equal(readBridgeAsk(x), null);
});

test('предел памяти обещан там, где его ставит служба: в Docker его нет', () => {
  const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
  assert.match(read('deploy/files/crm-bridge@.service'), new RegExp(`^MemoryMax=${BRIDGE_MEMORY}M$`, 'm'));
  assert.ok(!/ей не дадут/.test(read('web/src/pages/settings/channels/Program.tsx')), 'эту страницу видят и в Docker');
  assert.match(read('docs/ru/docker.md'), new RegExp(`Предела памяти у моста в Docker нет, на Ubuntu он ${BRIDGE_MEMORY} МБ`));
});

test('список запретов читается как чужой файл', () => {
  const needs = readBridgeNeeds({ at: '2027-01-01T00:00:00Z', deny: [{ chat: '120363000000000000@g.us', receiver: '12025550123' }, { chat: 'a" b', receiver: null }, { chat: 'status@broadcast', receiver: null }, { chat: 'x@lid', receiver: 5 }, 7], numbers: 2, online: -1, more: true });
  assert.deepEqual(needs, { at: '2027-01-01T00:00:00Z', deny: [{ chat: '120363000000000000@g.us', receiver: '12025550123' }, { chat: 'status@broadcast', receiver: null }], numbers: 2, online: 0 });
  for (const x of [null, {}, { deny: 'все' }]) assert.equal(readBridgeNeeds(x), null);
  const now = Date.parse('2027-01-01T00:01:00Z');
  const pulse = (at: string) => ({ at, startedAt: at, version: '0.2612.0', memory: 47, signs: {} });
  assert.deepEqual([beats(pulse('2027-01-01T00:00:30Z'), now), beats(pulse('2026-12-31T23:59:00Z'), now), beats(null, now)], [true, false, false]);
});

test('ключи приложения читаются как чужой файл, и нужны они только Телеграму', () => {
  const app = { net: 'tg', id: 31415926, hash: '0f1e2d3c4b5a69788796a5b4c3d2e1f0' };
  assert.deepEqual(readBridgeApp(app), app);
  for (const x of [{ ...app, url: 'https://evil.test' }, { ...app, net: 'wa' }, { ...app, net: '../tg' }, { ...app, id: 0 }, { ...app, id: -1 }, { ...app, id: 1.5 }, { ...app, id: 2 ** 31 }, { ...app, id: '31415926' }, { ...app, hash: app.hash.toUpperCase() }, { ...app, hash: `${app.hash}\n` }, { net: 'tg', id: 1 }, null, [], 'ключи']) assert.equal(readBridgeApp(x), null);
  assert.deepEqual((Object.keys(BRIDGES) as BridgeNet[]).filter(needsApp), ['tg']);
  assert.match(appLacks('tg').text, /my\.telegram\.org/);
  assert.equal(appFile('tg'), 'app-tg.json');
});

test('у каждого моста есть способ на странице «Каналы», а правила номера безопасны без ответа', () => {
  const ways = MESSENGERS.flatMap((m) => m.ways.filter((w) => !w.official).map((w) => w.channel));
  assert.deepEqual(Object.values(BRIDGES).map((b) => b.channel).sort(), ways.sort());
  assert.deepEqual([netOf('whatsapp_bridge'), netOf('whatsapp')], ['wa', null]);
  assert.deepEqual(numberRules({}), usualNumberRules());
  assert.deepEqual(numberRules({ vanish: 'toString', calls: 'note' }), { vanish: 'wipe', calls: 'note' });
  for (const [id, f] of Object.entries(NUMBER_FIELDS)) assert.ok(Object.hasOwn(f.options, usualNumberRules()[id as keyof typeof NUMBER_FIELDS]));
  const a = AGREEMENTS.whatsapp_bridge;
  for (const x of [a.title, a.text, ...a.lines, a.confirm, a.program]) assert.ok(!x.includes('—'), x);
});
