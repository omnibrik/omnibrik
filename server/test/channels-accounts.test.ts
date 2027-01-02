// Подключения каналов: кто их видит и меняет, ключи, «по одному» без рассылок, писать первым, пауза, скрытый телефон, настройка, ИИ-агент, модуль.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import type { Branch, MessageStep, NotifyStep, Step } from '@crm/shared/process';
import type { AccountView, ChannelsPage, DialogDetail, RequestClient, RowContact } from '@crm/shared/talk';
import { noRights } from '@crm/shared/operations';
import { checkDef } from '@crm/shared/publish';
import { placesOf } from '../src/modules/access/places.ts';
import { channelsIdle, ChannelError, getChannel, registerChannel, removeChannel, sendVia } from '../src/core/channels.ts';
import { loadUser } from '../src/core/access.ts';
import { sealSecret } from '../src/core/security.ts';
import { chatContact } from '../src/modules/papers/consent.ts';
import { loadWorld } from '../src/modules/processes/world.ts';
import { makeKey, makeRole, useToken } from './api-kit.ts';
import { draft, each, finished, publish, start, until } from './bricks-kit.ts';
import { connectOne, LIMITS, net, ok, says, settle, world, type World } from './channels-kit.ts';
import { file, put } from './plugins-kit.ts';
import { testApp, type TestApp } from './talk-kit.ts';

let w: World;
let t: TestApp;
before(async () => {
  w = await world();
  t = w.t;
});
after(() => t.close());

const page = () => ok<ChannelsPage>(t.admin.get('/channels'));
const view = async (id: string): Promise<AccountView> => (await page()).accounts.find((a) => a.id === id)!;
const open = (id: string, who = w.seller) => ok<DialogDetail>(who.get(`/inbox/${id}`));
const row = async (name: string, phone?: string): Promise<string> => (await ok(t.admin.post(`/bases/${w.clients}/rows`, { data: { [w.F.name]: name, ...(phone ? { [w.F.phone]: phone } : {}) } }))).row.id;
const why = (r: { body: any }): string => r.body.error.message;
const note = (id: string): NotifyStep => ({ id, kind: 'notify', who: { kind: 'starter' }, text: id });
const write = (o: Partial<MessageStep> = {}): MessageStep => ({ id: 'say', kind: 'message', text: 'Готово', files: [], wait: false, reply: null, due: null, ...o });
const fork = (): Branch[] => [{ id: 'yes', label: 'Отправлено', rule: null, steps: [note('went')] }, { id: 'no', label: 'Не вышло', rule: null, steps: [note('lost')] }];
const steps = async (id: string) => (await t.sql<{ s: string }[]>`select step_id as s from request_log where request_id = ${id} and step_id is not null`).map((x) => x.s);
const logs = async (id: string) => (await t.sql<{ text: string }[]>`select text from request_log where request_id = ${id}`).map((x) => x.text).join('\n');

test('подключить, проверить, остановить и отключить: ключ наружу не выходит, чужому нельзя', async () => {
  const body = { channel: 'own', name: 'Главный', data: { server: 'https://one.example.com' }, secrets: { token: 'очень-секретно' } };
  for (const r of [w.seller.get('/channels'), w.seller.post('/channels/accounts', body), w.seller.post(`/channels/accounts/${randomUUID()}/check`), w.seller.post(`/channels/accounts/${randomUUID()}/pause`), w.seller.post(`/channels/accounts/${randomUUID()}/resume`), w.seller.patch(`/channels/accounts/${randomUUID()}`, {}), w.seller.del(`/channels/accounts/${randomUUID()}`)]) assert.equal((await r).status, 403);
  for (const x of [{ ...body, channel: 'нет' }, { ...body, channel: 'plain' }, { ...body, data: {} }, { ...body, data: { server: 'x', lishnee: '1' } }, { ...body, secrets: { server: '1' } }, { ...body, account: 'сам' }, { ...body, roleIds: [randomUUID()] }, { ...body, firstDaily: 0 }]) assert.ok([400, 404].includes((await t.admin.post('/channels/accounts', x)).status), JSON.stringify(x));
  const { id } = await ok(t.admin.post('/channels/accounts', body));
  assert.equal((await t.admin.post('/channels/accounts', { ...body, name: 'главный' })).status, 400, 'названия не повторяются');
  let a = await view(id);
  assert.deepEqual([a.account, a.status, a.secrets, a.data, a.paused, a.waiting], [id, 'new', ['token'], { server: 'https://one.example.com' }, null, 0]);
  net.check = 'Ключ не подошёл. Скопируйте его ещё раз';
  assert.deepEqual(await ok(t.admin.post(`/channels/accounts/${id}/check`)), { ok: false, text: 'Ключ не подошёл. Скопируйте его ещё раз' });
  a = await view(id);
  assert.deepEqual([a.status, a.error], ['error', 'Ключ не подошёл. Скопируйте его ещё раз']);
  net.check = null;
  assert.equal((await ok(t.admin.post(`/channels/accounts/${id}/check`))).ok, true);
  assert.equal((await view(id)).status, 'ok');
  // Сохранённый ключ на чужой сервер не уходит.
  const moved = await t.admin.patch(`/channels/accounts/${id}`, { data: { server: 'https://two.example.com' } });
  assert.equal(moved.status, 400);
  assert.ok(moved.body.error.fields.token);
  await ok(t.admin.patch(`/channels/accounts/${id}`, { data: { server: 'https://two.example.com' }, secrets: { token: 'новый-ключ' } }));
  assert.equal((await view(id)).status, 'new', 'после смены ключа связь нужно проверить снова');
  await ok(t.admin.patch(`/channels/accounts/${id}`, { name: 'Главный номер' }));
  assert.deepEqual([(await view(id)).secrets, (await view(id)).data.server], [['token'], 'https://two.example.com'], 'чего не присылали, то не изменилось');
  // Канал обновился и часть полей и ключей больше не просит: окно и настройка сохраняются, лишнее уходит.
  await t.sql`update channel_accounts set data = data || '{"old":"1"}', secret = ${sealSecret(JSON.stringify({ token: 'новый-ключ', oldKey: 'старьё' }))} where id = ${id}`;
  await ok(t.admin.patch(`/channels/accounts/${id}`, { data: (await view(id)).data, secrets: { token: 'новый-ключ' } }));
  assert.deepEqual([(await view(id)).secrets, (await view(id)).data], [['token'], { server: 'https://two.example.com' }]);
  // Пауза: сообщения ждут, а не теряются.
  const d = await says(t, { channel: 'own', account: id, address: 'pause-1', externalId: 'pause-1' });
  await ok(t.admin.post(`/channels/accounts/${id}/pause`));
  await ok(w.seller.post(`/inbox/${d.dialogId}/messages`, { text: 'Подождите' }));
  await settle(t);
  a = await view(id);
  assert.deepEqual([a.paused, a.waiting], ['Отправку остановил администратор', 1]);
  const held = await open(d.dialogId);
  assert.equal(held.messages.at(-1)!.error, 'Отправку остановил администратор');
  assert.deepEqual(held.contacts[0].paused, { id, name: a.name, why: 'Отправку остановил администратор', waiting: 1 }, 'причину видно и в самой переписке');
  await ok(t.admin.post(`/channels/accounts/${id}/resume`));
  assert.equal((await open(d.dialogId)).contacts[0].paused, undefined);
  await settle(t);
  assert.equal((await open(d.dialogId)).messages.at(-1)!.status, 'sent');
  // Отключили: ключа больше нет, переписка на месте, писать нельзя, вернуть можно.
  await ok(t.admin.del(`/channels/accounts/${id}`));
  assert.ok(net.off.includes(id));
  assert.equal((await t.sql`select secret from channel_accounts where id = ${id}`)[0].secret, null);
  const gone = await w.seller.post(`/inbox/${d.dialogId}/messages`, { text: 'Уже нельзя' });
  assert.equal(gone.status, 400);
  assert.match(why(gone), /отключено/);
  assert.match((await open(d.dialogId)).contacts[0].closed!, /отключено/);
  await ok(t.admin.post(`/channels/accounts/${id}/restore`));
  assert.equal((await t.admin.post(`/channels/accounts/${id}/restore`)).status, 404);
  assert.deepEqual(await ok(t.admin.post(`/channels/accounts/${id}/check`)), { ok: false, text: 'Сначала впишите ключи' });
  await ok(t.admin.del(`/channels/accounts/${id}`));
  const everywhere = JSON.stringify([await page(), await ok(t.admin.post('/config/export', {})), await t.sql`select * from audit_log`, await t.sql`select * from outbox`, await t.sql`select * from notifications`]);
  for (const secret of ['очень-секретно', 'новый-ключ']) assert.ok(!everywhere.includes(secret), secret);
  assert.ok(everywhere.includes('newKey'), 'в журнале видно, что ключ сменили');
});

