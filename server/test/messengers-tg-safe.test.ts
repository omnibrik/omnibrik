// Телеграм с обычного аккаунта: чего не должно случиться. Письма ботов у сотрудников, пропавшие снимки с телефона, лишние запросы к Телеграму, выдуманные диалоги, забытые ограничения и вход мимо закрытых чатов.
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import type { ClientMessage, DialogDetail } from '@crm/shared/talk';
import { BRIDGE_NEVER } from '@crm/shared/upgrade/bridges';
import { loginsIdle } from '../src/modules/messengers/login.ts';
import { tg } from '../src/modules/messengers/nets/tg.ts';
import { forgetIdle, forgetPeople } from '../src/modules/messengers/people.ts';
import { closeLines } from '../src/modules/messengers/serve.ts';
import { watchRooms } from '../src/modules/messengers/take.ts';
import { ok, settle, world, type World } from './channels-kit.ts';
import { connectNumber, enter, FakeBridge, numberView, roomOf, until, userOf } from './messengers-kit.ts';
import { upload } from './talk-kit.ts';

const OWN = '5550001';
const RULES = { perMinute: 1000, first: true, firstDaily: 100 };
const b = new FakeBridge(undefined, 'tg');
let w: World;
let shop = '';
before(async () => {
  b.install();
  await b.start();
  w = await world();
  await settle(w.t);
  b.self = { name: 'Магазин', username: 'shop' };
  shop = await connectNumber(w.t, b, 'Телеграм', OWN, RULES);
});
after(async () => {
  await w?.t.close();
  await b.remove();
});
/** Просьбы подождать из прошлой проверки следующей не касаются. */
beforeEach(async () => {
  b.fate = 'ok';
  await w.t.sql`update messenger_accounts set quiet_until = null, cold_until = null`;
});

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const chatOf = (n: number) => `user:${60000 + n}`;
const dialogOf = async (chat: string): Promise<string | undefined> => (await w.t.sql`select dialog_id from contacts where channel = 'telegram_bridge' and address = ${chat}`)[0]?.dialog_id;
async function hello(n: number, more: object = {}): Promise<{ id: string; event: string; chat: string }> {
  const chat = chatOf(n);
  const event = await b.says(OWN, { chat, name: `Клиент ${n}`, text: 'Здравствуйте', ...more });
  return { id: (await dialogOf(chat))!, event, chat };
}
const reply = (id: string, body: Record<string, unknown>) => ok<{ id: string }>(w.t.admin.post(`/inbox/${id}/messages`, body));
const look = async (id: string): Promise<DialogDetail> => ok(w.t.admin.get(`/inbox/${id}`));
const ours = async (id: string): Promise<ClientMessage[]> => (await look(id)).messages.filter((m) => !m.incoming);
const shown = async (id: string) => (await ours(id)).map((m) => [m.files[0]?.name ?? m.text, m.status, !!m.byPhone]);
const row = async (id: string) => (await w.t.sql`select status, error, attempts, next_at from client_messages where id = ${id}`)[0];
const become = (id: string, ...status: string[]) => until(w.t, async () => { const m = await row(id); return m && status.includes(m.status) && m; });
const got = (chat: string) => b.got.filter((e) => e.room_id === roomOf(chat, OWN) && e.type === 'm.room.message');
const jpeg = (words: string) => ({ name: 'image.jpg', mime: 'image/jpeg', data: Buffer.from(words) });
const photo = (name: string) => upload(w.t, w.t.admin, name, 'image/jpeg');
/** Мост упал и поднялся: о том, что не успел записать, он больше не помнит. */
async function restart(): Promise<void> {
  await b.stop();
  await sleep(5);
  await b.start();
}
/** Прошло десять минут, и уборка стёрла карточки тех, с кем чата нет. */
async function clean(): Promise<void> {
  await w.t.sql`update messenger_people set seen_at = least(seen_at, now() - interval '11 minutes')`;
  await forgetIdle(w.t.sql, tg, b.door, new Set());
}
const wait = (seconds: number) => ({ info: `rpc error code 420: FLOOD_WAIT (${seconds})` });

