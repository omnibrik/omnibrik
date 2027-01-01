import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { addDays } from '@crm/shared/report';
import { ourToday } from '@crm/shared/zone';
import Fastify from 'fastify';
import { trusted } from '../src/config.ts';
import { testApp, type Client, type TestApp } from './helpers.ts';
import { hoursOpen, NO_RULE, type RoleRule, type SigninSettings } from '@crm/shared/signin';
import { netOf } from '../src/modules/auth/attempts.ts';
import { addApp, addKey, appCode, Browser, codeFor, confirmContact, fails, fakeSender, loginOf, ok, PASSWORD, setup, wrongFor } from './signin-kit.ts';

let t: TestApp;
const role: Record<string, string> = {};
before(async () => {
  t = await testApp();
  for (const r of ['admin', 'junior', 'lead', 'hr', 'sales']) role[r] = await t.id('roles', r);
  await setup(t.admin, { ways: ['app', 'key'] });
  // Администратор стенда второй шаг уже прошёл: иначе правило для его роли закрыло бы вход ему самому.
  await t.sql`update sessions set second_at = now()`;
});
after(() => t.close());

let ip = 0;
const place = () => `203.0.113.${++ip}`;
async function person(roles = ['junior'], from = place()) {
  const c = await t.user({ roles });
  const login = await loginOf(t, c.id);
  const b = new Browser(t, { ip: from });
  await ok(b.login(login));
  return { id: c.id, login, b, c };
}
const rule = (o: Partial<RoleRule>): RoleRule => ({ ...NO_RULE, ...o });
const rules = (r: Record<string, RoleRule>) => setup(t.admin, { rules: r });
/** Время сеанса двигаем назад, а не ждём. */
const age = (id: string, minutes: number) => t.sql`update sessions set proved_at = now() - make_interval(mins => ${minutes}) where user_id = ${id}`;

/** Все маршруты системы: по дереву, которое печатает сам сервер. */
function routes(): { method: string; url: string }[] {
  const out: { method: string; url: string }[] = [];
  const path: string[] = [];
  for (const line of t.app.printRoutes({ commonPrefix: false }).split('\n')) {
    const m = /^([│\s]*)[├└]── (.*?)(?: \(([A-Z, ]+)\))?$/.exec(line);
    if (!m) continue;
    const depth = m[1].length / 4;
    path.length = depth;
    path[depth] = m[2];
    const url = path.join('');
    for (const method of (m[3] ?? '').split(', ').filter((x) => x && x !== 'HEAD' && x !== 'OPTIONS')) if (url.startsWith('/api/')) out.push({ method, url: url.slice(4).replace(/:\w+/g, '00000000-0000-4000-8000-000000000000').replace('*', 'x') });
  }
  return out;
}

test('без второго шага не открывается ни один маршрут', async () => {
  const all = routes();
  assert.ok(all.length > 200, `маршрутов: ${all.length}`);
  const nobody = new Browser(t, { ip: place() });
  const closed: typeof all = [];
  for (const r of all) {
    const x = await nobody.send(r.method as 'GET', r.url, r.method === 'GET' ? undefined : {});
    if (x.status === 401 && x.body?.error?.code === 'login') closed.push(r);
    // Без входа открыты только вход, вид системы, ссылки для людей снаружи и доступ по ключу.
    else assert.match(r.url, /^\/(health$|system\/probe$|login$|signin\/(options|key|second|recover|cancel)|brand|x\/|start\/|hook\/|answer\/|v1\/|oauth\/|calendar\/|connections\/client\.json$|mail\/unsubscribe\/|agree\/|telegram\/hook\/|(whatsapp|instagram)\/hook$|instagram\/file\/|portal\/|site\/|modules\/(hook|answer)\/|modules\/(ask|page|crm-page\.js)$|x$)/, `${r.method} ${r.url}: ${x.status}`);
  }
  assert.ok(closed.length > 180);
  const except = (...names: string[]) => closed.filter((r) => !names.some((n) => `${r.method} ${r.url}`.startsWith(n)));

  // Пароль верный, второй шаг ещё впереди: сеанса нет вообще.
  const { login, b } = await person();
  await addApp(b);
  const half = new Browser(t, { ip: place() });
  assert.equal((await ok(half.login(login))).ok, false);
  for (const r of closed) await fails(half.send(r.method as 'GET', r.url, r.method === 'GET' ? undefined : {}), 401, 'login');

  // Сеанс открыли раньше, чем настроили второй шаг: ему открыт только этот шаг.
  await t.sql`update sessions set second_at = null where user_id = (select id from users where login = ${login})`;
  for (const r of except('POST /logout', 'POST /signin/prove')) await fails(b.send(r.method as 'GET', r.url, r.method === 'GET' ? undefined : {}), 403, 'second_step');

  // Роль стала обязательной посреди сеанса: открыта только настройка.
  const late = await person(['sales']);
  assert.ok(await late.b.inside());
  await rules({ [role.sales]: rule({ second: true }) });
  for (const r of except('POST /logout', 'POST /signin/prove', 'GET /signin/mine', 'POST /signin/ways/', 'POST /signin/contacts')) await fails(late.b.send(r.method as 'GET', r.url, r.method === 'GET' ? undefined : {}), 403, 'second_setup');
  const old = late.b.jar.get('crm_session');
  await addApp(late.b);
  assert.ok(await late.b.inside(), 'настроил и работает дальше');
  assert.notEqual(late.b.jar.get('crm_session'), old, 'у сеанса новый номер');
  const stale = new Browser(t, { ip: late.b.ip });
  stale.jar.set('crm_session', old!);
  assert.equal(await stale.inside(), false);
  await rules({});
});