test('подключение открыто не всем: чужие не видят диалог, адрес, шаблоны и уведомление', async () => {
  const id = await connectOne(t, 'own', 'Только продажи', { roleIds: [w.sales] });
  const phone = { confirmed: { phone: '+12025550177' } };
  const common = await says(t, { channel: 'plain', address: 'same-1', externalId: 'same-1', name: 'Олег', ...phone });
  const d = await says(t, { channel: 'own', account: id, address: 'shut-1', externalId: 'shut-1', name: 'Олег', text: 'Секретный вопрос', ...phone });
  assert.notEqual(d.dialogId, common.dialogId, 'закрытая переписка с общей сама не сходится');
  await settle(t);
  await open(d.dialogId);
  assert.equal((await w.other.get(`/inbox/${d.dialogId}`)).status, 404);
  assert.ok(!(await ok(w.other.get('/inbox?search=Секретный'))).items.length);
  assert.equal((await w.other.post(`/inbox/${d.dialogId}/read`)).status, 404);
  assert.equal((await w.other.post(`/inbox/${d.dialogId}/typing`)).status, 404);
  assert.equal((await w.other.get(`/inbox/templates?channel=own&account=${id}`)).status, 404);
  assert.deepEqual(await ok(w.seller.get(`/inbox/templates?channel=own&account=${id}`)), []);
  assert.equal((await t.sql`select 1 from notifications where user_id = ${w.other.id} and link = ${`/inbox/${d.dialogId}`}`).length, 0);
  // Диалог отдали этому человеку: ему он открыт.
  await t.sql`update dialogs set assignee_id = ${w.other.id} where id = ${d.dialogId}`;
  assert.equal((await w.other.get(`/inbox/${d.dialogId}`)).status, 200);
  assert.ok((await placesOf(t.sql, w.sales)).some((x) => x.includes('Только продажи')), 'роль нельзя удалить, пока она названа в подключении');
  await ok(t.admin.patch(`/channels/accounts/${id}`, { roleIds: [] }));
  assert.equal((await w.other.get('/inbox?search=Секретный')).body.items.length, 1, 'открыли всем');
});

