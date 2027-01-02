// Договор каналов: правка, удаление, отклики, прочитано, печатает, окно ответа, настоящее время, поздний статус, адреса, очередь у каждого подключения.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { DialogDetail } from '@crm/shared/talk';
import { hear, openBus } from '../src/core/bus.ts';
import { changeAddress, ChannelError, patience, setStatus } from '../src/core/channels.ts';
import { choiceOf } from '../src/core/choices.ts';
import { connectOne, does, net, ok, says, settle, world, type World } from './channels-kit.ts';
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
let n = 0;
/** Новый клиент, который уже написал. */
const client = async (more: Record<string, unknown> = {}) => says(t, { channel: 'own', account: own, address: `c-${++n}`, externalId: `in-${n}`, ...more });

test('правка, удаление и отклик доходят до канала один раз, а в переписке остаётся итог', async () => {
  const d = await client();
  const sent = await ok(w.seller.post(`/inbox/${d.dialogId}/messages`, { text: 'Завтра в десять' }));
  await settle(t);
  const m = await last(d.dialogId);
  assert.deepEqual([m.status, m.may], ['sent', ['edit', 'remove']]);
  net.acts.length = 0;
  // Нажали дважды: каналу уходит одна правка.
  await Promise.all([ok(w.seller.patch(`/inbox/messages/${sent.id}`, { text: 'Завтра в одиннадцать' })), ok(w.seller.patch(`/inbox/messages/${sent.id}`, { text: 'Завтра в одиннадцать' }))]);
  assert.deepEqual((await last(d.dialogId)).act, { kind: 'edit', error: null });
  await settle(t);
  assert.deepEqual(net.acts.map((a) => [a.kind, a.text, a.externalId, a.messageId, a.account, a.incoming]), [['edit', 'Завтра в одиннадцать', (await t.sql`select external_id as x from client_messages where id = ${sent.id}`)[0].x, sent.id, own, false]]);
  const fixed = await last(d.dialogId);
  assert.equal(fixed.text, 'Завтра в одиннадцать');
  assert.ok(fixed.editedAt && fixed.act === null);
  assert.equal((await ok(w.seller.get('/inbox'))).items.find((x: { id: string }) => x.id === d.dialogId).lastText, 'Завтра в одиннадцать');
  // Отклик на слова клиента: поставить, поставить тот же, снять.
  await ok(w.seller.put(`/inbox/messages/${d.messageId}/reaction`, { emoji: '👍' }));
  await settle(t);
  await ok(w.seller.put(`/inbox/messages/${d.messageId}/reaction`, { emoji: '👍' }));
  await settle(t);
  assert.equal((await open(d.dialogId)).messages[0].reactions.ours, '👍');
  assert.equal((await w.seller.put(`/inbox/messages/${d.messageId}/reaction`, { emoji: 'x' })).status, 400);
  await ok(w.seller.put(`/inbox/messages/${d.messageId}/reaction`, { emoji: null }));
  await settle(t);
  assert.deepEqual(net.acts.filter((a) => a.kind === 'react').map((a) => [a.text, a.incoming]), [['👍', true], ['', true]]);
  // Удаление: в переписке остаётся отметка, второй раз удалить нельзя.
  await ok(w.seller.del(`/inbox/messages/${sent.id}`));
  await settle(t);
  const gone = await last(d.dialogId);
  assert.deepEqual([gone.removed, gone.may], [true, []]);
  assert.equal((await w.seller.del(`/inbox/messages/${sent.id}`)).status, 400);
  assert.equal(net.acts.filter((a) => a.kind === 'remove').length, 1);
  assert.equal((await t.sql`select 1 from audit_log where entity = 'dialog' and action = 'delete' and data ->> 'messageId' = ${sent.id}`).length, 1);
});

