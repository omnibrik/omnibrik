// Ловушки WhatsApp: судьба частей по отдельности, медленные файлы без двойников, шаблоны подряд, смена номера, сообщения мимо CRM, странные символы, отключённый номер, нечитаемый ключ.
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { after, before, test } from 'node:test';
import type { MessageStep } from '@crm/shared/process';
import type { AccountView, ChannelsPage, DialogDetail, InboxList } from '@crm/shared/talk';
import { patience } from '../src/core/channels.ts';
import { finished, publish, start } from './bricks-kit.ts';
import { connectOne, ok, world, type World } from './channels-kit.ts';
import { APP, calm, fakeMeta, TOKEN, type FakeMeta } from './meta-kit.ts';
import { upload, type TestApp } from './talk-kit.ts';

let w: World;
let t: TestApp;
let meta: FakeMeta;
let id = '';
const PHONE = '1112223334';
const SECOND = '2223334445';
const WABA = '5556667778';
const data = { appId: APP.id, phoneId: PHONE, wabaId: WABA };
const secrets = { appSecret: APP.secret, token: TOKEN };
const printed: string[] = [];
const { error } = console;
before(async () => {
  console.error = (...x: unknown[]) => void printed.push(x.map(String).join(' '));
  meta = await fakeMeta();
  w = await world();
  t = w.t;
  // Официальные способы по умолчанию не показываем: channel-rules.ts, hiddenWay.
  await ok(t.admin.put('/choices/officialWays', { value: true }));
  meta.phones[SECOND] = { id: SECOND, display_phone_number: '+1 202-555-0200', verified_name: 'Склад', quality_rating: 'GREEN', status: 'CONNECTED', code_verification_status: 'VERIFIED' };
  meta.subscribe('whatsapp');
  id = (await ok(t.admin.post('/channels/accounts', { channel: 'whatsapp', name: 'Отдел продаж', data, secrets }))).id;
  assert.deepEqual(await ok(t.admin.post(`/channels/accounts/${id}/check`)), { ok: true, text: 'Работает' });
});
after(async () => {
  await t.close();
  await meta.close();
  console.error = error;
});

const page = () => ok<ChannelsPage>(t.admin.get('/channels'));
const view = async (x = id): Promise<AccountView> => (await page()).accounts.find((a) => a.id === x)!;
const open = (x: string) => ok<DialogDetail>(w.seller.get(`/inbox/${x}`));
const talks = async () => (await ok<InboxList>(w.seller.get('/inbox?tab=all'))).items;
const now = () => String(Math.floor(Date.now() / 1000));
let n = 0;
const pack = (value: Record<string, unknown>, o: { field?: string; phone?: string } = {}) => ({ object: 'whatsapp_business_account', entry: [{ id: WABA, changes: [{ field: o.field ?? 'messages', value: { messaging_product: 'whatsapp', ...(o.field ? {} : { metadata: { display_phone_number: o.phone === SECOND ? '12025550200' : '12025550100', phone_number_id: o.phone ?? PHONE } }), ...value } }] }] });
const person = (x: string, name: string) => ({ wa_id: x, user_id: `US.${x}`, profile: { name } });
const MARIA = person('12025550199', 'Мария');
const message = (text: string, who = MARIA, more: Record<string, unknown> = {}) => ({ contacts: [who], messages: [{ id: `wamid.in${++n}`, from: who.wa_id, from_user_id: who.user_id, timestamp: now(), type: 'text', text: { body: text }, ...more }] });
const says = async (text: string, who = MARIA, phone = PHONE) => { assert.equal(await meta.hook(t, 'whatsapp', pack(message(text, who), { phone })), 200); await calm(t); };
const dialogOf = async (name: string) => (await talks()).find((d) => d.name === name)!;
const posted = () => meta.calls.filter((c) => c.method === 'POST' && c.path === `${PHONE}/messages` && c.body.type);
const told = async (like: string) => (await t.sql<{ text: string }[]>`select text from notifications where user_id = ${w.seller.id} and text like ${like}`).length;
/** Судьба одной отправленной части, как о ней рассказывает Meta. */
const fate = async (sent: any, wamid: string, state: string, code?: number) => {
  const body = pack({ statuses: [{ id: wamid, status: state, timestamp: now(), recipient_id: MARIA.wa_id, biz_opaque_callback_data: sent.biz_opaque_callback_data, ...(code ? { errors: [{ code, title: 'Media upload error', error_data: { details: 'Unsupported codec' } }] } : {}) }] });
  assert.equal(await meta.hook(t, 'whatsapp', body), 200);
  await calm(t);
  return body;
};
/** Номера частей в том порядке, в котором их выдала Meta. */
const wamids = async (messageId: string) => (await t.sql<{ x: string }[]>`select external_id as x from channel_parts where message_id = ${messageId} order by part`).map((r) => r.x);

