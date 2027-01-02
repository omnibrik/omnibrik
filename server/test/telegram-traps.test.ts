// Ловушки Телеграма: медленные файлы без двойников у бота и у аккаунта компании, отключённый аккаунт возвращается вместе с перепиской.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { ChannelsPage, DialogDetail, InboxList } from '@crm/shared/talk';
import { patience, timeFor } from '../src/core/channels.ts';
import type { TgConnection, TgMessage } from '../src/modules/telegram/net.ts';
import { upload } from './talk-kit.ts';
import { calm, connect, ok, Phone, telegram, testApp, type Client, type FakeBot, type Telegram, type TestApp } from './telegram-kit.ts';

let t: TestApp;
let tg: Telegram;
let bot: FakeBot;
let anna: Client;
const OWNER = { id: 7001, is_bot: false, first_name: 'Магазин', username: 'our_shop' };
before(async () => {
  tg = await telegram();
  t = await testApp();
  // Официальные способы по умолчанию не показываем: channel-rules.ts, hiddenWay.
  await ok(t.admin.put('/choices/officialWays', { value: true }));
  bot = tg.bot(8201, 'desk_bot');
  bot.secretary = true;
  await connect(t, bot, { name: 'Касса', kind: 'client' });
  anna = await t.user({ roles: ['lead'], team: 'Команда 1', name: 'Анна' });
  await ok(t.admin.put('/grants', { roleId: await t.id('roles', 'lead'), object: 'inbox', objectId: '*', rights: { scope: 'all' } }));
});
after(async () => {
  await t.close();
  await tg.close();
});

const wait = () => calm(t, tg);
const page = () => ok<ChannelsPage>(t.admin.get('/channels'));
const talks = async () => (await ok<InboxList>(anna.get('/inbox?tab=all'))).items;
const open = (id: string) => ok<DialogDetail>(anna.get(`/inbox/${id}`));
const link = (id: string, user: TgConnection['user'] = OWNER): TgConnection => ({ id, user, is_enabled: true, rights: { can_reply: true, can_read_messages: true, can_delete_sent_messages: true } });
const joins = (c: TgConnection) => { bot.business.set(c.id, c); return bot.put({ business_connection: c }); };
const person = (id: number, name: string) => ({ id, is_bot: false, first_name: name });
const says = (connection: string, from: ReturnType<typeof person>, text: string) => bot.put({ business_message: { message_id: bot.nextMessage(), date: Math.floor(Date.now() / 1000), business_connection_id: connection, chat: { id: from.id, type: 'private', first_name: from.first_name }, from, text } as TgMessage });
const check = (id: string) => ok<{ ok: boolean; text: string }>(t.admin.post(`/channels/accounts/${id}/check`));
const add = (name: string, data: object) => ok<{ id: string }>(t.admin.post('/channels/accounts', { channel: 'telegram_business', name, data: { bot: '@desk_bot', ...data } }));

/**
 * Три файла, на которые не хватает времени: повтор досылает остальное, и каждый файл уходит один раз.
 * Бот думает над файлом дольше, чем отпущено на всё сообщение, но меньше, чем на один запрос: срок всегда кончается посреди первого файла, как бы ни был загружен компьютер. Лишь бы первый файл ушёл раньше срока, а на это здесь три секунды.
 * Оба срока складываются из patience (timeFor): на три файла 6000 - 3 * 1000, на один 6000 - 1000. Отрицательное число нужно только для этого.
 */
