// Телеграм с обычного аккаунта: что уходит. Одно сообщение на одно нажатие, отказы Телеграма словами, пределы и кому можно написать первым.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import type { ClientMessage, DialogDetail, RowContact } from '@crm/shared/talk';
import { config } from '../src/config.ts';
import { tg } from '../src/modules/messengers/nets/tg.ts';
import { ok, settle, world, type World } from './channels-kit.ts';
import { connectNumber, FakeBridge, numberView, opus, roomOf, until, userOf } from './messengers-kit.ts';
import { upload } from './talk-kit.ts';

const OWN = '5550001';
const b = new FakeBridge(undefined, 'tg');
let w: World;
let shop = '';
before(async () => {
  b.install();
  await b.start();
  w = await world();
  await settle(w.t);
  b.self = { name: 'Магазин', username: 'shop' };
  shop = await connectNumber(w.t, b, 'Телеграм', OWN, { perMinute: 1000, first: true, firstDaily: 100 });
});
after(async () => {
  assert.equal(b.broken, '', 'такого запроса настоящий мост не пережил бы');
  await w?.t.close();
  await b.remove();
});

const chatOf = (n: number) => `user:${80000 + n}`;
const room = (chat: string) => roomOf(chat, OWN);
const dialogOf = async (chat: string): Promise<string> => (await w.t.sql`select dialog_id from contacts where channel = 'telegram_bridge' and address = ${chat}`)[0]?.dialog_id;
async function hello(n: number, more: object = {}): Promise<{ id: string; event: string; chat: string }> {
  const chat = chatOf(n);
  const event = await b.says(OWN, { chat, name: `Клиент ${n}`, text: 'Здравствуйте', ...more });
  return { id: await dialogOf(chat), event, chat };
}
const reply = (id: string, body: Record<string, unknown>) => ok<{ id: string }>(w.t.admin.post(`/inbox/${id}/messages`, body));
const look = async (id: string): Promise<DialogDetail> => ok(w.t.admin.get(`/inbox/${id}`));
const message = async (dialog: string, id: string): Promise<ClientMessage> => (await look(dialog)).messages.find((m) => m.id === id)!;
const become = (dialog: string, id: string, ...status: string[]) => until(w.t, async () => { const m = await message(dialog, id); return m && status.includes(m.status) && m; });
const got = (chat: string, type = 'm.room.message') => b.got.filter((e) => e.room_id === room(chat) && e.type === type);
/** Пауза, о которой сервис просил весь аккаунт, прошла. */
const calm = () => w.t.sql`update messenger_accounts set quiet_until = null where account_id = ${shop}`;
/** Пауза, которую назначил сервис, прошла. */
const hurry = async (id: string) => { await calm(); await w.t.sql`update client_messages set next_at = now() where id = ${id} and status = 'queued'`; };
async function stranger(address: string): Promise<string> {
  const [d] = await w.t.sql`insert into dialogs (name) values (${address}) returning id`;
  await w.t.sql`insert into contacts (dialog_id, channel, account, address, label) values (${d.id}, 'telegram_bridge', ${shop}, ${address}, ${address.replace('phone:', '+').replace('nick:', '@')})`;
  return d.id;
}
/** Пишем первыми по телефону или @имени. */
async function first(address: string, text = 'Здравствуйте, это магазин'): Promise<{ dialog: string; id: string }> {
  const dialog = await stranger(address);
  return { dialog, id: (await reply(dialog, { text })).id };
}

test('ответ: «отправлено» и сразу «прочитано», «доставлено» в Телеграме не бывает; прочитанное клиентом отмечено и у него', async () => {
  const d = await hello(1);
  const { id } = await reply(d.id, { text: 'Добрый день' });
  await become(d.id, id, 'sent');
  const [e] = got(d.chat);
  assert.match(e.event_id, /^~txn:network:[1-9]\d{0,18}$/);
  assert.deepEqual([e.sender, e.content], [userOf(shop), { msgtype: 'm.text', body: 'Добрый день' }]);
  await until(w.t, async () => b.passing.some((x) => x.type === 'm.receipt' && x.room_id === room(d.chat) && d.event in x.content));
  await b.reads(OWN, d.chat, e.event_id);
  assert.equal((await message(d.id, id)).status, 'read');
});

test('номер посылки: один и тот же у повтора, разный у частей, помещается в 63 бита', () => {
  const id = '0198c8a0-0000-7000-8000-000000000001';
  const list = Array.from({ length: 300 }, (_, i) => tg.txn(id, i));
  assert.equal(new Set(list).size, 300);
  assert.ok(list.every((x) => BigInt(x) > 0n && BigInt(x) < 2n ** 63n));
  assert.equal(tg.txn(id, 7), list[7]);
});

