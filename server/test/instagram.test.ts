// Instagram официально: оба вида ключа, приём, ответ частями, файлы по временной ссылке, эхо, отклики, прочтение, окно, продление ключа, права, старая настройка.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { AccountView, ChannelsPage, DialogDetail, InboxList } from '@crm/shared/talk';
import { patience } from '../src/core/channels.ts';
import { metaTick } from '../src/modules/meta/hooks.ts';
import { pieces } from '../src/modules/meta/instagram.ts';
import { fileLink } from '../src/modules/meta/link.ts';
import { ok, world, type World } from './channels-kit.ts';
import { APP, calm, fakeMeta, hookWord, TOKEN, type FakeMeta } from './meta-kit.ts';
import { upload, type TestApp } from './talk-kit.ts';

let w: World;
let t: TestApp;
let meta: FakeMeta;
let id = '';
const ME = '17841400000000001';
const KEY = 'IGAAlong0123456789';
const { error } = console;
before(async () => {
  console.error = () => {};
  meta = await fakeMeta();
  w = await world();
  t = w.t;
  // Официальные способы по умолчанию не показываем: channel-rules.ts, hiddenWay.
  await ok(t.admin.put('/choices/officialWays', { value: true }));
  meta.instagram.set(KEY, { user_id: ME, username: 'our_shop' });
  meta.people['501'] = { name: 'Мария Л.', username: 'maria.l' };
});
after(async () => {
  await t.close();
  await meta.close();
  console.error = error;
});

const page = () => ok<ChannelsPage>(t.admin.get('/channels'));
const view = async (x = id): Promise<AccountView> => (await page()).accounts.find((a) => a.id === x)!;
const check = (x = id) => ok<{ ok: boolean; text: string }>(t.admin.post(`/channels/accounts/${x}/check`));
const talks = async () => (await ok<InboxList>(w.seller.get('/inbox?tab=all'))).items;
const open = (x: string) => ok<DialogDetail>(w.seller.get(`/inbox/${x}`));
const maria = async () => open((await talks()).find((d) => d.name === 'Мария Л.')!.id);
const event = (e: Record<string, unknown>, from = '501', me = ME) => ({ object: 'instagram', entry: [{ id: me, time: Date.now(), messaging: [{ sender: { id: from }, recipient: { id: from === me ? '501' : me }, timestamp: Date.now(), ...e }] }] });
const comes = async (e: Record<string, unknown>, from?: string) => { const b = event(e, from); assert.equal(await meta.hook(t, 'instagram', b), 200); await calm(t); return b; };

test('ключ Instagram Login: проверка по шагам, подписка, права', async () => {
  const body = { channel: 'instagram', name: 'Инстаграм магазина', data: { appId: APP.id }, secrets: { appSecret: APP.secret, token: KEY } };
  assert.equal((await w.seller.post('/channels/accounts', body)).status, 403);
  id = (await ok(t.admin.post('/channels/accounts', { ...body, data: { appId: APP.id, username: 'another' } }))).id;
  assert.match((await check()).text, /выдан аккаунту @our_shop, а вписан другой/);
  await ok(t.admin.patch(`/channels/accounts/${id}`, { data: { appId: APP.id } }));
  assert.match((await check()).text, /Осталось вписать в панели Meta/);
  meta.subscribe('instagram');
  assert.equal((await check()).ok, true);
  const sub = meta.calls.findLast((c) => c.path === `${ME}/subscribed_apps`)!;
  assert.deepEqual([sub.token, sub.query.subscribed_fields], [KEY, 'messages,message_reactions,messaging_postbacks,messaging_seen']);
  assert.equal((await view()).facts.find((f) => f.name === 'Аккаунт')!.text, '@our_shop');
  const guide = (await page()).channels.find((c) => c.id === 'instagram')!;
  assert.deepEqual(guide.guide.flatMap((s) => s.fields ?? []).toSorted(), guide.fields.map((f) => f.id).toSorted());
  // Неверный App secret.
  await ok(t.admin.patch(`/channels/accounts/${id}`, { secrets: { appSecret: 'not-it' } }));
  assert.match((await check()).text, /не узнаёт приложение/);
  await ok(t.admin.patch(`/channels/accounts/${id}`, { secrets: { appSecret: APP.secret } }));
  assert.equal((await check()).ok, true);
});

