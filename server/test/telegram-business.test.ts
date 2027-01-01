// Телеграм с обычного аккаунта компании: чужой аккаунт не слышно, служебные чаты не записываются, свой принимает и отвечает, права, повтор, обрыв, старая настройка.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { ChannelsPage, DialogDetail, InboxList } from '@crm/shared/talk';
import { config } from '../src/config.ts';
import type { TgConnection, TgMessage } from '../src/modules/telegram/net.ts';
import { makeKey } from './api-kit.ts';
import { registerChannel, removeChannel } from '../src/core/channels.ts';
import { calm, connect, ok, telegram, testApp, type Client, type FakeBot, type Telegram, type TestApp } from './telegram-kit.ts';

let t: TestApp;
let tg: Telegram;
let bot: FakeBot;
let anna: Client;
let boris: Client;
const OWNER = { id: 7001, is_bot: false, first_name: 'Магазин', username: 'our_shop' };
const CLIENT = { id: 9001, is_bot: false, first_name: 'Мария', last_name: 'Лебедева', username: 'maria_l' };
before(async () => {
  tg = await telegram();
  t = await testApp();
  // Официальные способы по умолчанию не показываем: channel-rules.ts, hiddenWay.
  await ok(t.admin.put('/choices/officialWays', { value: true }));
  bot = tg.bot(8101, 'desk_bot');
  await connect(t, bot, { name: 'Касса' });
  anna = await t.user({ roles: ['lead'], team: 'Команда 1', name: 'Анна' });
  boris = await t.user({ roles: ['junior'], team: 'Команда 2', name: 'Борис' });
  await ok(t.admin.put('/grants', { roleId: await t.id('roles', 'lead'), object: 'inbox', objectId: '*', rights: { scope: 'all' } }));
});
after(async () => {
  await t.close();
  await tg.close();
});

const wait = () => calm(t, tg);
const page = () => ok<ChannelsPage>(t.admin.get('/channels'));
const own = async (id: string) => (await page()).accounts.find((a) => a.id === id)!;
const talks = async () => (await ok<InboxList>(t.admin.get('/inbox?tab=all'))).items;
const open = (id: string) => ok<DialogDetail>(t.admin.get(`/inbox/${id}`));
const link = (id: string, user: TgConnection['user'], more: Partial<TgConnection> = {}): TgConnection => ({ id, user, is_enabled: true, rights: { can_reply: true, can_read_messages: true, can_delete_sent_messages: true }, ...more });
const joins = (c: TgConnection) => { bot.business.set(c.id, c); return bot.put({ business_connection: c }); };
const now = () => Math.floor(Date.now() / 1000);
const msg = (connection: string, m: Partial<TgMessage>): TgMessage => ({ message_id: bot.nextMessage(), date: now(), business_connection_id: connection, chat: { id: CLIENT.id, type: 'private', first_name: CLIENT.first_name, last_name: CLIENT.last_name, username: CLIENT.username }, from: CLIENT, ...m }) as TgMessage;
const says = (connection: string, m: Partial<TgMessage>) => { const x = msg(connection, m); bot.put({ business_message: x }); return x; };
let accountId = '';

