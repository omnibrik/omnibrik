// WhatsApp через мост: что уходит. Одно сообщение на одно нажатие, что бы ни сломалось по дороге.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { ClientMessage, DialogDetail } from '@crm/shared/talk';
import { inspect } from 'node:util';
import { firstChannels, queueMessage } from '../src/core/channels.ts';
import { patience } from '../src/modules/messengers/send.ts';
import { ok, settle, world, type World } from './channels-kit.ts';
import { connectNumber, FakeBridge, opus, roomOf, until, userOf } from './messengers-kit.ts';
import { upload } from './talk-kit.ts';

const OWN = '70000000088';
const b = new FakeBridge();
let w: World;
let number = '';
before(async () => {
  b.install();
  await b.start();
  w = await world();
  await settle(w.t);
  number = await connectNumber(w.t, b, 'Магазин', OWN, { perMinute: 1000 });
});
after(async () => {
  await w?.t.close();
  await b.remove();
});

const person = (n: number) => `7702555${String(1000 + n)}`;
const chatOf = (n: number) => `${person(n)}@s.whatsapp.net`;
/** Клиент написал: диалог есть, и ему можно отвечать. */
async function hello(n: number, text = 'Здравствуйте'): Promise<{ id: string; event: string; chat: string }> {
  const chat = chatOf(n);
  const event = await b.says(OWN, { chat, name: `Клиент ${n}`, text });
  const [c] = await w.t.sql`select dialog_id from contacts where channel = 'whatsapp_bridge' and address = ${chat}`;
  return { id: c.dialog_id, event, chat };
}
const reply = (id: string, body: Record<string, unknown>) => ok<{ id: string }>(w.t.admin.post(`/inbox/${id}/messages`, body));
const look = async (id: string): Promise<DialogDetail> => ok(w.t.admin.get(`/inbox/${id}`));
const message = async (dialog: string, id: string): Promise<ClientMessage> => (await look(dialog)).messages.find((m) => m.id === id)!;
const become = (dialog: string, id: string, ...status: string[]) => until(w.t, async () => { const m = await message(dialog, id); return status.includes(m.status) && m; });
const got = (room: string, type = 'm.room.message') => b.got.filter((e) => e.room_id === room && e.type === type);

test('ответ уходит один раз, с номером сообщения CRM, и проходит «отправлено», «доставлено», «прочитано»', async () => {
  const d = await hello(1);
  const { id } = await reply(d.id, { text: 'Добрый день! 100 штук' });
  const m = await become(d.id, id, 'delivered');
  assert.equal(m.error, null);
  const [e] = got(roomOf(d.chat, OWN));
  assert.match(e.event_id, /^~txn:network:3EB0[0-9A-F]{18}$/);
  assert.deepEqual([e.sender, e.content], [userOf(number), { msgtype: 'm.text', body: 'Добрый день! 100 штук' }]);
  await b.reads(OWN, d.chat, e.event_id);
  assert.equal((await message(d.id, id)).status, 'read');
  // Опоздавшая отметка назад статус не ведёт.
  await b.check(e, 'REMOTE', 'DELIVERED');
  assert.equal((await message(d.id, id)).status, 'read');
  assert.equal(got(roomOf(d.chat, OWN)).length, 1);
});

test('двойной щелчок и повтор запроса браузером не дают двух сообщений', async () => {
  const d = await hello(2);
  const press = 'нажатие'.length + 'a'.repeat(12);
  const both = await Promise.all([1, 2, 3].map(() => reply(d.id, { text: 'Один раз', press })));
  assert.equal(new Set(both.map((x) => x.id)).size, 1);
  await become(d.id, both[0].id, 'delivered');
  assert.equal((await look(d.id)).messages.filter((m) => !m.incoming).length, 1);
  assert.equal(got(roomOf(d.chat, OWN)).length, 1);
  // Тот же текст новым нажатием это новое сообщение.
  const next = await reply(d.id, { text: 'Один раз', press: 'b'.repeat(12) });
  assert.notEqual(next.id, both[0].id);
  await become(d.id, next.id, 'delivered');
});