// ——— Боты ———

test('бота CRM узнаёт и после уборки карточек, и после последнего выхода: его письма с кодами к сотрудникам не попадают', async () => {
  const { sql } = w.t;
  await b.meet(chatOf(1), { name: 'Доставка', nick: 'delivery_bot', bot: true });
  await b.meet(chatOf(2), { name: 'Прохожий', nick: 'passer_by' });
  await clean();
  assert.deepEqual((await sql`select bot, profile, phone, nick from messenger_people where id = ${b.ghost(chatOf(1))}`)[0], { bot: true, profile: { 'com.beeper.bridge.is_network_bot': true }, phone: null, nick: null }, 'остался только признак');
  assert.equal((await sql`select 1 from messenger_people where id = ${b.ghost(chatOf(2))}`).length, 0, 'посторонний человек стёрт целиком');
  // Второй раз мост о боте не расскажет: для него ничего не изменилось.
  const comes = async (me: boolean) => { b.filter.delete(`${chatOf(1)} ${OWN}`); return b.happen(OWN, { chat: chatOf(1), me, text: me ? 'Мой вопрос боту' : 'Код подтверждения 4821' }); };
  for (const me of [false, true]) assert.equal((await comes(me)).status, 403);
  await forgetPeople(sql, tg);
  for (const me of [false, true]) assert.equal((await comes(me)).status, 403);
  await clean();
  assert.equal((await comes(false)).status, 403, 'признак не стирается и потом');
  assert.equal(await dialogOf(chatOf(1)), undefined);
  assert.equal((await sql`select 1 from client_messages where text in ('Код подтверждения 4821', 'Мой вопрос боту')`).length, 0);
});

test('базу вернули из копии, и признака бота в ней нет: решает @имя, а живой человек с похожим именем остаётся клиентом', async () => {
  const { sql } = w.t;
  await b.meet(chatOf(3), { name: 'Банк', nick: 'bank_codes_bot', bot: true });
  await b.meet(chatOf(4), { name: 'Таябот', nick: 'taya_talbot' });
  await sql`delete from messenger_people where id = ${b.ghost(chatOf(3))}`;
  assert.equal((await b.happen(OWN, { chat: chatOf(3), text: 'Код 7310' })).status, 403);
  // О человеке мост прямо сказал, что он не бот: это важнее окончания имени, и уборка этого не забывает.
  await clean();
  await b.says(OWN, { chat: chatOf(4), text: 'Сколько стоит?' });
  assert.equal((await look((await dialogOf(chatOf(4)))!)).messages[0].text, 'Сколько стоит?');
});

// ——— Сообщения с телефона ———

test('Телеграм не принял снимок из CRM, а с телефона отправили другой: записаны оба, и неушедший отправленным не стал', async () => {
  const d = await hello(10);
  b.fate = { info: 'rpc error code 400: IMAGE_PROCESS_FAILED' };
  const { id } = await reply(d.id, { text: '', files: [await photo('чертёж.jpg')] });
  await become(id, 'failed');
  b.fate = 'ok';
  await b.says(OWN, { chat: d.chat, me: true, file: jpeg('совсем другой снимок') });
  assert.deepEqual(await shown(d.id), [['чертёж.jpg', 'failed', false], ['Фото.jpg', 'sent', true]]);
});

test('снимок из CRM ещё загружается, а с телефона ушёл другой: в диалоге два сообщения, а не одно', async () => {
  const d = await hello(11);
  b.fate = 'silent';
  await reply(d.id, { text: '', files: [await photo('из CRM.jpg')] });
  const [e] = await until(w.t, async () => got(d.chat).length === 1 && got(d.chat));
  await b.says(OWN, { chat: d.chat, me: true, file: jpeg('снято телефоном') });
  await b.check(e, 'BRIDGE', 'SUCCESS');
  await b.check(e, 'REMOTE', 'SUCCESS');
  await settle(w.t);
  assert.deepEqual(await shown(d.id), [['из CRM.jpg', 'sent', false], ['Фото.jpg', 'sent', true]]);
});

