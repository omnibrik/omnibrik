// Обновления и копии глазами CRM: что видит администратор, как просьба уходит службе, что может агент, пожелания, возврат доступа с сервера.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import type { Backup, Job, SystemFile, SystemView } from '@crm/shared/upgrade/system';
import { config } from '../src/config.ts';
import { runTicks } from '../src/core/events.ts';
import { hurrySystem, systemIdle } from '../src/modules/system/tick.ts';
import { resetAdmin } from '../src/modules/system/reset.ts';
import { ownVersion } from '../src/modules/system/version.ts';
import { trust } from '../src/modules/system/versions.ts';
import { writeFeed } from '../src/modules/system/release.ts';
import { packRelease } from '../scripts/release/pack.ts';
import { EXTRA_IDS } from '@crm/shared/operations';
import { makeKey } from './api-kit.ts';
import { testApp, type Client, type TestApp } from './helpers.ts';
import { newKey } from './upgrade-kit.ts';

let t: TestApp;
let dir: string;
let junior: Client;
const own = newKey();
const before0 = { systemDir: config.systemDir, dataDir: config.dataDir, keys: trust.keys, platform: trust.platform };
const now = () => new Date().toISOString();
// Номера считаются от той версии, что стоит: иначе проверка ломалась бы при каждом выпуске.
const [major, minor, patch] = ownVersion().version.split('.').map(Number);
const [FIX, NEXT, BIG] = [`${major}.${minor}.${patch + 1}`, `${major}.${minor + 1}.0`, `${major + 1}.0.0`];
const copy = (id: string, o: Partial<Backup> = {}): Backup => ({ id, at: now(), version: '1.0.0', kind: 'daily', bytes: 1000, tried: { at: now(), ok: true, error: null }, away: null, ...o } as Backup);
const COPIES = ['20270105-030000-daily', '20270104-030000-daily', '20270103-030000-daily', '20270102-030000-daily', '20270101-030000-update'];
const put = (name: string, x: unknown) => writeFileSync(resolve(dir, 'state', name), typeof x === 'string' ? x : JSON.stringify(x));
const state = (o: Partial<SystemFile> = {}): SystemFile => ({ version: ownVersion().version, since: now(), seenAt: now(), previous: null, job: null, ...o } as SystemFile);
const asks = () => (existsSync(resolve(dir, 'data/ask')) ? readdirSync(resolve(dir, 'data/ask')).map((x) => JSON.parse(readFileSync(resolve(dir, 'data/ask', x), 'utf8'))) : []);
const clean = async () => {
  rmSync(resolve(dir, 'data/ask'), { recursive: true, force: true });
  await t.sql`delete from system_asks`;
};
const tick = async () => {
  hurrySystem();
  await runTicks(t.sql);
  await systemIdle();
};
const ok = (r: { status: number; body: any }) => {
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
};
const fails = (r: { status: number; body: any }, status: number, like: RegExp) => {
  assert.equal(r.status, status, JSON.stringify(r.body));
  assert.match(r.body.error.message, like);
};
const release = (version: string, key = own.secret, news = 'Проверка') => packRelease({
  version, date: '2027-02-01', from: '1.0.0', platform: 'linux-x64', node: '26.0.0', news: { ru: [{ version, date: '2027-02-01', about: news, parts: [{ kind: 'todo', items: ['Проверьте почту'] }] }], en: [{ version, date: '2027-02-01', about: 'In English', parts: [{ kind: 'todo', items: ['Check the email'] }] }] }, migrations: [], links: {}, files: new Map([['a.txt', Buffer.from(version)]]), exec: () => false, install: Buffer.from(''),
}, resolve(dir, `crm-${version}.tar`), key).then((r) => ({ ...r, body: readFileSync(resolve(dir, `crm-${version}.tar`)) }));
async function upload(body: Buffer): Promise<{ status: number; body: any }> {
  const head = Buffer.from('--x\r\ncontent-disposition: form-data; name="file"; filename="crm.tar"\r\ncontent-type: application/x-tar\r\n\r\n');
  const r = await t.app.inject({ method: 'POST', url: '/api/system/releases', headers: { cookie: t.admin.cookie, 'x-crm': '1', 'content-type': 'multipart/form-data; boundary=x' }, payload: Buffer.concat([head, body, Buffer.from('\r\n--x--\r\n')]) });
  return { status: r.statusCode, body: r.json() };
}

