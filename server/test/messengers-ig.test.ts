// Instagram с обычного аккаунта: описание сети (nets/ig.ts), вход по шагам, «Запросы», истории и «Забрать переписку». И сам поддельный мост: на него опираются остальные проверки.
import assert from 'node:assert/strict';
import { randomUUIDv7 } from 'node:crypto';
import { after, before, test } from 'node:test';
import { told } from '@crm/shared/i18n';
import { nickOf, type LoginView, type NumberView, type PulledChat, type PullPlace } from '@crm/shared/messengers';
import { splitText, textSize, type ClientMessage, type DialogDetail } from '@crm/shared/talk';
import type { BridgeError } from '../src/modules/messengers/bridge.ts';
import { manage } from '../src/modules/messengers/bridge.ts';
import { BRIDGE_SAYS, ig } from '../src/modules/messengers/nets/ig.ts';
import { NETS } from '../src/modules/messengers/nets/index.ts';
import { pulling } from '../src/modules/messengers/requests.ts';
import { ok, settle, world, type World } from './channels-kit.ts';
import { answerInsta, connectInsta, enterInsta, FakeInsta, INFO } from './messengers-ig-kit.ts';
import { numberView, roomOf, until, userOf, type Wire } from './messengers-kit.ts';

const b = new FakeInsta();
const OWN = b.own;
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

const made = async (name: string) => (await ok<{ id: string }>(w.t.admin.post('/channels/accounts', { channel: ig.channel, name, data: { calls: 'wait' } }))).id;
const drop = (id: string) => ok(w.t.admin.del(`/channels/accounts/${id}`));
const talk = async (chat: string) => (await w.t.sql`select id, dialog_id, name, label, phone from contacts where channel = ${ig.channel} and address = ${chat}`)[0];
const detail = async (chat: string): Promise<DialogDetail> => ok(w.t.admin.get(`/inbox/${(await talk(chat)).dialog_id}`));
const last = async (chat: string): Promise<ClientMessage> => (await detail(chat)).messages.at(-1)!;
/** Во всей базе нет этих слов. */
async function nowhere(words: string): Promise<void> {
  const tables = await w.t.sql<{ name: string }[]>`select table_name as name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`;
  for (const { name } of tables) assert.equal((await w.t.sql`select 1 from ${w.t.sql(name)} x where strpos(x::text, ${words}) > 0 limit 1`).length, 0, `${words} осталось в ${name}`);
}

// ——— Без сервера ———

test('три сети включены сразу, у каждой свой канал, бот и люди', () => {
  assert.deepEqual(NETS.map((n) => [n.id, n.channel]), [['wa', 'whatsapp_bridge'], ['tg', 'telegram_bridge'], ['ig', 'instagram_bridge']]);
  assert.equal(new Set(NETS.map((n) => n.bot)).size, 3);
  for (const n of NETS) for (const x of ['@whatsapp_70000000001:crm.local', '@telegram_5550001:crm.local', '@instagram_17840000000000001:crm.local']) assert.equal(n.ghost.test(x), x === n.peerOf({ wa: '70000000001@s.whatsapp.net', tg: 'user:5550001', ig: '17840000000000001' }[n.id as 'wa']), `${n.id} ${x}`);
});

test('номер посылки: положительное число в 63 бита, время сверху, при повторе то же', () => {
  const id = randomUUIDv7();
  const [a, again, second] = [ig.txn(id, 0), ig.txn(id, 0), ig.txn(id, 1)];
  assert.equal(a, again);
  assert.notEqual(a, second);
  for (const x of [a, second]) {
    const n = BigInt(x);
    assert.ok(n > 0n && n < 2n ** 63n);
    assert.ok(Math.abs(Number(n >> 22n) - Date.now()) < 5000, 'сверху время сообщения');
  }
  assert.equal(new Set(Array.from({ length: 200 }, () => ig.txn(randomUUIDv7(), 0))).size, 200);
});

