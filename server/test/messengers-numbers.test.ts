// WhatsApp через мост: номера. Вход по QR, состояние связи, «Личное», выход, несколько номеров, процессов и копий CRM.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import type { AddedPersonal, NumberView, PersonalChat, PhoneContact } from '@crm/shared/messengers';
import type { ChannelsPage, DialogDetail, InboxList } from '@crm/shared/talk';
import { crmHears } from '../../deploy/lib/knock.ts';
import { config } from '../src/config.ts';
import { patience } from '../src/modules/messengers/login.ts';
import { watchWaits } from '../src/modules/messengers/numbers.ts';
import { closeLines, messengersTick, sweep } from '../src/modules/messengers/serve.ts';
import { makeRole } from './api-kit.ts';
import { ok, settle, world, type World } from './channels-kit.ts';
import type { Client } from './helpers.ts';
import { connectNumber, enter, FakeBridge, ghostOf, numberView, roomOf, until, userOf } from './messengers-kit.ts';

const ONE = '70000000001';
const TWO = '70000000002';
const b = new FakeBridge();
let w: World;
let one = '';
const person = (n: number) => `7703555${String(1000 + n)}`;
const chatOf = (n: number) => `${person(n)}@s.whatsapp.net`;
before(async () => {
  w = await world();
  await settle(w.t);
});
after(async () => {
  await w?.t.close();
  await b.remove();
});

const account = async (id: string) => (await ok<ChannelsPage>(w.t.admin.get('/channels'))).accounts.find((a) => a.id === id)!;
const dialogOf = async (chat: string, id = one): Promise<string | undefined> => (await w.t.sql`select dialog_id from contacts where channel = 'whatsapp_bridge' and account = ${id} and address = ${chat}`)[0]?.dialog_id;
const look = async (chat: string, id = one, who: Client = w.t.admin) => ok<DialogDetail>(who.get(`/inbox/${await dialogOf(chat, id)}`));
const notices = async () => (await w.t.sql<{ text: string }[]>`select text from notifications where user_id = ${w.t.admin.id} and link = '/settings/channels' order by id`).map((x) => x.text);
const make = (name: string, more: Record<string, unknown> = {}) => ok<{ id: string }>(w.t.admin.post('/channels/accounts', { channel: 'whatsapp_bridge', name, data: { vanish: 'wipe', calls: 'wait' }, ...more }));

test('где моста быть не может, сказано почему, а вход не начинается', async () => {
  const { t } = w;
  const page = await ok<ChannelsPage>(t.admin.get('/channels'));
  const way = page.messengers.find((m) => m.id === 'whatsapp')!.ways.find((x) => x.channel === 'whatsapp_bridge')!;
  assert.equal(way.state, 'ready');
  assert.match(way.obstacle!, /CRM запущена без службы на сервере/);
  one = (await make('Отдел продаж')).id;
  const no = await t.admin.post(`/messengers/${one}/login`, { agree: 1 });
  assert.deepEqual([no.status, no.body.error.message], [400, way.obstacle]);
  assert.deepEqual((await numberView(t, one)).state, 'new');
});

test('предупреждение обязательно, настройки открыты не всем, а остановленный мост назван', async () => {
  const { t } = w;
  b.install();
  await until(t, async () => (await ok<ChannelsPage>(t.admin.get('/channels'))).channels.find((c) => c.id === 'whatsapp_bridge')!.obstacle === null);
  await new Promise((go) => setTimeout(go, 2100));
  const old = await t.admin.post(`/messengers/${one}/login`, { agree: 0 });
  assert.deepEqual([old.status, Object.keys(old.body.error.fields)], [400, ['agree']]);
  for (const [method, url] of [['get', '/messengers'], ['get', `/messengers/${one}`], ['post', `/messengers/${one}/login`], ['post', `/messengers/${one}/logout`], ['get', `/messengers/${one}/personal`], ['get', `/messengers/${one}/contacts?q=ан`], ['post', `/messengers/${one}/personal`], ['post', '/messengers/personal']] as const) assert.equal((await w.seller[method](url, {})).status, 403, url);
  const down = await t.admin.post(`/messengers/${one}/login`, { agree: 1 });
  assert.equal(down.status, 409);
  assert.match(down.body.error.message, /Программа моста не отвечает/);
  const wrong = await t.admin.post(`/messengers/${one}/login`, { agree: 1, personal: ['мама'] });
  assert.deepEqual([wrong.status, Object.keys(wrong.body.error.fields)], [400, ['personal']]);
});

