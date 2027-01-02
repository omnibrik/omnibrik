// Instagram, приём: пропущенные «Запросы», звонки без признака, старая переписка при входе и повторы после нового входа.
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import type { PulledChat, PullPlace } from '@crm/shared/messengers';
import type { ClientMessage, DialogDetail } from '@crm/shared/talk';
import { BRIDGE_SAYS, ig } from '../src/modules/messengers/nets/ig.ts';
import { forgetIdle } from '../src/modules/messengers/people.ts';
import { marking, pulling, watchRequests } from '../src/modules/messengers/requests.ts';
import { watchCalls, watchRooms } from '../src/modules/messengers/take.ts';
import { ok, settle, world, type World } from './channels-kit.ts';
import { connectInsta, enterInsta, FakeInsta } from './messengers-ig-kit.ts';
import { numberView, roomOf, until } from './messengers-kit.ts';

const b = new FakeInsta();
const OWN = b.own;
let w: World;
let shop = '';
const loud = { error: console.error, log: console.log, warn: console.warn };
before(async () => {
  for (const k of ['error', 'log', 'warn'] as const) console[k] = () => {};
  Object.assign(marking, { wait: 800, fresh: 0, every: 600_000 });
  Object.assign(pulling, { wait: 1500, known: 300, every: 0, daily: 1000 });
  b.install();
  // Пятнадцать старых чатов мост отдаёт сам, сразу после входа.
  for (let i = 0; i < 17; i++) b.seed(String(8000 + i), { name: `Давний ${i}`, nick: `old_${i}` }, [...Array.from({ length: 7 }, (_, k) => `Старое ${i}-${k}`), { chat: String(8000 + i), file: { name: 'x.jpg', mime: 'image/jpeg', data: Buffer.from(`старый снимок ${i}`) } }] as never, { ago: (40 - i) * 86_400_000 });
  await b.start();
  w = await world();
  await settle(w.t);
  shop = await connectInsta(w.t, b, 'Магазин');
});
after(async () => {
  Object.assign(console, loud);
  await w?.t.close();
  await b.remove();
});
beforeEach(async () => {
  // Миллисекундой раньше: первая отметка проверки бывает и в ту же миллисекунду, а сверенным считается всё до этого времени включительно.
  await w.t.sql`update messenger_accounts set requests = (requests - array['lost', 'came', 'toldAt']) || ${w.t.sql.json({ seen: new Date(Date.now() - 1).toISOString() })}`;
  await w.t.sql`delete from notifications`;
  forget();
});

const talk = async (chat: string) => (await w.t.sql`select id, dialog_id, name, label from contacts where channel = ${ig.channel} and address = ${chat}`)[0];
const detail = async (chat: string): Promise<DialogDetail> => ok(w.t.admin.get(`/inbox/${(await talk(chat)).dialog_id}`));
const list = async (chat: string): Promise<ClientMessage[]> => (await detail(chat)).messages;
const words = async (chat: string) => (await list(chat)).map((m) => m.text);
const calls = async (chat: string) => (await list(chat)).filter((m) => m.kind === 'call').map((m) => m.call!);
/** О самих сообщениях сотруднику говорит общее уведомление: здесь только то, что сказал этот модуль. */
const bells = async (who = w.seller) => [...await w.t.sql<{ text: string; link: string }[]>`select text, link from notifications where user_id = ${who.id} and text ~ 'Запросы|подписи звонков' order by created_at`];
/** Переписки на стороне Instagram, которые остались от прежних проверок. */
const forget = () => { for (const chat of b.chats.keys()) if (/^60/.test(chat)) b.chats.delete(chat); };
const missed = async () => (await numberView(w.t, shop)).missed;
/** Срок отметок вышел, и сверка прошла. */
const check = async () => { await sleep(marking.wait + 300); await watchRequests(w.t.sql, ig); await settle(w.t); };

// ——— Старая переписка ———

