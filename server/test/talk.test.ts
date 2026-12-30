// Обсуждение внутри, переписка с клиентом и обучение: права, повторы и одновременные действия.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import type { ProcessDef, Step } from '@crm/shared/process';
import { ChannelError, channelsIdle, receive, registerChannel, setStatus, type Incoming, type Outgoing } from '../src/core/channels.ts';
import { publishDef, testApp, upload, type Client, type TestApp } from './talk-kit.ts';

let t: TestApp;
let lead: Client;
let seller: Client;
let second: Client;
let stranger: Client;
let clients: string;
const F: Record<string, string> = {};
const sent: Outgoing[] = [];
let answer: (m: Outgoing) => { externalId?: string } = () => ({ externalId: `out-${sent.length}` });

const LIMITS = { text: 1000, files: 3, fileSize: 10_000_000 };
const from = (m: Partial<Incoming> & { externalId: string }) => t.sql.begin((tx) => receive(tx, { channel: 'chat', address: 'chat-1', name: 'Клиент', text: 'Здравствуйте', ...m })) as unknown as ReturnType<typeof receive>;
const settle = async () => {
  for (let i = 0; i < 3; i++) {
    await t.settle();
    await channelsIdle();
  }
};

before(async () => {
  t = await testApp();
  registerChannel({ id: 'chat', name: 'Чат', icon: 'message-circle', address: 'id', limits: LIMITS, send: async (m) => { sent.push(m); return answer(m); } });
  registerChannel({ id: 'sms', name: 'СМС', icon: 'phone', address: 'phone', limits: LIMITS, first: true, send: async (m) => { sent.push(m); return answer(m); } });
  lead = await t.user({ roles: ['lead'], team: 'Команда 1', name: 'Тимлид Первый' });
  seller = await t.user({ roles: ['junior'], team: 'Команда 1', name: 'Анна' });
  second = await t.user({ roles: ['junior'], team: 'Команда 1', name: 'Анна Петрова' });
  stranger = await t.user({ roles: ['junior'], team: 'Команда 2', name: 'Чужой Человек' });
  const base = await t.admin.post('/bases', { name: 'Покупатели', fields: [{ name: 'Имя', type: 'text' }] });
  assert.equal(base.status, 200, JSON.stringify(base.body));
  clients = base.body.id;
  F.name = (await t.sql`select id from fields where base_id = ${clients}`)[0].id;
  for (const [k, name, type] of [['phone', 'Телефон', 'phone'], ['email', 'Почта', 'email'], ['secret', 'Заметка о клиенте', 'text']]) F[k] = (await t.admin.post(`/bases/${clients}/fields`, { name, type })).body.id;
  assert.ok(F.secret);
  const junior = await t.id('roles', 'junior');
  const ok = async (r: Promise<{ status: number; body: unknown }>) => assert.equal((await r).status, 200, JSON.stringify((await r).body));
  await ok(t.admin.put('/grants', { roleId: junior, object: 'inbox', objectId: '*', rights: { scope: 'own' } }));
  await ok(t.admin.put('/grants', { roleId: junior, object: 'base', objectId: clients, rights: { view: 'all', create: true, edit: 'all', remove: 'none', import: false, export: false, hidden: [F.secret], readonly: [] } }));
  await ok(t.admin.put('/grants', { roleId: junior, object: 'kind', objectId: '*', rights: { start: true, watch: 'none', edit: false } }));
  await t.sql`delete from grants where role_id = ${junior} and object in ('kind', 'process') and object_id <> '*'`;
  await ok(t.admin.put('/inbox/settings', { baseId: clients, phoneField: F.phone, emailField: F.email, assign: { mode: 'manual' } }));
});
after(() => t.close());

const start = async (steps: Step[], extra: Partial<ProcessDef> = {}) => {
  const id = await publishDef(t, steps, extra);
  const r = await t.admin.post(`/processes/${id}/start`, { data: {} });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return { processId: id, requestId: r.body.requestId as string };
};
const task = (id: string, userId: string, more: Partial<Step> = {}): Step => ({ id, kind: 'task', who: { kind: 'user', userId }, action: 'проверяет', form: [], due: null, late: 'remind', watchers: [], ...more }) as Step;