test('сообщения одному клиенту уходят по порядку', async () => {
  const d = await hello(3);
  const ids = [];
  for (const text of ['Раз', 'Два', 'Три', 'Четыре']) ids.push((await reply(d.id, { text })).id);
  await become(d.id, ids[3], 'delivered');
  assert.deepEqual(got(roomOf(d.chat, OWN)).map((e) => e.content.body), ['Раз', 'Два', 'Три', 'Четыре']);
});

test('WhatsApp промолчал: «не подтверждено», а повтор уходит с тем же номером и второго у клиента нет', async () => {
  const d = await hello(4);
  b.fate = 'silent';
  const { id } = await reply(d.id, { text: 'Дошло ли?' });
  await until(w.t, async () => got(roomOf(d.chat, OWN)).length === 1);
  // На самом деле дошло: пропал только ответ.
  b.reached.push(got(roomOf(d.chat, OWN))[0].event_id);
  await w.t.sql`update client_messages set next_at = now() - interval '1 second' where id = ${id}`;
  const lost = await become(d.id, id, 'failed');
  assert.equal(lost.unsure, true);
  assert.match(lost.error!, /неизвестно, дошло ли/);
  b.fate = 'ok';
  await ok(w.t.admin.post(`/inbox/messages/${id}/retry`));
  const m = await become(d.id, id, 'delivered');
  assert.equal(m.unsure, undefined);
  const sent = got(roomOf(d.chat, OWN));
  assert.equal(sent.length, 2);
  assert.equal(sent[0].event_id, sent[1].event_id);
  assert.equal(b.reached.filter((x) => x === sent[0].event_id).length, 1);
});

test('мост остановлен: сообщение ждёт с понятной причиной и попыток не тратит, а когда он вернулся, уходит само', async () => {
  const d = await hello(5);
  await b.stop();
  const { id } = await reply(d.id, { text: 'Подожду' });
  const waits = await until(w.t, async () => { const m = await message(d.id, id); return m.error && m; });
  assert.deepEqual([waits.status, waits.error], ['queued', 'Программа моста не работает']);
  assert.equal((await w.t.sql`select attempts from client_messages where id = ${id}`)[0].attempts, 0);
  await b.start();
  await w.t.sql`update client_messages set next_at = now() where id = ${id}`;
  await become(d.id, id, 'delivered');
});

test('мост вернулся, а ответов накопилось больше предела: уходят по очереди, отправка не остановлена', async () => {
  const list = [];
  for (let i = 60; i < 65; i++) list.push(await hello(i));
  await ok(w.t.admin.patch(`/channels/accounts/${number}`, { perMinute: 3 }));
  await b.stop();
  for (const d of list) await reply(d.id, { text: 'Всё готово' });
  await settle(w.t);
  await b.start();
  const gone = () => b.got.filter((e) => e.content?.body === 'Всё готово').length;
  const next = async () => { await w.t.sql`update hits set until = now() - interval '1 second' where key = ${`channel:whatsapp_bridge:${number}`}`; await w.t.sql`update client_messages set next_at = now() where status = 'queued'`; };
  await next();
  await until(w.t, async () => gone() >= 3);
  await settle(w.t);
  assert.equal(gone(), 3);
  assert.equal((await w.t.sql`select paused_at from channel_accounts where id = ${number}`)[0].paused_at, null);
  await next();
  await until(w.t, async () => gone() === 5);
  await ok(w.t.admin.patch(`/channels/accounts/${number}`, { perMinute: 1000 }));
});

test('отказ WhatsApp назван по-русски, английских слов моста нет', async () => {
  const d = await hello(6);
  for (const [info, text] of [['WhatsApp has restricted your account from messaging new contacts until Jan 2', /временно не даёт/], ['not connected to WhatsApp', /не на связи/], ['no response from WhatsApp', /неизвестно, дошло ли/], ['qwerty', /не принял сообщение/]] as const) {
    b.fate = { info };
    const { id } = await reply(d.id, { text: info });
    const m = await become(d.id, id, 'failed');
    assert.match(m.error!, text);
    assert.ok(!/[a-z]{4,}/.test(m.error!.replaceAll('WhatsApp', '')), m.error!);
  }
  b.fate = 'ok';
});