test('первая часть доставлена, вторая нет: сообщение не дошло, человек узнаёт один раз, а «Повторить» шлёт только её', async () => {
  await says('Пришлите договор');
  const d = await dialogOf('Мария');
  await ok(w.seller.post(`/inbox/${d.id}/take`));
  const files = [await upload(t, w.seller, 'vid.mp4', 'video/mp4'), await upload(t, w.seller, 'plan.pdf', 'application/pdf')];
  meta.calls.length = 0;
  const { id: m } = await ok(w.seller.post(`/inbox/${d.id}/messages`, { text: 'Договор и ролик', files }));
  await calm(t);
  const [first, second] = posted().map((c) => c.body);
  assert.deepEqual([first.type, first.video.caption, second.type, second.document.filename], ['video', 'Договор и ролик', 'document', 'plan.pdf']);
  const [a, b] = await wamids(m);
  const state = async () => { const x = (await open(d.id)).messages.find((y) => y.id === m)!; return [x.status, x.error] as const; };
  assert.equal((await state())[0], 'sent');
  await fate(first, a, 'delivered');
  assert.equal((await state())[0], 'sent', 'дошла половина: говорить «доставлено» рано');
  // Отказ второй части приходит после «доставлено» первой. Код: https://developers.facebook.com/documentation/business-messaging/whatsapp/support/error-codes
  const body = await fate(second, b, 'failed', 131053);
  const [status, text] = await state();
  assert.equal(status, 'failed');
  assert.match(text!, /Один из файлов не дошёл/);
  // Meta повторила событие, и прочитана первая часть: ничего не меняется и второго уведомления нет.
  assert.equal(await meta.hook(t, 'whatsapp', body), 200);
  await fate(first, a, 'read');
  assert.equal((await state())[0], 'failed');
  assert.equal(await told('%не дошло%'), 1);
  // Повтор отправляет только то, что не дошло.
  meta.calls.length = 0;
  await ok(w.seller.post(`/inbox/messages/${m}/retry`));
  await calm(t);
  assert.deepEqual(posted().map((c) => c.body.type), ['document']);
  assert.equal(meta.sent('/media').length, 1, 'первый файл заново не загружается');
  assert.equal((await state())[0], 'sent');
  const [same, fresh] = await wamids(m);
  assert.ok(same === a && fresh !== b);
  // Отказ прежней попытки, который пришёл ещё раз, новую не портит.
  await fate(second, b, 'failed', 131053);
  assert.equal((await state())[0], 'sent');
  await fate(second, fresh, 'delivered');
  assert.equal((await state())[0], 'delivered', 'дошли обе');
  await fate(second, fresh, 'read');
  assert.equal((await state())[0], 'read');
});

