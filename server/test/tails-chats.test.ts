// Удаление группы в чатах: кто может, что видят участники, корзина и окончательное стирание.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { ChatCard, ChatDetail, DeletedChat } from '@crm/shared/company';
import { fullAccess } from '@crm/shared/operations';
import { agent } from './agent-kit.ts';
import { ok } from './bricks-kit.ts';
import { testApp, upload, type Client, type TestApp } from './talk-kit.ts';
import { eraseGroups } from '../src/modules/company/chats.ts';

let t: TestApp;
let [ann, bob, eve]: Client[] = [];
before(async () => {
  t = await testApp();
  ann = await t.user({ roles: ['junior'], team: 'Команда 1', name: 'Анна' });
  bob = await t.user({ roles: ['junior'], team: 'Команда 1', name: 'Боб' });
  eve = await t.user({ roles: ['junior'], team: 'Команда 2', name: 'Ева' });
});
after(() => t?.close());

const choose = (value: string) => ok(t.admin.put('/choices/groupDelete', { value }));
const group = async (name: string, who: Client, others: Client[]) => (await ok(who.post('/chats', { name, userIds: others.map((x) => x.id) }))).id as string;
const say = async (who: Client, chat: string, text: string, files: string[] = []) => (await ok(who.post(`/talk/chats/${chat}`, { text, files }))).id as string;
const chats = async (who: Client) => (await ok<ChatCard[]>(who.get('/chats'))).map((c) => c.id);
const card = (who: Client, id: string) => ok<ChatDetail>(who.get(`/chats/${id}`));
const deleted = (who: Client) => ok<DeletedChat[]>(who.get('/chats/deleted'));
const drop = async (who: Client, id: string) => (await who.del(`/chats/${id}`)).status;

test('обычно группу не удаляет никто, даже администратор', async () => {
  const id = await group('Поход', ann, [bob, t.admin]);
  assert.equal((await card(ann, id)).removable, null, 'кнопки нет');
  const no = await ann.del(`/chats/${id}`);
  assert.deepEqual([no.status, no.body.error.message], [403, 'Группу удалить нельзя, из неё можно только выйти']);
  assert.deepEqual([await drop(t.admin, id), await drop(eve, id)], [403, 404], 'чужая группа неотличима от выдуманной');
  assert.ok((await chats(bob)).includes(id));
});

test('ведущий удаляет группу у всех, возвращает её со всей перепиской, а посторонний и участник не могут', async () => {
  await choose('owner');
  const id = await group('Ремонт офиса', ann, [bob]);
  const file = await upload(t, ann, 'смета.pdf', 'application/pdf');
  await say(ann, id, 'Смета в файле', [file]);
  await say(bob, id, 'Принято');
  assert.deepEqual([(await card(ann, id)).removable, (await card(bob, id)).removable, await drop(bob, id)], [30, null, 403]);
  await ok(ann.del(`/chats/${id}`));

  for (const who of [ann, bob]) {
    assert.ok(!(await chats(who)).includes(id));
    assert.deepEqual([(await who.get(`/chats/${id}`)).status, (await who.get(`/talk/chats/${id}`)).status, (await who.post(`/talk/chats/${id}`, { text: 'ещё' })).status], [404, 404, 404]);
  }
  assert.equal((await bob.get(`/files/${file}`)).status, 404, 'файл закрыт вместе с группой');
  assert.deepEqual(await ok(bob.get(`/chats/search?q=${encodeURIComponent('смета')}`)), []);
  assert.match((await t.sql<{ text: string }[]>`select text from notifications where user_id = ${bob.id} order by id desc limit 1`)[0].text, /Анна удаляет группу «Ремонт офиса»/);
  assert.equal(await drop(ann, id), 404, 'второе нажатие ничего не делает');

  const [bin] = await deleted(ann);
  assert.deepEqual([bin.id, bin.name, bin.people, bin.deletedBy, Math.round((Date.parse(bin.until) - Date.parse(bin.deletedAt)) / 86_400_000)], [id, 'Ремонт офиса', 2, ann.id, 30]);
  assert.deepEqual([await deleted(bob), (await bob.post(`/chats/${id}/restore`)).status], [[], 404]);
  // Правило уже другое, но удалённое по старому всё равно возвращают.
  await choose('nobody');
  await ok(ann.post(`/chats/${id}/restore`));
  assert.equal((await ann.post(`/chats/${id}/restore`)).status, 409);
  assert.deepEqual((await ok(bob.get(`/talk/chats/${id}`))).messages.map((m: { text: string }) => m.text), ['Смета в файле', 'Принято']);
  assert.equal((await bob.get(`/files/${file}`)).status, 200);
  assert.deepEqual((await t.sql<{ action: string }[]>`select action from audit_log where entity = 'chat' and entity_id = ${id} order by id`).map((x) => x.action), ['delete', 'restore']);
});