test('чужое сообщение не исправить, срок правки канала соблюдается, канал без правки отказывает понятно', async () => {
  const d = await client();
  const sent = await ok(w.seller.post(`/inbox/${d.dialogId}/messages`, { text: 'Моё' }));
  await settle(t);
  assert.deepEqual((await last(d.dialogId, w.other)).may, [], 'чужие слова другой сотрудник не меняет');
  assert.equal((await w.other.patch(`/inbox/messages/${sent.id}`, { text: 'Чужое' })).status, 400);
  assert.equal((await w.other.del(`/inbox/messages/${sent.id}`)).status, 400);
  await t.sql`update client_messages set at = at - interval '16 minutes' where dialog_id = ${d.dialogId}`;
  assert.deepEqual((await last(d.dialogId)).may, ['remove'], 'пятнадцать минут на правку прошли');
  assert.equal((await w.seller.patch(`/inbox/messages/${sent.id}`, { text: 'Поздно' })).status, 400);
  assert.equal((await w.seller.patch(`/inbox/messages/${d.messageId}`, { text: 'За клиента' })).status, 400);
  // Без права на диалог сообщение неотличимо от несуществующего.
  const stranger = await t.user({ roles: [], team: 'Команда 2', name: 'Чужой' });
  for (const r of [stranger.patch(`/inbox/messages/${sent.id}`, { text: 'x' }), stranger.del(`/inbox/messages/${sent.id}`), stranger.put(`/inbox/messages/${d.messageId}/reaction`, { emoji: '👍' })]) assert.equal((await r).status, 404);
  const p = await says(t, { channel: 'plain', externalId: 'p-1', address: 'p-1' });
  const x = await ok(w.seller.post(`/inbox/${p.dialogId}/messages`, { text: 'Привет' }));
  await settle(t);
  assert.deepEqual((await last(p.dialogId)).may, []);
  assert.equal((await w.seller.patch(`/inbox/messages/${x.id}`, { text: 'Нет' })).status, 400);
});

test('сбой канала: правка ждёт и повторяется, отказ сервиса виден у сообщения', async () => {
  const d = await client();
  const sent = await ok(w.seller.post(`/inbox/${d.dialogId}/messages`, { text: 'Раз' }));
  await settle(t);
  net.act = () => { throw new Error('обрыв'); };
  await ok(w.seller.patch(`/inbox/messages/${sent.id}`, { text: 'Два' }));
  await settle(t);
  assert.equal((await last(d.dialogId)).text, 'Раз', 'пока канал не принял, у клиента старый текст, и у нас тоже');
  assert.deepEqual([...(await t.sql`select status, attempts from client_acts where message_id = ${sent.id}`)], [{ status: 'queued', attempts: 1 }]);
  net.act = null;
  await t.sql`update client_acts set next_at = now() where status = 'queued'`;
  await settle(t);
  assert.equal((await last(d.dialogId)).text, 'Два');
  net.act = () => { throw new ChannelError('Сообщение слишком старое', { fatal: true }); };
  await ok(w.seller.patch(`/inbox/messages/${sent.id}`, { text: 'Три' }));
  await settle(t);
  net.act = null;
  const m = await last(d.dialogId);
  assert.deepEqual([m.text, m.act], ['Два', { kind: 'edit', error: 'Сообщение слишком старое' }]);
  // Сервер остановился посреди действия: оно повторяется, а не теряется.
  await ok(w.seller.patch(`/inbox/messages/${sent.id}`, { text: 'Четыре' }));
  await t.sql`update client_acts set status = 'sending', attempts = 1, next_at = now() - interval '1 second' where message_id = ${sent.id}`;
  await settle(t);
  await settle(t);
  assert.equal((await last(d.dialogId)).text, 'Четыре');
});