test('вход: код виден только тому, кто его попросил, следующий приходит сам, а сама строка нигде не остаётся', async () => {
  const { t } = w;
  await b.start();
  const boss = await t.user({ roles: ['admin'], name: 'Второй администратор' });
  await ok(t.admin.post(`/messengers/${one}/login`, { agree: 1, personal: [`+${person(1)}`] }));
  const n = await until(t, async () => { const x = await numberView(t, one); return x.login?.qr && x; });
  assert.match(n.login!.qr!, /^<svg/);
  assert.deepEqual([n.login!.step, n.login!.n, n.login!.of, n.login!.by], ['qr', 1, 6, t.admin.id]);
  assert.ok(Date.parse(n.login!.until!) - Date.now() > 50_000);
  const theirs = (await ok<NumberView>(boss.get(`/messengers/${one}`))).login!;
  assert.deepEqual([theirs.step, theirs.qr], ['qr', undefined]);
  assert.ok(!JSON.stringify(await ok(t.admin.get('/messengers'))).includes('<svg'));
  const second = await boss.post(`/messengers/${one}/login`, { agree: 1 });
  assert.equal(second.status, 409);
  const data = async () => (await t.sql`select login from messenger_accounts where account_id = ${one}`)[0].login.data as string | undefined;
  const first = await data();
  await until(t, async () => b.waiting());
  b.scan('next');
  await until(t, async () => { const x = await data(); return x && x !== first; });
  // Сервис сменил код раньше срока: по счёту он тот же.
  assert.equal((await numberView(t, one)).login!.n, 1);
  await until(t, async () => b.waiting());
  b.scan(ONE);
  const done = await until(t, async () => { const x = await numberView(t, one); return x.state === 'on' && x; });
  assert.deepEqual([done.phone, done.login!.step, done.login!.qr, done.agreed!.version, done.agreed!.by, done.personal], [`+${ONE}`, 'done', undefined, 1, t.admin.id, 1]);
  assert.equal(await data(), undefined);
  assert.equal((await account(one)).status, 'ok');
  const log = JSON.stringify(await t.sql`select * from audit_log where entity = 'channel'`);
  assert.ok(!log.includes(ONE) && !log.includes('2@'));
});

test('«Личное», вписанное до входа, не попадает в CRM с первой минуты, под каким бы номером ни пришло', async () => {
  assert.equal((await b.happen(ONE, { chat: chatOf(1), name: 'Мама', text: 'Позвони' })).status, 0, 'мост сам не спрашивает о чате, который ему запретили');
  // Тот же человек под скрытым номером: мост о нём не знает, узнаёт CRM по телефону.
  const r = await b.happen(ONE, { chat: '77001@lid', phone: person(1), name: 'Мама', text: 'Это снова я' });
  assert.equal(r.status, 403);
  assert.equal((await w.t.sql`select count(*)::int as n from dialogs`)[0].n, 0);
  const list = await ok<PersonalChat[]>(w.t.admin.get(`/messengers/${one}/personal`));
  const [{ name }] = await w.t.sql`select name from users where id = ${w.t.admin.id}`;
  assert.deepEqual(list.map((x) => [x.phone, x.by]), [[`+${person(1)}`, name]]);
  // Служба получает те же запреты для настройки моста: после переустановки они останутся.
  const needs = await until(w.t, async () => { await ok(w.t.admin.post(`/messengers/${one}/personal`, { phones: [`+${person(2)}`] })); return b.needs(); });
  assert.deepEqual(needs.deny.map((d) => `${d.chat} ${d.receiver}`).sort(), [`77001@lid ${ONE}`, `${chatOf(1)} ${ONE}`, `${chatOf(2)} ${ONE}`].sort());
  assert.deepEqual([needs.numbers, needs.online], [1, 1]);
});

test('убрать диалог и больше не брать: прошлое стирается или остаётся, новое не пишется, вернуть можно', async () => {
  const { t } = w;
  await b.says(ONE, { chat: chatOf(3), name: 'Друг', file: { name: 'image.jpg', mime: 'image/jpeg', data: Buffer.from('рыбалка'), caption: 'Смотри' } });
  const id = (await dialogOf(chatOf(3)))!;
  const file = (await look(chatOf(3))).messages[0].files[0].id;
  const told = async () => (await t.sql`select count(*)::int as n from notifications where link = ${`/inbox/${id}`} or text like '%Друг%' or phrase::text like '%Друг%'`)[0].n;
  await settle(t);
  assert.ok((await told()) > 0);
  await ok(t.admin.post('/messengers/personal', { dialogId: id, wipe: true }));
  assert.equal(await dialogOf(chatOf(3)), undefined);
  assert.equal(await told(), 0, 'имя осталось в уведомлениях');
  assert.equal((await t.sql`select count(*)::int as n from client_messages where dialog_id = ${id}`)[0].n, 0);
  assert.equal((await t.sql`select used_at from files where id = ${file}`)[0].used_at, null);
  // Чат у моста уже есть, и он продолжает присылать: отвечаем «принято», чтобы не копил, и не пишем ничего.
  const r = await b.happen(ONE, { chat: chatOf(3), text: 'Поедем?' });
  assert.equal(r.status, 200);
  assert.equal((await t.sql`select count(*)::int as n from messenger_events e join messenger_rooms r on r.id = e.room_id where r.chat = ${chatOf(3)}`)[0].n, 0);
  assert.equal(await dialogOf(chatOf(3)), undefined);
  const list = await ok<PersonalChat[]>(t.admin.get(`/messengers/${one}/personal`));
  const mine = list.find((x) => x.name === 'Друг')!;
  await ok(t.admin.del(`/messengers/${one}/personal/${mine.id}`));
  await until(t, async () => b.commands.includes(`allow ${chatOf(3)} ${ONE}`));
  await b.says(ONE, { chat: chatOf(3), text: 'Теперь по делу' });
  assert.deepEqual((await look(chatOf(3))).messages.map((m) => m.text), ['Теперь по делу']);
  // Без стирания прежняя переписка остаётся тем, кому открыт номер, но ответить сюда уже нельзя.
  await ok(t.admin.post('/messengers/personal', { dialogId: (await dialogOf(chatOf(3)))!, wipe: false }));
  await b.happen(ONE, { chat: chatOf(3), text: 'Не для CRM' });
  const kept = await look(chatOf(3));
  assert.deepEqual(kept.messages.map((m) => m.text), ['Теперь по делу']);
  const sent = await t.admin.post(`/inbox/${kept.id}/messages`, { text: 'Ответ' });
  assert.deepEqual([sent.status, /убрали в «Личное»/.test(sent.body.error.message)], [400, true]);
  // Ответить нельзя: вместо поля ответа причина, и в «Без ответа» диалог не висит.
  assert.match(kept.contacts[0].closed!, /убрали в «Личное»/);
  assert.equal(kept.waitingSince, null);
});

