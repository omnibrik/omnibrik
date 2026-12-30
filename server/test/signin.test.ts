import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { testApp, type TestApp } from './helpers.ts';
import { SMS_PRESETS } from '@crm/shared/signin';
import { config } from '../src/config.ts';
import { codesIdle } from '../src/core/codes.ts';
import { deviceName } from '../src/modules/auth/device.ts';
import { buildSms } from '../src/modules/auth/sms.ts';
import { base32, codeAt, fromBase32 } from '../src/modules/auth/totp.ts';
import { network } from '../src/modules/engine/http.ts';
import { addApp, addKey, appCode, Browser, codeFor, confirmContact, fails, fakeSender, inbox, loginOf, ok, PASSWORD, sent, setup, SoftKey, wrongFor } from './signin-kit.ts';

let t: TestApp;
let sms: Server;
const got: { url: string; auth?: string; body: string }[] = [];
let answer = { status: 200, text: '{"id":1}' };
const SECRET = 'ключ-сервиса-sms-5566';
const { isInternal, resolve } = network;

before(async () => {
  t = await testApp();
  sms = createServer((req, res) => {
    let body = '';
    req.on('data', (x) => (body += x));
    req.on('end', () => {
      got.push({ url: req.url!, auth: req.headers.authorization, body });
      res.writeHead(answer.status, { 'content-type': 'application/json' }).end(answer.text);
    });
  });
  await new Promise<void>((done) => sms.listen(0, '127.0.0.1', done));
  network.isInternal = () => false;
  network.resolve = async () => [{ address: '127.0.0.1', family: 4 }];
  await ok(t.admin.post('/secrets', { name: 'sms', value: SECRET }));
  await setup(t.admin, {
    ways: ['app', 'key', 'sms', 'email', 'telegram'], keyLogin: true,
    sms: { method: 'POST', headers: [{ name: 'Content-Type', value: 'application/x-www-form-urlencoded' }], body: 'key={{secret}}&to={{phone}}&text=Код для входа: {{code}}', wrong: '"error"', url: `http://sms.example:${(sms.address() as AddressInfo).port}/send`, secret: 'sms' },
  });
  fakeSender('email', 'email');
  fakeSender('telegram', undefined, { addressOf: (id) => (id === linked ? '777000' : null) });
});
let linked = '';
after(async () => {
  Object.assign(network, { isInternal, resolve });
  sms.close();
  await t.close();
});
/** Сотрудник, который уже вошёл в своём браузере. */
async function person(o: { roles?: string[]; ip?: string } = {}) {
  const c = await t.user({ roles: o.roles ?? ['junior'] });
  const login = await loginOf(t, c.id);
  const b = new Browser(t, { ip: o.ip });
  assert.deepEqual(await ok(b.login(login)), { ok: true });
  return { id: c.id, login, b };
}