test('процесс «Клиент написал» видит закрытый номер, только если его опубликовал тот, кому номер открыт', async () => {
  const processes = { object: 'cap', id: 'processes', rights: true };
  const own = await makeRole(t, 'Автор при директоре', [processes]);
  await makeRole(t, 'Автор процессов', [processes]);
  const [author, insider, boss] = [await t.user({ roles: ['Автор процессов'] }), await t.user({ roles: ['Автор при директоре'] }), await t.user({ roles: ['admin'] })];
  const number = await connectOne(t, 'own', 'Номер директора', { roleIds: [own] });
  const [{ id: box }] = await t.sql<{ id: string }[]>`insert into mailboxes (name, address, login, smtp, role_ids) values ('Директор', 'boss@example.com', 'boss', ${t.sql.json({ host: 'smtp.example.com', port: 465, tls: 'ssl' })}, ${[own]}) returning id`;
  const of = new Map<string, string>();
  for (const who of [author, insider, boss]) {
    const { id } = await draft(t, { start: { kind: 'client', channels: [], words: ['проверка номера'], on: 'any', baseId: null }, steps: [note('seen')] });
    await t.sql`update processes set created_by = ${who.id} where id = ${id}`;
    await ok(who.post(`/processes/${id}/publish`, { rev: 1 }));
    of.set(id, who === author ? 'author' : who === insider ? 'insider' : 'boss');
  }
  const started = async (channel: string, account: string, address: string) => {
    const d = await says(t, { channel, account, address, externalId: address, text: 'Это проверка номера' });
    await settle(t);
    return (await t.sql<{ id: string }[]>`select process_id as id from requests where dialog_id = ${d.dialogId}`).map((r) => of.get(r.id)).sort();
  };
  const everyone = ['author', 'boss', 'insider'];
  assert.deepEqual(await started('own', number, 'door-1'), ['boss', 'insider']);
  assert.deepEqual(await started('plain', '', 'door-2'), everyone);
  assert.deepEqual(await started('mail', box, 'door-3@example.com'), everyone, 'письма закрытого ящика процессы берут, как и раньше');
  await t.sql`update users set status = 'dismissed' where id = ${boss.id}`;
  assert.deepEqual(await started('own', number, 'door-4'), ['boss', 'insider'], 'администратор уволился, а заявки идут');
  await ok(t.admin.patch(`/channels/accounts/${number}`, { roleIds: [] }));
  assert.deepEqual(await started('own', number, 'door-5'), everyone);

  // О закрытых номерах автор узнаёт до публикации. Отключённый не в счёт.
  await ok(t.admin.patch(`/channels/accounts/${number}`, { roleIds: [own] }));
  const shut = async (who: { id: string }) => ((await loadWorld(t.sql, (await loadUser(t.sql, who.id))!.access)).sight as { shut?: { channel: string; name: string }[] }).shut?.filter((x) => x.name === 'Номер директора');
  assert.deepEqual([await shut(author), await shut(insider), await shut(t.admin)], [[{ channel: 'own', name: 'Номер директора' }], undefined, undefined]);
  const [mine] = [...of].find(([, who]) => who === 'author')!;
  const remarks = async (channels: string[]) => {
    const world = await loadWorld(t.sql, (await loadUser(t.sql, author.id))!.access, mine);
    return checkDef({ ...world.live!, start: { kind: 'client', channels, words: [], on: 'any', baseId: null } }, { ...world, sight: await ok(author.get(`/processes/${mine}/sight`)) }).issues.filter((i) => i.text.includes('Номер директора'));
  };
  const said = { stepId: 'start', warn: true, text: 'По сообщениям из «Номер директора» заявки начинаться не будут: это подключение вам не открыто. Пусть процесс опубликует администратор или тот, кому оно открыто' };
  assert.deepEqual([await remarks([]), await remarks(['own']), await remarks(['plain'])], [[said], [said], []], 'замечание видно до публикации, и оно не запрет');
  await ok(t.admin.del(`/channels/accounts/${number}`));
  assert.deepEqual(await shut(author) ?? [], []);
  await t.sql`delete from mailboxes where id = ${box}`;
});

test('канал «по одному»: рассылки нет ни у кого, процессу и программе нужно разрешение и свежее сообщение', async () => {
  const id = await connectOne(t, 'own', 'По одному');
  const rows = [await row('Первый'), await row('Второй')];
  for (const [i, r] of rows.entries()) {
    const d = await says(t, { channel: 'own', account: id, address: `one-${i}`, externalId: `one-${i}` });
    await t.sql`update dialogs set row_id = ${r} where id = ${d.dialogId}`;
  }
  await settle(t);
  net.sent.length = 0;
  const single = await publish(t, { start: { kind: 'button', baseId: w.clients } as never, steps: [write({ branches: fork() })] });
  const run = async (rowId = rows[0]) => {
    const r = await start(t.admin, single, { rowId });
    await finished(t, r);
    return r;
  };
  let r = await run();
  assert.ok((await steps(r)).includes('lost'));
  assert.match(await logs(r), /Процессам и программам нельзя писать/);
  await ok(t.admin.patch(`/channels/accounts/${id}`, { robots: true }));
  r = await run();
  assert.ok((await steps(r)).includes('went'));
  assert.equal(net.sent.length, 1);
  // Клиент молчит больше суток: отвечать уже не на что.
  await t.sql`update contacts set last_in_at = now() - interval '25 hours' where account = ${id} and address = 'one-0'`;
  assert.match(await logs(await run()), /больше суток/);
  await t.sql`update contacts set last_in_at = now() where account = ${id}`;
  // Запуск сразу по многим строкам: это рассылка, хоть заявок и две.
  const many = await ok(t.admin.post(`/processes/${single}/start-many`, { rowIds: rows, data: {} }));
  for (const x of many.done) await finished(t, x.requestId);
  for (const x of many.done) assert.match(await logs(x.requestId), /Рассылки через «Свой аккаунт» не отправляются/);
  // «Для каждой строки», и вложенная заявка внутри неё.
  const loop = await publish(t, { steps: [each({ id: 'all', baseId: w.clients, steps: [write({ id: 'in' })] })] });
  const l = await start(t.admin, loop);
  await finished(t, l);
  const errors = (await t.sql<{ error: string | null }[]>`select r.error from each_rows r join each_passes p on p.id = r.pass_id where p.request_id = ${l} and r.row_id = any(${rows}::uuid[])`).map((x) => x.error);
  assert.equal(errors.length, 2);
  for (const e of errors) assert.match(e ?? '', /Рассылки/);
  const child = await publish(t, { form: [{ id: 'client', name: 'Клиент', type: 'link', linkBaseId: w.clients }], steps: [write({ to: 'data.client', branches: fork() })] });
  const inner = await publish(t, { steps: [each({ id: 'all', baseId: w.clients, steps: [{ id: 'sub', kind: 'subprocess', processId: child, inputs: [{ fieldId: 'client', value: { ref: 'step.all.rowId' } }], wait: true } as Step] })] });
  const s = await start(t.admin, inner);
  await until(t, 'вложенные заявки закончились', async () => (await t.sql`select 1 from requests where parent_id = ${s} and status = 'active'`).length === 0 && (await t.sql`select status from requests where id = ${s}`)[0].status !== 'active');
  const kids = await t.sql<{ id: string }[]>`select id from requests where parent_id = ${s}`;
  assert.equal(kids.length, 2);
  for (const k of kids) assert.match(await logs(k.id), /Рассылки/);
  assert.equal(net.sent.length, 1, 'ни одна рассылка наружу не ушла');
  // Есть другой адрес: рассылка уходит на него.
  await says(t, { channel: 'plain', address: 'two-ways', externalId: 'two-ways' });
  const [o] = await t.sql`select dialog_id from contacts where account = ${id} and address = 'one-1'`;
  await t.sql`update contacts set dialog_id = ${o.dialog_id}, last_in_at = now() - interval '3 days' where address = 'two-ways'`;
  const again = await ok(t.admin.post(`/processes/${single}/start-many`, { rowIds: rows, data: {} }));
  for (const x of again.done) await finished(t, x.requestId);
  assert.deepEqual(net.sent.slice(1).map((x) => [x.channel, x.address]), [['plain', 'two-ways']]);
  // Код входа и согласия мимо очереди через такой канал не уходит.
  await assert.rejects(sendVia(t.sql, getChannel('own')!, { address: 'one-0', name: '' } as never, randomUUID()), ChannelError);
  await t.sql`update dialogs set row_id = null where id = ${o.dialog_id}`;
  const [only1] = await t.sql`select dialog_id from contacts where account = ${id} and address = 'one-0'`;
  assert.equal(await chatContact(t.sql, only1.dialog_id), null);
  // Ключ работает от имени сотрудника, но пишет программа.
  await ok(t.admin.patch(`/channels/accounts/${id}`, { robots: false }));
  const key = await makeKey(t, t.admin, { scopes: { inbox: { '*': 'write' }, messengers: { '*': 'write' }, bases: { '*': 'read' } }, extras: ['secrets'] });
  const refused = await key.call('messages.send', { dialog: only1.dialog_id, text: 'Я робот' });
  assert.equal(refused.status, 400);
  assert.match(JSON.stringify(refused.body), /Процессам и программам/);
  const [m] = await t.sql`select id from client_messages where contact_id in (select id from contacts where account = ${id} and address = 'one-0') and incoming`;
  assert.equal((await key.call('messages.change', { message: m.id, reaction: '👍' })).status, 400);
  await ok(t.admin.patch(`/channels/accounts/${id}`, { robots: true }));
  assert.equal((await key.call('messages.send', { dialog: only1.dialog_id, text: 'Разрешили' })).status, 200);
  await settle(t);
});

