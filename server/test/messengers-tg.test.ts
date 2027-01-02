// Телеграм с обычного аккаунта: вход по QR, облачный пароль, чаты с кодами входа, состояние аккаунта, люди и «Личное». Переписка в messengers-tg-in и messengers-tg-out.
import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import type { LoginView, NumberView, PersonalChat, PhoneContact } from '@crm/shared/messengers';
import { BRIDGE_NEVER, BRIDGES_FILE } from '@crm/shared/upgrade/bridges';
import { patience } from '../src/modules/messengers/login.ts';
import { tg } from '../src/modules/messengers/nets/tg.ts';
import { forgetIdle } from '../src/modules/messengers/people.ts';
import { ok, settle, world, type World } from './channels-kit.ts';
import { connectNumber, enter, FakeBridge, numberView, roomOf, until, userOf } from './messengers-kit.ts';

const SHOP = '5550001';
const PASSWORD = 'fi.mau.telegram.login.password';
const b = new FakeBridge(undefined, 'tg');
let w: World;
let shop = '';
const said: string[] = [];
const loud = { error: console.error, log: console.log, warn: console.warn };
before(async () => {
  for (const k of ['error', 'log', 'warn'] as const) console[k] = (...list: unknown[]) => void said.push(list.map(String).join(' '));
  b.install();
  await b.start();
  w = await world();
  await settle(w.t);
});
after(async () => {
  Object.assign(console, loud);
  await w?.t.close();
  await b.remove();
});

const login = async (id: string): Promise<LoginView> => (await ok<NumberView>(w.t.admin.get(`/messengers/${id}`))).login!;
const step = (id: string, name: string, ms?: number) => until(w.t, async () => { const l = await login(id); return l.step === name && l; }, ms);
const made = async (name: string) => (await ok<{ id: string }>(w.t.admin.post('/channels/accounts', { channel: 'telegram_bridge', name, data: { calls: 'wait' } }))).id;
const begin = (id: string) => ok(w.t.admin.post(`/messengers/${id}/login`, { agree: 1 }));
const scan = async (id: string, own: string): Promise<void> => { await begin(id); await until(w.t, async () => (await login(id)).qr && b.waiting()); b.scan(own); };
const starts = () => b.asked.filter((p) => p.includes('/login/start/')).length;
const drop = (id: string) => ok(w.t.admin.del(`/channels/accounts/${id}`));
const talk = async (chat: string) => (await w.t.sql`select id, dialog_id, name, label, phone from contacts where channel = 'telegram_bridge' and address = ${chat}`)[0];
/** Во всей базе нет этих слов. */
async function nowhere(words: string): Promise<void> {
  const tables = await w.t.sql<{ name: string }[]>`select table_name as name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`;
  for (const { name } of tables) assert.equal((await w.t.sql`select 1 from ${w.t.sql(name)} x where strpos(x::text, ${words}) > 0 limit 1`).length, 0, `${words} осталось в ${name}`);
}

test('вход по QR: сначала мост подтверждает, что чаты с кодами входа закрыты, потом показывает код', async () => {
  b.self = { name: 'Магазин', username: 'shop', phone: '+12025550100' };
  shop = await connectNumber(w.t, b, 'Телеграм магазина', SHOP);
  assert.deepEqual(b.commands.slice(0, BRIDGE_NEVER.tg!.length).sort(), BRIDGE_NEVER.tg!.map((chat) => `deny ${chat}`).sort(), 'просим закрыть для всех аккаунтов, без адресата');
  const order = b.asked.findIndex((p) => p.includes('/login/start/'));
  assert.ok(b.asked.slice(0, order).filter((p) => p.includes('/transactions/')).length >= BRIDGE_NEVER.tg!.length, 'подтверждение раньше входа');
  assert.ok(b.asked[order].endsWith('/login/start/qr'));
  const n = await numberView(w.t, shop);
  assert.deepEqual([n.state, n.net, n.phone, n.name, n.nick, n.login!.step, n.login!.why], ['on', 'tg', '+12025550100', 'Магазин', 'shop', 'done', undefined]);
  // Карточка подключения показывает то же, а внутреннего номера не видно нигде.
  const page = await ok(w.t.admin.get('/channels'));
  assert.deepEqual(page.accounts.find((a: { id: string }) => a.id === shop).facts[0], { name: 'Аккаунт', text: 'Магазин, @shop, +12025550100' });
});

