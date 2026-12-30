// Вход в кабинет кодом из Телеграма: код приходит в чат с ботом, в переписку не попадает, чужой чат его не получает.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { config } from '../src/config.ts';
import { setMailCarrier } from '../src/core/mailer.ts';
import { Browser, fails, fakeSender, kit, nextIp, ok } from './portal-kit.ts';
import { calm, connect, Phone, telegram, testApp, type Telegram, type TestApp } from './telegram-kit.ts';

let t: TestApp;
let tg: Telegram;
const printed: string[] = [];
const { error } = console;
const url = config.publicUrl;
before(async () => {
  console.error = (...x: unknown[]) => void printed.push(x.map(String).join(' '));
  config.publicUrl = 'https://crm.example.com';
  tg = await telegram();
  t = await testApp();
  setMailCarrier({ ready: async () => true, send: async () => {} });
  fakeSender('email', 'email');
});
after(async () => {
  await t.close();
  await tg.close();
  config.publicUrl = url;
  console.error = error;
});

test('код приходит в чат клиента, входят только им, в переписке его нет', async () => {
  const k = await kit(t);
  const shop = tg.bot(8102, 'shop_bot');
  await connect(t, shop, { name: 'Магазин', kind: 'client' });
  await k.save({ ways: ['email', 'telegram'] });
  await ok(t.admin.put('/inbox/settings', { ...(await ok(t.admin.get('/inbox/settings'))), baseId: k.base.id, emailField: k.base.f.Почта, phoneField: k.base.f.Телефон, nameField: k.base.f.Имя }));
  await k.invite(k.anna, k.boris);
  const [anna, stranger] = [new Phone(shop, 701, { first_name: 'Анна' }), new Phone(shop, 702, { first_name: 'Чужой' })];
  for (const p of [anna, stranger]) p.say('Здравствуйте');
  await calm(t, tg);
  const list = await ok(t.admin.get('/inbox?scope=all'));
  const dialog = (list.items ?? list.dialogs).find((x: { name: string }) => x.name === 'Анна');
  await ok(t.admin.post(`/inbox/${dialog.id}/row`, { rowId: k.anna }));

  const b = new Browser(t, { ip: nextIp() });
  const before = [anna.got.length, stranger.got.length];
  // У Бориса чата с ботом нет: ответ тот же, но кода никто не получает.
  await ok(new Browser(t, { ip: nextIp() }).post('/portal/code', { way: 'telegram', address: 'boris@example.com' }));
  await ok(b.post('/portal/code', { way: 'telegram', address: 'anna@example.com' }));
  for (let i = 0; i < 1500 && anna.got.length === before[0]; i++) await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual([anna.got.length - before[0], stranger.got.length - before[1]], [1, 0]);
  const code = /\d{6}/.exec(anna.last.text)?.[0];
  assert.ok(code, anna.last.text);
  await fails(b.post('/portal/enter', { code: code === '000000' ? '000001' : '000000' }), 400);
  assert.deepEqual(await ok(b.post('/portal/enter', { code })), { next: 'in' });
  assert.equal((await ok(b.get('/portal/me'))).name, 'Анна');
  const [{ n }] = await t.sql`select count(*)::int as n from client_messages where text like ${`%${code}%`}`;
  assert.equal(n, 0, 'сотрудник не прочитает код в переписке');
  assert.deepEqual(printed.filter((x) => /telegram|foreign key|violates/i.test(x)), []);
});
