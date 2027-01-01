// Ловушки договора каналов: повтор по тем же правилам, отказ одной части, время отправки и файлы без двойников, смена адреса без потерь, срок ожидания, только официальные, коды.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import type { MessageStep } from '@crm/shared/process';
import type { DialogDetail } from '@crm/shared/talk';
import { config } from '../src/config.ts';
import { busyIds, changeAddress, ChannelError, getChannel, outOfTime, patience, registerChannel, removeChannel, sendVia, setStatus, timeFor } from '../src/core/channels.ts';
import { chatContact } from '../src/modules/papers/consent.ts';
import { addNote } from '../src/modules/talk/notes.ts';
import { makeKey } from './api-kit.ts';
import { finished, publish, start } from './bricks-kit.ts';
import { connectOne, LIMITS, net, ok, says, settle, world, type World } from './channels-kit.ts';
import type { TestApp } from './talk-kit.ts';

let w: World;
let t: TestApp;
let own: string;
before(async () => {
  w = await world();
  t = w.t;
  own = await connectOne(t, 'own', 'Отдел продаж');
});
after(() => t.close());

const open = (id: string, who = w.seller) => ok<DialogDetail>(who.get(`/inbox/${id}`));
const last = async (id: string, who = w.seller) => (await open(id, who)).messages.at(-1)!;
const row = async (name: string, more: Record<string, unknown> = {}): Promise<string> => (await ok(t.admin.post(`/bases/${w.clients}/rows`, { data: { [w.F.name]: name, ...more } }))).row.id;
const why = (r: { body: any }): string => r.body.error.message;
const move = (c: object) => t.sql.begin((tx) => changeAddress(tx, { channel: 'own', account: own, ...c } as never)) as unknown as Promise<boolean>;
const status = (s: object) => t.sql.begin((tx) => setStatus(tx, { channel: 'own', ...s } as never)) as unknown as Promise<boolean>;
const told = async (who: { id: string }, like: string) => (await t.sql<{ text: string }[]>`select text from notifications where user_id = ${who.id} and text like ${like}`).map((x) => x.text);
let n = 0;
const client = async (more: Record<string, unknown> = {}) => says(t, { channel: 'own', account: own, address: `t-${++n}`, externalId: `t-in-${n}`, ...more });
/** Отправить так, чтобы сервис отказал. */
async function lost(dialogId: string, body: object = { text: 'Не дойдёт' }): Promise<string> {
  net.answer = () => { throw new ChannelError('Не приняли', { fatal: true }); };
  const { id } = await ok(w.seller.post(`/inbox/${dialogId}/messages`, body));
  await settle(t);
  net.answer = null;
  assert.equal((await last(dialogId)).status, 'failed');
  return id;
}

test('«Повторить» живёт по тем же правилам, что и новое сообщение: писать первыми, предел за сутки, программа, окно ответа', async () => {
  const d = await client();
  const id = await lost(d.dialogId);
  await t.sql`update contacts set last_in_at = now() - interval '60 days' where dialog_id = ${d.dialogId}`;
  net.sent.length = 0;
  let r = await w.seller.post(`/inbox/messages/${id}/retry`);
  assert.equal(r.status, 400);
  assert.match(why(r), /писать первыми .* не разрешено/);
  // Разрешили, но сегодня уже написали стольким незнакомым, скольким можно.
  await ok(t.admin.patch(`/channels/accounts/${own}`, { first: true, firstDaily: 1 }));
  const other = await client();
  await t.sql`update contacts set last_in_at = now() - interval '60 days' where dialog_id = ${other.dialogId}`;
  await ok(w.seller.post(`/inbox/${other.dialogId}/messages`, { text: 'Давно не виделись' }));
  await settle(t);
  r = await w.seller.post(`/inbox/messages/${id}/retry`);
  assert.equal(r.status, 400);
  assert.match(why(r), /за сутки уже написали первыми/);
  assert.deepEqual(net.sent.map((m) => m.text), ['Давно не виделись']);
  // Предел выше: повтор проходит и сам считается письмом незнакомому.
  await ok(t.admin.patch(`/channels/accounts/${own}`, { firstDaily: 2 }));
  await ok(w.seller.post(`/inbox/messages/${id}/retry`));
  await settle(t);
  assert.equal((await last(d.dialogId)).status, 'sent');
  const third = await client();
  await t.sql`update contacts set last_in_at = now() - interval '60 days' where dialog_id = ${third.dialogId}`;
  assert.match(why(await w.seller.post(`/inbox/${third.dialogId}/messages`, { text: 'Третьему' })), /за сутки/);
  await ok(t.admin.patch(`/channels/accounts/${own}`, { first: false }));
  // Программа по ключу: человек повторить может, а она нет.
  const e = await client();
  const mine = await lost(e.dialogId);
  const key = await makeKey(t, t.admin, { scopes: { inbox: { '*': 'write' }, messengers: { '*': 'write' }, bases: { '*': 'read' } } });
  const refused = await key.call('messages.retry', { message: mine });
  assert.equal(refused.status, 400);
  assert.match(JSON.stringify(refused.body), /Процессам и программам нельзя писать/);
  assert.equal((await last(e.dialogId)).status, 'failed');
  await ok(t.admin.patch(`/channels/accounts/${own}`, { robots: true }));
  assert.equal((await key.call('messages.retry', { message: mine })).status, 200);
  await settle(t);
  assert.equal((await last(e.dialogId)).status, 'sent');
  await ok(t.admin.patch(`/channels/accounts/${own}`, { robots: false }));
  assert.equal((await w.seller.post(`/inbox/messages/${mine}/retry`)).status, 400, 'ушедшее повторять нечего');
  // Подключение отключили, пока сообщение лежало.
  const second = await connectOne(t, 'own', 'Временный');
  const f = await client({ account: second });
  const stuck = await lost(f.dialogId);
  await ok(t.admin.del(`/channels/accounts/${second}`));
  assert.match(why(await w.seller.post(`/inbox/messages/${stuck}/retry`)), /отключено/);
});

