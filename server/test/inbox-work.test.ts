// Удобные «Входящие»: личное «непрочитано», отбор, поиск с переходом к месту, заметка при передаче, объединение клиентов, привычки и звук.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { findReplies, type DialogCard, type DialogDetail, type InboxFilters, type InboxHabits, type InboxList, type LinkedBase, type Takers } from '@crm/shared/talk';
import { ChannelError, mergeDialogs } from '../src/core/channels.ts';
import { hear, openBus } from '../src/core/bus.ts';
import { all, makeKey } from './api-kit.ts';
import { connectOne, net, ok, says, settle, world, type World } from './channels-kit.ts';
import { upload, type Client, type TestApp } from './talk-kit.ts';

let w: World;
let t: TestApp;
let own: string;
let second: string;
let closeBus: () => Promise<void>;
/** Кому и о чём сервер сказал открытым страницам. */
const pushed: { userIds: string[] | 'all'; topic: string }[] = [];
before(async () => {
  hear('push', (p: { userIds: string[] | 'all'; topic: string } | null) => void (p && pushed.push(p)));
  w = await world();
  t = w.t;
  closeBus = await openBus(t.sql);
  await ok(t.admin.put('/grants', { roleId: w.sales, object: 'cap', objectId: 'agents', rights: true }));
  own = await connectOne(t, 'own', 'Отдел продаж');
  second = await connectOne(t, 'own', 'Сервис');
});
after(async () => {
  await closeBus();
  await t.close();
});
/** Сообщение открытым страницам идёт через базу и приходит чуть позже. */
const soon = async (is: () => boolean): Promise<void> => { for (let i = 0; i < 100 && !is(); i++) await new Promise((done) => setTimeout(done, 20)); };

let n = 0;
const client = (more: Record<string, unknown> = {}) => says(t, { channel: 'own', account: own, address: `w-${++n}`, externalId: `w-in-${n}`, ...more });
const open = (id: string, who: Client = w.seller) => ok<DialogDetail>(who.get(`/inbox/${id}`));
const list = (query = '', who: Client = w.seller) => ok<InboxList>(who.get(`/inbox${query ? `?${query}` : ''}`));
const card = async (id: string, who: Client = w.seller, query = '') => (await list(query, who)).items.find((x) => x.id === id) as DialogCard;
const count = async (who: Client = w.seller) => (await ok<{ unread: number }>(who.get('/inbox/unread'))).unread;
const seen = async (id: string, who: Client = w.seller) => ok(who.put(`/inbox/${id}/seen`, { upTo: (await open(id, who)).messages.at(-1)!.id }));

test('непрочитанное своё у каждого: считается, снимается и возвращается', async () => {
  const [a, b] = [await count(), await count(w.other)];
  const d = await client({ text: 'Первое' });
  await says(t, { channel: 'own', account: own, address: `w-${n}`, externalId: 'w-more', text: 'Второе' });
  // То же событие пришло ещё раз: новым оно не становится.
  assert.equal((await says(t, { channel: 'own', account: own, address: `w-${n}`, externalId: 'w-more', text: 'Второе' })).repeated, true);
  assert.deepEqual([(await card(d.dialogId)).unread, await count(), await count(w.other)], [2, a + 1, b + 1]);
  const first = await open(d.dialogId);
  assert.equal(first.newFrom, first.messages[0].id);
  // Просмотр сам ничего не меняет: так переписку читают и программы.
  assert.equal(await count(), a + 1);
  await ok(w.seller.put(`/inbox/${d.dialogId}/seen`, { upTo: first.messages[0].id }));
  assert.deepEqual([(await card(d.dialogId)).unread, (await open(d.dialogId)).newFrom], [1, first.messages[1].id]);
  await Promise.all([seen(d.dialogId), seen(d.dialogId)]);
  assert.deepEqual([(await card(d.dialogId)).unread, await count(), await count(w.other)], [0, a, b + 1]);
  // Старая вкладка сообщила о том, что было на экране раньше: прочитанное новым не становится.
  assert.deepEqual(await ok(w.seller.put(`/inbox/${d.dialogId}/seen`, { upTo: first.messages[0].id })), { changed: false });
  assert.equal((await card(d.dialogId)).unread, 0);
  await ok(w.seller.put(`/inbox/${d.dialogId}/seen`, { upTo: null }));
  assert.deepEqual([(await card(d.dialogId)).marked, (await card(d.dialogId)).unread, await count()], [true, 0, a + 1]);
  assert.ok((await list('unread=1')).items.some((x) => x.id === d.dialogId));
  await seen(d.dialogId);
  assert.ok(!(await list('unread=1')).items.some((x) => x.id === d.dialogId));
  // Коллега взял диалог: чужое новым не считается.
  await says(t, { channel: 'own', account: own, address: `w-${n}`, externalId: 'w-third', text: 'Третье' });
  assert.equal((await card(d.dialogId)).unread, 1);
  await ok(w.other.post(`/inbox/${d.dialogId}/take`));
  assert.deepEqual([(await card(d.dialogId)).unread, (await card(d.dialogId, w.other)).unread > 0], [0, true]);
  // Ответил, значит прочитал.
  await ok(w.other.post(`/inbox/${d.dialogId}/messages`, { text: 'Добрый день' }));
  assert.equal((await card(d.dialogId, w.other)).unread, 0);
});