test('код меняет сам мост: сколько их осталось, неизвестно, и старого на экране нет', async () => {
  const id = await made('Второй');
  await begin(id);
  const first = await until(w.t, async () => { const l = await login(id); return l.qr && b.waiting() && l; });
  assert.deepEqual([first.n, first.of, first.until], [undefined, undefined, undefined]);
  b.scan('next');
  await until(w.t, async () => { const l = await login(id); return l.qr && l.qr !== first.qr; });
  await ok(w.t.admin.del(`/messengers/${id}/login`));
  await until(w.t, async () => b.asked.at(-1)?.includes('/login/cancel/'));
  await drop(id);
});

test('облачный пароль: слова свои, неверный спрашивают снова, сам он нигде не остаётся', async () => {
  const secret = 'Верный-Ж7-облачный';
  const wrong = 'Ошибка-Щ3-облачный';
  b.questions = [{ password: secret }];
  const id = await made('С паролем');
  await scan(id, '5550010');
  const l = await step(id, 'form');
  assert.deepEqual([l.form!.title, l.form!.fields, l.form!.wrong], ['Введите облачный пароль', [{ id: PASSWORD, kind: 'password', name: 'Облачный пароль' }], undefined]);
  let { key } = l;
  for (let i = 0; i < 3; i++) {
    const r = await ok<NumberView>(w.t.admin.post(`/messengers/${id}/login/step`, { key, values: { [PASSWORD]: wrong } }));
    assert.equal(r.login!.step, 'form');
    assert.match(r.login!.form!.wrong!, /^Пароль не подошёл\. Это облачный пароль из настроек Телеграма/);
    assert.notEqual(r.login!.key, key);
    key = r.login!.key;
  }
  const done = await ok<NumberView>(w.t.admin.post(`/messengers/${id}/login/step`, { key, values: { [PASSWORD]: secret } }));
  assert.deepEqual([done.login!.step, done.state], ['done', 'on']);
  for (const x of [secret, wrong]) {
    await nowhere(x);
    assert.ok(!said.join('\n').includes(x));
  }
  b.questions = [];
  await drop(id);
});

test('отказы входа сказаны словами, а ключи предлагают исправить только там, где дело в них', async () => {
  const id = await made('Отказы');
  for (const [code, why, fix] of [
    ['M_LIMIT_EXCEEDED', 'Слишком много попыток. Подождите и начните с кода', undefined],
    ['FI.MAU.TELEGRAM.API_ID_INVALID', 'Телеграм не принял ключи приложения. Сверьте api_id и api_hash', 'keys'],
    ['FI.MAU.TELEGRAM.PHONE_NUMBER_BANNED', 'Телеграм заблокировал этот аккаунт. Откройте Телеграм на телефоне: там написано, что делать', undefined],
    ['FI.MAU.TELEGRAM.SOMETHING_NEW', 'Телеграм отказал. Код: SOMETHING_NEW', undefined],
  ] as const) {
    await begin(id);
    await until(w.t, async () => (await login(id)).qr && b.waiting());
    (b as unknown as { drop: (x: unknown) => void }).drop([400, { errcode: code }]);
    const l = await step(id, 'failed');
    assert.deepEqual([l.why, l.fix], [why, fix]);
  }
  // Мост просит то, чего у этой сети не бывает: ключ доступа.
  await begin(id);
  await until(w.t, async () => (await login(id)).qr && b.waiting());
  b.scan('passkey');
  await step(id, 'unsupported');
  // Ключи чужие: мост молчит.
  const { start } = patience;
  patience.start = 400;
  b.mute = true;
  await begin(id);
  const silent = await step(id, 'failed');
  assert.deepEqual([silent.why, silent.fix], ['Телеграм не прислал код. Чаще всего дело в ключах: сверьте api_id и api_hash. Если они верны, значит, с этого сервера Телеграм недоступен', 'keys']);
  b.mute = false;
  patience.start = start;
  await drop(id);
});