test('не ушедшее сообщение отменяется у себя, канал о нём не узнаёт', async () => {
  const d = await client();
  net.alive[own] = 'Телефон без связи';
  const sent = await ok(w.seller.post(`/inbox/${d.dialogId}/messages`, { text: 'Не надо' }));
  await settle(t);
  const waiting = await last(d.dialogId);
  assert.deepEqual([waiting.status, waiting.error, waiting.may], ['queued', 'Телефон без связи', ['remove']]);
  const [before, acts] = [net.sent.length, net.acts.length];
  await ok(w.seller.del(`/inbox/messages/${sent.id}`));
  delete net.alive[own];
  await t.sql`update client_messages set next_at = now() where status = 'queued'`;
  await settle(t);
  assert.deepEqual([net.sent.length, net.acts.length], [before, acts]);
  const m = await last(d.dialogId);
  assert.deepEqual([m.status, m.removed, m.error], ['failed', true, 'Отправку отменили']);
  await ok(w.seller.post(`/inbox/${d.dialogId}/messages`, { text: 'Следующее' }));
  await settle(t);
  assert.equal((await last(d.dialogId)).status, 'sent', 'отменённое не держит очередь');
});

test('отправку отменили, а сообщение всё-таки дошло: в переписке оно есть, и удалить его можно у клиента', async () => {
  const d = await client();
  net.answer = () => { throw new ChannelError('Связь оборвалась'); };
  const sent = await ok(w.seller.post(`/inbox/${d.dialogId}/messages`, { text: 'Ошиблась чатом' }));
  await settle(t);
  net.answer = null;
  await ok(w.seller.del(`/inbox/messages/${sent.id}`));
  assert.equal((await last(d.dialogId)).removed, true);
  await t.sql.begin((tx) => setStatus(tx, { channel: 'own', account: own, id: sent.id, externalId: 'late-gone', status: 'sent' }));
  let m = await last(d.dialogId);
  assert.deepEqual([m.status, m.removed, m.may], ['sent', false, ['edit', 'remove']]);
  await ok(w.seller.del(`/inbox/messages/${sent.id}`));
  await settle(t);
  assert.equal((await last(d.dialogId)).removed, true, 'удалили уже у клиента');
  await t.sql.begin((tx) => setStatus(tx, { channel: 'own', account: own, id: sent.id, status: 'read' }));
  assert.equal((await last(d.dialogId)).removed, true, 'и обратно оно не возвращается');
  // То же, когда завис сам канал: сообщение уже сочли неотправленным и отменили, а он его всё-таки отправил.
  const was = { ...patience };
  Object.assign(patience, { send: 100, grace: 100 });
  let done = () => {};
  net.answer = async () => { await new Promise<void>((go) => { done = go; }); return { externalId: 'slow-gone' }; };
  const slow = await ok(w.seller.post(`/inbox/${d.dialogId}/messages`, { text: 'Долго' }));
  await settle(t);
  Object.assign(patience, was);
  net.answer = null;
  await ok(w.seller.del(`/inbox/messages/${slow.id}`));
  done();
  for (let i = 0; i < 50 && (m = await last(d.dialogId)).status !== 'sent'; i++) await new Promise((go) => setTimeout(go, 20));
  assert.deepEqual([m.text, m.status, m.removed], ['Долго', 'sent', false]);
});