test('прошлая попытка дошла, а ответ потерялся: повтор уходит с тем же числом, и это «отправлено», а не ошибка', async () => {
  const d = await hello(2);
  b.fate = 'silent';
  const { id } = await reply(d.id, { text: 'Дошло ли?' });
  await until(w.t, async () => got(d.chat).length === 1);
  b.reached.push(got(d.chat)[0].event_id);
  await w.t.sql`update client_messages set next_at = now() - interval '1 second' where id = ${id}`;
  assert.equal((await become(d.id, id, 'failed')).unsure, true);
  b.fate = 'ok';
  await ok(w.t.admin.post(`/inbox/messages/${id}/retry`));
  assert.equal((await become(d.id, id, 'sent')).error, null);
  const sent = got(d.chat);
  assert.deepEqual([sent.length, sent[0].event_id === sent[1].event_id], [2, true]);
  // Мост номера этого сообщения не знает и присылает его как новое, с телефона. В переписке оно по-прежнему одно.
  const echo = await b.says(OWN, { chat: d.chat, me: true, text: 'Дошло ли?' });
  const all = (await look(d.id)).messages.filter((m) => !m.incoming);
  assert.deepEqual([all.length, all[0].id, all[0].byPhone], [1, id, undefined]);
  // И исправить его можно: правка уходит под номером, который знает мост.
  await ok(w.t.admin.patch(`/inbox/messages/${id}`, { text: 'Дошло!' }));
  await until(w.t, async () => (await message(d.id, id)).text === 'Дошло!');
  assert.equal(got(d.chat).at(-1)!.content['m.relates_to'].event_id, echo);
  await b.reads(OWN, d.chat, echo);
  assert.equal((await message(d.id, id)).status, 'read');
  // Тот же текст с телефона позже это уже другое сообщение.
  await b.says(OWN, { chat: d.chat, me: true, text: 'Дошло ли?' });
  assert.equal((await look(d.id)).messages.filter((m) => !m.incoming).length, 2);
});

test('эхо пришло раньше повтора: сообщение отправлено, второй раз оно не уходит', async () => {
  const d = await hello(3);
  b.fate = 'silent';
  const { id } = await reply(d.id, { text: 'Смета', files: [await upload(w.t, w.t.admin, 'смета.pdf', 'application/pdf')] });
  await until(w.t, async () => got(d.chat).length === 1);
  const file = (await w.t.sql`select f.path from files f join client_files x on x.file_id = f.id where x.message_id = ${id}`)[0].path;
  // Своё сообщение мост забывает, только если упал посреди отправки. Пока он жив, такое же сообщение с телефона это другое сообщение.
  await b.stop();
  await new Promise((done) => setTimeout(done, 5));
  await b.start();
  await b.says(OWN, { chat: d.chat, me: true, file: { name: 'смета.pdf', mime: 'application/pdf', data: readFileSync(join(config.dataDir, 'files', file)), caption: 'Смета' } });
  await become(d.id, id, 'sent');
  b.fate = 'ok';
  await settle(w.t);
  assert.equal(got(d.chat).length, 1);
  assert.equal((await look(d.id)).messages.filter((m) => !m.incoming).length, 1);
  // Другой файл с тем же названием за своё сообщение не сойдёт.
  await b.says(OWN, { chat: d.chat, me: true, file: { name: 'смета.pdf', mime: 'application/pdf', data: Buffer.from('другая'), caption: 'Смета' } });
  assert.equal((await look(d.id)).messages.filter((m) => !m.incoming).length, 2);
});

test('Телеграм просит подождать: короткое ожидание проходит само, о длинном сказано, до какого времени', async () => {
  const d = await hello(4);
  b.fate = { info: 'rpc error code 420: FLOOD_WAIT (23)' };
  const { id } = await reply(d.id, { text: 'Подождёт' });
  await until(w.t, async () => (await w.t.sql`select 1 from client_messages where id = ${id} and status = 'queued' and next_at > now() + interval '15 seconds'`).length);
  assert.equal((await message(d.id, id)).error, null, 'на экране оно просто отправляется');
  b.fate = 'ok';
  await hurry(id);
  await become(d.id, id, 'sent');
  // Три раза подряд: дальше решает человек.
  b.fate = { info: 'failed to send: rpc error code 420: FLOOD_WAIT (5)' };
  const more = await reply(d.id, { text: 'Снова и снова' });
  const end = await until(w.t, async () => { await hurry(more.id); const m = await message(d.id, more.id); return m.status === 'failed' && m; });
  assert.equal(end.error, 'Телеграм просит писать реже. Подождите минуту и нажмите «Повторить»');
  assert.equal(got(d.chat).filter((e) => e.content.body === 'Снова и снова').length, 3);
  b.fate = { info: 'rpc error code 420: FLOOD_WAIT (1200)' };
  const long = await reply(d.id, { text: 'Надолго' });
  assert.match((await become(d.id, long.id, 'failed')).error!, /^Телеграм просит подождать до (\d+ .+ )?\d\d:\d\d\. Потом нажмите «Повторить»$/);
  await calm();
  b.fate = { info: 'rpc error code 420: FLOOD_WAIT (259200)' };
  const days = await reply(d.id, { text: 'На дни' });
  assert.match((await become(d.id, days.id, 'failed')).error!, /^Телеграм просит подождать до \d+ [а-я]+/);
  b.fate = 'ok';
  await calm();
});