test('первый вход: пятнадцать старых чатов не оставили следа, а кто в них был, через десять минут CRM не помнит', async () => {
  const { sql } = w.t;
  await until(w.t, async () => [...b.chats.values()].filter((c) => c.list.some((m) => m.given)).length === 15);
  await settle(w.t);
  assert.deepEqual((await sql`select (select count(*)::int from contacts) as c, (select count(*)::int from dialogs) as d, (select count(*)::int from client_messages) as m, (select count(*)::int from files) as f`)[0], { c: 0, d: 0, m: 0, f: 0 });
  await sql`update messenger_people set seen_at = now() - interval '11 minutes'`;
  await forgetIdle(sql, ig, b.door, new Set());
  for (const x of ['Давний', 'old_', 'Старое']) {
    for (const { name } of await sql<{ name: string }[]>`select table_name as name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`) assert.equal((await sql`select 1 from ${sql(name)} x where strpos(x::text, ${x}) > 0 limit 1`).length, 0, `${x} осталось в ${name}`);
  }
  // Чат появился давно, а сообщений в нём нет: это не потерянное первое сообщение.
  await sql`update messenger_rooms set created_at = now() - interval '1 hour'`;
  await watchRooms(sql, ig);
  assert.equal((await sql`select 1 from contacts`).length, 0);
  assert.ok((await sql`select take_from from messenger_accounts where account_id = ${shop}`)[0].take_from);
});

test('человек из старого чата написал сегодня: записано только новое, и имя у него есть', async () => {
  await b.says(OWN, { chat: '8016', text: 'Здравствуйте, это снова я' });
  assert.deepEqual([(await talk('8016')).name, (await talk('8016')).label], ['Давний 16', '@old_16']);
  assert.deepEqual(await words('8016'), ['Здравствуйте, это снова я']);
  // Человека из старого чата убрали в «Личное» по @имени, когда карточки его уже не было.
  await ok(w.t.admin.post(`/messengers/${shop}/personal`, { nicks: ['old_15'] }));
  await b.says(OWN, { chat: '8015', text: 'Мама, это я' });
  await settle(w.t);
  assert.equal(await talk('8015'), undefined);
});