test('у роли есть время на настройку, а новый сотрудник сначала меняет временный пароль', async () => {
  const { id, b } = await person(['sales']);
  const tomorrow = addDays(ourToday(), 2);
  await rules({ [role.sales]: rule({ second: true, since: tomorrow }) });
  assert.ok(await b.inside());
  assert.equal((await ok(b.get('/me'))).secondSince, tomorrow);
  const [note] = await t.sql`select text, link from notifications where user_id = ${id} order by created_at desc limit 1`;
  assert.match(note.text, /^С \d\d\.\d\d\.\d{4} для входа понадобится второй шаг/);
  assert.equal(note.link, '/me/security');
  await rules({ [role.sales]: rule({ second: true }) });

  const made = await ok(t.admin.post('/users', { name: 'Новый Продавец', roleIds: [role.sales] }));
  const fresh = new Browser(t, { ip: place() });
  await ok(fresh.login(made.login, made.password));
  await fails(fresh.get('/signin/mine'), 403, 'change_password');
  const token = fresh.jar.get('crm_session');
  await ok(fresh.post('/me/password', { current: made.password, next: 'свой-надёжный-пароль' }));
  assert.notEqual(fresh.jar.get('crm_session'), token);
  await fails(fresh.get('/directory'), 403, 'second_setup');
  await addApp(fresh);
  assert.ok(await fresh.inside());
  await rules({});
});

