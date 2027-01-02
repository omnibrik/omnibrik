// Instagram, отправка: что уходит, чем отвечает Instagram и кому можно написать первым.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import type { ClientMessage, DialogDetail } from '@crm/shared/talk';
import { config } from '../src/config.ts';
import { ig } from '../src/modules/messengers/nets/ig.ts';
import { aacLength } from '../src/modules/messengers/send.ts';
import { ok, settle, world, type World } from './channels-kit.ts';
import { connectInsta, FakeInsta, INFO } from './messengers-ig-kit.ts';
import { numberView, roomOf, until, userOf, type Wire } from './messengers-kit.ts';
import { upload } from './talk-kit.ts';

const b = new FakeInsta();
const OWN = b.own;
let w: World;
let shop = '';
const loud = { error: console.error, log: console.log, warn: console.warn };
before(async () => {
  for (const k of ['error', 'log', 'warn'] as const) console[k] = () => {};
  ig.pace = 50;
  b.install();
  await b.start();
  w = await world();
  await settle(w.t);
  shop = await connectInsta(w.t, b, 'Инстаграм', { perMinute: 1000, first: true, firstDaily: 100 });
});
after(async () => {
  Object.assign(console, loud);
  assert.equal(b.broken, '', 'такого запроса быть не должно');
  await w?.t.close();
  await b.remove();
});
beforeEach(async () => {
  Object.assign(b, { fate: 'ok', got: [], dropped: [], reached: b.reached });
  await w.t.sql`update messenger_accounts set quiet_until = null, state = 'on', error = null`;
  await w.t.sql`delete from notifications`;
});

const room = (chat: string) => roomOf(chat, OWN);
const talk = async (chat: string): Promise<string> => (await w.t.sql`select dialog_id from contacts where channel = ${ig.channel} and address = ${chat}`)[0]?.dialog_id;
let n = 0;
async function hello(): Promise<{ id: string; event: string; chat: string }> {
  const chat = String(5200 + ++n);
  const event = await b.says(OWN, { chat, name: `Клиент ${n}`, nick: `client_${n}`, text: 'Здравствуйте' });
  return { id: await talk(chat), event, chat };
}
const reply = (id: string, body: Record<string, unknown>) => ok<{ id: string }>(w.t.admin.post(`/inbox/${id}/messages`, body));
const look = async (id: string): Promise<DialogDetail> => ok(w.t.admin.get(`/inbox/${id}`));
const become = (dialog: string, id: string, ...status: string[]): Promise<ClientMessage> => until(w.t, async () => { const m = (await look(dialog)).messages.find((x) => x.id === id); return m && status.includes(m.status) && m; });
const got = (chat: string, type = 'm.room.message') => b.got.filter((e) => e.room_id === room(chat) && e.type === type);
const file = (name: string, mime: string) => upload(w.t, w.t.admin, name, mime);
const box = (type: string, body: Buffer) => { const h = Buffer.alloc(8); h.writeUInt32BE(body.length + 8); h.write(type, 4, 'latin1'); return Buffer.concat([h, body]); };
/** Голосовое, как его пишет браузер: MP4 с AAC. */
const m4a = (seconds: number, codec = 'mp4a'): Buffer => {
  const mvhd = Buffer.alloc(100);
  mvhd.writeUInt32BE(1000, 12);
  mvhd.writeUInt32BE(seconds * 1000, 16);
  return Buffer.concat([box('ftyp', Buffer.from('isom0000')), box('moov', Buffer.concat([box('mvhd', mvhd), box('trak', Buffer.from(codec))])), box('mdat', Buffer.from('звук'))]);
};
async function voice(name: string, mime: string, data: Buffer): Promise<string> {
  const id = await file(name, mime);
  const [f] = await w.t.sql`select path from files where id = ${id}`;
  writeFileSync(resolve(config.dataDir, 'files', f.path), data);
  await w.t.sql`update files set size = ${data.length} where id = ${id}`;
  return id;
}
async function first(address: string, body: Record<string, unknown>): Promise<{ dialog: string; id: string }> {
  const [d] = await w.t.sql`insert into dialogs (name) values (${address.replace('nick:', '@')}) returning id`;
  await w.t.sql`insert into contacts (dialog_id, channel, account, address, label) values (${d.id}, ${ig.channel}, ${shop}, ${address}, ${address.replace('nick:', '@')})`;
  return { dialog: d.id, id: (await reply(d.id, body)).id };
}

