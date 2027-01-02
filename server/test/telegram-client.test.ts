// Боты и клиенты: подключение, токен, аренда чтения, веб-хук, заявки и переписка через открытого бота, группы, шаг процесса.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { FormField, ProcessDef, Step } from '@crm/shared/process';
import type { ChannelView } from '@crm/shared/talk';
import type { GroupView, TelegramPage } from '@crm/shared/telegram';
import { config } from '../src/config.ts';
import { loadBot } from '../src/modules/telegram/bots.ts';
import { forgetClients } from '../src/modules/telegram/client.ts';
import { freshHook } from '../src/modules/telegram/hook.ts';
import { forgetHooks, telegramReadTick } from '../src/modules/telegram/updates.ts';
import { calm, connect, link, ok, Phone, publishDef, telegram, testApp, type Client, type FakeBot, type Telegram, type TestApp } from './telegram-kit.ts';
import { upload } from './talk-kit.ts';

let t: TestApp;
let tg: Telegram;
let staff: FakeBot;
let shop: FakeBot;
let staffId: string;
let shopId: string;
let anna: Client;
/** Всё, что сервер написал в свой журнал. */
const printed: string[] = [];
const { error } = console;
const url = config.publicUrl;
before(async () => {
  console.error = (...x: unknown[]) => void printed.push(x.map((y) => (y instanceof Error ? (y.stack ?? y.message) : String(y))).join(' '));
  config.publicUrl = 'https://crm.example.com';
  tg = await telegram();
  t = await testApp();
  staff = tg.bot(8001, 'team_bot');
  shop = tg.bot(8002, 'shop_bot');
  staffId = await connect(t, staff, { name: 'Бот команды' });
  shopId = await connect(t, shop, { name: 'Магазин', kind: 'client' });
  anna = await t.user({ roles: ['lead'], team: 'Команда 1', name: 'Анна' });
});
after(async () => {
  await t.close();
  await tg.close();
  config.publicUrl = url;
  console.error = error;
});

const wait = () => calm(t, tg);
const page = () => ok<TelegramPage>(t.admin.get('/telegram'));
const field = (id: string, name: string, type: FormField['type'], more: Partial<FormField> = {}): FormField => ({ id, name, type, ...more });
const task = (userId: string, more: Partial<Step> = {}): Step => ({ id: 'work', kind: 'task', who: { kind: 'user', userId }, action: 'звонит клиенту', form: [], due: null, late: 'remind', watchers: [], ...more }) as Step;
const item = (o: Record<string, unknown>) => ({ command: '', roleIds: [], processId: null, reportId: null, text: '', sums: false, ...o });
const LINK = { start: { kind: 'link' } } as Partial<ProcessDef>;
const requestsOf = (id: string) => t.sql`select * from requests where process_id = ${id} order by created_at`;

// ——— Подключение и токен ———

test('токен не попадает ни в ответы, ни в журнал, ни в ошибки', async () => {
  const wrong = '8003:AAwrong-token_xxxxxxxxxxxxxxxxxx';
  const no = await t.admin.post('/telegram/bots', { token: wrong, kind: 'staff' });
  assert.equal(no.status, 400);
  assert.match(no.body.error.message, /не узнаёт этот токен/);
  assert.equal((await t.admin.post('/telegram/bots', { token: 'не токен', kind: 'staff' })).status, 400);
  assert.equal((await t.admin.post('/telegram/bots', { token: staff.token, kind: 'staff' })).status, 409, 'один бот подключается один раз');
  assert.equal((await t.admin.patch(`/telegram/bots/${staffId}`, { token: shop.token })).status >= 400, true);
  assert.equal((await anna.get('/telegram')).status, 403);
  assert.equal((await anna.post('/telegram/bots', { token: wrong, kind: 'staff' })).status, 403);

  // Телеграм в описании ошибки повторил адрес с токеном, а соединение оборвалось.
  staff.refuse.push({ method: 'getMe', code: 400, description: `Bad Request: https://api.telegram.org/bot${staff.token}/getMe` }, { method: 'getMe', code: 0, description: '', hang: true });
  const answers = [await t.admin.post(`/telegram/bots/${staffId}/check`), await t.admin.post(`/telegram/bots/${staffId}/check`), await t.admin.post(`/telegram/bots/${staffId}/check`), await t.admin.get('/telegram'), await t.admin.post('/config/export')];
  assert.deepEqual(answers.slice(0, 3).map((x) => x.body.ok), [false, false, true]);
  const saved = await t.sql`select data::text as x from audit_log union all select error from telegram_bots union all select text from notifications union all select payload::text from telegram_jobs`;
  const all = JSON.stringify([no.body, answers, saved, printed]);
  for (const b of [staff.token, shop.token, wrong]) assert.ok(!all.includes(b) && !all.includes(b.split(':')[1]), 'токен виден');
  const [{ secret }] = await t.sql`select secret from telegram_bots where id = ${staffId}`;
  assert.ok(!Buffer.from(secret).toString('latin1').includes(staff.token.split(':')[1]));
});