test('перебор останавливается, но чужие ошибки не закрывают вход хозяину', async () => {
  const { login, b } = await person();
  const thief = new Browser(t, { ip: place() });
  // Запросы пачкой не проскакивают мимо счёта: проверенных паролей всё равно не больше пяти.
  const results = await Promise.all(Array.from({ length: 12 }, () => thief.login(login, 'неверный пароль')));
  for (let i = 0; i < 6; i++) results.push(await thief.login(login, 'неверный пароль'));
  assert.equal(results.filter((r) => r.status === 401).length, 5);
  await fails(thief.login(login), 429, 'wait');
  // Хозяин и со своего устройства, и с нового входит как обычно.
  await ok(new Browser(t, { ip: place() }).login(login));
  // Подбирают с сотни адресов сразу: незнакомым устройствам закрыто, своему нет.
  await t.sql`insert into login_attempts (login, ip, ok) select ${login}, 'сеть ' || n, false from generate_series(1, 120) n`;
  await fails(new Browser(t, { ip: place() }).login(login), 429, 'wait');
  // Кто уже вошёл, меняет пароль и подтверждает себя, сколько бы посторонние ни ошибались, даже с его адреса и без метки устройства.
  await t.sql`insert into login_attempts (login, ip, ok) select ${login}, ${b.ip}, false from generate_series(1, 10)`;
  const device = b.jar.get('crm_device')!;
  b.jar.delete('crm_device');
  await ok(b.post('/signin/prove', { password: PASSWORD }));
  await fails(b.post('/me/password', { current: 'неверный пароль', next: 'другой-надёжный-пароль' }), 400);
  await ok(b.post('/me/password', { current: PASSWORD, next: 'другой-надёжный-пароль' }));
  // А подобрать пароль из открытого сеанса нельзя.
  const inside: number[] = [];
  for (let i = 0; i < 7; i++) inside.push((await b.post('/me/password', { current: `мимо ${i}`, next: 'ещё-один-надёжный-пароль' })).status);
  assert.deepEqual(inside, [400, 400, 400, 400, 400, 429, 429]);
  b.jar.set('crm_device', device);
  await ok(b.post('/logout'));
  await ok(b.login(login, 'другой-надёжный-пароль'));

  // Второй шаг: пароль известен чужому, код он подобрать не успевает.
  const two = await person();
  const { secret } = await addApp(two.b);
  const guess = new Browser(t, { ip: place() });
  const statuses: number[] = [];
  for (let i = 0; i < 14; i++) {
    await ok(guess.login(two.login));
    statuses.push((await guess.post('/signin/second', { way: 'app', code: wrongFor(appCode(secret, 40)) })).status);
  }
  assert.deepEqual(statuses, [...Array(10).fill(400), ...Array(4).fill(429)], 'новый вход не даёт новых попыток');
  await fails(guess.post('/signin/second', { way: 'app', code: appCode(secret) }), 429);
  await ok(two.b.post('/logout'));
  assert.equal((await ok(two.b.login(two.login))).ok, false);
  await ok(two.b.post('/signin/second', { way: 'app', code: appCode(secret) }));
  assert.deepEqual(['2001:db8:1:2:3::1', '2001:db8:1:2:ffff::9', '::ffff:10.0.0.7', '10.0.0.7'].map(netOf), ['2001:db8:1:2::/64', '2001:db8:1:2::/64', '10.0.0.7', '10.0.0.7']);
});

test('заблокированный не входит ни одним способом, даже с середины входа', async () => {
  await setup(t.admin, { keyLogin: true, recovery: ['email'] });
  fakeSender('email', 'email');
  const { id, login, b } = await person();
  const { secret } = await addApp(b);
  const key = await addKey(b);
  await confirmContact(b, 'email', 'gone@example.com');
  const trusted = new Browser(t, { ip: place() });
  await ok(trusted.login(login));
  await ok(trusted.post('/signin/second', { way: 'app', code: appCode(secret), remember: true }));
  const half = new Browser(t, { ip: place() });
  await ok(half.login(login));
  const byKey = new Browser(t, { ip: place() });
  const options = await ok(byKey.post('/signin/key/ask'));
  const lost = new Browser(t, { ip: place() });
  await ok(lost.post('/signin/recover', { login, way: 'email' }));
  const code = await codeFor('gone@example.com');

  await ok(t.admin.post(`/users/${id}/block`));
  assert.deepEqual([await b.inside(), await trusted.inside()], [false, false]);
  await fails(trusted.login(login), 403, 'blocked');
  await fails(half.post('/signin/second', { way: 'app', code: appCode(secret, 1) }), 409);
  await fails(byKey.post('/signin/key', { key: key.sign(options) }), 403, 'blocked');
  await fails(lost.post('/signin/recover/check', { code }), 409);
  const late = new Browser(t, { ip: place() });
  await ok(late.post('/signin/recover', { login, way: 'email' }));
  await fails(late.post('/signin/recover/check', { code }), 400);
  assert.equal((await t.sql`select count(*) as n from sessions where user_id = ${id}`)[0].n, 0);
  // Агент работает только по ключу доступа: ни пароль, ни восстановление ему не нужны.
  const agent = await ok(t.admin.post('/keys/agents', { name: 'Помощник', roleIds: [role.junior] }));
  await fails(new Browser(t, { ip: place() }).login(await loginOf(t, agent.id), '!'), 401);
});

