// Телеграм с обычного аккаунта: что приходит и чем становится во «Входящих». Слова моста взяты из его исходников: pkg/connector/tomatrix.go и handletelegram.go, v0.2612.0.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { addWords } from '@crm/shared/i18n';
import type { ClientMessage, DialogDetail } from '@crm/shared/talk';
import { tg } from '../src/modules/messengers/nets/tg.ts';
import { sweep } from '../src/modules/messengers/serve.ts';
import { watchCalls, watchRooms } from '../src/modules/messengers/take.ts';
import { ok, settle, world, type World } from './channels-kit.ts';
import { connectNumber, FakeBridge, opus, roomOf, userOf, type News } from './messengers-kit.ts';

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
  shop = await connectNumber(w.t, b, 'Телеграм', OWN, { perMinute: 1000 });
});
after(async () => {
  await w?.t.close();
  await b.remove();
});

const chatOf = (n: number) => `user:${70000 + n}`;
const dialogOf = async (chat: string): Promise<string | undefined> => (await w.t.sql`select dialog_id from contacts where channel = 'telegram_bridge' and address = ${chat}`)[0]?.dialog_id;
const look = async (chat: string, who = w.t.admin): Promise<DialogDetail> => ok(who.get(`/inbox/${await dialogOf(chat)}`));
const last = async (chat: string): Promise<ClientMessage & { hidden?: string }> => (await look(chat)).messages.at(-1)!;
/** Каждое сообщение моста несёт таймер, обычно пустой: он ничего не значит. */
const says = (n: number, x: Omit<News, 'chat'>) => b.says(OWN, { chat: chatOf(n), ...x, ...(x.content ? { content: { 'com.beeper.disappearing_timer': {}, ...x.content } } : {}) });
const text = (body: string, html?: string, more: object = {}) => ({ content: { msgtype: 'm.text', body, ...(html === undefined ? {} : { format: 'org.matrix.custom.html', formatted_body: html }), ...more } });
const bot = (body: string, more: object = {}) => ({ content: { msgtype: 'm.notice', body, ...more } });
const waits = async (chat: string): Promise<boolean> => !!(await look(chat)).waitingSince;

test('подпись диалога: @имя, потом телефон, потом конец внутреннего номера; сам номер не виден никому', async () => {
  await says(1, { name: 'Анна', nick: 'Anna_K', phone: '12025550111', text: 'Привет' });
  await says(2, { name: 'Борис', phone: '12025550112', text: 'Привет' });
  await says(3, { text: 'Привет' });
  const seen = [];
  for (const n of [1, 2, 3]) { const d = await look(chatOf(n)); seen.push([d.name, d.contacts[0].label, d.contacts[0].phone]); }
  assert.deepEqual(seen, [['Анна', '@Anna_K', '12025550111'], ['Борис', '+12025550112', '12025550112'], ['Без имени, …03', 'Без имени, …03', '']]);
  // Клиент удалил аккаунт: мост пишет вместо имени «-», а имя в диалоге остаётся.
  await b.meet(chatOf(1), { name: '-' });
  assert.equal((await look(chatOf(1))).name, 'Анна');
});

test('@имя перешло к другому человеку, и он написал сам: у прежнего владельца его больше нет', async () => {
  await says(41, { name: 'Анна', text: 'Я первая', nick: 'One_Nick', phone: '12025550141' });
  await says(42, { name: 'Другая', text: 'Я вторая', nick: 'one_nick' });
  const label = async (n: number) => (await look(chatOf(n))).contacts[0].label;
  assert.deepEqual([await label(41), await label(42)], ['+12025550141', '@one_nick']);
  assert.equal((await w.t.sql`select 1 from messenger_people where lower(nick) = 'one_nick'`).length, 1);
});