test('чужой веб-хук забираем только по просьбе человека', async () => {
  const other = tg.bot(8005, 'busy_bot');
  other.hook = { url: 'https://old-service.example/hook', secret: '' };
  const no = await t.admin.post('/telegram/bots', { token: other.token, kind: 'client' });
  assert.equal(no.status, 409);
  assert.equal(no.body.error.code, 'taken');
  assert.match(no.body.error.message, /old-service\.example/);
  assert.ok(other.hook);
  const { id } = await ok(t.admin.post('/telegram/bots', { token: other.token, kind: 'client', take: true }));
  assert.equal(other.hook, null);
  await ok(t.admin.del(`/telegram/bots/${id}`));
  const [gone] = await t.sql`select secret, archived_at from telegram_bots where id = ${id}`;
  assert.equal(gone.secret, null);
  assert.ok(gone.archived_at);
});

test('одного бота читает один процесс сервера, а повтор номера ничего не удваивает', async () => {
  await wait();
  // Второй процесс сервера: своё соединение, та же база.
  await Promise.all(Array.from({ length: 5 }, () => telegramReadTick(t.sql)));
  assert.equal(staff.most, 1);
  const [{ lease }] = await t.sql`select lease from telegram_bots where id = ${staffId}`;
  assert.ok(lease);
  // Аренду забрали: прочитанное прежним хозяином не записывается, его дочитает новый.
  await t.sql`update telegram_bots set lease = gen_random_uuid(), lease_until = now() + interval '1 second' where id = ${staffId}`;
  const x = new Phone(staff, 555);
  const no = x.say('кто здесь');
  await new Promise((r) => setTimeout(r, 200));
  assert.equal((await t.sql`select 1 from telegram_updates where bot_id = ${staffId} and update_id = ${no}`).length, 0);
  await new Promise((r) => setTimeout(r, 1000));
  await wait();
  assert.equal(x.got.length, 1);
  // После недели тишины нумерация начинается с меньшего числа.
  staff.tick();
  await new Promise((r) => setTimeout(r, 100));
  staff.renumber(10);
  x.say('снова я');
  await wait();
  assert.equal(x.got.length, 2);
  const [u] = await t.sql`select body from telegram_updates where bot_id = ${staffId} and done_at is not null limit 1`;
  assert.equal(u.body, null, 'разобранная переписка не хранится');
});