test('чужое сообщение, чужой диалог и пустой запрос отметить нельзя', async () => {
  const [a, b] = [await client(), await client()];
  assert.equal((await w.seller.put(`/inbox/${a.dialogId}/seen`, { upTo: b.messageId })).status, 404);
  assert.equal((await w.seller.put(`/inbox/${a.dialogId}/seen`, {})).status, 400);
  const stranger = await t.user({ roles: [] });
  for (const url of ['/inbox/unread', '/inbox/filters', `/inbox/alerts/${a.messageId}`, `/inbox/${a.dialogId}/linked`]) assert.equal((await stranger.get(url)).status, 403, url);
  assert.equal((await stranger.put(`/inbox/${a.dialogId}/seen`, { upTo: a.messageId })).status, 403);
  assert.equal((await stranger.post('/inbox/seen')).status, 403);
});

test('автоответ новым диалог не делает, пропущенный звонок делает, всё можно прочитать разом', async () => {
  const d = await client({ auto: true });
  assert.equal((await card(d.dialogId)).unread, 0);
  const c = await says(t, { channel: 'phone', address: '+12025550177', externalId: 'call-w', call: { state: 'ringing' } });
  assert.equal((await card(c.dialogId)).unread, 0);
  await says(t, { channel: 'phone', address: '+12025550177', externalId: 'call-w', call: { state: 'ended', missed: true } });
  assert.equal((await card(c.dialogId)).unread, 1);
  await ok(w.seller.post('/inbox/seen'));
  assert.deepEqual([await count(), (await list('unread=1')).items.length], [0, 0]);
  const fresh = await client();
  assert.equal(await count(), 1);
  await seen(fresh.dialogId);
});

test('новичок не получает всю старую переписку непрочитанной', async () => {
  const fresh = await t.user({ roles: ['lead'], name: 'Новенькая' });
  assert.equal(await count(fresh), 0);
  await client();
  assert.equal(await count(fresh), 1);
});