test('мост перезапустили посреди входа: сказано о нём, а не об отказе Телеграма', async () => {
  const id = await made('Прерванный');
  const file = join(b.dir, 'state', BRIDGES_FILE);
  // Так настоящий мост прощается, когда его останавливает служба.
  const bye = () => (b as unknown as { drop: (x: unknown) => void }).drop([500, { errcode: 'M_UNKNOWN' }]);
  const cut = async (job: object | null) => {
    await begin(id);
    await until(w.t, async () => (await login(id)).qr && b.waiting());
    writeFileSync(file, JSON.stringify({ job }));
    bye();
    return step(id, 'failed');
  };
  const at = (ms: number) => new Date(Date.now() + ms).toISOString();
  const l = await cut({ net: 'tg', do: 'restart', startedAt: at(1000) });
  assert.deepEqual([l.why, l.fix], ['Вход прервался: программу моста в это время перезапустили или остановили. Когда она заработает, покажите код ещё раз', undefined]);
  // Занята она мостом другой сети, взялась за этот ещё до входа или свободна: дело не в ней.
  for (const job of [{ net: 'wa', do: 'restart', startedAt: at(1000) }, { net: 'tg', do: 'install', startedAt: at(-60_000) }, null]) assert.equal((await cut(job)).why, 'Телеграм отказал. Код: M_UNKNOWN');
  rmSync(file);
  await drop(id);
});

test('запрета в настройке моста нет: вход не начат, и вторая попытка тоже, пока мост не запустят заново', async () => {
  // Настройку служба собирает перед каждым запуском, поэтому сначала советуем перезапустить, а не переставлять.
  const OPEN = /^Настройка моста неполная: чаты, куда приходят коды входа, в ней не закрыты\. Перезапустите программу/;
  const [id, other] = [await made('Открытый'), await made('Другой')];
  b.closed = BRIDGE_NEVER.tg!.filter((x) => x !== 'user:777000');
  await b.stop();
  await b.start();
  const was = starts();
  await begin(id);
  assert.match((await step(id, 'failed')).why!, OPEN);
  // Теперь тот же мост скажет, что чат закрыт: верить ему нельзя, в какой бы аккаунт ни входили.
  assert.ok(b.filter.has('user:777000'));
  for (const x of [id, other, id]) {
    await begin(x);
    assert.match((await step(x, 'failed')).why!, OPEN);
  }
  assert.equal(starts(), was, 'кода никто не видел');
  // Программу переставили: запрет в настройке есть, и мост запущен заново.
  b.closed = [...BRIDGE_NEVER.tg!];
  await b.stop();
  await new Promise((done) => setTimeout(done, 20));
  await b.start();
  await begin(other);
  await until(w.t, async () => (await login(other)).qr);
  await ok(w.t.admin.del(`/messengers/${other}/login`));
  await drop(id);
  await drop(other);
});

test('мост молчит о запретах: вход не начат', async () => {
  const id = await made('Молчит');
  const { deny } = patience;
  patience.deny = 300;
  b.hush = true;
  const was = starts();
  await begin(id);
  assert.match((await step(id, 'failed')).why!, /^Мост не подтвердил, что чаты с кодами входа закрыты/);
  assert.equal(starts(), was);
  b.hush = false;
  patience.deny = deny;
  // Молчание не приговор: следующая попытка проходит.
  await begin(id);
  await until(w.t, async () => (await login(id)).qr);
  await ok(w.t.admin.del(`/messengers/${id}/login`));
  await drop(id);
});