test('веб-хук верит только секретному заголовку', async () => {
  assert.equal((await t.admin.patch(`/telegram/bots/${shopId}`, { mode: 'hook' })).status, 400, 'без https нельзя');
  config.secureCookies = true;
  try {
    await ok(t.admin.patch(`/telegram/bots/${shopId}`, { mode: 'hook' }));
  } finally {
    config.secureCookies = false;
  }
  assert.equal(shop.hook!.url, `https://crm.example.com/api/telegram/hook/${shopId}`);
  const set = shop.calls.find((c) => c.method === 'setWebhook')!;
  assert.match(set.params.secret_token, /^[\w-]{1,256}$/);
  const send = (id: string, secret: string | null, body: unknown) => t.app.inject({ method: 'POST', url: `/api/telegram/hook/${id}`, headers: secret === null ? {} : { 'x-telegram-bot-api-secret-token': secret }, payload: body as object });
  const update = (n: number) => ({ update_id: n, message: { message_id: n, date: 1, chat: { id: 600, type: 'private' }, from: { id: 600, first_name: 'Клиент' }, text: 'через хук' } });
  for (const [id, secret] of [[shopId, null], [shopId, 'x'.repeat(43)], [staffId, shop.hook!.secret], ['нет', shop.hook!.secret]] as const) assert.equal((await send(id, secret, update(1))).statusCode, 404);
  assert.equal((await send(shopId, shop.hook!.secret, { update_id: 'x' })).statusCode, 400);
  for (let i = 0; i < 2; i++) assert.equal((await send(shopId, shop.hook!.secret, update(77))).statusCode, 200);
  await wait();
  assert.equal((await t.sql`select 1 from client_messages where text = 'через хук'`).length, 1);
  await ok(t.admin.patch(`/telegram/bots/${shopId}`, { mode: 'poll' }));
  assert.equal(shop.hook, null);
  assert.equal((await send(shopId, set.params.secret_token, update(78))).statusCode, 404);
});