test('Телеграм просил весь аккаунт подождать, и ответов набралось больше предела: уходят по очереди, отправка не остановлена', async () => {
  const list = [];
  for (let i = 70; i < 75; i++) list.push(await hello(i));
  await ok(w.t.admin.patch(`/channels/accounts/${shop}`, { perMinute: 3 }));
  await w.t.sql`update messenger_accounts set quiet_until = now() + interval '20 minutes' where account_id = ${shop}`;
  for (const d of list) await reply(d.id, { text: 'Дождались' });
  await settle(w.t);
  const gone = () => b.got.filter((e) => e.content?.body === 'Дождались').length;
  const next = async () => { await w.t.sql`update hits set until = now() - interval '1 second' where key = ${`channel:telegram_bridge:${shop}`}`; await w.t.sql`update client_messages set next_at = now() where status = 'queued'`; };
  assert.equal(gone(), 0);
  await calm();
  await next();
  await until(w.t, async () => gone() >= 3);
  await settle(w.t);
  assert.equal(gone(), 3);
  assert.equal((await w.t.sql`select paused_at from channel_accounts where id = ${shop}`)[0].paused_at, null);
  await next();
  await until(w.t, async () => gone() === 5);
  await ok(w.t.admin.patch(`/channels/accounts/${shop}`, { perMinute: 1000 }));
});

test('отказы Телеграма названы словами, английских кодов в известных случаях нет', async () => {
  const d = await hello(5);
  for (const [code, text] of [
    ['403: USER_PRIVACY_RESTRICTED', /^Этот человек принимает сообщения не от всех/], ['406: PRIVACY_PREMIUM_REQUIRED', /не от всех/], ['403: ALLOW_PAYMENT_REQUIRED', /не от всех/],
    ['400: INPUT_USER_DEACTIVATED', /^Клиент удалил свой аккаунт в Телеграме$/], ['400: USER_IS_BLOCKED', /заблокировал ваш аккаунт/], ['400: YOU_BLOCKED_USER', /заблокирован в вашем Телеграме/],
    ['400: VOICE_MESSAGES_FORBIDDEN', /не принимает голосовые/], ['400: IMAGE_PROCESS_FAILED', /не принял этот файл/], ['401: AUTH_KEY_UNREGISTERED', /не на связи/],
  ] as const) {
    b.fate = { info: `rpc error code ${code}` };
    const { id } = await reply(d.id, { text: code });
    const m = await become(d.id, id, 'failed');
    assert.match(m.error!, text);
    assert.ok(!/[A-Z_]{5,}/.test(m.error!), m.error!);
  }
  b.fate = { info: 'rpc error code 400: SOMETHING_NEW' };
  const { id } = await reply(d.id, { text: 'Новый отказ' });
  assert.equal((await become(d.id, id, 'failed')).error, 'Телеграм отказал. Код: SOMETHING_NEW');
  b.fate = 'ok';
  assert.equal((await numberView(w.t, shop)).state, 'on', 'это о клиенте, а не об аккаунте');
});

test('4097 знаков не уходят, а ровно 4096 уходят целиком', async () => {
  const d = await hello(6);
  const no = await w.t.admin.post(`/inbox/${d.id}/messages`, { text: 'я'.repeat(4097) });
  assert.deepEqual([no.status, no.body.error.message], [400, 'Сообщение слишком длинное для канала «Телеграм»: не больше 4\u00a0096 знаков']);
  const { id } = await reply(d.id, { text: 'я'.repeat(4096) });
  await become(d.id, id, 'sent');
  assert.equal(got(d.chat).at(-1)!.content.body.length, 4096);
});