test('код входа от Телеграма, служебные аккаунты, боты, группы, каналы и сам с собой: в базе ни следа, мост получает запрет', async () => {
  const code = 'Login code: 54321';
  // Мост отдал чат, который должен был не заметить: второй заслон стоит в самой CRM.
  b.filter.clear();
  for (const [chat, x] of [['user:777000', { name: 'Telegram' }], ['user:42000', { name: 'Новая служба' }], [`user:${SHOP}`, { name: 'Магазин' }], ['user:61', { name: 'Помощник', bot: true }], ['chat:900', { group: 'Семья' }], ['channel:901', { group: 'Новости' }], ['channel:902:5', { group: 'Тема' }]] as const) {
    if ('bot' in x) await b.meet(chat, x);
    const r = await b.happen(SHOP, { chat, text: code, ...x });
    assert.equal(r.status, 403, chat);
    assert.equal(await talk(chat), undefined);
    assert.ok(b.filter.has(`${chat} ${SHOP}`), `${chat} закрыт и у моста`);
  }
  for (const x of b.closed) b.filter.add(x);
  await nowhere(code);
  assert.equal((await w.t.sql`select 1 from messenger_rooms`).length, 0);
  assert.equal((await w.t.sql`select 1 from notifications where phrase::text like '%777000%'`).length, 0);
});

test('о каналах и группах мост рассказывает так же, как о людях: ему отвечают «принято», а в базе их нет', async () => {
  const ghost = '@telegram_channel-4001:crm.local';
  const at = `/_matrix/client/v3/profile/${encodeURIComponent(ghost)}`;
  assert.equal((await b.ask('POST', '/_matrix/client/v3/register', { username: 'telegram_channel-4001' }, b.bot, { tries: 0 })).status, 200);
  const up = await b.ask('POST', '/_matrix/media/v3/upload?filename=avatar.jpg', undefined, ghost, { raw: Buffer.from('значок канала'), type: 'image/jpeg' });
  for (const [key, value] of [['displayname', 'Новости города'], ['avatar_url', up.body.content_uri], ['com.beeper.bridge.identifiers', ['telegram:city_news']]] as const) assert.equal((await b.ask('PUT', `${at}/${key}`, { [key]: value }, ghost, { tries: 0 })).status, 200, key);
  await nowhere('Новости города');
  await nowhere('city_news');
  assert.equal((await w.t.sql`select 1 from messenger_media`).length, 0, 'значок не хранится');
});

test('бот узнан позже первого сообщения: чат и переписка стёрты, администратору ничего не пришло', async () => {
  await b.says(SHOP, { chat: 'user:70', name: 'Скидки', text: 'Нажмите /start' });
  assert.ok(await talk('user:70'));
  const bells = (await w.t.sql`select count(*)::int as n from notifications where kind = 'error'`)[0].n;
  await b.meet('user:70', { name: 'Скидки', bot: true });
  assert.equal(await talk('user:70'), undefined);
  await nowhere('Нажмите /start');
  assert.ok(b.filter.has(`user:70 ${SHOP}`));
  assert.equal((await b.happen(SHOP, { chat: 'user:70', text: 'Ещё скидки' })).status, 404, 'комнаты больше нет');
  assert.equal((await w.t.sql`select count(*)::int as n from notifications where kind = 'error'`)[0].n, bells);
});

test('люди из групп стираются, а если такой человек напишет сам, имя и @имя возвращает мост', async () => {
  await b.meet('user:80', { name: 'Сосед по группе', nick: 'neighbour' });
  await b.says(SHOP, { chat: 'user:81', name: 'Клиент', text: 'Здравствуйте' });
  await w.t.sql`update messenger_people set seen_at = now() - interval '10 minutes'`;
  await forgetIdle(w.t.sql, tg, b.door, new Set());
  assert.deepEqual((await w.t.sql<{ id: string }[]>`select id from messenger_people where not bot order by id`).map((x) => x.id), ['@telegram_81:crm.local'], 'контактов телефона здесь не храним, собеседник остаётся');
  await b.says(SHOP, { chat: 'user:80', text: 'А теперь по делу' });
  const c = await talk('user:80');
  assert.deepEqual([c.name, c.label], ['Сосед по группе', '@neighbour']);
});