test('окно ответа закрылось: текст повторить нельзя, а одобренный шаблон можно', async () => {
  const cloud = await connectOne(t, 'cloud', 'Официальный');
  const d = await says(t, { channel: 'cloud', account: cloud, address: '+12025550111', externalId: 'cl-1' });
  const text = await lost(d.dialogId);
  const template = await lost(d.dialogId, { template: { id: 'ready', values: ['Анна', '15'] } });
  await t.sql`update contacts set until = now() - interval '1 minute', last_in_at = now() - interval '25 hours' where dialog_id = ${d.dialogId}`;
  net.sent.length = 0;
  const r = await w.seller.post(`/inbox/messages/${text}/retry`);
  assert.equal(r.status, 400);
  assert.match(why(r), /прошло больше 24 часов/);
  // Двойное нажатие: уходит одно.
  const two = await Promise.all([w.seller.post(`/inbox/messages/${template}/retry`), w.seller.post(`/inbox/messages/${template}/retry`)]);
  assert.deepEqual(two.map((x) => x.status).toSorted(), [200, 400]);
  await settle(t);
  assert.deepEqual(net.sent.map((m) => m.template?.id), ['ready']);
});

test('отказ одной части: сообщение не дошло даже после «доставлено», человек узнаёт один раз', async () => {
  const d = await client();
  const { id } = await ok(w.seller.post(`/inbox/${d.dialogId}/messages`, { text: 'С двумя файлами' }));
  await settle(t);
  await status({ id, status: 'delivered' });
  // Без отметки о части отказ после доставки ошибка сервиса, как и раньше.
  await status({ id, status: 'failed', error: 'Поздний отказ' });
  assert.equal((await last(d.dialogId)).status, 'delivered');
  await status({ id, status: 'failed', error: 'Файл не подошёл', part: true });
  await status({ id, status: 'failed', error: 'Файл не подошёл', part: true });
  await settle(t);
  const m = await last(d.dialogId);
  assert.deepEqual([m.status, m.error], ['failed', 'Файл не подошёл']);
  assert.equal((await told(w.seller, '%Файл не подошёл%')).length, 1);
  await status({ id, status: 'read' });
  assert.equal((await last(d.dialogId)).status, 'read', 'всё прочитано, и отказ больше не верен');
  await status({ id, status: 'failed', error: 'Не открылся', part: true });
  assert.equal((await last(d.dialogId)).status, 'failed', 'и после «прочитано»');
});