test('человек из «Личного» уже писал: сначала вопрос, что делать с перепиской, и без ответа ничего не меняется', async () => {
  const { t } = w;
  await b.says(ONE, { chat: chatOf(12), name: 'Брат', text: 'Ты дома?' });
  const put = (more = {}) => ok<AddedPersonal>(t.admin.post(`/messengers/${one}/personal`, { phones: [`+${person(12)}`], ...more }));
  const list = async () => (await ok<PersonalChat[]>(t.admin.get(`/messengers/${one}/personal`))).filter((x) => x.phone === `+${person(12)}`).length;
  assert.deepEqual(await put(), { added: 0, known: [{ name: 'Брат', phone: `+${person(12)}` }] });
  assert.deepEqual([await list(), (await look(chatOf(12))).messages.length], [0, 1]);
  assert.deepEqual(await put({ wipe: true }), { added: 1 });
  assert.deepEqual([await list(), await dialogOf(chatOf(12))], [1, undefined]);
});

test('стереть можно только открытую себе переписку и только подтвердив вход, а журнал помнит, через какой номер она шла', async () => {
  const { t } = w;
  const settings = { object: 'cap', id: 'settings', rights: true };
  await makeRole(t, 'Настройщик', [settings]);
  await makeRole(t, 'Настройщик с Входящими', [settings, { object: 'inbox', id: '*', rights: { scope: 'all' } }]);
  const [blind, reader] = [await t.user({ roles: ['Настройщик'] }), await t.user({ roles: ['Настройщик с Входящими'] })];
  await ok(t.admin.patch(`/channels/accounts/${one}`, { roleIds: [w.sales] }));
  for (const n of [20, 21, 22]) await b.says(ONE, { chat: chatOf(n), name: `Важный ${n}`, text: 'Договор' });
  const left = async () => (await t.sql<{ n: number }[]>`select count(*)::int as n from client_messages m join contacts c on c.id = m.contact_id where c.address = any(${[20, 21, 22].map(chatOf)})`)[0].n;
  const listed = async () => (await t.sql`select 1 from messenger_skip where phone = any(${[20, 21, 22].map(person)})`).length;
  const url = `/messengers/${one}/personal`;
  // Одному диалог передали: он открыт, а соседний нет.
  await t.sql`update dialogs set assignee_id = ${reader.id} where id = ${(await dialogOf(chatOf(21)))!}`;
  for (const who of [blind, reader]) {
    const mine = who === reader ? { name: 'Важный 21', phone: `+${person(21)}` } : { name: '', phone: `+${person(21)}` };
    assert.deepEqual(await ok(who.post(url, { phones: [`+${person(20)}`, `+${person(21)}`] })), { added: 0, known: [{ name: '', phone: `+${person(20)}` }, mine] }, 'чужая переписка имени не выдаёт');
    const no = await who.post(url, { phones: [`+${person(21)}`, `+${person(20)}`], wipe: true });
    assert.deepEqual([no.status, no.body.error?.message], [403, 'Здесь есть переписка, которая вам не открыта. Стереть её может тот, кому она видна, или администратор']);
  }
  assert.equal((await blind.post('/messengers/personal', { dialogId: await dialogOf(chatOf(20)), wipe: true })).status, 404);
  assert.deepEqual([await left(), await listed()], [3, 0], 'ничего не стёрто и не записано');
  // Вход был давно: стереть нельзя и администратору, а просто больше не брать можно.
  await t.sql`update sessions set proved_at = now() - interval '10 days'`;
  for (const r of [t.admin.post(url, { phones: [`+${person(20)}`], wipe: true }), t.admin.post('/messengers/personal', { dialogId: await dialogOf(chatOf(20)), wipe: true })]) assert.deepEqual([(await r).status, (await r).body.error?.code], [403, 'prove']);
  await ok(t.admin.post('/messengers/personal', { dialogId: await dialogOf(chatOf(22)), wipe: false }));
  await t.sql`update sessions set proved_at = now()`;
  assert.deepEqual([await left(), await listed()], [3, 1]);

  const gone = [(await dialogOf(chatOf(20)))!, (await dialogOf(chatOf(21)))!];
  await ok(reader.post(url, { phones: [`+${person(21)}`], wipe: true }));
  await ok(t.admin.post('/messengers/personal', { dialogId: gone[0], wipe: true }));
  assert.equal(await left(), 1);
  const { name } = await account(one);
  const log = await t.sql<{ user_id: string; action: string; entity: string; title: string }[]>`select user_id, action, entity, title from audit_log where entity_id = any(${gone}) order by id`;
  assert.deepEqual(log.map((x) => ({ ...x })), [reader, t.admin].map((u) => ({ user_id: u.id, action: 'erase', entity: 'dialog', title: name })));
  assert.equal((await t.sql`select 1 from audit_log where action = 'delete' and entity = 'channel' and entity_id = ${one}`).length, 0, 'номер никто не отключал');
  await ok(t.admin.patch(`/channels/accounts/${one}`, { roleIds: [] }));
});