test('файлы и голосовое: подпись до 1024 знаков едет с файлом, длинная отдельно', async () => {
  const d = await hello(7);
  const pdf = () => upload(w.t, w.t.admin, 'прайс.pdf', 'application/pdf');
  const short = await reply(d.id, { text: 'Вот прайс', files: [await pdf()] });
  await become(d.id, short.id, 'sent');
  assert.deepEqual(got(d.chat).map((e) => [e.content.msgtype, e.content.body, e.content.filename]), [['m.file', 'Вот прайс', 'прайс.pdf']]);
  const long = await reply(d.id, { text: 'ы'.repeat(1025), files: [await pdf()] });
  await become(d.id, long.id, 'sent');
  assert.deepEqual(got(d.chat).slice(1).map((e) => [e.content.msgtype, e.content.body.length]), [['m.text', 1025], ['m.file', 9]]);
  // Голосовое уходит голосовым, без подписи.
  const edge = 'x'.repeat(28);
  const payload = Buffer.concat([Buffer.from(`--${edge}\r\ncontent-disposition: form-data; name="file"; filename="voice.ogg"\r\ncontent-type: audio/ogg\r\n\r\n`), opus(7), Buffer.from(`\r\n--${edge}--\r\n`)]);
  const up = await w.t.app.inject({ method: 'POST', url: '/api/files', headers: { cookie: w.t.admin.cookie, 'x-crm': '1', 'content-type': `multipart/form-data; boundary=${edge}` }, payload });
  const voice = await reply(d.id, { text: '', files: [up.json().id] });
  await become(d.id, voice.id, 'sent');
  const { content } = got(d.chat).at(-1)!;
  assert.deepEqual([content.msgtype, content['org.matrix.msc3245.voice'], content.info.duration], ['m.audio', {}, 7000]);
});

test('правка: текст до двух суток, подпись к файлу вместе с его адресом, своя и с телефона', async () => {
  const d = await hello(8);
  const { id } = await reply(d.id, { text: 'Подпись', files: [await upload(w.t, w.t.admin, 'фото.jpg', 'image/jpeg')] });
  await become(d.id, id, 'sent');
  const url = got(d.chat)[0].content.url;
  await ok(w.t.admin.patch(`/inbox/messages/${id}`, { text: 'Другая подпись' }));
  await until(w.t, async () => (await message(d.id, id)).text === 'Другая подпись');
  const e = got(d.chat).at(-1)!;
  assert.deepEqual([e.content['m.new_content'].url, e.content['m.new_content'].body], [url, 'Другая подпись']);
  // Сообщение с телефона правим тоже: его файл прислал мост.
  await b.says(OWN, { chat: d.chat, me: true, file: { name: 'image.jpg', mime: 'image/jpeg', data: Buffer.from('с телефона'), caption: 'Было' } });
  const mine = (await look(d.id)).messages.at(-1)!;
  if (mine.may?.includes('edit')) {
    await ok(w.t.admin.patch(`/inbox/messages/${mine.id}`, { text: 'Стало' }));
    await until(w.t, async () => (await message(d.id, mine.id)).text === 'Стало');
    assert.match(got(d.chat).at(-1)!.content['m.new_content'].url, /^mxc:\/\/crm\.local\/[0-9a-f-]{36}$/);
  }
  await w.t.sql`update client_messages set at = at - interval '47 hours' where id = ${id}`;
  assert.ok((await message(d.id, id)).may!.includes('edit'));
  await w.t.sql`update client_messages set at = at - interval '2 hours' where id = ${id}`;
  assert.deepEqual((await message(d.id, id)).may!.filter((x) => x === 'edit' || x === 'remove'), ['remove'], 'удалить в Телеграме можно всегда');
});

test('правку Телеграм попросил отложить: CRM повторяет её сама, «не изменилось» это успех, а срок вышел словами', async () => {
  const d = await hello(9);
  const { id } = await reply(d.id, { text: 'Первый' });
  await become(d.id, id, 'sent');
  const edit = (text: string) => ok(w.t.admin.patch(`/inbox/messages/${id}`, { text }));
  b.fate = { info: 'rpc error code 420: FLOOD_WAIT (7)' };
  await edit('Второй');
  const held = await until(w.t, async () => (await w.t.sql`select error, attempts from client_acts where message_id = ${id} and kind = 'edit' and status = 'queued' and error is not null`)[0]);
  assert.deepEqual([held.error, held.attempts], ['Сервис просит подождать. CRM повторит сама', 0]);
  b.fate = { info: 'rpc error code 400: MESSAGE_NOT_MODIFIED' };
  await calm();
  await w.t.sql`update client_acts set next_at = now() where message_id = ${id}`;
  await until(w.t, async () => (await message(d.id, id)).text === 'Второй');
  b.fate = { info: 'rpc error code 400: MESSAGE_EDIT_TIME_EXPIRED' };
  await edit('Третий');
  const no = await until(w.t, async () => { const m = await message(d.id, id); return m.act?.error && m; });
  assert.deepEqual([no.text, no.act!.error], ['Второй', 'Прошло больше двух суток: Телеграм уже не даёт исправить это сообщение']);
  b.fate = 'ok';
});