test('«только администратор»: ведущему отказ, а администратор удаляет лишь группу, где он сам', async () => {
  await choose('admin');
  const [own, other] = [await group('С администратором', ann, [t.admin]), await group('Без администратора', ann, [bob])];
  assert.deepEqual([await drop(ann, own), await drop(ann, other), await drop(t.admin, other), await drop(t.admin, own)], [403, 403, 404, 200]);
  assert.deepEqual((await deleted(t.admin)).map((c) => c.id), [own]);
  // Чат команды и личный чат удалить нельзя при любом ответе.
  const team = (await ok<ChatCard[]>(ann.get('/chats'))).find((c) => c.kind === 'team')!.id;
  const direct = (await ok(t.admin.post('/chats/direct', { userId: ann.id }))).id as string;
  assert.deepEqual([(await ann.del(`/chats/${team}`)).status, await drop(t.admin, direct)], [403, 403]);
});

test('через срок корзины переписка стирается насовсем вместе с файлами, раньше срока остаётся', async () => {
  await choose('owner');
  const [old, young, live] = [await group('Старая', ann, [bob]), await group('Свежая', ann, [bob]), await group('Живая', ann, [bob])];
  const file = await upload(t, ann, 'старое.pdf', 'application/pdf');
  await say(ann, old, 'Первое', [file]);
  for (let i = 0; i < 5; i++) await say(bob, old, `Ответ ${i}`);
  await say(ann, young, 'Останется');
  await ok(ann.del(`/chats/${old}`));
  await ok(ann.del(`/chats/${young}`));
  await t.sql`update chats set closed_at = now() - interval '31 days' where id = ${old}`;
  await t.sql`update chats set closed_at = now() - interval '29 days' where id = ${young}`;
  await eraseGroups(t.sql, 2);
  assert.deepEqual([(await t.sql`select 1 from chats where id = ${old}`).length, (await t.sql`select 1 from talk_messages where chat_id = ${old}`).length], [0, 0]);
  assert.equal((await t.sql`select used_at from files where id = ${file}`)[0].used_at, null, 'файл уберёт общая уборка');
  assert.ok(!(await deleted(ann)).some((c) => c.id === old));
  await ok(ann.post(`/chats/${young}/restore`));
  assert.ok((await chats(bob)).includes(young) && (await chats(bob)).includes(live));
});

test('документ настройки переносит правило, агент меняет его и удаляет группу только с согласия человека', async () => {
  await choose('nobody');
  const id = await group('Группа агента', t.admin, [bob]);
  const ai = await agent(t, t.admin, { full: fullAccess() });
  await ai.fails('run', { operation: 'chats.delete', input: { chat: 'Группа агента' }, ask_human: true }, /Группу удалить нельзя/);
  await ai.ok('apply_config', { doc: { parts: { choices: { groupDelete: 'admin' } } } });
  assert.equal((await ok(t.admin.post('/config/export', {}))).parts.choices.groupDelete, 'admin');

  await ai.fails('run', { operation: 'chats.delete', input: { chat: 'Группа агента' } }, /ask_human/);
  assert.ok((await chats(bob)).includes(id), 'без согласия не удаляется');
  const { ask } = await ai.ok('run', { operation: 'chats.delete', input: { chat: 'Группа агента' }, ask_human: true });
  await ok(t.admin.post(`/agents/asks/${ask}/accept`, {}));
  assert.ok(!(await chats(bob)).includes(id));
  assert.deepEqual((await ai.ok('read', { operation: 'chats.deleted', input: {} })).items.map((c: { name: string }) => c.name).includes('Группа агента'), true);
  await ai.ok('write', { operation: 'chats.restore', input: { chat: 'Группа агента' } });
  assert.ok((await chats(bob)).includes(id));
});