before(async () => {
  dir = mkdtempSync(resolve(import.meta.dirname, '.files-'));
  for (const x of ['state', 'data']) mkdirSync(resolve(dir, x));
  t = await testApp();
  junior = await t.user({ roles: ['junior'], name: 'Анна' });
  Object.assign(config, { systemDir: resolve(dir, 'state'), dataDir: resolve(dir, 'data') });
  Object.assign(trust, { keys: [own.open], platform: 'linux-x64' });
  put('state.json', state());
  put('backups.json', COPIES.map((id) => copy(id)));
});
after(async () => {
  await systemIdle();
  Object.assign(config, { systemDir: before0.systemDir, dataDir: before0.dataDir });
  Object.assign(trust, { keys: before0.keys, platform: before0.platform });
  await t.close();
  rmSync(dir, { recursive: true, force: true });
});

test('страницу видит только тот, кому доверены настройки, а без службы система честно говорит, что обновляют руками', async () => {
  fails(await junior.get('/system'), 403, /./);
  const s: SystemView = ok(await t.admin.get('/system'));
  assert.deepEqual([s.version, s.managed, s.asleep, s.release, s.backups.length], [ownVersion().version, true, false, null, 5]);
  Object.assign(config, { systemDir: '' });
  try {
    assert.equal(ok(await t.admin.get('/system')).managed, false);
    fails(await t.admin.post('/system/asks', { kind: 'backup' }), 400, /нет службы обновлений/);
  } finally {
    Object.assign(config, { systemDir: resolve(dir, 'state') });
  }
  put('state.json', state({ seenAt: '2026-01-01T00:00:00Z' }));
  assert.equal(ok(await t.admin.get('/system')).asleep, true);
  put('state.json', state());
});

test('файл выпуска: свой принят и показан, чужой отклонён, просьба доходит до службы', async () => {
  const alien = await release(`${major}.${minor + 2}.0`, newKey().secret);
  fails(await upload(alien.body), 400, /Подпись не сходится/);
  const mine = await release(NEXT);
  assert.deepEqual(ok(await upload(mine.body)), { version: NEXT });
  const s: SystemView = ok(await t.admin.get('/system'));
  assert.deepEqual([s.release?.version, s.release?.ready, s.release?.fix, s.release?.care, s.release?.news[0].about], [NEXT, true, false, false, 'Проверка']);
  const english = await t.app.inject({ method: 'GET', url: '/api/system', headers: { cookie: t.admin.cookie, 'x-crm': '1', 'x-lang': 'en' } });
  assert.equal(english.json().release.news[0].about, 'In English', 'каждый читает список на своём языке');

  fails(await t.admin.post('/system/asks', { kind: 'update', version: '7.0.0' }), 400, /На версию 7\.0\.0 отсюда не перейти/);
  const a = ok(await t.admin.post('/system/asks', { kind: 'update' }));
  fails(await t.admin.post('/system/asks', { kind: 'backup' }), 409, /уже занята/);
  await tick();
  assert.deepEqual(asks(), [{ id: a.id, kind: 'update', file: `crm-${NEXT}.tar`, by: 'Администратор' }].map((x) => ({ ...x, by: asks()[0].by })));
  fails(await t.admin.del(`/system/asks/${a.id}`), 409, /Отменить уже нельзя/);

  // Служба ответила: результат в журнале и в уведомлениях, второй раз о нём не говорят.
  const job = { id: a.id, kind: 'update', from: '1.0.0', to: NEXT, stage: 'done', startedAt: now(), finishedAt: now(), result: 'undone', error: { text: 'Число строк не сошлось' }, report: null, by: null, backup: null } as unknown as Job;
  put('history.json', [job]);
  put('state.json', state({ job }));
  await tick();
  await tick();
  const told = await t.sql`select text from notifications where user_id = ${t.admin.id} and text like ${`%${NEXT}%`}`;
  assert.equal(told.length, 1);
  assert.match(told[0].text, /не вышло, система работает как прежде\. Число строк не сошлось/);
  assert.equal((await t.sql`select 1 from audit_log where entity = 'system' and action = 'update'`).length, 1);
  assert.deepEqual((ok(await t.admin.get('/system')) as SystemView).asks, []);
  put('state.json', state());
  await clean();
});