test('пересланное, ответ на историю и на чужой чат: английских слов нет, настоящий текст цел', async () => {
  const fwd = (x: string, inner: string) => text(`Forwarded message from ${x}\n\n${inner.split('\n').map((l) => `> ${l}`).join('\n')}`, `Forwarded message from <a href="https://matrix.to/#/@telegram_5:crm.local">${x}</a><br><blockquote data-telegram-forward>${inner}</blockquote>`);
  for (const [what, want] of [
    [fwd('Мария Ким', 'Первая строка\n\nВторая'), 'Переслано: Мария Ким\nПервая строка\n\nВторая'],
    [fwd('unknown channel', 'Новость'), 'Переслано\nНовость'],
    [fwd(userOf(shop), 'Наше же'), 'Переслано\nНаше же'],
    [text('In reply to a story by Магазин\n\nСколько стоит?', '<blockquote>In reply to a story by <a href="x">Магазин</a></blockquote>Сколько стоит?'), 'Ответ на историю: Магазин\nСколько стоит?'],
    [text('In reply to Новости города\n\nЭто вы?', '<blockquote data-telegram-partial-reply>In reply to <strong>Новости города</strong>:<br>цитата</blockquote>Это вы?'), 'Ответ на сообщение из другого чата: Новости города\nЭто вы?'],
    // Выделенный кусок сообщения из этого же чата: в тексте моста о нём ни слова.
    [text('Да, этот', '<blockquote data-telegram-partial-reply>кусок</blockquote>Да, этот'), 'Да, этот'],
    // То же самое написал сам человек: это его слова.
    [text('Forwarded message from Иван\n\nтак и написано'), 'Forwarded message from Иван\n\nтак и написано'],
    [text('In reply to your letter', undefined), 'In reply to your letter'],
  ] as const) {
    await says(4, what);
    assert.equal((await last(chatOf(4))).text, want);
  }
  // Пересланный снимок с подписью и без: подпись моста уходит, файл остаётся.
  const photo = { name: 'image.jpg', mime: 'image/jpeg', data: Buffer.from('снимок') };
  const html = 'Forwarded message from <strong>Мария</strong>';
  await says(4, { file: photo, content: { body: 'Forwarded message from Мария\n\n> Смотрите\n> какой', formatted_body: `${html}<br><blockquote data-telegram-forward>Смотрите<br>какой</blockquote>` } });
  const one = await last(chatOf(4));
  assert.deepEqual([one.text, one.files.map((f) => f.name)], ['Переслано: Мария\nСмотрите\nкакой', ['Фото.jpg']]);
  await says(4, { file: photo, content: { body: 'Forwarded message from Мария\n\n> ', formatted_body: html } });
  assert.equal((await last(chatOf(4))).text, 'Переслано: Мария');
});

test('контакт, место, опрос, кубик, игра и стикеры читаются обычными словами', async () => {
  const geo = (note: string, body: string, more: object = {}) => ({ content: { msgtype: 'm.location', geo_uri: 'geo:55.755800,37.617300', body: `${note}: ${body}\nhttps://maps.google.com/?q=55.755800,37.617300`, formatted_body: 'x', 'org.matrix.msc3488.location': { uri: 'geo:55.755800,37.617300', description: note }, ...more } });
  const map = 'https://www.openstreetmap.org/?mlat=55.7558&mlon=37.6173#map=16/55.7558/37.6173';
  const coords = '55.7558° N, 37.6173° E';
  for (const [what, want] of [
    [text('Shared contact info for Иван Петров: +12025550123', 'Shared contact info for <a href="x">Иван Петров</a>: +12025550123', { 'fi.mau.telegram.contact': { user_id: 5, first_name: 'Иван', last_name: 'Петров', phone_number: '12025550123' } }), 'Контакт: Иван Петров\n+12025550123'],
    [text('🎲 Dice roll result: 4', '<h4>x</h4>', { 'fi.mau.telegram.dice': { emoticon: '🎲', value: 4 } }), '🎲 Выпало: 4'],
    [text('Poll: Когда вам удобно?\n1. Утром\n2. Вечером, после 6\nOpen the Telegram app to vote.', '<strong>Poll</strong>: Когда вам удобно?<ol><li>Утром</li></ol>Open the Telegram app to vote.'), 'Опрос: Когда вам удобно?\n• Утром\n• Вечером, после 6'],
    [text('Game: Тетрис. Open the Telegram app to play.'), 'Игра: Тетрис'],
    [geo('Location', coords), `Место на карте\n${map}`],
    [geo('Live Location (see your Telegram client for live updates)', coords), `Место на карте\n${map}`],
    [geo('Кофейня', `Тверская, 1 (${coords})`, { 'fi.mau.telegram.venue_id': '4b' }), `Кофейня, Тверская, 1\n${map}`],
  ] as const) {
    await says(5, what);
    assert.equal((await last(chatOf(5))).text, want);
  }
  await says(5, { type: 'm.sticker', file: { name: '😀', mime: 'image/webp', data: Buffer.from('стикер') }, content: { msgtype: undefined, filename: undefined } });
  assert.deepEqual((await last(chatOf(5))).files.map((f) => f.name), ['Стикер.webp']);
  await says(5, { type: 'm.sticker', file: { name: '🔥', mime: 'video/lottie+json', data: Buffer.from('{}') }, content: { msgtype: undefined, filename: undefined } });
  const moving = await last(chatOf(5));
  assert.deepEqual([moving.text, moving.files.length], ['Анимированный стикер 🔥', 0]);
  // Пересланные стикеры мост превращает в снимки с подписью.
  const again = (emoji: string, mime: string) => says(5, { file: { name: emoji, mime: 'image/webp', data: Buffer.from(emoji) }, content: { msgtype: 'm.image', body: 'Forwarded message from Мария\n\n> ', formatted_body: 'Forwarded message from <strong>Мария</strong>', info: { mimetype: mime } } });
  await again('😀', 'image/webp');
  const sent = await last(chatOf(5));
  assert.deepEqual([sent.text, sent.files.map((f) => f.name)], ['Переслано: Мария', ['Стикер.webp']]);
  await again('🔥', 'video/lottie+json');
  assert.equal((await last(chatOf(5))).text, 'Переслано: Мария. Анимированный стикер 🔥');
  const film = (name: string, flag: string) => says(5, { file: { name, mime: name.endsWith('webm') ? 'video/webm' : 'video/mp4', data: Buffer.from(name) }, content: { info: { mimetype: 'video/mp4', [flag]: true } } });
  await film('😎.webm', 'fi.mau.telegram.animated_sticker');
  assert.deepEqual((await last(chatOf(5))).files.map((f) => f.name), ['Стикер.webm']);
  await film('video_document.mp4', 'fi.mau.telegram.round_message');
  assert.deepEqual((await last(chatOf(5))).files.map((f) => f.name), ['Видеосообщение.mp4']);
});