test('судьба первой части известна раньше, чем ушла вторая: порядок событий на итог не влияет', async () => {
  const d = await dialogOf('Мария');
  const files = [await upload(t, w.seller, 'a.jpg', 'image/jpeg'), await upload(t, w.seller, 'b.pdf', 'application/pdf')];
  // Вторая часть не принята самой Meta, а первая тем временем доставлена.
  meta.calls.length = 0;
  meta.refuse.push({ path: `${PHONE}/messages`, method: 'POST', type: 'document', error: { code: 131053, message: 'Media upload error' } });
  const { id: m } = await ok(w.seller.post(`/inbox/${d.id}/messages`, { text: 'Фото и план', files }));
  await calm(t);
  const state = async () => (await open(d.id)).messages.find((y) => y.id === m)!.status;
  assert.equal(await state(), 'failed');
  const [a] = await wamids(m);
  await fate(posted()[0].body, a, 'delivered');
  assert.equal(await state(), 'failed', 'доставка первой части не закрывает отказ второй');
  meta.calls.length = 0;
  await ok(w.seller.post(`/inbox/messages/${m}/retry`));
  await calm(t);
  assert.deepEqual(posted().map((c) => c.body.type), ['document']);
  assert.equal(await state(), 'sent');
});

test('медленные файлы: время растёт с их числом, а когда оно вышло, отправленное второй раз не уходит', async () => {
  const d = await dialogOf('Мария');
  const files = await Promise.all(['1', '2', '3'].map((x) => upload(t, w.seller, `${x}.pdf`, 'application/pdf')));
  const was = { ...patience };
  const answer = meta.answer.bind(meta);
  // Загрузка по 100 мс, а общее время без учёта файлов 150 мс: раньше третий файл не успевал никогда, а первые уходили дважды. На файл дано с запасом: машина бывает занята.
  const slow = () => { const until = Date.now() + 100; while (Date.now() < until); };
  meta.answer = (c) => { if (c.path.endsWith('/media')) slow(); return answer(c); };
  try {
    Object.assign(patience, { send: 150, file: 3000, grace: 3000 });
    meta.calls.length = 0;
    const one = await ok(w.seller.post(`/inbox/${d.id}/messages`, { text: '', files }));
    await calm(t);
    const show = async (x: string) => (await open(d.id)).messages.find((y) => y.id === x)!;
    assert.deepEqual([(await show(one.id)).status, posted().length, meta.sent('/media').length], ['sent', 3, 3]);
    // Времени не хватило и на файлы: новую часть CRM не начинает, а повтор продолжает с того места.
    Object.assign(patience, { send: 120, file: 1, grace: 5000 });
    meta.calls.length = 0;
    const two = await ok(w.seller.post(`/inbox/${d.id}/messages`, { text: '', files }));
    await calm(t);
    const m = await show(two.id);
    assert.equal(m.status, 'failed', JSON.stringify(m));
    assert.match(m.error!, /слишком много времени/);
    const before = posted().length;
    assert.ok(before < 3);
    Object.assign(patience, was);
    await ok(w.seller.post(`/inbox/messages/${two.id}/retry`));
    await calm(t);
    assert.equal((await show(two.id)).status, 'sent');
    const names = posted().map((c) => c.body.document.filename);
    assert.deepEqual(names.toSorted(), ['1.pdf', '2.pdf', '3.pdf'], 'каждый файл ушёл ровно один раз');
  } finally {
    Object.assign(patience, was);
    meta.answer = answer;
  }
});

test('загрузка файла оборвалась: клиенту ещё ничего не ушло, и CRM пробует сама', async () => {
  const d = await dialogOf('Мария');
  const pdf = await upload(t, w.seller, 'x.pdf', 'application/pdf');
  meta.calls.length = 0;
  meta.refuse.push({ path: `${PHONE}/media`, method: 'POST', hang: true });
  const { id: m } = await ok(w.seller.post(`/inbox/${d.id}/messages`, { text: '', files: [pdf] }));
  await calm(t);
  const [x] = await t.sql`select status from client_messages where id = ${m}`;
  assert.equal(x.status, 'queued');
  await t.sql`update client_messages set next_at = now() where id = ${m}`;
  await calm(t);
  assert.deepEqual([(await open(d.id)).messages.at(-1)!.status, posted().length], ['sent', 1]);
});