test('отбор: канал, номер, кто ведёт, не ушло; варианты только открытые', async () => {
  const [a, b] = [await client({ name: 'Отбор А' }), await client({ account: second, name: 'Отбор Б' })];
  const c = await says(t, { channel: 'plain', address: 'filter-1', externalId: 'filter-1', name: 'Отбор В' });
  const ids = async (query: string, who = w.seller) => { const x = await list(`search=${encodeURIComponent('Отбор')}&${query}`, who); return [a, b, c].filter((d) => x.items.some((i) => i.id === d.dialogId)).length; };
  assert.deepEqual([await ids(''), await ids('channel=own'), await ids(`channel=own&account=${second}`), await ids('channel=plain'), await ids('channel=mail')], [3, 2, 1, 1, 0]);
  await ok(w.seller.post(`/inbox/${a.dialogId}/take`));
  assert.deepEqual([await ids(`assignee=${w.seller.id}`), await ids('assignee=none'), await ids(`assignee=${w.other.id}`)], [1, 2, 0]);
  net.answer = () => { throw new Error('обрыв'); };
  await ok(w.seller.post(`/inbox/${c.dialogId}/messages`, { text: 'Не дойдёт' }));
  await settle(t);
  net.answer = null;
  await t.sql`update client_messages set status = 'failed', error = 'Нет связи' where dialog_id = ${c.dialogId} and not incoming`;
  assert.deepEqual([await ids('failed=1'), (await card(c.dialogId)).failed, (await card(a.dialogId)).failed], [1, true, false]);
  // Не ушедшее убрали: отметки больше нет.
  await ok(w.seller.del(`/inbox/messages/${(await open(c.dialogId)).messages.at(-1)!.id}`));
  assert.equal((await card(c.dialogId)).failed, false);
  assert.equal((await w.seller.get('/inbox?assignee=кто-то')).status, 400);
  const f = await ok<InboxFilters>(w.seller.get('/inbox/filters'));
  assert.deepEqual(f.channels.find((x) => x.id === 'own')!.accounts.map((x) => x.name), ['Отдел продаж', 'Сервис']);
  assert.ok(f.people.includes(w.seller.id));
  // Номер отдали одной роли: остальным он и в отборе не виден.
  await ok(t.admin.patch(`/channels/accounts/${second}`, { roleIds: [w.sales] }));
  assert.deepEqual((await ok<InboxFilters>(w.other.get('/inbox/filters'))).channels.find((x) => x.id === 'own')!.accounts, []);
  assert.equal(await ids(`channel=own&account=${second}`, w.other), 0);
  await ok(t.admin.patch(`/channels/accounts/${second}`, { roleIds: [] }));
});

test('поиск ведёт к самому сообщению, в том числе давнему и в закрытом диалоге', async () => {
  const d = await client({ text: 'Нужен сиреневый самовар к пятнице, пожалуйста', name: 'Самоварова' });
  await t.sql`insert into client_messages (dialog_id, contact_id, incoming, text, status, at, created_at) select dialog_id, contact_id, true, 'сообщение ' || i, 'received', at + i * interval '1 second', created_at + i * interval '1 second' from client_messages, generate_series(1, 150) i where id = ${d.messageId}`;
  await ok(w.seller.post(`/inbox/${d.dialogId}/close`));
  assert.equal((await list(`search=${encodeURIComponent('САМОВАР')}`)).items.length, 0);
  const [x] = (await list(`tab=any&search=${encodeURIComponent('САМОВАР')}`)).items;
  assert.equal(x.id, d.dialogId);
  assert.equal(x.hit!.id, d.messageId);
  assert.match(x.hit!.text, /самовар/);
  const page = await open(d.dialogId);
  assert.ok(page.more && !page.messages.some((m) => m.id === d.messageId));
  const old = await ok(w.seller.get(`/inbox/${d.dialogId}/messages?before=${page.messages[0].id}&to=${d.messageId}`));
  assert.equal(old.messages[0].id, d.messageId);
  // Страницы сходятся без дыр и повторов.
  assert.equal(new Set([...old.messages, ...page.messages].map((m: { id: string }) => m.id)).size, 151);
  assert.equal(old.messages.length + page.messages.length, 151);
  assert.equal((await w.seller.get(`/inbox/${d.dialogId}/messages`)).status, 400);
  // По имени диалог тоже находится, но места в переписке у имени нет.
  assert.equal((await list(`tab=any&search=${encodeURIComponent('Самоварова')}`)).items[0].hit, null);
});

test('передать с заметкой: коллега видит её в ленте и в уведомлении, клиент и заявка нет', async () => {
  const d = await client({ name: 'Передача' });
  await seen(d.dialogId, w.other);
  await ok(w.seller.post(`/inbox/${d.dialogId}/take`));
  const body = { userId: w.other.id, note: 'Просит скидку, обещала 5%' };
  await ok(w.seller.post(`/inbox/${d.dialogId}/pass`, body));
  // Нажали дважды: заметка одна.
  await ok(w.seller.post(`/inbox/${d.dialogId}/pass`, body));
  const seenBy = await open(d.dialogId, w.other);
  assert.deepEqual(seenBy.notes.map((x) => [x.userId, x.toUserId, x.text]), [[w.seller.id, w.other.id, body.note]]);
  assert.deepEqual([seenBy.marked, seenBy.assigneeId], [true, w.other.id]);
  assert.ok((await t.sql`select text from notifications where user_id = ${w.other.id}`).some((x) => x.text.includes('Просит скидку')));
  await settle(t);
  assert.ok(!net.sent.some((m) => m.text.includes('скидку')));
  assert.equal((await t.sql`select 1 from client_messages where text like '%скидку%'`).length, 0);
  assert.equal((await w.seller.post(`/inbox/${d.dialogId}/pass`, { userId: w.other.id, note: 'д'.repeat(2001) })).status, 400);
  // Команде и без заметки, как раньше.
  await ok(w.other.post(`/inbox/${d.dialogId}/pass`, { teamId: null, userId: null }));
  assert.equal((await open(d.dialogId)).notes.length, 1);
});