test('файлы: имена моста заменены своими, у документа остаётся настоящее', async () => {
  for (const [file, more, want] of [
    [{ name: 'image.jpg', mime: 'image/jpeg' }, {}, 'Фото.jpg'],
    [{ name: 'live_photo.mp4', mime: 'video/mp4' }, {}, 'Видео.mp4'],
    [{ name: 'Voice message.ogg', mime: 'audio/ogg', voice: true }, {}, 'Голосовое.ogg'],
    [{ name: 'audio_document.mp3', mime: 'audio/mpeg' }, {}, 'Аудио.mp3'],
    [{ name: 'image_document.png', mime: 'image/png' }, {}, 'Фото.png'],
    [{ name: 'file_document', mime: 'application/octet-stream' }, {}, 'Файл'],
    // Имя документа мост кладёт в body и поля filename не присылает.
    [{ name: 'Смета на кухню.pdf', mime: 'application/pdf' }, { filename: undefined }, 'Смета на кухню.pdf'],
  ] as const) {
    await says(6, { file: { ...file, data: file.mime === 'audio/ogg' ? opus(2) : Buffer.from(`${file.name}`) }, content: { info: { mimetype: file.mime }, ...more } });
    const m = await last(chatOf(6));
    assert.deepEqual([m.text, m.files.map((f) => f.name)], ['', [want]]);
  }
  await says(6, { file: { name: 'Прайс.pdf', mime: 'application/pdf', data: Buffer.from('прайс'), caption: 'Это нужно?' } });
  const m = await last(chatOf(6));
  assert.deepEqual([m.text, m.files[0].name], ['Это нужно?', 'Прайс.pdf']);
});

test('тот же стикер второй раз мост не присылает, а называет прежний адрес: он виден и через два дня', async () => {
  const sticker = (n: number) => says(n, { type: 'm.sticker', file: { name: '👋', mime: 'image/webp', data: Buffer.from('привет'), id: 'doc-77' }, content: { msgtype: undefined, filename: undefined } });
  await sticker(7);
  await w.t.sql`update messenger_media set created_at = now() - interval '2 days'`;
  await sweep(w.t.sql);
  await sticker(8);
  assert.deepEqual((await last(chatOf(8))).files.map((f) => f.name), ['Стикер.webp']);
  // Файла уже нет совсем: просить клиента прислать его снова бесполезно, мост опять назовёт тот же адрес.
  await w.t.sql`delete from messenger_media`;
  await sticker(7);
  const lost = await last(chatOf(7));
  assert.deepEqual([lost.hidden, lost.text], ['phone', 'Файл, который остался только в телефоне: в CRM он не загрузился']);
});

