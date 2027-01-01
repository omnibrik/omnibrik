// Официальные способы подключения: по умолчанию их не показываем и не принимаем ни от человека, ни от программы. Как это выглядит на странице, проверяет channels-ways.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { ChannelsPage } from '@crm/shared/talk';
import { config } from '../src/config.ts';
import { makeKey } from './api-kit.ts';
import { calm, connect, ok, telegram, testApp, type FakeBot, type Telegram, type TestApp } from './telegram-kit.ts';

const OFFICIAL = ['instagram', 'telegram_business', 'whatsapp'];
const META = { channel: 'whatsapp', name: 'Meta', data: { phoneId: '223456789012', wabaId: '323456789012', appId: '123456789012' } };
const REFUSED = /^Официальное подключение «WhatsApp» здесь не показывают: так решила компания\. Включить его может администратор в «Настройках», «Правила»: «Показывать на странице «Каналы» официальные подключения/;
let t: TestApp;
let tg: Telegram;
let bot: FakeBot;
before(async () => {
  tg = await telegram();
  t = await testApp();
  bot = tg.bot(8301, 'desk_bot');
  bot.secretary = true;
  await connect(t, bot, { name: 'Касса', kind: 'client' });
});
after(async () => {
  config.messengers = 'all';
  await t?.close();
  await tg?.close();
});

const page = () => ok<ChannelsPage>(t.admin.get('/channels'));
const hidden = (p: ChannelsPage): string[] => p.messengers.flatMap((m) => m.ways.filter((w) => w.hidden).map((w) => w.channel!)).sort();
const rule = (value: boolean) => ok(t.admin.put('/choices/officialWays', { value }));

test('ответ по умолчанию «не показывать»: странице сказано, что прятать, а бот, почта и сайт на месте', async () => {
  const p = await page();
  assert.deepEqual([p.official, hidden(p)], [false, OFFICIAL]);
  const shown = p.messengers.flatMap((m) => m.ways.filter((w) => !w.hidden && w.official).map((w) => w.channel));
  for (const c of ['telegram', 'mail', 'site', 'portal']) assert.ok(shown.includes(c), c);
  assert.ok(p.messengers.every((m) => m.ways.every((w) => w.official || !w.hidden)), 'вход с обычного аккаунта не прячется');
});

test('новое подключение спрятанным способом: отказ с названием правила через страницу, документ настройки и ИИ-агента', async () => {
  const no = await t.admin.post('/channels/accounts', META);
  assert.equal(no.status, 400);
  assert.match(no.body.error.message, REFUSED);
  // Документ настройки: тот же отказ виден ещё до применения, а вместе с правилом подключение переносится.
  const plan = (parts: object) => t.admin.post('/config/plan', { doc: { version, parts } });
  const { version } = await ok(t.admin.post('/config/export', {}));
  const item = { channel: META.channel, name: META.name, data: META.data };
  assert.match(JSON.stringify((await plan({ channels: { meta: item } })).body), /Официальное подключение «WhatsApp» здесь не показывают/);
  const both = await ok(plan({ choices: { officialWays: true }, channels: { meta: item } }));
  assert.deepEqual(both.problems, []);
  const key = await makeKey(t, t.admin, { scopes: { messengers: { '*': 'write' }, system: { '*': 'write' } } });
  const list = (await key.ok('messengers.list')).messengers.flatMap((m: { ways: { channel: string; hidden: boolean }[] }) => m.ways).filter((x: { hidden: boolean }) => x.hidden);
  assert.deepEqual(list.map((x: { channel: string }) => x.channel).sort(), OFFICIAL);
  assert.equal((await t.sql`select 1 from channel_accounts where channel = any(${OFFICIAL})`).length, 0);
});

test('чужой аккаунт просится через бота, а способ не показывают: администратора не зовём, просьба ждёт, пока правило не поменяют', async () => {
  const news = async () => (await t.sql<{ text: string }[]>`select phrase ->> 'text' as text from notifications where phrase ->> 'text' like 'Аккаунт Телеграма%'`).length;
  const c = { id: 'bc-1', user: { id: 7001, first_name: 'Магазин', username: 'our_shop' }, is_enabled: true, rights: { can_reply: true } };
  bot.business.set(c.id, c as never);
  bot.put({ business_connection: c } as never);
  await calm(t, tg);
  const [ask] = await t.sql<{ id: string }[]>`select id from telegram_business`;
  assert.ok(ask, 'бот рассказал об аккаунте');
  assert.deepEqual([(await page()).asks, await news()], [[], 0]);
  const no = await t.admin.post(`/channels/asks/telegram_business/${ask.id}/accept`);
  assert.equal(no.status, 400);
  assert.match(no.body.error.message, /^Официальное подключение «Телеграм.*» здесь не показывают/);
  await rule(true);
  const p = await page();
  assert.deepEqual([p.official, hidden(p), p.asks.map((x) => x.id)], [true, [], [ask.id]]);
  await ok(t.admin.post(`/channels/asks/telegram_business/${ask.id}/accept`));
  await rule(false);
});

test('уже подключённое видно всегда, рядом с ним можно завести ещё одно, и вернуть отключённое тоже', async () => {
  // Телеграм подтвердили в прошлой проверке, пока правило было включено.
  assert.deepEqual(hidden(await page()), ['instagram', 'whatsapp']);
  await rule(true);
  const { id } = await ok<{ id: string }>(t.admin.post('/channels/accounts', META));
  await rule(false);
  assert.deepEqual(hidden(await page()), ['instagram']);
  await ok(t.admin.patch(`/channels/accounts/${id}`, { name: 'Meta, продажи' }));
  await ok(t.admin.del(`/channels/accounts/${id}`));
  assert.deepEqual(hidden(await page()), ['instagram', 'whatsapp']);
  await ok(t.admin.post(`/channels/accounts/${id}/restore`));
  assert.deepEqual(hidden(await page()), ['instagram']);
  await ok(t.admin.del(`/channels/accounts/${id}`));
});

test('хозяин сервера оставил только официальные: они видны и подключаются при любом ответе', async () => {
  config.messengers = 'official';
  const p = await page();
  assert.deepEqual([p.official, hidden(p)], [true, []]);
  const { id } = await ok<{ id: string }>(t.admin.post('/channels/accounts', { ...META, name: 'Единственный путь' }));
  config.messengers = 'all';
  await ok(t.admin.del(`/channels/accounts/${id}`));
});