test('писать первым: с разрешения, с выбранного номера, не больше предела, а адрес становится настоящим', async () => {
  const id = await connectOne(t, 'own', 'Новые клиенты');
  const [ira, oleg] = [await row('Ира', '+1 202 555 0201'), await row('Олег', '+1 202 555 0202')];
  const ways = async (r: string, who = w.seller) => (await ok<RowContact>(who.get(`/rows/${r}/contact`))).channels.filter((c) => c.account === id);
  assert.deepEqual(await ways(ira), [], 'по умолчанию писать первыми нельзя');
  await ok(t.admin.patch(`/channels/accounts/${id}`, { first: true, firstDaily: 1 }));
  assert.deepEqual((await ways(ira)).map((c) => [c.id, c.accountName, c.template]), [['own', 'Новые клиенты', false]]);
  assert.equal((await w.seller.post(`/rows/${ira}/contact`, { channel: 'own', account: randomUUID(), text: 'Здравствуйте' })).status, 400);
  assert.equal((await w.seller.post(`/rows/${ira}/contact`, { channel: 'own', account: id })).status, 400, 'пустое сообщение');
  net.sent.length = 0;
  net.answer = (m) => ({ externalId: 'first-1', address: 'jid-ira', label: '+12025550201', name: '', phone: m.address.slice(6) });
  const { dialogId } = await ok(w.seller.post(`/rows/${ira}/contact`, { channel: 'own', account: id, text: 'Здравствуйте, Ира' }));
  await settle(t);
  net.answer = null;
  assert.deepEqual([net.sent[0].address, net.sent[0].account, net.sent[0].last], ['phone:12025550201', id, null]);
  let d = await open(dialogId);
  assert.deepEqual([d.contacts[0].address, d.contacts[0].label, d.contacts[0].phone, d.row!.id], ['jid-ira', '+12025550201', '12025550201', ira]);
  // Ответ с настоящего адреса приходит в тот же диалог.
  const back = await says(t, { channel: 'own', account: id, address: 'jid-ira', externalId: 'ira-1', name: 'Ира' });
  assert.equal(back.dialogId, dialogId);
  // Предел за сутки: первому написать можно и ещё раз, второму уже нельзя.
  const over = await w.seller.post(`/rows/${oleg}/contact`, { channel: 'own', account: id, text: 'Здравствуйте, Олег' });
  assert.equal(over.status, 400);
  assert.match(why(over), /сколько разрешено: 1/);
  assert.equal((await t.sql`select 1 from dialogs where row_id = ${oleg}`).length, 0, 'от отказа диалога не остаётся');
  await ok(w.seller.post(`/inbox/${dialogId}/messages`, { text: 'И ещё' }));
  await ok(t.admin.patch(`/channels/accounts/${id}`, { firstDaily: 5 }));
  // Двое нажали разом: диалог один.
  const both = await Promise.all([1, 2].map(() => w.seller.post(`/rows/${oleg}/contact`, { channel: 'own', account: id, text: 'Здравствуйте, Олег' })));
  assert.ok(both.some((x) => x.status === 200));
  assert.equal((await t.sql`select 1 from dialogs where row_id = ${oleg}`).length, 1);
  // Давно молчит: это снова «пишу первым».
  await ok(t.admin.patch(`/channels/accounts/${id}`, { first: false }));
  await t.sql`update contacts set last_in_at = now() - interval '31 days' where account = ${id} and address = 'jid-ira'`;
  const cold = await w.seller.post(`/inbox/${dialogId}/messages`, { text: 'Давно не виделись' });
  assert.match(why(cold), /давно молчит/);
  d = await open(dialogId);
  assert.match(d.contacts[0].closed!, /давно молчит/);
  // Сколько дней считать «давно», решает компания.
  await ok(t.admin.put('/choices/coldDays', { value: 60 }));
  assert.equal((await open(dialogId)).contacts[0].closed, null);
  await ok(t.admin.put('/choices/coldDays', { value: 30 }));
  // Второй наш номер того же канала: предлагается и клиенту, с которым диалог уже есть, и встаёт в тот же диалог.
  const two = await connectOne(t, 'own', 'Второй для новых', { first: true });
  // Второй номер сломан: вместо живого диалога его не предлагают.
  await t.sql`update channel_accounts set status = 'error' where account = ${two}`;
  assert.ok(!(await ok<RowContact>(w.seller.get(`/rows/${ira}/contact`))).channels.some((c) => c.account === two));
  await t.sql`update channel_accounts set status = 'ok' where account = ${two}`;
  const offer = await ok<RowContact>(w.seller.get(`/rows/${ira}/contact`));
  assert.equal(offer.dialogId, dialogId);
  assert.deepEqual(offer.channels.map((c) => c.accountName).filter((x) => x === 'Второй для новых' || x === 'Новые клиенты'), ['Второй для новых']);
  assert.equal((await ok(w.seller.post(`/rows/${ira}/contact`, { channel: 'own', account: two, text: 'С другого номера' }))).dialogId, dialogId);
  assert.equal((await open(dialogId)).contacts.length, 2);
  // Закрытое подключение начинает отдельный диалог и чужому не предлагается.
  await ok(t.admin.patch(`/channels/accounts/${two}`, { roleIds: [w.sales] }));
  assert.deepEqual((await ok<RowContact>(w.other.get(`/rows/${oleg}/contact`))).channels.filter((c) => c.account === two), []);
  const apart = (await ok(w.seller.post(`/rows/${oleg}/contact`, { channel: 'own', account: two, text: 'Отдельно' }))).dialogId;
  assert.equal((await w.other.get(`/inbox/${apart}`)).status, 404);
  assert.equal((await t.sql`select 1 from dialogs where row_id = ${oleg}`).length, 2);
});