test('таймер у чата один на всех: исчезает и наше сообщение', async () => {
  const d = await hello(10);
  await b.says(OWN, { chat: d.chat, content: { msgtype: 'm.text', body: 'Включаю таймер', 'com.beeper.disappearing_timer': { type: 'after_send', timer: 86_400_000 } } });
  const { id } = await reply(d.id, { text: 'Тоже исчезнет' });
  await become(d.id, id, 'sent');
  await b.happen(OWN, { chat: d.chat, me: true, redact: got(d.chat)[0].event_id });
  const m = (await w.t.sql`select text, removed_at from client_messages where id = ${id}`)[0];
  assert.deepEqual([m.text, !!m.removed_at], ['', true]);
});

// ——— Пишем первыми ———

test('первым по @имени и по телефону: диалог получает настоящий адрес, а кого не нашли, о том сказано', async () => {
  await b.meet('user:501', { name: 'Денис', nick: 'Denis_T' });
  const nick = await first('nick:denis_t');
  await become(nick.dialog, nick.id, 'sent');
  assert.ok(b.asked.some((p) => p.endsWith(`/create_dm/${encodeURIComponent('@denis_t')}`)));
  assert.deepEqual((await look(nick.dialog)).contacts.map((c) => c.label), ['@Denis_T']);
  assert.equal(await dialogOf('user:501'), nick.dialog);
  // Телефон человек не показывает, но искать себя по нему разрешил.
  await b.meet('user:502', { name: 'Ольга' });
  b.phones.set('12025550102', 'user:502');
  const phone = await first('phone:12025550102');
  await become(phone.dialog, phone.id, 'sent');
  assert.equal(await dialogOf('user:502'), phone.dialog);
  await b.says(OWN, { chat: 'user:502', text: 'Слушаю' });
  assert.deepEqual((await look(phone.dialog)).messages.map((m) => m.text), ['Здравствуйте, это магазин', 'Слушаю']);
  for (const [x, why] of [['phone:12025550103', 'Не нашли: такого человека в Телеграме нет, или его поиск по телефону закрыт'], ['nick:nobody_here', 'Не нашли: такого @имени в Телеграме нет. Проверьте, как оно написано: человек мог его сменить']]) {
    const no = await first(x);
    assert.equal((await become(no.dialog, no.id, 'failed')).error, why);
  }
});

test('у клиента есть и телефон, и @имя: ищем по имени, даже если в строке лежит ссылка на него', async () => {
  const { t, clients, F } = w;
  const nick = (await ok(t.admin.post(`/bases/${clients}/fields`, { name: 'Ник', type: 'text' }))).id;
  await ok(t.admin.put('/inbox/settings', { baseId: clients, phoneField: F.phone, emailField: F.email, nickField: nick, assign: { mode: 'manual' } }));
  const row = (await ok(t.admin.post(`/bases/${clients}/rows`, { data: { [F.name]: 'Марат', [F.phone]: '+12025550109', [nick]: 'https://t.me/Marat_K' } }))).row.id;
  await b.meet('user:509', { name: 'Марат', nick: 'Marat_K' });
  const { dialogId } = await ok<{ dialogId: string }>(t.admin.post(`/rows/${row}/contact`, { channel: 'telegram_bridge', account: shop, text: 'Здравствуйте' }));
  await until(t, async () => got('user:509').length);
  assert.ok(b.asked.some((p) => p.endsWith(`/create_dm/${encodeURIComponent('@marat_k')}`)));
  assert.ok(!b.asked.some((p) => p.endsWith(encodeURIComponent('+12025550109'))), 'поиск по телефону люди часто закрывают');
  assert.equal(await dialogOf('user:509'), dialogId);
  // Вместо ника прочерк: остаётся телефон.
  const other = (await ok(t.admin.post(`/bases/${clients}/rows`, { data: { [F.name]: 'Лена', [F.phone]: '+12025550108', [nick]: '-' } }))).row.id;
  await b.meet('user:508', { name: 'Лена' });
  b.phones.set('12025550108', 'user:508');
  await ok(t.admin.post(`/rows/${other}/contact`, { channel: 'telegram_bridge', account: shop, text: 'Здравствуйте' }));
  await until(t, async () => got('user:508').length);
});