test('посторонний подключил бота к себе: спросили администратора, а переписку не сохранили', async () => {
  joins(link('c-1', OWNER));
  says('c-1', { text: 'Секрет постороннего' });
  await wait();
  const { asks, accounts } = await page();
  assert.equal(asks.length, 1);
  assert.match(asks[0].name, /Магазин, @our_shop/);
  assert.equal(accounts.filter((a) => a.channel === 'telegram_business').length, 0);
  assert.deepEqual(await talks(), []);
  assert.equal((await t.sql`select 1 from telegram_updates where body::text like '%Секрет постороннего%'`).length, 0, 'чужое не побывало в базе');
  assert.equal((await t.sql`select 1 from notifications where text like '%our_shop%'`).length, 1);
  for (const r of [anna.get('/channels'), anna.post(`/channels/asks/telegram_business/${asks[0].id}/accept`), anna.post(`/channels/asks/telegram_business/${asks[0].id}/refuse`)]) assert.equal((await r).status, 403);
  // Отказали: больше не спрашивает, даже если аккаунт поменял права.
  await ok(t.admin.post(`/channels/asks/telegram_business/${asks[0].id}/refuse`));
  joins(link('c-1b', OWNER));
  says('c-1b', { text: 'Секрет постороннего' });
  await wait();
  assert.deepEqual([(await page()).asks, await talks()], [[], []]);
  // Отключился и подключился снова: спросим ещё раз.
  joins(link('c-1b', OWNER, { is_enabled: false }));
  joins(link('c-2', OWNER));
  await wait();
  const again = (await page()).asks;
  assert.equal(again.length, 1);
  accountId = (await ok(t.admin.post(`/channels/asks/telegram_business/${again[0].id}/accept`))).id;
  assert.equal((await t.admin.post(`/channels/asks/telegram_business/${again[0].id}/accept`)).status, 404, 'второй раз принимать нечего');
  const a = await own(accountId);
  assert.deepEqual([a.name, a.status, a.data, a.account], ['Магазин', 'ok', { bot: '@desk_bot', user: '@our_shop' }, accountId]);
});

test('клиент пишет аккаунту, менеджер отвечает из CRM, а повтор ничего не удваивает', async () => {
  tg.files.set('pic', Buffer.from('89504e470d0a1a0a', 'hex'));
  const first = says('c-2', { text: 'Здравствуйте, есть размер 42?' });
  bot.put({ business_message: first });
  says('c-2', { caption: 'Вот такие', photo: [{ file_id: 'pic', width: 1, height: 1, file_size: 8 }] as never });
  await wait();
  const list = await talks();
  assert.deepEqual(list.map((d) => d.name), ['Мария Лебедева']);
  const d = await open(list[0].id);
  assert.deepEqual(d.messages.map((m) => [m.incoming, m.text, m.files.length]), [[true, 'Здравствуйте, есть размер 42?', 0], [true, 'Вот такие', 1]]);
  await ok(anna.post(`/inbox/${d.id}/messages`, { text: 'Да, есть' }));
  await wait();
  const sent = bot.sent(CLIENT.id).at(-1)!;
  assert.deepEqual([sent.method, sent.params.text, sent.params.business_connection_id], ['sendMessage', 'Да, есть', 'c-2']);
  // Телеграм возвращает боту и его же сообщение: второго в переписке нет.
  const [{ external_id: id }] = await t.sql`select external_id from client_messages where text = 'Да, есть'`;
  says('c-2', { message_id: Number(id), text: 'Да, есть', from: OWNER, sender_business_bot: { id: bot.id, is_bot: true, first_name: 'Бот', username: bot.username } });
  // А то, что хозяин написал с телефона, видно. На автоответ диалог отвеченным не считается.
  says('c-2', { text: 'Отложить вам?', from: OWNER });
  await wait();
  assert.deepEqual((await open(d.id)).messages.map((m) => [m.incoming, m.text]).slice(2), [[false, 'Да, есть'], [false, 'Отложить вам?']]);
  assert.equal((await open(d.id)).messages.every((m) => m.incoming || ['sent', 'delivered', 'read'].includes(m.status)), true);
});