test('обсуждение, файл и имена открыты только тем, кто видит заявку', async () => {
  const { requestId } = await start([task('work', seller.id)]);
  const url = `/talk/requests/${requestId}`;
  const file = await upload(t, seller, 'скан.png', 'image/png');
  const r = await seller.post(url, { text: '@Чужой Человек и @Анна Петрова, посмотрите. @Администратор тоже', files: [file] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.missed.sort(), ['Анна Петрова', 'Чужой Человек'], 'кто не видит заявку, того не упомянуть');
  for (const x of [stranger, second]) {
    for (const call of [() => x.get(url), () => x.post(url, { text: 'можно?' }), () => x.get(`${url}/people`), () => x.post(`${url}/seen`), () => x.get(`/files/${file}`), () => x.del(`/talk/messages/${r.body.id}`)]) assert.equal((await call()).status, 404);
    assert.equal((await t.sql`select 1 from notifications where user_id = ${x.id}`).length, 0, 'упоминание не раскрывает заявку');
  }
  const people = (await seller.get(`${url}/people`)).body.map((p: { name: string }) => p.name);
  assert.ok(people.includes('Анна') && !people.includes('Чужой Человек') && !people.includes('Анна Петрова'));
  // Автор заявки видит и сообщение, и файл. Чужое сообщение не удалить.
  assert.equal((await t.admin.get(`/files/${file}`)).status, 200);
  assert.equal((await t.admin.del(`/talk/messages/${r.body.id}`)).status, 403);
  // Удалили сообщение: текста и файла больше ни у кого нет, но автор может вернуть.
  await seller.del(`/talk/messages/${r.body.id}`);
  const gone = (await t.admin.get(url)).body.messages[0];
  assert.deepEqual([gone.deleted, gone.text, gone.files.length], [true, '', 0]);
  assert.equal((await t.admin.get(`/files/${file}`)).status, 404);
  await seller.post(`/talk/messages/${r.body.id}/restore`);
  assert.equal((await t.admin.get(url)).body.messages[0].files.length, 1);
});

test('упомянутый получает уведомление и подписку, отписавшийся сообщений не получает', async () => {
  const { requestId } = await start([task('work', seller.id)]);
  const url = `/talk/requests/${requestId}`;
  const notes = async (kind: string) => (await t.sql`select 1 from notifications where user_id = ${seller.id} and kind = ${kind} and link like ${`%${requestId}%`}`).length;
  await t.admin.post(url, { text: 'Привет, @анна! Почта anna@анна не упоминание' });
  assert.equal(await notes('mention'), 1);
  assert.equal((await seller.get(url)).body.follows, true);
  assert.equal((await seller.get(url)).body.unread, 1);
  await seller.post(`${url}/seen`);
  assert.equal((await seller.get(url)).body.unread, 0);
  await t.admin.post(url, { text: 'Ещё одно' });
  await t.admin.post(url, { text: 'И ещё' });
  assert.equal(await notes('talk'), 1, 'пока уведомление не прочитано, второе не нужно');
  await t.sql`update notifications set read_at = now()`;
  await seller.put(`${url}/follow`, { on: false });
  await t.admin.post(url, { text: 'После отписки' });
  assert.equal(await notes('talk'), 1);
  const role = (await seller.get(`${url}/people`)).body.find((p: { kind: string; name: string }) => p.kind === 'role');
  assert.ok(role, 'роль того, кто видит заявку, можно упомянуть');
});

test('комментарии строк работают по старым адресам и видны в обсуждении', async () => {
  const row = (await t.admin.post(`/bases/${clients}/rows`, { data: { [F.name]: 'Комментарии' } })).body.row;
  assert.equal((await seller.post(`/rows/${row.id}/comments`, { text: 'Позвонить завтра' })).status, 200);
  const [c] = (await t.admin.get(`/rows/${row.id}/comments`)).body;
  assert.deepEqual([c.text, c.userId], ['Позвонить завтра', seller.id]);
  assert.equal((await t.admin.get(`/talk/rows/${row.id}`)).body.messages[0].text, 'Позвонить завтра');
  assert.equal((await t.admin.del(`/comments/${c.id}`)).status, 403);
  assert.equal((await seller.del(`/comments/${c.id}`)).status, 200);
  assert.equal((await t.admin.get(`/rows/${row.id}/comments`)).body.length, 0);
  // Комментарий, написанный до обновления, переезжает самой миграцией.
  await t.sql`insert into row_comments (row_id, user_id, text) values (${row.id}, ${seller.id}, 'Старый комментарий')`;
  const file = readFileSync(new URL('../migrations/350_talk.sql', import.meta.url), 'utf8');
  await t.sql.unsafe(file.slice(file.indexOf('insert into talk_messages')).replace(/;\s*$/, ' on conflict do nothing;'));
  assert.deepEqual((await t.admin.get(`/rows/${row.id}/comments`)).body.map((x: { text: string }) => x.text), ['Старый комментарий']);
});

test('повтор входящего не создаёт второе сообщение и второй диалог, даже одновременно', async () => {
  const list = await Promise.all(Array.from({ length: 8 }, () => from({ address: 'dup', externalId: 'm1' })));
  assert.equal(list.filter((x) => !x.repeated).length, 1);
  assert.equal(new Set(list.map((x) => x.dialogId)).size, 1);
  await Promise.all([from({ address: 'dup', externalId: 'm2' }), from({ address: 'dup', externalId: 'm3' })]);
  const [{ n }] = await t.sql<{ n: number }[]>`select count(*) as n from client_messages where dialog_id = ${list[0].dialogId}`;
  assert.equal(n, 3);
  await assert.rejects(from({ channel: 'нет такого', externalId: 'x' }), /Канала/);
});

test('два сотрудника берут один диалог: достаётся одному, остальным он закрыт', async () => {
  const { dialogId } = await from({ address: 'race', externalId: 'r1', text: 'Есть кто?' });
  await settle();
  const rest = await Promise.all([seller, second].map((x) => x.post(`/inbox/${dialogId}/take`)));
  assert.deepEqual(rest.map((r) => r.status).sort(), [200, 409]);
  const [winner, loser] = rest[0].status === 200 ? [seller, second] : [second, seller];
  assert.equal((await winner.get(`/inbox/${dialogId}`)).body.assigneeId, winner.id);
  for (const call of [() => loser.get(`/inbox/${dialogId}`), () => loser.post(`/inbox/${dialogId}/messages`, { text: 'Я отвечу' }), () => loser.post(`/inbox/${dialogId}/close`), () => loser.post(`/inbox/${dialogId}/pass`, { userId: loser.id })]) assert.equal((await call()).status, 404);
  assert.equal((await lead.get('/inbox')).status, 403, 'без права раздел закрыт');
  assert.equal((await winner.post(`/inbox/${dialogId}/pass`, { userId: lead.id })).status, 400, 'передать можно только тому, у кого есть право');
  assert.equal((await winner.post(`/inbox/${dialogId}/pass`, { userId: loser.id })).status, 200);
  assert.equal((await winner.get(`/inbox/${dialogId}`)).status, 404);
});

test('внутреннее сообщение и его файл клиенту не уходят никаким способом', async () => {
  const { dialogId } = await from({ address: 'leak', externalId: 'l1' });
  await seller.post(`/inbox/${dialogId}/take`);
  const { requestId } = (await seller.post(`/inbox/${dialogId}/requests`, { processId: await publishDef(t, [task('work', seller.id)]), data: {} })).body;
  assert.ok(requestId);
  const before = sent.length;
  const secret = await upload(t, seller, 'внутреннее.png', 'image/png');
  const inner = (await seller.post(`/talk/requests/${requestId}`, { text: 'Клиент проблемный, скидку не давать', files: [secret] })).body.id;
  await settle();
  assert.equal(sent.length, before);
  assert.equal((await seller.post(`/inbox/messages/${inner}/retry`)).status, 404);
  assert.equal((await seller.post(`/inbox/${dialogId}/messages`, { replyTo: inner, text: 'Ответ' })).status, 400);
  assert.equal((await seller.post(`/inbox/request/${requestId}`, { replyTo: inner, text: 'Ответ' })).status, 400);
  for (const files of [[secret], [inner]]) {
    assert.equal((await seller.post(`/inbox/${dialogId}/messages`, { files })).status, 400);
    assert.equal((await seller.post(`/inbox/request/${requestId}`, { text: 'Вот', files })).status, 400);
  }
  // Файл перевесили на новое сообщение обсуждения: он всё равно остаётся внутренним.
  await seller.post(`/talk/requests/${requestId}`, { files: [secret] });
  assert.equal((await seller.post(`/inbox/${dialogId}/messages`, { files: [secret] })).status, 400);
  // Обычный ответ уходит, и внутреннего текста в нём нет.
  assert.equal((await seller.post(`/inbox/request/${requestId}`, { text: 'Добрый день!' })).status, 200);
  await settle();
  assert.deepEqual(sent.slice(before).map((m) => [m.address, m.text]), [['leak', 'Добрый день!']]);
  assert.ok(!JSON.stringify((await seller.get(`/inbox/${dialogId}`)).body.messages).includes('проблемный'));
  assert.ok(!JSON.stringify((await seller.get(`/talk/requests/${requestId}`)).body).includes('Добрый день'));
});

test('кто видит только заявку, читает переписку о ней, а не всю историю клиента', async () => {
  const { dialogId } = await from({ address: 'scope', externalId: 's1', text: 'Старый разговор про долги' });
  await seller.post(`/inbox/${dialogId}/messages`, { text: 'Разобрались' });
  await settle();
  await from({ address: 'scope', externalId: 's2', text: 'Хочу купить' });
  await settle();
  const { requestId } = (await seller.post(`/inbox/${dialogId}/requests`, { processId: await publishDef(t, [task('work', lead.id)]), data: {} })).body;
  const page = (await lead.get(`/inbox/request/${requestId}`)).body;
  assert.deepEqual(page.messages.map((m: { text: string }) => m.text), ['Хочу купить']);
  assert.deepEqual([page.dialogId, page.contacts[0].address, page.canWrite], [null, '', true]);
  assert.equal((await stranger.get(`/inbox/request/${requestId}`)).status, 404);
});

test('ответ клиента двигает заявку один раз и становится полем', async () => {
  const ask: Step = { id: 'ask', kind: 'message', text: 'Какой размер? {{client.name}}', files: [], wait: true, reply: { id: 'size', name: 'Размер', type: 'text' }, due: null };
  const processId = await publishDef(t, [ask, { ...ask, id: 'ask2', text: 'Какой цвет?', reply: { id: 'color', name: 'Цвет', type: 'text' } }, task('work', seller.id)], { start: { kind: 'client', channels: ['chat'], words: ['купить'], on: 'any', baseId: null } });
  await from({ address: 'flow', externalId: 'f0', text: 'Просто вопрос' });
  await settle();
  const list = () => t.sql<{ id: string; data: Record<string, string>; status: string }[]>`select id, data, status from requests where process_id = ${processId}`;
  assert.equal((await list()).length, 0, 'слово не подошло');
  await from({ address: 'flow', externalId: 'f1', text: 'Хочу КУПИТЬ куртку' });
  await settle();
  assert.equal(sent.at(-1)!.text, 'Какой размер? Клиент');
  // Одно и то же сообщение прислали дважды, а автоответ ответом не считается.
  await from({ address: 'flow', externalId: 'f2', text: 'Я в отпуске', auto: true });
  await Promise.all([from({ address: 'flow', externalId: 'f3', text: 'XL' }), from({ address: 'flow', externalId: 'f3', text: 'XL' })]);
  await settle();
  const [r, ...rest] = await list();
  assert.equal(rest.length, 0, 'ответ не запустил вторую заявку');
  assert.deepEqual(r.data, { size: 'XL' });
  assert.equal(sent.at(-1)!.text, 'Какой цвет?');
  await from({ address: 'flow', externalId: 'f4', text: 'Синий, хочу купить' });
  await from({ address: 'flow', externalId: 'f5', text: 'И ещё одну купить' });
  await settle();
  assert.deepEqual((await list()).map((x) => x.data), [{ size: 'XL', color: 'Синий, хочу купить' }]);
  assert.equal((await t.sql`select 1 from tasks where request_id = ${r.id} and status = 'open'`).length, 1);
});

test('клиент не ответил в срок: заявка идёт дальше и ничего не отправляет второй раз', async () => {
  const { dialogId } = await from({ address: 'late', externalId: 't1' });
  await seller.post(`/inbox/${dialogId}/take`);
  const ask: Step = { id: 'ask', kind: 'message', text: 'Ждём ответа', files: [], wait: true, reply: { id: 'a', name: 'Ответ', type: 'long' }, due: { n: 1, unit: 'hour' } };
  const { requestId } = (await seller.post(`/inbox/${dialogId}/requests`, { processId: await publishDef(t, [ask, task('work', seller.id)]), data: {} })).body;
  await settle();
  const n = sent.length;
  await t.sql`update timers set fire_at = now() where request_id = ${requestId}`;
  await settle();
  assert.equal(sent.length, n);
  const [r] = await t.sql`select steps, status from requests where id = ${requestId}`;
  assert.deepEqual([r.status, r.steps.ask.replied], ['active', false]);
  assert.equal((await t.sql`select 1 from tasks where request_id = ${requestId}`).length, 1);
});

test('сбой канала повторяется, отказ виден и повторяется человеком, порядок сохраняется', async () => {
  const { dialogId } = await from({ address: 'fail', externalId: 'e1' });
  await seller.post(`/inbox/${dialogId}/take`);
  let calls = 0;
  answer = () => {
    calls++;
    if (calls === 1) throw new Error('обрыв');
    throw new ChannelError('Клиент заблокировал бота', { fatal: true });
  };
  const n = sent.length;
  const first = (await seller.post(`/inbox/${dialogId}/messages`, { text: 'раз' })).body.id;
  await seller.post(`/inbox/${dialogId}/messages`, { text: 'два' });
  await settle();
  assert.deepEqual(sent.slice(n).map((m) => m.text), ['раз'], 'второе ждёт, пока решится судьба первого');
  const status = async (id: string) => (await t.sql`select status, error from client_messages where id = ${id}`)[0];
  assert.equal((await status(first)).status, 'queued');
  await t.sql`update client_messages set next_at = now() where id = ${first}`;
  await settle();
  assert.deepEqual({ ...(await status(first)) }, { status: 'failed', error: 'Клиент заблокировал бота' });
  assert.ok((await t.sql`select 1 from notifications where user_id = ${seller.id} and kind = 'error'`).length);
  answer = () => ({ externalId: `ok-${sent.length}` });
  assert.equal((await seller.post(`/inbox/messages/${first}/retry`)).status, 200);
  await settle();
  const [m] = await t.sql`select status, external_id from client_messages where id = ${first}`;
  assert.equal(m.status, 'sent');
  const mark = (s: 'delivered' | 'read') => t.sql.begin((tx) => setStatus(tx, { channel: 'chat', externalId: m.external_id, status: s }));
  await mark('read');
  await mark('delivered');
  assert.equal((await status(first)).status, 'read', 'статус назад не идёт');
  assert.equal((await seller.post(`/inbox/messages/${first}/retry`)).status, 400, 'дошедшее второй раз не отправить');
});

test('клиент находится по подтверждённому телефону, неподтверждённый только подсказка', async () => {
  assert.equal((await t.admin.put('/choices/phoneCountry', { value: 'KZ' })).status, 200);
  const row = (await t.admin.post(`/bases/${clients}/rows`, { data: { [F.name]: 'Ольга', [F.phone]: '8 (701) 555-44-33', [F.secret]: 'должник' } })).body.row;
  const a = await from({ channel: 'sms', address: '+7 701 555 44 33', externalId: 'p1' });
  await seller.post(`/inbox/${a.dialogId}/take`);
  const seen = (await seller.get(`/inbox/${a.dialogId}`)).body;
  assert.deepEqual([seen.row, seen.similar[0]?.id], [null, row.id]);
  const b = await from({ address: 'tg-olga', externalId: 'p2', confirmed: { phone: '87015554433' } });
  assert.notEqual(a.dialogId, b.dialogId, 'номер в первом канале не подтверждён');
  assert.equal((await t.admin.get(`/inbox/${b.dialogId}`)).body.row.id, row.id);
  const c = await from({ channel: 'sms', address: '+77015554433', externalId: 'p3', confirmed: { phone: '+77015554433' } });
  assert.equal(c.dialogId, b.dialogId, 'подтверждённый телефон свёл диалоги');
  const split = await t.admin.post(`/inbox/${b.dialogId}/split`, { contactId: (await t.sql`select id from contacts where channel = 'sms' and address = '77015554433'`)[0].id });
  assert.equal(split.status, 200, JSON.stringify(split.body));
  assert.equal((await from({ channel: 'sms', address: '+77015554433', externalId: 'p4', confirmed: { phone: '+77015554433' } })).dialogId, split.body.id, 'разделённое вручную само не сводится');
  // Незнакомого клиента заводят одной кнопкой.
  const d = await from({ channel: 'sms', address: '+77770001122', name: 'Новый', externalId: 'p5' });
  await seller.post(`/inbox/${d.dialogId}/take`);
  const made = await seller.post(`/inbox/${d.dialogId}/row`, {});
  assert.equal(made.status, 200, JSON.stringify(made.body));
  assert.equal((await t.admin.get(`/rows/${made.body.rowId}`)).body.row.data[F.phone], '77770001122');
});

test('заготовка со скрытым полем не отправляется', async () => {
  const ids = await Promise.all([['Открытая', `Здравствуйте, {{client.${F.name}}}!`], ['Скрытая', `Мы помним: {{client.${F.secret}}}`]].map(async ([name, text]) => (await t.admin.post('/inbox/replies', { name, text })).body.id));
  assert.equal((await t.admin.post('/inbox/replies', { name: 'Чужая', text: '{{client.nope}}' })).status, 400);
  const row = (await t.admin.post(`/bases/${clients}/rows`, { data: { [F.name]: 'Пётр', [F.secret]: 'жалобщик' } })).body.row;
  const { dialogId } = await from({ address: 'tpl', externalId: 'z1' });
  await seller.post(`/inbox/${dialogId}/take`);
  assert.equal((await seller.post(`/inbox/${dialogId}/row`, { rowId: row.id })).status, 200);
  const n = sent.length;
  for (const r of [await seller.post(`/inbox/${dialogId}/messages`, { templateId: ids[1] }), await seller.post(`/inbox/replies/${ids[1]}/fill`, { dialogId })]) {
    assert.equal(r.status, 403);
    assert.ok(!JSON.stringify(r.body).includes('жалобщик') && !JSON.stringify(r.body).includes('Заметка'));
  }
  assert.equal((await seller.post(`/inbox/${dialogId}/messages`, { text: `{{client.${F.secret}}}` })).status, 400);
  assert.equal((await seller.post(`/inbox/${dialogId}/messages`, { templateId: ids[0] })).status, 200);
  await settle();
  assert.deepEqual(sent.slice(n).map((m) => m.text), ['Здравствуйте, Пётр!']);
});

test('новые диалоги распределяются по кругу, звонок показывается тому, кому звонят', async () => {
  const roleId = await t.id('roles', 'junior');
  await t.admin.put('/inbox/settings', { baseId: clients, phoneField: F.phone, emailField: F.email, assign: { mode: 'round', roleId } });
  const got: string[] = [];
  for (let i = 0; i < 6; i++) {
    const { dialogId } = await from({ address: `round-${i}`, externalId: 'q' });
    await settle();
    got.push((await t.sql`select assignee_id from dialogs where id = ${dialogId}`)[0].assignee_id);
  }
  assert.deepEqual(got.slice(0, 3).sort(), [seller.id, second.id, stranger.id].sort());
  assert.deepEqual(got.slice(3), got.slice(0, 3));
  const call = (over: object) => from({ channel: 'phone', address: '+77012223344', externalId: 'call-1', text: '', call: { state: 'ringing', userIds: [lead.id], ...over } });
  const { messageId, dialogId } = await call({});
  assert.equal((await lead.get(`/inbox/calls/${messageId}`)).body.address, '77012223344');
  assert.equal((await second.get(`/inbox/calls/${messageId}`)).status, (await second.get(`/inbox/${dialogId}`)).status === 200 ? 200 : 404);
  // Номер звонящего можно подделать: строка с ним только подсказка, сама она к диалогу не привязывается.
  assert.equal((await t.admin.post(`/bases/${clients}/rows`, { data: { [F.name]: 'Звонивший', [F.phone]: '+77012223344' } })).status, 200);
  const card = (await t.admin.get(`/inbox/calls/${messageId}`)).body;
  assert.deepEqual([card.row, card.similar.map((r: { title: string }) => r.title)], [null, ['Звонивший']]);
  assert.equal((await call({ state: 'ended', missed: true })).repeated, true);
  const [m] = await t.sql`select m.call, d.waiting_since from client_messages m join dialogs d on d.id = m.dialog_id where m.id = ${messageId}`;
  assert.deepEqual([m.call.state, m.call.missed, !!m.waiting_since], ['ended', true, true]);
});