test('отказ отправки узнаём по внутреннему тексту моста: только то, чего Instagram точно не видел, называем неотправленным', () => {
  const of = (k: keyof typeof INFO) => ig.fail(`PERM_FAILURE ${INFO[k]}`);
  for (const k of ['silent', 'closed', 'late', 'request', 'graphql', 'odd', 'often'] as const) {
    assert.equal(of(k).unsure, true, k);
    assert.match(of(k).why, /неизвестно, дошло ли/, k);
  }
  assert.deepEqual([of('often').quiet, of('often').worse], [900, 3600], 'ждёт весь аккаунт, при повторе дольше');
  for (const k of ['away', 'socket'] as const) assert.deepEqual([of(k).again, of(k).unsure], [20, undefined], k);
  const codes = { out: 'meta-not-logged-in', challenge: 'ig-challenge-required', checkpoint: 'fb-checkpoint-required', consent: 'ig-consent-required', suspended: 'ig-account-suspended' } as const;
  for (const [k, code] of Object.entries(codes)) {
    assert.equal(of(k as keyof typeof codes).code, code);
    assert.ok(ig.codes[code], `${code}: состояние не названо`);
  }
  for (const k of ['rejected', 'gone'] as const) assert.deepEqual([of(k).unsure, of(k).again, of(k).code], [undefined, undefined, undefined], k);
  for (const info of ['unsupported media type (audio/ogg in m.audio)', 'media too large: 30000000', 'failed to download media: EOF']) assert.equal(ig.fail(`UNSUPPORTED ${info}`).unsure, undefined, info);
  // Английских слов моста человек не видит.
  for (const k of Object.keys(INFO) as (keyof typeof INFO)[]) assert.doesNotMatch(of(k).why.replaceAll('Instagram', '').replace(/PDF|JPEG/g, ''), /[a-z]{4,}/i, k);
});

test('звонок узнаём исключением, а слова только уточняют', () => {
  const call = (body: string, more: Wire = {}) => ig.rings!('m.room.message', { msgtype: 'm.notice', body, ...more });
  assert.deepEqual([call('Anna started an audio call'), call('You missed an audio call'), call('Video call ended'), call('Anruf beendet')], ['start', 'missed', 'end', 'odd']);
  assert.equal(call('Missed Call Studio started a video call'), 'start', 'слово в имени клиента не делает начало концом');
  assert.equal(call('Extended Play wants to talk'), 'odd');
  for (const own of ['This image can only be viewed once. Use the Instagram app to view.', 'This video can only be replayed once. Use the Instagram app to view.', 'Unrecognized raven image attachment message. Use the Instagram app to view.', 'Unrecognized image attachment type', 'Unsupported message. Use the Instagram app to view.', 'Failed to transfer attachment', 'Too large attachment', 'An error occurred while processing an incoming message']) {
    assert.equal(call(own), null, own);
    assert.ok(BRIDGE_SAYS.some(([x]) => x.test(own)), own);
  }
  assert.equal(call('Что угодно', { 'fi.mau.meta.unsupported_slide_content': {} }), null);
  assert.equal(ig.rings!('m.room.message', { msgtype: 'm.text', body: 'Missed call' }), null, 'слова клиента звонком не станут');
});

test('кнопка под сообщением называет сайт, на который ведёт: «Открыть в Instagram» бывает только у самого Instagram', () => {
  const button = (c: Wire) => { const l = ig.plain!('m.room.message', c, { out: false, mine: 'shop', theirs: 'anna.k' }).link; return l && [told(l.name), l.url, ...(l.note ? [told(l.note)] : [])]; };
  const text = (body: string, url: string) => button({ msgtype: 'm.text', body, 'com.beeper.linkpreviews': [{ matched_url: url }] });
  const photo = (url: string) => button({ msgtype: 'm.image', body: 'a.jpg', url: 'mxc://crm.local/x', info: { mimetype: 'image/jpeg' }, external_url: url });
  const card = (url: string) => button({ msgtype: 'm.text', body: 'Заголовок', 'com.beeper.meta.full_post_title': 'Заголовок', formatted_body: `<a href="${url.replaceAll('&', '&amp;')}">Заголовок</a>` });
  const evil = 'https://instagram-help.example/login';
  const wrapped = (host: string, to = evil) => `https://${host}/?u=${encodeURIComponent(to)}&e=AT0`;
  for (const [name, show] of Object.entries({ text: (url: string) => text('Подтвердите аккаунт: instagram-help.example', url), photo, card })) {
    for (const url of [evil, wrapped('l.instagram.com'), wrapped('L.Facebook.com/l.php'), wrapped('l.instagram.com', wrapped('l.facebook.com'))]) assert.deepEqual(show(url), ['Открыть instagram-help.example', evil], `${name}: ${url}`);
    assert.deepEqual(show('https://instagram.com.evil.example/p/A/'), ['Открыть instagram.com.evil.example', 'https://instagram.com.evil.example/p/A/']);
    assert.deepEqual(show('https://instagram.com@evil.example/'), ['Открыть evil.example', 'https://instagram.com@evil.example/']);
    assert.deepEqual(show('https://l.instagram.com/?e=AT0'), ['Открыть l.instagram.com', 'https://l.instagram.com/?e=AT0'], 'куда она ведёт, неизвестно');
    assert.deepEqual(show('https://www.instagram.com/p/AAA/'), ['Открыть в Instagram', 'https://www.instagram.com/p/AAA/']);
    assert.deepEqual(show(wrapped('l.instagram.com', 'https://www.instagram.com/p/AAA/')), ['Открыть в Instagram', 'https://www.instagram.com/p/AAA/']);
  }
  assert.deepEqual(photo('https://www.instagram.com/stories/anna.k/35/'), ['Открыть в Instagram', 'https://www.instagram.com/stories/anna.k/35/', 'Автор может увидеть, что вы её открыли']);
  assert.equal(text(`Смотрите ${evil}`, wrapped('l.instagram.com')), undefined, 'адрес и так виден в словах клиента');
  assert.equal(text('Смотрите', 'не адрес'), undefined);
});

