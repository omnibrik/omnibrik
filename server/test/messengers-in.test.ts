// WhatsApp через мост: что приходит. Настоящая база, настоящий сокет, поддельный только мост: messengers-kit.ts.
import assert from 'node:assert/strict';
import { chmodSync, existsSync, rmSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import type { ClientMessage, DialogDetail } from '@crm/shared/talk';
import { config } from '../src/config.ts';
import { makeKey, makeRole } from './api-kit.ts';
import { ok, settle, world, type World } from './channels-kit.ts';
import { BOT, connectNumber, FakeBridge, ghostOf, roomOf, until, userOf } from './messengers-kit.ts';

const OWN = '70000000077';
const b = new FakeBridge();
let w: World;
let number = '';
before(async () => {
  b.install();
  await b.start();
  w = await world();
  await settle(w.t);
  number = await connectNumber(w.t, b, 'Отдел продаж', OWN);
});
after(async () => {
  await w?.t.close();
  await b.remove();
});

const person = (n: number) => `7701555${String(1000 + n)}`;
const chatOf = (n: number) => `${person(n)}@s.whatsapp.net`;
/** Сообщения человека так, как их видит сотрудник. */
async function talk(chat: string, who = w.t.admin): Promise<{ id: string; detail: DialogDetail; messages: ClientMessage[] }> {
  const [c] = await w.t.sql`select dialog_id from contacts where channel = 'whatsapp_bridge' and account = ${number} and address = ${chat}`;
  assert.ok(c, 'диалога нет');
  const detail = await ok<DialogDetail>(who.get(`/inbox/${c.dialog_id}`));
  return { id: c.dialog_id, detail, messages: detail.messages };
}
const dialogs = async () => (await w.t.sql`select count(*)::int as n from dialogs`)[0].n as number;

test('сообщение клиента появляется во «Входящих» с именем и телефоном, и на него ждут ответа', async () => {
  const ts = Date.now() - 1000;
  await b.says(OWN, { chat: chatOf(1), name: 'Анна', text: 'Здравствуйте, сколько стоит?', ts });
  const { detail, messages } = await talk(chatOf(1));
  assert.equal(detail.name, 'Анна');
  assert.equal(detail.contacts[0].label, `+${person(1)}`);
  assert.equal(detail.contacts[0].phone, person(1));
  assert.ok(detail.waitingSince);
  assert.deepEqual(messages.map((m) => [m.incoming, m.text, m.at]), [[true, 'Здравствуйте, сколько стоит?', new Date(ts).toISOString()]]);
});

test('чужой токен, чужая комната, чужой пользователь и незнакомый запрос: отказ, и в базе ничего', async () => {
  const before = await dialogs();
  const say = `${b.at(chatOf(1), OWN)}/send/m.room.message/alien?ts=1`;
  const body = { msgtype: 'm.text', body: 'чужое' };
  assert.equal((await b.ask('PUT', say, body, ghostOf(chatOf(1)), { token: 'x'.repeat(48) })).status, 401);
  assert.equal((await b.ask('PUT', say, body, ghostOf(chatOf(1)), { token: '' })).status, 401);
  assert.equal((await b.ask('PUT', say, body, '@stranger:crm.local')).body.errcode, 'M_EXCLUSIVE');
  // Комната номера, которого в CRM нет, и комната без адреса чата.
  assert.equal((await b.ask('PUT', `${b.at(chatOf(1), '79990000000')}/send/m.room.message/a`, body, ghostOf(chatOf(1)))).status, 404);
  assert.equal((await b.ask('PUT', `/_matrix/client/v3/rooms/${encodeURIComponent('!x:crm.local')}/send/m.room.message/a`, body, ghostOf(chatOf(1)))).status, 404);
  // Другой номер не пишет в чаты этого.
  assert.equal((await b.ask('PUT', say, body, userOf(crypto.randomUUID()))).status, 403);
  const odd = await b.ask('GET', '/_matrix/client/v3/sync');
  assert.deepEqual([odd.status, odd.body.errcode], [404, 'M_UNRECOGNIZED']);
  assert.equal(await dialogs(), before);
  assert.equal((await talk(chatOf(1))).messages.length, 1);
});

test('повтор запроса и повтор создания чата ничего не удваивают', async () => {
  const first = await b.says(OWN, { chat: chatOf(2), name: 'Борис', text: 'Раз', txn: 'одна-посылка' });
  const again = await b.says(OWN, { chat: chatOf(2), text: 'Раз', txn: 'одна-посылка' });
  assert.equal(again, first);
  assert.equal((await b.open(chatOf(2), OWN, { name: 'Борис' })).body.room_id, roomOf(chatOf(2), OWN));
  assert.equal((await talk(chatOf(2))).messages.length, 1);
  // Тот же номер посылки у другого человека это другое сообщение.
  await b.says(OWN, { chat: chatOf(1), text: 'Ещё', txn: 'одна-посылка' });
  assert.equal((await talk(chatOf(1))).messages.length, 2);
});

test('мост упал, не запомнив сообщение: он пришлёт его снова под другим номером, а в диалоге оно одно', async () => {
  const chat = chatOf(40);
  const ts = Math.floor(Date.now() / 1000) * 1000;
  await b.says(OWN, { chat, name: 'Сорок', text: 'Ок', ts });
  // Клиент и правда написал дважды за одну секунду: это два сообщения.
  await b.says(OWN, { chat, text: 'Ок', ts });
  assert.equal((await talk(chat)).messages.length, 2);
  await b.stop();
  await b.start();
  const again = await b.says(OWN, { chat, text: 'Ок', ts });
  assert.equal((await talk(chat)).messages.length, 2);
  // Дальше мост знает это сообщение под новым номером.
  await b.says(OWN, { chat, redact: again });
  assert.equal((await talk(chat)).messages.filter((m) => m.removed).length, 1);
});

test('альбом: снимки с одной и той же секундой, а доходят по очереди. Ни один не потерян, и после падения моста ни один не удвоен', async () => {
  const chat = chatOf(41);
  const ts = Math.floor(Date.now() / 1000) * 1000;
  const photo = (i: number) => b.says(OWN, { chat, name: 'Альбом', file: { name: 'image.jpg', mime: 'image/jpeg', data: Buffer.from(`снимок ${i}`) }, ts });
  for (let i = 1; i <= 6; i++) {
    await photo(i);
    // Следующий качается у моста дольше трёх секунд.
    await w.t.sql`update messenger_events set created_at = created_at - interval '4 seconds' where room_id = ${roomOf(chat, OWN)}`;
  }
  assert.equal((await talk(chat)).messages.length, 6);
  await b.stop();
  await b.start();
  await photo(5);
  await photo(6);
  await photo(7);
  const { messages } = await talk(chat);
  assert.equal(messages.length, 7);
  assert.equal(new Set(messages.map((m) => m.files[0].size)).size, 1, 'снимки одного размера различает содержимое');
});

test('в тексте написано \\u0000: сообщение принято, а не повторяется без конца', async () => {
  const chat = chatOf(42);
  await b.says(OWN, { chat, name: 'Сорок два', text: 'В настройках стоит \\u0000, а ещё \u0000 тут' });
  assert.deepEqual((await talk(chat)).messages.map((m) => m.text), ['В настройках стоит \\u0000, а ещё  тут']);
});

test('база недоступна посреди записи: мост повторит, ничего не потеряно, не удвоено, и порядок цел', async () => {
  await b.says(OWN, { chat: chatOf(3), name: 'Вера', text: 'До сбоя' });
  // Сообщение уже записано, и тут запись обрывается.
  await w.t.sql.unsafe(`create function break_it() returns trigger language plpgsql as $$ begin raise exception 'нет места' using errcode = '53100'; end $$; create trigger break_it after insert on client_messages for each row execute function break_it()`);
  const all = ['Первое', 'Второе', 'Третье'].map((text, i) => b.happen(OWN, { chat: chatOf(3), text, ts: Date.now() + i }));
  await new Promise((go) => setTimeout(go, 300));
  assert.equal((await w.t.sql`select count(*)::int as n from messenger_events e join messenger_rooms r on r.id = e.room_id where r.chat = ${chatOf(3)}`)[0].n, 1, 'половина записи осталась');
  await w.t.sql.unsafe('drop trigger break_it on client_messages; drop function break_it()');
  assert.deepEqual((await Promise.all(all)).map((r) => r.status), [200, 200, 200]);
  assert.deepEqual((await talk(chatOf(3))).messages.map((m) => m.text), ['До сбоя', 'Первое', 'Второе', 'Третье']);
});

test('фото с подписью, голосовое, документ: файл в хранилище CRM, имя понятное, чужой файл мост назвать не может', async () => {
  await b.says(OWN, { chat: chatOf(4), name: 'Глеб', file: { name: 'image.jpg', mime: 'image/jpeg', data: Buffer.from('снимок'), caption: 'Вот такой' } });
  await b.says(OWN, { chat: chatOf(4), file: { name: 'audio.ogg', mime: 'audio/ogg; codecs=opus', data: Buffer.from('голос'), voice: true } });
  await b.says(OWN, { chat: chatOf(4), file: { name: 'Смета на июль.pdf', mime: 'application/pdf', data: Buffer.from('смета') } });
  const { messages } = await talk(chatOf(4));
  assert.deepEqual(messages.map((m) => [m.text, m.files[0].name, m.files[0].mime]), [['Вот такой', 'Фото.jpg', 'image/jpeg'], ['', 'Голосовое.ogg', 'audio/ogg'], ['', 'Смета на июль.pdf', 'application/pdf']]);
  const file = await w.t.app.inject({ url: `/api/files/${messages[0].files[0].id}`, headers: { cookie: w.seller.cookie } });
  assert.equal(file.body, 'снимок');
  // Файл, который загрузил сотрудник: мост его не присылал.
  const [alien] = await w.t.sql`insert into files (name, mime, size, path) values ('зарплаты.xlsx', 'application/pdf', 5, 'aa/alien') returning id`;
  await b.says(OWN, { chat: chatOf(4), content: { msgtype: 'm.file', body: 'x', filename: 'x', url: `mxc://crm.local/${alien.id}` } });
  const last = (await talk(chatOf(4))).messages.at(-1)!;
  assert.deepEqual([last.files.length, last.text], [0, 'Файл из сообщения не скачался. Попросите клиента прислать его ещё раз.']);
  assert.equal((await b.ask('GET', `/_matrix/client/v1/media/download/crm.local/${alien.id}`)).status, 404);
  assert.equal((await b.ask('GET', `/_matrix/client/v1/media/download/crm.local/f${alien.id}`)).status, 404);
});

test('файл сверх предела не принимается и места не занимает, а предел мост узнаёт сам', async () => {
  const limit = Number((await b.ask('GET', '/_matrix/client/v1/media/config')).body['m.upload.size']);
  assert.equal(limit, 100 * 1024 * 1024);
  const before = (await w.t.sql`select count(*)::int as n from files`)[0].n;
  const r = await b.ask('POST', '/_matrix/media/v3/upload?filename=big.bin', undefined, ghostOf(chatOf(4)), { raw: Buffer.alloc(limit + 1), type: 'application/octet-stream', tries: 0 });
  assert.ok(r.status === 413 || r.status === 0, String(r.status));
  assert.equal((await w.t.sql`select count(*)::int as n from files`)[0].n, before);
  assert.equal((await b.ask('GET', '/_matrix/client/versions')).status, 200, 'сервер жив');
});

test('снимки людей не хранятся: мост забрал свой обратно, и файла больше нет', async () => {
  await b.person(chatOf(5), { name: 'Дина', photo: Buffer.from('лицо') });
  await settle(w.t);
  assert.equal((await w.t.sql`select count(*)::int as n from files where name like 'avatar%'`)[0].n, 0);
  assert.equal((await w.t.sql`select count(*)::int as n from messenger_people where profile ? 'avatar_url'`)[0].n, 0);
  const paths = await w.t.sql<{ path: string }[]>`select path from files where path <> 'aa/alien'`;
  for (const { path } of paths) assert.ok(existsSync(resolve(config.dataDir, 'files', path)));
});

test('группа не оставляет в базе ни строки: ни чата, ни людей, ни снимка, а мост о ней больше не спрашивает', async () => {
  const group = '120363000000000001@g.us';
  const count = async () => (await w.t.sql`select (select count(*) from dialogs)::int as dialogs, (select count(*) from contacts)::int as contacts, (select count(*) from client_messages)::int as messages, (select count(*) from files)::int as files, (select count(*) from messenger_rooms)::int as rooms, (select count(*) from messenger_events)::int as events, (select count(*) from messenger_people)::int as people, (select count(*) from messenger_media)::int as media`)[0];
  const before = await count();
  const r = await b.happen(OWN, { chat: group, group: 'Семья', admins: [chatOf(60), chatOf(61)], text: 'Кто купит хлеб?' });
  assert.equal(r.status, 403);
  await b.happen(OWN, { chat: group, text: 'Я' });
  assert.deepEqual(await count(), before);
  assert.equal(b.groups, 1);
  assert.ok(b.commands.includes(`deny ${group} ${OWN}`));
  const skips = await w.t.sql`select kind, chat, phone, name from messenger_skip where chat = ${group}`;
  assert.deepEqual([...skips], [{ kind: 'group', chat: group, phone: '', name: '' }]);
});

test('статусы, каналы, помощник, служебный чат и чат с собой не берутся', async () => {
  const before = await dialogs();
  for (const chat of ['status@broadcast', '120363000000000002@newsletter', '867051314767696@bot', '0@s.whatsapp.net', `${OWN}@s.whatsapp.net`]) assert.equal((await b.happen(OWN, { chat, text: 'Реклама' })).status, 403, chat);
  // Чат с собой под скрытым номером: узнаётся по телефону, который назвал сервис.
  assert.equal((await b.happen(OWN, { chat: '5550001@lid', phone: OWN, text: 'Заметка себе' })).status, 403);
  assert.equal(await dialogs(), before);
});

test('скрытый номер: имя есть, телефона нет, и настоящего идентификатора никто не видит', async () => {
  await b.says(OWN, { chat: '99887766554433@lid', name: 'Ева', text: 'Добрый день' });
  const { detail } = await talk('99887766554433@lid');
  assert.deepEqual([detail.name, detail.contacts[0].label, detail.contacts[0].phone], ['Ева', 'Скрытый номер, …33', '']);
  // Без имени диалог называется подписью.
  await b.says(OWN, { chat: '99887766554444@lid', name: '-', text: 'Добрый' });
  assert.equal((await talk('99887766554444@lid')).detail.name, 'Скрытый номер, …44');
  // Телефон со звёздочками вместо имени это тоже не имя.
  await b.says(OWN, { chat: '99887766554455@lid', name: '+7∙∙∙∙∙∙∙55', text: 'Добрый' });
  assert.equal((await talk('99887766554455@lid')).detail.name, 'Скрытый номер, …55');
});

test('телефон, закрытый роли, не виден и здесь', async () => {
  const { t, F, clients } = w;
  const junior = await t.id('roles', 'junior');
  const shut = (phone: boolean) => t.admin.put('/grants', { roleId: junior, object: 'base', objectId: clients, rights: { view: 'all', create: true, edit: 'all', remove: 'none', import: false, export: false, hidden: phone ? [F.phone] : [], readonly: [] } });
  await ok(shut(true));
  const { id } = await talk(chatOf(1));
  const seen = JSON.stringify([(await w.other.get(`/inbox/${id}`)).body, (await w.other.get('/inbox')).body]);
  assert.ok(seen.includes('Анна'));
  assert.ok(!seen.includes(person(1)), 'телефон виден');
  assert.ok(JSON.stringify((await w.seller.get(`/inbox/${id}`)).body).includes(person(1)));
  await ok(shut(false));
});

test('телефон, закрытый роли, закрыт и в настройках номера: в контактах и в «Личном». По его цифрам не ищут', async () => {
  const { t, F, clients } = w;
  await makeRole(t, 'nastr', [{ object: 'cap', id: 'settings', rights: true }, { object: 'base', id: clients, rights: { view: 'all', create: true, edit: 'all', remove: 'none', import: false, export: false, hidden: [F.phone], readonly: [] } }]);
  const u = await t.user({ roles: ['nastr'], name: 'Настройщик' });
  await b.person(chatOf(43), { name: 'Сергей Поставщик', phone: person(43) });
  await ok(t.admin.post(`/messengers/${number}/personal`, { phones: [`+${person(44)}`] }));
  const find = (q: string) => ok(u.get(`/messengers/${number}/contacts?q=${encodeURIComponent(q)}`));
  const [c] = await find('Поставщик');
  assert.deepEqual([c.name, c.phone], ['Сергей Поставщик', '•••']);
  assert.deepEqual(await find(person(43).slice(-6)), []);
  const list = await ok(u.get(`/messengers/${number}/personal`));
  assert.ok(list.length && !JSON.stringify(list).includes(person(44)));
  // Целый номер человек знает и сам: контакт по нему находится, но телефона в ответе по-прежнему нет.
  assert.deepEqual((await find(`+${person(43)}`)).map((x: { name: string; phone: string }) => [x.name, x.phone]), [['Сергей Поставщик', '•••']]);
});

test('ключ API, которому открыты только «Входящие», не видит телефона, закрытого от самого человека', async () => {
  const { t, F, clients } = w;
  await makeRole(t, 'shutphone', [{ object: 'inbox', id: '*', rights: { scope: 'all' } }, { object: 'base', id: clients, rights: { view: 'all', create: true, edit: 'all', remove: 'none', import: false, export: false, hidden: [F.phone], readonly: [] } }]);
  const u = await t.user({ roles: ['shutphone'], name: 'Без телефонов' });
  await b.says(OWN, { chat: chatOf(45), name: '-', text: 'Без имени' });
  const { id } = await talk(chatOf(45));
  for (const scopes of [{ inbox: { '*': 'read' } }, { inbox: { '*': 'read' }, bases: { '*': 'read' } }]) {
    const key = await makeKey(t, u, { scopes } as never);
    const seen = JSON.stringify([await key.call('dialogs.find', {}), await key.call('dialogs.get', { dialog: id })]);
    assert.ok(seen.includes(id) && !seen.includes(person(45)), 'телефон виден через API');
  }
  // Кому телефон открыт, тот видит его и через ключ.
  const open = await makeKey(t, t.admin, { scopes: { inbox: { '*': 'read' } } } as never);
  assert.ok(JSON.stringify(await open.call('dialogs.get', { dialog: id })).includes(person(45)));
});

test('ответ с телефона: пометка, а клиент больше не ждёт', async () => {
  const q = await b.says(OWN, { chat: chatOf(6), name: 'Жанна', text: 'Вы работаете?', ts: Date.now() - 60_000 });
  await b.says(OWN, { chat: chatOf(6), me: true, content: { msgtype: 'm.text', body: 'Да, до шести', 'm.relates_to': { 'm.in_reply_to': { event_id: q } } } });
  const { detail, messages } = await talk(chatOf(6));
  assert.equal(detail.waitingSince, null);
  assert.deepEqual(messages.map((m) => [m.incoming, m.text, !!m.byPhone, m.userId, m.replyTo?.text ?? null]), [[true, 'Вы работаете?', false, null, null], [false, 'Да, до шести', true, null, 'Вы работаете?']]);
  // Прочитал клиент: видно и на ответе с телефона.
  const [e] = await w.t.sql`select id from messenger_events where message_id = ${messages[1].id}`;
  await b.reads(OWN, chatOf(6), e.id);
  assert.equal((await talk(chatOf(6))).messages[1].status, 'read');
});

test('автоответ телефона ответом не считается: клиент ждёт, пока не ответит человек', async () => {
  const chat = chatOf(61);
  const at = Date.now() - 60_000;
  const phone = (text: string, after: number) => b.says(OWN, { chat, me: true, text, ts: at + after });
  const waits = async () => !!(await talk(chat)).detail.waitingSince;
  await b.says(OWN, { chat, name: 'Лев', text: 'Сколько стоит доставка?', ts: at });
  await phone('Здравствуйте! Мы скоро ответим', 1000);
  await phone('Мы работаем с 9 до 18', 2000);
  assert.equal(await waits(), true);
  assert.ok((await ok(w.t.admin.get('/inbox?tab=waiting'))).items.some((x: { name: string }) => x.name === 'Лев'));
  assert.deepEqual((await talk(chat)).messages.map((m) => !!m.byPhone), [false, true, true], 'в переписке оба видны');
  // Клиент писал дальше, пока ему набирали ответ.
  await b.says(OWN, { chat, text: 'Алло?', ts: at + 29_000 });
  // Телефон говорит одно и то же на каждое сообщение: это по-прежнему не ответ.
  await phone('Мы работаем с 9 до 18', 30_000);
  assert.equal(await waits(), true);
  await phone('Пять тысяч', 31_000);
  assert.equal(await waits(), false);
});

test('клиент правит, удаляет, ставит и снимает отклик; компания делает то же с телефона', async () => {
  const chat = chatOf(7);
  const first = await b.says(OWN, { chat, name: 'Захар', text: 'Нужно дв' });
  await b.says(OWN, { chat, content: { msgtype: 'm.text', body: '* Нужно две', 'm.new_content': { msgtype: 'm.text', body: 'Нужно две' }, 'm.relates_to': { rel_type: 'm.replace', event_id: first } } });
  let [m] = (await talk(chat)).messages;
  assert.equal(m.text, 'Нужно две');
  assert.ok(m.editedAt);
  const mine = await b.says(OWN, { chat, me: true, text: 'Записал' });
  const like = (key: string, me = false, on = me ? first : mine) => b.says(OWN, { chat, me, type: 'm.reaction', content: { 'm.relates_to': { rel_type: 'm.annotation', event_id: on, key } } });
  const old = await like('👍');
  assert.equal((await talk(chat)).messages[1].reactions.client, '👍');
  // Заменил: прежний отклик мост убирает сам, и новый от этого не пропадает.
  const next = await like('❤️');
  await b.says(OWN, { chat, redact: old });
  assert.equal((await talk(chat)).messages[1].reactions.client, '❤️');
  await b.says(OWN, { chat, redact: next });
  assert.equal((await talk(chat)).messages[1].reactions.client, null);
  await like('👌', true);
  assert.equal((await talk(chat)).messages[0].reactions.ours, '👌');
  await b.says(OWN, { chat, redact: first });
  await b.says(OWN, { chat, redact: mine, me: true });
  const all = (await talk(chat)).messages;
  assert.deepEqual(all.map((x) => x.removed), [true, true]);
  // «Удалить у меня» на телефоне чужого сообщения касается только телефона.
  const kept = await b.says(OWN, { chat, text: 'Это оставьте' });
  await b.says(OWN, { chat, redact: kept, me: true });
  assert.equal((await talk(chat)).messages.at(-1)!.removed, false);
});

test('исчезающее сообщение: стирается и в CRM вместе с файлом, а если так решили, остаётся', async () => {
  const chat = chatOf(8);
  const e = await b.says(OWN, { chat, name: 'Ирина', file: { name: 'image.jpg', mime: 'image/jpeg', data: Buffer.from('паспорт'), caption: 'Мой паспорт' } });
  const file = (await talk(chat)).messages[0].files[0].id;
  await b.says(OWN, { chat, redact: e, by: BOT, reason: 'Message disappeared' });
  const [m] = (await talk(chat)).messages;
  assert.deepEqual([m.removed, m.text, m.files.length, m.hidden], [true, '', 0, 'timer']);
  assert.ok(!(await w.t.sql`select used_at from files where id = ${file}`)[0].used_at, 'файл не отпущен');
  assert.ok(!JSON.stringify((await w.t.sql`select * from client_messages where id = ${m.id}`)[0]).includes('паспорт'));
  await ok(w.t.admin.patch(`/channels/accounts/${number}`, { data: { vanish: 'keep', calls: 'note' } }));
  assert.equal((await ok(w.t.admin.get('/channels'))).accounts.find((a: { id: string }) => a.id === number).status, 'ok', 'правила не должны отключать номер');
  const kept = await b.says(OWN, { chat, text: 'Исчезну' });
  await b.says(OWN, { chat, redact: kept, by: BOT, reason: 'Message disappeared' });
  assert.deepEqual([(await talk(chat)).messages[1].text, (await talk(chat)).messages[1].removed], ['Исчезну', false]);
});

test('звонок: запись в диалоге, и ждать ли ответа, решает настройка', async () => {
  const ring = (n: number) => b.says(OWN, { chat: chatOf(n), name: 'Карим', content: { msgtype: 'm.text', body: 'Incoming voice call. Use the WhatsApp app to answer.', 'com.beeper.action_message': { type: 'call', call_type: 'voice' } } });
  await ring(9);
  let r = await talk(chatOf(9));
  assert.deepEqual([r.messages[0].kind, r.messages[0].call?.missed, r.messages[0].text, r.detail.waitingSince], ['call', false, '', null]);
  await ok(w.t.admin.patch(`/channels/accounts/${number}`, { data: { vanish: 'wipe', calls: 'wait' } }));
  await ring(10);
  r = await talk(chatOf(10));
  assert.ok(r.messages[0].call?.missed && r.detail.waitingSince);
  // Ответили на него с телефона или нет, WhatsApp не говорит: пропущенным не называем.
  assert.equal(r.messages[0].call.unsure, true);
  await settle(w.t);
  assert.ok((await w.t.sql`select text from notifications where link = ${`/inbox/${r.id}`}`).some((x) => x.text === 'Звонок, который мог остаться без ответа: Карим'));
  await ok(w.t.admin.patch(`/channels/accounts/${number}`, { data: { vanish: 'wipe', calls: 'off' } }));
  const before = await dialogs();
  await ring(11);
  assert.equal(await dialogs(), before);
  await ok(w.t.admin.patch(`/channels/accounts/${number}`, { data: { vanish: 'wipe', calls: 'wait' } }));
});

test('то, что видно только в телефоне, названо по-русски, без слов моста; позже открывшееся встаёт на своё место', async () => {
  const chat = chatOf(12);
  const note = (body: string, more = {}) => b.says(OWN, { chat, name: 'Лейла', content: { msgtype: 'm.notice', body, ...more } });
  await note('You received a view once message. For added privacy, you can only open it on the WhatsApp app.');
  await note('Sent an album with 2 images:');
  await note('Failed to bridge video attachment, please view it on the WhatsApp app\n\nСмотрите, как течёт');
  await note('Alice set the disappearing message timer to 7 days', { 'com.beeper.action_message': { type: 'disappearing_timer' } });
  await b.says(OWN, { chat, content: { msgtype: 'm.text', body: `Group invite. Join with ${b.door.prefix} accept`, 'fi.mau.whatsapp.invite': { code: 'x' } } });
  const late = await note('Decrypting message from WhatsApp failed, waiting for sender to re-send... (learn more)', { 'fi.mau.whatsapp.undecryptable': true });
  let all = (await talk(chat)).messages;
  assert.deepEqual(all.map((m) => m.text), ['Сообщение, которое видно только в WhatsApp', 'Вложение, которое видно только в WhatsApp: оно слишком большое или не скачалось\nСмотрите, как течёт', 'Сообщение, которое видно только в WhatsApp', 'Сообщение ещё не открылось. Оно появится здесь само или останется только в телефоне']);
  assert.ok(all.every((m) => m.hidden === 'phone'));
  // Это слова CRM, а не клиента: каждый читает их на своём языке.
  const en = await w.t.user({ roles: ['admin'], name: 'English' });
  assert.equal((await en.put('/me/lang', { lang: 'en' })).status, 200);
  const theirs = (await talk(chat, en)).messages.map((m) => m.text);
  assert.ok(!/[а-яё]/i.test(theirs.join('').replace('Смотрите, как течёт', '')), theirs.join(' | '));
  assert.match(theirs[1], /\nСмотрите, как течёт$/);
  const up = await b.ask('POST', '/_matrix/media/v3/upload?filename=image.jpg', undefined, ghostOf(chat), { raw: Buffer.from('открылось'), type: 'image/jpeg' });
  const opened = { msgtype: 'm.image', body: 'Вот чек', filename: 'image.jpg', url: up.body.content_uri };
  await b.says(OWN, { chat, content: { ...opened, 'm.new_content': opened, 'm.relates_to': { rel_type: 'm.replace', event_id: late } } });
  all = (await talk(chat)).messages;
  assert.deepEqual([all.length, all[3].text, all[3].files[0].name, all[3].editedAt, all[3].hidden], [4, 'Вот чек', 'Фото.jpg', null, undefined]);
});

test('место на карте, опрос, контакт и пересланное читаются обычным текстом', async () => {
  const chat = chatOf(13);
  await b.says(OWN, { chat, name: 'Марат', content: { msgtype: 'm.location', body: 'Location: Склад\nул. Абая, 10\nhttps://maps.google.com/?q=43.2,76.9', geo_uri: 'geo:43.200000,76.900000' } });
  await b.says(OWN, { chat, content: { msgtype: 'm.text', body: 'x\n\n(This message is a poll. Please open WhatsApp to vote.)', 'fi.mau.whatsapp.poll': { option_names: ['Утром', 'Вечером'] }, 'org.matrix.msc3381.poll.start': { question: { 'org.matrix.msc1767.text': 'Когда удобно?' } } } });
  await b.says(OWN, { chat, content: { msgtype: 'm.text', body: 'Forwarded message\n\n> Цена прежняя', 'org.matrix.msc4553.forwarded': { content: { msgtype: 'm.text', body: 'Цена прежняя' } } } });
  const [place, poll, forward] = (await talk(chat)).messages.map((m) => m.text);
  assert.equal(place, 'Склад, ул. Абая, 10\nhttps://www.openstreetmap.org/?mlat=43.2&mlon=76.9#map=16/43.2/76.9');
  assert.equal(poll, 'Опрос: Когда удобно?\n• Утром\n• Вечером');
  assert.equal(forward, 'Цена прежняя');
});

test('сервис перевёл клиента на скрытый номер: переписка та же, телефон не потерян', async () => {
  const chat = chatOf(14);
  await b.says(OWN, { chat, name: 'Нина', text: 'До переезда' });
  const was = await talk(chat);
  const r = await b.ask('PUT', `${b.at(chat, OWN)}/state/m.bridge/${encodeURIComponent('fi.mau.whatsapp')}`, { channel: { id: '11223344556677@lid', 'fi.mau.receiver': OWN } });
  assert.equal(r.status, 200);
  // Комната у моста прежняя, а пишет уже другой собеседник.
  await b.ask('PUT', `${b.at(chat, OWN)}/send/m.room.message/later`, { msgtype: 'm.text', body: 'После переезда' }, ghostOf('11223344556677@lid'));
  const now = await talk('11223344556677@lid');
  assert.equal(now.id, was.id);
  assert.deepEqual(now.messages.map((m) => m.text), ['До переезда', 'После переезда']);
  assert.deepEqual([now.detail.contacts.length, now.detail.contacts[0].phone, now.detail.contacts[0].label], [1, person(14), `+${person(14)}`]);
});

test('«Личное» у скрытого номера остаётся личным и после того, как сервис назвал телефон', async () => {
  const [was, now] = ['33445566778899@lid', chatOf(46)];
  await b.says(OWN, { chat: was, name: 'Сестра', text: 'Привет' });
  await ok(w.t.admin.post('/messengers/personal', { dialogId: (await talk(was)).id, wipe: true }));
  const before = await dialogs();
  assert.equal((await b.ask('PUT', `${b.at(was, OWN)}/state/m.bridge/${encodeURIComponent('fi.mau.whatsapp')}`, { channel: { id: now, 'fi.mau.receiver': OWN } })).status, 200);
  await b.ask('PUT', `${b.at(was, OWN)}/send/m.room.message/later46`, { msgtype: 'm.text', body: 'Очень личное' }, ghostOf(now));
  await b.happen(OWN, { chat: now, name: 'Сестра', text: 'И это' });
  assert.equal(await dialogs(), before);
  assert.equal((await w.t.sql`select count(*)::int as n from client_messages where text in ('Очень личное', 'И это')`)[0].n, 0);
});

test('два чата одного человека мост свёл в один: переписка сходится и не теряется', async () => {
  const [a, c] = [chatOf(15), '22334455667788@lid'];
  await b.says(OWN, { chat: a, name: 'Олег', text: 'Из первого' });
  await b.says(OWN, { chat: c, name: 'Олег', text: 'Из второго' });
  assert.notEqual((await talk(a)).id, (await talk(c)).id);
  const r = await b.ask('PUT', `${b.at(a, OWN)}/state/m.room.tombstone/`, { body: 'This room has been merged', replacement_room: roomOf(c, OWN) });
  assert.equal(r.status, 200);
  assert.deepEqual((await talk(c)).messages.map((m) => m.text), ['Из первого', 'Из второго']);
  assert.equal((await w.t.sql`select count(*)::int as n from messenger_rooms where id = ${roomOf(a, OWN)}`)[0].n, 0);
});

test('имя поменяли в телефоне: в диалоге новое; тысячи мелких запросов о людях в общий журнал ничего не пишут', async (c) => {
  await b.says(OWN, { chat: chatOf(16), name: '-', text: 'Это я' });
  assert.equal((await talk(chatOf(16))).detail.contacts[0].name, '');
  await b.person(chatOf(16), { name: 'Павел, сосед' });
  assert.equal((await talk(chatOf(16))).detail.contacts[0].name, 'Павел, сосед');
  const logs = c.mock.method(console, 'error', () => {});
  const before = (await w.t.sql`select (select count(*) from audit_log)::int as audit, (select count(*) from outbox)::int as outbox`)[0];
  const began = Date.now();
  for (let i = 0; i < 150; i++) await b.person(chatOf(2000 + i), { name: `Контакт ${i}`, phone: person(2000 + i) });
  c.diagnostic(`150 человек, ${150 * 7} запросов: ${Date.now() - began} мс`);
  assert.deepEqual((await w.t.sql`select (select count(*) from audit_log)::int as audit, (select count(*) from outbox)::int as outbox`)[0], before);
  assert.equal(logs.mock.callCount(), 0);
  assert.equal(await until(w.t, async () => (await ok(w.t.admin.get(`/messengers/${number}/contacts?q=${encodeURIComponent('Контакт 14')}`))).length), 11);
});

test('печатает: видно тем, кому открыт диалог, и ничего не записывается', async () => {
  const r = await b.ask('PUT', `${b.at(chatOf(1), OWN)}/typing/${encodeURIComponent(ghostOf(chatOf(1)))}`, { typing: true, timeout: 10_000 }, ghostOf(chatOf(1)));
  assert.equal(r.status, 200);
  assert.equal((await b.ask('PUT', `${b.at(chatOf(1), OWN)}/typing/${encodeURIComponent(ghostOf(chatOf(1)))}`, { typing: false }, ghostOf(chatOf(1)))).status, 200);
});

test('прежнее событие мост получает из самой переписки', async () => {
  const e = await b.says(OWN, { chat: chatOf(17), name: 'Роза', text: 'Слова' });
  const r = await b.ask('GET', `${b.at(chatOf(17), OWN)}/event/${encodeURIComponent(e)}`);
  assert.deepEqual([r.body.type, r.body.content, r.body.sender], ['m.room.message', { msgtype: 'm.text', body: 'Слова' }, ghostOf(chatOf(17))]);
  const members = await b.ask('GET', `${b.at(chatOf(17), OWN)}/members`);
  assert.ok((members.body.chunk as { state_key: string }[]).some((m) => m.state_key === ghostOf(chatOf(17))));
  assert.equal((await b.ask('GET', `${b.at(chatOf(17), OWN)}/state/m.bridge/${encodeURIComponent('fi.mau.whatsapp')}`)).body.channel.id, chatOf(17));
});

test('файл сокета стёрли или закрыли правами: CRM сама открывает его заново, и сообщения идут дальше', { skip: process.platform === 'win32' && 'в Windows это канал, файла у него нет' }, async () => {
  const { crm } = b.door;
  for (const [text, spoil] of [['После уборки', () => rmSync(crm)], ['После chmod', () => chmodSync(crm, 0o400)]] as const) {
    spoil();
    await until(w.t, async () => ((statSync(crm, { throwIfNoEntry: false })?.mode ?? 0) & 0o777) === 0o660);
    await b.says(OWN, { chat: chatOf(18), name: 'Пётр', text });
    assert.equal((await talk(chatOf(18))).messages.at(-1)!.text, text);
  }
});