test('то, что видно только в телефоне, названо по-русски; о самом чате Телеграм в диалог не пишет', async () => {
  for (const [what, want] of [
    [bot('You received a view once photo. For added privacy, you can only open it on the Telegram app.'), 'Одноразовое вложение: открыть его можно только в телефоне'],
    [bot('You received a view once video. For added privacy, you can only open it on the Telegram app.\n\nТолько тебе'), 'Одноразовое вложение: открыть его можно только в телефоне\nТолько тебе'],
    [bot('Failed to transfer media. Check Telegram app.'), 'Файл, который остался только в телефоне: в CRM он не загрузился'],
    [bot('Too large file фильм.mkv (1843.20 MiB)'), 'Файл слишком большой для CRM. Откройте его в телефоне'],
    [bot('Unsupported photo message. Check Telegram app.'), 'Сообщение, которое видно только в Телеграме на телефоне'],
    [bot('Stories are not yet supported. Open Telegram to view.', { 'fi.mau.telegram.unsupported': true }), 'Сообщение, которое видно только в Телеграме на телефоне'],
    [bot('This message is not supported on your version of Mautrix-Telegram. Please check https://github.com/mautrix/telegram or ask your bridge administrator about possible updates.', { 'fi.mau.telegram.unsupported': true }), 'Сообщение, которое видно только в Телеграме на телефоне'],
    [bot('Empty message', { 'fi.mau.telegram.unexpected_empty_message': true }), 'Сообщение, которое видно только в Телеграме на телефоне'],
    [bot('An error occurred while processing an incoming message', { 'fi.mau.bridge.internal_error': {} }), 'Сообщение, которое видно только в Телеграме на телефоне'],
  ] as const) {
    await says(9, what);
    const m = await last(chatOf(9));
    assert.deepEqual([m.text, m.hidden], [want, 'phone']);
  }
  const chat = chatOf(10);
  for (const body of ['Joined Telegram', 'Took a screenshot', 'Pinned a message', 'Changed the chat theme to 🎄', 'Disabled the chat theme', 'Set a new wallpaper for this chat', 'Sent a gift: 3 months of Telegram Premium', 'Unique collectible: Кот #7', 'Turned the gift into a unique collectible', 'Transferred a gift', 'Boosted the group']) await says(10, { name: 'Старый знакомый', ...bot(body) });
  assert.equal(await dialogOf(chat), undefined, 'диалог от таких слов не заводится');
  await says(10, { text: 'А вот теперь вопрос' });
  assert.equal((await look(chat)).messages.length, 1);
});

test('правка, удаление и отклики; пустой таймер ничего не стирает, настоящий стирает и здесь', async () => {
  const { t } = w;
  const chat = chatOf(11);
  const first = await says(11, { name: 'Вера', ...text('Двести штук') });
  await says(11, { content: { msgtype: 'm.text', body: '* Триста штук', 'm.new_content': { msgtype: 'm.text', body: 'Триста штук' }, 'm.relates_to': { rel_type: 'm.replace', event_id: first } } });
  assert.deepEqual([(await last(chat)).text, !!(await last(chat)).editedAt], ['Триста штук', true]);
  const react = (key: string) => says(11, { type: 'm.reaction', content: { 'm.relates_to': { rel_type: 'm.annotation', event_id: first, key } } });
  const given = async () => (await t.sql`select react_in from client_messages where external_id = ${first}`)[0].react_in;
  // Своя картинка вместо знака: адрес не показываем.
  const own = await react('mxc://crm.local/0b0b0b0b-0000-4000-8000-000000000000');
  assert.equal(await given(), '⭐');
  // С Premium откликов бывает несколько: сняли последний, виден прежний.
  const fire = await react('🔥');
  assert.equal(await given(), '🔥');
  await b.happen(OWN, { chat, redact: fire });
  assert.equal(await given(), '⭐');
  await b.happen(OWN, { chat, redact: own });
  assert.equal(await given(), null);
  // Удаление приходит от имени автора: таймер был пустым, и что делать с текстом, решает настройка компании.
  await t.sql`insert into settings (key, value) values ('choices', '{"clientGone": true}') on conflict (key) do update set value = settings.value || excluded.value`;
  await b.happen(OWN, { chat, redact: first });
  const kept = (await t.sql`select text, removed_at, meta from client_messages where external_id = ${first}`)[0];
  assert.deepEqual([kept.text, !!kept.removed_at, kept.meta.hidden], ['Триста штук', true, undefined]);
  const timed = await says(11, text('Исчезнет', undefined, { 'com.beeper.disappearing_timer': { type: 'after_send', timer: 86_400_000 } }));
  await b.happen(OWN, { chat, redact: timed });
  const gone = (await t.sql`select text, removed_at, meta from client_messages where external_id = ${timed}`)[0];
  assert.deepEqual([gone.text, !!gone.removed_at, gone.meta.hidden], ['', true, 'timer'], 'мешать таймеру Телеграм запрещает');
});