test('клиент правит, удаляет и ставит отклики: повтор и опоздание ничего не портят, чужой номер не найден', async () => {
  const d = await client({ text: 'Хочу красный' });
  const at = (await t.sql`select c.address from contacts c where c.dialog_id = ${d.dialogId}`)[0].address;
  const ext = (await t.sql`select external_id as x from client_messages where id = ${d.messageId}`)[0].x;
  const act = (a: object) => does(t, { channel: 'own', account: own, address: at, externalId: ext, kind: 'edit', ...a } as never);
  assert.equal(await act({ text: 'Хочу синий', at: new Date() }), true);
  assert.equal(await act({ text: 'Хочу синий' }), true);
  await act({ text: 'Хочу зелёный', at: new Date(Date.now() - 60_000) });
  let m = (await open(d.dialogId)).messages[0];
  assert.equal(m.text, 'Хочу синий', 'опоздавшая старая правка новую не отменяет');
  assert.ok(m.editedAt);
  // Нет такого клиента, нет такого сообщения, чужая сторона, мусор вместо времени.
  assert.equal(await act({ address: 'нет', text: 'x' }), false);
  assert.equal(await act({ externalId: 'нет', text: 'x' }), false);
  assert.equal(await act({ out: true, text: 'x' }), false, 'наши правки чужого сообщения не меняют');
  assert.equal(await act({ text: '  ', at: 'когда-то' }), true);
  assert.equal((await open(d.dialogId)).messages[0].text, 'Хочу синий', 'пустая правка сообщение не стирает');
  await act({ kind: 'react', text: '❤' });
  assert.equal((await open(d.dialogId)).messages[0].reactions.client, '❤');
  await act({ kind: 'react', text: '' });
  assert.equal((await open(d.dialogId)).messages[0].reactions.client, null);
  // Удалил: диалог больше не ждёт ответа, текста по умолчанию у нас тоже нет.
  assert.ok((await open(d.dialogId)).waitingSince);
  await act({ kind: 'remove' });
  await act({ kind: 'remove' });
  const x = await open(d.dialogId);
  m = x.messages[0];
  assert.deepEqual([m.removed, m.text, x.waitingSince, x.lastText], [true, '', null, 'Сообщение удалено']);
  assert.equal(await act({ text: 'Воскресло' }), true);
  assert.equal((await open(d.dialogId)).messages[0].text, '', 'удалённое правкой не вернуть');
  // Компания решила оставлять удалённое клиентом.
  assert.equal(await choiceOf(t.sql, 'clientGone'), false);
  await ok(t.admin.put('/choices/clientGone', { value: true }));
  const e = await client({ text: 'Дайте скидку' });
  const [c] = await t.sql`select c.address, m.external_id from client_messages m join contacts c on c.id = m.contact_id where m.id = ${e.messageId}`;
  await does(t, { channel: 'own', account: own, address: c.address, externalId: c.external_id, kind: 'remove' });
  m = (await open(e.dialogId)).messages[0];
  assert.deepEqual([m.removed, m.text], [true, 'Дайте скидку']);
  await ok(t.admin.put('/choices/clientGone', { value: false }));
});

test('прочитано: по ответу всегда, по открытию только с разрешения и только у того, кто ведёт диалог', async () => {
  const reads = () => net.acts.filter((a) => a.kind === 'read').length;
  const d = await client();
  let was = reads();
  assert.deepEqual(await ok(w.seller.post(`/inbox/${d.dialogId}/read`, { by: 'open' })), { marked: false }, 'по умолчанию открыть ещё не значит прочитать');
  assert.deepEqual(await ok(w.seller.post(`/inbox/${d.dialogId}/read`)), { marked: true });
  assert.deepEqual(await ok(w.seller.post(`/inbox/${d.dialogId}/read`)), { marked: false }, 'второй раз сообщать не о чем');
  await settle(t);
  assert.equal(reads(), was + 1);
  // Ответ сам отмечает прочитанным.
  await client();
  const e = await client();
  await ok(w.seller.post(`/inbox/${e.dialogId}/messages`, { text: 'Да' }));
  await settle(t);
  assert.equal(reads(), was + 2);
  was = reads();
  await ok(t.admin.patch(`/channels/accounts/${own}`, { reads: 'open' }));
  const f = await client();
  await ok(w.seller.post(`/inbox/${f.dialogId}/take`));
  assert.deepEqual(await ok(t.admin.post(`/inbox/${f.dialogId}/read`, { by: 'open' })), { marked: false }, 'руководитель заглянул: клиент этого не видит');
  assert.deepEqual(await ok(w.seller.post(`/inbox/${f.dialogId}/read`, { by: 'open' })), { marked: true });
  await settle(t);
  assert.equal(reads(), was + 1);
  await ok(t.admin.patch(`/channels/accounts/${own}`, { reads: 'answer' }));
  // Печатает: не чаще раза в несколько секунд, сбой никого не беспокоит.
  net.acts.length = 0;
  net.act = () => { throw new Error('обрыв'); };
  await ok(w.seller.post(`/inbox/${f.dialogId}/typing`));
  await ok(w.seller.post(`/inbox/${f.dialogId}/typing`, { contactId: null }));
  await settle(t);
  net.act = null;
  assert.equal(net.acts.filter((a) => a.kind === 'typing').length, 1);
  assert.equal((await t.sql`select 1 from client_acts where kind = 'typing'`).length, 0);
});