test('файлы: короткий текст подписью, голосовое голосовым, остальное документом; каждую часть мост берёт у CRM', async () => {
  const d = await hello(7);
  const files = [await upload(w.t, w.t.admin, 'фото.jpg', 'image/jpeg'), await upload(w.t, w.t.admin, 'прайс.pdf', 'application/pdf')];
  const { id } = await reply(d.id, { text: 'Вот прайс', files });
  const m = await become(d.id, id, 'delivered');
  const sent = got(roomOf(d.chat, OWN));
  assert.deepEqual(sent.map((e) => [e.content.msgtype, e.content.body, e.content.filename, e.content.info.mimetype]), [['m.image', 'Вот прайс', 'фото.jpg', 'image/jpeg'], ['m.file', 'прайс.pdf', 'прайс.pdf', 'application/pdf']]);
  // Прочитана последняя часть: прочитано всё сообщение.
  await b.reads(OWN, d.chat, sent[1].event_id);
  assert.equal((await message(d.id, m.id)).status, 'read');
  // Запись из окна ответа.
  const edge = 'x'.repeat(24);
  const body = Buffer.concat([Buffer.from(`--${edge}\r\ncontent-disposition: form-data; name="file"; filename="voice.ogg"\r\ncontent-type: audio/ogg\r\n\r\n`), opus(7), Buffer.from(`\r\n--${edge}--\r\n`)]);
  const r = await w.t.app.inject({ method: 'POST', url: '/api/files', headers: { cookie: w.t.admin.cookie, 'x-crm': '1', 'content-type': `multipart/form-data; boundary=${edge}` }, payload: body });
  const voice = await reply(d.id, { text: '', files: [r.json().id] });
  await become(d.id, voice.id, 'delivered');
  const last = got(roomOf(d.chat, OWN)).at(-1)!.content;
  assert.deepEqual([last.msgtype, last.info.mimetype, last.info.duration, 'org.matrix.msc3245.voice' in last], ['m.audio', 'audio/ogg; codecs=opus', 7000, true]);
});

test('часть сообщения не дошла: сказано, что дошло не всё, и повтор отправляет только её', async () => {
  const d = await hello(8);
  const files = [await upload(w.t, w.t.admin, 'один.pdf', 'application/pdf'), await upload(w.t, w.t.admin, 'два.pdf', 'application/pdf')];
  // Второй файл пропал с диска: мост его не получит.
  const [f] = await w.t.sql`select path from files where id = ${files[1]}`;
  await w.t.sql`update files set path = 'aa/нет' where id = ${files[1]}`;
  const { id } = await reply(d.id, { text: '', files });
  const m = await become(d.id, id, 'failed');
  assert.match(m.error!, /^Дошло не всё\./);
  await w.t.sql`update files set path = ${f.path} where id = ${files[1]}`;
  await ok(w.t.admin.post(`/inbox/messages/${id}/retry`));
  await become(d.id, id, 'delivered');
  const names = got(roomOf(d.chat, OWN)).map((e) => e.content.filename);
  assert.deepEqual(names, ['один.pdf', 'два.pdf', 'два.pdf']);
});

test('цитата уходит, только если это сообщение из того же чата', async () => {
  const [d, other] = [await hello(9, 'Какой размер?'), await hello(10, 'Чужие слова')];
  const quoted = (await look(d.id)).messages[0];
  const { id } = await reply(d.id, { text: 'Сорок второй', replyTo: quoted.id });
  await become(d.id, id, 'delivered');
  assert.equal(got(roomOf(d.chat, OWN))[0].content['m.relates_to']['m.in_reply_to'].event_id, d.event);
  const alien = (await look(other.id)).messages[0];
  assert.equal((await w.t.admin.post(`/inbox/${d.id}/messages`, { text: 'Нет', replyTo: alien.id })).status, 400);
  // Диалоги объединили: сообщение теперь рядом, но второй телефон его видеть не должен.
  await ok(w.t.admin.post(`/inbox/${d.id}/merge`, { dialogId: other.id }));
  const [c] = await w.t.sql`select id, dialog_id from contacts where address = ${d.chat}`;
  const next = await reply(c.dialog_id, { text: 'Общий диалог', replyTo: alien.id, contactId: c.id });
  await become(c.dialog_id, next.id, 'delivered');
  assert.equal(got(roomOf(d.chat, OWN)).at(-1)!.content['m.relates_to'], undefined);
});