test('обновление на ночь ждёт своего часа и отменяется', async () => {
  await t.sql`insert into settings (key, value) values ('choices', '{}') on conflict do nothing`;
  // Часы, которые точно не сейчас.
  const h = new Date(Date.now() + 5 * 3_600_000).getUTCHours();
  const { nextNight } = await import('../src/modules/system/rules.ts');
  const from = `${String(h).padStart(2, '0')}:00`;
  const at = nextNight({ updateHours: { from, to: from } as never, timezone: 'UTC', mayUpdate: false });
  assert.ok(at.getTime() > Date.now() && at.getTime() < Date.now() + 24 * 3_600_000, at.toISOString());
  assert.equal(at.toISOString().slice(11, 19), `${from}:00`);
  // В ночь перевода часов начало то же по часам компании, а не на час раньше.
  assert.equal(nextNight({ updateHours: { from: '05:00', to: '06:00' } as never, timezone: 'Europe/London', mayUpdate: false }, new Date('2027-03-27T20:00:00Z')).toISOString(), '2027-03-28T04:00:00.000Z');
  const a = ok(await t.admin.post('/system/asks', { kind: 'update', night: true }));
  await t.sql`update system_asks set at = now() + interval '3 hours' where id = ${a.id}`;
  await tick();
  assert.deepEqual(asks(), []);
  assert.equal(ok(await t.admin.get('/system')).asks[0].state, 'waiting');
  ok(await t.admin.del(`/system/asks/${a.id}`));
  assert.deepEqual(ok(await t.admin.get('/system')).asks, []);
  await clean();
});