test('коды входа, группы, боты и «Избранное» во «Входящие» не попадают и в базе не остаются', async () => {
  const before = (await talks()).length;
  const hidden = 'Код входа 12345';
  for (const chat of [{ id: 777000, type: 'private', first_name: 'Telegram' }, { id: 489000, type: 'private', first_name: 'Verification Codes' }, { id: 42777, type: 'private', first_name: 'Telegram' }, { id: OWNER.id, type: 'private', first_name: 'Избранное' }, { id: 93372553, type: 'private', first_name: 'BotFather', username: 'BotFather' }, { id: -100500, type: 'supergroup', title: 'Семья' }] as TgMessage['chat'][]) {
    says('c-2', { chat, from: { id: chat.id, is_bot: false, first_name: 'X' }, text: hidden });
    bot.put({ edited_business_message: msg('c-2', { chat, from: { id: chat.id, is_bot: false, first_name: 'X' }, text: hidden }) });
  }
  says('c-2', { from: { id: 4242, is_bot: true, first_name: 'Бот', username: 'other_bot' }, chat: { id: 4242, type: 'private', first_name: 'Бот' }, text: hidden });
  await wait();
  assert.equal((await talks()).length, before);
  for (const table of ['telegram_updates', 'client_messages', 'contacts', 'notifications', 'outbox', 'audit_log']) assert.equal((await t.sql`select 1 from ${t.sql(table)} x where x::text like ${`%${hidden}%`}`).length, 0, table);
});

test('правка, удаление, «прочитано» и место на карте', async () => {
  const [d] = await talks();
  const m = says('c-2', { text: 'Приеду в 5' });
  await wait();
  bot.put({ edited_business_message: { ...m, text: 'Приеду в 6', edit_date: now() } });
  const place = says('c-2', { location: { latitude: 41.3, longitude: 69.2 } });
  const sticker = says('c-2', { sticker: { file_id: 'st', emoji: '👍' } as never });
  await wait();
  let list = (await open(d.id)).messages;
  assert.ok(list.some((x) => x.text === 'Приеду в 6' && x.editedAt), 'правка видна');
  assert.ok(list.some((x) => x.text.includes('openstreetmap.org/?mlat=41.3&mlon=69.2')), JSON.stringify(list.slice(-3).map((x) => x.text)));
  assert.ok(list.some((x) => x.text === 'Стикер 👍'));
  bot.put({ deleted_business_messages: { business_connection_id: 'c-2', chat: { id: CLIENT.id, type: 'private' }, message_ids: [sticker.message_id, place.message_id, 99999] } });
  await wait();
  list = (await open(d.id)).messages;
  assert.equal(list.filter((x) => x.removed).length, 2);
  // Из CRM: правка и удаление своего.
  await ok(anna.post(`/inbox/${d.id}/messages`, { text: 'Ждём' }));
  await wait();
  const mine = (await open(d.id)).messages.find((x) => x.text === 'Ждём')!;
  const [{ external_id: id }] = await t.sql`select external_id from client_messages where id = ${mine.id}`;
  await ok(anna.patch(`/inbox/messages/${mine.id}`, { text: 'Ждём вас' }));
  await wait();
  const fixed = bot.calls.filter((c) => c.method === 'editMessageText').at(-1)!.params;
  assert.deepEqual([fixed.text, fixed.message_id, fixed.business_connection_id], ['Ждём вас', Number(id), 'c-2']);
  await ok(anna.del(`/inbox/messages/${mine.id}`));
  await wait();
  assert.deepEqual(bot.calls.filter((c) => c.method === 'deleteBusinessMessages').at(-1)!.params, { business_connection_id: 'c-2', message_ids: [Number(id)] });
  assert.equal(boris ? (await boris.get(`/inbox/${d.id}`)).status >= 400 : true, true, 'без права диалог не открыть');
});

