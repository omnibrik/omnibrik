// То, чего не видно на компьютере разработчика: на сервере другой набор часовых поясов, свой файл ключа и журнал, до которого администратору не добраться.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import type { AiUsage, AiView } from '@crm/shared/ai';
import { SERVER_DEFAULT, type ServerState } from '@crm/shared/health';
import { instant, shiftName, zoned, zoneName, zoneNames } from '@crm/shared/zone';
import { crashedAt, keepCrashes, reasonOf, sourceOf } from '../src/core/crashes.ts';
import { AppError } from '../src/core/errors.ts';
import { sqlZone, strangeZone } from '../src/core/lang.ts';
import { problemsOf } from '../src/modules/health/state.ts';
import { ok, testApp, type TestApp } from './bricks-kit.ts';

let t: TestApp;
before(async () => { t = await testApp(); });
after(() => t.close());

const hours = (timezone: string) => ({ workdays: { days: [1, 2, 3, 4, 5], from: '09:00', to: '18:00', holidays: [], timezone } });

// Пакет tzdata-legacy из Ubuntu 24.04: без него база этих названий не знает.
const LEGACY = new Set(`Africa/Asmera America/Argentina/ComodRivadavia America/Buenos_Aires America/Catamarca America/Cordoba America/Fort_Wayne America/Godthab America/Indianapolis America/Jujuy America/Knox_IN America/Louisville America/Mendoza
  America/Rosario Antarctica/South_Pole Asia/Ashkhabad Asia/Calcutta Asia/Chungking Asia/Dacca Asia/Katmandu Asia/Macao Asia/Rangoon Asia/Saigon Asia/Thimbu Asia/Ujung_Pandang Asia/Ulan_Bator Atlantic/Faeroe Australia/ACT
  Australia/LHI Australia/NSW Australia/North Australia/Queensland Australia/South Australia/Tasmania Australia/Victoria Australia/West Brazil/Acre Brazil/DeNoronha Brazil/East Brazil/West Canada/Atlantic Canada/Central
  Canada/Eastern Canada/Mountain Canada/Newfoundland Canada/Pacific Canada/Saskatchewan Canada/Yukon Chile/Continental Chile/EasterIsland Cuba Egypt Eire Europe/Kiev Europe/Uzhgorod Europe/Zaporozhye GB GB-Eire GMT+0 GMT-0 GMT0
  Greenwich Hongkong Iceland Iran Israel Jamaica Japan Kwajalein Libya Mexico/BajaNorte Mexico/BajaSur Mexico/General NZ NZ-CHAT Navajo PRC Pacific/Enderbury Pacific/Ponape Pacific/Truk Poland Portugal ROC ROK Singapore Turkey
  UCT US/Alaska US/Aleutian US/Arizona US/Central US/East-Indiana US/Eastern US/Hawaii US/Indiana-Starke US/Michigan US/Mountain US/Pacific US/Samoa Universal W-SU Zulu`.split(/\s+/));

test('пояса: система зовёт их так, как знает любая база', async () => {
  assert.deepEqual(zoneNames().filter((z) => LEGACY.has(z)), []);
  for (const z of LEGACY) {
    const now = zoneName(z);
    assert.ok(!LEGACY.has(now), `${z} → ${now}`);
    assert.equal(instant('2027-01-15', '12:00', z).getTime(), instant('2027-01-15', '12:00', now).getTime(), `${z} и ${now} показывают разное время`);
  }
  assert.deepEqual(['Europe/Kiev', 'Asia/Calcutta', 'America/Buenos_Aires', 'Asia/Qyzylorda', 'UTC'].map(zoneName), ['Europe/Kyiv', 'Asia/Kolkata', 'America/Argentina/Buenos_Aires', 'Asia/Qyzylorda', 'UTC']);
  // Браузер прислал прежнее название: сохраняется нынешнее, и страницы, где время считает база, открываются.
  await ok(t.admin.put('/settings', hours('Europe/Kiev')));
  assert.equal((await ok<{ workdays: { timezone: string } }>(t.admin.get('/settings'))).workdays.timezone, 'Europe/Kyiv');
  // Записанное прежней версией тоже читается по-новому.
  await t.sql`update settings set value = jsonb_set(value, '{timezone}', '"Asia/Calcutta"') where key = 'workdays'`;
  assert.equal((await ok<{ workdays: { timezone: string } }>(t.admin.get('/settings'))).workdays.timezone, 'Asia/Kolkata');
  for (const wrong of ['+05:00', 'Марс/Олимп', 'Etc/Unknown']) assert.equal((await t.admin.put('/settings', hours(wrong))).status, 400, wrong);
});