test('вошли заново через два часа: ничего не потеряно и не удвоено, ни у клиента, ни у нас', async () => {
  const { sql } = w.t;
  const H = 3_600_000;
  const at = (h: number) => Date.now() - h * H;
  await sql`update messenger_accounts set take_from = now() - interval '9 hours' where account_id = ${shop}`;
  await b.says(OWN, { chat: '5001', name: 'Анна', nick: 'anna', text: 'Первое', ts: at(5) });
  await b.says(OWN, { chat: '5001', text: 'Второе', ts: at(4.9) });
  await b.says(OWN, { chat: '5001', file: { name: '1.jpg', mime: 'image/jpeg', data: Buffer.from('снимок') }, ts: at(4.8) });
  await b.says(OWN, { chat: '5001', me: true, text: 'С телефона', ts: at(4.7) });
  // Потеряно раньше: звонок лёг сразу, и текст перед ним мост отрезал.
  await b.request(OWN, { chat: '5001', text: 'Потерянное', ts: at(4.6) }, { late: true });
  b.chats.get('5001')!.request = false;
  await b.call(OWN, '5001');
  const d = await detail('5001');
  const mine = await ok<{ id: string }>(w.t.admin.post(`/inbox/${d.id}/messages`, { text: 'Из CRM' }));
  await until(w.t, async () => (await list('5001')).find((m) => m.id === mine.id)?.status === 'sent');
  // На стороне Instagram оно на семь десятых секунды позже, чем у нас, и мост отдаст его вместе с остальным.
  const [sent] = await sql<{ at: Date }[]>`select at from messenger_events where message_id = ${mine.id}`;
  const c = b.chats.get('5001')!;
  c.list.push({ news: { chat: '5001', me: true, text: 'Из CRM', ts: sent.at.getTime() + 700 }, given: true });
  const before = await words('5001');
  assert.deepEqual(before, ['Первое', 'Второе', '', 'С телефона', '', 'Из CRM']);

  await ok(w.t.admin.post(`/messengers/${shop}/logout`, {}));
  // Пока аккаунта здесь не было: клиент исправил прежнее сообщение и написал новое, ему ответили с телефона, написал и новый человек.
  c.list.find((m) => m.news.text === 'Второе')!.news.text = 'Второе, исправлено';
  for (const m of c.list) delete m.lost;
  c.list.push({ news: { chat: '5001', text: 'Вы где?', ts: Date.now() }, given: false }, { news: { chat: '5001', me: true, text: 'Здесь', ts: Date.now() + 1 }, given: false });
  b.seed('5002', { name: 'Пётр', nick: 'petr' }, [{ chat: '5002', text: 'Добрый день', ts: Date.now() }]);
  await sleep(20);
  // Мост берёт до шести сообщений из чата, здесь их больше: проверяем то, что он отдал.
  const n = await enterInsta(w.t, b, shop);
  assert.equal(n.login!.step, 'done');
  await until(w.t, async () => (await talk('5002')) && (await words('5001')).includes('Здесь'));
  await settle(w.t);
  const now = await words('5001');
  assert.equal(now.filter((x) => x === 'Из CRM').length, 1, 'своё не удвоилось');
  assert.equal(now.filter((x) => x === 'С телефона').length, 1);
  assert.deepEqual(now.slice(-2), ['Вы где?', 'Здесь']);
  assert.equal((await calls('5001')).length, 1, 'звонок тоже один');
  assert.deepEqual(await words('5002'), ['Добрый день']);
  assert.equal(await talk('8014'), undefined, 'давнее не появилось и теперь');
  // Мост знает прежние сообщения под новыми номерами: исправить и удалить своё по-прежнему можно.
  await ok(w.t.admin.patch(`/inbox/messages/${mine.id}`, { text: 'Из CRM, точнее' }));
  await until(w.t, async () => { const m = (await list('5001')).find((x) => x.id === mine.id)!; return m.text === 'Из CRM, точнее' && !m.act; });
  const edit = b.got.at(-1)!;
  assert.match(edit.content['m.relates_to'].event_id, /^\$/, 'под новым номером');
});

test('повторы узнаются по времени, а не по тексту: исправленное и пережатое не удваивается, потерянное возвращается на своё место', async () => {
  const { sql } = w.t;
  const T = Date.now() - 7_200_000;
  const jpg = (x: string) => ({ name: 'p.jpg', mime: 'image/jpeg', data: Buffer.from(x) });
  await b.says(OWN, { chat: '5003', name: 'Ольга', nick: 'olga', text: 'Старый текст', ts: T });
  await b.says(OWN, { chat: '5003', file: jpg('снимок'), ts: T + 1000 });
  await b.says(OWN, { chat: '5003', text: 'да', ts: T + 3000 });
  await b.says(OWN, { chat: '5003', text: 'да', ts: T + 4000 });
  await ok(w.t.admin.post(`/messengers/${shop}/logout`, {}));
  const c = b.chats.get('5003')!;
  c.list[0].news.text = 'Новый текст';
  c.list[1].news.file = jpg('снимок, но пережатый');
  c.list.splice(2, 0, { news: { chat: '5003', text: 'Не дошло тогда', ts: T + 2000 }, given: false });
  await enterInsta(w.t, b, shop);
  await until(w.t, async () => (await words('5003')).includes('Не дошло тогда'));
  await settle(w.t);
  assert.deepEqual(await words('5003'), ['Новый текст', '', 'Не дошло тогда', 'да', 'да']);
  assert.ok((await list('5003'))[0].editedAt);
  // И третий вход ничего не добавляет.
  await ok(w.t.admin.post(`/messengers/${shop}/logout`, {}));
  await enterInsta(w.t, b, shop);
  await until(w.t, async () => c.list.every((m) => m.given));
  await settle(w.t);
  assert.equal((await words('5003')).length, 5);
  // Вместе с этим чатом мост заново отдаёт и остальные: их файлы ложатся в хранилище и тут же стираются.
  await until(w.t, async () => (await sql`select count(*)::int as n from files f where not exists (select 1 from client_files x where x.file_id = f.id)`)[0].n === 0);
});