test('администратор не может запереть систему', async () => {
  const wait = (patch: Partial<SigninSettings>, status = 400) => fails(t.admin.put('/settings/signin', patch), status);
  await wait({ ways: [], rules: { [role.admin]: rule({ second: true }) } });
  await setup(t.admin, { rules: { [role.junior]: rule({ second: true }) } });
  await wait({ ways: [] });
  // Телеграм ещё не подключён, значит, это не способ.
  await wait({ ways: ['telegram'] });
  fakeSender('email', 'email');
  await setup(t.admin, { ways: ['email'] });
  const r = await wait({ rules: { [role.admin]: rule({ second: true }) } });
  assert.match(r.body.error.message, /не зависит от чужих сервисов/);
  assert.deepEqual((await ok(t.admin.get('/settings/signin'))).settings.rules, { [role.junior]: rule({ second: true }) }, 'отказ ничего не сохраняет');
  await setup(t.admin, { ways: ['app', 'key'], rules: {} });

  // Право на настройки есть, а роль администратора чужая.
  await ok(t.admin.put('/grants', { roleId: role.lead, object: 'cap', objectId: 'settings', rights: true }));
  const lead = await person(['lead']);
  await ok(lead.b.send('PUT', '/settings/signin', { idleMinutes: 600 }));
  await fails(lead.b.send('PUT', '/settings/signin', { rules: { [role.admin]: rule({ ips: ['10.0.0.1'] }) } }), 403);
  const boss = await person(['admin']);
  await addApp(boss.b);
  await fails(lead.b.send('PUT', '/settings/signin', { ways: ['key'] }), 403);
  await fails((await person()).b.get('/settings/signin'), 403);

  // Последний способ нельзя убрать, пока он обязателен.
  await setup(t.admin, { rules: { [role.admin]: rule({ second: true }), [role.junior]: rule({ second: true }) } });
  const { ways } = await ok(boss.b.get('/signin/mine'));
  await fails(boss.b.send('DELETE', `/signin/ways/${ways[0].id}`), 409);
  await addKey(boss.b);
  // Два последних способа не исчезнут и двумя запросами сразу.
  const both = (await ok(boss.b.get('/signin/mine'))).ways.map((w: any) => boss.b.send('DELETE', `/signin/ways/${w.id}`));
  assert.deepEqual((await Promise.all(both)).map((x: any) => x.status).sort(), [200, 409]);
  await setup(t.admin, { rules: {} });
  await t.sql`update users set status = 'dismissed' where id = ${boss.id}`;
});

test('важное просит войти ещё раз через десять минут, и номер сеанса меняется', async () => {
  const { id, login, b } = await person();
  const { secret } = await addApp(b);
  await age(id, 11);
  assert.ok(await b.inside());
  for (const [method, url, body] of [['POST', '/signin/ways/app', {}], ['POST', '/signin/ways/key/ask', {}], ['POST', '/signin/backup', {}], ['POST', '/signin/contacts', { kind: 'email', value: 'a@example.com' }], ['POST', '/me/password', { current: PASSWORD, next: 'другой-пароль-123' }]] as const) {
    await fails(b.send(method, url, body), 403, 'prove');
  }
  const admin = await person(['admin']);
  await age(admin.id, 11);
  for (const [method, url] of [['POST', '/keys'], ['POST', '/keys/agents'], ['PUT', '/settings/signin'], ['POST', `/users/${id}/signin/reset`]] as const) await fails(admin.b.send(method, url, {}), 403, 'prove');
  const doc = { doc: { version: 1, parts: { signin: { idleMinutes: 300 } } } };
  await fails(admin.b.post('/config/apply', { ...doc, stamp: (await ok(admin.b.post('/config/plan', doc))).stamp }), 403, 'prove');

  const before = b.jar.get('crm_session')!;
  await fails(b.post('/signin/prove', { password: 'неверный' }), 400);
  assert.equal((await ok(b.post('/signin/prove', { password: PASSWORD }))).ok, false, 'одного пароля мало: второй шаг тоже нужен');
  await fails(b.post('/signin/ways/app'), 403, 'prove');
  await ok(b.post('/signin/second', { way: 'app', code: appCode(secret) }));
  assert.notEqual(b.jar.get('crm_session'), before);
  await ok(b.post('/signin/ways/app'));
  // Чужим начатым подтверждением свой сеанс не поднять.
  await age(id, 11);
  const other = await person();
  await ok(other.b.post('/signin/prove', { password: PASSWORD }));
  const x = new Browser(t, { ip: place() });
  assert.equal((await ok(x.login(login))).ok, false);
  b.jar.set('crm_signin', x.jar.get('crm_signin')!);
  await fails(b.post('/signin/ways/app'), 403, 'prove');
  await fails(b.send('POST', '/signin/second', { way: 'app', code: '1' }, { 'x-crm': '' }), 403, 'forbidden');
});