test('правка, удаление и отклик: у клиента, потом в CRM; срок и отказ видны', async () => {
  const d = await hello(11);
  const room = roomOf(d.chat, OWN);
  const { id } = await reply(d.id, { text: 'Сто рублей' });
  await become(d.id, id, 'delivered');
  const target = got(room)[0].event_id;
  await ok(w.t.admin.patch(`/inbox/messages/${id}`, { text: 'Двести рублей' }));
  await until(w.t, async () => (await message(d.id, id)).text === 'Двести рублей');
  const edit = got(room).at(-1)!;
  assert.deepEqual([edit.content['m.new_content'].body, edit.content['m.relates_to']], ['Двести рублей', { rel_type: 'm.replace', event_id: target }]);
  const incoming = (await look(d.id)).messages[0].id;
  const react = async (emoji: string | null) => { await ok(w.t.admin.put(`/inbox/messages/${incoming}/reaction`, { emoji })); await until(w.t, async () => (await message(d.id, incoming)).reactions.ours === emoji); };
  await react('👍');
  const first = got(room, 'm.reaction')[0];
  assert.deepEqual(first.content['m.relates_to'], { rel_type: 'm.annotation', event_id: d.event, key: '👍' });
  await react('🙏');
  // Прежний отклик мост убирает сам: новый остаётся.
  await b.says(OWN, { chat: d.chat, redact: first.event_id, by: '@whatsappbot:crm.local' });
  assert.equal((await message(d.id, incoming)).reactions.ours, '🙏');
  await react(null);
  assert.equal(got(room, 'm.room.redaction').at(-1)!.redacts, got(room, 'm.reaction')[1].event_id);
  // Отказ: в переписке всё как было.
  b.fate = { info: 'you don\'t have permission to do that on WhatsApp' };
  await ok(w.t.admin.patch(`/inbox/messages/${id}`, { text: 'Триста' }));
  const no = await until(w.t, async () => { const m = await message(d.id, id); return m.act?.error && m; });
  assert.deepEqual([no.text, no.act!.error], ['Двести рублей', 'WhatsApp не разрешил это действие. Возможно, клиент заблокировал номер']);
  b.fate = 'ok';
  await ok(w.t.admin.del(`/inbox/messages/${id}`));
  await until(w.t, async () => (await message(d.id, id)).removed);
  assert.equal(got(room, 'm.room.redaction').at(-1)!.redacts, target);
  // Через четверть часа WhatsApp правку не примет: её и не предлагают.
  const old = await reply(d.id, { text: 'Старое' });
  await become(d.id, old.id, 'delivered');
  await w.t.sql`update client_messages set at = at - interval '20 minutes' where id = ${old.id}`;
  assert.deepEqual((await message(d.id, old.id)).may, ['remove']);
});

test('сообщение с двумя файлами удаляется целиком', async () => {
  const d = await hello(12);
  const { id } = await reply(d.id, { text: '', files: [await upload(w.t, w.t.admin, 'a.pdf', 'application/pdf'), await upload(w.t, w.t.admin, 'b.pdf', 'application/pdf')] });
  await become(d.id, id, 'delivered');
  const parts = got(roomOf(d.chat, OWN)).map((e) => e.event_id);
  await ok(w.t.admin.del(`/inbox/messages/${id}`));
  await until(w.t, async () => (await message(d.id, id)).removed);
  assert.deepEqual(got(roomOf(d.chat, OWN), 'm.room.redaction').map((e) => e.redacts), parts);
});

test('о втором файле WhatsApp промолчал: «удалено» не пишем, пока его не удалили, и просим снова только о нём', async () => {
  const d = await hello(24);
  const { id } = await reply(d.id, { text: '', files: [await upload(w.t, w.t.admin, 'a.pdf', 'application/pdf'), await upload(w.t, w.t.admin, 'b.pdf', 'application/pdf')] });
  await become(d.id, id, 'delivered');
  const [first, second] = got(roomOf(d.chat, OWN)).map((e) => e.event_id as string);
  const asked = () => got(roomOf(d.chat, OWN), 'm.room.redaction').map((e) => e.redacts);
  const { check } = b;
  const { act } = patience;
  patience.act = 500;
  b.check = (e, step, status, info) => (e.redacts === second && step === 'REMOTE' && asked().length < 3 ? Promise.resolve({ status: 200, body: {} }) : check(e, step, status, info));
  try {
    await ok(w.t.admin.del(`/inbox/messages/${id}`));
    await until(w.t, async () => (await w.t.sql`select 1 from client_acts where message_id = ${id} and status = 'queued' and error is not null`).length);
    assert.equal((await message(d.id, id)).removed, false, 'второй файл у клиента ещё есть');
    await w.t.sql`update client_acts set next_at = now() where message_id = ${id}`;
    await until(w.t, async () => (await message(d.id, id)).removed);
    assert.deepEqual(asked(), [first, second, second]);
  } finally {
    b.check = check;
    patience.act = act;
  }
});