test('из заявки: первым с выбранного номера, шаблоном у официального канала', async () => {
  const cloud = await connectOne(t, 'cloud', 'Официальный для заявок');
  const lena = await row('Лена', '+1 202 555 0301');
  const p = await publish(t, { start: { kind: 'button', baseId: w.clients } as never, steps: [{ id: 'work', kind: 'task', who: { kind: 'starter' }, action: 'звонит', form: [], due: null, late: 'remind', watchers: [] } as unknown as Step] });
  const id = await start(t.admin, p, { rowId: lena });
  const c = await ok<RequestClient>(t.admin.get(`/inbox/request/${id}`));
  const way = c.first.find((x) => x.account === cloud)!;
  assert.deepEqual([way.accountName, way.template, way.address], ['Официальный для заявок', true, '12025550301']);
  const first = { channel: 'cloud', address: way.address, account: cloud };
  const plain = await t.admin.post(`/inbox/request/${id}`, { first, text: 'Просто текст' });
  assert.match(why(plain), /только одобренный шаблон/);
  assert.equal((await t.admin.post(`/inbox/request/${id}`, { first: { ...first, address: '1' }, text: 'x' })).status, 400);
  await ok(t.admin.post(`/inbox/request/${id}`, { first, template: { id: 'ready', values: ['Лена', '7'] } }));
  await settle(t);
  const after = await ok<RequestClient>(t.admin.get(`/inbox/request/${id}`));
  assert.equal(after.messages.at(-1)!.text, 'Здравствуйте, Лена! Заказ 7 готов.');
  assert.ok(!after.first.some((x) => x.account === cloud), 'с этого номера уже писали');
  assert.deepEqual((await ok(t.admin.get(`/inbox/templates?contactId=${after.contacts[0].id}&requestId=${id}`))).length, 1);
  // Процессу шаблон выбрать некому: официальный канал он для первого сообщения не берёт, хоть тот и стоит раньше остальных.
  registerChannel({ id: 'sms', name: 'СМС', icon: 'phone', address: 'phone', first: true, limits: LIMITS, send: async (m) => { net.sent.push({ ...m, channel: 'sms' }); return { externalId: 'sms-1' }; } });
  const oleg = await row('Семён', '+1 202 555 0302');
  const writes = await publish(t, { form: [{ id: 'client', name: 'Клиент', type: 'link', linkBaseId: w.clients }], steps: [write({ to: 'data.client' })] });
  net.sent.length = 0;
  await finished(t, await start(t.admin, writes, { data: { client: [oleg] } }));
  assert.deepEqual(net.sent.map((m) => [m.channel, m.address]), [['sms', '12025550302']]);
  removeChannel('sms');
});

test('слишком много сообщений за минуту: отправка встаёт, администратор узнаёт один раз, после проверки всё уходит', async () => {
  const id = await connectOne(t, 'own', 'Быстрый', { perMinute: 2 });
  const dialogs = [];
  for (let i = 0; i < 4; i++) dialogs.push((await says(t, { channel: 'own', account: id, address: `fast-${i}`, externalId: `fast-${i}` })).dialogId);
  net.sent.length = 0;
  for (const d of dialogs) await ok(w.seller.post(`/inbox/${d}/messages`, { text: 'Быстро' }));
  await settle(t);
  const gone = () => net.sent.filter((m) => m.account === id).length;
  assert.equal(gone(), 2);
  assert.match((await view(id)).paused!, /За минуту ушло больше сообщений/);
  assert.equal((await t.sql`select 1 from notifications where user_id = ${t.admin.id} and link = '/settings/channels' and text like '%Быстрый%'`).length, 1);
  await ok(t.admin.patch(`/channels/accounts/${id}`, { perMinute: 100 }));
  await ok(t.admin.post(`/channels/accounts/${id}/resume`));
  await settle(t);
  await settle(t);
  assert.equal(gone(), 4);
});