test('@имя по правилам Instagram, ссылка на чужую сеть не подходит', () => {
  assert.deepEqual(['@Anna.K', '7mebel', '_shop_', 'https://www.instagram.com/Anna_K/?hl=ru', 'instagram.com/anna'].map((x) => nickOf(x, 'ig')), ['anna.k', '7mebel', '_shop_', 'anna_k', 'anna']);
  assert.deepEqual(['+7 701 000 00 00', '77010000000', 't.me/anna', 'https://instagram.com/p/DAbCd/', 'два слова', ''].map((x) => nickOf(x, 'ig')), [null, null, null, null, null, null]);
  assert.equal(nickOf('@77010000000', 'ig'), '77010000000', 'со знаком это уже имя');
  assert.deepEqual([nickOf('https://t.me/Carl'), nickOf('instagram.com/anna', 'tg'), nickOf('7mebel')], ['carl', null, null], 'остальным сетям всё как было');
});

test('длинный текст делится на паузах, и слова не теряются', () => {
  const words = (n: number, x: string) => Array.from({ length: n }, () => x).join(' ');
  for (const text of [words(400, 'слово'), `${words(120, 'раз')}\n\n${words(150, 'два')}. ${words(90, 'три')}`, `${words(60, 'Первое')}. ${words(140, 'второе')}! Третье?`]) {
    const parts = splitText(text, 1000);
    assert.ok(parts.length > 1 && parts.every((x) => x && textSize(x) <= 1000));
    assert.equal(parts.join(' ').replace(/\s+/g, ' '), text.replace(/\s+/g, ' '));
  }
  assert.deepEqual(splitText('Коротко', 1000), ['Коротко']);
  assert.deepEqual(splitText('  ', 1000), []);
  const smiles = splitText('😀'.repeat(900), 1001);
  assert.equal(smiles.join(''), '😀'.repeat(900), 'смайлик пополам не режем');
  assert.ok(splitText(`${words(150, 'абзац')}\n\n${words(150, 'другой')}`, 1000)[0].endsWith('абзац'), 'между абзацами, а не посреди второго');
});

// ——— Вход ———