const row = async (data: Record<string, unknown>) => (await ok(w.seller.post(`/bases/${w.clients}/rows`, { data }))).row.id as string;
const removes = (roleId: string, remove: string) => ok(t.admin.put('/grants', { roleId, object: 'base', objectId: w.clients, rights: { view: 'all', create: true, edit: 'all', remove, import: false, export: false, hidden: [], readonly: [] } }));

test('два клиента становятся одним: переписка, карточка, заметки и непрочитанное сходятся', async () => {
  const [a, b] = [await client({ name: 'Анна' }), await says(t, { channel: 'plain', address: 'twin', externalId: 'twin', name: 'Анна П.' })];
  const [x, y] = [await row({ [w.F.name]: 'Анна' }), await row({ [w.F.name]: 'Анна Петрова', [w.F.phone]: '+1 202 555 01 88' })];
  await ok(w.seller.post(`/inbox/${a.dialogId}/row`, { rowId: x }));
  await ok(w.seller.post(`/inbox/${b.dialogId}/row`, { rowId: y }));
  await ok(w.seller.post(`/inbox/${b.dialogId}/pass`, { userId: w.seller.id, note: 'Это та же Анна' }));
  await seen(a.dialogId);
  // Удалять строки нельзя: не объединяется ничего, и диалог остаётся на месте.
  const no = await w.seller.post(`/inbox/${a.dialogId}/merge`, { dialogId: b.dialogId, rows: true });
  assert.equal(no.status, 403);
  assert.equal((await open(b.dialogId)).row!.id, y);
  await removes(w.sales, 'all');
  await ok(w.seller.post(`/inbox/${a.dialogId}/merge`, { dialogId: b.dialogId, rows: true }));
  const d = await open(a.dialogId);
  assert.deepEqual([d.contacts.length, d.messages.length, d.row!.id, d.row!.data[w.F.name], d.notes.length, d.marked], [2, 2, x, 'Анна', 1, true]);
  assert.match(String(d.row!.data[w.F.phone]), /5550188/);
  assert.equal((await w.seller.get(`/inbox/${b.dialogId}`)).status, 404);
  // Второй раз сводить уже нечего.
  assert.equal((await w.seller.post(`/inbox/${a.dialogId}/merge`, { dialogId: b.dialogId, rows: true })).status, 404);
  assert.equal((await w.seller.post(`/inbox/${a.dialogId}/merge`, { dialogId: a.dialogId })).status, 404);
  // Вторая карточка в корзине базы, её можно вернуть.
  await ok(w.seller.post(`/rows/${y}/restore`));
  await removes(w.sales, 'none');
});

test('диалоги одного клиента подсказываются друг другу, разведённые вручную нет', async () => {
  const x = await row({ [w.F.name]: 'Двойников' });
  const [a, b] = [await client({ name: 'Двойников' }), await client({ account: second, name: 'Д. Двойников' })];
  for (const d of [a, b]) await ok(w.seller.post(`/inbox/${d.dialogId}/row`, { rowId: x }));
  assert.deepEqual((await open(a.dialogId)).twins.map((z) => [z.id, z.joins]), [[b.dialogId, true]]);
  await ok(w.seller.post(`/inbox/${a.dialogId}/merge`, { dialogId: b.dialogId }));
  const { id } = await ok(w.seller.post(`/inbox/${a.dialogId}/split`, { contactId: (await open(a.dialogId)).contacts.find((c) => c.account === 'Сервис')!.id }));
  assert.deepEqual((await open(a.dialogId)).twins, []);
  assert.equal((await open(id)).twins.length, 0);
});