test('накопившиеся ответы уходят по очереди и рассылкой не считаются, срок ожидания их в это время не снимает', async () => {
  const id = await connectOne(t, 'own', 'Накопилось', { perMinute: 3 });
  const dialogs: string[] = [];
  for (let i = 0; i < 9; i++) dialogs.push((await says(t, { channel: 'own', account: id, address: `late-${i}`, externalId: `late-${i}` })).dialogId);
  const mine = t.sql`contact_id in (select id from contacts where account = ${id}) and not incoming`;
  const counts = async () => { const [x] = await t.sql`select count(*) filter (where status = 'sent')::int as gone, count(*) filter (where status = 'queued')::int as waits, count(*) filter (where status = 'failed')::int as failed from client_messages where ${mine}`; return [x.gone, x.waits, x.failed]; };
  const answer = (d: string, text: string) => ok(w.seller.post(`/inbox/${d}/messages`, { text }));
  const minute = async () => {
    await t.sql`update hits set until = now() - interval '1 second' where key = ${`channel:own:${id}`}`;
    await t.sql`update client_messages set next_at = now() where status = 'queued'`;
    await settle(t);
  };
  const age = (time: string) => t.sql`update client_messages set created_at = now() - ${time}::interval where ${mine} and status = 'queued'`;
  net.sent.length = 0;
  // Отправку останавливали: за это время набралось больше предела, и срок ожидания почти вышел.
  await ok(t.admin.post(`/channels/accounts/${id}/pause`));
  await answer(dialogs[0], 'Первое');
  for (const d of dialogs.slice(0, 7)) await answer(d, 'Ответ');
  await settle(t);
  await age('23 hours 59 minutes');
  await ok(t.admin.post(`/channels/accounts/${id}/resume`));
  await settle(t);
  assert.deepEqual([await counts(), (await view(id)).paused], [[3, 5, 0], null]);
  const errors = (await Promise.all(dialogs.slice(0, 7).map((d) => open(d)))).flatMap((d) => d.messages).filter((m) => m.status === 'queued').map((m) => m.error);
  assert.deepEqual([errors.length, ...new Set(errors)], [5, 'Сообщений накопилось много, и они уходят по очереди']);
  // Свежий ответ посреди очереди отправку не останавливает.
  await answer(dialogs[7], 'Свежий');
  await settle(t);
  assert.deepEqual([await counts(), (await view(id)).paused], [[3, 6, 0], null]);
  // Срок вышел, и связь моргнула, но очередь всё это время шла.
  await age('25 hours');
  net.alive[id] = 'Нет связи с телефоном';
  await t.sql`update client_messages set next_at = now() where status = 'queued'`;
  await settle(t);
  assert.deepEqual(await counts(), [3, 6, 0]);
  delete net.alive[id];
  await minute();
  assert.deepEqual(await counts(), [6, 3, 0]);
  await minute();
  assert.deepEqual([await counts(), (await view(id)).paused], [[9, 0, 0], null]);
  assert.deepEqual(net.sent.filter((m) => m.address === 'late-0').map((m) => m.text), ['Первое', 'Ответ']);
  // Сервер стоял больше суток: то, что уже просрочено, очередь не оживляет.
  await minute();
  for (const d of dialogs.slice(0, 5)) await answer(d, 'До остановки сервера');
  await age('2 hours');
  await t.sql`update client_messages set created_at = now() - interval '25 hours' where id = (select max(id::text)::uuid from client_messages where ${mine})`;
  await settle(t);
  await minute();
  assert.deepEqual(await counts(), [13, 0, 1]);
  assert.match((await open(dialogs[4])).messages.at(-1)!.error!, /^Сообщение ждало отправки слишком долго/);
  // А это рассылка. Человек посмотрел и разрешил: остаток уходит по очереди, и второй раз за ту же минуту отправка не встаёт.
  await minute();
  for (const d of dialogs.slice(0, 5)) await answer(d, 'Скидки');
  await settle(t);
  assert.match((await view(id)).paused!, /За минуту ушло больше сообщений/);
  assert.deepEqual(await counts(), [16, 2, 1]);
  await ok(t.admin.post(`/channels/accounts/${id}/resume`));
  await settle(t);
  await answer(dialogs[8], 'Ответ клиенту');
  await settle(t);
  assert.deepEqual([await counts(), (await view(id)).paused], [[16, 3, 1], null]);
  await minute();
  assert.deepEqual(await counts(), [19, 0, 1]);
});

test('скрытый телефон не виден ни в подписи, ни в имени, ни в поиске, ни в шапке заявки', async () => {
  const id = await connectOne(t, 'own', 'Со скрытым телефоном', { first: true });
  const [{ config, rev }] = await t.sql`select config, 0 as rev from fields where id = ${w.F.phone}`;
  assert.equal(rev, 0);
  const vika = await row('Вика', '+1 202 555 0909');
  const d = await says(t, { channel: 'own', account: id, address: '12025550808@s', externalId: 'hid-1', name: '+1 202 555-08-08 Глеб', label: '+12025550808', confirmed: { phone: '+12025550808' } });
  await ok(t.admin.patch(`/fields/${w.F.phone}`, { mask: 4 }));
  try {
    const x = await open(d.dialogId);
    assert.ok(!JSON.stringify([x.name, x.contacts]).replace(/\D+/g, ' ').includes('0808') || !JSON.stringify([x.name, x.contacts]).includes('2025550808'), JSON.stringify(x.contacts));
    assert.ok(!JSON.stringify([x.name, x.contacts]).includes('2025550808') && x.name.includes('Глеб'), JSON.stringify([x.name, x.contacts]));
    // Подобрать номер по частям нельзя, найти целиком можно.
    assert.deepEqual((await ok(w.seller.get('/inbox?search=555-08'))).items, []);
    assert.deepEqual((await ok(w.seller.get('/inbox?search=2025550'))).items, []);
    assert.deepEqual((await ok(w.seller.get('/inbox?search=%2B12025550808'))).items.map((i: { id: string }) => i.id), [d.dialogId]);
    await settle(t);
    assert.ok(!JSON.stringify(await t.sql`select text, phrase from notifications where link = ${`/inbox/${d.dialogId}`}`).includes('555-08-08'));
    const p = await publish(t, { start: { kind: 'button', baseId: w.clients } as never, steps: [note('n'), { id: 'work', kind: 'task', who: { kind: 'starter' }, action: 'звонит', form: [], due: null, late: 'remind', watchers: [] } as unknown as Step] });
    const r = await start(t.admin, p, { rowId: vika });
    const way = (await ok<RequestClient>(t.admin.get(`/inbox/request/${r}`))).first.find((f) => f.account === id)!;
    assert.ok(!way.address.includes('5550909'), way.address);
    net.sent.length = 0;
    await ok(t.admin.post(`/inbox/request/${r}`, { first: { channel: 'own', address: way.address, account: id }, text: 'Здравствуйте' }));
    await settle(t);
    assert.equal(net.sent[0].address, 'phone:12025550909', 'номера человек не видел, а написать смог');
  } finally {
    await ok(t.admin.patch(`/fields/${w.F.phone}`, { mask: null }));
  }
  assert.ok(config !== undefined);
});