test('время отправки: растёт с файлами, канал узнаёт о конце, опоздавший успех записывается, а повтор ждёт', async () => {
  assert.equal(timeFor([]), patience.send);
  assert.ok(timeFor([{ size: 1 }, { size: 1 }, { size: 1 }]) >= 90_000 + 3 * 60_000, 'три файла по 35 секунд успевают');
  assert.ok(timeFor([{ size: 100 * 1024 * 1024 }]) > 6 * 60_000);
  assert.ok(timeFor(Array.from({ length: 10 }, () => ({ size: 2 ** 31 }))) <= 30 * 60_000);
  const was = { ...patience };
  Object.assign(patience, { send: 150, file: 50, grace: 150 });
  try {
    // Канал послушный: времени не стало, и следующую часть он не начал.
    const d = await client();
    const parts: string[] = [];
    net.answer = async (m) => {
      for (const p of ['первая', 'вторая']) {
        if (parts.includes(p)) continue;
        if (m.signal?.aborted) throw outOfTime();
        parts.push(p);
        if (p === 'первая') await sleep(200);
      }
      return { externalId: `parts-${m.id}` };
    };
    const { id } = await ok(w.seller.post(`/inbox/${d.dialogId}/messages`, { text: 'Две части' }));
    await settle(t);
    assert.deepEqual(parts, ['первая']);
    assert.match((await last(d.dialogId)).error!, /слишком много времени/);
    await ok(w.seller.post(`/inbox/messages/${id}/retry`));
    await settle(t);
    assert.deepEqual([parts, (await last(d.dialogId)).status], [['первая', 'вторая'], 'sent']);
    // Канал завис и всё-таки отправил. Человек тем временем нажал «Повторить».
    const e = await client();
    let free = (): void => {};
    let calls = 0;
    net.answer = async (m) => {
      calls++;
      await new Promise<void>((done) => (free = done));
      return { externalId: `late-${m.id}` };
    };
    const x = await ok(w.seller.post(`/inbox/${e.dialogId}/messages`, { text: 'Зависло' }));
    await settle(t);
    let m = await last(e.dialogId);
    assert.deepEqual([m.status, /не ответил вовремя/.test(m.error ?? '')], ['failed', true]);
    assert.ok(busyIds().includes(x.id));
    await ok(w.seller.post(`/inbox/messages/${x.id}/retry`));
    await settle(t);
    assert.deepEqual([calls, (await last(e.dialogId)).status], [1, 'queued'], 'пока прежняя отправка идёт, вторую не начинаем');
    // Другие сообщения этому клиенту не стоят из-за зависшего.
    const [blocked] = await t.sql<{ n: number }[]>`select count(*) as n from client_messages where status = 'queued'`;
    assert.equal(blocked.n, 1);
    free();
    await sleep(100);
    await settle(t);
    m = await last(e.dialogId);
    assert.deepEqual([calls, m.status, m.error], [1, 'sent', null], 'клиент получил сообщение один раз');
    assert.ok(!busyIds().includes(x.id));
    assert.equal((await t.sql`select external_id as x from client_messages where id = ${x.id}`)[0].x, `late-${x.id}`);
  } finally {
    Object.assign(patience, was);
    net.answer = null;
  }
});

test('сменился адрес, а переписку вели заявка и команда: заявка, ожидание ответа, заметка, карточка и ответственный остаются', async () => {
  // Аккаунт открыт одной роли: раньше такие диалоги не сходились и всё терялось.
  const shut = await connectOne(t, 'own', 'Только продажи', { roleIds: [w.sales], robots: true });
  const card = await row('Мария');
  const d = await says(t, { channel: 'own', account: shut, address: '12025550133', externalId: 'lid-a', text: 'Хочу записаться' });
  await t.sql`update dialogs set row_id = ${card} where id = ${d.dialogId}`;
  await ok(w.seller.post(`/inbox/${d.dialogId}/take`));
  await t.sql.begin((tx) => addNote(tx, { dialogId: d.dialogId, userId: w.seller.id, toUserId: null, toTeamId: null, text: 'Постоянная клиентка' }));
  const ask: MessageStep = { id: 'ask', kind: 'message', text: 'Завтра в десять удобно?', files: [], wait: true, reply: { id: 'a', name: 'Ответ', type: 'text' }, due: null };
  const p = await publish(t, { start: { kind: 'button', baseId: w.clients } as never, steps: [ask] });
  const request = await start(t.admin, p, { rowId: card });
  await settle(t);
  const [asked] = await t.sql`select id, status, contact_id from client_messages where request_id = ${request}`;
  assert.equal(asked.status, 'sent');
  // Клиент уже писал и с нового номера: у него там отдельный диалог.
  const e = await says(t, { channel: 'own', account: shut, address: 'jid-a', externalId: 'jid-a', text: 'Это я же' });
  assert.notEqual(e.dialogId, d.dialogId);
  assert.equal(await t.sql.begin((tx) => changeAddress(tx, { channel: 'own', account: shut, from: '12025550133', to: 'jid-a' })), true);
  assert.equal((await w.seller.get(`/inbox/${d.dialogId}`)).status, 404);
  const x = await open(e.dialogId);
  assert.deepEqual([x.row?.id, x.assigneeId, x.contacts.length, x.messages.length], [card, w.seller.id, 1, 3]);
  assert.ok(JSON.stringify(x).includes('Постоянная клиентка'));
  assert.equal((await t.sql`select dialog_id from requests where id = ${request}`)[0].dialog_id, e.dialogId);
  // Ответ с нового адреса находит заявку, которая его ждёт.
  await says(t, { channel: 'own', account: shut, address: 'jid-a', externalId: 'jid-b', text: 'Да, удобно' });
  await finished(t, request);
  assert.equal((await t.sql`select request_id from client_messages where external_id = 'jid-b'`)[0].request_id, request);
  assert.equal((await t.sql`select status from requests where id = ${request}`)[0].status, 'done');
  assert.equal((await w.other.get(`/inbox/${e.dialogId}`)).status, 404, 'закрытое от остальных закрытым и осталось');
});