test('код приложения считается по RFC 6238', () => {
  const key = Buffer.from('12345678901234567890');
  const cases: [number, string][] = [[59, '94287082'], [1111111109, '07081804'], [1111111111, '14050471'], [1234567890, '89005924'], [2000000000, '69279037'], [20000000000, '65353130']];
  for (const [seconds, code] of cases) assert.equal(codeAt(key, Math.floor(seconds / 30), 8), code, String(seconds));
  assert.equal(base32(key), 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  assert.deepEqual(fromBase32(base32(key)), key);
});

test('приложение: настройка, вход, запасной код; один код второй раз не подходит', async () => {
  const { id, login, b } = await person();
  const { secret, codes } = await addApp(b);
  assert.equal(codes!.length, 10);
  assert.ok(await b.inside(), 'сеанс, в котором настроили способ, остаётся открытым');
  assert.deepEqual((await addApp(b)).codes, null, 'второе приложение новых запасных кодов не даёт');

  const other = new Browser(t, { ip: '198.51.100.2' });
  const asked = await ok(other.login(login));
  assert.deepEqual([asked.ok, asked.second.ways, asked.second.backup], [false, [{ kind: 'app', to: null }], true]);
  assert.equal(await other.inside(), false);
  assert.equal(other.jar.has('crm_session'), false, 'до второго шага сеанса нет');
  await fails(other.post('/signin/second', { way: 'app', code: '000000' }), 400);
  const code = appCode(secret);
  // Тот же код двумя запросами сразу: войдёт только один.
  const twin = new Browser(t, { ip: '198.51.100.3' });
  await ok(twin.login(login));
  const both = await Promise.all([other.post('/signin/second', { way: 'app', code }), twin.post('/signin/second', { way: 'app', code })]);
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 400]);
  const third = new Browser(t, { ip: '198.51.100.4' });
  await ok(third.login(login));
  await fails(third.post('/signin/second', { way: 'app', code }), 400);
  // Часы телефона спешат на полминуты.
  await ok(third.post('/signin/second', { way: 'app', code: appCode(secret, 1) }));
  assert.ok(await third.inside());

  const spare = new Browser(t, { ip: '198.51.100.5' });
  await ok(spare.login(login));
  await ok(spare.post('/signin/second', { way: 'backup', code: codes![3].toUpperCase().replace('-', ' ') }));
  assert.ok(await spare.inside());
  const again = new Browser(t, { ip: '198.51.100.6' });
  await ok(again.login(login));
  await fails(again.post('/signin/second', { way: 'backup', code: codes![3] }), 400);
  assert.equal((await ok(spare.get('/signin/mine'))).backup, 9);
  const notes = (await t.sql`select text from notifications where user_id = ${id}`).map((n) => n.text).join('\n');
  assert.match(notes, /добавлен новый способ/);
  assert.match(notes, /запасной код, осталось 9/);
  assert.match(notes, /Вход с нового устройства: Chrome, Windows, адрес 198\.51\.100\.3|198\.51\.100\.2/);
});

test('SMS: телефон подтверждён кодом, вход, чужой, просроченный и повторный код', async () => {
  const { id, login, b } = await person({ ip: '198.51.100.20' });
  const phone = '+12015551234';
  const last = () => /код для входа: (\d{6})/i.exec(decodeURIComponent(got.at(-1)!.body))![1];
  await fails(b.post('/signin/ways/code', { kind: 'sms' }), 400);
  await fails(b.post('/signin/contacts', { kind: 'phone', value: '8 701 555 12 34' }), 400);
  await ok(b.post('/signin/contacts', { kind: 'phone', value: '+1 (201) 555-12-34' }));
  assert.equal(got.at(-1)!.body, `key=${encodeURIComponent(SECRET)}&to=${encodeURIComponent(phone)}&text=${encodeURIComponent(`Код для входа: ${last()}`)}`);
  await fails(b.post('/signin/contacts/confirm', { kind: 'phone', code: wrongFor(last()) }), 400);
  await ok(b.post('/signin/contacts/confirm', { kind: 'phone', code: last() }));
  assert.equal((await ok(b.post('/signin/ways/code', { kind: 'sms' }))).codes.length, 10);
  assert.ok(await b.inside());

  const enter = async (ip: string) => {
    const x = new Browser(t, { ip });
    const { second } = await ok(x.login(login));
    assert.deepEqual(second.ways, [{ kind: 'sms', to: '+1•••••34' }]);
    assert.deepEqual(await ok(x.post('/signin/second/send', { way: 'sms' })), { ok: true, to: '+1•••••34' });
    return { x, code: last() };
  };
  const one = await enter('198.51.100.21');
  const two = await enter('198.51.100.22');
  if (one.code !== two.code) await fails(two.x.post('/signin/second', { way: 'sms', code: one.code }), 400);
  await ok(one.x.post('/signin/second', { way: 'sms', code: one.code }));
  assert.ok(await one.x.inside());
  await fails(one.x.post('/signin/second', { way: 'sms', code: one.code }), 409, 'start_over');
  await t.sql`update signin_codes set expires_at = now() - interval '1 second' where scope like 'second:%'`;
  await fails(two.x.post('/signin/second', { way: 'sms', code: two.code }), 400);

  // Пять ошибок гасят код, даже если шестой раз он верный.
  const three = await enter('198.51.100.23');
  for (let i = 0; i < 5; i++) await fails(three.x.post('/signin/second', { way: 'sms', code: wrongFor(three.code) }), 400);
  await fails(three.x.post('/signin/second', { way: 'sms', code: three.code }), 400);
  const [warned] = await t.sql`select count(*) as n from notifications where user_id = ${id} and text like 'Кто-то вводит ваш верный пароль%'`;
  assert.equal(warned.n, 1);

  // Сервис ответил кодом 200, но внутри ошибка.
  answer = { status: 200, text: `{"error":"нет денег","key":"${SECRET}"}` };
  const four = new Browser(t, { ip: '198.51.100.24' });
  await ok(four.login(login));
  await fails(four.post('/signin/second/send', { way: 'sms' }), 502, 'send');
  const tried = await ok(t.admin.post('/settings/signin/sms', { phone, service: (await ok(t.admin.get('/settings/signin'))).settings.sms }));
  assert.deepEqual([tried.ok, tried.status, tried.answer.includes(SECRET)], [false, 200, false]);
  answer = { status: 200, text: '{"id":1}' };
  assert.equal((await t.admin.post('/secrets/delete', { name: 'sms' })).status, 409, 'секрет, которым пользуется вход, удалить нельзя');
});