test('вход: имя и пароль, коды, картинка и подтверждение на телефоне. Слова наши, чужих нет нигде', async () => {
  const id = await made('Шаги');
  const shown = (n: NumberView) => { const l: LoginView = n.login!; return { step: l.step, title: l.form?.title, fields: l.form?.fields.map((f) => [f.id, f.kind]), wrong: !!l.form?.wrong, options: l.form?.fields[0].options?.map((o) => o.name) }; };
  b.steps = [{ ask: 'code_action' }, { ask: 'otp_code', code: '111111' }, { ask: 'choose_contact_point', options: ['+7 *** ** 11', 's***p@mail.com'] }, { ask: 'captcha', code: 'ABCD', sound: true }, { ask: 'dialog', options: ['OK', 'Some new button'] }, { ask: 'afad_wait' }];
  let n = await enterInsta(w.t, b, id, { password: 'неверный-Щ3' });
  assert.deepEqual(shown(n), { step: 'form', title: 'Войдите в Instagram', fields: [['username', 'text'], ['password', 'password']], wrong: true, options: undefined });
  assert.equal(b.tries, 1);
  // Пустое поле мосту не уходит.
  assert.equal((await w.t.admin.post(`/messengers/${id}/login/step`, { key: n.login!.key, values: { username: 'shop', password: '' } })).status, 400);
  n = await answerInsta(w.t, id, n, { username: 'shop', password: b.password });
  assert.deepEqual([shown(n).title, shown(n).options], ['Instagram прислал код', ['Ввести код', 'Прислать новый код', 'Другой способ']]);
  n = await answerInsta(w.t, id, n, { code_action: 'Get a new code' });
  assert.equal(n.login!.form!.text, 'Instagram отправил новый код');
  n = await answerInsta(w.t, id, n, { code_action: 'Enter code' });
  assert.deepEqual(shown(n).fields, [['otp_code', 'code']]);
  n = await answerInsta(w.t, id, n, { otp_code: '999999' });
  assert.deepEqual([shown(n).step, shown(n).wrong], ['form', true]);
  n = await answerInsta(w.t, id, n, { otp_code: '111111' });
  assert.deepEqual(n.login!.form!.fields[0].options, [{ id: '+7 *** ** 11', name: '+7 *** ** 11' }, { id: 's***p@mail.com', name: 's***p@mail.com' }], 'почту и телефон показываем как есть');
  n = await answerInsta(w.t, id, n, { contact_point: 's***p@mail.com' });
  const [picture] = n.login!.form!.fields;
  assert.deepEqual([picture.kind, picture.src?.slice(0, 22), picture.sound?.slice(0, 23)], ['picture', 'data:image/png;base64,', 'data:audio/mpeg;base64,']);
  // Картинку видит только тот, кто входит.
  const list = await ok(w.t.admin.get('/messengers'));
  assert.ok(!JSON.stringify(list).includes('data:image'));
  n = await answerInsta(w.t, id, n, { captcha_code: 'ABCD' });
  await nowhere(picture.src!.slice(30, 90));
  assert.deepEqual(n.login!.form!.fields[0].options, [{ id: 'OK', name: 'Хорошо' }, { id: 'Some new button', name: 'Some new button', theirs: true }], 'незнакомые слова помечены');
  n = await answerInsta(w.t, id, n, { dialog_action: 'OK' });
  assert.equal(n.login!.step, 'wait');
  assert.match(n.login!.wait!.text, /^Откройте Instagram на телефоне и подтвердите вход\. Там будет назван телефон Google Pixel 8 Pro/, 'чужое устройство не должно напугать');
  await until(w.t, async () => b.waiting());
  b.confirm();
  n = await until(w.t, async () => { const x = await numberView(w.t, id); return x.login?.step === 'done' && x; });
  assert.deepEqual([n.state, n.name, n.phone], ['on', 'Магазин', '']);
  for (const secret of ['неверный-Щ3', b.password, '999999']) {
    await nowhere(secret);
    assert.ok(!said.some((x) => x.includes(secret)));
  }
  b.steps = [];
  await ok(w.t.admin.post(`/messengers/${id}/logout`, {}));
  await drop(id);
});

test('тот же аккаунт уже подключён через Meta: узнаём по @имени и не входим', async () => {
  const [a] = await w.t.sql<{ id: string }[]>`insert into channel_accounts (channel, account, name) values ('instagram', 'ig-official', 'Официальный') returning id`;
  await w.t.sql`insert into meta_accounts (account_id, channel, key, info) values (${a.id}, 'instagram', '1789', ${w.t.sql.json({ username: 'Shop' })})`;
  const id = await made('Второй раз');
  const n = await enterInsta(w.t, b, id);
  assert.deepEqual([n.login!.step, /уже подключён официально, здесь он называется «Официальный»/.test(n.login!.why!)], ['failed', true]);
  await until(w.t, async () => !b.logins.size);
  await w.t.sql`delete from channel_accounts where id = ${a.id}`;
  await drop(id);
});

test('вход, который из CRM не пройти, и отказы: слова свои, код виден, пароль нет', async () => {
  const id = await made('Отказы');
  for (const [steps, step, why] of [
    [[{ ask: 'recaptcha' }], 'unsupported', undefined], [[{ ask: 'web_challenge' }], 'unsupported', undefined],
    [[{ fail: 'FI.MAU.META_RATE_LIMITED' }], 'failed', /Слишком много попыток/], [[{ fail: 'FI.MAU.META_CHECKPOINT_ERROR' }], 'failed', /подтвердить, что это вы/],
    [[{ fail: 'FI.MAU.META_UNKNOWN_THING', status: 500 }], 'failed', /^Instagram отказал\. Код: META_UNKNOWN_THING$/],
  ] as [FakeInsta['steps'], string, RegExp | undefined][]) {
    b.steps = steps;
    // Предел отказов подряд (Net.caution) здесь не проверяем.
    await w.t.sql`update messenger_accounts set refused = 0, rest_until = null where account_id = ${id}`;
    const n = await enterInsta(w.t, b, id);
    assert.equal(n.login!.step, step, JSON.stringify(n.login));
    if (why) assert.match(n.login!.why!, why);
  }
  b.steps = [];
  await nowhere(b.password);
  await drop(id);
});