test('@имя забрал другой человек, а CRM об этом не узнала: первое сообщение уходит тому, чьё оно сейчас, и чужая переписка к нему не попадает', async () => {
  const { t, clients, F } = w;
  const nick = (await ok(t.admin.post(`/bases/${clients}/fields`, { name: 'Имя в Телеграме', type: 'text' }))).id;
  await ok(t.admin.put('/inbox/settings', { baseId: clients, phoneField: F.phone, emailField: F.email, nickField: nick, assign: { mode: 'manual' } }));
  const row = async (name: string, x: string) => (await ok(t.admin.post(`/bases/${clients}/rows`, { data: { [F.name]: name, [nick]: x } }))).row.id as string;
  const write = (id: string, text: string) => ok<{ dialogId: string }>(t.admin.post(`/rows/${id}/contact`, { channel: 'telegram_bridge', account: shop, text }));
  // Мост о новых именах знает, а CRM он об этом не сказал.
  const moved = (chat: string, to: string, x: string) => { b.told.set(b.ghost(chat), `Прежний||${x}_old|`); b.told.set(b.ghost(to), `Новый||${x}|`); };
  const old = await hello(61, { nick: 'anna_shop' });
  moved(old.chat, 'user:561', 'anna_shop');
  const anna = await row('Новая Анна', '@anna_shop');
  await write(anna, 'Ваш договор');
  await until(t, async () => got('user:561').length);
  await settle(t);
  assert.deepEqual([got(old.chat).length, got('user:561')[0].content.body], [0, 'Ваш договор']);
  const fresh = (await dialogOf('user:561'))!;
  const [was, now] = [await look(old.id), await look(fresh)];
  assert.deepEqual([now.row?.id, now.messages.map((m) => m.text), now.contacts.length], [anna, ['Ваш договор'], 1]);
  assert.deepEqual([was.row, was.messages.map((m) => m.text), was.contacts.length, !!was.waitingSince], [null, ['Здравствуйте'], 1, true], 'прежняя Анна осталась при своём и ждёт ответа');
  // Диалог прежнего владельца имени связан с его карточкой: по имени из чужой карточки его не берём вовсе.
  const linked = await hello(62, { nick: 'olga_shop' });
  const olga = await row('Прежняя Ольга', '');
  await ok(t.admin.post(`/inbox/${linked.id}/row`, { rowId: olga }));
  moved(linked.chat, 'user:562', 'olga_shop');
  const { dialogId } = await write(await row('Новая Ольга', '@olga_shop'), 'Это вам');
  assert.notEqual(dialogId, linked.id);
  await until(t, async () => got('user:562').length);
  assert.deepEqual([got(linked.chat).length, (await look(linked.id)).row?.id], [0, olga]);
  // Имя не меняли: это тот же человек, и ответ ушёл в его прежний диалог.
  const same = await hello(63, { nick: 'petr_shop' });
  assert.equal((await write(await row('Пётр', '@petr_shop'), 'Снова мы')).dialogId, same.id);
  await until(t, async () => got(same.chat).length);
  const d = await until(t, async () => { const x = await look(same.id); return x.contacts.length === 1 && x; });
  assert.deepEqual([d.messages.map((m) => m.text), d.contacts[0].label, d.row?.title], [['Здравствуйте', 'Снова мы'], '@petr_shop', 'Пётр']);
  // Тот же человек, а карточек у него две: адреса сходятся в прежнем диалоге, и клиент ответ получил.
  const twice = await hello(64, { nick: 'ivan_shop' });
  await ok(t.admin.post(`/inbox/${twice.id}/row`, { rowId: await row('Иван', '') }));
  await write(await row('Иван ещё раз', '@ivan_shop'), 'Ответ');
  const one = await until(t, async () => { const x = await look(twice.id); return x.messages.length === 2 && x; });
  assert.deepEqual([one.row?.title, one.contacts.length, one.waitingSince], ['Иван', 1, null]);
  // Пока сообщение по имени ждало отправки, прежнему владельцу имени ответили в его диалоге: он больше не ждёт.
  const both = await hello(65, { nick: 'lena_shop' });
  moved(both.chat, 'user:565', 'lena_shop');
  await t.sql`update messenger_accounts set quiet_until = now() + interval '20 minutes' where account_id = ${shop}`;
  await write(await row('Новая Лена', '@lena_shop'), 'Новой');
  await reply(both.id, { text: 'Прежней' });
  await settle(t);
  await calm();
  await t.sql`update client_messages set next_at = now() where status = 'queued'`;
  await until(t, async () => got(both.chat).length && got('user:565').length);
  await until(t, async () => dialogOf('user:565'));
  assert.deepEqual([got(both.chat)[0].content.body, got('user:565')[0].content.body, (await look(both.id)).waitingSince], ['Прежней', 'Новой', null]);
});