test('веб-хук, который поставила прежняя версия, обновляется сам. Оборвалась связь: бот слышит клиентов и дальше', async (c) => {
  const WAS = ['message', 'callback_query', 'my_chat_member'];
  const sets = () => shop.calls.filter((x) => x.method === 'setWebhook').length;
  const hash = async () => (await t.sql`select hook_hash from telegram_bots where id = ${shopId}`)[0].hook_hash as Buffer;
  const send = async (n: number) => (await t.app.inject({ method: 'POST', url: `/api/telegram/hook/${shopId}`, headers: { 'x-telegram-bot-api-secret-token': shop.hook!.secret }, payload: { update_id: n, message: { message_id: n, date: 1, chat: { id: 601, type: 'private' }, from: { id: 601, first_name: 'Клиент' }, text: `через хук ${n}` } } })).statusCode;
  /** Часовая уборка: она же сверяет веб-хуки. */
  let hours = 0;
  const hour = async (done: () => unknown) => {
    c.mock.timers.enable({ apis: ['Date'], now: Date.now() + ++hours * 3_700_000 });
    await telegramReadTick(t.sql);
    c.mock.timers.reset();
    for (const end = Date.now() + 5000; !(await done()); await new Promise((r) => setTimeout(r, 20))) assert.ok(Date.now() < end, 'веб-хук не сверили');
  };
  const asked = (n: number) => () => shop.calls.filter((x) => x.method === 'getWebhookInfo').length >= n;
  config.secureCookies = true;
  try {
    await ok(t.admin.patch(`/telegram/bots/${shopId}`, { mode: 'hook' }));
  } finally {
    config.secureCookies = false;
  }
  // Слово остаётся прежним и у нас, и у Телеграма: вернут прежнюю версию вместе с её базой, и бот услышит клиентов.
  shop.hook!.updates = WAS;
  forgetHooks();
  const [word, first] = [shop.hook!.secret, await hash()];
  assert.equal(await send(201), 200);
  for (const end = Date.now() + 5000; !shop.hook!.updates!.includes('edited_message'); await new Promise((r) => setTimeout(r, 20))) assert.ok(Date.now() < end, 'веб-хук не сверили');
  assert.deepEqual([shop.hook!.secret, first.equals(await hash())], [word, true]);
  // Уже новый: второй раз не трогаем. Прежний, но слова сейчас нет: ждём сообщения.
  for (const list of [shop.hook!.updates, WAS]) {
    shop.hook!.updates = list;
    const [n, infos] = [sets(), shop.calls.filter((x) => x.method === 'getWebhookInfo').length];
    await hour(asked(infos + 1));
    assert.equal(sets(), n);
  }

  // Запрос до Телеграма не дошёл: у него прежнее слово, значит, и у нас.
  const bot = async () => loadBot(t.sql, shopId);
  shop.hook!.updates = WAS;
  const before = await hash();
  shop.refuse.push({ method: 'setWebhook', code: 0, description: '', hang: true });
  await assert.rejects(freshHook(t.sql, await bot()));
  assert.ok(before.equals(await hash()));
  assert.equal(await send(202), 200);
  shop.refuse.push({ method: 'setWebhook', code: 429, description: 'Too Many Requests', parameters: { retry_after: 1 } });
  await assert.rejects(freshHook(t.sql, await bot()));
  assert.equal(await send(203), 200);

  // Дошёл, а ответ потерялся: слово у Телеграма уже новое.
  const real = globalThis.fetch;
  const lose = (also: string[] = []) => {
    let lost = false;
    globalThis.fetch = (async (x: string, o: RequestInit) => {
      const cut = new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } });
      if (lost && also.some((m) => String(x).endsWith(m))) throw cut;
      const r = await real(x, o);
      if (!String(x).endsWith('/setWebhook')) return r;
      lost = true;
      throw cut;
    }) as typeof fetch;
  };
  try {
    lose();
    await freshHook(t.sql, await bot());
    assert.equal(await send(204), 200);
    // Связь пропала совсем: что у Телеграма, неизвестно. Остаётся новое слово: не дошло оно, и через час список событий это покажет.
    shop.hook!.updates = WAS;
    lose(['/getWebhookInfo']);
    await assert.rejects(freshHook(t.sql, await bot()));
  } finally {
    globalThis.fetch = real;
  }
  assert.equal(await send(205), 200);

  // Два процесса сразу: слово меняет один.
  shop.hook!.updates = WAS;
  const same = await bot();
  const was = sets();
  await Promise.all([freshHook(t.sql, same), freshHook(t.sql, same)]);
  assert.equal(sets(), was + 1);
  assert.equal(await send(206), 200);
  // Базу восстановили из копии: слово в ней прежнее, у Телеграма новое. Об этом говорят его последняя ошибка и ждущие сообщения. Не ответил сам сервер: слово ни при чём.
  await t.sql`update telegram_bots set hook_hash = ${before} where id = ${shopId}`;
  assert.equal(await send(207), 404);
  let error = 'Connection timed out';
  globalThis.fetch = (async (x: string, o: RequestInit) => {
    const r = await real(x, o);
    return String(x).endsWith('/getWebhookInfo') ? Response.json({ ok: true, result: { ...(await r.json() as { result: object }).result, pending_update_count: 1, last_error_message: error } }) : r;
  }) as typeof fetch;
  try {
    const [n, infos] = [sets(), shop.calls.filter((x) => x.method === 'getWebhookInfo').length];
    await freshHook(t.sql, await bot());
    assert.deepEqual([sets() - n, shop.calls.filter((x) => x.method === 'getWebhookInfo').length - infos], [0, 1]);
    error = 'Wrong response from the webhook: 404 Not Found';
    await hour(async () => (await send(207)) === 200);
  } finally {
    globalThis.fetch = real;
  }
  // Бота забрал другой сервис: молча не отнимаем.
  shop.hook = { url: 'https://other.example/hook', secret: 'x', updates: WAS };
  await freshHook(t.sql, await bot());
  assert.equal(shop.hook.url, 'https://other.example/hook');
  await wait();
  assert.equal((await t.sql`select 1 from client_messages where text like 'через хук 20_'`).length, 7);
  await ok(t.admin.patch(`/telegram/bots/${shopId}`, { mode: 'poll' }));
});

// ——— Клиент ———