test('сброс второго шага: не выше своих прав, с журналом и уведомлением', async () => {
  const hr = await person(['hr']);
  const lead = await person(['lead']);
  await addApp(lead.b);
  assert.deepEqual(await ok(hr.b.get(`/users/${lead.id}/signin`)), { ways: ['app'], mayReset: false });
  await fails(hr.b.post(`/users/${lead.id}/signin/reset`), 403);
  await fails(lead.b.post(`/users/${hr.id}/signin/reset`), 403);
  const boss = await person(['admin']);
  await fails(hr.b.post(`/users/${boss.id}/signin/reset`), 403);
  await fails(boss.b.post(`/users/${boss.id}/signin/reset`), 400);
  await t.sql`insert into roles (key, name) values ('intern', 'Стажёр')`;
  const intern = await person(['intern']);
  await addApp(intern.b);
  for (const [who, whom] of [[hr, intern], [boss, lead]] as const) {
    assert.equal((await ok(who.b.get(`/users/${whom.id}/signin`))).mayReset, true);
    await ok(who.b.post(`/users/${whom.id}/signin/reset`));
    assert.equal(await whom.b.inside(), false, 'с потерянного телефона тоже вышли');
    assert.deepEqual(await ok(whom.b.login(whom.login)), { ok: true });
    const [note] = await t.sql`select text from notifications where user_id = ${whom.id} order by created_at desc limit 1`;
    assert.match(note.text, /сбрасывает ваш второй шаг входа/);
    const [entry] = await t.sql`select user_id, data from audit_log where action = 'reset_second' and entity_id = ${whom.id}`;
    assert.deepEqual([entry.user_id, entry.data], [who.id, null]);
  }
  await t.sql`update users set status = 'dismissed' where id = ${boss.id}`;
});

test('адрес клиента берётся со слов прокси, но подделать его нельзя', async () => {
  const seen = async (value?: string, from = '10.0.0.2') => {
    const app = Fastify({ trustProxy: trusted(value) });
    app.get('/', async (req) => req.ip);
    const r = await app.inject({ url: '/', remoteAddress: from, headers: { 'x-forwarded-for': '192.0.2.1, 203.0.113.9' } });
    await app.close();
    return r.body;
  };
  assert.equal(await seen(), '10.0.0.2');
  assert.equal(await seen('0'), '10.0.0.2');
  assert.equal(await seen('1'), '203.0.113.9');
  assert.equal(await seen('10.0.0.0/24'), '203.0.113.9');
  assert.equal(await seen('10.0.0.0/24', '198.51.100.7'), '198.51.100.7');
});

test('вход только из своих сетей и в свои часы; администратора это не касается', async () => {
  const office = '192.0.2.10';
  const { login, b } = await person(['junior'], office);
  await rules({ [role.junior]: rule({ ips: ['192.0.2.0/24'] }), [role.admin]: rule({ ips: ['192.0.2.0/24'] }) });
  assert.ok(await b.inside());
  b.ip = '198.51.100.200';
  await fails(b.get('/directory'), 403, 'outside');
  await fails(new Browser(t, { ip: '198.51.100.201' }).login(login), 403, 'outside');
  await fails(new Browser(t, { ip: '198.51.100.202' }).login(login, 'неверный'), 401);
  assert.equal((await t.admin.get('/me')).status, 200);
  b.ip = office;
  assert.ok(await b.inside());

  const { timezone } = await ok(t.admin.get('/settings/signin'));
  const local = new Date(new Date().toLocaleString('en-US', { timeZone: timezone }));
  const today = local.getDay() || 7;
  const all = { from: '00:00', to: '23:59' };
  await rules({ [role.junior]: rule({ hours: { days: [today], ...all } }), [role.admin]: rule({ hours: { days: [today === 7 ? 1 : today + 1], ...all } }) });
  if (local.getHours() * 60 + local.getMinutes() < 1439) assert.ok(await b.inside());
  await rules({ [role.junior]: rule({ hours: { days: [((today + 2) % 7) + 1], ...all } }) });
  await fails(b.get('/directory'), 403, 'outside');
  assert.equal((await t.admin.get('/me')).status, 200);
  await ok(b.post('/logout'));
  await fails(b.login(login), 403, 'outside');
  await rules({});
  // Ночная смена с 22:00 до 06:00: утро вторника относится к понедельнику.
  const night = { days: [1], from: '22:00', to: '06:00' };
  assert.deepEqual([[1, 1330], [2, 120], [1, 120], [2, 1330], [2, 360]].map(([d, m]) => hoursOpen(night, d, m)), [true, true, false, false, false]);
});