test('1000 знаков уходят, 1001 нет: ни сообщением, ни правкой', async () => {
  const d = await hello();
  const { id } = await reply(d.id, { text: 'я'.repeat(1000) });
  await become(d.id, id, 'sent');
  const r = await w.t.admin.post(`/inbox/${d.id}/messages`, { text: 'я'.repeat(1001) });
  assert.deepEqual([r.status, /не больше 1\s?000 знаков/.test(r.body.error.message)], [400, true]);
  assert.equal((await w.t.admin.patch(`/inbox/messages/${id}`, { text: 'я'.repeat(1001) })).status, 400);
  assert.equal(got(d.chat).length, 1);
});

test('файл с текстом это два сообщения: сначала файл, потом текст, и цитата стоит на тексте', async () => {
  const d = await hello();
  const { messages } = await look(d.id);
  const { id } = await reply(d.id, { text: 'Вот счёт', files: [await file('счёт.pdf', 'application/pdf'), await file('фото.png', 'image/png')], replyTo: messages[0].id });
  await become(d.id, id, 'sent');
  const list = got(d.chat).map((e) => e.content);
  assert.deepEqual(list.map((c) => [c.msgtype, c.body]), [['m.file', 'счёт.pdf'], ['m.image', 'фото.png'], ['m.text', 'Вот счёт']]);
  assert.deepEqual(list.map((c) => c['m.relates_to']?.['m.in_reply_to']?.event_id), [undefined, undefined, d.event]);
  assert.deepEqual(b.dropped, [], 'ни подпись, ни цитата не потерялись');
  // Правим текст, а не файл. С телефона его правят так же.
  await ok(w.t.admin.patch(`/inbox/messages/${id}`, { text: 'Вот верный счёт' }));
  await until(w.t, async () => { const m = (await look(d.id)).messages.at(-1)!; return m.text === 'Вот верный счёт' && !m.act; });
  const [, , text] = got(d.chat);
  assert.deepEqual([b.got.at(-1)!.content['m.relates_to'].event_id, b.got.at(-1)!.content['m.new_content'].msgtype], [text.event_id, 'm.text']);
  await b.says(OWN, { chat: d.chat, me: true, content: { msgtype: 'm.text', body: '* С телефона', 'm.new_content': { msgtype: 'm.text', body: 'С телефона' }, 'm.relates_to': { rel_type: 'm.replace', event_id: text.event_id } } });
  assert.equal((await look(d.id)).messages.at(-1)!.text, 'С телефона');
  // Удаление убирает все три части.
  await ok(w.t.admin.del(`/inbox/messages/${id}`));
  await until(w.t, async () => (await look(d.id)).messages.at(-1)!.removed);
  assert.equal(got(d.chat, 'm.room.redaction').length, 3);
});

test('голосовое уходит голосовым, а другой звук документом: об этом сказано и до записи', async () => {
  assert.deepEqual([aacLength(m4a(7)), aacLength(m4a(7, 'Opus')), aacLength(Buffer.from('OggS и что-то ещё')), aacLength(Buffer.concat([m4a(7), Buffer.from('mp4a vide')]))], [7000, null, null, 7000]);
  const d = await hello();
  for (const f of [await voice('Голосовое.m4a', 'audio/mp4', m4a(7)), await voice('Опус.m4a', 'audio/mp4', m4a(7, 'Opus')), await file('запись.wav', 'audio/wav'), await file('песня.mp3', 'audio/mpeg'), await file('заметка.ogg', 'audio/ogg')]) await become(d.id, (await reply(d.id, { text: '', files: [f] })).id, 'sent');
  const list = got(d.chat).map((e) => e.content as Wire);
  assert.deepEqual(list.map((c) => [c.msgtype, c.filename, !!c['org.matrix.msc3245.voice']]), [['m.audio', 'Голосовое.m4a', true], ['m.file', 'Опус.m4a', false], ['m.file', 'запись.wav', false], ['m.file', 'песня.mp3', false], ['m.file', 'заметка.ogg', false]]);
  assert.deepEqual([list[0].info.mimetype, list[0].info.duration, list[0]['org.matrix.msc1767.audio'].duration], ['audio/mp4', 7000, 7000]);
});

test('картинки и видео, которые берёт Instagram, уходят собой, остальное документом', async () => {
  const d = await hello();
  const files = [];
  for (const [name, mime] of [['а.gif', 'image/gif'], ['б.webp', 'image/webp'], ['в.mov', 'video/quicktime'], ['г.webm', 'video/webm'], ['д.3gp', 'video/3gpp'], ['е.heic', 'image/heic']]) files.push(await file(name, mime));
  await become(d.id, (await reply(d.id, { text: '', files })).id, 'sent');
  assert.deepEqual(got(d.chat).map((e) => e.content.msgtype), ['m.image', 'm.image', 'm.video', 'm.video', 'm.file', 'm.file']);
});