test('поддельный мост помнит шаги, как настоящий: повтор того же шага второй попыткой входа не становится', async () => {
  const user = userOf('00000000-0000-7000-8000-000000000001');
  const go = (path: string, body: unknown, txn?: string): Promise<Wire> => manage(b.door, 'POST', path, user, { body, ...(txn ? { query: { txn_id: txn } } : {}), wait: 3000 });
  const code = (p: Promise<unknown>): Promise<string> => p.then(() => 'ответил', (e: BridgeError) => e.code);
  const first = await go('/login/start/android', {});
  assert.equal(first.step_id, 'fi.mau.meta.instagram.credentials');
  const at = `/login/step/${first.login_id}/${first.step_id}/user_input`;
  const was = b.tries;
  const empty = await go(at, {}, first.txn_id);
  assert.deepEqual([empty.step_id, b.tries], [first.step_id, was], 'пустой ответ в Instagram не уходит');
  b.steps = [{ ask: 'totp', code: '222222' }];
  b.lose = 1;
  assert.notEqual(await code(go(at, { username: 'shop', password: b.password }, empty.txn_id)), 'ответил', 'ответ потерян');
  const again = await go(at, {}, empty.txn_id);
  assert.deepEqual([again.step_id, b.tries], ['fi.mau.meta.instagram.caa.totp', was + 1], 'пароль второй раз не понадобился');
  const totp = `/login/step/${first.login_id}/${again.step_id}/user_input`;
  assert.equal(await code(go(totp, { totp_code: '222222' }, 'bls_чужая')), 'M_BAD_STATE');
  let profile: { username?: string } = {};
  // Чужой для CRM аккаунт она сразу выгоняет, поэтому запоминаем его, пока мост отвечает.
  b.early = async () => { profile = b.logins.get(user)!.profile!; assert.equal(profile.username, undefined, '@имя мост узнаёт позже самого входа'); };
  const done = await go(totp, { totp_code: '222222' }, again.txn_id);
  b.early = null;
  assert.deepEqual([done.type, done.complete.user_login_id], ['complete', OWN]);
  assert.equal((await go(totp, {}, again.txn_id)).type, 'complete', 'законченный вход мост помнит');
  b.forgot = true;
  assert.equal(await code(go(totp, {}, again.txn_id)), 'FI.MAU.BRIDGE.LOGIN_LOST');
  b.forgot = false;
  await until(w.t, async () => profile.username === 'shop' && !b.logins.has(user));
  b.steps = [];
});

// ——— Переписка ———

test('сообщения, безымянный человек, фото и голосовое', async () => {
  shop = await connectInsta(w.t, b, 'Инстаграм магазина');
  assert.equal((await numberView(w.t, shop)).nick, 'shop', '@имени дождались');
  await b.says(OWN, { chat: '5001', name: 'Анна', nick: 'Anna.K', text: 'Здравствуйте' });
  assert.deepEqual([(await talk('5001')).name, (await talk('5001')).label, (await talk('5001')).phone], ['Анна', '@Anna.K', null]);
  await b.says(OWN, { chat: '5003', text: 'Кто я?' });
  assert.equal((await talk('5003')).label, 'Без имени, …03');
  assert.equal((await detail('5003')).name, 'Без имени, …03');
  assert.equal((await b.voice(OWN, '5001')).status, 200);
  const voice = (await last('5001')).files[0];
  assert.deepEqual([voice.mime, voice.name], ['audio/mp4', 'Голосовое.m4a']);
  await b.says(OWN, { chat: '5001', file: { name: '472913_1234567_n.jpg', mime: 'image/jpeg', data: Buffer.from('снимок') } });
  assert.deepEqual([(await last('5001')).files[0].name, (await last('5001')).text], ['Фото.jpg', '']);
  await b.says(OWN, { chat: '5001', file: { name: 'Счёт 2026123456.pdf', mime: 'application/pdf', data: Buffer.from('счёт') } });
  assert.equal((await last('5001')).files[0].name, 'Счёт 2026123456.pdf', 'имя документа дал человек');
  assert.equal((await b.happen(OWN, { chat: '7001', group: 'Семья', name: 'Группа', text: 'Кто купит хлеб?' })).status, 403);
  assert.equal(await talk('7001'), undefined);
});