test('окно ответа: обычный текст после срока не уходит, одобренный шаблон уходит', async () => {
  const cloud = await connectOne(t, 'cloud', 'Официальный номер');
  const d = await says(t, { channel: 'cloud', account: cloud, address: '+1 202 555 0101', externalId: 'w-1' });
  let c = (await open(d.dialogId)).contacts[0];
  assert.ok(c.until && Math.abs(new Date(c.until).getTime() - Date.now() - 24 * 3_600_000) < 60_000);
  assert.deepEqual([c.closed, c.template, c.account], [null, false, 'Официальный номер']);
  await ok(w.seller.post(`/inbox/${d.dialogId}/messages`, { text: 'Успели' }));
  await t.sql`update contacts set until = now() - interval '1 minute', last_in_at = now() - interval '25 hours' where channel = 'cloud'`;
  c = (await open(d.dialogId)).contacts[0];
  assert.match(c.closed!, /прошло больше 24 часов/);
  assert.equal(c.template, true);
  const late = await w.seller.post(`/inbox/${d.dialogId}/messages`, { text: 'Опоздали' });
  assert.equal(late.status, 400);
  assert.match(JSON.stringify(late.body), /Официальный/);
  const list = await ok(w.seller.get(`/inbox/templates?contactId=${c.id}`));
  assert.deepEqual(list.map((x: { id: string }) => x.id), ['ready']);
  assert.equal((await w.seller.post(`/inbox/${d.dialogId}/messages`, { template: { id: 'ready', values: ['Анна'] } })).status, 400, 'место не заполнено');
  assert.equal((await w.seller.post(`/inbox/${d.dialogId}/messages`, { template: { id: 'другой', values: [] } })).status, 400);
  net.sent.length = 0;
  await ok(w.seller.post(`/inbox/${d.dialogId}/messages`, { template: { id: 'ready', values: ['Анна', '15'] } }));
  await settle(t);
  assert.deepEqual(net.sent.at(-1)!.template, { id: 'ready', lang: 'ru', values: ['Анна', '15'] });
  assert.equal((await last(d.dialogId)).text, 'Здравствуйте, Анна! Заказ 15 готов.');
  // Клиент написал снова: окно открылось. Опоздавшее старое сообщение его не укорачивает.
  await says(t, { channel: 'cloud', account: cloud, address: '+12025550101', externalId: 'w-2' });
  await says(t, { channel: 'cloud', account: cloud, address: '+12025550101', externalId: 'w-0', at: new Date(Date.now() - 20 * 3_600_000) });
  c = (await open(d.dialogId)).contacts[0];
  assert.ok(new Date(c.until!).getTime() > Date.now() + 23 * 3_600_000 && c.closed === null);
  // Срок назвал сам сервис.
  await says(t, { channel: 'cloud', account: cloud, address: '+12025550101', externalId: 'w-3', until: new Date(Date.now() + 72 * 3_600_000) });
  assert.ok(new Date((await open(d.dialogId)).contacts[0].until!).getTime() > Date.now() + 71 * 3_600_000);
});