test('переписка: сообщение во «Входящих», ответ сотрудника в Телеграме, текст и файлы без повторов', async () => {
  const c = new Phone(shop, 700, { first_name: 'Пётр', language_code: 'ru' });
  c.say('/start');
  await wait();
  assert.match(c.last.text, /Напишите, чем помочь/);
  tg.files.set('photo-1', Buffer.from('картинка'));
  c.message({ caption: 'Вот чек', photo: [{ file_id: 'small', width: 90 }, { file_id: 'photo-1', width: 900 }] });
  await wait();
  const list = await ok(t.admin.get('/inbox?scope=all'));
  const d = (list.items ?? list.dialogs).find((x: { name: string }) => x.name === 'Пётр');
  assert.ok(d, JSON.stringify(list).slice(0, 400));
  const [m] = await t.sql`select m.*, (select count(*) from client_files f where f.message_id = m.id) as files from client_messages m where dialog_id = ${d.id}`;
  assert.deepEqual([m.text, m.files], ['Вот чек', 1]);

  // Чужой контакт телефоном этого человека не становится.
  c.message({ contact: { phone_number: '79990001122', user_id: 1 } });
  await wait();
  assert.equal((await t.sql`select phone from contacts where address = '700'`)[0].phone, null);
  c.message({ contact: { phone_number: '79990001133', user_id: 700 } });
  await wait();
  assert.equal((await t.sql`select phone from contacts where address = '700'`)[0].phone, '79990001133');

  const [file] = await t.sql`select file_id from client_files where message_id = ${m.id}`;
  // Телеграм попросил подождать между текстом и файлом: после паузы уходит только файл.
  shop.refuse.push({ method: 'sendPhoto', code: 429, description: 'Too Many Requests', parameters: { retry_after: 1 } });
  await ok(t.admin.post(`/inbox/${d.id}/messages`, { text: 'Спасибо, приняли', files: [file.file_id], replyTo: m.id }));
  await wait();
  await new Promise((r) => setTimeout(r, 1200));
  await wait();
  const texts = c.got.filter((x) => x.params.text === 'Спасибо, приняли');
  assert.equal(texts.length, 1);
  assert.equal(texts[0].params.reply_parameters.message_id, Number(m.external_id));
  assert.equal(shop.calls.filter((x) => x.method === 'sendPhoto').length, 2);
  const [out] = await t.sql`select * from client_messages where dialog_id = ${d.id} and not incoming`;
  assert.equal(out.status, 'sent');

  shop.refuse.push({ method: 'sendMessage', code: 403, description: 'Forbidden: bot was blocked by the user' });
  await ok(t.admin.post(`/inbox/${d.id}/messages`, { text: 'Ещё здесь?' }));
  await wait();
  const [failed] = await t.sql`select status, error from client_messages where dialog_id = ${d.id} and text = 'Ещё здесь?'`;
  assert.equal(failed.status, 'failed');
  assert.match(failed.error, /остановил бота/);
});

test('записанное голосовое уходит голосовым, а то, что так не берут, файлом', async () => {
  const c = new Phone(shop, 701, { first_name: 'Зоя' });
  c.say('Можно голосом?');
  await wait();
  const [d] = await t.sql`select dialog_id as id from contacts where address = '701'`;
  assert.deepEqual((await ok<ChannelView[]>(t.admin.get('/inbox/channels'))).find((x) => x.id === 'telegram')?.voice, ['audio/ogg', 'audio/mp4']);
  const sent = async (mime: string): Promise<string[]> => {
    const from = shop.calls.length;
    await ok(t.admin.post(`/inbox/${d.id}/messages`, { files: [await upload(t, t.admin, 'Голосовое.ogg', mime)] }));
    await wait();
    return shop.calls.slice(from).map((x) => x.method).filter((x) => x.startsWith('send') && x !== 'sendChatAction');
  };
  assert.deepEqual(await sent('audio/ogg'), ['sendVoice']);
  assert.deepEqual(await sent('audio/mp4'), ['sendVoice']);
  assert.deepEqual(await sent('audio/wav'), ['sendDocument']);
  // У человека голосовые закрыты: https://core.telegram.org/bots/api#sendvoice отвечает отказом, запись доходит файлом.
  shop.refuse.push({ method: 'sendVoice', code: 400, description: 'Bad Request: VOICE_MESSAGES_FORBIDDEN' });
  assert.deepEqual(await sent('audio/ogg'), ['sendVoice', 'sendDocument']);
  assert.equal((await t.sql`select 1 from client_messages where dialog_id = ${d.id} and status = 'failed'`).length, 0);
});