test('ответ ждёт моста, а клиент написал ещё: отметка «прочитано» его не закрывает, и он уходит', async () => {
  const d = await hello(25);
  await b.stop();
  const { id } = await reply(d.id, { text: 'Ещё не ушло' });
  await until(w.t, async () => (await message(d.id, id)).error);
  await b.reads(OWN, d.chat, await b.says(OWN, { chat: d.chat, text: 'Вы где?' }));
  assert.equal((await message(d.id, id)).status, 'queued');
  await b.start();
  await w.t.sql`update client_messages set next_at = now() where id = ${id}`;
  await become(d.id, id, 'delivered');
  assert.equal(got(roomOf(d.chat, OWN)).length, 1);
});

test('база отказала посреди отправки: ни телефона, ни имени, ни текста клиента в журнале сервера нет', async (c) => {
  const d = await hello(26, 'Секрет клиента');
  const lines: string[] = [];
  const log = c.mock.method(console, 'error', (...x: unknown[]) => void lines.push(x.map((y) => (typeof y === 'string' ? y : inspect(y))).join(' ')));
  await w.t.sql.unsafe(`create function gone_room() returns trigger language plpgsql as $$ begin new.room_id := replace(new.room_id, '.7000', '.7999'); return new; end $$; create trigger gone_room before insert on messenger_events for each row when (new.here) execute function gone_room()`);
  const { id } = await reply(d.id, { text: 'Секрет ответа' });
  await until(w.t, async () => lines.length);
  await w.t.sql.unsafe('drop trigger gone_room on messenger_events; drop function gone_room()');
  log.mock.restore();
  assert.match(lines.join('\n'), /23503/, 'причина сбоя в журнале должна остаться');
  assert.ok(![person(26), 'Клиент 26', 'Секрет'].some((x) => lines.join('\n').includes(x)), lines.join('\n'));
  await w.t.sql`update client_messages set next_at = now() where id = ${id} and status = 'queued'`;
});

test('«прочитано» по настройке: когда ответили или когда диалог открыли', async () => {
  const d = await hello(13);
  const receipts = () => b.passing.filter((e) => e.type === 'm.receipt' && e.room_id === roomOf(d.chat, OWN));
  const open = () => ok<{ marked: boolean }>(w.t.admin.post(`/inbox/${d.id}/read`, { by: 'open' }));
  assert.equal((await open()).marked, false);
  await settle(w.t);
  assert.equal(receipts().length, 0, 'открыть ещё не значит показать');
  await ok(w.t.admin.patch(`/channels/accounts/${number}`, { reads: 'open' }));
  assert.equal((await open()).marked, true);
  await until(w.t, async () => receipts().length === 1);
  assert.ok(receipts()[0].content[d.event]['m.read'][userOf(number)].ts > 0);
  await ok(w.t.admin.patch(`/channels/accounts/${number}`, { reads: 'answer' }));
  // Кнопка «Отметить прочитанным» действует и при этой настройке.
  const next = await b.says(OWN, { chat: d.chat, text: 'Вы тут?' });
  await ok(w.t.admin.post(`/inbox/${d.id}/read`));
  await until(w.t, async () => receipts().some((e) => next in e.content));
});

test('«печатает» уходит клиенту и само гаснет', async () => {
  const d = await hello(14);
  await ok(w.t.admin.post(`/inbox/${d.id}/typing`, {}));
  const typing = await until(w.t, async () => b.passing.find((e) => e.type === 'm.typing' && e.room_id === roomOf(d.chat, OWN)));
  assert.deepEqual(typing.content.user_ids, [userOf(number)]);
  await until(w.t, async () => b.passing.some((e) => e.type === 'm.typing' && e.room_id === roomOf(d.chat, OWN) && !e.content.user_ids.length));
});