test('сообщение, которое опоздало из-за обрыва, встаёт на своё место', async () => {
  const d = await client({ text: 'Второе' });
  const [c] = await t.sql`select address from contacts where dialog_id = ${d.dialogId}`;
  const hour = new Date(Date.now() - 3_600_000);
  await says(t, { channel: 'own', account: own, address: c.address, externalId: `late-${n}`, text: 'Первое', at: hour });
  let x = await open(d.dialogId);
  assert.deepEqual(x.messages.map((m) => m.text), ['Первое', 'Второе']);
  assert.equal(x.lastText, 'Второе');
  assert.equal(new Date(x.waitingSince!).getTime(), hour.getTime(), 'клиент ждёт с первого своего сообщения');
  // Пока сервер молчал, на вопрос ответили с телефона.
  const e = await says(t, { channel: 'own', account: own, address: 'ph-1', externalId: 'ph-1', text: 'Ответ с телефона', out: true, at: new Date(Date.now() - 1_800_000) });
  await says(t, { channel: 'own', account: own, address: 'ph-1', externalId: 'ph-0', text: 'Вопрос', at: hour });
  x = await open(e.dialogId);
  assert.deepEqual(x.messages.map((m) => m.text), ['Вопрос', 'Ответ с телефона']);
  assert.equal(x.waitingSince, null, 'на это уже ответили');
  // Время из будущего и бессмыслица считаются «сейчас».
  const f = await client({ at: new Date(Date.now() + 86_400_000) });
  assert.ok(new Date((await last(f.dialogId)).at).getTime() <= Date.now());
  const g = await client({ at: 'вчера' });
  assert.ok(new Date((await last(g.dialogId)).at).getTime() > Date.now() - 60_000);
});

test('поздний статус по id сообщения CRM: номер сервиса запоминается, назад статус не идёт', async () => {
  const d = await client();
  net.answer = () => ({ later: 10 });
  const sent = await ok(w.seller.post(`/inbox/${d.dialogId}/messages`, { text: 'Ждём судьбу' }));
  await settle(t);
  net.answer = null;
  assert.equal((await last(d.dialogId)).status, 'sending');
  const status = (s: object) => t.sql.begin((tx) => setStatus(tx, { channel: 'own', status: 'sent', ...s } as never)) as unknown as Promise<boolean>;
  assert.equal(await status({ id: sent.id, externalId: 'svc-9' }), true);
  assert.equal((await last(d.dialogId)).status, 'sent');
  assert.equal(await status({ externalId: 'svc-9', status: 'read' }), true);
  assert.equal(await status({ externalId: 'svc-9', status: 'delivered' }), true);
  assert.equal((await last(d.dialogId)).status, 'read');
  assert.equal(await status({ id: 'не номер' }), false);
  assert.equal(await status({ id: sent.id, channel: 'plain' }), false, 'чужой канал чужое сообщение не тронет');
  // before: прочитано и всё, что писали раньше.
  const [a, b] = [await ok(w.seller.post(`/inbox/${d.dialogId}/messages`, { text: 'А' })), await ok(w.seller.post(`/inbox/${d.dialogId}/messages`, { text: 'Б' }))];
  await settle(t);
  await settle(t);
  await status({ id: b.id, status: 'read', before: true });
  assert.deepEqual((await t.sql`select status from client_messages where id in ${t.sql([a.id, b.id])}`).map((x) => x.status), ['read', 'read']);
  // Наше же сообщение вернулось от сервиса раньше, чем мы записали номер: в переписке оно одно.
  net.answer = async (m) => {
    await says(t, { channel: 'own', account: own, address: m.address, externalId: 'echo-1', text: m.text, out: true });
    return { externalId: 'echo-1' };
  };
  await ok(w.seller.post(`/inbox/${d.dialogId}/messages`, { text: 'Эхо' }));
  await settle(t);
  net.answer = null;
  assert.equal((await open(d.dialogId)).messages.filter((m) => m.text === 'Эхо').length, 1);
});