test('бот и тот, кого убрали в «Личное»: чат не открывается, и причина названа', async () => {
  await b.meet('user:511', { name: 'Помощник', nick: 'helper_bot', bot: true });
  const bot = await first('nick:helper_bot');
  assert.equal((await become(bot.dialog, bot.id, 'failed')).error, 'Это бот, а не человек: с ботами CRM не переписывается');
  // В «Личное» вписали телефон, а пишут по @имени: что это один человек, видно только из ответа Телеграма.
  await b.meet('user:512', { name: 'Мама', nick: 'mama_512', phone: '12025550512' });
  await ok(w.t.admin.post(`/messengers/${shop}/personal`, { phones: ['+1 202 555 0512'] }));
  const no = await first('nick:mama_512');
  assert.match((await become(no.dialog, no.id, 'failed')).error!, /^Этот чат убрали в «Личное»/);
  assert.ok(!b.got.some((e) => [room('user:511'), room('user:512')].includes(e.room_id)));
});

test('по телефону Телеграм ищет не чаще раза в три секунды: второй ждёт и уходит сам', async () => {
  for (const n of [1, 2]) { await b.meet(`user:52${n}`, { name: `Номер ${n}` }); b.phones.set(`1202555012${n}`, `user:52${n}`); }
  // Поиск из прежних проверок здесь не считается: иначе ждали бы оба, и недолго.
  Object.assign(b, { slow: 3000, searched: 0 });
  const both = [await first('phone:12025550121'), await first('phone:12025550122')];
  const held = await until(w.t, async () => { for (const x of both) { const [m] = await w.t.sql`select id, attempts, next_at > now() + interval '1 second' as later from client_messages where id = ${x.id} and status = 'queued' and error is not null`; if (m) return m; } return null; });
  assert.deepEqual([held.attempts, held.later], [0, true], 'попытка не потрачена');
  await new Promise((done) => setTimeout(done, 3000));
  for (const x of both) { await hurry(x.id); await become(x.dialog, x.id, 'sent'); }
  b.slow = 0;
});

test('предел новых разговоров в сутки действует и здесь', async () => {
  const left = (await w.t.sql`select count(distinct contact_id)::int as n from client_messages where cold and created_at > now() - interval '1 day'`)[0].n as number;
  await ok(w.t.admin.patch(`/channels/accounts/${shop}`, { firstDaily: Math.max(1, left) }));
  await b.meet('user:531', { name: 'Лишний', nick: 'extra_one' });
  const [d] = await w.t.sql`insert into dialogs (name) values ('Лишний') returning id`;
  await w.t.sql`insert into contacts (dialog_id, channel, account, address, label) values (${d.id}, 'telegram_bridge', ${shop}, 'nick:extra_one', '@extra_one')`;
  const no = await w.t.admin.post(`/inbox/${d.id}/messages`, { text: 'Здравствуйте' });
  assert.match(no.body.error.message, /за сутки уже написали первыми стольким людям/);
  await ok(w.t.admin.patch(`/channels/accounts/${shop}`, { firstDaily: 100 }));
});

test('мост поставили заново: чат открывается по @имени или телефону, и только если это тот же человек', async () => {
  const d = await hello(11, { nick: 'same_one' });
  const again = async (text: string, before: () => void) => { b.rooms.delete(room(d.chat)); b.keyless.add(d.chat); before(); return (await reply(d.id, { text })).id; };
  await become(d.id, await again('Нашли по имени', () => {}), 'sent');
  assert.ok(b.asked.some((p) => p.endsWith(`/resolve_identifier/${encodeURIComponent('@same_one')}`)));
  assert.equal(got(d.chat).at(-1)!.content.body, 'Нашли по имени');
  // @имя забрал другой человек: писать ему нельзя.
  await b.meet('user:541', { name: 'Чужой', nick: 'same_one' });
  const lost = await again('Не туда', () => { b.told.delete(b.ghost(d.chat)); b.told.set(b.ghost(d.chat), 'Клиент 11||'); });
  assert.equal((await become(d.id, lost, 'failed')).error, 'Программу моста поставили заново, и этот чат она ещё не знает. Напишите с телефона: чат откроется и здесь');
  assert.ok(!b.got.some((e) => e.room_id === room('user:541')));
});