test('рядом с диалогом сделки клиента: только открытые базы и строки', async () => {
  const deals = (await ok(t.admin.post('/bases', { name: 'Сделки', fields: [{ name: 'Название', type: 'text' }] }))).id;
  const link = (await ok(t.admin.post(`/bases/${deals}/fields`, { name: 'Клиент', type: 'link', linkBaseId: w.clients }))).id;
  const stage = (await ok(t.admin.post(`/bases/${deals}/fields`, { name: 'Этап', type: 'list', options: [{ id: 'new', label: 'Новая', color: 'blue' }] }))).id;
  const title = (await t.sql`select id from fields where base_id = ${deals} and name = 'Название'`)[0].id;
  const fresh = (await t.sql`select config -> 'options' -> 0 ->> 'id' as id from fields where id = ${stage}`)[0].id;
  const x = await row({ [w.F.name]: 'Покупатель' });
  await ok(t.admin.post(`/bases/${deals}/rows`, { data: { [title]: 'Окна', [link]: [x], [stage]: fresh } }));
  const d = await client({ name: 'Покупатель' });
  const linked = () => ok<LinkedBase[]>(w.seller.get(`/inbox/${d.dialogId}/linked`));
  assert.deepEqual(await linked(), []);
  await ok(w.seller.post(`/inbox/${d.dialogId}/row`, { rowId: x }));
  // База сделок этой роли не открыта.
  assert.deepEqual(await linked(), []);
  await ok(t.admin.put('/grants', { roleId: w.sales, object: 'base', objectId: deals, rights: { view: 'all', create: true, edit: 'all', remove: 'none', import: false, export: false, hidden: [], readonly: [] } }));
  const [b] = await linked();
  assert.deepEqual([b.name, b.create, b.field, b.rows.map((r) => [r.title, r.status])], ['Сделки', true, link, [['Окна', { text: 'Новая', color: 'blue' }]]]);
  await ok(t.admin.put('/grants', { roleId: w.sales, object: 'base', objectId: deals, rights: { view: 'all', create: false, edit: 'none', remove: 'none', import: false, export: false, hidden: [link], readonly: [] } }));
  assert.deepEqual(await linked(), []);
});

test('звук: тем, кому отвечать, один раз на сообщение; отказался от уведомлений, тихо', async () => {
  const d = await client({ name: 'Звонкая' });
  await ok(w.seller.post(`/inbox/${d.dialogId}/take`));
  await settle(t);
  pushed.length = 0;
  const m = await says(t, { channel: 'own', account: own, address: `w-${n}`, externalId: 'bell', text: 'Вы здесь?' });
  await settle(t);
  const rings = () => pushed.filter((p) => p.topic === `client:${m.messageId}`);
  await soon(() => rings().length > 0);
  assert.deepEqual(rings().map((p) => p.userIds), [[w.seller.id]]);
  assert.deepEqual(await ok(w.seller.get(`/inbox/alerts/${m.messageId}`)), { dialogId: d.dialogId, name: 'Звонкая', text: 'Вы здесь?', channel: 'own' });
  await ok(w.seller.put('/cabinet/notices', { muted: ['client'] }));
  const quiet = await says(t, { channel: 'own', account: own, address: `w-${n}`, externalId: 'bell-2', text: 'Ау' });
  await settle(t);
  assert.ok(!pushed.some((p) => p.topic === `client:${quiet.messageId}`));
  await ok(w.seller.put('/cabinet/notices', { muted: [] }));
  await soon(() => pushed.at(-1)?.topic === `inbox:${d.dialogId}`);
  // Автоответ и наше сообщение с телефона не звенят.
  const auto = await says(t, { channel: 'own', account: own, address: `w-${n}`, externalId: 'bell-3', text: 'Я в отпуске', auto: true });
  const mine = await says(t, { channel: 'own', account: own, address: `w-${n}`, externalId: 'bell-4', text: 'Отвечаю с телефона', out: true });
  await settle(t);
  assert.ok(!pushed.some((p) => p.topic === `client:${auto.messageId}` || p.topic === `client:${mine.messageId}`));
  assert.equal((await w.seller.get(`/inbox/alerts/${mine.messageId}`)).status, 404);
  // Открыл диалог: уведомление в колокольчике прочитано, и о следующем сообщении он снова скажет.
  await seen(d.dialogId);
  assert.equal((await t.sql`select 1 from notifications where user_id = ${w.seller.id} and link = ${`/inbox/${d.dialogId}`} and kind = 'client' and read_at is null`).length, 0);
});