test('рассылка через этот канал не уходит, процесс пишет только с разрешения', async () => {
  const d = await hello(15);
  const before = b.got.length;
  await assert.rejects(w.t.sql.begin((tx) => queueMessage(tx, { dialogId: d.id, text: 'Скидки всем!', userId: w.t.admin.id, many: true })), /Рассылки через «WhatsApp» не отправляются/);
  await assert.rejects(w.t.sql.begin((tx) => queueMessage(tx, { dialogId: d.id, text: 'Робот', userId: null })), /Процессам и программам нельзя писать/);
  await ok(w.t.admin.patch(`/channels/accounts/${number}`, { robots: true }));
  await assert.rejects(w.t.sql.begin((tx) => queueMessage(tx, { dialogId: d.id, text: 'Скидки всем!', userId: null, many: true })), /Рассылки/);
  await ok(w.t.admin.patch(`/channels/accounts/${number}`, { robots: false }));
  // В списке каналов для первого сообщения процесса его нет.
  assert.ok(!(await firstChannels(w.t.sql, { robot: true })).some((c) => c.id === 'whatsapp_bridge'));
  await settle(w.t);
  assert.equal(b.got.length, before);
});

test('чата у моста ещё нет: он открывается по телефону, и диалог получает настоящий адрес', async () => {
  const { sql } = w.t;
  const place = async (phone: string): Promise<string> => {
    const [d] = await sql`insert into dialogs (name) values (${`+${phone}`}) returning id`;
    await sql`insert into contacts (dialog_id, channel, account, address, label) values (${d.id}, 'whatsapp_bridge', ${number}, ${`phone:${phone}`}, ${`+${phone}`})`;
    return d.id;
  };
  const no1 = await w.t.admin.post(`/inbox/${await place(person(20))}/messages`, { text: 'Здравствуйте' });
  assert.deepEqual([no1.status, /писать первыми через «WhatsApp» не разрешено/.test(no1.body.error.message)], [400, true]);
  await ok(w.t.admin.patch(`/channels/accounts/${number}`, { first: true }));
  const first = async (phone: string) => { const dialog = await place(phone); return { dialog, id: (await reply(dialog, { text: 'Здравствуйте, это магазин' })).id }; };
  const a = await first(person(21));
  await become(a.dialog, a.id, 'delivered');
  assert.equal(got(roomOf(chatOf(21), OWN)).length, 1);
  await b.says(OWN, { chat: chatOf(21), text: 'Слушаю' });
  const d = await look(a.dialog);
  assert.deepEqual(d.messages.map((m) => m.text), ['Здравствуйте, это магазин', 'Слушаю']);
  assert.deepEqual([d.contacts.length, d.contacts[0].label], [1, `+${person(21)}`]);
  b.missing.add(`+${person(22)}`);
  const no = await first(person(22));
  assert.equal((await become(no.dialog, no.id, 'failed')).error, 'Этого номера нет в WhatsApp');
  await ok(w.t.admin.patch(`/channels/accounts/${number}`, { first: false }));
});

test('мост поставили заново, и чатов он не помнит: чат открывается сам, сообщение уходит, второго нет', async () => {
  const d = await hello(23);
  b.rooms.delete(roomOf(d.chat, OWN));
  const { id } = await reply(d.id, { text: 'После переустановки' });
  await become(d.id, id, 'delivered');
  const sent = got(roomOf(d.chat, OWN));
  assert.deepEqual([sent.length, sent[0].event_id === sent[1].event_id, b.reached.filter((x) => x === sent[0].event_id).length], [2, true, 1]);
});

test('чужая отметка о судьбе ничего не меняет', async () => {
  const d = await hello(24);
  await b.check({ event_id: d.event, room_id: roomOf(d.chat, OWN), type: 'm.room.message' }, 'REMOTE', 'PERM_FAILURE', 'x');
  await b.check({ event_id: '$нет', room_id: '!x', type: 'm.room.message' }, 'REMOTE', 'SUCCESS');
  assert.equal((await look(d.id)).messages[0].status, 'received');
});