test('контакты телефона: поиск по имени и номеру, отметки «в списке» и «есть во Входящих»', async () => {
  const { t } = w;
  await b.person(chatOf(4), { name: 'Айгуль Поставщик' });
  await b.says(ONE, { chat: chatOf(5), name: 'Айгерим', text: 'Здравствуйте' });
  const find = (q: string) => ok<PhoneContact[]>(t.admin.get(`/messengers/${one}/contacts?q=${encodeURIComponent(q)}`));
  assert.deepEqual((await find('айг')).map((c) => [c.name, c.phone, c.personal, c.inbox]), [['Айгерим', `+${person(5)}`, false, true], ['Айгуль Поставщик', `+${person(4)}`, false, false]]);
  assert.deepEqual(await find('а'), []);
  const [c] = await find(person(4).slice(-6));
  assert.equal(c.name, 'Айгуль Поставщик');
  assert.deepEqual(await ok(t.admin.post(`/messengers/${one}/personal`, { contacts: [c.id] })), { added: 1 });
  assert.equal((await find('айгуль'))[0].personal, true);
});

test('два номера: переписки отдельно, каждый открыт своим, и клиент получает ответ с того, на который писал', async () => {
  const { t } = w;
  const two = await connectNumber(t, b, 'Директор', TWO, { roleIds: [w.sales] });
  await b.says(ONE, { chat: chatOf(6), name: 'Общий клиент', text: 'В магазин' });
  await b.says(TWO, { chat: chatOf(6), text: 'Лично директору' });
  const [a, c] = [(await dialogOf(chatOf(6), one))!, (await dialogOf(chatOf(6), two))!];
  assert.notEqual(a, c, 'закрытая переписка сама ни с чем не сводится');
  assert.equal((await w.other.get(`/inbox/${a}`)).status, 200);
  assert.equal((await w.other.get(`/inbox/${c}`)).status, 404);
  assert.equal((await w.seller.get(`/inbox/${c}`)).status, 200);
  await ok(t.admin.post(`/inbox/${c}/messages`, { text: 'Слушаю вас' }));
  const e = await until(t, async () => b.got.find((x) => x.content?.body === 'Слушаю вас'));
  assert.deepEqual([e.sender, e.room_id], [userOf(two), roomOf(chatOf(6), TWO)]);
  // В списке и в переписке видно, на какой из номеров пишет клиент.
  const { items } = await ok<InboxList>(t.admin.get('/inbox'));
  const names = (id: string) => items.find((x) => x.id === id)!.doors?.map((x) => x.name);
  assert.deepEqual([names(a), names(c)], [['Отдел продаж'], ['Директор']]);
  assert.deepEqual((await look(chatOf(6), one)).contacts.map((x) => x.several), [true]);
  // «Личное» у каждого номера своё.
  await ok(t.admin.post(`/messengers/${two}/personal`, { phones: [`+${person(7)}`] }));
  assert.equal((await b.happen(ONE, { chat: chatOf(7), name: 'Седьмой', text: 'Магазин?' })).status, 200);
  assert.equal(b.needs().numbers, 2);
});