test('пояс, которого база не знает, ей называют сдвигом', async () => {
  assert.deepEqual(['UTC', 'Asia/Kolkata', 'America/St_Johns', 'Asia/Qyzylorda'].map((z) => shiftName(z, new Date('2027-01-15T12:00:00Z'))), ['<+0000>-00:00', '<+0530>-05:30', '<-0330>+03:30', '<+0500>-05:00']);
  for (const at of ['2027-01-15T12:00:00Z', '2027-07-15T23:40:00Z']) for (const z of ['Europe/Kyiv', 'Asia/Kathmandu', 'America/St_Johns', 'Pacific/Kiritimati', 'Pacific/Pago_Pago']) {
    const [x] = await t.sql<{ date: string; minutes: number }[]>`select to_char(l, 'YYYY-MM-DD') as date, (extract(hour from l) * 60 + extract(minute from l))::int as minutes from (select ${at}::timestamptz at time zone ${shiftName(z, new Date(at))} as l) x`;
    assert.deepEqual({ ...x }, zoned(new Date(at), z), `${z} ${at}`);
  }
  // Пояс компании база знает: называем как есть и ни о чём не предупреждаем.
  await ok(t.admin.put('/settings', hours('Asia/Tokyo')));
  assert.deepEqual([sqlZone('Asia/Tokyo'), strangeZone()], ['Asia/Tokyo', null]);
  const kinds = (zone: string | null) => problemsOf({ disk: null, backup: null, queue: { waiting: 0, late: 0, failed: 0 }, zone }, SERVER_DEFAULT.warn).map((p) => p.kind);
  assert.deepEqual([kinds(null), kinds('Asia/Tokyo')], [[], ['zone']]);
});

test('расход ИИ за месяц считается по часам компании, а не базы', async () => {
  await ok(t.admin.put('/settings', hours('Asia/Tokyo')));
  const month = zoned(new Date(), 'Asia/Tokyo').date.slice(0, 7);
  const start = instant(`${month}-01`, '00:00', 'Asia/Tokyo').getTime();
  const call = (at: number, cost: number) => t.sql`insert into ai_calls (model, cost, status, at) values ('m', ${cost}, 'done', ${new Date(at)})`;
  await call(start - 60_000, 1);
  await call(start + 60_000, 10);
  // Первое число прошлого месяца, вскоре после полуночи по Токио: по Гринвичу это ещё позапрошлый.
  const past = zoned(new Date(start - 60_000), 'Asia/Tokyo').date.slice(0, 7);
  await call(instant(`${past}-01`, '00:00', 'Asia/Tokyo').getTime() + 60_000, 100);
  await call(instant(`${past}-01`, '00:00', 'Asia/Tokyo').getTime() - 60_000, 1000);
  const used = async (back: number) => { const u = await ok<AiUsage>(t.admin.get(`/ai/usage?back=${back}`)); return [u.month, u.total]; };
  assert.deepEqual([await used(0), await used(1)], [[month, 10], [past, 101]]);
  assert.equal((await ok<AiView>(t.admin.get('/ai'))).spent, 10);
});

test('файл ключа на сервере сменился: настройки открываются, и новый ключ можно вписать', async () => {
  const ai = { provider: 'claude', model: 'claude-opus-5-6', limit: null, priceIn: null, priceOut: null };
  await ok(t.admin.put('/ai', { ...ai, key: 'sk-proba-1' }));
  assert.deepEqual([(await ok<AiView>(t.admin.get('/ai'))).hasKey, (await ok<AiView>(t.admin.get('/ai'))).lost], [true, false]);
  // То, что зашифровано другим ключом, для программы неотличимо от случайного набора.
  await t.sql`update ai_settings set key = ${randomBytes(60)}`;
  const view = await ok<AiView>(t.admin.get('/ai'));
  assert.deepEqual([view.hasKey, view.lost, 'sealed' in view], [true, true, false]);
  await ok(t.admin.get('/ai/state'));
  await ok(t.admin.put('/ai/enabled', { enabled: true }));
  await ok(t.admin.post('/config/export', {}));
  const check = await t.admin.post('/ai/check', ai);
  assert.deepEqual([check.status, check.body.error.code], [409, 'lost']);
  assert.match(check.body.error.message, /secret\.key/);
  // Остальное сохраняется и без ключа, а новый ключ всё чинит.
  await ok(t.admin.put('/ai', { ...ai, limit: 50 }));
  assert.equal((await ok<AiView>(t.admin.get('/ai'))).lost, true);
  await ok(t.admin.put('/ai', { ...ai, key: 'sk-proba-2' }));
  assert.equal((await ok<AiView>(t.admin.get('/ai'))).lost, false);
  await ok(t.admin.put('/ai/enabled', { enabled: false }));
});