const TIGHT = { send: 6000, file: -1000, grace: 15_000 };
const THINKS = 4000;
async function slowly(dialogId: string, chat: number): Promise<void> {
  const files = await Promise.all(['1', '2', '3'].map((x) => upload(t, anna, `${x}.pdf`, 'application/pdf')));
  const was = { ...patience };
  const from = bot.sent(chat).length;
  const names = () => bot.sent(chat).slice(from).map((c) => c.params.document.name);
  Object.assign(patience, TIGHT);
  const [all, one] = [timeFor([{ size: 2000 }, { size: 2000 }, { size: 2000 }]), timeFor([{ size: 2000 }])];
  assert.ok(all < THINKS && THINKS < one, 'сроки проверки подобраны так');
  bot.slow.sendDocument = THINKS;
  try {
    const { id } = await ok(anna.post(`/inbox/${dialogId}/messages`, { text: '', files }));
    await wait();
    const show = async () => (await open(dialogId)).messages.find((m) => m.id === id)!;
    assert.equal((await show()).status, 'failed');
    assert.match((await show()).error!, /слишком много времени/);
    assert.deepEqual(names(), ['1.pdf'], 'начатое доведено до конца, новое не начато');
    Object.assign(patience, was);
    bot.slow = {};
    await ok(anna.post(`/inbox/messages/${id}/retry`));
    await wait();
    assert.equal((await show()).status, 'sent');
    assert.deepEqual(names(), ['1.pdf', '2.pdf', '3.pdf']);
  } finally {
    Object.assign(patience, was);
    bot.slow = {};
  }
}

test('бот: время вышло посреди файлов, повтор досылает только недостающее', async () => {
  const phone = new Phone(bot, 9001, { first_name: 'Мария' });
  phone.say('Пришлите прайс');
  await wait();
  await slowly((await talks()).find((d) => d.name.includes('Мария'))!.id, 9001);
});

test('аккаунт компании: то же самое', async () => {
  joins(link('b-1'));
  const { id } = await add('Магазин', { user: '@our_shop' });
  assert.deepEqual(await check(id), { ok: true, text: 'Работает' });
  says('b-1', person(9101, 'Глеб'), 'Пришлите прайс');
  await wait();
  await slowly((await talks()).find((d) => d.name.includes('Глеб'))!.id, 9101);
});

test('аккаунт отключили и подключили снова: с ником и без него возвращается прежняя запись, а клиент остаётся в своём диалоге', async () => {
  const found = (await page()).accounts.find((x) => x.channel === 'telegram_business')!;
  const a = { id: found.id! };
  const dialog = (await talks()).find((d) => d.name.includes('Глеб'))!;
  let text = 0;
  for (const data of [{ user: '@our_shop' }, {}]) {
    await ok(t.admin.del(`/channels/accounts/${a.id}`));
    assert.deepEqual((await page()).gone.map((g) => g.id), [a.id]);
    const again = await add('Снова магазин', data);
    assert.equal(again.id, a.id, JSON.stringify(data));
    assert.deepEqual(await check(a.id), { ok: true, text: 'Работает' });
    says('b-1', person(9101, 'Глеб'), `Снова я ${++text}`);
    await wait();
    const now = await open(dialog.id);
    assert.equal(now.messages.at(-1)!.text, `Снова я ${text}`);
    assert.equal((await talks()).filter((d) => d.name.includes('Глеб')).length, 1);
  }
  // Подключение к другому аккаунту прежнюю запись не трогает: чужая переписка сюда не попадёт.
  await ok(t.admin.del(`/channels/accounts/${a.id}`));
  const other = await add('Другой', { user: '@another_shop' });
  assert.notEqual(other.id, a.id);
  const said = (await check(other.id)).text;
  assert.match(said, /раньше отключили в CRM: «Снова магазин».*«Каналы»/);
  // Вернули кнопкой внизу страницы.
  await ok(t.admin.del(`/channels/accounts/${other.id}`));
  await ok(t.admin.post(`/channels/accounts/${a.id}/restore`));
  assert.deepEqual(await check(a.id), { ok: true, text: 'Работает' });
  says('b-1', person(9101, 'Глеб'), 'И ещё раз я');
  await wait();
  assert.equal((await open(dialog.id)).messages.at(-1)!.text, 'И ещё раз я');
});