test('заявка закончилась сразу: бот говорит, чем, а не «Заявка отправлена»', async () => {
  const full = await publishDef(t, [{ id: 'e', kind: 'end', label: 'Мест нет. Вы в листе ожидания', outcome: 'ok', show: true } as Step], { ...LINK, form: [field('name', 'Имя', 'text', { required: true })] });
  await ok(t.admin.patch(`/telegram/bots/${shopId}`, { menu: [item({ kind: 'start', name: 'Записаться', command: 'join', processId: full })] }));
  const c = new Phone(shop, 790, { first_name: 'Олег' });
  c.say('/join');
  await wait();
  c.say('Олег');
  await wait();
  c.press('Отправить', c.last);
  await wait();
  const said = c.got.map((x) => String(x.params.text));
  assert.deepEqual([said.includes('Мест нет. Вы в листе ожидания'), said.includes('Заявка отправлена.')], [true, false], said.join(' | '));
});

test('клиент запускает только процесс по ссылке и получает текст, заданный в процессе', async () => {
  const inner = await publishDef(t, [task(anna.id)]);
  const say: Step = { id: 'say', kind: 'message', text: 'Заявку приняли, {{data.name}}. Ответим до вечера', files: [], wait: false, reply: null, due: null } as unknown as Step;
  const open = await publishDef(t, [say, task(anna.id, { action: 'проверяет внутренний расчёт' })], { ...LINK, form: [field('name', 'Имя', 'text', { required: true, personal: true }), field('file', 'Фото', 'file')] });
  const no = await t.admin.patch(`/telegram/bots/${shopId}`, { menu: [item({ kind: 'start', name: 'Внутренний', processId: inner })] });
  assert.equal(no.status, 400);
  assert.match(no.body.error.message, /начинается по ссылке/);
  assert.equal((await t.admin.patch(`/telegram/bots/${shopId}`, { menu: [item({ kind: 'tasks', name: 'Задачи' })] })).status, 400);
  await ok(t.admin.patch(`/telegram/bots/${shopId}`, { menu: [item({ kind: 'start', name: 'Оставить заявку', command: 'order', processId: open }), item({ kind: 'text', name: 'Адрес', text: 'Улица Садовая, 1' })], greeting: 'Здравствуйте! Это магазин.' }));

  const c = new Phone(shop, 701, { first_name: 'Мария' });
  // Подделанные кнопки и команды сотрудников клиенту ничего не дают.
  const [{ id: taskId }] = await t.sql`select id from tasks limit 1`.then((x) => (x.length ? x : [{ id: '00000000-0000-4000-8000-000000000000' }]));
  for (const data of [`t:y:${taskId}`, `s:${inner}`, 'f:x:1:send', 'мусор']) c.data(data);
  c.say('/start');
  await wait();
  assert.equal(c.last.text, 'Здравствуйте! Это магазин.');
  assert.equal((await requestsOf(inner)).length, 0);
  c.say('Адрес');
  await wait();
  assert.equal(c.last.text, 'Улица Садовая, 1');
  c.say('/order');
  await wait();
  assert.match(c.last.text, /Оставить заявку\n\nВопрос 1 из 2\. Имя/);
  c.say('Мария Петрова');
  await wait();
  c.press('Пропустить');
  await wait();
  assert.match(c.last.text, /Имя: заполнено/);
  const send = c.last;
  c.press('Отправить', send);
  c.press('Отправить', send);
  await wait();
  const [r, ...more] = await requestsOf(open);
  assert.equal(more.length, 0);
  assert.equal(r.starter_id, null);
  assert.equal(r.data.name, 'Мария Петрова');
  const said = c.got.map((x) => String(x.params.text));
  assert.ok(said.includes('Заявка отправлена.'));
  assert.ok(said.includes('Заявку приняли, Мария Петрова. Ответим до вечера'));
  assert.ok(!said.some((x) => /внутренний|Анна|№/.test(x)), 'клиенту видно лишнее');
  // Клиент написал ещё раз: сообщение попало к этой же заявке.
  c.say('А когда привезут?');
  await wait();
  assert.equal((await t.sql`select request_id from client_messages where text = 'А когда привезут?'`)[0].request_id, r.id);

  // Ссылку закрыли: форму из меню больше не открыть.
  await t.sql`update process_links set active = false where process_id = ${open}`;
  c.say('/order');
  await wait();
  assert.match(c.last.text, /сейчас закрыта/);
  await t.sql`update process_links set active = true where process_id = ${open}`;
});