test('ответ на историю, публикация, ролик и одноразовое: слов Instagram среди слов клиента нет', async () => {
  const line = async (run: Promise<unknown>): Promise<[string, string | undefined, string | undefined]> => { await run; const m = await last('5001'); return [m.text, m.link?.url, m.link?.note]; };
  const NOTE = 'Автор может увидеть, что вы её открыли';
  const shopStory = 'https://www.instagram.com/stories/shop/3512345678901234567/';
  assert.deepEqual(await line(b.story(OWN, '5001', 'Сколько стоит?')), ['Ответ на вашу историю\nСколько стоит?', shopStory, NOTE]);
  assert.deepEqual(await line(b.story(OWN, '5001', 'А эта?', { owner: '', quote: 'Replied to your story' })), ['Ответ на вашу историю\nА эта?', 'https://www.instagram.com/stories/3512345678901234567/', NOTE]);
  assert.equal((await line(b.story(OWN, '5001', 'Смотрите', { owner: 'nasa' })))[0], 'Пересланная история\nСмотрите');
  assert.equal((await line(b.story(OWN, '5001', 'Красиво', { owner: 'anna.k', me: true })))[0], 'Ответ на историю клиента\nКрасиво');
  assert.equal((await line(b.share(OWN, '5001', 'story', { owner: 'anna.k' })))[0], 'Клиент упомянул вас в своей истории');
  assert.deepEqual(await line(b.share(OWN, '5001', 'post')), ['Публикация', 'https://www.instagram.com/p/DAbCdEfGhIj/', undefined]);
  assert.equal((await line(b.share(OWN, '5001', 'reel')))[0], 'Ролик');
  assert.equal((await line(b.share(OWN, '5001', 'profile')))[0], 'Профиль');
  assert.equal((await line(b.share(OWN, '5001', 'music')))[0], 'Вложение из Instagram');
  await b.share(OWN, '5001', 'post', { text: 'Хочу такое же' });
  assert.deepEqual((await detail('5001')).messages.slice(-2).map((m) => m.text), ['Публикация', 'Хочу такое же']);
  const bare = await line(b.share(OWN, '5001', 'post', { bare: true }));
  assert.deepEqual(bare.slice(0, 2), ['Сообщение, которое видно только в Instagram на телефоне', 'https://www.instagram.com/p/DAbCdEfGhIj/?igsh=1&x=2']);
  assert.equal((await line(b.once(OWN, '5001')))[0], 'Одноразовое вложение: открыть его можно только в телефоне');
  assert.equal((await last('5001')).hidden, 'phone');
  assert.equal((await line(b.odd(OWN, '5001')))[0], 'Сообщение, которое видно только в Instagram на телефоне');
  // В цитате стоят слова человека. Своих слов не было: тогда то, что показали мы.
  const quote = async (run: Promise<{ body: Wire }>, text: string) => { const { body } = await run; await b.says(OWN, { chat: '5001', content: { msgtype: 'm.text', body: text, 'm.relates_to': { 'm.in_reply_to': { event_id: body.event_id } } } }); return (await last('5001')).replyTo?.text; };
  assert.equal(await quote(b.story(OWN, '5001', 'А в синем?'), 'Про эту'), 'А в синем?');
  assert.equal(await quote(b.share(OWN, '5001', 'post').then(([x]) => x), 'И про эту'), 'Публикация');
  const all = JSON.stringify((await detail('5001')).messages.map((m) => m.text));
  assert.doesNotMatch(all, /Words of Instagram|Replied to|Use the Instagram/);
  assert.equal(b.broken, '');
});

test('отправка: правка не больше пяти раз, «доставлено» не бывает', async () => {
  const d = await detail('5001');
  const way = (await ok(w.t.admin.get('/channels'))).channels.find((c: { id: string }) => c.id === ig.channel);
  assert.deepEqual([way.limits.text, way.voice, way.voiceAsFile, way.acts.edit, way.apart], [1000, ['audio/mp4', 'audio/wav'], ['audio/wav'], 15, true]);
  assert.ok((await ok(w.t.admin.get('/channels'))).channels.every((c: { id: string; apart?: true }) => !c.apart || c.id === ig.channel), 'у остальных подпись к файлу есть');
  assert.equal((await w.t.admin.post(`/inbox/${d.id}/messages`, { text: 'а'.repeat(1001) })).status, 400);
  await ok(w.t.admin.post(`/inbox/${d.id}/messages`, { text: 'а'.repeat(1000) }));
  const mine = await until(w.t, async () => { const m = await last('5001'); return m.status === 'sent' && m; });
  assert.equal(b.broken, '');
  for (let i = 1; i <= 5; i++) {
    assert.ok((await last('5001')).may.includes('edit'), `правка ${i}`);
    await ok(w.t.admin.patch(`/inbox/messages/${mine.id}`, { text: `Исправили ${i}` }));
    await until(w.t, async () => { const m = await last('5001'); return m.text === `Исправили ${i}` && !m.act; });
  }
  assert.ok(!(await last('5001')).may.includes('edit'), 'шестой Instagram не даст');
  assert.match((await w.t.admin.patch(`/inbox/messages/${mine.id}`, { text: 'Шестая' })).body.error.message, /уже исправляли 5 раз/);
});