test('сменился адрес, а карточки у диалогов разные: остаётся первая, и человека просят разобраться', async () => {
  const [a, b] = [await row('Олег'), await row('Олег Н.')];
  const [d, e] = [await client({ address: 'two-a', name: 'Олег' }), await client({ address: 'two-b', name: 'Олег' })];
  await t.sql`update dialogs set row_id = ${a} where id = ${d.dialogId}`;
  await t.sql`update dialogs set row_id = ${b} where id = ${e.dialogId}`;
  await ok(w.seller.post(`/inbox/${e.dialogId}/take`));
  await move({ from: 'two-a', to: 'two-b' });
  await settle(t);
  const x = await open(e.dialogId);
  assert.deepEqual([x.row?.id, x.messages.length], [b, 2]);
  const asks = await told(w.seller, '%карточек у него две%');
  assert.equal(asks.length, 1);
  const nos = (await t.sql<{ id: string; no: number }[]>`select id, no from rows where id in ${t.sql([a, b])}`);
  for (const r of nos) assert.ok(asks[0].includes(`№ ${r.no}`));
});

test('сменился один адрес из нескольких, а рядом закрытая переписка: уходит только этот адрес со своей заявкой', async () => {
  const shut = await connectOne(t, 'own', 'Закрытый', { roleIds: [w.sales] });
  const d = await client({ address: 'mix-a', text: 'Общий вопрос' });
  const closed = await says(t, { channel: 'own', account: shut, address: 'mix-z', externalId: 'mix-z', text: 'Закрытая тайна' });
  // Диалоги свёл вручную тот, кому открыто всё.
  await ok(t.admin.post(`/inbox/${d.dialogId}/merge`, { dialogId: closed.dialogId }));
  const e = await client({ address: 'mix-b', text: 'С нового адреса' });
  const [{ dialog_id: from }] = await t.sql`select dialog_id from contacts where address = 'mix-a'`;
  await move({ from: 'mix-a', to: 'mix-b' });
  const x = await open(e.dialogId);
  assert.deepEqual(x.messages.map((m) => m.text).toSorted(), ['Общий вопрос', 'С нового адреса']);
  assert.ok(!JSON.stringify(await open(e.dialogId, w.other)).includes('Закрытая тайна'));
  const left = await open(from);
  assert.deepEqual([left.messages.map((m) => m.text), left.lastText, left.contacts.length], [['Закрытая тайна'], 'Закрытая тайна', 1]);
});

test('срок ожидания общий: старое сообщение после починки ключа не уходит, а помечается, и об этом сообщают', async () => {
  const d = await client();
  await ok(w.seller.post(`/inbox/${d.dialogId}/take`));
  net.sent.length = 0;
  // Ключ не подходит: канал просит подождать снова и снова, попытки не тратятся.
  net.answer = () => { throw new ChannelError('Ключ больше не действует', { retryAfter: 600 }); };
  const { id } = await ok(w.seller.post(`/inbox/${d.dialogId}/messages`, { text: 'Ждём вас сегодня в шесть' }));
  await settle(t);
  assert.deepEqual([(await last(d.dialogId)).status, net.sent.length], ['queued', 1]);
  await t.sql`update client_messages set created_at = now() - interval '10 days', next_at = now() where id = ${id}`;
  net.answer = null;
  await settle(t);
  const m = await last(d.dialogId);
  assert.deepEqual([m.status, net.sent.length], ['failed', 1], 'приглашение недельной давности клиенту не ушло');
  assert.match(m.error!, /слишком долго.*Ключ больше не действует/);
  assert.equal((await told(w.seller, '%слишком долго%')).length, 1);
  // Человек проверил и решил отправить: отсчёт начинается заново.
  await ok(w.seller.post(`/inbox/messages/${id}/retry`));
  await settle(t);
  assert.equal((await last(d.dialogId)).status, 'sent');
});