test('тот же аккаунт подключили заново отдельным подключением: «Берём с…» прежнее, и старое не появилось', async () => {
  const { sql } = w.t;
  const [was] = await sql`select take_from from messenger_accounts where account_id = ${shop}`;
  await ok(w.t.admin.del(`/channels/accounts/${shop}`));
  const before = (await sql`select count(*)::int as n from client_messages`)[0].n;
  shop = await connectInsta(w.t, b, 'Магазин заново');
  await until(w.t, async () => [...b.chats.values()].filter((c) => c.list.some((m) => m.given)).length >= 14);
  await settle(w.t);
  assert.equal((await sql`select take_from from messenger_accounts where account_id = ${shop}`)[0].take_from.getTime(), was.take_from.getTime());
  assert.equal((await sql`select count(*)::int as n from client_messages`)[0].n, before);
  b.chats.clear();
});

// ——— «Запросы» ———

test('новый человек написал, а мост принёс соседний старый запрос: диалогов нет, сотруднику сказано один раз', async () => {
  b.seed('6000', { name: 'Старый запрос', nick: 'old_ask' }, ['Давно писал'], { request: true });
  await b.request(OWN, { chat: '6001', name: 'Вера', nick: 'vera', text: 'Есть в наличии?' }, { late: true });
  assert.equal(await missed(), null, 'минуту ждём');
  await check();
  assert.deepEqual([await talk('6000'), await talk('6001')], [undefined, undefined]);
  assert.ok(await missed());
  const told = await bells();
  assert.deepEqual([told.length, told[0].link], [1, '/inbox']);
  assert.match(told[0].text, /^«Магазин заново»: похоже, в Instagram написал новый человек, но сообщение не пришло\. Откройте «Запросы» на телефоне, где открыт этот аккаунт$/);
  assert.equal((await ok<PullPlace[]>(w.seller.get('/messengers/pull')))[0].missed, await missed());
  assert.doesNotMatch(JSON.stringify((await w.t.sql`select requests from messenger_accounts`)), /vera|Вера|6001/i, 'чьё сообщение, не пишем');
  // Потеря не закрыта и час, и сутки: строка при этом не переписывается и страницы у людей не обновляются. Изредка её трогает рассказ моста о связи, поэтому пробуем трижды.
  const version = async () => (await w.t.sql`select xmin::text as x from messenger_accounts where account_id = ${shop}`)[0].x;
  const calm: boolean[] = [];
  for (let i = 0; i < 3; i++) { const was = await version(); await watchRequests(w.t.sql, ig); calm.push(was === await version()); }
  assert.ok(calm.includes(true));
  // «Забрать переписку» находит его, и сигнал снимается сам.
  const r = await ok<PulledChat>(w.seller.post(`/messengers/${shop}/pull`, { nick: '@vera' }));
  assert.equal(r.dialogId, (await talk('6001')).dialog_id);
  await watchRequests(w.t.sql, ig);
  assert.equal(await missed(), null);
  assert.deepEqual(await words('6001'), ['Есть в наличии?']);
});