test('скрытый телефон не утекает в уведомление браузера, поиск и подсказки', async () => {
  await ok(t.admin.patch(`/fields/${w.F.phone}`, { mask: 4 }));
  const d = await says(t, { channel: 'cloud', address: '12025550199', name: '', externalId: 'mask-1', text: 'Добрый день' });
  const alert = await ok(w.seller.get(`/inbox/alerts/${d.messageId}`));
  const page = await open(d.dialogId);
  assert.ok(!JSON.stringify([alert, page, await list('tab=any')]).includes('2025550199'), JSON.stringify(alert));
  assert.match(alert.name, /•.*01 99$/);
  await ok(t.admin.patch(`/fields/${w.F.phone}`, { mask: null }));
});

test('привычки: как решила компания, пока человек не выбрал сам', async () => {
  const mine = () => ok<InboxHabits>(w.seller.get('/inbox/mine'));
  assert.deepEqual(await mine(), { enter: 'ctrl', sound: true, popup: false });
  for (const [id, value] of [['replyEnter', 'enter'], ['clientSound', false]] as const) await ok(t.admin.put(`/choices/${id}`, { value }));
  assert.deepEqual(await mine(), { enter: 'enter', sound: false, popup: false });
  assert.deepEqual(await ok(w.seller.put('/inbox/mine', { enter: 'ctrl', popup: true })), { enter: 'ctrl', sound: false, popup: true });
  assert.deepEqual(await ok(w.seller.put('/inbox/mine', { enter: null })), { enter: 'enter', sound: false, popup: true });
  assert.equal((await w.seller.put('/inbox/mine', { enter: 'пробел' })).status, 400);
  for (const [id, value] of [['replyEnter', 'ctrl'], ['clientSound', true]] as const) await ok(t.admin.put(`/choices/${id}`, { value }));
  // Клавиша нужна и тому, у кого «Входящих» нет: поле ввода общее с обсуждениями.
  const stranger = await t.user({ roles: [] });
  assert.equal((await ok<InboxHabits>(stranger.get('/inbox/mine'))).enter, 'ctrl');
});

test('ИИ-агент и программа делают то же самое', async () => {
  const key = await makeKey(t, w.seller, { scopes: all('remove', 'inbox', 'bases') });
  const d = await client({ name: 'Агентова', text: 'Есть вопрос' });
  const [found] = (await key.ok('dialogs.find', { search: 'Агентова', unread: true, channel: 'own', account: own, person: null })).items;
  assert.deepEqual([found.id, found.unread, found.failed], [d.dialogId, 1, false]);
  assert.equal((await key.call('dialogs.find', { account: own })).status, 400);
  await key.ok('dialogs.get', { dialog: d.dialogId });
  // Программа прочитала переписку, но человек её ещё не видел.
  assert.equal((await card(d.dialogId)).unread, 1);
  await key.ok('dialogs.change', { dialog: d.dialogId, seen: true });
  assert.equal((await card(d.dialogId)).unread, 0);
  assert.equal((await key.call('dialogs.change', { dialog: d.dialogId, note: 'Без адресата' })).status, 400);
  await key.ok('dialogs.change', { dialog: d.dialogId, team: 'Команда 2', note: 'Возьмите, пожалуйста' });
  const page = await key.ok('dialogs.get', { dialog: d.dialogId });
  assert.deepEqual(page.notes.map((x: { text: string; to: { name: string } }) => [x.text, x.to.name]), [['Возьмите, пожалуйста', 'Команда 2']]);
  const b = await client({ name: 'Агентова 2' });
  await key.ok('dialogs.merge', { dialog: d.dialogId, from: b.dialogId, cards: true });
  assert.equal((await open(d.dialogId)).contacts.length, 2);
});