// ——— «Запросы» ———

test('запрос на переписку: подсказка до ответа, ответ его принимает', async () => {
  b.seed('6000', { name: 'Старый запрос', nick: 'old_one' }, ['Давно писал'], { request: true });
  const r = await b.request(OWN, { chat: '6001', name: 'Борис', nick: 'boris', text: 'Есть в наличии?' });
  assert.equal(r?.status, 200);
  const d = await detail('6001');
  assert.equal(d.contacts[0].hint, 'Запрос на переписку. Ответите, и он будет принят');
  assert.equal((await detail('5001')).contacts[0].hint, undefined);
  await ok(w.t.admin.post(`/inbox/${d.id}/messages`, { text: 'Есть' }));
  await until(w.t, async () => b.accepted.includes('6001'));
  await until(w.t, async () => (await detail('6001')).contacts[0].hint === undefined);
});

test('поддельный мост теряет запрос так же, как в живой пробе', async () => {
  const marks = b.marks.length;
  b.log = [];
  // Список отстал: мост принёс соседний старый запрос, а нового не увидел.
  await b.request(OWN, { chat: '6002', name: 'Вера', nick: 'vera', text: 'Первое' }, { late: true });
  assert.equal(await talk('6002'), undefined);
  assert.equal(b.marks.length, marks + 1, 'отметка одна');
  assert.ok(b.log.length > 1 && b.log.every((x) => x.message !== 'No message requests found'));
  // Звонок приходит с номером чата, и вместе с ним текст.
  await b.call(OWN, '6002', { end: false });
  await until(w.t, async () => (await talk('6002')) && (await detail('6002')).messages.some((m) => m.text === 'Первое'));
  // В знакомом чате всё, что старше звонка, пропадает навсегда.
  await b.request(OWN, { chat: '6002', text: 'Второе' }, { late: true });
  await b.call(OWN, '6002', { end: false });
  assert.equal(await b.arrive(OWN, '6002'), null);
  assert.ok(!(await detail('6002')).messages.some((m) => m.text === 'Второе'));
  for (let i = 0; i < 25; i++) await b.request(OWN, { chat: '6002', text: `Ещё ${i}` }, { late: true });
  assert.equal(b.marks.length, 20, 'пульс держит последние двадцать');
});

test('«Забрать переписку»: находит по точному имени, собеседнику ничего не уходит, пределы держит CRM', async () => {
  Object.assign(pulling, { wait: 1500, every: 0 });
  const places = await ok<PullPlace[]>(w.seller.get('/messengers/pull'));
  assert.deepEqual(places, [{ id: shop, channel: ig.channel, name: 'Инстаграм магазина', missed: null }]);
  const pull = (nick: string, who = w.seller) => who.post(`/messengers/${shop}/pull`, { nick });
  // Написали уже после входа: старше него CRM переписку не берёт.
  b.seed('6100', { name: 'Галина', nick: 'galina' }, ['Здравствуйте', 'Вы тут?'].map((text, i) => ({ chat: '6100', text, ts: Date.now() + i })), { request: true });
  b.seed('6101', { name: 'Не та', nick: 'galina_2' }, [{ chat: '6101', text: 'Чужое', ts: Date.now() }], { request: true });
  b.seed('6102', { name: 'Пусто', nick: 'empty_one' }, [], { request: true });
  const sent = [b.got.length, b.passing.length];
  const first = await ok<PulledChat>(pull('@Galina'));
  assert.deepEqual([first.known, first.dialogId], [undefined, (await talk('6100')).dialog_id]);
  assert.deepEqual((await detail('6100')).messages.map((m) => m.text), ['Здравствуйте', 'Вы тут?']);
  assert.deepEqual([b.got.length, b.passing.length], sent, 'ни сообщения, ни «прочитано»');
  assert.equal(await talk('6101'), undefined, 'похожее имя не берём');
  const searches = b.searches;
  assert.equal((await ok<PulledChat>(pull('instagram.com/galina'))).known, true);
  assert.equal(b.searches, searches, 'чат уже здесь, искать незачем');
  assert.equal((await pull('galin')).status, 404);
  assert.equal((await pull('empty_one')).status, 404, 'переписки нет');
  assert.equal(await talk('6102'), undefined);
  assert.equal((await pull('+7 701 000 00 00')).status, 400);
  await ok(w.t.admin.post(`/messengers/${shop}/personal`, { nicks: ['galina_2'] }));
  assert.equal((await pull('galina_2')).status, 409, 'человек из «Личного»');
  pulling.every = 10_000;
  assert.equal((await pull('someone')).status, 429);
  Object.assign(pulling, { every: 0, daily: 3 });
  assert.equal((await pull('someone')).status, 429, 'предел за сутки');
  assert.equal(b.broken, '');
});