test('пустой список запросов тоже отметка, дошедшее сообщение тревоги не даёт, пять отметок дают одно уведомление', async () => {
  const was = [...b.chats];
  b.chats.clear();
  await b.request(OWN, { chat: '6010', name: 'Икс', nick: 'iks', text: 'Раз' }, { late: true });
  assert.equal(b.log.at(-1)!.message, 'No message requests found');
  for (const [k, c] of was) b.chats.set(k, c);
  await check();
  assert.equal((await bells()).length, 1);
  await ok(w.seller.post(`/messengers/${shop}/checked`, {}));
  await w.t.sql`delete from notifications`;
  await b.request(OWN, { chat: '6011', name: 'Игрек', nick: 'igrek', text: 'Дошло сразу' });
  await check();
  assert.deepEqual([await missed(), (await bells()).length], [null, 0]);
  await w.t.sql`update messenger_accounts set requests = requests - 'toldAt'`;
  for (let i = 0; i < 5; i++) { await b.request(OWN, { chat: `602${i}`, name: 'Ещё', nick: `more_${i}`, text: 'Тут?' }, { late: true }); forget(); await sleep(30); }
  await check();
  assert.equal((await bells()).length, 1);
  assert.equal((await w.t.sql`select jsonb_array_length(requests -> 'lost') as n from messenger_accounts where account_id = ${shop}`)[0].n, 5);
});

test('две отметки подряд и одно сообщение: об одном предупреждаем', async () => {
  await b.request(OWN, { chat: '6030', name: 'Дошёл', nick: 'came', text: 'Я тут' });
  await sleep(50);
  await b.request(OWN, { chat: '6031', name: 'Потерялся', nick: 'gone', text: 'И я' }, { late: true });
  await check();
  assert.equal((await w.t.sql`select jsonb_array_length(requests -> 'lost') as n from messenger_accounts where account_id = ${shop}`)[0].n, 1);
  assert.equal((await bells()).length, 1);
});

test('сообщение пришло позже, вместе со звонком: диалог один, порядок верный, сигнал снят. Звонок сам сигнала не снимает', async () => {
  b.seed('6000', { name: 'Старый запрос' }, ['Давно писал'], { request: true });
  await b.request(OWN, { chat: '6040', name: 'Глеб', nick: 'gleb', text: 'Перезвоните' }, { late: true });
  await check();
  assert.ok(await missed());
  await b.call(OWN, '6040');
  await watchRequests(w.t.sql, ig);
  assert.equal(await missed(), null);
  const got = await list('6040');
  assert.deepEqual(got.map((m) => [m.kind, m.text]), [['text', 'Перезвоните'], ['call', '']]);
  // Чат уже знаком: текст потерян навсегда, следом звонок.
  await w.t.sql`update messenger_accounts set requests = requests - 'toldAt'`;
  b.chats.get('6040')!.request = true;
  await b.request(OWN, { chat: '6040', text: 'Второе' }, { late: true });
  await b.call(OWN, '6040');
  await check();
  assert.ok(await missed(), 'звонком не закрывается');
  assert.ok(!(await words('6040')).includes('Второе'));
});

test('в «Запросы» написали в группу или тот, кого не берём: искать нечего, тихо', async () => {
  await ok(w.t.admin.post(`/messengers/${shop}/personal`, { nicks: ['mama'] }));
  await b.request(OWN, { chat: '7100', group: 'Чужая группа', name: 'Группа', text: 'Всем привет' });
  await b.request(OWN, { chat: '6050', name: 'Мама', nick: 'mama', text: 'Позвони' });
  await check();
  assert.deepEqual([await missed(), (await bells()).length, await talk('6050'), await talk('7100')], [null, 0, undefined, undefined]);
});

test('аккаунтов несколько: в каком из них, не говорим. Вход в новый тревоги не даёт', async () => {
  const first = { own: b.own, username: b.username, self: b.self };
  Object.assign(b, { own: '17841400000000009', username: 'second', self: { name: 'Второй', username: 'second' } });
  const two = await connectInsta(w.t, b, 'Второй');
  Object.assign(b, first);
  await w.t.sql`delete from notifications`;
  b.seed('6000', { name: 'Старый запрос' }, ['Давно писал'], { request: true });
  await b.request(OWN, { chat: '6060', name: 'Кто-то', nick: 'kto', text: 'Алло' }, { late: true });
  await check();
  const told = await bells();
  assert.equal(told.length, 1);
  assert.match(told[0].text, /^Похоже, в один из аккаунтов Instagram написал новый человек/);
  assert.ok((await numberView(w.t, two)).missed);
  await ok(w.t.admin.post(`/messengers/${two}/logout`, {}));
  await ok(w.t.admin.del(`/channels/accounts/${two}`));
});