test('мост упал посреди отправки снимка, а до Телеграма он дошёл: пережатый снимок узнан, и второго в диалоге нет', async () => {
  const d = await hello(12);
  b.fate = 'silent';
  const { id } = await reply(d.id, { text: '', files: [await photo('смета.jpg')] });
  await until(w.t, async () => got(d.chat).length === 1);
  await restart();
  await b.says(OWN, { chat: d.chat, me: true, file: jpeg('тот же снимок, но пережатый') });
  await become(id, 'sent');
  assert.deepEqual(await shown(d.id), [['смета.jpg', 'sent', false]]);
});

// ——— Телеграм просит подождать ———

test('Телеграм попросил подождать: молчит весь аккаунт, остальные ответы ждут своей очереди и уходят сами', async () => {
  const list = [];
  for (let n = 20; n < 26; n++) list.push(await hello(n));
  b.fate = wait(30);
  const one = await reply(list[0].id, { text: 'Первый' });
  await until(w.t, async () => (await w.t.sql`select 1 from messenger_accounts where account_id = ${shop} and quiet_until > now() + interval '20 seconds'`).length);
  const was = b.got.length;
  const rest = [];
  for (const d of list.slice(1)) rest.push((await reply(d.id, { text: 'Следующий' })).id);
  await settle(w.t);
  await sleep(300);
  await settle(w.t);
  assert.equal(b.got.length, was, 'за это время к Телеграму не ушло ничего');
  for (const id of [one.id, ...rest]) assert.equal((await row(id)).status, 'queued');
  // Срок вышел: ни нажимать, ни повторять ничего не нужно.
  b.fate = 'ok';
  await w.t.sql`update messenger_accounts set quiet_until = now() where account_id = ${shop}`;
  await w.t.sql`update client_messages set next_at = least(next_at, now()) where status = 'queued'`;
  for (const id of [one.id, ...rest]) await become(id, 'sent');
  assert.equal(b.got.length, was + list.length);
});

test('ждать просили двадцать минут: сказано на карточке аккаунта, а ответы в других диалогах не пропадают', async () => {
  const [d, other] = [await hello(30), await hello(31)];
  b.fate = wait(1200);
  await become((await reply(d.id, { text: 'Надолго' })).id, 'failed');
  await until(w.t, async () => (await numberView(w.t, shop)).why);
  const n = await numberView(w.t, shop);
  assert.deepEqual([n.state, n.cold], ['on', undefined]);
  assert.match(n.why!, /^Телеграм просит подождать до (\d+ .+ )?\d\d:\d\d: обращений было слишком много\. До этого времени отсюда ничего не уходит, а сообщения ждут и уйдут сами$/);
  const was = b.got.length;
  const { id } = await reply(other.id, { text: 'Подожду' });
  await until(w.t, async () => /^Телеграм просит подождать до (\d+ .+ )?\d\d:\d\d$/.test((await row(id)).error ?? ''));
  assert.deepEqual([(await row(id)).status, b.got.length], ['queued', was]);
});

test('повторы после просьбы подождать рассылкой не считаются: отправка аккаунта не остановлена', async () => {
  const { t } = w;
  await ok(t.admin.patch(`/channels/accounts/${shop}`, { perMinute: 5 }));
  // Отправленное в прежних проверках к этой минуте не относится.
  await t.sql`delete from hits where key like 'channel:telegram_bridge:%'`;
  const list = [];
  for (let n = 40; n < 44; n++) list.push(await hello(n));
  b.fate = wait(2);
  const ids: string[] = [];
  for (const d of list) ids.push((await reply(d.id, { text: 'Ответ' })).id);
  /** Срок вышел, и очередь пробует снова. */
  const next = async () => { await t.sql`update messenger_accounts set quiet_until = null`; await t.sql`update client_messages set next_at = now() where status = 'queued'`; };
  await until(t, async () => { await next(); return b.got.filter((e) => e.content?.body === 'Ответ').length > 5; });
  b.fate = 'ok';
  await until(t, async () => { await next(); return !(await t.sql`select 1 from client_messages where id = any(${ids}) and status in ('queued', 'sending')`).length; });
  assert.equal((await t.sql`select paused_at from channel_accounts where id = ${shop}`)[0].paused_at, null);
  await ok(t.admin.patch(`/channels/accounts/${shop}`, { perMinute: 1000 }));
});