test('окно ответа, отказ сервиса и обрыв связи: причина понятна, сообщение не уходит дважды', async () => {
  const [d] = await talks();
  bot.refuse.push({ method: 'sendMessage', code: 400, description: 'Bad Request: BUSINESS_PEER_USAGE_MISSING' });
  await ok(anna.post(`/inbox/${d.id}/messages`, { text: 'Вы ещё тут?' }));
  await wait();
  const last = (await open(d.id)).messages.at(-1)!;
  assert.equal(last.status, 'failed');
  assert.match(last.error!, /не писал больше суток/);
  bot.refuse.push({ method: 'sendMessage', code: 0, description: '', hang: true });
  const count = bot.sent(CLIENT.id).length;
  await ok(anna.post(`/inbox/${d.id}/messages`, { text: 'Обрыв' }));
  await wait();
  assert.equal(bot.sent(CLIENT.id).length, count + 1, 'неизвестно, дошло ли: сама CRM не повторяет');
  assert.match((await open(d.id)).messages.at(-1)!.error!, /неизвестно, дошло ли/);
  // Прошли сутки: обычный ответ не принимает уже сама CRM.
  await t.sql`update contacts set last_in_at = now() - interval '25 hours', until = now() - interval '1 hour' where dialog_id = ${d.id}`;
  const late = await anna.post(`/inbox/${d.id}/messages`, { text: 'Поздно' });
  assert.equal(late.status, 400, JSON.stringify(late.body));
});

test('бота отключили от аккаунта, сменили права и вернули: письма ждут, а потом уходят', async () => {
  says('c-2', { text: 'Я снова здесь' });
  await wait();
  const [d] = await talks();
  joins(link('c-2', OWNER, { rights: {} }));
  await wait();
  let a = await own(accountId);
  assert.equal(a.status, 'error');
  assert.match(a.error!, /не разрешил боту отвечать/);
  await ok(anna.post(`/inbox/${d.id}/messages`, { text: 'Подождёт' }));
  await wait();
  assert.equal((await own(accountId)).waiting, 1);
  // Новый номер подключения: Телеграм меняет его вместе с настройками.
  joins(link('c-3', OWNER));
  await wait();
  await wait();
  a = await own(accountId);
  assert.deepEqual([a.status, a.waiting], ['ok', 0]);
  assert.equal(bot.sent(CLIENT.id).at(-1)!.params.business_connection_id, 'c-3');
  // Подключение, о котором CRM не слышала, дозапрашивается у Телеграма.
  bot.business.set('c-4', link('c-4', OWNER));
  says('c-4', { text: 'По новому подключению' });
  await wait();
  assert.ok((await open(d.id)).messages.some((m) => m.text === 'По новому подключению'));
});

test('проверка связи говорит, что сделать', async () => {
  const made = await ok(t.admin.post('/channels/accounts', { channel: 'telegram_business', name: 'Второй аккаунт', data: { bot: '@desk_bot', user: '@second_shop' } }));
  const check = async (id: string) => (await ok(t.admin.post(`/channels/accounts/${id}/check`))).text as string;
  assert.match(await check(made.id), /Secretary Mode/);
  bot.secretary = true;
  assert.match(await check(made.id), /Осталось подключить его в Телеграме/);
  // Ник назвали заранее: подтверждать нечего.
  joins(link('c-9', { id: 7002, is_bot: false, first_name: 'Второй', username: 'Second_Shop' }));
  await wait();
  assert.deepEqual([(await page()).asks, (await own(made.id)).status], [[], 'ok']);
  assert.equal(await check(made.id), 'Работает');
  assert.equal((await t.admin.post('/channels/accounts', { channel: 'telegram_business', name: 'Плохо', data: { bot: 'не бот!' } })).status, 400);
  assert.equal((await t.admin.post('/channels/accounts', { channel: 'telegram_business', name: 'Плохо', data: {} })).status, 400);
  const p = await page();
  const c = p.channels.find((x) => x.id === 'telegram_business')!;
  assert.equal(c.guide.length, 5);
  assert.deepEqual(c.fields.find((f) => f.id === 'bot')!.options?.map((o) => o.value), ['@desk_bot']);
  // Отключили в CRM, хотя в Телеграме бот остался: его сообщения больше не берутся, и он не переспрашивает.
  await ok(t.admin.del(`/channels/accounts/${made.id}`));
  says('c-9', { text: 'После отключения', chat: { id: 9100, type: 'private', first_name: 'Другой' }, from: { id: 9100, is_bot: false, first_name: 'Другой' } });
  await wait();
  assert.equal((await page()).asks.length, 0);
  assert.equal((await t.sql`select 1 from client_messages where text = 'После отключения'`).length, 0);
  await ok(t.admin.post(`/channels/accounts/${made.id}/restore`));
  assert.equal(await check(made.id), 'Работает');
});