test('связь: о поломке администраторы узнают один раз, ответы ждут, а вернулась связь, и они ушли', async () => {
  const { t } = w;
  const user = userOf(one);
  const before = (await notices()).length;
  await b.tell(user, 'TRANSIENT_DISCONNECT', { error: 'wa-keepalive-timeout' });
  let n = await numberView(t, one);
  assert.deepEqual([n.state, (await notices()).length], ['wait', before]);
  const d = (await dialogOf(chatOf(5)))!;
  const { id } = await ok<{ id: string }>(t.admin.post(`/inbox/${d}/messages`, { text: 'Когда вернётся' }));
  const held = await until(t, async () => (await look(chatOf(5))).messages.find((m) => m.id === id && m.error));
  assert.deepEqual([held.status, held.error], ['queued', 'Связь с номером восстанавливается']);
  // Не возвращается слишком долго: об этом узнаёт человек.
  await t.sql`update messenger_accounts set since = now() - interval '20 minutes' where account_id = ${one}`;
  await watchWaits(t.sql);
  await watchWaits(t.sql);
  assert.equal((await notices()).length, before + 1);
  await b.tell(user, 'CONNECTED');
  n = await numberView(t, one);
  assert.deepEqual([n.state, n.why, (await account(one)).status], ['on', null, 'ok']);
  await until(t, async () => (await look(chatOf(5))).messages.find((m) => m.id === id && m.status === 'delivered'));
  await b.tell(user, 'BAD_CREDENTIALS', { error: 'wa-logged-out' });
  await b.tell(user, 'BAD_CREDENTIALS', { error: 'wa-logged-out' });
  n = await numberView(t, one);
  assert.equal(n.state, 'out');
  assert.match(n.why!, /войдите заново/);
  const all = await notices();
  assert.equal(all.length, before + 2);
  assert.ok(!all.at(-1)!.includes(ONE), 'номера в уведомлении нет');
  await b.tell(user, 'UNKNOWN_ERROR', { error: 'wa-temporary-ban' });
  assert.equal((await numberView(t, one)).state, 'limited');
  await b.tell(user, 'TRANSIENT_DISCONNECT', { error: 'wa-phone-offline' });
  n = await numberView(t, one);
  assert.deepEqual([n.state, /Телефон с этим номером давно не был в сети/.test(n.why!)], ['on', true]);
  await b.tell(user, 'CONNECTED');
});

test('вошли другим номером: он не подключается и не смешивается, прежний остаётся', async () => {
  const { t } = w;
  await b.tell(userOf(one), 'BAD_CREDENTIALS', { error: 'wa-logged-out' });
  b.logins.delete(userOf(one));
  const n = await enter(t, b, one, '70000000555');
  assert.deepEqual([n.login!.step, n.phone, n.state], ['other', `+${ONE}`, 'out']);
  assert.match(n.login!.why!, /заканчивается на 01, а вошли с номера на 55/);
  await until(t, async () => !b.logins.has(userOf(one)));
  const again = await enter(t, b, one, ONE);
  assert.deepEqual([again.login!.step, again.state], ['done', 'on']);
});

test('вход остановили, коды кончились, нужен ключ доступа: каждый случай назван', async () => {
  const { t } = w;
  const { id } = await make('Третий');
  const start = async () => { await ok(t.admin.post(`/messengers/${id}/login`, { agree: 1 })); await until(t, async () => (await numberView(t, id)).login?.qr && b.waiting()); };
  const step = (s: string) => until(t, async () => (await numberView(t, id)).login?.step === s);
  await start();
  await ok(t.admin.del(`/messengers/${id}/login`));
  await step('canceled');
  await until(t, async () => b.asked.some((x) => x.includes('/login/cancel/')) && !b.waiting());
  await start();
  b.scan(null);
  await step('expired');
  // Так о том же говорил мост 0.2611.0.
  await start();
  b.scan('late');
  await step('expired');
  await start();
  b.scan('passkey');
  await step('passkey');
  assert.equal((await t.sql`select login from messenger_accounts where account_id = ${id}`)[0].login.data, undefined);
  await ok(t.admin.del(`/channels/accounts/${id}`));
  assert.ok(!(await ok<ChannelsPage>(t.admin.get('/channels'))).gone.some((g) => g.id === id), 'ни разу не входил: возвращать нечего');
});

test('тот же номер подключили заново под другим названием: переписка перешла, права не расширились, тревоги нет', async () => {
  const { t } = w;
  await b.says(TWO, { chat: chatOf(8), name: 'Секрет', text: 'Только директору' });
  const two = (await t.sql`select account_id from messenger_accounts where phone = ${TWO}`)[0].account_id as string;
  const was = (await dialogOf(chatOf(8), two))!;
  const before = (await notices()).length;
  const next = await make('Директор новый');
  const n = await enter(t, b, next.id, TWO);
  assert.deepEqual([n.login!.step, n.state], ['done', 'on']);
  assert.match(n.login!.why!, /«Директор»/);
  assert.equal(await dialogOf(chatOf(8), next.id), was);
  assert.equal((await w.other.get(`/inbox/${was}`)).status, 404, 'чужая переписка открылась');
  assert.deepEqual((await account(next.id)).roleIds, [w.sales]);
  assert.equal((await ok<ChannelsPage>(t.admin.get('/channels'))).accounts.some((a) => a.id === two), false);
  await b.says(TWO, { chat: chatOf(8), text: 'Продолжаем' });
  assert.deepEqual((await look(chatOf(8), next.id)).messages.map((m) => m.text), ['Только директору', 'Продолжаем']);
  assert.ok((await ok<PersonalChat[]>(t.admin.get(`/messengers/${next.id}/personal`))).some((x) => x.phone === `+${person(7)}`), '«Личное» перешло вместе с номером');
  assert.equal((await notices()).length, before);
});