test('из двух частей первую попросили отложить, вторая дошла: сообщение не отказ, и первая уходит сама', async () => {
  const d = await hello(50);
  const pdf = (name: string) => upload(w.t, w.t.admin, name, 'application/pdf');
  const files = [await pdf('а.pdf'), await pdf('б.pdf')];
  // Отвечаем за мост сами: первой посылке «подождите», второй «принято».
  b.fate = 'silent';
  const { id } = await reply(d.id, { text: 'Два файла', files });
  const [a, c] = await until(w.t, async () => got(d.chat).length === 2 && got(d.chat));
  await b.check(c, 'REMOTE', 'SUCCESS');
  await b.check(a, 'REMOTE', 'PERM_FAILURE', 'rpc error code 420: FLOOD_WAIT (4)');
  b.fate = 'ok';
  assert.deepEqual([(await row(id)).status, (await row(id)).error], ['queued', null]);
  await w.t.sql`update messenger_accounts set quiet_until = null`;
  await w.t.sql`update client_messages set next_at = now() where id = ${id}`;
  await become(id, 'sent');
  assert.deepEqual(got(d.chat).map((e) => e.content.filename), ['а.pdf', 'б.pdf', 'а.pdf'], 'дошедшая часть второй раз не уходит');
});

// ——— Чаты, в которых никто не писал ———

test('базу вернули из копии, а клиент просто прочитал или печатает: диалога и уведомлений из этого не выходит', async () => {
  const { sql } = w.t;
  const list = [await hello(60), await hello(61)];
  for (const d of list) {
    await sql`delete from messenger_events where room_id = ${roomOf(d.chat, OWN)}`;
    await sql`delete from messenger_rooms where id = ${roomOf(d.chat, OWN)}`;
    await sql`delete from client_messages where dialog_id = ${d.id}`;
    await sql`delete from contacts where dialog_id = ${d.id}`;
    await sql`delete from dialogs where id = ${d.id}`;
  }
  const bells = async () => (await sql`select count(*)::int as n from notifications`)[0].n as number;
  const was = await bells();
  assert.equal((await b.reads(OWN, list[0].chat, '$old')).status, 200);
  assert.equal((await b.ask('PUT', `${b.at(list[1].chat, OWN)}/typing/${encodeURIComponent(b.ghost(list[1].chat))}`, { typing: true, timeout: 5000 }, b.ghost(list[1].chat))).status, 200);
  await sql`update messenger_rooms set created_at = now() - interval '1 hour' where chat = any(${list.map((d) => d.chat)})`;
  await watchRooms(sql, tg);
  await settle(w.t);
  for (const d of list) assert.equal(await dialogOf(d.chat), undefined);
  assert.equal(await bells(), was);
  // Написал по-настоящему: диалог появляется как обычно.
  await b.says(OWN, { chat: list[0].chat, text: 'А вот и вопрос' });
  assert.equal((await look((await dialogOf(list[0].chat))!)).messages.length, 1);
});