test('почта и Телеграм подключаются своими отправителями; без адреса способ не предлагают', async () => {
  const { id, login, b } = await person({ ip: '198.51.100.30' });
  const kinds = async () => (await ok(b.get('/signin/mine'))).offers.map((o: any) => o.kind);
  assert.deepEqual(await kinds(), ['app', 'key', 'sms', 'email']);
  linked = id;
  assert.deepEqual(await kinds(), ['app', 'key', 'sms', 'email', 'telegram']);
  await confirmContact(b, 'email', 'worker@example.com');
  await ok(b.post('/signin/ways/code', { kind: 'email' }));
  await ok(b.post('/signin/ways/code', { kind: 'telegram' }));
  for (const [way, address, to] of [['email', 'worker@example.com', 'w•••@example.com'], ['telegram', '777000', null]] as const) {
    const x = new Browser(t, { ip: '198.51.100.31' });
    const { second } = await ok(x.login(login));
    assert.deepEqual(second.ways.find((w: any) => w.kind === way), { kind: way, to });
    await ok(x.post('/signin/second/send', { way }));
    await ok(x.post('/signin/second', { way, code: await codeFor(address) }));
    assert.ok(await x.inside(), way);
  }
  // Без подтверждённого адреса исчезает и способ.
  const mail = (await ok(b.send('DELETE', '/signin/contacts/email'))) && (await ok(b.get('/signin/mine')));
  assert.deepEqual([mail.ways.map((w: any) => w.kind), mail.contacts], [['telegram'], []]);
});