test('частота: лишние сообщения и заявки от одного человека не принимаются', async () => {
  const [{ id: open }] = await t.sql`select process_id as id from process_links where active order by process_id desc limit 1`;
  const c = new Phone(shop, 702);
  for (let i = 0; i < 6; i++) {
    forgetClients();
    c.say('/order');
    await wait();
    c.say(`Клиент ${i}`);
    await wait();
    c.press('Пропустить');
    await wait();
    c.press('Отправить');
    await wait();
  }
  assert.equal((await requestsOf(open)).filter((r) => String(r.data.name).startsWith('Клиент ')).length, 5);
  assert.match(c.last.text, /Заявок слишком много/);
  c.say('/cancel');
  await wait();
  forgetClients();
  const n = c.got.length;
  for (let i = 0; i < 40; i++) c.say(`поток ${i}`);
  await wait();
  assert.equal((await t.sql`select 1 from client_messages where text like 'поток %'`).length, 30);
  assert.equal(c.got.length, n + 1, 'предупреждаем один раз');
  forgetClients();
});

// ——— Группы ———

const CHAT = -100500;
const member = (id: number, status: string, from = { id: 999, first_name: 'Кто-то' }) => staff.put({ my_chat_member: { chat: { id, type: 'group', title: 'Отдел продаж' }, from, new_chat_member: { status } } });
test('группа: чат появился сам, пишет только о назначенном, без сумм и имён', async () => {
  const processId = await publishDef(t, [task(anna.id), task(anna.id, { id: 'second', action: 'пакует заказ' })], { form: [field('sum', 'Сумма', 'money', { currency: 'RUB' }), field('who', 'Клиент', 'text')], title: '{{data.who}}' });
  const other = await publishDef(t, [task(anna.id)]);
  const start = async (id: string, data = {}) => {
    const r = await ok(t.admin.post(`/processes/${id}/start`, { data }));
    await wait();
    return r;
  };
  const a = await link(t, tg, anna, staff, 801);
  member(CHAT, 'member');
  member(CHAT, 'administrator');
  shop.put({ my_chat_member: { chat: { id: -7, type: 'group', title: 'Чужая' }, from: { id: 1, first_name: 'x' }, new_chat_member: { status: 'member' } } });
  await wait();
  const [g, ...rest] = (await page()).groups;
  assert.equal(rest.length, 0, 'клиентского бота в группы не берём');
  assert.deepEqual([g.name, g.chat, g.addedBy, g.rules], ['Отдел продаж', 'Отдел продаж', { name: 'Кто-то', known: false }, []]);
  await start(processId);
  assert.equal(staff.sent(CHAT).length, 0, 'пока ничего не назначено, бот молчит');

  await ok(t.admin.patch(`/telegram/groups/${g.id}`, { rules: [{ processId, stepIds: ['second'], events: ['started', 'step'] }] }));
  const r = await start(processId, { sum: 500000, who: 'Пётр Иванов' });
  await start(other);
  const texts = () => staff.sent(CHAT).map((c) => String(c.params.text));
  const [{ name }] = await t.sql`select name from processes where id = ${processId}`;
  assert.deepEqual(texts(), [`Новая заявка № ${r.no}, «${name}»`]);
  a.press('Готово', a.got.findLast((c) => c.params.text.includes(`№ ${r.no}`))!.params);
  await wait();
  assert.equal(texts().at(-1), `Заявка № ${r.no}, «${name}»: пришла на шаг «пакует заказ»`);
  assert.doesNotMatch(texts().join(), /Иванов|5\s?000/);
  // Кнопок решений в группе нет никогда.
  assert.ok(staff.sent(CHAT).every((c) => (c.params.reply_markup?.inline_keyboard ?? []).flat().every((b: { url?: string }) => b.url)));

  // Группа стала супергруппой, а потом бота убрали.
  staff.refuse.push({ method: 'sendMessage', chat: CHAT, code: 400, description: 'Bad Request: group chat was upgraded to a supergroup chat', parameters: { migrate_to_chat_id: -200700 } });
  await start(processId);
  await wait();
  assert.equal(staff.sent(-200700).length, 1);
  member(-200700, 'left');
  await wait();
  assert.equal((await page()).groups[0].gone, true);
  const n = staff.sent().length;
  await start(processId);
  assert.equal(staff.sent().filter((c) => Number(c.params.chat_id) < 0).length, staff.calls.filter((c, i) => i < staff.calls.length && c.method === 'sendMessage' && Number(c.params.chat_id) < 0).length);
  assert.ok(staff.sent().length >= n);
  assert.equal(staff.sent(-200700).length, 1);
});