test('заготовки по «/»: сначала по названию, потом по тексту, «ё» и порядок слов не важны', () => {
  const list = [{ name: 'Адрес', text: 'Мы работаем с девяти' }, { name: 'Часы работы', text: 'Каждый день' }, { name: 'Работы нет', text: 'Извините' }, { name: 'Счёт', text: 'Счет во вложении' }];
  const names = (typed: string) => findReplies(list, typed).map((x) => x.name);
  assert.deepEqual(names(''), ['Адрес', 'Часы работы', 'Работы нет', 'Счёт']);
  assert.deepEqual(names('работ'), ['Работы нет', 'Часы работы', 'Адрес']);
  assert.deepEqual(names('работы часы'), ['Часы работы']);
  assert.deepEqual(names('СЧЕТ'), ['Счёт']);
  assert.deepEqual(names('скидка'), []);
});

test('слитые каналом диалоги не теряют непрочитанное', async () => {
  const [a, b] = [await client(), await client()];
  await seen(a.dialogId);
  await seen(b.dialogId);
  await says(t, { channel: 'own', account: own, address: `w-${n}`, externalId: 'merge-new', text: 'Ещё вопрос' });
  await t.sql.begin((tx) => mergeDialogs(tx, b.dialogId, a.dialogId));
  assert.ok((await list('unread=1')).items.some((x) => x.id === a.dialogId));
});

test('клиент в карточке под своим именем: так он назван в списке, и по этому имени его находят', async () => {
  const d = await client({ name: 'kotik_2007' });
  const row = (await ok(t.admin.post(`/bases/${w.clients}/rows`, { data: { [w.F.name]: 'Мария Лебедева' } }))).row.id;
  await ok(w.seller.post(`/inbox/${d.dialogId}/row`, { rowId: row }));
  assert.deepEqual([(await card(d.dialogId)).name, (await open(d.dialogId)).name], ['Мария Лебедева', 'Мария Лебедева']);
  for (const q of ['лебедева', 'kotik']) assert.ok((await list(`tab=any&search=${encodeURIComponent(q)}`)).items.some((x) => x.id === d.dialogId), q);
  // База сотруднику закрыта: имя из неё он не узнаёт ни в списке, ни поиском.
  const rights = { view: 'all', create: true, edit: 'all', remove: 'none', import: false, export: false, hidden: [], readonly: [] };
  const grant = (view: string) => ok(t.admin.put('/grants', { roleId: w.sales, object: 'base', objectId: w.clients, rights: view === 'none' ? { ...rights, view, create: false, edit: 'none' } : rights }));
  await grant('none');
  try {
    assert.equal((await card(d.dialogId)).name, 'kotik_2007');
    assert.ok(!(await list(`tab=any&search=${encodeURIComponent('лебедева')}`)).items.some((x) => x.id === d.dialogId));
  } finally {
    await grant('all');
  }
});

test('ответ не ушёл: клиент снова ждёт с того же времени, а повтор его отпускает', async () => {
  const d = await client({ text: 'Вы работаете?' });
  const since = (await card(d.dialogId)).waitingSince;
  assert.ok(since);
  net.answer = () => { throw new ChannelError('Такого собеседника больше нет', { fatal: true }); };
  try {
    await ok(w.seller.post(`/inbox/${d.dialogId}/messages`, { text: 'Да, до восьми' }));
    assert.equal((await card(d.dialogId, w.seller, 'tab=all')).waitingSince, null, 'ответ в пути: отвечать пока не нужно');
    await settle(t);
  } finally {
    net.answer = null;
  }
  const lost = await card(d.dialogId, w.seller, 'tab=waiting');
  assert.deepEqual([lost.failed, lost.waitingSince], [true, since], 'диалог вернулся в «Без ответа» на своё место');
  const mine = (await open(d.dialogId)).messages.at(-1)!;
  assert.equal(mine.status, 'failed');
  await ok(w.seller.post(`/inbox/messages/${mine.id}/retry`));
  await settle(t);
  const sent = await card(d.dialogId, w.seller, 'tab=all');
  assert.deepEqual([sent.failed, sent.waitingSince], [false, null]);
  // Вторая неудача после доставленного ответа ожидания не возвращает: клиенту уже ответили.
  net.answer = () => { throw new ChannelError('Такого собеседника больше нет', { fatal: true }); };
  try {
    await ok(w.seller.post(`/inbox/${d.dialogId}/messages`, { text: 'И ещё одно' }));
    await settle(t);
  } finally {
    net.answer = null;
  }
  assert.equal((await card(d.dialogId, w.seller, 'tab=all')).waitingSince, null);
});