test('ключ входа: второй шаг и вход без пароля; чужой адрес, старый счётчик и повтор не проходят', async () => {
  const { login, b } = await person({ ip: '198.51.100.40' });
  const bad = new SoftKey();
  await fails(b.post('/signin/ways/key', { key: bad.create(await ok(b.post('/signin/ways/key/ask')), 'https://evil.example') }), 400);
  const key = await addKey(b);
  await fails(b.post('/signin/ways/key', { key: key.create({ user: { id: '' }, rp: { id: 'localhost' }, challenge: 'придуманное' }) }), 400);

  const x = new Browser(t, { ip: '198.51.100.41' });
  await ok(x.login(login));
  const ask = () => ok(x.post('/signin/second/key'));
  const options = await ask();
  assert.equal(options.allowCredentials[0].id, key.id.toString('base64url'));
  await fails(x.post('/signin/second', { way: 'key', key: key.sign(options, { origin: 'https://evil.example' }) }), 400);
  await fails(x.post('/signin/second', { way: 'key', key: new SoftKey().sign(await ask()) }), 400);
  await ok(x.post('/signin/second', { way: 'key', key: key.sign(await ask(), { verified: false, counter: 6 }) }));
  assert.ok(await x.inside());

  // Без пароля.
  assert.equal((await ok(new Browser(t).get('/signin/options'))).keyLogin, true);
  const y = new Browser(t, { ip: '198.51.100.42' });
  const first = await ok(y.post('/signin/key/ask'));
  assert.deepEqual([first.userVerification, first.allowCredentials ?? []], ['required', []]);
  await fails(y.post('/signin/key', { key: key.sign(first, { verified: false }) }), 401);
  await fails(y.post('/signin/key', { key: key.sign(await ok(y.post('/signin/key/ask')), { counter: 3 }) }), 401);
  assert.equal(await y.inside(), false);
  key.counter = 10;
  const signed = key.sign(await ok(y.post('/signin/key/ask')));
  await ok(y.post('/signin/key', { key: signed }));
  assert.ok(await y.inside());
  const thief = new Browser(t, { ip: '198.51.100.43' });
  thief.jar = new Map(y.jar);
  thief.jar.delete('crm_session');
  await fails(thief.post('/signin/key', { key: signed }), 409, 'start_over');
  await setup(t.admin, { keyLogin: false });
  await fails(new Browser(t).post('/signin/key/ask'), 403);
  await setup(t.admin, { keyLogin: true });
});

test('восстановление: ответ не выдаёт, есть ли сотрудник, а второй шаг остаётся нужен', async () => {
  const { login, b } = await person({ ip: '198.51.100.50' });
  const mail = 'owner@example.com';
  await fails(b.post('/signin/recover', { login, way: 'email' }), 403);
  await setup(t.admin, { recovery: ['email', 'sms'] });
  await confirmContact(b, 'email', mail);
  // Отправка стоит, а ответ уже пришёл: по времени тоже ничего не понять.
  let release = () => {};
  const gate = new Promise<void>((done) => (release = done));
  fakeSender('email', 'email', { before: () => gate });
  const x = new Browser(t, { ip: '198.51.100.51' });
  const real = await x.post('/signin/recover', { login, way: 'email' });
  const fake = await new Browser(t, { ip: '198.51.100.52' }).post('/signin/recover', { login: 'net.takogo', way: 'email' });
  assert.deepEqual(real, fake);
  release();
  fakeSender('email', 'email');
  const code = await codeFor(mail);
  const ghost = new Browser(t, { ip: '198.51.100.53' });
  await ok(ghost.post('/signin/recover', { login: 'net.takogo', way: 'email' }));
  assert.deepEqual(await ghost.post('/signin/recover/check', { code: wrongFor(code) }), await x.post('/signin/recover/check', { code: wrongFor(code) }));
  await fails(ghost.post('/signin/recover/check', { code }), 400);
  await fails(x.post('/signin/recover/password', { next: 'совсем-новый-пароль' }), 409, 'start_over');
  assert.deepEqual(await ok(x.post('/signin/recover/check', { code })), { ok: true });
  await fails(x.post('/signin/recover/password', { next: 'мало' }), 400);
  await ok(x.post('/signin/recover/password', { next: 'совсем-новый-пароль' }));
  assert.equal(await b.inside(), false, 'прежние сеансы закрыты');
  await fails(b.login(login), 401);
  assert.deepEqual(await ok(b.login(login, 'совсем-новый-пароль')), { ok: true });

  // Второй шаг настроен на ту же почту: одной почты для входа мало.
  await ok(b.post('/signin/ways/code', { kind: 'email' }));
  await t.sql`delete from signin_backups where user_id = (select id from users where login = ${login})`;
  const y = new Browser(t, { ip: '198.51.100.54' });
  await ok(y.post('/signin/recover', { login, way: 'email' }));
  await fails(y.post('/signin/recover/check', { code: await codeFor(mail) }), 403);
  // Есть приложение: восстановить можно, но с ним.
  const { secret } = await addApp(b);
  const z = new Browser(t, { ip: '198.51.100.55' });
  await ok(z.post('/signin/recover', { login, way: 'email' }));
  const { second } = await ok(z.post('/signin/recover/check', { code: await codeFor(mail) }));
  assert.deepEqual(second.ways.map((w: any) => w.kind), ['app']);
  await fails(z.post('/signin/recover/password', { next: 'ещё-один-пароль-7' }), 409);
  await ok(z.post('/signin/second', { way: 'app', code: appCode(secret) }));
  assert.equal(z.jar.has('crm_session'), false);
  await ok(z.post('/signin/recover/password', { next: 'ещё-один-пароль-7' }));

  // Администратору без второго шага код не приходит, хотя ответ тот же.
  const boss = await person({ roles: ['admin'], ip: '198.51.100.56' });
  await confirmContact(boss.b, 'email', 'boss@example.com');
  const before = sent.length;
  assert.deepEqual(await ok(new Browser(t, { ip: '198.51.100.57' }).post('/signin/recover', { login: boss.login, way: 'email' })), { ok: true });
  await codesIdle();
  assert.equal(sent.length, before);
});