test('«Повторить» уходит с тем же числом: дошло прошлой попыткой, второго у клиента нет', async () => {
  const d = await hello();
  b.fate = { info: INFO.silent };
  const { id } = await reply(d.id, { text: 'Дошло ли?' });
  const m = await become(d.id, id, 'failed');
  assert.equal(m.unsure, true);
  assert.match(m.error!, /неизвестно, дошло ли/);
  b.reached.push(got(d.chat)[0].event_id);
  b.fate = 'ok';
  await ok(w.t.admin.post(`/inbox/messages/${id}/retry`));
  await become(d.id, id, 'sent');
  const sent = got(d.chat);
  assert.deepEqual([sent.length, sent[0].event_id === sent[1].event_id], [2, true]);
});

test('каждый отказ моста: что с сообщением, что с аккаунтом, и повторяет ли CRM сама', async () => {
  // Раз в десять секунд CRM сама спрашивает мост о связи, и его «на связи» стёрло бы отказ раньше, чем на него посмотрит проверка.
  const login = b.logins.get(userOf(shop))!;
  const { state } = login;
  login.state = '';
  for (const [what, want] of Object.entries({
    silent: [true, 'on'], closed: [true, 'on'], late: [true, 'on'], request: [true, 'on'], graphql: [true, 'on'], odd: [true, 'on'], rejected: [false, 'on'], gone: [false, 'on'],
    out: [false, 'out'], challenge: [false, 'limited'], checkpoint: [false, 'limited'], consent: [false, 'limited'], suspended: [false, 'limited'],
  } as Record<keyof typeof INFO, [boolean, string]>)) {
    const d = await hello();
    b.got = [];
    b.fate = { info: INFO[what as keyof typeof INFO] };
    const { id } = await reply(d.id, { text: `Ответ ${what}` });
    const m = await become(d.id, id, 'failed');
    await settle(w.t);
    // Аккаунт помечаем сразу вслед за сообщением, но не тем же действием.
    if (want[1] !== 'on') await until(w.t, async () => (await numberView(w.t, shop)).state !== 'on');
    assert.deepEqual([!!m.unsure, (await numberView(w.t, shop)).state], want, what);
    assert.equal(got(d.chat).length, 1, `${what}: сама CRM не повторяет`);
    assert.doesNotMatch(m.error!.replaceAll('Instagram', ''), /[a-z]{4,}/i, what);
    b.fate = 'ok';
    // Связь у моста прежняя: о закрытом аккаунте он расскажет сам, а здесь возвращаем как было.
    await w.t.sql`update messenger_accounts set state = 'on', error = null`;
  }
  login.state = state;
});

test('аккаунт был не на связи: сообщение уходит само, и человеку делать нечего', async () => {
  const d = await hello();
  b.fate = { info: INFO.away };
  const { id } = await reply(d.id, { text: 'Сейчас' });
  await until(w.t, async () => got(d.chat).length === 1 && (await w.t.sql`select 1 from client_messages where id = ${id} and status = 'queued'`).length);
  b.fate = 'ok';
  await w.t.sql`update client_messages set next_at = now() where id = ${id}`;
  await become(d.id, id, 'sent');
});

test('Instagram просит писать реже: стоит весь аккаунт, администратору сказано один раз, вторая пауза длиннее', async () => {
  const [d, other] = [await hello(), await hello()];
  const until1 = async () => (await w.t.sql`select extract(epoch from quiet_until - now())::int as s from messenger_accounts where account_id = ${shop}`)[0].s as number;
  const told = async () => (await w.t.sql`select 1 from notifications where user_id = ${w.t.admin.id} and text ~ 'CRM сделала паузу'`).length;
  b.fate = { info: INFO.often };
  const one = await become(d.id, (await reply(d.id, { text: 'Раз' })).id, 'failed');
  assert.deepEqual([one.unsure, /неизвестно, дошло ли/.test(one.error!)], [true, true], 'прежняя попытка могла пройти');
  b.fate = 'ok';
  await until(w.t, async () => (await until1()) > 0);
  assert.ok(Math.abs((await until1()) - 900) < 30);
  assert.equal(await told(), 1);
  const was = b.got.length;
  const { id } = await reply(other.id, { text: 'Подожду' });
  await until(w.t, async () => /^Instagram просит подождать до/.test((await w.t.sql`select error from client_messages where id = ${id}`)[0].error ?? ''));
  assert.equal(b.got.length, was);
  // Пауза кончилась, и просьба повторилась: теперь час.
  await w.t.sql`update messenger_accounts set quiet_until = now() - interval '1 minute' where account_id = ${shop}`;
  await w.t.sql`update client_messages set next_at = now() where id = ${id}`;
  b.fate = { info: INFO.often };
  await become(other.id, id, 'failed');
  await until(w.t, async () => (await until1()) > 0);
  assert.ok(Math.abs((await until1()) - 3600) < 30);
});

