// WhatsApp официально: проверка ключей по шагам, веб-хук и подпись, приём всех видов, отправка, статусы, окно 24 часа, шаблоны, срок ключа, права, старая настройка.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { isNamePlace, type AccountView, type ChannelsPage, type DialogDetail, type InboxList, type MessageTemplate } from '@crm/shared/talk';
import type { MessageStep } from '@crm/shared/process';
import { config } from '../src/config.ts';
import { metaTick } from '../src/modules/meta/hooks.ts';
import { publish } from './bricks-kit.ts';
import { ok, world, type World } from './channels-kit.ts';
import { APP, calm, fakeMeta, hookUrl, hookWord, TOKEN, type FakeMeta } from './meta-kit.ts';
import { upload, type TestApp } from './talk-kit.ts';

let w: World;
let t: TestApp;
let meta: FakeMeta;
let id = '';
const PHONE = '1112223334';
const WABA = '5556667778';
const data = { appId: APP.id, phoneId: PHONE, wabaId: WABA };
const secrets = { appSecret: APP.secret, token: TOKEN };
const printed: string[] = [];
const { error } = console;
before(async () => {
  console.error = (...x: unknown[]) => void printed.push(x.map((y) => (y instanceof Error ? (y.stack ?? y.message) : String(y))).join(' '));
  meta = await fakeMeta();
  w = await world();
  t = w.t;
  // Официальные способы по умолчанию не показываем: channel-rules.ts, hiddenWay.
  await ok(t.admin.put('/choices/officialWays', { value: true }));
  meta.templates = [
    { name: 'order_ready', language: 'ru', status: 'APPROVED', category: 'UTILITY', parameter_format: 'POSITIONAL', components: [{ type: 'HEADER', format: 'TEXT', text: 'Заказ {{1}}', example: { header_text: ['17'] } }, { type: 'BODY', text: 'Здравствуйте, {{1}}! Заказ {{2}} готов, {{1}}.', example: { body_text: [['Анна', '17']] } }, { type: 'FOOTER', text: 'Магазин' }, { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Спасибо' }, { type: 'URL', text: 'Открыть', url: 'https://shop.example.com/o/{{1}}' }] }] },
    { name: 'named_one', language: 'en_US', status: 'APPROVED', category: 'MARKETING', parameter_format: 'NAMED', components: [{ type: 'BODY', text: 'Hi {{first_name}}', example: { body_text_named_params: [{ param_name: 'first_name', example: 'Pablo' }] } }] },
    { name: 'with_photo', language: 'ru', status: 'APPROVED', category: 'MARKETING', components: [{ type: 'HEADER', format: 'IMAGE' }, { type: 'BODY', text: 'Фото' }] },
    { name: 'waiting', language: 'ru', status: 'PENDING', category: 'UTILITY', components: [{ type: 'BODY', text: 'Ждёт' }] },
    { name: 'code', language: 'ru', status: 'APPROVED', category: 'AUTHENTICATION', components: [{ type: 'BODY', text: 'Код {{1}}' }] },
  ];
});
after(async () => {
  await t.close();
  await meta.close();
  console.error = error;
});

const page = () => ok<ChannelsPage>(t.admin.get('/channels'));
const view = async (x = id): Promise<AccountView> => (await page()).accounts.find((a) => a.id === x)!;
const check = (x = id) => ok<{ ok: boolean; text: string; at?: string }>(t.admin.post(`/channels/accounts/${x}/check`));
const open = (x: string) => ok<DialogDetail>(w.seller.get(`/inbox/${x}`));
const talks = async () => (await ok<InboxList>(w.seller.get('/inbox?tab=all'))).items;
const now = () => String(Math.floor(Date.now() / 1000));
let n = 0;
const pack = (value: Record<string, unknown>, field = 'messages') => ({ object: 'whatsapp_business_account', entry: [{ id: WABA, changes: [{ field, value: { messaging_product: 'whatsapp', metadata: { display_phone_number: '12025550100', phone_number_id: PHONE }, ...value } }] }] });
const MARIA = { wa_id: '12025550199', user_id: 'US.555', profile: { name: 'Мария' } };
const message = (m: Record<string, unknown>, who: Record<string, any> = MARIA) => pack({ contacts: [who], messages: [{ id: `wamid.in${++n}`, ...(who.wa_id ? { from: who.wa_id } : {}), ...(who.user_id ? { from_user_id: who.user_id } : {}), timestamp: now(), ...m }] });
const says = async (m: Record<string, unknown>, who?: Record<string, any>) => { const b = message(m, who); assert.equal(await meta.hook(t, 'whatsapp', b), 200); await calm(t); return b; };
const status = async (wamid: string, state: string, more: Record<string, unknown> = {}) => { assert.equal(await meta.hook(t, 'whatsapp', pack({ statuses: [{ id: wamid, status: state, timestamp: now(), recipient_id: '12025550199', ...more }] })), 200); await calm(t); };
const dialog = async (name: string) => (await talks()).find((d) => d.name === name)!;

test('ключи проверяются по одному, и каждая ошибка говорит, что исправить', async () => {
  const body = { channel: 'whatsapp', name: 'Отдел продаж', data, secrets };
  for (const r of [w.seller.get('/channels'), w.seller.post('/channels/accounts', body)]) assert.equal((await r).status, 403);
  for (const x of [{ ...body, data: { ...data, phoneId: '+1 202 555' } }, { ...body, data: { ...data, appId: '' } }, { ...body, secrets: { ...secrets, pin: '12' } }]) assert.equal((await t.admin.post('/channels/accounts', x)).status, 400, JSON.stringify(x));
  id = (await ok(t.admin.post('/channels/accounts', { ...body, secrets: { appSecret: 'wrong-secret', token: TOKEN } }))).id;
  assert.equal((await t.admin.post('/channels/accounts', { ...body, name: 'Второй раз тот же' })).status, 400, 'один номер в двух подключениях не бывает');
  assert.match((await check()).text, /не узнаёт приложение.*App ID и App secret/);
  assert.equal((await view()).errorAt, 'appSecret', 'видно, в каком поле ошибка');
  await ok(t.admin.patch(`/channels/accounts/${id}`, { secrets: { appSecret: APP.secret, token: 'EAAold0123456789' } }));
  assert.deepEqual([(await check()).at, (await view()).errorAt], ['token', 'token']);
  assert.match((await check()).text, /Ключ доступа не действует/);
  await ok(t.admin.patch(`/channels/accounts/${id}`, { secrets: { token: TOKEN } }));
  const scopes = meta.scopes;
  meta.scopes = ['whatsapp_business_messaging'];
  assert.match((await check()).text, /не хватает прав: whatsapp_business_management/);
  meta.scopes = scopes;
  await ok(t.admin.patch(`/channels/accounts/${id}`, { data: { ...data, wabaId: '123456' } }));
  assert.match((await check()).text, /WhatsApp Business с таким ID не открывается/);
  assert.equal((await check()).at, 'wabaId');
  await ok(t.admin.patch(`/channels/accounts/${id}`, { data: { ...data, phoneId: '99999999' } }));
  assert.match((await check()).text, /нет номера с ID 99999999/);
  await ok(t.admin.patch(`/channels/accounts/${id}`, { data }));
  // Новый номер: Meta регистрирует его только по PIN через API.
  meta.phones[PHONE].status = 'PENDING';
  meta.pin = '123456';
  assert.match((await check()).text, /Впишите PIN из шести цифр/);
  assert.equal((await check()).at, 'pin');
  await ok(t.admin.patch(`/channels/accounts/${id}`, { secrets: { pin: '000000' } }));
  assert.match((await check()).text, /PIN не подошёл/);
  await ok(t.admin.patch(`/channels/accounts/${id}`, { secrets: { pin: '123456' } }));
  const left = await check();
  assert.match(left.text, /Осталось вписать в панели Meta адрес и слово/);
  const steps = (await page()).channels.find((c) => c.id === 'whatsapp')!.guide;
  assert.equal(left.at, 'hook');
  assert.ok(left.text.includes(`в шаге ${steps.findIndex((s) => s.id === 'hook') + 1}`), left.text);
  assert.equal(meta.phones[PHONE].status, 'CONNECTED');
  meta.hooks.whatsapp_business_account = { callback_url: 'https://other.example.com/hook', fields: ['messages'] };
  assert.match((await check()).text, /другой адрес: https:\/\/other\.example\.com\/hook/);
  meta.subscribe('whatsapp', ['account_update']);
  assert.match((await check()).text, /включите поле messages/);
  meta.subscribe('whatsapp');
  meta.phones[PHONE].webhook_configuration = { phone_number: 'https://crm-other.example.com/x' };
  assert.match((await check()).text, /другой программе: https:\/\/crm-other/);
  delete meta.phones[PHONE].webhook_configuration;
  meta.refuse.push({ path: 'debug_token', hang: true });
  assert.match((await check()).text, /Нет связи с сервером Meta/);
  config.publicUrl = 'http://localhost:5180';
  assert.match((await check()).text, /только на адрес https/);
  // Без https адрес веб-хука в Meta не примут: его не предлагают, а о помехе сказано до начала.
  const plain = (await page()).channels.find((c) => c.id === 'whatsapp')!;
  assert.match(plain.obstacle!, /https/);
  assert.deepEqual(plain.guide.flatMap((s) => s.copy ?? []).map((c) => c.name), ['Verify token']);
  config.publicUrl = 'https://crm.example.com';
  meta.expires = Math.floor(Date.now() / 1000) + 5 * 86_400;
  await check();
  assert.match((await view()).facts.find((f) => f.name === 'Ключ доступа')!.text, /Действует до .+ Создайте новый заранее/);
  meta.expires = Math.floor(Date.now() / 1000) + 40 * 86_400;
  assert.deepEqual(await check(), { ok: true, text: 'Работает' });
  const a = await view();
  assert.deepEqual([a.error, a.errorAt, (await page()).channels.find((c) => c.id === 'whatsapp')!.obstacle ?? null], [null, null, null]);
  assert.deepEqual([a.status, a.secrets, a.facts.find((f) => f.name === 'Номер')?.text, a.facts.find((f) => f.name === 'Одобренные шаблоны')?.text], ['ok', ['appSecret', 'token', 'pin'], '+1 202-555-0100, Магазин', '2']);
  assert.match(a.facts.find((f) => f.name === 'Ключ доступа')!.text, /^Действует до [^.]+$/);
});

test('ключи не видны ни в ответах, ни в журнале, ни в ошибках', async () => {
  meta.tokens.delete(TOKEN);
  await check();
  meta.tokens.add(TOKEN);
  await check();
  const saved = await t.sql`select data::text as x from audit_log union all select data::text from channel_accounts union all select error from channel_accounts union all select text from notifications union all select info::text from meta_accounts`;
  const all = JSON.stringify([await page(), await ok(t.admin.post('/config/export')), saved, printed]);
  for (const s of [TOKEN, APP.secret, '123456']) assert.ok(!all.includes(s), `виден ключ ${s.slice(0, 3)}`);
});

test('адрес веб-хука подтверждается словом, а чужая подпись не проходит', async () => {
  const hello = (q: Record<string, string>) => t.app.inject({ method: 'GET', url: `/api/whatsapp/hook?${new URLSearchParams(q)}` });
  const good = await hello({ 'hub.mode': 'subscribe', 'hub.verify_token': hookWord('whatsapp'), 'hub.challenge': '1158201444' });
  assert.deepEqual([good.statusCode, good.body, good.headers['content-type']], [200, '1158201444', 'text/plain; charset=utf-8']);
  assert.equal((await hello({ 'hub.mode': 'subscribe', 'hub.verify_token': 'чужое', 'hub.challenge': '1' })).statusCode, 403);
  assert.equal((await hello({})).statusCode, 403);
  assert.equal((await hello({ 'hub.mode': 'subscribe', 'hub.verify_token': hookWord('instagram'), 'hub.challenge': '1' })).statusCode, 403);
  const guide = (await page()).channels.find((c) => c.id === 'whatsapp')!.guide;
  assert.deepEqual(guide.flatMap((s) => s.copy ?? []), [{ name: 'Callback URL', value: hookUrl('whatsapp') }, { name: 'Verify token', value: hookWord('whatsapp') }]);
  assert.deepEqual(guide.flatMap((s) => s.fields ?? []).toSorted(), ['appId', 'appSecret', 'phoneId', 'pin', 'token', 'wabaId'], 'каждому полю есть место в инструкции');
  const body = message({ type: 'text', text: { body: 'Подделка' } });
  for (const o of [{ secret: 'other' }, { sign: '' }, { sign: 'sha256=00' }]) assert.equal(await meta.hook(t, 'whatsapp', body, o), 401);
  await calm(t);
  assert.equal((await talks()).length, 0);
  assert.match((await check()).text, /подпись не сходится/);
  // Мусор с верной подписью, чужой номер, чужой вид события: принято и забыто.
  for (const x of [{}, [], { object: 'page', entry: [] }, { object: 'whatsapp_business_account', entry: 'x' }, { ...pack({ metadata: { phone_number_id: '777' }, messages: [{ id: 'x', from: '1', type: 'text', text: { body: 'чужой номер' } }] }) }]) assert.equal(await meta.hook(t, 'whatsapp', x), 200, JSON.stringify(x));
  await calm(t);
  assert.equal((await talks()).length, 0);
});

test('клиент пишет, менеджер отвечает, повтор ничего не удваивает, статусы не идут назад', async () => {
  const b = await says({ type: 'text', text: { body: 'Здравствуйте, есть доставка?' } });
  assert.equal(await meta.hook(t, 'whatsapp', b), 200);
  await calm(t);
  assert.equal((await check()).ok, true, 'верная подпись снимает замечание');
  const d = await open((await dialog('Мария')).id);
  assert.deepEqual(d.messages.map((m) => m.text), ['Здравствуйте, есть доставка?']);
  assert.deepEqual([d.contacts[0].address, d.contacts[0].label, d.contacts[0].phone], ['US.555', '+12025550199', '12025550199']);
  assert.ok(d.contacts[0].until && new Date(d.contacts[0].until).getTime() > Date.now() + 23 * 3_600_000, 'окно ответа видно');
  await ok(w.seller.post(`/inbox/${d.id}/messages`, { text: 'Да, завтра', replyTo: d.messages[0].id }));
  await calm(t);
  const sent = meta.messages.at(-1);
  assert.deepEqual([sent.recipient, sent.to, sent.type, sent.text.body, sent.context.message_id], ['US.555', undefined, 'text', 'Да, завтра', `wamid.in${n}`]);
  const mine = async () => (await open(d.id)).messages.find((m) => m.text === 'Да, завтра')!;
  assert.equal(sent.biz_opaque_callback_data, (await mine()).id);
  const [{ external_id: wamid }] = await t.sql`select external_id from client_messages where text = 'Да, завтра'`;
  await status(wamid, 'read');
  await status(wamid, 'delivered');
  await status(wamid, 'sent');
  assert.equal((await mine()).status, 'read');
  assert.ok(meta.sent().some((c) => c.body.status === 'read' && c.body.message_id === `wamid.in${n}`), 'ответили, значит прочитали');
});

test('картинка, голосовое, документ, место, контакт, кнопка, заказ, непонятное и группа', async () => {
  const d = await dialog('Мария');
  meta.files.set('pic1', { body: Buffer.from('89504e470d0a1a0a', 'hex'), mime: 'image/jpeg' });
  meta.files.set('voice1', { body: Buffer.from('OggS'), mime: 'audio/ogg; codecs=opus' });
  meta.files.set('doc1', { body: Buffer.from('%PDF-1.4'), mime: 'application/pdf' });
  await says({ type: 'image', image: { id: 'pic1', mime_type: 'image/jpeg', caption: 'Вот такая' } });
  await says({ type: 'audio', audio: { id: 'voice1', mime_type: 'audio/ogg; codecs=opus', voice: true } });
  await says({ type: 'document', document: { id: 'doc1', mime_type: 'application/pdf', filename: 'Счёт 17.pdf' } });
  await says({ type: 'location', location: { latitude: 41.31, longitude: 69.24, name: 'Склад', address: 'Улица 1' } });
  await says({ type: 'contacts', contacts: [{ name: { formatted_name: 'Пётр' }, phones: [{ phone: '+12025550111' }] }] });
  await says({ type: 'button', button: { text: 'Спасибо', payload: 'x' } });
  await says({ type: 'interactive', interactive: { type: 'list_reply', list_reply: { id: '1', title: 'Утром' } } });
  await says({ type: 'order', order: { text: 'Побыстрее', product_items: [{ product_retailer_id: 'sku-1', quantity: '2', item_price: '10', currency: 'USD' }] } });
  await says({ type: 'unsupported', unsupported: { type: 'edit' }, errors: [{ code: 131051 }] });
  await says({ type: 'text', text: { body: 'В группе' }, group_id: 'g-1' });
  await says({ type: 'hologram', hologram: {} });
  const list = (await open(d.id)).messages;
  const names = list.flatMap((m) => m.files.map((f) => `${f.name}|${f.mime}`));
  assert.deepEqual(names, ['Фото.jpg|image/jpeg', 'Голосовое.ogg|audio/ogg', 'Счёт 17.pdf|application/pdf']);
  const texts = list.map((m) => m.text).join('\n---\n');
  for (const x of ['Вот такая', 'Склад, Улица 1\nhttps://www.openstreetmap.org/?mlat=41.31&mlon=69.24', 'Контакт: Пётр, +12025550111', 'Спасибо', 'Утром', 'sku-1 × 2, 10 USD', 'Побыстрее', 'Клиент исправил своё сообщение']) assert.ok(texts.includes(x), x);
  assert.ok(!texts.includes('В группе'));
  // Файл скачивается с ключом и только с сервера Meta.
  assert.ok(meta.calls.some((c) => c.path === 'file/pic1' && c.token === TOKEN));
  // Сбой сети сообщение не портит: оно придёт со следующей попытки.
  meta.refuse.push({ path: 'pic1', hang: true });
  await says({ type: 'image', image: { id: 'pic1', caption: 'Вторая' } });
  assert.ok(!(await open(d.id)).messages.some((m) => m.text === 'Вторая'));
  await t.sql`update meta_events set busy_until = null where done_at is null`;
  await metaTick(t.sql);
  await calm(t);
  assert.deepEqual((await open(d.id)).messages.filter((m) => m.text === 'Вторая').map((m) => m.files.length), [1]);
  assert.equal((await t.sql`select 1 from meta_events where done_at is not null and body is not null`).length, 0, 'разобранное событие текста не хранит');
});

test('отклики в обе стороны и «прочитано»', async () => {
  const d = await dialog('Мария');
  const [{ id: mine, external_id: wamid }] = await t.sql`select id, external_id from client_messages where text = 'Да, завтра'`;
  await says({ type: 'reaction', reaction: { message_id: wamid, emoji: '👍' } });
  assert.equal((await open(d.id)).messages.find((m) => m.id === mine)!.reactions.client, '👍');
  await says({ type: 'reaction', reaction: { message_id: wamid } });
  assert.equal((await open(d.id)).messages.find((m) => m.id === mine)!.reactions.client, null);
  const theirs = (await open(d.id)).messages.find((m) => m.text === 'Спасибо')!;
  await ok(w.seller.put(`/inbox/messages/${theirs.id}/reaction`, { emoji: '❤' }));
  await calm(t);
  assert.equal(meta.messages.at(-1).reaction.emoji, '❤');
  assert.equal((await open(d.id)).messages.find((m) => m.id === theirs.id)!.reactions.ours, '❤');
  assert.equal((await w.seller.patch(`/inbox/messages/${mine}`, { text: 'Правка' })).status, 400, 'правок у Cloud API нет');
});

test('скрытый телефон, смена номера и переписка, начатая по телефону', async () => {
  // Человек с ником: телефона в событии нет вовсе.
  await says({ type: 'text', text: { body: 'Я без телефона' } }, { user_id: 'US.777', profile: { name: 'Аноним', username: 'secret_one' } });
  let d = await open((await dialog('Аноним')).id);
  assert.deepEqual([d.contacts[0].address, d.contacts[0].label, d.contacts[0].phone], ['US.777', '@secret_one', '']);
  // Раньше Meta присылала только телефон, а теперь и внутренний номер: диалог тот же.
  await says({ type: 'text', text: { body: 'Старый способ' } }, { wa_id: '12025550155', profile: { name: 'Олег' } });
  await says({ type: 'text', text: { body: 'Новый способ' } }, { wa_id: '12025550155', user_id: 'US.888', profile: { name: 'Олег' } });
  d = await open((await dialog('Олег')).id);
  assert.deepEqual([d.contacts.length, d.contacts[0].address, d.messages.length], [1, 'US.888', 2]);
  await says({ type: 'system', system: { type: 'user_changed_number', wa_id: '12025550166', user_id: 'US.999', previous_user_id: 'US.888' } }, { wa_id: '12025550155', user_id: 'US.888' });
  await says({ type: 'text', text: { body: 'С нового номера' } }, { wa_id: '12025550166', user_id: 'US.999', profile: { name: 'Олег' } });
  d = await open(d.id);
  assert.deepEqual([d.contacts.length, d.contacts[0].address, d.contacts[0].phone, d.messages.length], [1, 'US.999', '12025550166', 3]);
});

test('скрытый телефон не виден ни в переписке, ни в причине отказа', async () => {
  await says({ type: 'text', text: { body: 'Без имени' } }, { wa_id: '12025550144', user_id: 'US.1144' });
  const [{ dialog_id: hidden }] = await t.sql`select dialog_id from client_messages where text = 'Без имени'`;
  await ok(t.admin.patch(`/fields/${w.F.phone}`, { mask: 4 }));
  try {
    meta.refuse.push({ path: `${PHONE}/messages`, method: 'POST', type: 'text', error: { code: 131999, message: 'Recipient +12025550144 is strange' } });
    await ok(w.seller.post(`/inbox/${hidden}/messages`, { text: 'Ответ безымянному' }));
    await calm(t);
    const seen = JSON.stringify([await open(hidden), await talks()]);
    assert.equal((await open(hidden)).messages.at(-1)!.error, 'Recipient ••• is strange');
    assert.ok(!/2025550144|202-?555/.test(seen), /.{40}(2025550144|202-?555).{20}/.exec(seen)?.[0]);
  } finally {
    await ok(t.admin.patch(`/fields/${w.F.phone}`, { mask: null }));
  }
});

test('файлы уходят частями, повтор отправляет только недошедшее, негодный вид объясняется сразу', async () => {
  const d = await dialog('Мария');
  const up = (name: string, mime: string) => upload(t, w.seller, name, mime);
  const [pic, pdf] = [await up('a.jpg', 'image/jpeg'), await up('b.pdf', 'application/pdf')];
  const before = meta.messages.length;
  meta.refuse.push({ path: `${PHONE}/media`, error: { code: 131000 }, status: 500 });
  await ok(w.seller.post(`/inbox/${d.id}/messages`, { text: 'Два файла', files: [pic, pdf] }));
  await calm(t);
  await t.sql`update client_messages set next_at = now() where status = 'queued'`;
  await calm(t);
  const out = meta.messages.slice(before);
  assert.deepEqual(out.map((m) => [m.type, m.image?.caption ?? m.document?.filename]), [['image', 'Два файла'], ['document', 'b.pdf']]);
  const [m] = await t.sql`select id, status from client_messages where text = 'Два файла'`;
  assert.deepEqual(out.map((x) => x.biz_opaque_callback_data), [m.id, `${m.id}:1`]);
  // Meta сообщила позже, что второй файл не дошёл: «Повторить» отправит только его.
  const [{ external_id: second }] = await t.sql`select external_id from channel_parts where message_id = ${m.id} and part = 1`;
  await status(second, 'failed', { biz_opaque_callback_data: `${m.id}:1`, errors: [{ code: 131053, title: 'Media upload error' }] });
  let now2 = (await open(d.id)).messages.find((x) => x.id === m.id)!;
  assert.equal(now2.status, 'failed');
  assert.match(now2.error!, /Один из файлов не дошёл/);
  await ok(w.seller.post(`/inbox/messages/${m.id}/retry`));
  await calm(t);
  assert.deepEqual(meta.messages.slice(before + 2).map((x) => x.type), ['document']);
  now2 = (await open(d.id)).messages.find((x) => x.id === m.id)!;
  assert.equal(now2.status, 'sent');
  const zip = await up('c.zip', 'application/zip');
  await ok(w.seller.post(`/inbox/${d.id}/messages`, { text: 'Архив', files: [zip] }));
  await calm(t);
  assert.match((await open(d.id)).messages.find((x) => x.text === 'Архив')!.error!, /не примет файл «c\.zip»/);
});

test('отказы Meta: понятная причина, сломанное подключение ждёт, обрыв не повторяется сам', async () => {
  const d = await dialog('Мария');
  const say = async (text: string) => { await ok(w.seller.post(`/inbox/${d.id}/messages`, { text })); await calm(t); return (await open(d.id)).messages.find((m) => m.text === text)!; };
  meta.refuse.push({ path: `${PHONE}/messages`, method: 'POST', error: { code: 131026 } });
  assert.match((await say('Раз')).error!, /нет WhatsApp/);
  meta.refuse.push({ path: `${PHONE}/messages`, hang: true });
  const count = meta.messages.length;
  assert.match((await say('Два')).error!, /неизвестно, дошло ли/);
  assert.equal(meta.messages.length, count + 1);
  meta.tokens.delete(TOKEN);
  const three = await say('Три');
  // Менеджер ключ не поправит: ему сказано, что этим уже занимаются. Администратору причина видна.
  assert.equal(three.error, 'Подключение «Отдел продаж» не работает, администратор уже знает');
  assert.match((await ok<DialogDetail>(t.admin.get(`/inbox/${d.id}`))).messages.find((m) => m.text === 'Три')!.error!, /Ключ доступа больше не действует/);
  assert.equal((await view()).facts.find((f) => f.name === 'Ключ доступа')?.text, 'Не действует');
  assert.deepEqual([three.status, (await view()).status], ['queued', 'error']);
  assert.match((await view()).error!, /Ключ доступа больше не действует/);
  assert.equal((await t.sql`select 1 from notifications where text like '%Отдел продаж%не работает%'`).length, 1, 'администратора предупредили один раз');
  meta.tokens.add(TOKEN);
  assert.equal((await check()).ok, true);
  await calm(t);
  assert.equal((await open(d.id)).messages.find((m) => m.text === 'Три')!.status, 'sent');
  // Причина записана один раз, а читает её каждый на своём языке, и старую тоже.
  await ok(w.other.put('/me/lang', { lang: 'en' }));
  const english = (await ok<DialogDetail>(w.other.get(`/inbox/${d.id}`))).messages.find((m) => m.text === 'Раз')!.error!;
  assert.ok(/WhatsApp/.test(english) && !/[а-яё]/i.test(english), english);
  await ok(w.other.put('/me/lang', { lang: 'ru' }));
  // Отказ пришёл позже, статусом.
  const four = await say('Четыре');
  const [{ external_id: wamid }] = await t.sql`select external_id from client_messages where id = ${four.id}`;
  await status(wamid, 'failed', { biz_opaque_callback_data: four.id, errors: [{ code: 131047, title: 'Re-engagement message' }] });
  assert.match((await open(d.id)).messages.find((m) => m.id === four.id)!.error!, /больше 24 часов/);
});

test('после суток и первыми: только одобренный шаблон', async () => {
  const d = await dialog('Мария');
  await t.sql`update contacts set last_in_at = now() - interval '25 hours', until = now() - interval '1 hour' where dialog_id = ${d.id}`;
  const contact = (await open(d.id)).contacts[0].id;
  assert.equal((await w.seller.post(`/inbox/${d.id}/messages`, { text: 'Поздно', contactId: contact })).status, 400);
  assert.deepEqual((await ok<{ id: string }[]>(w.seller.get(`/inbox/templates?contactId=${contact}`))).map((x) => x.id), ['named_one:en_US', 'order_ready:ru'], 'шаблоны с картинкой, кодом и неодобренные не предлагаются');
  const shown = (await ok<MessageTemplate[]>(w.seller.get(`/inbox/templates?contactId=${contact}`))).find((x) => x.id === 'order_ready:ru')!;
  assert.deepEqual([shown.examples!.slice(0, 3), shown.buttons], [['17', 'Анна', '17'], [{ text: 'Спасибо' }, { text: 'Открыть', to: 'https://shop.example.com/o/{{4}}' }]]);
  assert.deepEqual([1, 2, 3].map((i) => isNamePlace(shown.text, i)), [false, true, false], 'имя клиента само встаёт в приветствие');
  const [ready] = await t.sql`select id, text, fields from whatsapp_templates where id = 'order_ready:ru'`;
  assert.deepEqual([ready.text, ready.fields], ['Заказ {{1}}\n\nЗдравствуйте, {{2}}! Заказ {{3}} готов, {{2}}.\n\nМагазин\n\n[Спасибо]\n[Открыть] https://shop.example.com/o/{{4}}', ['Заказ …', 'Здравствуйте, …', 'Заказ … готов', 'Конец ссылки у кнопки «Открыть»']], 'место названо соседними словами, а не чужим примером');
  assert.equal((await w.seller.post(`/inbox/${d.id}/messages`, { text: '', contactId: contact, template: { id: 'order_ready:ru', values: ['17', 'Мария', '', 'abc'] } })).status, 400, 'пустую подстановку Meta не примет');
  await ok(w.seller.post(`/inbox/${d.id}/messages`, { text: '', contactId: contact, template: { id: 'order_ready:ru', values: ['17', 'Мария', '17', 'abc'] } }));
  await calm(t);
  const sent = meta.messages.at(-1);
  assert.deepEqual(sent.template, {
    name: 'order_ready', language: { code: 'ru' }, components: [
      { type: 'header', parameters: [{ type: 'text', text: '17' }] }, { type: 'body', parameters: [{ type: 'text', text: 'Мария' }, { type: 'text', text: '17' }] },
      { type: 'button', sub_type: 'url', index: '1', parameters: [{ type: 'text', text: 'abc' }] },
    ],
  });
  assert.match((await open(d.id)).messages.at(-1)!.text, /Здравствуйте, Мария! Заказ 17 готов, Мария\./);
  // Первыми по телефону из базы клиентов.
  const row = (await ok(t.admin.post(`/bases/${w.clients}/rows`, { data: { [w.F.name]: 'Новый', [w.F.phone]: '+12025550133' } }))).row.id;
  assert.equal((await w.seller.post(`/rows/${row}/contact`, { channel: 'whatsapp', account: id, text: 'Обычный текст' })).status, 400);
  await ok(w.seller.post(`/rows/${row}/contact`, { channel: 'whatsapp', account: id, text: '', template: { id: 'named_one:en_US', values: ['Новый\nгость'] } }));
  await calm(t);
  assert.deepEqual([meta.messages.at(-1).to, meta.messages.at(-1).template], ['+12025550133', { name: 'named_one', language: { code: 'en_US' }, components: [{ type: 'body', parameters: [{ type: 'text', text: 'Новый гость', parameter_name: 'first_name' }] }] }]);
  // Вместе со статусом Meta называет внутренний номер, и ответ со скрытым телефоном попадает в этот же диалог.
  const [{ external_id: first, dialog_id: begun }] = await t.sql`select external_id, dialog_id from client_messages where text = 'Hi Новый гость' or text like 'Hi Новый%'`;
  await status(first, 'delivered', { recipient_id: '12025550133', recipient_user_id: 'US.1133' });
  await says({ type: 'text', text: { body: 'Это я, но без телефона' } }, { user_id: 'US.1133', profile: { username: 'newbie' } });
  assert.deepEqual((await open(begun)).messages.map((m) => m.incoming).toSorted(), [false, true]);
  // Шаблон остановили у Meta: событие обновляет список.
  meta.templates = meta.templates.filter((x) => x.name !== 'named_one');
  assert.equal(await meta.hook(t, 'whatsapp', pack({ event: 'DISABLED', message_template_name: 'named_one' }, 'message_template_status_update')), 200);
  await calm(t);
  assert.deepEqual((await t.sql`select id from whatsapp_templates`).map((x) => x.id), ['order_ready:ru']);
});

test('процесс: клиент написал, ответ ушёл, а после суток и первыми уходит шаблон', async () => {
  meta.templates.push({ name: 'come_back', language: 'ru', status: 'APPROVED', category: 'UTILITY', parameter_format: 'POSITIONAL', components: [{ type: 'BODY', text: 'Здравствуйте, {{1}}!', example: { body_text: [['Анна']] } }] });
  await check();
  assert.deepEqual((await ok<{ id: string; channel: string }[]>(t.admin.get('/inbox/templates/ready'))).map((x) => [x.channel, x.id]).filter(([c]) => c === 'whatsapp'), [['whatsapp', 'come_back:ru'], ['whatsapp', 'order_ready:ru']]);
  const nobody = await t.user({ roles: [], name: 'Посторонний' });
  assert.equal((await nobody.get('/inbox/templates/ready')).status, 403);
  const say: MessageStep = { id: 'say', kind: 'message', text: 'Обычный ответ', files: [], wait: false, reply: null, due: null, template: { channel: 'whatsapp', id: 'come_back:ru', values: ['{{data.name}}'] } };
  const form = [{ id: 'name', name: 'Имя', type: 'text' as const }];
  // Клиент написал сам: окно открыто, уходит обычный текст.
  await publish(t, { steps: [{ ...say, template: { ...say.template!, values: ['клиент'] } }], start: { kind: 'client', on: 'any', channels: ['whatsapp'], words: ['заказ'], baseId: null } });
  await says({ type: 'text', text: { body: 'Где мой заказ?' } }, { wa_id: '12025550188', user_id: 'US.1188', profile: { name: 'Нина' } });
  await calm(t);
  assert.deepEqual([meta.messages.at(-1).type, meta.messages.at(-1).text?.body, meta.messages.at(-1).recipient], ['text', 'Обычный ответ', 'US.1188']);
  // Прошли сутки.
  const byRow = await publish(t, { steps: [say], start: { kind: 'button', baseId: w.clients } as never, form });
  const row = (await ok(t.admin.post(`/bases/${w.clients}/rows`, { data: { [w.F.name]: 'Нина', [w.F.phone]: '+12025550188' } }))).row.id;
  const nina = await dialog('Нина');
  await t.sql`update dialogs set row_id = ${row} where id = ${nina.id}`;
  await t.sql`update contacts set last_in_at = now() - interval '25 hours', until = now() - interval '1 hour' where dialog_id = ${nina.id}`;
  const run = async (rowId: string) => { await ok(t.admin.post(`/processes/${byRow}/start`, { data: { name: 'Нина' }, rowId })); await calm(t); return meta.messages.at(-1); };
  let out = await run(row);
  assert.deepEqual([out.type, out.recipient, out.template.name, out.template.components[0].parameters[0].text], ['template', 'US.1188', 'come_back', 'Нина']);
  // Клиент ещё не писал вовсе: первым тоже уходит шаблон.
  const fresh = (await ok(t.admin.post(`/bases/${w.clients}/rows`, { data: { [w.F.name]: 'Яна', [w.F.phone]: '+12025550177' } }))).row.id;
  out = await run(fresh);
  assert.deepEqual([out.type, out.to, out.template.name], ['template', '+12025550177', 'come_back']);
  assert.ok((await t.sql`select text from request_log where text like '%Здравствуйте, Нина!%'`).length);
  // Незаполненный шаблон публикация не пропустит.
  await assert.rejects(publish(t, { steps: [{ ...say, template: { ...say.template!, values: [''] } }], form }), /не заполнен до конца/);
  const file = JSON.stringify(await ok(t.admin.post('/config/export')));
  assert.ok(file.includes('come_back:ru'), 'шаблон шага переносится настройкой');
});

test('пробная копия событий не берёт и Meta ни о чём не просит', async () => {
  const n = meta.calls.length;
  config.sandbox = true;
  try {
    assert.equal(await meta.hook(t, 'whatsapp', message({ type: 'text', text: { body: 'В копию' } })), 404);
    assert.equal((await t.app.inject({ method: 'GET', url: `/api/whatsapp/hook?hub.mode=subscribe&hub.verify_token=${hookWord('whatsapp')}&hub.challenge=1` })).statusCode, 404);
    await metaTick(t.sql);
    assert.equal(meta.calls.length, n);
  } finally {
    config.sandbox = false;
  }
});

test('о сроке ключа предупреждают заранее и по одному разу', async () => {
  const due = async (days: number) => {
    meta.expires = Math.floor(Date.now() / 1000) + days * 86_400;
    await t.sql`update meta_accounts set care_at = now(), expires_at = ${new Date(meta.expires * 1000)}`;
    await metaTick(t.sql);
    await calm(t);
    await t.sql`update meta_accounts set care_at = now()`;
    await metaTick(t.sql);
    await calm(t);
    return (await t.sql`select 1 from notifications where text like 'Ключ подключения «Отдел продаж» закончится%'`).length;
  };
  assert.equal(await due(20), 0);
  assert.equal(await due(10), 1);
  assert.equal(await due(2), 2);
  assert.equal((await view()).facts.find((f) => f.name === 'Ключ доступа')!.tone, 'warn');
  meta.expires = 0;
  await check();
  assert.equal((await view()).facts.find((f) => f.name === 'Ключ доступа')!.text, 'Без срока');
});

test('настройка переносится без ключей, отключённый номер событий не берёт', async () => {
  const file = JSON.stringify(await ok(t.admin.post('/config/export')));
  assert.ok(file.includes('whatsapp') && !file.includes(TOKEN));
  await ok(t.admin.del(`/channels/accounts/${id}`));
  assert.equal(await meta.hook(t, 'whatsapp', message({ type: 'text', text: { body: 'После отключения' } })), 401, 'ключей больше нет, и подпись сверить не с чем');
  await calm(t);
  assert.equal((await t.sql`select 1 from client_messages where text = 'После отключения'`).length, 0);
});