test('сеанс закрывается без действий, а забытая вкладка его не продлевает', async () => {
  await setup(t.admin, { idleMinutes: 60, sessionDays: 2 });
  const { id, b } = await person();
  const shift = (minutes: number) => t.sql`update sessions set seen_at = now() - make_interval(mins => ${minutes}) where user_id = ${id}`;
  const idle = async () => Number((await t.sql`select extract(epoch from now() - max(seen_at)) / 60 as m from sessions where user_id = ${id}`)[0].m);
  await shift(30);
  await ok(b.send('GET', '/me', undefined, { 'x-away': '1' }));
  assert.ok((await idle()) > 29);
  await ok(b.get('/me'));
  assert.ok((await idle()) < 1);
  await shift(61);
  await fails(b.get('/me'), 401, 'login');
  await shift(0);
  await t.sql`update sessions set created_at = now() - interval '3 days' where user_id = ${id}`;
  await fails(b.get('/me'), 401, 'login');
  await setup(t.admin, { idleMinutes: 720, sessionDays: 30 });
});

test('настройка входа переносится документом и не несёт с собой секретов', async () => {
  const other = await testApp({ empty: true });
  try {
    const exportAll = (c: Client) => ok(c.post('/config/export', {}));
    const apply = async (c: Client, doc: unknown) => ok(c.post('/config/apply', { doc, stamp: (await ok(c.post('/config/plan', { doc }))).stamp }));
    await ok(t.admin.post('/secrets', { name: 'sms', value: 'значение-секрета' }));
    await setup(t.admin, {
      ways: ['app', 'sms'], rememberDays: 14, recovery: ['sms'], rules: { [role.lead]: rule({ second: true, since: '2030-01-01', ips: ['10.0.0.0/8'], hours: { days: [1, 2], from: '08:00', to: '20:00' } }) },
      sms: { url: 'https://sms.example/send?token=q1w2e3r4t5y6u7i8o9p0', method: 'POST', headers: [{ name: 'Authorization', value: 'Bearer {{secret}}' }], body: '{"to":"{{phone}}","text":"{{code}}"}', secret: 'sms', wrong: '' },
    });
    const doc = await exportAll(t.admin);
    assert.deepEqual(Object.keys(doc.parts.signin.rules), ['roles.lead']);
    assert.ok(!JSON.stringify(doc).includes('q1w2e3r4t5y6u7i8o9p0'));
    const plan = await ok(other.admin.post('/config/plan', { doc }));
    assert.match(JSON.stringify(plan.problems), /Сервис SMS: в запросе был ключ доступа/);
    doc.parts.signin.sms.url = 'https://sms.example/send';
    await apply(other.admin, doc);
    assert.deepEqual((await exportAll(other.admin)).parts.signin, doc.parts.signin);
    assert.deepEqual((await ok(other.admin.post('/config/plan', { doc }))).changes, []);
    // На своей системе скрытое остаётся на месте, а откат возвращает прежнее.
    const own = await exportAll(t.admin);
    own.parts.signin.idleMinutes = 45;
    await apply(t.admin, { version: 1, parts: { signin: own.parts.signin } });
    const now = (await ok(t.admin.get('/settings/signin'))).settings;
    assert.deepEqual([now.idleMinutes, now.sms.url], [45, 'https://sms.example/send?token=q1w2e3r4t5y6u7i8o9p0']);
    const [last] = (await ok(t.admin.get('/config/history'))).items;
    const { stamp } = await ok(t.admin.post('/config/plan', { undo: last.id }));
    await ok(t.admin.post('/config/apply', { undo: last.id, stamp }));
    assert.equal((await ok(t.admin.get('/settings/signin'))).settings.idleMinutes, 720);
  } finally {
    await other.close();
  }
});
