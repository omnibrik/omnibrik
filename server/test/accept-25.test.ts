// Приёмка, пункт 25. Пароль сотрудника известен чужому человеку: он пробует все двери подряд. Потом телефон теряет сам сотрудник, и вход к нему возвращается каждым из обещанных путей.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { NO_RULE } from '@crm/shared/signin';
import { resetAdmin } from '../src/modules/system/reset.ts';
import { testApp, type TestApp } from './helpers.ts';
import { addApp, addKey, appCode, Browser, codeFor, confirmContact, fails, fakeSender, loginOf, ok, PASSWORD, setup, SoftKey } from './signin-kit.ts';

let t: TestApp;
let role: string;
let n = 0;
const place = () => new Browser(t, { ip: `203.0.113.${++n}` });
/** Есть ли у браузера хоть какой-то рабочий сеанс. */
const nothing = async (b: Browser, what: string) => {
  assert.equal(b.jar.has('crm_session') && (await b.get('/me')).status === 200, false, `${what}: сеанс открылся`);
  for (const url of ['/directory', '/tasks', '/notifications', '/signin/mine']) assert.ok((await b.get(url)).status >= 401, `${what}: ${url}`);
};
async function person(name: string, roles: string[]) {
  const c = await t.user({ roles, name });
  const login = await loginOf(t, c.id);
  const b = place();
  await ok(b.login(login));
  return { id: c.id, login, b };
}

before(async () => {
  t = await testApp();
  role = await t.id('roles', 'lead');
  fakeSender('email', 'email');
  await setup(t.admin, { ways: ['app', 'key', 'email'], keyLogin: true, recovery: ['email'], rules: { [role]: { ...NO_RULE, second: true } } });
});
after(() => t.close());

test('пароль известен чужому: ни одна дверь не открывается без второго шага', async () => {
  const anna = await person('Анна', ['lead']);
  const { secret } = await addApp(anna.b);
  await addKey(anna.b);
  await confirmContact(anna.b, 'email', 'anna@example.com');
  const thief = place();
  const half = await ok(thief.login(anna.login));
  assert.equal(half.ok, false);
  await nothing(thief, 'верный пароль');

  // Второй шаг: пустой, чужой, запасной наугад и способ, который у Анны не настроен.
  for (const body of [{}, { way: 'app' }, { way: 'app', code: '' }, { way: 'app', code: '000000' }, { way: 'backup', code: '' }, { way: 'backup', code: 'AAAA-BBBB' }, { way: 'email', code: '000000' }, { way: 'device' }, { way: 'none' }]) {
    const r = await thief.post('/signin/second', body);
    assert.ok(r.status >= 400, `${JSON.stringify(body)}: ${r.status}`);
  }
  await fails(thief.post('/signin/second', { way: 'key', key: new SoftKey().sign(await ok(thief.post('/signin/second/key'))) }), 400);
  await nothing(thief, 'подобранный второй шаг');
  // С половиной входа нельзя добавить свой способ, выписать новые запасные коды, сменить пароль и выдать ключ программе.
  for (const [method, url, body] of [['POST', '/signin/ways/app', {}], ['POST', '/signin/ways/key/ask', {}], ['POST', '/signin/ways/code', { kind: 'email' }], ['POST', '/signin/backup', {}], ['POST', '/signin/contacts', { kind: 'email', value: 'thief@example.com' }], ['POST', '/signin/prove', { password: PASSWORD }], ['POST', '/me/password', { current: PASSWORD, next: 'пароль-вора-2026' }], ['POST', '/keys', { name: 'x' }], ['POST', '/oauth/allow', {}], ['POST', '/copy/enter', { userId: null }]] as const) {
    assert.equal((await thief.send(method, url, body)).status, 401, `${method} ${url}`);
  }

  // Вор это коллега: у него свой вход и свой верный код, но к чужой половине входа они не подходят.
  const vor = await person('Вор', ['lead']);
  const own = await addApp(vor.b);
  await ok(vor.b.post('/logout'));
  await ok(vor.b.login(anna.login));
  await fails(vor.b.post('/signin/second', { way: 'app', code: appCode(own.secret) }), 400);
  await fails(vor.b.post('/signin/second', { way: 'backup', code: own.codes![0] }), 400);
  await nothing(vor.b, 'код другого сотрудника');

  // Восстановление пароля: почту Анны вор тоже читает. Почта это один шаг, второй всё равно нужен.
  const mail = place();
  await ok(mail.post('/signin/recover', { login: anna.login, way: 'email' }));
  const { second } = await ok(mail.post('/signin/recover/check', { code: await codeFor('anna@example.com') }));
  assert.ok(second.ways.length && !second.ways.some((w: { kind: string }) => w.kind === 'email'), 'той же почтой второй шаг не пройти');
  await fails(mail.post('/signin/recover/password', { next: 'пароль-вора-2026' }), 409);
  await nothing(mail, 'восстановление по почте');

  // Кадры сбросили пароль: временный пароль тоже не заменяет второй шаг.
  const { password } = await ok(t.admin.post(`/users/${anna.id}/password`));
  const temp = place();
  assert.equal((await ok(temp.login(anna.login, password))).ok, false);
  await nothing(temp, 'временный пароль');

  // Украли куки браузера, пока Анна не вошла: метка устройства сама по себе ничего не открывает.
  const copy = place();
  copy.jar.set('crm_device', anna.b.jar.get('crm_device') ?? '');
  assert.equal((await ok(copy.login(anna.login, password))).ok, false);
  await nothing(copy, 'метка чужого устройства');

  // А сама Анна с телефоном входит.
  await ok(temp.post('/signin/second', { way: 'app', code: appCode(secret) }));
  await ok(temp.post('/me/password', { current: password, next: 'свой-надёжный-ключ-47' }));
  assert.ok(await temp.inside());
});