test('несколько процессов первого запуска получают один ключ шифрования', async () => {
  const dir = mkdtempSync(resolve(import.meta.dirname, '.files-'));
  try {
    const code = `const { sealSecret, openSecret } = await import(${JSON.stringify(new URL('../src/core/security.ts', import.meta.url).href)});
      process.on('message', (m) => { if (m === 'go') process.send({ sealed: sealSecret('одно и то же').toString('base64') }); else { process.send({ said: openSecret(Buffer.from(m, 'base64')) }); process.disconnect(); } }); process.send('ready');`;
    const all = Array.from({ length: 5 }, () => spawn(process.execPath, ['--input-type=module', '-e', code], { env: { ...process.env, CRM_DATA: dir }, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] }));
    const next = (p: (typeof all)[number]) => new Promise<any>((done) => p.once('message', done));
    await Promise.all(all.map(next));
    const sealed = await Promise.all(all.map((p) => { const said = next(p); p.send('go'); return said; }));
    const said = await Promise.all(all.map((p, i) => { const x = next(p); p.send(sealed[(i + 1) % all.length].sealed); return x; }));
    assert.deepEqual(said.map((x) => x.said), all.map(() => 'одно и то же'));
    assert.deepEqual(readdirSync(dir), ['secret.key']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('поломки программы: администратор видит причину, остальные только просьбу повторить', async () => {
  const junior = await t.user({ roles: ['junior'] });
  const write = console.error;
  console.error = () => {};
  const off = keepCrashes(t.sql);
  const list = async () => (await ok<ServerState>(t.admin.get('/health/state'))).crashes;
  const until = async (n: number) => { for (let i = 0; i < 600 && (await list()).reduce((x, c) => x + c.times, 0) < n; i++) await new Promise((r) => setTimeout(r, 50)); return list(); };
  try {
    // Настоящая поломка: таблицы, которую читает страница, нет.
    await t.sql`alter table ai_calls rename to ai_calls_lost`;
    const broken = await t.admin.get('/ai');
    assert.deepEqual([broken.status, broken.body.error.code], [500, 'crash']);
    assert.match(broken.body.error.message, /Сервер и хранение/);
    await t.admin.get('/ai');
    await t.sql`alter table ai_calls_lost rename to ai_calls`;
    const [c, ...rest] = await until(2);
    assert.deepEqual([rest.length, c.place, c.times, c.person !== null], [0, 'GET /api/ai', 2, true]);
    assert.match(c.reason, /relation "ai_calls" does not exist \[42P01\]/);
    assert.match(c.source, /^server\/src\/modules\/connections\/ai\.ts:\d+$/);

    // Фоновая работа: номер у каждого случая свой, а поломка одна. Понятный человеку отказ поломкой не считается.
    for (const id of ['0192f0c1-1111-7000-8000-000000000001', '0192f0c1-1111-7000-8000-000000000002']) console.error(`Заявка ${id}:`, new TypeError('x is not a function'));
    console.error('Почта:', new AppError(409, 'lost', 'понятный отказ'));
    const both = await until(4);
    assert.deepEqual(both.map((x) => [x.place, x.times, x.person]).sort(), [['GET /api/ai', 2, both.find((x) => x.place === 'GET /api/ai')!.person], ['Заявка …', 2, null]]);

    const { problems } = await ok<ServerState>(t.admin.get('/health/state'));
    assert.deepEqual(problems.map((p) => p.kind).filter((k) => k === 'crash'), ['crash']);
    assert.equal((await junior.get('/health/state')).status, 403);
    assert.equal((await junior.del('/health/crashes')).status, 403);
    assert.deepEqual(await ok(t.admin.del('/health/crashes')), { count: 2 });
    assert.deepEqual(await list(), []);
  } finally {
    off();
    console.error = write;
  }
});

test('в причине поломки нет того, что вводили люди', () => {
  const of = (message: string, more: object = {}) => reasonOf(Object.assign(new Error(message), more));
  assert.equal(of('invalid input syntax for type integer: "Пароль 123"', { code: '22P02' }), 'invalid input syntax for type integer: "…" [22P02]');
  assert.equal(of('Unexpected token \'x\', "{"token":"секрет" is not valid JSON').includes('секрет'), false);
  assert.equal(of('time zone "Europe/Kiev" not recognized'), 'time zone "Europe/Kiev" not recognized');
  assert.equal(of('duplicate key value violates unique constraint "users_login_key"'), 'duplicate key value violates unique constraint "users_login_key"');
  assert.equal(of('нет заявки 0192f0c1-1111-7000-8000-000000000001 на 1234567'), 'нет заявки … на …');
  assert.ok(of('я'.repeat(5000)).length < 700);
  assert.equal(reasonOf(new TypeError('fetch failed', { cause: new Error('connect ECONNREFUSED 127.0.0.1:5432') })), 'TypeError: fetch failed: connect ECONNREFUSED 127.0.0.1:5432');
  const e = new Error('x');
  e.stack = 'Error: x\n    at a (file:///opt/crm/releases/1.0.0/node_modules/postgres/src/index.js:1:1)\n    at b (file:///opt/crm/releases/1.0.0/server/src/modules/shifts/duty.ts:42:7)';
  assert.equal(sourceOf(e), 'server/src/modules/shifts/duty.ts:42');
  crashedAt('не ошибка', 'GET /');
});