test('сообщения одного аккаунта уходят не чаще, чем раз в секунду', async () => {
  const d = await hello();
  ig.pace = 400;
  const t = Date.now();
  const { id } = await reply(d.id, { text: 'И текст', files: [await file('а.pdf', 'application/pdf'), await file('б.pdf', 'application/pdf')] });
  await become(d.id, id, 'sent');
  assert.ok(Date.now() - t >= 800);
  ig.pace = 50;
});

test('написать первым: человека находят по точному @имени, номер чата приходит из поиска', async () => {
  b.seed('6300', { name: 'Денис', nick: 'denis_t' }, []);
  b.seed('6301', { name: 'Другой', nick: 'denis_t2' }, []);
  const a = await first('nick:denis_t', { text: 'Здравствуйте, это магазин' });
  await become(a.dialog, a.id, 'sent');
  assert.deepEqual([await talk('6300'), await talk('6301')], [a.dialog, undefined]);
  assert.ok(b.asked.some((x) => x.endsWith('/create_dm/6300')) && !b.asked.some((x) => /create_dm\/(%40|@)/.test(x)));
  const [c] = await w.t.sql`select name, label from contacts where dialog_id = ${a.dialog}`;
  assert.deepEqual({ ...c }, { name: 'Денис', label: '@denis_t' });
  // Второй раз не ищем: чат уже есть.
  const { searches } = b;
  await become(a.dialog, (await reply(a.dialog, { text: 'Ещё' })).id, 'sent');
  assert.equal(b.searches, searches);
  const no = await first('nick:nobody_here', { text: 'Кто вы?' });
  assert.match((await become(no.dialog, no.id, 'failed')).error!, /такого @имени в Instagram нет/);
  await ok(w.t.admin.post(`/messengers/${shop}/personal`, { nicks: ['denis_t2'] }));
  await assert.rejects(first('nick:denis_t2', { text: 'Привет' }), /«Личное»/);
  // @имя с тех пор сменилось: тогда узнаём по номеру чата, когда нашли.
  await w.t.sql`update messenger_skip set nick = '', chat = '6301' where nick = 'denis_t2'`;
  await w.t.sql`delete from contacts where address = 'nick:denis_t2'`;
  const own = await first('nick:denis_t2', { text: 'Привет' });
  assert.match((await become(own.dialog, own.id, 'failed')).error!, /«Личное»/);
  assert.ok(!b.asked.some((x) => x.endsWith('/create_dm/6301')));
});

test('самым первым сообщением Instagram берёт только текст: файл без слов не уходит, а со словами идёт следом', async () => {
  b.seed('6310', { name: 'Фая', nick: 'faya' }, []);
  const pdf = await file('каталог.pdf', 'application/pdf');
  const a = await first('nick:faya', { text: '', files: [pdf] });
  const m = await become(a.dialog, a.id, 'failed');
  assert.match(m.error!, /^Первым сообщением этому человеку можно отправить только текст/);
  const chat = '6310';
  assert.equal(got(chat).length, 0);
  const { id } = await reply(a.dialog, { text: 'Наш каталог', files: [await file('каталог.pdf', 'application/pdf')] });
  await become(a.dialog, id, 'sent');
  assert.deepEqual(got(chat).map((e) => e.content.msgtype), ['m.text', 'm.file']);
  // Дальше файл идёт первым, как обычно.
  await become(a.dialog, (await reply(a.dialog, { text: 'И ещё', files: [await file('два.pdf', 'application/pdf')] })).id, 'sent');
  assert.deepEqual(got(chat).slice(2).map((e) => e.content.msgtype), ['m.file', 'm.text']);
});

test('мост упал посреди отправки файла с текстом: вернувшееся узнано по частям, и второго в диалоге нет', async () => {
  const d = await hello();
  b.fate = 'silent';
  const { id } = await reply(d.id, { text: 'Смета', files: [await file('а.pdf', 'application/pdf'), await file('б.pdf', 'application/pdf')] });
  await until(w.t, async () => got(d.chat).length === 3);
  b.fate = 'ok';
  await b.stop();
  await new Promise((go) => setTimeout(go, 50));
  await b.start();
  const body = Buffer.from('содержимое');
  for (const name of ['а.pdf', 'б.pdf']) await b.says(OWN, { chat: d.chat, me: true, file: { name, mime: 'application/pdf', data: body } });
  await b.says(OWN, { chat: d.chat, me: true, text: 'Смета' });
  await become(d.id, id, 'sent');
  const { messages } = await look(d.id);
  assert.deepEqual(messages.map((m) => [m.text, m.files.length]), [['Здравствуйте', 0], ['Смета', 2]]);
});