test('телефон потерян: запасной код, второй способ, администратор и команда на сервере возвращают вход', async () => {
  // 1. Запасной код: один раз. С ним человек убирает потерянный телефон и ставит новый.
  const boris = await person('Борис', ['lead']);
  const lost = await addApp(boris.b);
  await ok(boris.b.post('/logout'));
  const b = place();
  await ok(b.login(boris.login));
  await ok(b.post('/signin/second', { way: 'backup', code: lost.codes![0] }));
  const fresh = await addApp(b);
  const { ways } = await ok(b.get('/signin/mine'));
  assert.equal(ways.length, 2);
  await ok(b.send('DELETE', `/signin/ways/${ways[0].id}`));
  await ok(b.post('/logout'));
  await ok(b.login(boris.login));
  await fails(b.post('/signin/second', { way: 'backup', code: lost.codes![0] }), 400);
  await fails(b.post('/signin/second', { way: 'app', code: appCode(lost.secret) }), 400);
  await ok(b.post('/signin/second', { way: 'app', code: appCode(fresh.secret) }));
  assert.ok(await b.inside());

  // 2. Запасных кодов нет, но есть второй способ: ключ.
  const vera = await person('Вера', ['lead']);
  await addApp(vera.b);
  const key = await addKey(vera.b);
  await t.sql`delete from signin_backups where user_id = ${vera.id}`;
  const v = place();
  await ok(v.login(vera.login));
  await ok(v.post('/signin/second', { way: 'key', key: key.sign(await ok(v.post('/signin/second/key'))) }));
  assert.ok(await v.inside());

  // 3. Нет ничего: второй шаг снимает администратор. Роль его требует, поэтому до настройки нового дальше не пускает.
  const gleb = await person('Глеб', ['lead']);
  await addApp(gleb.b);
  await t.sql`delete from signin_backups where user_id = ${gleb.id}`;
  await ok(t.admin.post(`/users/${gleb.id}/signin/reset`));
  assert.equal(await gleb.b.inside(), false, 'с потерянного телефона вышли');
  const g = place();
  assert.deepEqual(await ok(g.login(gleb.login)), { ok: true });
  await fails(g.get('/directory'), 403, 'second_setup');
  await addApp(g);
  assert.ok(await g.inside());

  // 4. Потерял единственный администратор: помогает только сам сервер.
  const { login, password } = await resetAdmin(t.sql);
  assert.equal(login, 'admin');
  const a = place();
  assert.deepEqual(await ok(a.login('admin', password)), { ok: true });
  await ok(a.post('/me/password', { current: password, next: 'новый-ключ-хозяина-9' }));
  assert.ok(await a.inside());
});