test('шаблоны меняли подряд: каждое событие обновляет список, хотя события одинаковые', async () => {
  const template = (name: string) => ({ name, language: 'ru', status: 'APPROVED', category: 'UTILITY', components: [{ type: 'BODY', text: `Текст ${name}` }] });
  const d = await dialogOf('Мария');
  const names = async () => (await ok<{ name: string }[]>(w.seller.get(`/inbox/templates?contactId=${(await open(d.id)).contacts[0].id}`))).map((x) => x.name);
  const event = pack({ event: 'APPROVED', message_template_id: 7, message_template_name: 'order', message_template_language: 'ru', reason: 'NONE' }, { field: 'message_template_status_update' });
  for (const list of [['order'], ['order', 'two'], ['two']]) {
    meta.templates = list.map(template);
    assert.equal(await meta.hook(t, 'whatsapp', event), 200);
    await calm(t);
    assert.deepEqual((await names()).toSorted(), list.toSorted());
  }
  // Пачка одинаковых событий сразу: список спрашиваем, но не на каждое.
  meta.calls.length = 0;
  await Promise.all(Array.from({ length: 6 }, () => meta.hook(t, 'whatsapp', event)));
  await calm(t);
  const asked = meta.calls.filter((c) => c.path.endsWith('/message_templates')).length;
  assert.ok(asked >= 1 && asked < 6, String(asked));
});

test('сменили номер в подключении: входящие не теряются ещё до проверки, а сообщения чужого номера видны как пропавшие', async () => {
  await ok(t.admin.patch(`/channels/accounts/${id}`, { data: { ...data, phoneId: SECOND } }));
  // «Проверить» ещё не нажали, а клиент уже пишет на новый номер.
  await says('Это склад?', person('12025550301', 'Семён'), SECOND);
  assert.ok(await dialogOf('Семён'), 'сообщение на новый номер принято');
  // На прежний номер тоже пишут. Раньше это пропадало молча.
  await says('Это магазин?', person('12025550302', 'Тихон'));
  assert.equal(await dialogOf('Тихон'), undefined);
  const a = await view();
  const lost = a.facts.find((f) => f.name === 'Сообщения мимо CRM');
  assert.match(lost?.text ?? '', /\+?1 ?202.?555.?0100/, JSON.stringify(a.facts));
  assert.ok(!JSON.stringify(a.facts).includes('Тихон'), 'самих сообщений здесь нет');
  await ok(t.admin.patch(`/channels/accounts/${id}`, { data }));
  assert.equal((await view()).facts.find((f) => f.name === 'Сообщения мимо CRM'), undefined, 'номер вернули, замечание ушло');
  await says('Я вернулся');
  assert.equal((await dialogOf('Мария')).lastText, 'Я вернулся');
  await ok(t.admin.post(`/channels/accounts/${id}/check`));
});