test('первое сообщение скачивалось дольше десяти минут: запись «посмотрите в телефоне» уходит, когда оно пришло, и остаётся, если пришло другое', async () => {
  const { sql } = w.t;
  const opened = Date.now() - 11 * 60_000;
  for (const n of [70, 71]) {
    await b.open(chatOf(n), OWN, { name: 'С видео' });
    await sql`update messenger_rooms set created_at = ${new Date(opened)} where chat = ${chatOf(n)}`;
  }
  await watchRooms(sql, tg);
  const texts = async (n: number) => (await look((await dialogOf(chatOf(n)))!)).messages.map((m) => m.files[0]?.name ?? m.text);
  const NOTE = 'Этот человек написал, пока CRM была не на связи. Само сообщение посмотрите в телефоне';
  assert.deepEqual([await texts(70), await texts(71)], [[NOTE], [NOTE]]);
  await b.says(OWN, { chat: chatOf(70), ts: opened - 2000, file: { name: 'video.mp4', mime: 'video/mp4', data: Buffer.from('видео') } });
  await b.says(OWN, { chat: chatOf(71), text: 'Вы тут?' });
  assert.deepEqual([await texts(70), await texts(71)], [['Видео.mp4'], [NOTE, 'Вы тут?']]);
});

// ——— Ограничения аккаунта ———

test('аккаунт подключили заново под другим названием: о сроках и о заморозке Телеграма CRM помнит', async () => {
  const { t } = w;
  const again = async (name: string): Promise<string> => {
    const { id } = await ok<{ id: string }>(t.admin.post('/channels/accounts', { channel: 'telegram_bridge', name, data: { calls: 'wait' }, ...RULES }));
    await enter(t, b, id, OWN);
    return id;
  };
  const d = await hello(80);
  b.fate = { info: 'rpc error code 400: PEER_FLOOD' };
  await become((await reply(d.id, { text: 'Раз' })).id, 'failed');
  b.fate = wait(1200);
  await become((await reply(d.id, { text: 'Два' })).id, 'failed');
  await until(t, async () => (await t.sql`select 1 from messenger_accounts where account_id = ${shop} and cold_until > now() and quiet_until > now()`).length);
  const second = await again('Телеграм второй');
  const [now] = await t.sql`select cold_until > now() + interval '23 hours' as cold, quiet_until > now() + interval '15 minutes' as quiet, state from messenger_accounts where account_id = ${second}`;
  assert.deepEqual(now, { cold: true, quiet: true, state: 'on' });
  assert.equal((await t.sql`select 1 from messenger_accounts where own = ${OWN} and account_id <> ${second}`).length, 0, 'прежнее подключение этим аккаунтом больше не считается');

  b.fate = { info: 'rpc error code 420: FROZEN_METHOD_INVALID' };
  await t.sql`update messenger_accounts set quiet_until = null, cold_until = null`;
  await become((await reply(d.id, { text: 'Три' })).id, 'failed');
  await until(t, async () => (await numberView(t, second)).state === 'limited');
  b.fate = 'ok';
  shop = await again('Телеграм третий');
  const frozen = await numberView(t, shop);
  assert.deepEqual([frozen.state, frozen.login?.step], ['limited', 'done']);
  assert.match(frozen.why!, /^Телеграм заморозил этот аккаунт/);
  await ok(t.admin.post(`/channels/accounts/${shop}/check`));
  assert.equal((await numberView(t, shop)).state, 'on');
});

// ——— Вход ———