test('ключ Unified Login: нужный аккаунт из нескольких, срок и права ключа', async () => {
  const two = (await ok(t.admin.post('/channels/accounts', { channel: 'instagram', name: 'Второй', data: { appId: APP.id }, secrets: { appSecret: APP.secret, token: TOKEN } }))).id;
  assert.match((await check(two)).text, /не открыт ни один аккаунт/);
  meta.assigned = [{ id: ME, username: 'our_shop' }, { id: '17841400000000002', username: 'our_second' }];
  assert.match((await check(two)).text, /несколько аккаунтов: @our_shop, @our_second/);
  await ok(t.admin.patch(`/channels/accounts/${two}`, { data: { appId: APP.id, username: '@our_shop' } }));
  assert.match((await check(two)).text, /уже подключено: «Инстаграм магазина»/);
  await ok(t.admin.patch(`/channels/accounts/${two}`, { data: { appId: APP.id, username: '@our_second' } }));
  const scopes = meta.scopes;
  meta.scopes = ['instagram_basic'];
  assert.match((await check(two)).text, /instagram_manage_messages/);
  meta.scopes = scopes;
  meta.expires = Math.floor(Date.now() / 1000) + 5 * 86_400;
  assert.equal((await check(two)).ok, true);
  assert.equal((await view(two)).facts.find((f) => f.name === 'Ключ доступа')!.tone, 'warn');
  await t.sql`update meta_accounts set care_at = now() where account_id = ${two}`;
  await metaTick(t.sql);
  await calm(t);
  assert.equal((await t.sql`select 1 from notifications where text like 'Ключ подключения «Второй» закончится%'`).length, 1);
  await ok(t.admin.del(`/channels/accounts/${two}`));
});

test('адрес веб-хука подтверждается своим словом, а событие для WhatsApp сюда не проходит', async () => {
  const hello = (word: string) => t.app.inject({ method: 'GET', url: '/api/instagram/hook', query: { 'hub.mode': 'subscribe', 'hub.verify_token': word, 'hub.challenge': '77<b>' } });
  const good = await hello(hookWord('instagram'));
  assert.deepEqual([good.statusCode, good.body], [200, '77b'], 'вернуть можно только простое число: страницу из него не сделать');
  assert.equal((await hello(hookWord('whatsapp'))).statusCode, 403);
  assert.equal(await meta.hook(t, 'instagram', { ...event({ message: { mid: 'x-1', text: 'Мимо' } }), object: 'whatsapp_business_account' }), 200);
  await calm(t);
  assert.equal((await talks()).length, 0);
});

test('клиент пишет, имя и ник приходят сами, ответ уходит с аккаунта, эхо не удваивает', async () => {
  const b = await comes({ message: { mid: 'm-1', text: 'Сколько стоит?' } });
  assert.equal(await meta.hook(t, 'instagram', b), 200);
  assert.equal(await meta.hook(t, 'instagram', b, { secret: 'чужой' }), 401);
  await calm(t);
  let d = await maria();
  assert.deepEqual([d.messages.map((m) => m.text), d.contacts[0].label, d.contacts[0].address], [['Сколько стоит?'], '@maria.l', '501']);
  assert.ok(d.contacts[0].until);
  const long = 'Добрый день! '.repeat(70).trim();
  await ok(w.seller.post(`/inbox/${d.id}/messages`, { text: long, replyTo: d.messages[0].id }));
  await calm(t);
  const out = meta.messages;
  assert.equal(out.length, 2, 'в сообщении Instagram не больше 1000 байт');
  assert.ok(out.every((m) => Buffer.byteLength(m.message.text) <= 1000 && m.recipient.id === '501'));
  assert.deepEqual([out[0].reply_to, out[1].reply_to], [{ mid: 'm-1' }, undefined]);
  // Instagram присылает обе части обратно.
  const parts = (await t.sql`select external_id from channel_parts order by part`).map((x) => x.external_id);
  for (const mid of parts) await comes({ message: { mid, text: 'эхо', is_echo: true } }, ME);
  await comes({ message: { mid: 'phone-1', text: 'С телефона', is_echo: true } }, ME);
  d = await maria();
  assert.deepEqual(d.messages.map((m) => [m.incoming, m.text]), [[true, 'Сколько стоит?'], [false, long], [false, 'С телефона']]);
  await comes({ read: { mid: parts[1] } });
  assert.equal((await maria()).messages[1].status, 'read');
  // Отклик клиента на вторую часть виден на всём сообщении.
  await comes({ reaction: { mid: parts[1], action: 'react', reaction: 'love', emoji: '❤️' } });
  assert.equal((await maria()).messages[1].reactions.client, '❤️');
  await comes({ reaction: { mid: parts[1], action: 'unreact' } });
  assert.equal((await maria()).messages[1].reactions.client, null);
});