test('запомненное устройство, список устройств и «Выйти везде, кроме этого»', async () => {
  const { login, b } = await person({ ip: '198.51.100.60' });
  const { secret, codes } = await addApp(b);
  const phone = new Browser(t, { ip: '198.51.100.61', agent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0) Version/19.0 Safari/604.1' });
  await ok(phone.login(login));
  await ok(phone.post('/signin/second', { way: 'app', code: appCode(secret), remember: true }));
  await ok(phone.post('/logout'));
  assert.equal(await phone.inside(), false);
  assert.deepEqual(await ok(phone.login(login)), { ok: true }, 'второй раз второй шаг не спрашиваем');
  // Ещё один сеанс открыл сам стенд, у него нет имени браузера.
  // Скопированная метка устройства после следующего входа хозяина уже ничего не значит.
  const copy = new Browser(t, { ip: '198.51.100.64' });
  copy.jar.set('crm_device', phone.jar.get('crm_device')!);
  await ok(phone.post('/logout'));
  assert.deepEqual(await ok(phone.login(login)), { ok: true });
  assert.equal((await ok(copy.login(login))).ok, false);
  const list = (await ok(b.get('/signin/devices'))).filter((d: any) => d.name !== 'Неизвестное устройство');
  assert.deepEqual(list.map((d: any) => [d.name, d.current, d.trusted]).sort(), [['Chrome, Windows', true, false], ['Safari, iPhone', false, true]]);
  const third = new Browser(t, { ip: '198.51.100.62' });
  await ok(third.login(login));
  await ok(third.post('/signin/second', { way: 'backup', code: codes![0] }));
  await ok(third.post('/signin/devices/drop', { sessionId: list.find((d: any) => d.trusted).sessionId }));
  assert.equal(await phone.inside(), false);
  assert.equal((await ok(phone.login(login))).ok, false, 'вместе с сеансом забыто и доверие');
  await ok(b.post('/signin/devices/others'));
  assert.deepEqual([await b.inside(), await third.inside()], [true, false]);
  // Чужой сеанс закрыть нельзя.
  const stranger = await person({ ip: '198.51.100.63' });
  await fails(stranger.b.post('/signin/devices/drop', { sessionId: (await ok(b.get('/signin/devices')))[0].sessionId }), 404);
  assert.ok(await b.inside());
  // Меньше дней доверия: действует сразу и для уже запомненных.
  await fails(phone.post('/signin/second', { way: 'backup', code: codes![1] }), 409, 'start_over');
  await ok(phone.login(login));
  await ok(phone.post('/signin/second', { way: 'backup', code: codes![1], remember: true }));
  await ok(phone.post('/logout'));
  await setup(t.admin, { rememberDays: 0 });
  assert.equal((await ok(phone.login(login))).ok, false);
  await setup(t.admin, { rememberDays: 30 });
});

test('коды и секреты не остаются ни в базе, ни в журнале, ни в ответах', async () => {
  const { id, login, b } = await person({ ip: '198.51.100.70' });
  const { secret, codes } = await addApp(b);
  await confirmContact(b, 'email', 'clean@example.com');
  await ok(b.post('/signin/ways/code', { kind: 'email' }));
  const x = new Browser(t, { ip: '198.51.100.71' });
  await ok(x.login(login));
  await ok(x.post('/signin/second/send', { way: 'email' }));
  const code = await codeFor('clean@example.com');
  const tables = (await t.sql<{ name: string }[]>`select table_name as name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`).map((x) => x.name);
  for (const table of tables) {
    const text = (await t.sql`select x::text as line from ${t.sql(table)} x`).map((r) => r.line).join('\n');
    for (const [what, value] of [['код', `"${code}"`], ['код', `: ${code}`], ['секрет приложения', secret], ['запасной код', codes![0]], ['пароль', PASSWORD], ['сеанс', b.jar.get('crm_session')!], ['секрет SMS', SECRET]]) assert.ok(!text.includes(value), `${what} лежит в таблице ${table}`);
  }
  const answers = JSON.stringify([await ok(b.get('/signin/mine')), await ok(b.get('/signin/devices')), await ok(t.admin.get(`/users/${id}/signin`)), await ok(t.admin.get('/settings/signin')), await ok(t.admin.get('/audit?limit=200')), await ok(t.admin.post('/config/export', {}))]);
  for (const value of [secret, codes![0], SECRET, code]) assert.ok(!answers.includes(value));
  assert.equal(inbox.get('clean@example.com'), code);
});

test('заготовки SMS: значения кодируются, пара для Basic собирается сама', () => {
  const twilio = buildSms({ ...SMS_PRESETS.find((p) => p.id === 'twilio')!.service, secret: 'x' }, '+15558675310', '042042', 'SKabc:тайна');
  assert.equal(twilio.headers.find((h) => h.name === 'Authorization')!.value, `Basic ${Buffer.from('SKabc:тайна').toString('base64')}`);
  assert.equal(twilio.body, `To=%2B15558675310&From=%2B10000000000&Body=${encodeURIComponent('Код для входа: 042042')}`);
  const vonage = buildSms({ ...SMS_PRESETS.find((p) => p.id === 'vonage')!.service, secret: 'x' }, '+15558675310', '042042', 'abc:тайна');
  assert.deepEqual(JSON.parse(vonage.body), { channel: 'sms', message_type: 'text', from: 'CRM', to: '15558675310', text: 'Код для входа: 042042' });
  assert.equal(vonage.headers.find((h) => h.name === 'Authorization')!.value, `Basic ${Buffer.from('abc:тайна').toString('base64')}`);
  const infobip = buildSms({ ...SMS_PRESETS.find((p) => p.id === 'infobip')!.service, secret: 'x' }, '+15558675310', '042042', 'ключ');
  assert.deepEqual(JSON.parse(infobip.body), { messages: [{ sender: 'CRM', destinations: [{ to: '15558675310' }], content: { text: 'Код для входа: 042042' } }] });
  assert.equal(infobip.headers.find((h) => h.name === 'Authorization')!.value, 'App ключ');
  const json = buildSms({ url: 'https://x.example/{{number}}', method: 'POST', headers: [], body: '{"to":"{{phone}}","text":"{{code}}","key":"{{secret}}"}', secret: 'x', wrong: '' }, '+12015551234', '000111', 'a"b&c');
  assert.deepEqual([json.url, JSON.parse(json.body)], ['https://x.example/12015551234', { to: '+12015551234', text: '000111', key: 'a"b&c' }]);
  assert.equal(deviceName('Mozilla/5.0 (Linux; Android 15) Chrome/140 Mobile Safari/537.36'), 'Chrome, Android');
  assert.ok(config.publicUrl.startsWith('http://localhost'));
});