test('до первого ответа человек не видит ни «прочитано», ни «печатает»', async () => {
  await b.request(OWN, { chat: '6070', name: 'Новый', nick: 'novy', text: 'Можно вопрос?' });
  const d = await detail('6070');
  b.passing = [];
  await ok(w.t.admin.patch(`/channels/accounts/${shop}`, { reads: 'open' }));
  assert.equal((await ok(w.seller.post(`/inbox/${d.id}/read`, { by: 'open' }))).marked, true);
  await w.seller.post(`/inbox/${d.id}/typing`, {});
  await settle(w.t);
  await sleep(300);
  assert.deepEqual(b.passing, []);
  await ok(w.t.admin.post(`/inbox/${d.id}/messages`, { text: 'Да, конечно' }));
  await until(w.t, async () => b.accepted.includes('6070'));
  await b.says(OWN, { chat: '6070', text: 'Спасибо' });
  await until(w.t, async () => { await w.t.admin.post(`/inbox/${d.id}/typing`, {}); return b.passing.some((x) => x.type === 'm.typing'); });
});

test('мост запускали заново: просим проверить «Запросы», а отметкам первых минут не верим', async () => {
  await watchRequests(w.t.sql, ig);
  await w.t.sql`delete from notifications`;
  marking.fresh = 120_000;
  await b.stop();
  await sleep(50);
  await b.start();
  await b.request(OWN, { chat: '6080', name: 'Сразу', nick: 'srazu', text: 'Эй' }, { late: true });
  await check();
  const told = await bells();
  assert.equal(told.length, 1);
  assert.match(told[0].text, /^«Магазин заново»: связи с Instagram не было, и сообщения новых людей могли не прийти\. Проверьте «Запросы» на телефоне, где открыт этот аккаунт$/);
  assert.equal(await missed(), null);
  await check();
  assert.equal((await bells()).length, 1, 'об этом запуске уже сказали');
  marking.fresh = 0;
});

test('связи не было четверть часа, а мост не перезапускали: тоже просим проверить. Секундный обрыв не повод', async () => {
  const { sql } = w.t;
  await until(w.t, async () => (await numberView(w.t, shop)).state === 'on');
  await b.tell([...b.logins].find(([, l]) => l.phone === OWN)![0], 'TRANSIENT_DISCONNECT', { error: 'ig-dgw-connection-error' });
  await b.tell([...b.logins].find(([, l]) => l.phone === OWN)![0], 'CONNECTED');
  await watchRequests(sql, ig);
  assert.equal((await bells()).length, 0);
  await b.tell([...b.logins].find(([, l]) => l.phone === OWN)![0], 'TRANSIENT_DISCONNECT', { error: 'ig-dgw-connection-error' });
  await sql`update messenger_accounts set since = now() - interval '15 minutes' where account_id = ${shop}`;
  await b.tell([...b.logins].find(([, l]) => l.phone === OWN)![0], 'CONNECTED');
  await watchRequests(sql, ig);
  assert.match((await bells())[0]?.text ?? '', /связи с Instagram не было/);
});