test('«Без ответа»: сначала у кого кончается срок, потом кто дольше ждёт, вышедший срок в конце', async () => {
  const cloud = await connectOne(t, 'cloud', 'Со сроком');
  const at = async (address: string, hours: number, left: number | null) => {
    const d = await says(t, { channel: left === null ? 'own' : 'cloud', account: left === null ? own : cloud, address, externalId: `q-${address}`, name: `Очередь ${address}` });
    await t.sql`update dialogs set waiting_since = now() - make_interval(hours => ${hours}) where id = ${d.dialogId}`;
    if (left !== null) await t.sql`update contacts set until = now() + make_interval(hours => ${left}) where dialog_id = ${d.dialogId}`;
    return d.dialogId;
  };
  const late = await at('+12025550141', 30, -6);
  const old = await at('q-old', 10, null);
  const soon = await at('+12025550142', 22, 2);
  const fresh = await at('q-new', 1, null);
  const order = (await list(`tab=waiting&account=`)).items.map((x) => x.id).filter((id) => [late, old, soon, fresh].includes(id));
  assert.deepEqual(order, [soon, old, fresh, late]);
});

test('передать можно тому, у кого есть «Входящие»: остальных в списке нет', async () => {
  const d = await client();
  const nobody = await t.user({ roles: [], name: 'Без входящих' });
  const { ids, strangers } = await ok<Takers>(w.seller.get(`/inbox/${d.dialogId}/takers`));
  assert.deepEqual(strangers, []);
  assert.ok(ids.includes(w.seller.id) && ids.includes(w.other.id) && !ids.includes(nobody.id));
  assert.equal((await nobody.get(`/inbox/${d.dialogId}/takers`)).status, 403);
  assert.equal((await w.seller.post(`/inbox/${d.dialogId}/pass`, { userId: nobody.id, teamId: null, note: '' })).status, 400);
  await ok(w.seller.post(`/inbox/${d.dialogId}/pass`, { userId: w.other.id, teamId: null, note: '' }));
});

test('номер открыт не всем: о том, кто увидит переписку впервые, сказано до передачи', async () => {
  const shut = await connectOne(t, 'own', 'Только продажам', { roleIds: [w.sales] });
  const d = await says(t, { channel: 'own', account: shut, address: 'takers-1', externalId: 'takers-1', name: 'Закрытый клиент' });
  const { ids, strangers } = await ok<Takers>(w.seller.get(`/inbox/${d.dialogId}/takers`));
  assert.ok(ids.includes(w.other.id) && strangers.includes(w.other.id) && !strangers.includes(w.seller.id));
  assert.equal((await w.other.get(`/inbox/${d.dialogId}`)).status, 404);
  await ok(w.seller.post(`/inbox/${d.dialogId}/pass`, { userId: w.other.id, teamId: null, note: '' }));
  assert.equal((await w.other.get(`/inbox/${d.dialogId}`)).status, 200);
});

test('сообщение без слов: в списке, уведомлении и цитате сказано, что прислали', async () => {
  const sent = async (...files: [string, string][]) => {
    const ids: string[] = [];
    for (const [name, mime] of files) ids.push(await upload(t, t.admin, name, mime));
    const d = await client({ text: '', files: ids });
    return [(await card(d.dialogId)).lastText, (await ok<{ text: string }>(w.seller.get(`/inbox/alerts/${d.messageId}`))).text, d] as const;
  };
  assert.deepEqual((await sent(['a.jpg', 'image/jpeg'])).slice(0, 2), ['Фото', 'Фото']);
  assert.deepEqual((await sent(['g.ogg', 'audio/ogg'])).slice(0, 2), ['Голосовое', 'Голосовое']);
  assert.deepEqual((await sent(['Счёт № 418.pdf', 'application/pdf'])).slice(0, 2), ['Счёт № 418.pdf', 'Счёт № 418.pdf']);
  const [text, , d] = await sent(['a.jpg', 'image/jpeg'], ['b.jpg', 'image/jpeg']);
  assert.equal(text, 'Фото: 2');
  await ok(w.seller.post(`/inbox/${d.dialogId}/messages`, { text: 'Красиво', replyTo: d.messageId }));
  assert.equal((await open(d.dialogId)).messages.at(-1)!.replyTo!.text, 'Фото: 2');
});