test('«Личное»: контакты спрашиваем у моста не чаще раза в десять минут, в базу они не попадают', async () => {
  const { t } = w;
  await b.person('user:90', { name: 'Мама', phone: '12025550190', nick: 'mama_90' });
  await b.person('user:91', { name: 'Брат' });
  await b.person('user:81', { name: 'Клиент' });
  await t.sql`delete from messenger_people where id in ('@telegram_90:crm.local', '@telegram_91:crm.local')`;
  const find = (q: string) => ok<PhoneContact[]>(t.admin.get(`/messengers/${shop}/contacts?q=${encodeURIComponent(q)}`));
  const asked = () => b.asked.filter((p) => p.endsWith('/contacts')).length;
  const was = asked();
  assert.deepEqual((await find('мам')).map((p) => [p.name, p.phone, p.nick, p.personal, p.inbox]), [['Мама', '+12025550190', 'mama_90', false, false]]);
  assert.deepEqual((await find('@mama')).map((p) => p.name), ['Мама']);
  assert.deepEqual((await find('5550190')).map((p) => p.name), ['Мама']);
  assert.deepEqual((await find('клиент')).map((p) => p.inbox), [true]);
  const [brother] = await find('Брат');
  assert.equal(asked(), was + 1);
  assert.equal((await t.sql`select 1 from messenger_people where id in ('@telegram_90:crm.local', '@telegram_91:crm.local')`).length, 0);
  // Ни телефон, ни @имя: подсказка называет и то, и другое.
  for (const body of [{ phones: ['123456'] }, { nicks: ['Мама'] }]) {
    const no = await t.admin.post(`/messengers/${shop}/personal`, body);
    assert.equal(no.status, 400);
    assert.match(Object.values(no.body.error.fields as Record<string, string>)[0], /не похоже ни на @имя, ни на телефон/);
  }
  // Маму вписали телефоном: номер её чата знает мост, и запрет сработает, даже если телефон она скрыла.
  await ok(t.admin.post(`/messengers/${shop}/personal`, { phones: ['+1 202 555 0190'], contacts: [brother.id] }));
  const list = await ok<PersonalChat[]>(t.admin.get(`/messengers/${shop}/personal`));
  assert.deepEqual(list.map((p) => [p.name, p.phone]).sort(), [['Брат', ''], ['Мама', '+12025550190']]);
  for (const chat of ['user:90', 'user:91']) assert.ok(b.filter.has(`${chat} ${SHOP}`));
  b.filter.delete(`user:90 ${SHOP}`);
  b.told.delete(b.ghost('user:90'));
  assert.equal((await b.happen(SHOP, { chat: 'user:90', name: 'Мама', text: 'Купи хлеба' })).status, 403);
  assert.deepEqual((await find('мама')).map((p) => p.personal), [true]);
});

test('сеанс завершили в «Устройствах»: сообщения ждут, администратор знает, а после входа сказано, за какое время смотреть в телефоне', async () => {
  const { t } = w;
  const d = await talk('user:81');
  await b.tell(userOf(shop), 'BAD_CREDENTIALS', { error: 'tg-logged-out' });
  const out = await numberView(t, shop);
  assert.deepEqual([out.state, out.why], ['out', 'Сеанс CRM завершён в «Устройствах» на телефоне, или Телеграм закрыл доступ. Войдите заново']);
  await ok(t.admin.post(`/inbox/${d.dialog_id}/messages`, { text: 'Дождётся входа' }));
  await settle(t);
  assert.ok(!b.got.some((e) => e.content?.body === 'Дождётся входа'));
  await t.sql`update messenger_accounts set since = '2027-01-01T10:00:00Z' where account_id = ${shop}`;
  b.logins.delete(userOf(shop));
  const back = await enter(t, b, shop, SHOP);
  assert.equal(back.login!.step, 'done');
  assert.match(back.login!.why!, /^Связи не было с 1 января.* до .*\. Сообщения за это время Телеграм сюда не отдаст: посмотрите их в телефоне$/);
  await until(t, async () => b.got.some((e) => e.content?.body === 'Дождётся входа'));
});