test('фото, история, публикация, правка, удаление, исчезающее и мусор', async () => {
  meta.files.set('p1', { body: Buffer.from('89504e470d0a1a0a', 'hex'), mime: 'image/jpeg' });
  await comes({ message: { mid: 'm-2', attachments: [{ type: 'image', payload: { url: `${meta.url}/file/p1` } }] } });
  await comes({ message: { mid: 'm-3', text: 'Хочу такое', reply_to: { story: { url: 'https://scontent.cdninstagram.com/s1', id: '1' } } } });
  await comes({ message: { mid: 'm-4', attachments: [{ type: 'ig_post', payload: { url: 'https://www.instagram.com/p/abc', title: 'Платье' } }] } });
  await comes({ message: { mid: 'm-5', attachments: [{ type: 'ephemeral' }] } });
  await comes({ message: { mid: 'm-6', text: 'Опечтка' } });
  await comes({ message_edit: { mid: 'm-6', text: 'Опечатка' } });
  await comes({ message: { mid: 'm-7', text: 'Лишнее' } });
  await comes({ message: { mid: 'm-7', is_deleted: true } });
  await comes({ postback: { mid: 'm-8', title: 'Цены', payload: 'PRICES' } });
  await comes({ message: { mid: 'm-9', is_self: true, text: 'сам себе' } });
  // Адрес файла, который ведёт не к Meta, не открываем: ключ и внутренняя сеть остаются в безопасности.
  await comes({ message: { mid: 'm-10', text: 'Ловушка', attachments: [{ type: 'image', payload: { url: 'http://169.254.169.254/latest' } }] } });
  assert.equal(await meta.hook(t, 'instagram', { object: 'instagram', entry: [{ id: ME, messaging: [{}, { sender: {} }, { sender: { id: '5' }, recipient: { id: ME } }] }, {}] }), 200);
  await calm(t);
  const { messages } = await maria();
  const texts = messages.map((m) => m.text);
  assert.equal(messages.flatMap((m) => m.files).filter((f) => f.name === 'Фото.jpg').length, 1);
  assert.ok(texts.includes('Ответ на вашу историю: https://scontent.cdninstagram.com/s1\nХочу такое'));
  assert.ok(texts.includes('Публикация в Instagram: Платье https://www.instagram.com/p/abc'));
  assert.ok(texts.includes('Сообщение, которое видно только в Instagram') && texts.includes('Опечатка') && texts.includes('Цены'));
  assert.ok(!texts.includes('Опечтка') && !texts.includes('сам себе') && !texts.includes('Ловушка'));
  assert.equal(messages.filter((m) => m.removed).length, 1);
  await t.sql`update meta_events set busy_until = null, attempts = 9 where done_at is null`;
  await metaTick(t.sql);
  await calm(t);
  assert.ok((await maria()).messages.some((m) => m.text.startsWith('Ловушка') && /не скачался/.test(m.text)), 'в последнюю попытку сохраняется то, что есть');
});