test('«Забрать»: чат CRM уже знает, но в нём было только старое, и человек узнаёт, что делать. Пустой чат диалогом не становится и потом', async () => {
  const { sql } = w.t;
  b.seed('6000', { name: 'Старый запрос', nick: 'old_ask' }, ['Давно писал'], { request: true });
  await b.request(OWN, { chat: '6090', name: 'Тот', nick: 'tot', text: 'Ау' }, { late: true });
  const t = Date.now();
  const r = await w.seller.post(`/messengers/${shop}/pull`, { nick: 'old_ask' });
  assert.equal(r.status, 404);
  assert.match(r.body.error.message, /Этот чат CRM уже знает/);
  assert.ok(Date.now() - t < 1400, 'ждать нечего');
  b.seed('6091', { name: 'Пустой', nick: 'pusto' }, [], { request: true });
  assert.equal((await w.seller.post(`/messengers/${shop}/pull`, { nick: 'pusto' })).status, 404);
  await sql`update messenger_rooms set created_at = now() - interval '1 hour' where chat = '6091'`;
  await watchRooms(sql, ig);
  assert.equal(await talk('6091'), undefined);
  // Найденные поиском без чата через десять минут не остаются.
  b.seed('6092', { name: 'Похожий', nick: 'tot_samy' }, ['Чужое'], { request: true });
  assert.equal((await w.seller.post(`/messengers/${shop}/pull`, { nick: 'tot_sam' })).status, 404);
  assert.equal((await sql`select 1 from messenger_people where nick = 'tot_samy'`).length, 1);
  await sql`update messenger_people set seen_at = now() - interval '11 minutes'`;
  await forgetIdle(sql, ig, b.door, new Set());
  assert.equal((await sql`select 1 from messenger_people where nick in ('tot_samy', 'pusto', 'old_ask')`).length, 0);
});

test('автоответ телефона ответом не считается, а быстрый ответ из старой переписки, которую забрали, считается', async () => {
  const waits = async (chat: string) => !!(await detail(chat)).waitingSince;
  await b.says(OWN, { chat: '5090', name: 'Лида', nick: 'lida', text: 'Сколько стоит?' });
  await b.says(OWN, { chat: '5090', me: true, text: 'Здравствуйте! Мы скоро ответим' });
  assert.equal(await waits('5090'), true);
  const [{ take_from: from }] = await w.t.sql`select take_from from messenger_accounts where account_id = ${shop}`;
  await w.t.sql`update messenger_accounts set take_from = now() - interval '1 day' where account_id = ${shop}`;
  const at = Date.now() - 10 * 60_000;
  b.seed('5091', { name: 'Рая', nick: 'raya' }, [{ chat: '5091', text: 'Вы открыты?', ts: at }, { chat: '5091', me: true, text: 'Да', ts: at + 3000 }], { request: true });
  await ok<PulledChat>(w.seller.post(`/messengers/${shop}/pull`, { nick: 'raya' }));
  await until(w.t, async () => (await words('5091')).length === 2);
  assert.equal(await waits('5091'), false);
  await w.t.sql`update messenger_accounts set take_from = ${from} where account_id = ${shop}`;
});

// ——— Звонки ———

test('звонок: начало и конец это одна запись, пропущенный ждёт ответа, разговор нет', async () => {
  await b.says(OWN, { chat: '5100', name: 'Extended Missed', nick: 'ext', text: 'Добрый день' });
  await b.call(OWN, '5100');
  assert.deepEqual(await calls('5100').then((x) => x.map((c) => [c.state, c.missed, !!c.unsure])), [['ended', true, false]]);
  await b.call(OWN, '5100', { missed: false, video: true });
  assert.deepEqual((await calls('5100').then((x) => x.map((c) => [c.state, c.missed]))).at(-1), ['ended', false]);
  // Звонили мы сами: в переписке об этом не пишем.
  await b.call(OWN, '5100', { me: true });
  assert.equal((await calls('5100')).length, 2);
  // Слова о звонке пишет клиент: это просто слова.
  await b.says(OWN, { chat: '5100', text: 'You missed an audio call' });
  assert.equal((await words('5100')).at(-1), 'You missed an audio call');
});