test('правка подписи к файлу, которого здесь уже нет, меняет только подпись', async () => {
  const chat = chatOf(12);
  const id = await says(12, { file: { name: 'image.jpg', mime: 'image/jpeg', data: Buffer.from('кадр'), caption: 'До' } });
  const url = (await w.t.sql`select f.id from files f join client_files x on x.file_id = f.id join client_messages m on m.id = x.message_id where m.external_id = ${id}`)[0].id;
  await w.t.sql`delete from messenger_media where id = ${url}`;
  const fresh = { msgtype: 'm.image', body: 'После', filename: 'image.jpg', url: `mxc://crm.local/${url}` };
  await says(12, { content: { ...fresh, body: '* После', 'm.new_content': fresh, 'm.relates_to': { rel_type: 'm.replace', event_id: id } } });
  const m = await last(chat);
  assert.deepEqual([m.text, m.files.length], ['После', 1]);
});

// ——— Звонки ———

const RING = bot('Started a call', { 'com.beeper.action_message': { type: 'call', call_type: 'voice' } });
const FILM = bot('Started a video call', { 'com.beeper.action_message': { type: 'call', call_type: 'video' } });
const calls = async (chat: string) => (await look(chat)).messages.filter((m) => m.kind === 'call').map((m) => m.call!);
/** Время прошло: событие о начале звонка пришло столько минут назад. */
const ago = (chat: string, minutes: number) => w.t.sql`update messenger_events set created_at = now() - make_interval(mins => ${minutes}) where kind = 'call' and room_id = ${roomOf(chat, OWN)}`;

test('звонок: два события это одна запись, и ответа ждёт только тот, на который не ответили', async () => {
  const chat = chatOf(20);
  await says(20, { name: 'Звонящий', ...RING });
  assert.deepEqual((await calls(chat)).map((c) => [c.state, c.missed]), [['ringing', false]]);
  assert.equal(await waits(chat), false, 'пока звонит, тревожить рано');
  await says(20, bot('Call missed'));
  assert.deepEqual((await calls(chat)).map((c) => [c.state, c.missed, c.seconds]), [['ended', true, 0]]);
  assert.equal(await waits(chat), true);
  await settle(w.t);
  assert.ok((await w.t.sql`select 1 from notifications where phrase ->> 'text' = 'Пропущенный звонок: {name}'`).length);

  const other = chatOf(21);
  for (const [start, end, seconds] of [[RING, 'Call ended (1 minute and 5 seconds)', 65], [FILM, 'Video call ended (1 hour, 2 minutes and 3 seconds)', 3723], [RING, 'Call disconnected (42 seconds)', 42]] as const) {
    await says(21, start);
    await says(21, bot(end));
    assert.deepEqual((({ state, missed, seconds: s }) => [state, missed, s])((await calls(other)).at(-1)!), ['ended', false, seconds]);
  }
  assert.equal((await calls(other)).length, 3);
  assert.equal(await waits(other), false);
  for (const end of ['Call rejected', 'Video call missed', 'Call ended']) {
    await says(21, bot(end));
    assert.deepEqual((({ state, missed }) => [state, missed])((await calls(other)).at(-1)!), ['ended', true], 'начала мы не видели, а звонок всё равно записан');
  }
});

test('принятый разговор дольше трёх минут пропущенным не становится', async () => {
  const chat = chatOf(22);
  await says(22, RING);
  await watchCalls(w.t.sql, tg);
  assert.equal((await calls(chat))[0].state, 'ringing', 'трёх минут ещё не прошло');
  await ago(chat, 4);
  await watchCalls(w.t.sql, tg);
  assert.deepEqual((await calls(chat)).map((c) => [c.state, c.missed]), [['talk', false]]);
  assert.equal(await waits(chat), false);
  await ago(chat, 40);
  await watchCalls(w.t.sql, tg);
  assert.equal((await calls(chat))[0].state, 'talk');
  await says(22, bot('Call ended (40 minutes and 2 seconds)'));
  assert.deepEqual((await calls(chat)).map((c) => [c.state, c.missed, c.seconds, c.unsure]), [['ended', false, 2402, undefined]]);
  assert.equal(await waits(chat), false);
});