test('ИИ-агент видит способы, инструкцию и просьбу, а подтверждает её только с правом', async () => {
  joins(link('c-20', { id: 7020, is_bot: false, first_name: 'Филиал', username: 'our_branch' }));
  await wait();
  const reader = await makeKey(t, t.admin, { scopes: { messengers: { '*': 'read' } } });
  const list = await reader.ok('messengers.list');
  const [ask] = list.asks;
  assert.match(ask.name, /@our_branch/);
  const whatsapp = list.messengers.find((m: { name: string }) => m.name === 'WhatsApp').ways;
  assert.deepEqual(whatsapp.map((x: { official: boolean; state: string }) => [x.official, x.state]), [[true, 'ready'], [false, 'ready']]);
  assert.match(whatsapp[1].obstacle, /CRM запущена без службы/);
  assert.ok(list.channels.find((c: { id: string }) => c.id === 'whatsapp').steps.some((s: { copy?: { name: string }[] }) => s.copy?.some((c) => c.name === 'Verify token')));
  assert.equal((await reader.call('messengers.answer', { ask: ask.id, ours: true })).status, 403);
  const writer = await makeKey(t, t.admin, { scopes: { messengers: { '*': 'write' } } });
  const { id } = await writer.ok('messengers.answer', { ask: ask.id, ours: true });
  assert.equal((await own(id)).name, 'Филиал');
  assert.equal((await writer.call('messengers.answer', { ask: ask.id, ours: true })).status, 400);
  joins(link('c-21', { id: 7021, is_bot: false, first_name: 'Чужой' }));
  await wait();
  const again = (await reader.ok('messengers.list')).asks;
  assert.equal((await writer.ok('messengers.answer', { ask: again[0].id, ours: false })).id, null);
  assert.equal((await page()).asks.length, 0);
});

test('настройка несёт подключение без ключей: на другом сервере остаётся подключить бота в Телеграме', async () => {
  const { parts: doc } = await ok(t.admin.post('/config/export', {}));
  const mine = Object.values(doc.channels as Record<string, { channel: string; data: Record<string, string> }>).filter((x) => x.channel === 'telegram_business');
  assert.ok(mine.some((x) => x.data.user === '@our_shop' && x.data.bot === '@desk_bot'));
  assert.ok(!JSON.stringify(doc).includes('c-3'), 'номер подключения Телеграма в настройку не попадает');
});

test('владелец сервера оставил только официальные способы', async () => {
  registerChannel({ id: 'whatsapp_bridge', name: 'Мост', icon: 'link', address: 'id', oneByOne: true, limits: { text: 100, files: 1, fileSize: 1000 }, send: async () => ({}), connect: { fields: [] } });
  const ways = async () => (await page()).messengers.find((m) => m.id === 'whatsapp')!.ways.map((x) => x.state);
  const add = () => t.admin.post('/channels/accounts', { channel: 'whatsapp_bridge', name: `Мост ${Math.random()}` });
  try {
    assert.deepEqual(await ways(), ['ready', 'ready']);
    config.messengers = 'official';
    assert.deepEqual(await ways(), ['ready', 'off']);
    const no = await add();
    assert.deepEqual([no.status, no.body.error.message], [400, 'На этом сервере разрешены только официальные подключения. Так решил тот, кто его настраивал']);
    config.messengers = 'all';
    assert.equal((await add()).status, 200);
  } finally {
    config.messengers = 'all';
    removeChannel('whatsapp_bridge');
  }
});