test('новое подключение открыто другим: прежняя переписка остаётся только у тех, кому была открыта', async () => {
  const { t } = w;
  const junior = await t.id('roles', 'junior');
  const d = (await dialogOf(chatOf(8), (await t.sql`select account_id from messenger_accounts where phone = ${TWO} and state = 'on'`)[0].account_id as string))!;
  const next = await make('Директор, третий раз', { roleIds: [junior] });
  const n = await enter(t, b, next.id, TWO);
  assert.match(n.login!.why!, /Открыта она по-прежнему тем/);
  assert.equal((await w.other.get(`/inbox/${d}`)).status, 404, 'закрытая переписка открылась роли нового подключения');
  assert.equal((await w.seller.get(`/inbox/${d}`)).status, 200);
  assert.deepEqual((await account(next.id)).roleIds, [w.sales]);
});

test('сообщения сразу после входа, пока CRM ещё не знает, чей это номер: мост повторяет, ничего не выброшено', async () => {
  const { t } = w;
  const { id } = await make('Первые секунды');
  const fresh = '70000000003';
  const answers: number[] = [];
  let later: Promise<unknown> = Promise.resolve();
  b.early = async () => {
    b.early = null;
    answers.push((await b.ask('POST', '/_matrix/client/v3/createRoom', { is_direct: true, invite: [ghostOf(chatOf(13))], 'com.beeper.local_room_id': roomOf(chatOf(13), fresh), initial_state: [{ type: 'm.bridge', state_key: 'fi.mau.whatsapp', content: { channel: { id: chatOf(13), 'fi.mau.receiver': fresh } } }] }, undefined, { tries: 0 })).status);
    later = b.says(fresh, { chat: chatOf(13), name: 'Ранний', text: 'Написал в ту же секунду' });
  };
  await enter(t, b, id, fresh);
  await later;
  assert.deepEqual(answers, [503], 'не «нет»: иначе мост выбросил бы сообщение');
  assert.deepEqual((await look(chatOf(13), id)).messages.map((m) => m.text), ['Написал в ту же секунду']);
  await ok(t.admin.del(`/channels/accounts/${id}`));
});

test('CRM перезапустили посреди входа, а код успели снять: на экране «коды кончились», и номера в мосте не остаётся', async () => {
  const { t } = w;
  const { id } = await make('Оборванный вход');
  const user = userOf(id);
  b.logins.set(user, { phone: '70000000999', state: 'CONNECTED' });
  // Вход вёл процесс, которого больше нет.
  await t.sql`insert into messenger_accounts (account_id, net, login) values (${id}, 'wa', ${t.sql.json({ step: 'qr', by: t.admin.id, startedAt: new Date(Date.now() - 1000).toISOString(), data: '2@x' } as never)})`;
  await b.tell(user, 'CONNECTED');
  await until(t, async () => (await numberView(t, id)).login?.step === 'expired');
  await until(t, async () => !b.logins.has(user));
  assert.deepEqual([(await numberView(t, id)).state, (await numberView(t, id)).phone], ['new', '']);
  await ok(t.admin.del(`/channels/accounts/${id}`));
});

test('номер отключили, пока мост стоял: мост вернулся, но переписка не берётся, и номер из него выходит', async () => {
  const { t } = w;
  const phone = '70000000004';
  const id = await connectNumber(t, b, 'Временный', phone);
  await b.says(phone, { chat: chatOf(14), name: 'Четырнадцатый', text: 'До отключения' });
  await b.stop();
  assert.equal((await ok<{ clean: boolean }>(t.admin.post(`/messengers/${id}/logout`))).clean, false);
  await b.start();
  await b.tell(userOf(id), 'CONNECTED');
  // Чат в CRM уже был: отвечаем «принято», чтобы мост не копил, и не пишем ничего. Новый не берём вовсе.
  await b.happen(phone, { chat: chatOf(14), text: 'После отключения' });
  assert.equal((await b.happen(phone, { chat: chatOf(16), name: 'Новый', text: 'После отключения' })).status, 403);
  await until(t, async () => !b.logins.has(userOf(id)));
  assert.equal((await numberView(t, id)).state, 'new');
  assert.deepEqual((await look(chatOf(14), id)).messages.map((m) => m.text), ['До отключения']);
  assert.equal(await dialogOf(chatOf(16), id), undefined);
  await ok(t.admin.del(`/channels/accounts/${id}`));
});

test('CRM жива, а записать не может: присмотр слышит, что она не берёт, и остановит мост раньше, чем тот бросит повторять', async () => {
  const { t } = w;
  assert.equal(await crmHears(b.door.crm), true);
  await t.sql.unsafe(`create function full_disk() returns trigger language plpgsql as $$ begin raise exception 'нет места' using errcode = '53100'; end $$; create trigger full_disk before insert on client_messages for each row execute function full_disk()`);
  const late = b.happen(ONE, { chat: chatOf(15), name: 'Пятнадцатый', text: 'Дойдёт позже' });
  for (const end = Date.now() + 5000; await crmHears(b.door.crm);) assert.ok(Date.now() < end, 'присмотр ничего не заметил');
  // Мост остановили, новых сообщений больше не будет: записывать снова можно, и поднимать его пора.
  await b.stop();
  assert.equal(await crmHears(b.door.crm), true, 'остановленный мост не вернулся бы никогда');
  await b.start();
  await t.sql.unsafe('drop trigger full_disk on client_messages; drop function full_disk()');
  assert.equal((await late).status, 200);
  assert.equal(await crmHears(b.door.crm), true);
  assert.deepEqual((await look(chatOf(15))).messages.map((m) => m.text), ['Дойдёт позже']);
});