test('шаг «Написать в Телеграм»: сотруднику и группе без значений, клиенту как написано, закрытое закрыто', async () => {
  member(-300, 'member');
  await wait();
  const g = (await page()).groups.find((x: GroupView) => !x.gone && x.chat)!;
  const send = (id: string, inputs: object): Step => ({ id, kind: 'action', action: 'telegram.send', inputs: { text: { value: 'Заявка № {{req.no}}: {{data.name}}, {{data.sum}}, {{data.pass}}' }, ...inputs } }) as unknown as Step;
  const form = [field('name', 'Имя', 'text'), field('sum', 'Сумма', 'money', { currency: 'RUB' }), field('pass', 'Паспорт', 'text', { personal: true })];
  const steps = [send('u', { to: { value: 'user' }, userId: { value: anna.id } }), send('g', { to: { value: 'group' }, groupId: { value: g.id } }), send('c', { to: { value: 'client' } }), task(anna.id)];
  const processId = await publishDef(t, steps, { form });
  const run = async (dialogId: string | null) => {
    const r = await ok(t.admin.post(`/processes/${processId}/start`, { data: { name: 'Ольга', sum: 100000, pass: '4509 123456' } }));
    void dialogId;
    await wait();
    return r;
  };
  const r = await run(null);
  const said = (chat: number) => staff.sent(chat).map((c) => String(c.params.text)).findLast((x) => x.startsWith('Заявка № ') && x.includes(':'));
  assert.equal(said(801), `Заявка № ${r.no}: •••, •••, •••`);
  assert.equal(said(-300), `Заявка № ${r.no}: •••, •••, •••`);
  const [{ steps: out }] = await t.sql`select steps from requests where id = ${r.requestId}`;
  assert.deepEqual([out.u.sent, out.g.sent, out.c.sent], [true, true, false], 'у заявки нет клиента в Телеграме');

  await ok(t.admin.put('/telegram/settings', { must: [], details: [processId] }));
  const second = await run(null);
  assert.match(said(-300)!, new RegExp(`^Заявка № ${second.no}: Ольга, 1[\\s\\u00a0]?000.*, •••$`));
  await ok(t.admin.put('/telegram/settings', { must: [], details: [] }));

  // Группу, в которую пишет процесс, удалить нельзя.
  assert.equal((await t.admin.del(`/telegram/groups/${g.id}`)).status, 409);
  assert.equal((await t.admin.del(`/telegram/bots/${staffId}`)).status, 409);
});