test('внутренний номер клиента: показывается подпись, а смена номера переписку не рвёт', async () => {
  const d = await client({ name: '', label: '+12025550144', address: 'lid-1', externalId: 'lid-1' });
  const x = await open(d.dialogId);
  assert.deepEqual([x.name, x.contacts[0].label], ['+12025550144', '+12025550144']);
  const move = (c: object) => t.sql.begin((tx) => changeAddress(tx, { channel: 'own', account: own, ...c } as never)) as unknown as Promise<boolean>;
  assert.equal(await move({ from: 'lid-1', to: 'jid-1', phone: '+12025550144' }), true);
  assert.equal(await move({ from: 'lid-1', to: 'jid-1' }), false, 'повтор ничего не меняет');
  await says(t, { channel: 'own', account: own, address: 'jid-1', externalId: 'jid-1', name: 'Мария' });
  const y = await open(d.dialogId);
  assert.deepEqual([y.contacts.length, y.contacts[0].address, y.contacts[0].phone, y.name], [1, 'jid-1', '12025550144', 'Мария'], 'имя стало известно');
  // По новому адресу переписка уже была: это один человек.
  const e = await client({ address: 'lid-2', externalId: 'lid-2' });
  const f = await client({ address: 'jid-2', externalId: 'jid-2' });
  await move({ from: 'lid-2', to: 'jid-2' });
  assert.equal((await w.seller.get(`/inbox/${e.dialogId}`)).status, 404);
  assert.equal((await open(f.dialogId)).messages.length, 2);
});

test('диалоги свелись сами: уведомления ведут в тот, что остался, и открытая страница узнаёт, куда перейти', async () => {
  const pushed: string[] = [];
  hear('push', (p: { topic: string } | null) => void (p && pushed.push(p.topic)));
  const close = await openBus(t.sql);
  const [from, into] = [await client({ address: 'twin-a', externalId: 'twin-a' }), await client({ address: 'twin-b', externalId: 'twin-b' })];
  await settle(t);
  const links = async (id: string) => (await t.sql`select link from notifications where link like ${`/inbox/${id}%`}`).length;
  const [a, b] = [await links(from.dialogId), await links(into.dialogId)];
  assert.ok(a > 0 && b > 0);
  await t.sql.begin((tx) => changeAddress(tx, { channel: 'own', account: own, from: 'twin-a', to: 'twin-b' }));
  assert.equal((await w.seller.get(`/inbox/${from.dialogId}`)).status, 404);
  assert.deepEqual([await links(from.dialogId), await links(into.dialogId)], [0, a + b]);
  const topic = `inbox:${into.dialogId}:${from.dialogId}`;
  for (let i = 0; i < 100 && !pushed.includes(topic); i++) await new Promise((go) => setTimeout(go, 20));
  assert.ok(pushed.includes(topic));
  await close();
});

test('у каждого подключения своя очередь: номер без связи не держит остальные', async () => {
  const second = await connectOne(t, 'own', 'Второй номер');
  const [a, b] = [await client(), await client({ account: second })];
  net.alive[own] = 'Нет связи с телефоном';
  await ok(w.seller.post(`/inbox/${a.dialogId}/messages`, { text: 'Стоит' }));
  await ok(w.seller.post(`/inbox/${b.dialogId}/messages`, { text: 'Идёт' }));
  await settle(t);
  const [x, y] = [await last(a.dialogId), await last(b.dialogId)];
  assert.deepEqual([x.status, x.error, y.status], ['queued', 'Нет связи с телефоном', 'sent']);
  assert.equal((await t.sql`select attempts from client_messages where id = ${x.id}`)[0].attempts, 0, 'ожидание попыток не тратит');
  delete net.alive[own];
  await t.sql`update client_messages set next_at = now() where status = 'queued'`;
  await settle(t);
  assert.equal((await last(a.dialogId)).status, 'sent');
  // Ждали дольше, чем решила компания: сообщение не ушло, и об этом видно.
  net.alive[own] = 'Нет связи с телефоном';
  await ok(w.seller.post(`/inbox/${a.dialogId}/messages`, { text: 'Старое' }));
  await t.sql`update client_messages set created_at = now() - interval '30 days' where status = 'queued'`;
  await settle(t);
  assert.deepEqual([(await last(a.dialogId)).status, (await last(a.dialogId)).error], ['failed', 'Нет связи с телефоном']);
  delete net.alive[own];
  await ok(w.seller.post(`/inbox/messages/${(await last(a.dialogId)).id}/retry`));
  await settle(t);
  assert.equal((await last(a.dialogId)).status, 'sent');
});