test('ИИ-агент и программы по ключу: список, проверка, пауза, ключ, правка сообщения, шаблоны, первое сообщение', async () => {
  const id = await connectOne(t, 'own', 'Для агента', { robots: true, first: true });
  const cloud = await connectOne(t, 'cloud', 'Официальный для агента');
  const key = await makeKey(t, t.admin, { scopes: { inbox: { '*': 'write' }, messengers: { '*': 'write' }, system: { '*': 'write' }, bases: { '*': 'read' } }, extras: ['secrets'] });
  const weak = await makeKey(t, t.admin, { ...noRights(), scopes: { inbox: { '*': 'read' } } });
  assert.equal((await weak.call('messengers.list')).status, 403);
  const list = await key.ok('messengers.list');
  assert.ok(list.channels.find((c: { id: string }) => c.id === 'own').oneByOne);
  assert.deepEqual(list.accounts.find((a: { id: string }) => a.id === id).secrets, ['token']);
  assert.ok(!JSON.stringify(list).includes('ключ-один'));
  assert.equal((await key.ok('messengers.check', { account: 'Для агента' })).ok, true);
  await key.ok('messengers.secret', { account: 'Для агента', field: 'token', value: 'от-агента' });
  assert.equal((await key.call('messengers.secret', { account: 'Для агента', field: 'server', value: 'x' })).status, 400);
  await key.ok('messengers.pause', { account: 'Для агента', on: false });
  assert.ok((await view(id)).paused);
  await key.ok('messengers.pause', { account: 'Для агента', on: true });
  assert.equal((await view(id)).paused, null);
  const d = await says(t, { channel: 'own', account: id, address: 'agent-1', externalId: 'agent-1' });
  const sent = await key.ok('messages.send', { dialog: d.dialogId, text: 'Опечатка' });
  await settle(t);
  const { messages, contacts } = await key.ok('dialogs.get', { dialog: d.dialogId });
  assert.deepEqual([messages.at(-1).may, contacts[0].account, contacts[0].closed], [['edit', 'remove'], 'Для агента', null]);
  await key.ok('messages.change', { message: sent.id, text: 'Без опечатки' });
  await key.ok('messages.change', { message: d.messageId, reaction: '🔥' });
  await settle(t);
  await key.ok('messages.change', { message: sent.id, remove: true });
  assert.equal((await key.call('messages.change', { message: sent.id, remove: true, text: 'x' })).status, 400);
  await key.ok('dialogs.change', { dialog: d.dialogId, read: true });
  await settle(t);
  const end = await key.ok('dialogs.get', { dialog: d.dialogId });
  assert.deepEqual([end.messages[0].reactions.ours, end.messages.at(-1).removed, end.messages.at(-1).text], ['🔥', true, 'Без опечатки']);
  assert.equal((await key.ok('messages.templates', { channel: 'cloud', account: cloud })).items.length, 1);
  // Первым через канал «по одному» программа не пишет, через официальный пишет шаблоном.
  const nina = await row('Нина', '+1 202 555 0444');
  const no = await key.call('messages.start', { row: nina, channel: 'own', account: 'Для агента', text: 'Здравствуйте' });
  assert.equal(no.status, 400, JSON.stringify(no.body));
  const many = await key.call('messages.start', { row: nina, channel: 'cloud', template: { id: 'ready', values: ['Нина', '3'] } });
  assert.match(JSON.stringify(many.body), /Укажите account/, 'официальных номеров два');
  const first = await key.ok('messages.start', { row: nina, channel: 'cloud', account: 'Официальный для агента', template: { id: 'ready', values: ['Нина', '3'] } });
  assert.equal((await open(first.dialog)).messages[0].text, 'Здравствуйте, Нина! Заказ 3 готов.');
  await ok(t.admin.del(`/channels/accounts/${id}`));
  assert.ok((await key.ok('trash.list', { kind: 'channel_accounts' })).items.some((x: { id: string }) => x.id === id));
  await key.ok('trash.restore', { kind: 'channel_accounts', item: id });
  assert.equal((await view(id)).status, 'new');
});