test('сигнал о пропущенном видят и карточка, и «Входящие», снимает его человек', async () => {
  const at = new Date().toISOString();
  await w.t.sql`update messenger_accounts set requests = ${w.t.sql.json({ lost: [at] })} where account_id = ${shop}`;
  const n = await numberView(w.t, shop);
  assert.equal(n.missed, at);
  assert.match(n.why!, /^Похоже, в Instagram написал новый человек \(.+\), но сообщение не пришло/);
  assert.equal((await ok<PullPlace[]>(w.seller.get('/messengers/pull')))[0].missed, at);
  await ok(w.seller.post(`/messengers/${shop}/checked`, {}));
  assert.equal((await numberView(w.t, shop)).missed, null);
  // Аккаунт закрыли от этой роли: забирать из него нельзя.
  await ok(w.t.admin.patch(`/channels/accounts/${shop}`, { roleIds: [(await w.t.id('roles', 'junior'))], teamIds: [] }));
  assert.deepEqual(await ok<PullPlace[]>(w.seller.get('/messengers/pull')), []);
  assert.equal((await w.seller.post(`/messengers/${shop}/checked`, {})).status, 404);
});

test('написать первым: имя из карточки клиента идёт в ту сеть, чьё оно', async () => {
  const nick = (await ok<{ id: string }>(w.t.admin.post(`/bases/${w.clients}/fields`, { name: 'Ник', type: 'text' }))).id;
  await ok(w.t.admin.put('/inbox/settings', { baseId: w.clients, phoneField: w.F.phone, emailField: w.F.email, nickField: nick, assign: { mode: 'manual' } }));
  await ok(w.t.admin.patch(`/channels/accounts/${shop}`, { first: true, roleIds: [], teamIds: [] }));
  const ways = async (text: string): Promise<string[]> => {
    const { row } = await ok(w.t.admin.post(`/bases/${w.clients}/rows`, { data: { [w.F.name]: 'Клиент', [nick]: text } }));
    return (await ok(w.t.admin.get(`/rows/${row.id}/contact`))).channels.map((c: { id: string }) => c.id).filter((c: string) => c === ig.channel);
  };
  assert.deepEqual([await ways('@7mebel'), await ways('instagram.com/anna'), await ways('t.me/anna'), await ways('-')], [[ig.channel], [ig.channel], [], []]);
});

test('поддельный мост при каждом входе сам отдаёт 15 последних чатов, до 6 сообщений в каждом, а запросов не отдаёт', async () => {
  Object.assign(b, { own: '17841400000000002', username: 'second', self: { name: 'Второй', username: 'second' } });
  b.chats.clear();
  for (let i = 0; i < 17; i++) b.seed(String(8000 + i), { name: `Давний ${i}` }, Array.from({ length: 8 }, (_, k) => `Старое ${k}`), { ago: (40 - i) * 86_400_000 });
  b.seed('8100', { name: 'Запрос' }, ['Из запросов'], { request: true });
  const given = () => [...b.chats].filter(([, c]) => c.list.some((m) => m.given)).map(([chat, c]) => [chat, c.list.filter((m) => m.given).length]);
  const want = Array.from({ length: 15 }, (_, i) => [String(8002 + i), 6]);
  const id = await connectInsta(w.t, b, 'Второй');
  await until(w.t, async () => given().length === 15 && given().every(([, n]) => n === 6));
  assert.deepEqual(given(), want);
  // Вышли и вошли снова: мост забыл, что уже отдавал, и присылает то же самое.
  await ok(w.t.admin.post(`/messengers/${id}/logout`, {}));
  assert.deepEqual(given(), []);
  await enterInsta(w.t, b, id);
  await until(w.t, async () => given().length === 15 && given().every(([, n]) => n === 6));
  assert.deepEqual(given(), want);
});

test('слова сети: о каждом отказе входа человек узнаёт, что делать', () => {
  for (const code of ['FI.MAU.META_RATE_LIMITED', 'FI.MAU.META_PASSWORD_RESET_REQUIRED', 'FI.MAU.META_ACCOUNT_SUSPENDED', 'FI.MAU.META_INBOX_LOAD_FAILED', 'FI.MAU.META_CAA_REQUEST_FAILED', 'FI.MAU.META_UNSUPPORTED_CAA_STEP']) assert.doesNotMatch(told(ig.words.refused(code).why), /Код:/, code);
  for (const code of Object.keys(ig.codes)) assert.ok(ig.words.why(ig.codes[code].state, code), code);
  assert.ok(roomOf('5001', OWN).startsWith('!5001.'));
});