test('CRM_MESSENGERS=official действует и на канал модуля: не принимает, не отправляет, не подключается', async () => {
  let sent = 0;
  registerChannel({ id: 'mod', name: 'Из модуля', icon: 'message-circle', address: 'id', first: true, oneByOne: true, limits: LIMITS, connect: getChannel('own')!.connect, send: async () => { sent++; return { externalId: 'x' }; } });
  const d = await says(t, { channel: 'mod', address: 'm-1', externalId: 'm-1' });
  await ok(w.seller.post(`/inbox/${d.dialogId}/messages`, { text: 'Ждёт очереди' }));
  config.messengers = 'official';
  try {
    await assert.rejects(says(t, { channel: 'mod', address: 'm-1', externalId: 'm-2' }), /только официальные/);
    const r = await w.seller.post(`/inbox/${d.dialogId}/messages`, { text: 'Привет' });
    assert.equal(r.status, 400);
    assert.match(why(r), /только официальные/);
    // То, что уже стояло в очереди, не уходит и говорит почему.
    await settle(t);
    const waiting = await last(d.dialogId);
    assert.deepEqual([waiting.status, sent, /только официальные/.test(waiting.error ?? '')], ['queued', 0, true]);
    assert.equal((await t.admin.post('/channels/accounts', { channel: 'mod', name: 'Ещё один', data: { server: 'https://one.example.com' }, secrets: { token: 'x' } })).status, 400);
    const p = await says(t, { channel: 'plain', address: 'off-1', externalId: 'off-1' });
    await ok(w.seller.post(`/inbox/${p.dialogId}/messages`, { text: 'Официальное и обычное работает' }));
    await settle(t);
    assert.equal((await last(p.dialogId)).status, 'sent');
  } finally {
    config.messengers = 'all';
    removeChannel('mod');
  }
  // Запрет, который не доехал до контейнера, не запрещает ничего.
  const at = (name: string) => readFileSync(new URL(`../../${name}`, import.meta.url), 'utf8');
  assert.match(at('compose.yml'), /CRM_MESSENGERS: \$\{CRM_MESSENGERS:-\}/);
  assert.match(at('.env.example'), /CRM_MESSENGERS=official/);
});

test('код не уходит туда, где его не примут: пауза, закрытое окно, обрыв', async () => {
  const cloud = await connectOne(t, 'cloud', 'Для кодов');
  const d = await says(t, { channel: 'cloud', account: cloud, address: '+12025550122', externalId: 'code-1' });
  const [c] = await t.sql<{ id: string }[]>`select id from contacts where dialog_id = ${d.dialogId}`;
  const code = () => sendVia(t.sql, getChannel('cloud')!, { id: randomUUID(), address: '12025550122', account: cloud, name: '', text: 'Код 123456', replyTo: null, last: null, files: [], meta: {}, requestId: null, userId: null, template: null } as never, c.id);
  net.sent.length = 0;
  await code();
  assert.equal(net.sent.length, 1);
  await ok(t.admin.post(`/channels/accounts/${cloud}/pause`));
  await assert.rejects(code(), /остановил/);
  await ok(t.admin.post(`/channels/accounts/${cloud}/resume`));
  await t.sql`update contacts set until = now() - interval '1 minute' where id = ${c.id}`;
  await assert.rejects(code(), /прошло больше 24 часов/);
  await assert.rejects(sendVia(t.sql, getChannel('cloud')!, { address: 'x' } as never, randomUUID()), ChannelError);
  assert.equal(net.sent.length, 1);
  // Согласие предлагает чат, только пока туда можно писать.
  const p = await says(t, { channel: 'plain', address: 'agree-1', externalId: 'agree-1' });
  assert.equal((await chatContact(t.sql, p.dialogId))?.way, 'chat');
  await t.sql`update contacts set until = now() - interval '1 minute' where dialog_id = ${p.dialogId}`;
  assert.equal(await chatContact(t.sql, p.dialogId), null);
});