test('канал модуля: правка, «печатает» и новый адрес через операции, правила «по одному» действуют и на него', async () => {
  await put(t, file({
    id: 'test.talk', channels: [{ id: 'chat', name: 'Мессенджер модуля', address: 'id', firstBy: 'phone', first: true, oneByOne: true, note: 'неофициально', text: 1000, send: { fn: 'send' }, acts: { edit: 60, remove: 0 }, act: { fn: 'act' } }],
    code: `export async function send({ address, text }) { return { externalId: 'm-' + text.length, address: address.startsWith('phone:') ? 'real-1' : address, label: '@anna' } }
      export async function act({ act, message, text }) { crm.log(act, message, text); }`,
  }));
  const token = (await ok(t.admin.post('/modules/test.talk/key'))).token;
  const m = useToken(t, token);
  const channel = 'chat';
  const got = await m.ok('channels.receive', { channel, address: 'inner-1', label: '@oleg', id: 'x-1', text: 'Привет', name: '' });
  assert.equal((await open(got.dialog)).name, '@oleg');
  assert.deepEqual(await m.ok('channels.change', { channel, address: 'inner-1', kind: 'edit', id: 'x-1', text: 'Привет!' }), { found: true });
  assert.deepEqual(await m.ok('channels.change', { channel, address: 'inner-1', kind: 'typing' }), { found: true });
  assert.deepEqual(await m.ok('channels.change', { channel, address: 'inner-1', kind: 'remove', id: 'нет' }), { found: false });
  assert.deepEqual(await m.ok('channels.address', { channel, from: 'inner-1', to: 'inner-2', label: '@oleg_new' }), { found: true });
  let d = await open(got.dialog);
  assert.deepEqual([d.contacts[0].address, d.contacts[0].label, d.messages[0].text], ['inner-2', '@oleg_new', 'Привет!']);
  const sent = await ok(w.seller.post(`/inbox/${got.dialog}/messages`, { text: 'Да' }));
  await settle(t);
  assert.deepEqual(await m.ok('channels.status', { channel, message: sent.id, status: 'read' }), { found: true });
  await ok(w.seller.patch(`/inbox/messages/${sent.id}`, { text: 'Нет' }));
  await settle(t);
  await channelsIdle();
  d = await open(got.dialog);
  assert.deepEqual([d.messages.at(-1)!.text, d.messages.at(-1)!.status], ['Нет', 'read']);
  // Модуль номеров не заводит, но правила для него администратор задаёт на той же странице.
  const known = (await page()).accounts.find((a) => a.channel === 'test.talk:chat')!;
  assert.ok(known.first === false);
  const petr = await row('Пётр', '+1 202 555 0555');
  assert.ok(!(await ok<RowContact>(w.seller.get(`/rows/${petr}/contact`))).channels.some((c) => c.id === 'test.talk:chat'));
  if (known.id) await ok(t.admin.patch(`/channels/accounts/${known.id}`, { first: true }));
  else await ok(t.admin.post('/channels/accounts', { channel: 'test.talk:chat', account: '', name: 'Модульный', first: true }));
  const { dialogId } = await ok(w.seller.post(`/rows/${petr}/contact`, { channel: 'test.talk:chat', text: 'Первым' }));
  await settle(t);
  assert.deepEqual((await open(dialogId)).contacts.map((c) => [c.address, c.label]), [['real-1', '@anna']]);
});

// Второй стенд закрывает общие для процесса службы, поэтому эта проверка последняя.
test('файл настройки переносит подключения без ключей, старый файл о них не знает и ничего не меняет', async () => {
  const id = await connectOne(t, 'own', 'Для переноса', { roleIds: [w.sales], first: true, firstDaily: 7, reads: 'open', data: { server: 'https://move.example.com' } });
  const doc = await ok(t.admin.post('/config/export', {}));
  const [key, mine] = Object.entries(doc.parts.channels as Record<string, any>).find(([, a]) => a.name === 'Для переноса')!;
  assert.deepEqual({ ...mine, roles: mine.roles.length }, { channel: 'own', account: '', name: 'Для переноса', data: { server: 'https://move.example.com' }, roles: 1, teams: [], first: true, firstDaily: 7, robots: false, perMinute: 20, reads: 'open' });
  assert.ok(!JSON.stringify(doc.parts.channels).includes('ключ-один') && !JSON.stringify(doc.parts.channels).includes(id));
  const b = await testApp();
  try {
    const apply = async (parts: object) => {
      const body = { doc: { version: doc.version, parts }, publish: false };
      const plan = await ok(b.admin.post('/config/plan', body));
      assert.deepEqual(plan.problems, []);
      if (plan.changes.length) await ok(b.admin.post('/config/apply', { ...body, stamp: plan.stamp }));
      return plan;
    };
    const plan = await apply({ channels: { [key]: { ...mine, roles: [] } } });
    assert.match(JSON.stringify(plan.warnings), /впишите ключи/);
    const [there] = (await ok<ChannelsPage>(b.admin.get('/channels'))).accounts;
    assert.deepEqual([there.name, there.status, there.secrets, there.firstDaily], ['Для переноса', 'new', [], 7]);
    assert.equal((await apply({ channels: { [key]: { ...mine, roles: [] } } })).changes.length, 0, 'повтор ничего не меняет');
    // Сменился сервер: ключ стирается, а не уходит на него.
    await ok(b.admin.patch(`/channels/accounts/${there.id}`, { secrets: { token: 'здешний' } }));
    await apply({ channels: { [key]: { ...mine, roles: [], data: { server: 'https://other.example.com' } } } });
    assert.deepEqual((await ok<ChannelsPage>(b.admin.get('/channels'))).accounts[0].secrets, []);
    // Файл старой версии раздела не знает: подключение остаётся.
    const old = await ok(b.admin.post('/config/export', {}));
    delete old.parts.channels;
    await apply(old.parts);
    assert.equal((await ok<ChannelsPage>(b.admin.get('/channels'))).accounts.length, 1);
    // Канала в этой системе нет: понятный отказ, а не поломка.
    const wrong = await b.admin.post('/config/plan', { doc: { version: doc.version, parts: { channels: { x: { channel: 'zagadka', name: 'Чужой' } } } } });
    assert.match(JSON.stringify(wrong.body), /zagadka/);
    // Правила для канала модуля, которого ещё нет: ждут его, а не мешают остальной настройке.
    const early = { channels: { chat: { channel: 'primer.gorod:chat', name: 'Чат модуля', first: true } } };
    assert.match(JSON.stringify((await apply(early)).warnings), /Чат модуля.*primer\.gorod:chat/);
    assert.equal((await apply({ channels: { chat: { ...early.channels.chat, firstDaily: 3 } } })).changes.length, 1);
    assert.equal((await ok(b.admin.post('/config/export', {}))).parts.channels.chat.firstDaily, 3);
  } finally {
    await b.close();
  }
});