test('два процесса: сокет держит один, а если он упал посреди потока, второй подхватывает, и ничего не потеряно', async () => {
  const { t } = w;
  await closeLines(t.sql);
  const [{ base }] = await t.sql`select current_database() as base`;
  const child = spawn(process.execPath, [resolve(import.meta.dirname, 'messengers-second.ts'), 'second', base, config.systemDir], { stdio: ['ignore', 'ignore', 'inherit'] });
  try {
    for (const end = Date.now() + 30_000; (await b.ask('GET', '/_matrix/client/versions', undefined, undefined, { tries: 0 })).status !== 200;) { assert.ok(Date.now() < end, 'второй процесс не открыл сокет'); await new Promise((go) => setTimeout(go, 100)); }
    // Замок занят: здесь сокет не открывается и ничего не ломает.
    await messengersTick(t.sql);
    await b.says(ONE, { chat: chatOf(9), name: 'Девятый', text: 'Через второй процесс' });
    const many = Array.from({ length: 12 }, (_, i) => b.happen(ONE, { chat: chatOf(9), text: `Сообщение ${i + 1}`, ts: Date.now() + i }));
    await many[2];
    child.kill('SIGKILL');
    await once(child, 'exit');
    const ticking = setInterval(() => void messengersTick(t.sql).catch(() => {}), 100);
    assert.deepEqual((await Promise.all(many)).map((r) => r.status), many.map(() => 200));
    clearInterval(ticking);
    assert.deepEqual((await look(chatOf(9))).messages.map((m) => m.text), ['Через второй процесс', ...many.map((_, i) => `Сообщение ${i + 1}`)]);
  } finally {
    child.kill('SIGKILL');
  }
});

test('связь с базой оборвалась посреди потока: замок и сокет возвращаются сами, сообщения целы и по порядку', async () => {
  const { t } = w;
  await b.says(ONE, { chat: chatOf(11), name: 'Одиннадцатый', text: 'До обрыва' });
  const many = Array.from({ length: 10 }, (_, i) => b.happen(ONE, { chat: chatOf(11), text: `После ${i + 1}`, ts: Date.now() + i }));
  await many[1];
  await t.sql`select pg_terminate_backend(pid) from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid()`;
  const ticking = setInterval(() => void messengersTick(t.sql).catch(() => {}), 100);
  assert.deepEqual((await Promise.all(many)).map((r) => r.status), many.map(() => 200));
  clearInterval(ticking);
  assert.deepEqual((await look(chatOf(11))).messages.map((m) => m.text), ['До обрыва', ...many.map((_, i) => `После ${i + 1}`)]);
});

test('две копии CRM на одном сервере с одинаковыми номерами: каждая получает своё', async () => {
  const before = (await w.t.sql`select count(*)::int as n from dialogs`)[0].n;
  const child = spawn(process.execPath, [resolve(import.meta.dirname, 'messengers-second.ts'), 'copy'], { stdio: ['ignore', 'pipe', 'inherit'] });
  let out = '';
  child.stdout.on('data', (x) => { out += String(x); });
  const done = once(child, 'exit');
  await b.says(ONE, { chat: chatOf(10), name: 'Свой клиент', text: 'Для этой компании' });
  await done;
  assert.deepEqual(JSON.parse(out.trim().split('\n').at(-1)!), { dialogs: 1, texts: 'Для другой компании' });
  assert.equal((await w.t.sql`select count(*)::int as n from dialogs`)[0].n, before + 1);
  assert.equal((await w.t.sql`select count(*)::int as n from client_messages where text = 'Для другой компании'`)[0].n, 0);
});

test('пробная копия: сокета нет, входа нет, сообщение наружу не выходит', async () => {
  const { t } = w;
  const before = b.asked.length;
  config.sandbox = true;
  try {
    await settle(t);
    assert.equal((await b.ask('GET', '/_matrix/client/versions', undefined, undefined, { tries: 0 })).status, 0);
    const n = await numberView(t, one);
    assert.equal(n.state, 'down');
    assert.match(n.why!, /пробной копии/);
    assert.equal((await t.admin.post(`/messengers/${one}/login`, { agree: 1 })).status, 400);
    assert.equal((await t.admin.post(`/messengers/${one}/logout`)).status, 400);
    const { id } = await ok<{ id: string }>(t.admin.post(`/inbox/${await dialogOf(chatOf(10))}/messages`, { text: 'Проверка копии' }));
    const m = await until(t, async () => (await look(chatOf(10))).messages.find((x) => x.id === id && x.status === 'delivered'));
    assert.ok(m);
    assert.equal(b.asked.length, before, 'копия обратилась к мосту');
    assert.ok(!b.got.some((e) => e.content?.body === 'Проверка копии'));
  } finally {
    config.sandbox = false;
  }
  await settle(t);
  assert.equal((await b.ask('GET', '/_matrix/client/versions')).status, 200);
});