test('адрес выпусков: без него никто никуда не ходит, с ним видно новое, исправление ставится само только с разрешения', async () => {
  fails(await t.admin.post('/system/look'), 400, /не выбрано/);
  const [fix, big] = [await release(FIX, own.secret, 'Исправление'), await release(BIG, own.secret, 'Большая')];
  const asked: string[] = [];
  const site: Server = createServer((req, res) => {
    asked.push(`${req.url} ${req.headers['user-agent']}`);
    if (req.url === '/versions.json') return void res.end(feed);
    const m = /crm-(.*)\.tar$/.exec(req.url!);
    res.end(m ? readFileSync(resolve(dir, `crm-${m[1]}.tar`)) : '');
  });
  const feed = writeFeed({ product: 'crm', news: { ru: [FIX, BIG].map((version) => ({ version, date: '2027-02-01', about: `О ${version}`, parts: [] })) }, releases: [fix, big].map((r, i) => ({ version: [FIX, BIG][i], date: '2027-02-01', from: '1.0.0', platform: 'linux-x64', file: `files/crm-${[FIX, BIG][i]}.tar`, bytes: r.body.length, sha256: r.sha256 })) }, own.secret);
  await new Promise<void>((done) => site.listen(0, '127.0.0.1', done));
  const { port } = site.address() as AddressInfo;
  const inner = config.innerHosts;
  config.innerHosts = [...inner, `127.0.0.1:${port}`];
  try {
    const source = `http://127.0.0.1:${port}/versions.json`;
    ok(await t.admin.put('/settings/system', { source }));
    assert.equal(ok(await t.admin.post('/system/look')).release.version, BIG);
    const s: SystemView = ok(await t.admin.get('/system'));
    assert.deepEqual([s.release?.care, s.release?.ready, s.release?.news.map((n) => n.version)], [true, false, [BIG, FIX]]);
    assert.ok(asked.every((x) => x === '/versions.json CRM'), asked.join());
    assert.equal((await t.sql`select 1 from notifications where user_id = ${t.admin.id} and text like ${`Вышла версия ${BIG}%`}`).length, 1);

    // То же самое операциями: программа узнаёт о версии, просит репетицию и обновление на ночь и отменяет их.
    const boss = await makeKey(t, t.admin, { scopes: { system: { '*': 'remove' } }, extras: [...EXTRA_IDS] });
    assert.deepEqual(await boss.ok('system.look'), { version: BIG });
    for (const [op, input, kind] of [['system.rehearse', { version: FIX }, 'rehearse'], ['system.update', { night: true }, 'update']] as const) {
      const { id } = await boss.ok(op, input);
      assert.equal((await t.sql`select kind from system_asks where id = ${id}`)[0].kind, kind);
      await boss.ok('system.cancel', { id });
      assert.deepEqual((await boss.ok('system.state')).waiting, [], op);
    }
    await clean();

    // Само не ставится: разрешения не было.
    const day = { from: '00:00', to: '23:59' };
    await tick();
    assert.equal((await t.sql`select 1 from system_asks`).length, 0);
    await t.sql`insert into settings (key, value) values ('choices', ${t.sql.json({ updateAuto: true, updateHours: day })}) on conflict (key) do update set value = settings.value || excluded.value`;
    for (let i = 0; i < 300 && !asks().length; i++) {
      await tick();
      await new Promise((done) => setTimeout(done, 50));
    }
    // Большую версию система сама не трогает никогда.
    assert.deepEqual(asks().map((a) => [a.kind, a.file, a.auto]), [['update', `crm-${FIX}.tar`, true]]);
    assert.ok(existsSync(resolve(dir, `data/releases/crm-${FIX}.tar`)));
    ok(await t.admin.put('/settings/system', { source: '' }));
  } finally {
    site.close();
    site.closeAllConnections();
    config.innerHosts = inner;
    await t.sql`update settings set value = value - 'updateAuto' - 'updateHours' where key = 'choices'`;
    await clean();
  }
});

test('копии: последние целые и копию прежней версии не удалить, восстановить можно только существующую', async () => {
  put('state.json', state({ previous: { version: '0.9.0', backup: COPIES[4] } } as never));
  fails(await t.admin.del(`/system/backups/${COPIES[0]}`), 400, /Три последние/);
  fails(await t.admin.del(`/system/backups/${COPIES[4]}`), 400, /возвращаются к прежней версии/);
  fails(await t.admin.del('/system/backups/20200101-000000-daily'), 404, /Такой копии нет/);
  assert.ok([400, 404].includes((await t.admin.del('/system/backups/..%2f..%2fetc')).status));
  fails(await t.admin.post('/system/asks', { kind: 'restore', backup: '20200101-000000-daily' }), 404, /Такой копии нет/);
  ok(await t.admin.del(`/system/backups/${COPIES[3]}`));
  await tick();
  assert.deepEqual(asks().map((a) => [a.kind, a.backup]), [['forget', COPIES[3]]]);
  put('backups.json', COPIES.filter((_, i) => i !== 3).map((id) => copy(id)));
  put('state.json', state({ previous: { version: '0.9.0', backup: COPIES[4] } } as never));
  await tick();
  assert.equal((await t.sql`select state from system_asks`)[0].state, 'done');
  await clean();
  const s: SystemView = ok(await t.admin.get('/system'));
  assert.equal(s.previous?.version, '0.9.0');
  assert.deepEqual(Object.keys(s.previous!.since!), ['requests', 'rows', 'operations']);
  ok(await t.admin.post('/system/asks', { kind: 'back' }));
  await tick();
  assert.deepEqual(asks().map((a) => [a.kind, a.backup, a.version]), [['restore', COPIES[4], '0.9.0']]);
  await clean();
});