test('разговор длиннее трёх минут пропущенным не стал, а без второго события через час неизвестно, чем кончилось', async () => {
  const { sql } = w.t;
  await b.says(OWN, { chat: '5101', name: 'Долгий', nick: 'long', text: 'Звоню' });
  const [start] = await b.call(OWN, '5101', { end: false });
  const shift = (m: number) => sql`update messenger_events set created_at = now() - make_interval(mins => ${m}) where id = ${start}`;
  await shift(10);
  await watchCalls(sql, ig);
  assert.deepEqual(await calls('5101').then((x) => x.map((c) => [c.state, c.missed])), [['talk', false]]);
  await shift(61);
  await watchCalls(sql, ig);
  assert.deepEqual(await calls('5101').then((x) => x.map((c) => [c.state, c.missed, c.unsure])), [['ended', true, true]]);
  await b.happen(OWN, { chat: '5101', content: { msgtype: 'm.notice', body: 'Audio call ended' } });
  assert.deepEqual(await calls('5101').then((x) => x.map((c) => [c.state, c.missed, !!c.unsure])), [['ended', false, false]]);
});

test('слова о звонках поменялись: звонок виден, тревога одна, администратору сказано один раз', async () => {
  await b.says(OWN, { chat: '5102', name: 'Ханс', nick: 'hans', text: 'Hallo' });
  const d = await detail('5102');
  await ok(w.t.admin.post(`/inbox/${d.id}/messages`, { text: 'Здравствуйте' }));
  await until(w.t, async () => !(await w.t.sql`select waiting_since from dialogs where id = ${d.id}`)[0].waiting_since);
  const events = async () => (await w.t.sql`select count(*)::int as n from client_messages where dialog_id = ${d.id} and kind = 'call'`)[0].n;
  await b.call(OWN, '5102', { words: ['Hans ruft an', 'Anruf verpasst'] });
  assert.deepEqual([await events(), await calls('5102').then((x) => x.map((c) => [c.state, c.missed, c.unsure]))], [1, [['ended', true, true]]]);
  assert.ok((await w.t.sql`select waiting_since from dialogs where id = ${d.id}`)[0].waiting_since);
  await b.call(OWN, '5102', { words: ['Hans ruft an', 'Anruf verpasst'] });
  assert.equal(await events(), 2, 'следующий звонок это новая запись');
  const told = (await bells(w.t.admin)).filter((x) => /изменил подписи звонков/.test(x.text));
  assert.equal(told.length, 1);
  assert.doesNotMatch(JSON.stringify(await list('5102')), /Anruf|ruft/, 'чужих слов не показываем');
});

test('слова самого моста звонком не становятся ни одни', async () => {
  await b.says(OWN, { chat: '5103', name: 'Мост', nick: 'most', text: 'Смотрите' });
  const own = ['This image can only be viewed once. Use the Instagram app to view.', 'This video can only be replayed once. Use the Instagram app to view.', 'Unrecognized raven image attachment message. Use the Instagram app to view.', 'Unrecognized image attachment type', 'Unsupported message. Use the Instagram app to view.', 'Failed to transfer attachment', 'Too large attachment', 'An error occurred while processing an incoming message'];
  for (const body of own) await b.happen(OWN, { chat: '5103', content: { msgtype: 'm.notice', body } });
  const got = (await list('5103')).slice(1);
  assert.equal(got.length, own.length);
  assert.ok(got.every((m) => m.kind === 'text' && m.hidden === 'phone' && !/[a-z]{5,}/i.test(m.text.replaceAll('Instagram', ''))), JSON.stringify(got.map((m) => m.text)));
  assert.equal(new Set(own.map((x) => BRIDGE_SAYS.findIndex(([r]) => r.test(x)))).size, BRIDGE_SAYS.length, 'проверена каждая строка перечня');
});

test('картинки к ссылкам и кадры историй не остаются', async () => {
  await b.says(OWN, { chat: '5104', name: 'Ссылка', nick: 'link', text: 'Вот' });
  const files = async () => (await w.t.sql`select count(*)::int as n from files`)[0].n;
  const was = await files();
  await b.story(OWN, '5104', 'Сколько?');
  assert.equal(await files(), was);
  assert.equal(b.broken, '');
  assert.ok(roomOf('5104', OWN));
});