test('о конце звонка Телеграм так и не сказал: через час он неизвестен и ждёт, а опоздавший конец это исправляет', async () => {
  const chat = chatOf(23);
  await says(23, RING);
  await ago(chat, 61);
  await watchCalls(w.t.sql, tg);
  assert.deepEqual((await calls(chat)).map((c) => [c.state, c.missed, c.unsure]), [['ended', true, true]]);
  assert.equal(await waits(chat), true);
  await settle(w.t);
  assert.ok((await w.t.sql`select 1 from notifications where phrase ->> 'text' = 'Звонок, который мог остаться без ответа: {name}'`).length, 'пропущенным его не называем: этого мы не знаем');
  await says(23, bot('Call ended (1 hour and 30 minutes)'));
  assert.deepEqual((await calls(chat)).map((c) => [c.missed, c.seconds, c.unsure]), [[false, 5400, undefined]]);
  assert.equal(await waits(chat), false, 'ответили: ждать нечего');
});

test('звонили мы с телефона, или звонки решили не показывать: записи нет', async () => {
  const chat = chatOf(24);
  await says(24, { text: 'Перезвоните' });
  await says(24, { me: true, ...bot('Call ended (10 seconds)') });
  await says(24, { me: true, ...RING });
  assert.deepEqual(await calls(chat), []);
  await ok(w.t.admin.patch(`/channels/accounts/${shop}`, { data: { calls: 'off' } }));
  await says(24, RING);
  await says(24, bot('Call missed'));
  assert.deepEqual(await calls(chat), []);
  await ok(w.t.admin.patch(`/channels/accounts/${shop}`, { data: { calls: 'note' } }));
  await says(25, RING);
  await says(25, bot('Call missed'));
  assert.deepEqual([(await calls(chatOf(25))).map((c) => c.missed), await waits(chatOf(25))], [[false], false]);
  await ok(w.t.admin.patch(`/channels/accounts/${shop}`, { data: { calls: 'wait' } }));
});

// ——— Обрывы ———

test('мост долго стоял: чат нового человека есть, а сообщения нет. Сотрудник узнаёт, что смотреть нужно в телефоне', async () => {
  const { t } = w;
  await b.open(chatOf(30), OWN, { name: 'Новый человек' });
  await watchRooms(t.sql, tg);
  assert.equal(await dialogOf(chatOf(30)), undefined, 'десяти минут ещё не прошло');
  await t.sql`update messenger_rooms set created_at = now() - interval '11 minutes' where chat = ${chatOf(30)}`;
  for (let i = 0; i < 2; i++) await watchRooms(t.sql, tg);
  const d = await look(chatOf(30));
  assert.deepEqual([d.name, d.messages.map((m) => m.text)], ['Новый человек', ['Этот человек написал, пока CRM была не на связи. Само сообщение посмотрите в телефоне']]);
  assert.ok(d.waitingSince);
});

test('ответ с телефона: пометка, и клиент больше не ждёт; цитата из этого чата остаётся цитатой', async () => {
  const chat = chatOf(31);
  const id = await says(31, { text: 'Во сколько закрываетесь?', ts: Date.now() - 60_000 });
  assert.equal(await waits(chat), true);
  await says(31, { me: true, ...text('В девять', undefined, { 'm.relates_to': { 'm.in_reply_to': { event_id: id } } }) });
  const m = await last(chat);
  assert.deepEqual([m.incoming, m.byPhone, m.replyTo?.text, await waits(chat)], [false, true, 'Во сколько закрываетесь?', false]);
});

test('сотрудник с английским языком читает слова системы по-английски, а слова клиента как есть', async () => {
  addWords('en', { 'Переслано: {name}': 'Forwarded: {name}' });
  await ok(w.seller.put('/me/lang', { lang: 'en' }));
  await says(32, text('Forwarded message from Мария\n\n> Текст клиента', 'Forwarded message from <strong>Мария</strong><br><blockquote data-telegram-forward>Текст клиента</blockquote>'));
  assert.equal((await look(chatOf(32), w.seller)).messages[0].text, 'Forwarded: Мария\nТекст клиента');
  assert.equal((await last(chatOf(32))).text, 'Переслано: Мария\nТекст клиента');
});