test('CRM_MESSENGERS: official и off закрывают мост, off закрывает и официальные подключения', async () => {
  const { t } = w;
  try {
    for (const word of ['official', 'off'] as const) {
      config.messengers = word;
      await settle(t);
      assert.equal((await b.ask('GET', '/_matrix/client/versions', undefined, undefined, { tries: 0 })).status, 0, word);
      const page = await ok<ChannelsPage>(t.admin.get('/channels'));
      const ways = page.messengers.find((m) => m.id === 'whatsapp')!.ways;
      assert.deepEqual(ways.map((x) => x.state), word === 'off' ? ['off', 'off'] : ['ready', 'off']);
      assert.equal(page.messengers.find((m) => m.id === 'mail')!.ways[0].state, 'ready');
      assert.equal((await t.admin.post(`/messengers/${one}/login`, { agree: 1 })).status, 400);
      const r = await t.admin.post(`/inbox/${await dialogOf(chatOf(10))}/messages`, { text: 'Закрыто' });
      assert.equal(r.status, 400);
      assert.equal((await t.admin.post('/channels/accounts', { channel: 'whatsapp', name: 'Meta', data: { phoneId: '223456789012', wabaId: '323456789012', appId: '123456789012' } })).status, word === 'off' ? 400 : 200, `официальное подключение, ${word}`);
    }
  } finally {
    config.messengers = 'all';
  }
  await settle(t);
  assert.equal((await b.ask('GET', '/_matrix/client/versions')).status, 200);
});

test('отключение: номер выходит, контакты телефона стираются, переписка остаётся; не вышел по-настоящему: так и сказано', async () => {
  const { t } = w;
  patience.pulse = 3000;
  const before = (await notices()).length;
  const clean = await ok<{ clean: boolean; text: string }>(t.admin.post(`/messengers/${one}/logout`));
  assert.deepEqual([clean.clean, b.logins.has(userOf(one))], [true, false]);
  assert.equal((await numberView(t, one)).state, 'new');
  await enter(t, b, one, ONE);
  b.stuck = true;
  const dirty = await ok<{ clean: boolean; text: string }>(t.admin.post(`/messengers/${one}/logout`));
  assert.equal(dirty.clean, false);
  assert.match(dirty.text, /«Связанные устройства»/);
  b.stuck = false;
  b.signs = {};
  await enter(t, b, one, ONE);
  const people = async () => (await t.sql`select count(*)::int as n from messenger_people where id = ${ghostOf(chatOf(4))}`)[0].n;
  await ok(t.admin.del(`/channels/accounts/${one}`));
  assert.equal(b.logins.has(userOf(one)), false);
  assert.ok((await ok<ChannelsPage>(t.admin.get('/channels'))).gone.some((g) => g.id === one), 'с перепиской вернуть можно');
  assert.equal(await people(), 1, 'работает ещё один номер: контакты общие');
  const two = (await t.sql`select account_id from messenger_accounts where phone = ${TWO}`)[0].account_id as string;
  await ok(t.admin.del(`/channels/accounts/${two}`));
  assert.equal(await people(), 0);
  assert.deepEqual((await look(chatOf(5))).contacts[0].name, 'Айгерим');
  assert.equal((await notices()).length, before, 'отключали сами: тревожить некого');
  // Мост стоял, когда номер отключали, и вернулся вместе с ним: его переписку брать нельзя, и он выходит.
  b.logins.set(userOf(one), { phone: ONE, state: 'CONNECTED' });
  await b.tell(userOf(one), 'CONNECTED');
  await until(t, async () => !b.logins.has(userOf(one)));
  assert.equal((await b.happen(ONE, { chat: chatOf(30), name: 'Поздний', text: 'Есть кто?' })).status, 403);
  // Подключение вернули, вошли тем же номером: клиенты в своих диалогах.
  await ok(t.admin.post(`/channels/accounts/${one}/restore`));
  await enter(t, b, one, ONE);
  const d = (await dialogOf(chatOf(5)))!;
  await b.says(ONE, { chat: chatOf(5), text: 'Я снова здесь' });
  assert.equal((await dialogOf(chatOf(5)))!, d);
});

test('уборка: номера посылок старше недели и записи о файлах старше суток', async () => {
  const { t } = w;
  await t.sql`update messenger_events set created_at = now() - interval '8 days' where txn is not null`;
  await t.sql`update messenger_media set created_at = now() - interval '2 days'`;
  await sweep(t.sql);
  const [n] = await t.sql`select (select count(*) from messenger_events where txn is not null)::int as txn, (select count(*) from messenger_media)::int as media`;
  assert.deepEqual(n, { txn: 0, media: 0 });
});