test('странные символы: текст с \\u0000 и половинка эмодзи приходят, обычный текст не портится, а неразобранное видно в журнале', async () => {
  await says('Путь C:\\u0000 и \\u0041');
  assert.equal((await dialogOf('Мария')).lastText, 'Путь C:\\u0000 и \\u0041', 'косую черту перед u человек написал сам');
  // Настоящий нулевой символ и оборванный эмодзи: сообщение в пачке не одно, и остальные теряться не должны.
  const both = pack({ contacts: [MARIA], messages: [
    { id: 'wamid.nul1', from: MARIA.wa_id, from_user_id: MARIA.user_id, timestamp: now(), type: 'text', text: { body: 'Ноль\u0000внутри \ud83d' } },
    { id: 'wamid.nul2', from: MARIA.wa_id, from_user_id: MARIA.user_id, timestamp: now(), type: 'text', text: { body: 'Следом' } },
  ] });
  assert.equal(await meta.hook(t, 'whatsapp', both), 200);
  assert.equal(await meta.hook(t, 'whatsapp', both), 200);
  await calm(t);
  const texts = (await open((await dialogOf('Мария')).id)).messages.map((m) => m.text);
  assert.equal(texts.filter((x) => x.startsWith('Ноль')).length, 1, 'повтор пачки ничего не удвоил');
  assert.match(texts.find((x) => x.startsWith('Ноль'))!, /^Нольвнутри \ufffd$/);
  assert.equal(texts.at(-1), 'Следом');
  // Не JSON, но с верной подписью: Meta повторять это бесполезно, а след остаётся.
  printed.length = 0;
  const raw = '{"object":"whatsapp_business_account",';
  const r = await t.app.inject({ method: 'POST', url: '/api/whatsapp/hook', payload: raw, headers: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${createHmac('sha256', APP.secret).update(raw).digest('hex')}` } });
  assert.equal(r.statusCode, 200);
  assert.ok(printed.some((x) => x.includes('не разобрать')), printed.join('\n'));
  assert.ok(!printed.join('\n').includes(raw), 'само содержимое в журнал не попадает');
  const bad = await t.app.inject({ method: 'POST', url: '/api/whatsapp/hook', payload: raw, headers: { 'content-type': 'application/json', 'x-hub-signature-256': 'sha256=00' } });
  assert.equal(bad.statusCode, 401);
});

test('отключили и подключили тот же номер: клиент остаётся в своём диалоге, а закрытое подключение само не открывается', async () => {
  await ok(t.admin.patch(`/channels/accounts/${id}`, { roleIds: [w.sales] }));
  const d = await dialogOf('Мария');
  await ok(t.admin.del(`/channels/accounts/${id}`));
  const { gone, accounts } = await page();
  assert.deepEqual([gone.map((g) => [g.id, g.channel, g.name]), accounts.some((a) => a.id === id)], [[[id, 'whatsapp', 'Отдел продаж']], false]);
  assert.ok(!JSON.stringify(gone).includes(TOKEN));
  const again = (await ok(t.admin.post('/channels/accounts', { channel: 'whatsapp', name: 'Новое название', data, secrets }))).id;
  assert.equal(again, id, 'вернулась прежняя запись');
  assert.deepEqual([(await view()).name, (await view()).roleIds, (await page()).gone], ['Новое название', [w.sales], []]);
  assert.deepEqual(await ok(t.admin.post(`/channels/accounts/${id}/check`)), { ok: true, text: 'Работает' });
  await says('Снова я');
  assert.equal((await dialogOf('Мария')).id, d.id);
  assert.equal((await talks()).filter((x) => x.name === 'Мария').length, 1);
  assert.equal((await w.other.get(`/inbox/${d.id}`)).status, 404, 'переписка была только для продаж, такой и осталась');
  // Кнопка «Вернуть»: та же запись без ключей, вписать их просит сама страница.
  await ok(t.admin.del(`/channels/accounts/${id}`));
  for (const who of [w.seller, w.other]) assert.equal((await who.post(`/channels/accounts/${id}/restore`)).status, 403);
  await ok(t.admin.post(`/channels/accounts/${id}/restore`));
  assert.deepEqual([(await view()).status, (await view()).secrets], ['new', []]);
  await ok(t.admin.patch(`/channels/accounts/${id}`, { secrets, roleIds: [] }));
  await ok(t.admin.post(`/channels/accounts/${id}/check`));
  assert.equal((await view()).status, 'ok');
});

test('ключ не читается (другой secret.key): страница открывается, остальные каналы работают, новый ключ всё чинит', async () => {
  const own = await connectOne(t, 'own', 'Рядом');
  const d = await dialogOf('Мария');
  const [{ secret: good }] = await t.sql<{ secret: Buffer }[]>`select secret from channel_accounts where id = ${id}`;
  const broken = Buffer.from(good);
  broken[broken.length - 1] ^= 1;
  await t.sql`update channel_accounts set secret = ${broken} where id = ${id}`;
  const a = await view();
  assert.deepEqual([a.status, a.secrets], ['error', []]);
  assert.match(a.error!, /не прочитать.*Впишите ключи заново/);
  assert.equal((await view(own)).status, 'ok');
  // Сосед отправляет, а сообщение сломанному подключению получает понятный ответ, а не сбой сервера.
  assert.equal((await ok<{ ok: boolean }>(t.admin.post(`/channels/accounts/${id}/check`))).ok, false);
  const r = await w.seller.post(`/inbox/${d.id}/messages`, { text: 'Проверка' });
  await calm(t);
  assert.ok(r.status < 500);
  const last = (await open(d.id)).messages.at(-1)!;
  assert.ok(last.text !== 'Проверка' || last.status !== 'sent');
  assert.equal(await meta.hook(t, 'whatsapp', pack(message('Пока чинят'))), 401, 'подпись проверить нечем');
  assert.equal((await t.admin.post('/config/export')).status, 200, 'настройка выгружается');
  await ok(t.admin.patch(`/channels/accounts/${id}`, { secrets }));
  assert.deepEqual(await ok(t.admin.post(`/channels/accounts/${id}/check`)), { ok: true, text: 'Работает' });
  await says('Починили');
  assert.equal((await dialogOf('Мария')).lastText, 'Починили');
});

test('номер открыт одной команде, процесс ждёт ответа, а Meta назвала новый внутренний номер клиента: ответ находит заявку', async () => {
  await ok(t.admin.patch(`/channels/accounts/${id}`, { roleIds: [w.sales], robots: true }));
  const ZOYA = '12025550777';
  // Клиент пишет, и Meta знает только его телефон.
  assert.equal(await meta.hook(t, 'whatsapp', pack({ contacts: [{ wa_id: ZOYA, profile: { name: 'Зоя' } }], messages: [{ id: 'wamid.zoya1', from: ZOYA, timestamp: now(), type: 'text', text: { body: 'Хочу записаться' } }] })), 200);
  await calm(t);
  const d = await dialogOf('Зоя');
  const card = (await ok(t.admin.post(`/bases/${w.clients}/rows`, { data: { [w.F.name]: 'Зоя' } }))).row.id;
  await t.sql`update dialogs set row_id = ${card} where id = ${d.id}`;
  const p = await publish(t, { start: { kind: 'button', baseId: w.clients } as never, steps: [{ id: 'ask', kind: 'message', text: 'Завтра в десять удобно?', files: [], wait: true, reply: { id: 'a', name: 'Ответ', type: 'text' }, due: null } satisfies MessageStep] });
  const request = await start(t.admin, p, { rowId: card });
  await calm(t);
  const sent = posted().at(-1)!.body;
  assert.deepEqual([sent.to, sent.text?.body], [`+${ZOYA}`, 'Завтра в десять удобно?']);
  // Под новым номером она уже писала раньше, и там свой диалог с другой карточкой.
  await says('Сколько стоит?', { wa_id: '', user_id: `US.${ZOYA}`, profile: { name: 'Зоя Новая' } } as never);
  const second = await dialogOf('Зоя Новая');
  const [{ external_id: wamid }] = await t.sql<{ external_id: string }[]>`select external_id from client_messages where request_id = ${request}`;
  const delivered = pack({ statuses: [{ id: wamid, status: 'delivered', timestamp: now(), recipient_id: ZOYA, recipient_user_id: `US.${ZOYA}`, biz_opaque_callback_data: sent.biz_opaque_callback_data }] });
  assert.equal(await meta.hook(t, 'whatsapp', delivered), 200);
  assert.equal(await meta.hook(t, 'whatsapp', delivered), 200);
  await calm(t);
  assert.equal((await t.sql`select dialog_id from requests where id = ${request}`)[0].dialog_id, second.id);
  assert.equal((await open(second.id)).row?.id, card);
  assert.equal((await t.sql`select status from client_messages where external_id = ${wamid}`)[0].status, 'delivered');
  await says('Да, удобно', { wa_id: ZOYA, user_id: `US.${ZOYA}`, profile: { name: 'Зоя' } });
  await finished(t, request);
  assert.equal((await t.sql`select request_id from client_messages where text = 'Да, удобно'`)[0].request_id, request);
  assert.equal((await w.other.get(`/inbox/${second.id}`)).status, 404);
  await ok(t.admin.patch(`/channels/accounts/${id}`, { roleIds: [], robots: false }));
});