test('файл уходит ссылкой, которая живёт час и открывает только его', async () => {
  const d = await maria();
  const [pic, doc] = [await upload(t, w.seller, 'a.jpg', 'image/jpeg'), await upload(t, w.seller, 'b.docx', 'application/msword')];
  await ok(w.seller.post(`/inbox/${d.id}/messages`, { text: 'Вот', files: [pic] }));
  await calm(t);
  const [text, image] = meta.messages.slice(-2);
  assert.deepEqual([text.message.text, image.message.attachment.type], ['Вот', 'image']);
  const url = new URL(image.message.attachment.payload.url);
  assert.equal(url.origin, 'https://crm.example.com');
  const get = (path: string) => t.app.inject({ method: 'GET', url: path });
  const good = await get(url.pathname);
  assert.deepEqual([good.statusCode, good.headers['content-type'], good.headers['cache-control']], [200, 'image/jpeg', 'no-store']);
  assert.equal((await t.app.inject({ method: 'HEAD', url: url.pathname })).statusCode, 200);
  assert.equal((await get(`${url.pathname}x`)).statusCode, 404);
  assert.equal((await get(new URL(fileLink(pic, Date.now() - 2 * 3_600_000)).pathname)).statusCode, 404, 'срок вышел');
  assert.equal((await get(new URL(fileLink(doc)).pathname)).statusCode, 404, 'файл, который клиенту не отправляли, не открывается');
  for (const x of ['', 'a.b.c', `${pic}..`]) assert.equal((await get(`/api/instagram/file/${x}`)).statusCode, 404);
  await ok(w.seller.post(`/inbox/${d.id}/messages`, { text: 'Договор', files: [doc] }));
  await calm(t);
  assert.match((await maria()).messages.at(-1)!.error!, /из документов только PDF/);
});

test('отказы: окно закрыто, доступ к сообщениям выключен, обрыв', async () => {
  const d = await maria();
  const say = async (text: string) => { await ok(w.seller.post(`/inbox/${d.id}/messages`, { text })); await calm(t); return (await maria()).messages.find((m) => m.text === text)!; };
  meta.refuse.push({ path: `${ME}/messages`, error: { code: 10, error_subcode: 2534022 } });
  assert.match((await say('Раз')).error!, /больше 24 часов/);
  meta.refuse.push({ path: `${ME}/messages`, hang: true });
  assert.match((await say('Два')).error!, /неизвестно, дошло ли/);
  meta.refuse.push({ path: `${ME}/messages`, error: { code: 200, error_subcode: 2534041 }, status: 403 });
  assert.equal((await say('Три')).status, 'queued');
  assert.match((await view()).error!, /выключен доступ к сообщениям/);
  assert.equal((await check()).ok, true);
  await calm(t);
  assert.equal((await maria()).messages.find((m) => m.text === 'Три')!.status, 'sent');
  const m = (await maria()).messages.find((x) => x.text === 'Сколько стоит?')!;
  await ok(w.seller.put(`/inbox/messages/${m.id}/reaction`, { emoji: '👍' }));
  await calm(t);
  const react = meta.sent().findLast((c) => c.body.sender_action === 'react')!.body;
  assert.deepEqual(react.payload, { message_id: 'm-1', reaction: '👍' });
  await t.sql`update contacts set until = now() - interval '1 hour', last_in_at = now() - interval '25 hours' where dialog_id = ${d.id}`;
  assert.equal((await w.seller.post(`/inbox/${d.id}/messages`, { text: 'Поздно' })).status, 400);
});

test('ключ на 60 дней CRM продлевает сама, а новый ключ человека не затирает', async () => {
  const care = async () => { await t.sql`update meta_accounts set care_at = now() where account_id = ${id}`; await metaTick(t.sql); await calm(t); };
  await t.sql`update meta_accounts set renewed_at = null where account_id = ${id}`;
  await care();
  const used = async () => { await comes({ message: { mid: `r-${Math.random()}`, text: 'Проверка' } }); const d = await maria(); await ok(w.seller.post(`/inbox/${d.id}/messages`, { text: `Ответ ${Math.random()}` })); await calm(t); return meta.sent().findLast((c) => c.body.message)!.token; };
  assert.match(await used(), /^IGAAfresh/);
  assert.match((await view()).facts.find((f) => f.name === 'Ключ доступа')!.text, /CRM продлит его сама/);
  const [{ expires_at: until }] = await t.sql`select expires_at from meta_accounts where account_id = ${id}`;
  assert.ok(until.getTime() > Date.now() + 59 * 86_400_000);
  const count = meta.calls.filter((c) => c.path === 'refresh_access_token').length;
  await care();
  assert.equal(meta.calls.filter((c) => c.path === 'refresh_access_token').length, count, 'раньше чем через неделю не продлеваем');
  // Ключ умер: администратор узнаёт до того, как не уйдёт сообщение.
  meta.instagram.clear();
  await t.sql`update meta_accounts set renewed_at = now() - interval '8 days' where account_id = ${id}`;
  await care();
  assert.equal((await view()).status, 'error');
  assert.match((await view()).error!, /больше не действует/);
});