test('чат с кодами входа в настройке моста не закрыт: не войдут ни двое разом, ни тот, кто остановил вход и начал снова', async () => {
  const { t } = w;
  const made = async (name: string) => (await ok<{ id: string }>(t.admin.post('/channels/accounts', { channel: 'telegram_bridge', name, data: { calls: 'wait' } }))).id;
  const begin = (id: string) => ok(t.admin.post(`/messengers/${id}/login`, { agree: 1 }));
  const end = (id: string) => until(t, async () => { const l = (await numberView(t, id)).login!; return l.step !== 'starting' && l; });
  const starts = () => b.asked.filter((p) => p.includes('/login/start/')).length;
  const [one, two] = [await made('Первый разом'), await made('Второй разом')];
  const was = starts();
  b.closed = BRIDGE_NEVER.tg!.filter((x) => x !== 'user:777000');
  await restart();
  await Promise.all([begin(one), begin(two)]);
  for (const id of [one, two]) { const l = await end(id); assert.equal(l.step, 'failed'); assert.match(l.why!, /^Настройка моста неполная/); }
  // Мост запустили заново, а настройка та же. Вход остановили, пока мост ещё отвечал о чатах: его ответ всё равно услышан.
  await restart();
  await begin(one);
  await until(t, async () => b.filter.has('user:777000') || (await numberView(t, one)).login!.step !== 'starting');
  await t.admin.del(`/messengers/${one}/login`);
  await until(t, async () => (await t.sql`select 1 from messenger_accounts where login ? 'open' and account_id = ${one}`).length);
  await begin(two);
  assert.equal((await end(two)).step, 'failed');
  assert.equal(starts(), was, 'кода моста не просили ни разу');
  b.closed = [...BRIDGE_NEVER.tg!];
  await restart();
  await begin(two);
  assert.equal((await until(t, async () => { const l = (await numberView(t, two)).login!; return ['qr', 'failed'].includes(l.step) && l; })).step, 'qr', 'настройку исправили: входить можно');
  for (const id of [one, two]) await ok(t.admin.del(`/channels/accounts/${id}`));
});

test('сервер останавливают, пока на экране код: вход отменён и на мосте, и остановка его не ждёт', async () => {
  const { t } = w;
  const { id } = await ok<{ id: string }>(t.admin.post('/channels/accounts', { channel: 'telegram_bridge', name: 'Не успели', data: { calls: 'wait' } }));
  await ok(t.admin.post(`/messengers/${id}/login`, { agree: 1 }));
  await until(t, async () => (await numberView(t, id)).login?.qr && b.waiting());
  // Так закрывается приложение: соединение у него обёрнуто, и узнать в нём своё обязана сама CRM.
  await closeLines(t.app.sql);
  await Promise.race([loginsIdle(), sleep(5000).then(() => assert.fail('вход так и не закончился'))]);
  assert.match(b.asked.at(-1)!, /\/login\/cancel\//);
  // Сокет открывает следующий, кто возьмётся за дело, а начатый вход ждать уже некого.
  assert.equal((await until(t, async () => { const l = (await numberView(t, id)).login!; return l.step !== 'qr' && l; })).step, 'expired');
  await ok(t.admin.del(`/channels/accounts/${id}`));
});

test('с риском согласились: CRM помнит это и без кода, а с прежним предупреждением согласиться нельзя', async () => {
  const { t } = w;
  const { id } = await ok<{ id: string }>(t.admin.post('/channels/accounts', { channel: 'telegram_bridge', name: 'Потом', data: { calls: 'wait' } }));
  assert.equal((await numberView(t, id)).agreed, null);
  const old = await t.admin.post(`/messengers/${id}/agree`, { agree: 0 });
  assert.deepEqual([old.status, old.body.error.message], [400, 'Предупреждение изменилось. Прочитайте его заново и согласитесь']);
  assert.equal((await w.seller.post(`/messengers/${id}/agree`, { agree: 1 })).status, 403);
  await ok(t.admin.post(`/messengers/${id}/agree`, { agree: 1 }));
  const n = await numberView(t, id);
  assert.deepEqual([n.agreed?.version, n.agreed?.by, n.state, n.login], [1, t.admin.id, 'new', null]);
  await ok(t.admin.del(`/channels/accounts/${id}`));
});

test('служебные чаты Телеграма одни и те же для моста и для CRM', () => {
  for (const chat of BRIDGE_NEVER.tg!) assert.equal(tg.unwanted({ chat, own: OWN, direct: true, phone: '' }), 'service', chat);
  for (const id of [42777, 489001, 333000, 999000]) assert.equal(tg.unwanted({ chat: `user:${id}`, own: OWN, direct: true, phone: '' }), 'service', String(id));
  for (const id of [4244000, 5550002]) assert.equal(tg.unwanted({ chat: `user:${id}`, own: OWN, direct: true, phone: '' }), null, String(id));
  assert.ok(userOf(shop));
});