test('вошли в другой аккаунт: назван тот, что был, и чужая переписка сюда не попадёт', async () => {
  await b.tell(userOf(shop), 'BAD_CREDENTIALS', { error: 'tg-logged-out' });
  const mine = b.self;
  b.self = { name: 'Личный', phone: '12025550199' };
  const wrong = await enter(w.t, b, shop, '5550099');
  assert.deepEqual([wrong.login!.step, wrong.login!.why], ['other', 'В этом подключении раньше был другой аккаунт: @shop, а вошли в +12025550199. Войдите в прежний, а этот подключите отдельно']);
  await until(w.t, async () => !b.logins.has(userOf(shop)));
  b.self = mine;
  assert.equal((await enter(w.t, b, shop, SHOP)).state, 'on');
});

test('состояния моста: связь пропала сама, аккаунт удалён, причина неизвестна', async () => {
  const { t } = w;
  for (const [event, error, state, why] of [
    ['TRANSIENT_DISCONNECT', 'tg-client-dead', 'wait', /^Связь с Телеграмом пропала и восстанавливается сама/],
    ['TRANSIENT_DISCONNECT', 'tg-connectivity-error', 'wait', /^Связь с Телеграмом пропала/],
    ['BAD_CREDENTIALS', 'tg-user-deactivated', 'limited', /^Аккаунт удалён или заблокирован/],
    ['UNKNOWN_ERROR', 'tg-update-handler-stuck', 'failed', /Перезапустите его программу на странице «Каналы».*Код: tg-update-handler-stuck$/],
    ['UNKNOWN_ERROR', 'tg-get-difference-stuck', 'failed', /Код: tg-get-difference-stuck$/],
  ] as const) {
    await b.tell(userOf(shop), event, { error });
    const n = await numberView(t, shop);
    assert.equal(n.state, state, error);
    assert.match(n.why!, why);
  }
  await b.tell(userOf(shop), 'CONNECTED');
  assert.equal((await numberView(t, shop)).state, 'on');
});

test('один аккаунт официально и через мост: второе подключение не состоится в обоих порядках', async () => {
  const { t } = w;
  const [bot] = await t.sql`insert into telegram_bots (name, kind, username, archived_at) values ('Бот', 'client', 'shop_bot', now()) returning id`;
  const [official] = await t.sql`insert into channel_accounts (channel, account, name, data) values ('telegram_business', 'x', 'Официальный', '{}') returning id`;
  await t.sql`insert into telegram_business (bot_id, tg_id, connection, name, account_id) values (${bot.id}, 5550077, 'c1', 'Магазин', ${official.id})`;
  const id = await made('Дважды');
  await scan(id, '5550077');
  const no = await step(id, 'failed');
  assert.equal(no.why, 'Этот аккаунт уже подключён официально, здесь он называется «Официальный». Каждое сообщение пришло бы дважды. Отключите то подключение: на его карточке кнопка «Изменить», внизу окна «Отключить». Потом войдите снова');
  await until(t, async () => !b.logins.has(userOf(id)));
  // Отключили официальное: тот же аккаунт входит.
  await t.sql`update channel_accounts set archived_at = now() where id = ${official.id}`;
  await scan(id, '5550077');
  await step(id, 'done');
  await drop(id);
});

test('CRM восстановили из копии, а мост о чате помнит: комната возвращается, служебная нет', async () => {
  await w.t.sql`delete from messenger_rooms where id = ${roomOf('user:81', SHOP)}`;
  await b.says(SHOP, { chat: 'user:81', text: 'Я снова здесь' });
  assert.ok(await talk('user:81'));
  const r = await b.ask('PUT', `${b.at('user:777000', SHOP)}/send/m.room.message/zz1`, { msgtype: 'm.text', body: 'Login code: 11111' }, b.ghost('user:777000'), { tries: 0 });
  assert.equal(r.status, 404);
  await nowhere('11111');
});