test('аккаунт уже вошёл по QR: официально он второй раз не подключается, каким бы путём ни пришёл', async () => {
  const two = { id: 7055, is_bot: false, first_name: 'Склад', username: 'our_store' };
  const [{ id: qr }] = await t.sql`insert into channel_accounts (channel, account, name) values ('telegram_bridge', 'qr-1', 'Склад по QR') returning id`;
  await t.sql`insert into messenger_accounts (account_id, net, own, state) values (${qr}, 'tg', ${String(two.id)}, 'on')`;
  joins(link('c-q', two));
  await wait();
  const [ask] = (await page()).asks;
  const no = await t.admin.post(`/channels/asks/telegram_business/${ask.id}/accept`);
  assert.deepEqual([no.status, /«Склад по QR».*дважды/.test(JSON.stringify(no.body))], [409, true]);
  // Назвали этот аккаунт сами: причина стоит на карточке, и сообщения отсюда не записываются.
  const { id } = await ok<{ id: string }>(t.admin.post('/channels/accounts', { channel: 'telegram_business', name: 'Склад', data: { bot: '@desk_bot', user: '@our_store' } }));
  await t.admin.post(`/channels/accounts/${id}/check`);
  assert.match((await own(id)).error ?? '', /подключён по QR/);
  joins(link('c-q2', two));
  says('c-q2', { text: 'Дважды не надо' });
  await wait();
  assert.match((await own(id)).error ?? '', /подключён по QR/);
  assert.equal((await t.sql`select 1 from client_messages where text = 'Дважды не надо'`).length, 0);
  // Из входа по QR вышли: официальное подключение проходит.
  await t.sql`update messenger_accounts set state = 'new' where account_id = ${qr}`;
  joins(link('c-q3', two));
  await wait();
  assert.equal((await own(id)).status, 'ok');
  await ok(t.admin.del(`/channels/accounts/${id}`));
  await t.sql`delete from channel_accounts where id = ${qr}`;
});

test('веб-хук старой настройки обновляется сам и приносит бизнес-сообщения', async () => {
  const was = config.publicUrl;
  config.publicUrl = 'https://crm.example.com';
  config.secureCookies = true;
  try {
    const [{ id }] = await t.sql`select id from telegram_bots where username = 'desk_bot'`;
    await ok(t.admin.patch(`/telegram/bots/${id}`, { mode: 'hook' }));
    const hooks = () => bot.calls.filter((c) => c.method === 'setWebhook');
    assert.equal(hooks().length, 1);
    await ok(t.admin.post(`/channels/accounts/${accountId}/check`));
    assert.equal(hooks().length, 1, 'веб-хук уже новый: трогать нечего');
    bot.hook!.updates = ['message', 'edited_message'];
    await ok(t.admin.post(`/channels/accounts/${accountId}/check`));
    assert.equal(hooks().length, 2);
    assert.ok(hooks().at(-1)!.params.allowed_updates.includes('business_message'));
    // Чужое не записывается и тогда, когда его приносят сами.
    const body = (id: number, business_message: unknown) => t.app.inject({ method: 'POST', url: new URL(bot.hook!.url).pathname, headers: { 'x-telegram-bot-api-secret-token': bot.hook!.secret }, payload: { update_id: id, business_message } as object });
    assert.equal((await body(90001, msg('c-404', { text: 'Чужое по веб-хуку' }))).statusCode, 200);
    assert.equal((await body(90002, msg('c-3', { text: 'Своё по веб-хуку' }))).statusCode, 200);
    assert.equal((await body(90002, msg('c-3', { text: 'Своё по веб-хуку' }))).statusCode, 200);
    await wait();
    assert.deepEqual((await t.sql`select text from client_messages where text like '%по веб-хуку'`).map((x) => x.text), ['Своё по веб-хуку']);
  } finally {
    config.publicUrl = was;
    config.secureCookies = false;
  }
});