test('слово самопроверки: без него и с чужим адрес молчит', async () => {
  const probe = (word?: string) => t.app.inject({ method: 'GET', url: '/api/system/probe', headers: word === undefined ? {} : { 'x-crm-probe': word } });
  for (const w of [undefined, '', 'x']) assert.equal((await probe(w)).statusCode, 404);
  put('probe', 'слово-из-файла'.replace(/[^a-z-]/g, 'x'));
  const word = readFileSync(resolve(dir, 'state/probe'), 'utf8');
  assert.equal((await probe('x')).statusCode, 404);
  assert.equal((await probe(word)).json().ip, '127.0.0.1');
  rmSync(resolve(dir, 'state/probe'));
  assert.equal((await probe(word)).statusCode, 404);
});

test('пожелания: пишет любой, разбирает администратор, наружу уходит только выбранное и без имён', async () => {
  assert.equal(ok(await junior.get('/wishes/mine')).may, true);
  const page = '/bases/0199f1c0-0000-7000-8000-000000000001?q=Иванов';
  const { id } = ok(await junior.post('/wishes', { kind: 'bug', text: 'Не открывается карточка', page }));
  fails(await junior.get('/wishes'), 403, /./);
  const list = ok(await t.admin.get('/wishes?state=new'));
  assert.deepEqual([list.items[0].text, list.items[0].user.name, list.items[0].version, list.counts], ['Не открывается карточка', 'Анна', ownVersion().version, { new: 1 }]);
  ok(await t.admin.patch(`/wishes/${id}`, { state: 'done', note: 'Исправили' }));
  assert.match((await t.sql`select text from notifications where user_id = ${junior.id} order by created_at desc limit 1`)[0].text, /Исправили/);
  const file = await t.app.inject({ method: 'POST', url: '/api/wishes/export', headers: { cookie: t.admin.cookie, 'x-crm': '1' }, payload: { ids: [id] } });
  assert.equal(file.statusCode, 200);
  assert.doesNotMatch(file.body, /Анна|Иванов|0199f1c0/);
  assert.match(file.body, /\/bases\/:id/);
  await t.sql`insert into settings (key, value) values ('choices', '{"wishWho":"nobody"}') on conflict (key) do update set value = settings.value || excluded.value`;
  assert.equal(ok(await junior.get('/wishes/mine')).may, false);
  fails(await junior.post('/wishes', { kind: 'idea', text: 'Ещё одно' }), 403, /выключила/);
  await t.sql`update settings set value = value - 'wishWho' where key = 'choices'`;
});

test('возврат доступа с сервера: одноразовый пароль, второй шаг снят, сеансы закрыты, остальные администраторы знают', async () => {
  const lead = await t.user({ roles: ['admin'], name: 'Второй администратор' });
  const [{ login }] = await t.sql<{ login: string }[]>`select login from users where id = ${lead.id}`;
  await assert.rejects(resetAdmin(t.sql), /Администраторов несколько, назовите логин/);
  await assert.rejects(resetAdmin(t.sql, { login: 'нет-такого' }), /Администратора с логином/);
  const r = await resetAdmin(t.sql, { login });
  assert.equal(r.login, login);
  assert.equal((await lead.get('/me')).status, 401);
  assert.equal((await t.sql`select 1 from sessions where user_id = ${lead.id}`).length, 0);
  assert.equal((await t.sql`select must_change_password as m from users where id = ${lead.id}`)[0].m, true);
  assert.equal((await t.sql`select 1 from notifications where user_id = ${t.admin.id} and text like 'Доступ администратора Второй администратор сброшен%'`).length, 1);
  assert.doesNotMatch(JSON.stringify(await t.sql`select * from audit_log where action = 'reset_admin'`), new RegExp(r.password));
  const enter = (password: string) => t.app.inject({ method: 'POST', url: '/api/login', payload: { login, password } });
  assert.equal((await enter(r.password)).statusCode, 200);
});
