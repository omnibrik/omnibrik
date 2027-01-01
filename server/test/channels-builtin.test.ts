// Встроенные каналы по договору: бот Телеграма правит, удаляет, ставит отклики и видит правки клиента, а кабинет и чат на сайте показывают исправленное сами.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { DialogDetail } from '@crm/shared/talk';
import { channelsIdle, getChannel } from '../src/core/channels.ts';
import { dropReader, telegramReadTick } from '../src/modules/telegram/updates.ts';
import { enter, fakeSender, kit, ok, testApp, type TestApp } from './portal-kit.ts';
import { calm, connect, Phone, telegram, type FakeBot, type Telegram } from './telegram-kit.ts';
import { upload } from './talk-kit.ts';

let t: TestApp;
let tg: Telegram;
let shop: FakeBot;
let shopId: string;
before(async () => {
  tg = await telegram();
  t = await testApp();
  shop = tg.bot(8102, 'shop_bot');
  shopId = await connect(t, shop, { name: 'Магазин', kind: 'client' });
});
after(async () => {
  await t.close();
  await tg.close();
});
const wait = () => calm(t, tg);
const open = async (id: string): Promise<DialogDetail> => ok(t.admin.get(`/inbox/${id}`));
const calls = (method: string) => shop.calls.filter((c) => c.method === method).map((c) => c.params);

test('бот: правка, удаление всех частей, отклик, «печатает», повтор и отказ сервиса', async () => {
  const phone = new Phone(shop, 501, { first_name: 'Лена', username: 'lena' });
  phone.say('Где мой заказ');
  await telegramReadTick(t.sql);
  await wait();
  const [{ dialog_id: dialog }] = await t.sql`select dialog_id from contacts where channel = 'telegram' and address = '501'`;
  const first = (await open(dialog)).messages[0];
  assert.deepEqual(first.may, ['react']);
  await ok(t.admin.post(`/inbox/${dialog}/typing`));
  await channelsIdle();
  const files = [await upload(t, t.admin, 'чек.png', 'image/png')];
  const sent = await ok(t.admin.post(`/inbox/${dialog}/messages`, { text: 'Завтра', files }));
  await wait();
  await ok(t.admin.patch(`/inbox/messages/${sent.id}`, { text: 'Послезавтра' }));
  await ok(t.admin.put(`/inbox/messages/${first.id}/reaction`, { emoji: '👍' }));
  await wait();
  assert.deepEqual(calls('sendChatAction'), [{ chat_id: 501, action: 'typing' }]);
  const [{ external_id: id }] = await t.sql`select external_id from client_messages where id = ${sent.id}`;
  assert.deepEqual(calls('editMessageText').map((c) => [c.chat_id, c.message_id, c.text]), [[501, Number(id), 'Послезавтра']]);
  assert.deepEqual(calls('setMessageReaction').at(-1)!.reaction, [{ type: 'emoji', emoji: '👍' }]);
  // Клиент исправил своё сообщение: повтор того же обновления ничего не меняет.
  const n = Number((await t.sql`select external_id from client_messages where id = ${first.id}`)[0].external_id);
  const edited = { message_id: n, date: 1, edit_date: Math.floor(Date.now() / 1000), chat: { id: 501, type: 'private' as const }, from: phone.user, text: 'Где мой заказ № 5' };
  shop.put({ edited_message: edited });
  shop.put({ edited_message: edited });
  shop.put({ edited_message: { ...edited, message_id: 999_999 } });
  await wait();
  let d = await open(dialog);
  assert.deepEqual([d.messages[0].text, d.messages[0].reactions.ours, d.messages[1].text], ['Где мой заказ № 5', '👍', 'Послезавтра']);
  // Текст и файл ушли двумя сообщениями: исчезают оба, а уже исчезнувшее не мешает.
  shop.refuse.push({ method: 'deleteMessage', code: 400, description: 'Bad Request: message to delete not found' });
  await ok(t.admin.del(`/inbox/messages/${sent.id}`));
  await wait();
  assert.equal(calls('deleteMessage').length, 2);
  d = await open(dialog);
  assert.deepEqual([d.messages[1].removed, d.lastText], [true, 'Сообщение удалено']);
  // Телеграм отказал: старый текст остаётся, причина видна.
  const two = await ok(t.admin.post(`/inbox/${dialog}/messages`, { text: 'Вот' }));
  await wait();
  shop.refuse.push({ method: 'editMessageText', code: 400, description: "Bad Request: message can't be edited" });
  await ok(t.admin.patch(`/inbox/messages/${two.id}`, { text: 'Нет' }));
  await wait();
  const m = (await open(dialog)).messages.at(-1)!;
  assert.equal(m.text, 'Вот');
  assert.match(m.act!.error!, /can't be edited/);
  // Двое суток прошло: удалить бот уже не может.
  await t.sql`update client_messages set at = at - interval '49 hours' where dialog_id = ${dialog}`;
  assert.deepEqual((await open(dialog)).messages.at(-1)!.may, ['edit']);
  assert.ok(getChannel('telegram')!.page && getChannel('mail')!.senderClock);
  dropReader(shopId);
});

test('кабинет: клиент видит исправленное, а удалённого не видит и не скачает его файл', async () => {
  fakeSender('email', 'email');
  const k = await kit(t);
  await k.save();
  await k.invite(k.anna);
  const anna = await enter(t, 'anna@example.com');
  await ok(anna.post('/portal/messages', { text: 'Добрый день' }));
  const [{ dialog_id: dialog }] = await t.sql`select dialog_id from contacts where channel = 'portal' order by created_at desc limit 1`;
  const file = await upload(t, t.admin, 'счёт.pdf', 'application/pdf');
  const [a, b] = [await ok(t.admin.post(`/inbox/${dialog}/messages`, { text: 'Счёт на 100' })), await ok(t.admin.post(`/inbox/${dialog}/messages`, { text: 'Не тот файл', files: [file] }))];
  await wait();
  const texts = async (): Promise<string[]> => (await ok(anna.get('/portal/messages'))).messages.map((m: { text: string }) => m.text);
  assert.deepEqual(await texts(), ['Добрый день', 'Счёт на 100', 'Не тот файл']);
  assert.equal((await anna.get(`/portal/files/${file}`)).status, 200);
  await ok(t.admin.patch(`/inbox/messages/${a.id}`, { text: 'Счёт на 200' }));
  await ok(t.admin.del(`/inbox/messages/${b.id}`));
  await wait();
  assert.deepEqual(await texts(), ['Добрый день', 'Счёт на 200']);
  assert.equal((await anna.get(`/portal/files/${file}`)).status, 404);
  assert.deepEqual((await open(dialog)).messages[0].may, [], 'откликов в кабинете нет');
});