test('аккаунт отключили и подключили заново: прежняя переписка продолжается, а сообщения другого аккаунта видны как пропавшие', async () => {
  const mine = await maria();
  meta.instagram.set(KEY, { user_id: ME, username: 'our_shop' });
  await ok(t.admin.patch(`/channels/accounts/${id}`, { roleIds: [w.sales] }));
  await ok(t.admin.del(`/channels/accounts/${id}`));
  assert.ok((await page()).gone.some((g) => g.id === id));
  // Чей это ключ, CRM узнаёт только при проверке: тогда и находится прежняя запись.
  const fresh = (await ok(t.admin.post('/channels/accounts', { channel: 'instagram', name: 'Снова инстаграм', data: { appId: APP.id }, secrets: { appSecret: APP.secret, token: KEY } }))).id;
  assert.deepEqual(await check(fresh), { ok: true, text: 'Работает' });
  assert.deepEqual([(await page()).gone.some((g) => g.id === id), (await view(fresh)).roleIds], [false, [w.sales]], 'переписка была открыта не всем, такой и осталась');
  await comes({ message: { mid: 'back-1', text: 'Я снова пишу' } });
  const now = await maria();
  assert.deepEqual([now.id, now.messages.at(-1)!.text], [mine.id, 'Я снова пишу']);
  assert.equal((await w.other.get(`/inbox/${mine.id}`)).status, 404);
  id = fresh;
  // Сообщение с верной подписью для аккаунта, которого здесь нет.
  assert.equal(await meta.hook(t, 'instagram', event({ message: { mid: 'alien-1', text: 'Мимо' } }, '777', '17841400000000099')), 200);
  await calm(t);
  assert.match((await view()).facts.find((f) => f.name === 'Сообщения мимо CRM')?.text ?? '', /17841400000000099/);
  assert.equal((await t.sql`select 1 from client_messages where text = 'Мимо'`).length, 0);
  // Нулевой символ из чужого приложения не теряет сообщение.
  await comes({ message: { mid: 'nul-1', text: 'Ноль\u0000внутри' } });
  assert.equal((await maria()).messages.at(-1)!.text, 'Нольвнутри');
});

test('время вышло посреди частей: повтор досылает только недостающее', async () => {
  const d = await maria();
  const files = await Promise.all(['a', 'b', 'c'].map((x) => upload(t, w.seller, `${x}.jpg`, 'image/jpeg')));
  const was = { ...patience };
  const answer = meta.answer.bind(meta);
  const posted = () => meta.sent().filter((c) => c.body.message).length;
  meta.answer = (c) => { if (c.body?.message) { const until = Date.now() + 120; while (Date.now() < until); } return answer(c); };
  try {
    Object.assign(patience, { send: 150, file: 1, grace: 2000 });
    const from = posted();
    const { id: m } = await ok(w.seller.post(`/inbox/${d.id}/messages`, { text: 'Три фото', files }));
    await calm(t);
    const show = async () => (await maria()).messages.find((x) => x.id === m)!;
    assert.deepEqual([(await show()).status, /слишком много времени/.test((await show()).error ?? '')], ['failed', true]);
    const half = posted() - from;
    assert.ok(half >= 1 && half < 4, String(half));
    Object.assign(patience, was);
    await ok(w.seller.post(`/inbox/messages/${m}/retry`));
    await calm(t);
    assert.deepEqual([(await show()).status, posted() - from], ['sent', 4], 'текст и три фото, каждое по одному разу');
  } finally {
    Object.assign(patience, was);
    meta.answer = answer;
  }
});

test('текст режется по словам и по байтам', () => {
  assert.deepEqual(pieces('абв где', 8), ['абв', 'где']);
  assert.deepEqual(pieces('а'.repeat(5), 4), ['аа', 'аа', 'а']);
  assert.ok(pieces('😀'.repeat(300)).every((x) => Buffer.byteLength(x) <= 1000 && !x.includes('\ufffd')));
  assert.deepEqual(pieces(''), []);
});