// ——— Ограничения аккаунта ———

test('аккаунт ограничили за спам: отвечать можно, новых чатов сутки нет, администратор узнаёт один раз', async () => {
  const { t } = w;
  const d = await hello(12);
  const fresh = await hello(13);
  const bells = async () => (await t.sql`select count(distinct phrase)::int as n from notifications where phrase ->> 'text' like '%не даёт писать незнакомым. Ответы идут%'`)[0].n;
  const COLD = /^Телеграм временно не даёт этому аккаунту писать незнакомым\. Попробуйте после \d+ .+ \d\d:\d\d\. Тем, кто уже писал, отвечать можно$/;
  b.fate = { info: 'rpc error code 400: PEER_FLOOD' };
  await b.meet('user:551', { name: 'Незнакомец', nick: 'stranger_1' });
  const no = await first('nick:stranger_1');
  assert.match((await become(no.dialog, no.id, 'failed')).error!, COLD);
  b.fate = 'ok';
  await until(t, async () => (await t.sql`select 1 from messenger_accounts where account_id = ${shop} and cold_until > now() + interval '23 hours'`).length);
  assert.equal(await bells(), 1);
  const asked = () => b.asked.filter((p) => p.includes('/create_dm/')).length;
  const was = asked();
  await b.meet('user:552', { name: 'Второй', nick: 'stranger_2' });
  // Отказ виден сразу, а не после того, как сообщение написали и отправили: до срока оно всё равно не уйдёт.
  const refused = (r: { status: number; body: any }): void => { assert.equal(r.status, 400); assert.match(r.body.error.message, COLD); };
  const talks = async () => (await t.sql`select count(*)::int as n from client_messages`)[0].n as number;
  const before = await talks();
  for (const x of ['nick:stranger_2', 'phone:12025550159']) refused(await t.admin.post(`/inbox/${await stranger(x)}/messages`, { text: 'Здравствуйте' }));
  // И туда, где первое сообщение не дошло: для Телеграма это всё ещё незнакомый.
  const [late] = await t.sql`select count(*)::int as n from messenger_rooms where chat = 'user:551'`;
  assert.equal(late.n, 1);
  refused(await t.admin.post(`/inbox/messages/${no.id}/retry`));
  assert.deepEqual([asked(), await talks()], [was, before], 'моста об этом не спрашивали');
  // Срок знают и карточка аккаунта, и карточка клиента: вместо письма в пустоту видно, когда попробовать.
  const card = await numberView(t, shop);
  assert.match(card.why!, /^Новые чаты приостановлены до \d+ .+ \d\d:\d\d: Телеграм не даёт писать незнакомым/);
  assert.ok(Date.parse(card.cold!) > Date.now() + 23 * 3_600_000);
  const row = (await ok(t.admin.post(`/bases/${w.clients}/rows`, { data: { [w.F.name]: 'Новый', [w.F.phone]: '+12025550158' } }))).row.id;
  const way = (await ok<RowContact>(t.admin.get(`/rows/${row}/contact`))).channels.find((x) => x.id === 'telegram_bridge');
  assert.match(way!.wait!, COLD);
  for (const x of [d, fresh]) await become(x.id, (await reply(x.id, { text: 'Отвечаем' })).id, 'sent');
  assert.equal(await bells(), 1);
  await t.sql`update messenger_accounts set cold_until = now() - interval '1 minute' where account_id = ${shop}`;
  await b.meet('user:553', { name: 'Третий', nick: 'stranger_3' });
  const open = await first('nick:stranger_3');
  await become(open.dialog, open.id, 'sent');
});

test('аккаунт заморожен: мост говорит «на связи», а CRM знает правду, пока человек не проверит', async () => {
  const { t } = w;
  const d = await hello(14);
  b.fate = { info: 'rpc error code 420: FROZEN_METHOD_INVALID' };
  const { id } = await reply(d.id, { text: 'В никуда' });
  assert.equal((await become(d.id, id, 'failed')).error, 'Телеграм заморозил этот аккаунт: писать с него сейчас нельзя');
  const frozen = await until(t, async () => { const n = await numberView(t, shop); return n.state === 'limited' && n; });
  assert.match(frozen.why!, /^Телеграм заморозил этот аккаунт: читать можно, писать нельзя/);
  await b.tell(userOf(shop), 'CONNECTED');
  assert.equal((await numberView(t, shop)).state, 'limited');
  b.fate = 'ok';
  await ok(t.admin.post(`/channels/accounts/${shop}/check`));
  assert.equal((await numberView(t, shop)).state, 'on');
});
