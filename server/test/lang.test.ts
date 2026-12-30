import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import Fastify from 'fastify';
import { addWords, phrase, tr, trIn } from '@crm/shared/i18n';
import { count, plural } from '@crm/shared/plural';
import { notify } from '../src/core/events.ts';
import { keepLang, openLang } from '../src/core/lang.ts';
import { testApp, type TestApp } from './helpers.ts';

let t: TestApp;
before(async () => {
  t = await testApp();
  addWords('en', {
    'Неверный логин или пароль': 'Wrong login or password',
    'Напишите название': 'Enter a name',
    'Проверьте заполнение': 'Check the form',
    'Выдано {n} {n|строка|строки|строк}': '{n} {n|row|rows} issued',
    'Заявка «{title}» просрочена': 'Request “{title}” is overdue',
    'Готово⟨проверка⟩': 'Done',
  });
});
after(() => t.close());

test('слова согласуются с числами в каждом языке', () => {
  const forms = (n: number) => plural(n, ['строка', 'строки', 'строк']);
  assert.deepEqual([1, 3, 5, 11, 21, 1.5, 0].map(forms), ['строка', 'строки', 'строк', 'строк', 'строка', 'строки', 'строк']);
  assert.equal(count(1200, ['строка', 'строки', 'строк']).replace(/\s/g, ' '), '1 200 строк');
  assert.equal(trIn('en', 'Выдано {n} {n|строка|строки|строк}', { n: 1 }), '1 row issued');
  assert.equal(trIn('en', 'Выдано {n} {n|строка|строки|строк}', { n: 1200 }), '1,200 rows issued');
  // Перевода нет: русский текст с русскими формами, а не пустота.
  assert.equal(trIn('en', 'Осталось {n} {n|день|дня|дней}', { n: 5 }), 'Осталось 5 дней');
  assert.deepEqual([tr('Готово⟨проверка⟩'), trIn('en', 'Готово⟨проверка⟩')], ['Готово', 'Done']);
  // Скобки в чужом названии остаются текстом.
  assert.equal(tr('Заявка «{title}» просрочена', { title: 'Счёт {n}' }), 'Заявка «Счёт {n}» просрочена');
});

test('ошибки приходят на языке интерфейса, а у каждого запроса он свой', async () => {
  const wrong = (lang?: string) =>
    t.app.inject({ method: 'POST', url: '/api/login', headers: lang ? { 'x-lang': lang } : {}, payload: { login: 'admin', password: 'нет' } }).then((r) => r.json().error.message);
  const [en, ru, odd] = await Promise.all([wrong('en'), wrong(), wrong('constructor')]);
  assert.deepEqual([en, ru, odd], ['Wrong login or password', 'Неверный логин или пароль', 'Неверный логин или пароль']);

  const bad = await t.app.inject({ method: 'PUT', url: '/api/brand', headers: { cookie: t.admin.cookie, 'x-crm': '1', 'x-lang': 'en' }, payload: { name: ' ' } });
  assert.deepEqual(bad.json().error, { code: 'bad', message: 'Check the form', fields: { name: 'Enter a name' } });
});

test('язык не теряется после чтения тела запроса', async () => {
  const app = Fastify();
  app.decorateRequest('speech', null);
  app.addHook('onRequest', (req, _r, done) => openLang(req, done));
  app.addHook('preValidation', (req, _r, done) => keepLang(req, done));
  app.post('/', async () => {
    await new Promise((r) => setTimeout(r, 5));
    return { text: tr('Готово⟨проверка⟩') };
  });
  await app.listen({ port: 0, host: '127.0.0.1' });
  const { port } = app.server.address() as { port: number };
  const ask = (lang: string) =>
    fetch(`http://127.0.0.1:${port}/`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-lang': lang }, body: JSON.stringify({ a: 'я'.repeat(200_000) }) }).then((r) => r.json());
  const got = await Promise.all(['en', 'ru', 'en', 'ru'].map(ask));
  await app.close();
  assert.deepEqual(got.map((x) => (x as { text: string }).text), ['Done', 'Готово', 'Done', 'Готово']);
});

test('одно уведомление каждый читает на своём языке', async () => {
  const [a, b] = [await t.user({ roles: ['lead'] }), await t.user({ roles: ['lead'] })];
  assert.equal((await a.put('/me/lang', { lang: 'en' })).status, 200);
  assert.equal((await a.put('/me/lang', { lang: 'xx' })).status, 400);
  await notify(t.sql, [a.id, b.id], phrase('Заявка «{title}» просрочена', { title: 'Счёт' }), '/tasks');
  await notify(t.sql, [a.id], 'Обычный текст');
  const texts = async (u: typeof a) => (await u.get('/notifications')).body.map((n: { text: string }) => n.text);
  assert.deepEqual((await texts(a)).sort(), ['Request “Счёт” is overdue', 'Обычный текст']);
  assert.deepEqual(await texts(b), ['Заявка «Счёт» просрочена']);
  assert.equal((await a.get('/me')).body.lang, 'en');
  assert.equal((await b.get('/me')).body.lang, 'ru');
});

test('язык компании действует для всех, кто не выбрал свой', async () => {
  const u = await t.user({ roles: ['lead'] });
  assert.equal((await t.admin.put('/brand', { lang: 'en' })).body.lang, 'en');
  assert.equal((await u.get('/me')).body.lang, 'en');
  assert.equal(tr('Готово⟨проверка⟩'), 'Done');
  await t.admin.put('/brand', { lang: 'ru' });
  assert.equal((await u.get('/me')).body.lang, 'ru');
});
