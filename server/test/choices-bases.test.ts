// Правила баз: причина удаления, стирание из корзины насовсем, кто видит историю строки.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { agent } from './agent-kit.ts';
import { edit, makeBase, ok, testApp, type Client, type TestApp } from './bricks-kit.ts';
import { roleFor } from './guard-kit.ts';
import { upload } from './talk-kit.ts';

let t: TestApp;
let base: Awaited<ReturnType<typeof makeBase<'Имя' | 'Файл'>>>;
let [worker, viewer, keeper]: Client[] = [];
const choose = (id: string, value: unknown) => ok(t.admin.put(`/choices/${id}`, { value }));
const usual = async () => { await t.sql`delete from settings where key = 'choices'`; };
const refused = async (who: Client, id: string, value: unknown) => assert.equal((await who.put(`/choices/${id}`, { value })).status, 403, id);
const bin = (who: Client) => ok(who.get(`/bases/${base.id}/trash`));

before(async () => {
  t = await testApp();
  base = await makeBase(t, { Имя: { type: 'text' }, Файл: { type: 'file' } });
  await roleFor(t, 'worker', base.id, { remove: 'all' });
  await roleFor(t, 'viewer', base.id, { edit: 'none', create: false });
  await roleFor(t, 'keeper', base.id, { remove: 'all' });
  await t.sql`insert into grants (role_id, object, object_id, rights) select id, 'cap', 'bases', 'true' from roles where key = 'keeper'`;
  [worker, viewer, keeper] = [await t.user({ roles: ['worker'], name: 'Анна' }), await t.user({ roles: ['viewer'], name: 'Боб' }), await t.user({ roles: ['keeper'], name: 'Вера' })];
});
after(() => t.close());

test('причину удаления спрашивают, только если так решила компания, и видна она в истории и в корзине', async () => {
  const [one, two, three, four] = [await base.add({ Имя: 'Один' }), await base.add({ Имя: 'Два' }), await base.add({ Имя: 'Три' }), await base.add({ Имя: 'Четыре' })];
  await ok(worker.del(`/rows/${one}`));
  await refused(worker, 'rowReason', true);
  await ok(keeper.put('/choices/rowReason', { value: true }));
  const no = await worker.del(`/rows/${two}`);
  assert.deepEqual([no.status, no.body.error.fields.reason], [400, 'Напишите причину']);
  assert.equal((await worker.post(`/bases/${base.id}/bulk`, { ids: [two], action: 'delete' })).status, 400);
  await ok(worker.del(`/rows/${two}`, { reason: 'Дубль' }));
  assert.equal((await ok(worker.post(`/bases/${base.id}/bulk`, { ids: [three], action: 'delete', reason: 'Просил клиент' }))).done, 1);
  const seen = Object.fromEntries((await bin(worker)).rows.map((r: any) => [r.id, r.reason]));
  assert.deepEqual([seen[one], seen[two], seen[three]], [null, 'Дубль', 'Просил клиент']);
  await ok(worker.post(`/rows/${two}/restore`));
  assert.equal((await ok(worker.get(`/rows/${two}/history`))).items.find((h: any) => h.event === 'delete').reason, 'Дубль');

  // Агент узнаёт о правиле из отказа и передаёт причину тем же полем.
  const a = await agent(t, t.admin, { scopes: { bases: { '*': 'remove' } } });
  assert.match(JSON.stringify(await a.fails('run', { operation: 'rows.remove', input: { rows: [four] }, ask_human: false }, /почему удаляете/)), /reason/);
  await a.ok('run', { operation: 'rows.remove', input: { rows: [four], reason: 'Ошибка ввода' } });
  assert.equal((await bin(worker)).rows.find((r: any) => r.id === four).reason, 'Ошибка ввода');
  await usual();
});

test('стереть строку раньше срока: обычно никто, по решению компании администратор или тот, кто управляет базами', async () => {
  const file = await upload(t, t.admin, 'паспорт.pdf', 'application/pdf');
  const id = await base.add({ Имя: 'Просил удалить', Файл: [file] });
  const other = await base.add({ Имя: 'Второй' });
  const erase = (who: Client, row = id) => who.post(`/rows/${row}/erase`);
  await choose('rowErase', 'admin');
  assert.equal((await erase(t.admin)).status, 404, 'сначала строка уходит в корзину');
  for (const row of [id, other]) await ok(t.admin.del(`/rows/${row}`));
  await usual();
  assert.deepEqual([(await erase(t.admin)).status, (await bin(t.admin)).erase], [403, false]);
  assert.match((await erase(t.admin)).body.error.message, /«Правила»/);
  await refused(keeper, 'rowErase', 'bases');

  await choose('rowErase', 'admin');
  assert.deepEqual([(await erase(keeper)).status, (await bin(keeper)).erase, (await bin(t.admin)).erase], [403, false, true]);
  const [p] = await t.sql`select id from processes limit 1`;
  const [r] = await t.sql`insert into requests (process_id, version, title, status, row_id) values (${p.id}, 1, 'Идёт', 'active', ${id}) returning id`;
  assert.equal((await erase(t.admin)).status, 409, 'по строке идёт заявка');
  await t.sql`update requests set status = 'done' where id = ${r.id}`;
  await ok(erase(t.admin));
  assert.deepEqual([(await t.sql`select 1 from rows where id = ${id}`).length, (await t.sql`select 1 from row_history where row_id = ${id}`).length, (await t.sql`select used_at from files where id = ${file}`)[0].used_at], [0, 0, null]);
  const [log] = await t.sql`select title from audit_log where action = 'erase' and entity_id = ${id}`;
  assert.ok(log && !log.title.includes('Просил удалить'), 'в журнале остаётся номер, а не имя');

  await choose('rowErase', 'bases');
  assert.equal((await erase(worker, other)).status, 403);
  await ok(erase(keeper, other));
  await usual();
});

test('агент видит стирание только там, где компания его открыла, и всё равно спрашивает человека', async () => {
  const id = await base.add({ Имя: 'Для агента' });
  await ok(t.admin.del(`/rows/${id}`));
  const a = await agent(t, t.admin, { scopes: { bases: { '*': 'remove' } } });
  const listed = async () => JSON.stringify(await a.call('find_operations', { query: 'стереть строку насовсем' }));
  assert.doesNotMatch(await listed(), /rows\.erase/, 'пока правило закрыто, агент этой операции не видит');
  await a.fails('run', { operation: 'rows.erase', input: { rows: [id] } }, /ask_human|нельзя/);
  await choose('rowErase', 'admin');
  assert.match(await listed(), /rows\.erase/);
  await a.fails('run', { operation: 'rows.erase', input: { rows: [id] } }, /ask_human/);
  assert.equal((await t.sql`select 1 from rows where id = ${id}`).length, 1);
  await usual();
});

test('историю строки видят все, кому она открыта, те, кто её меняет, или те, кто управляет базами', async () => {
  const id = await base.add({ Имя: 'История' });
  await edit(t, id, { [base.f.Имя]: 'История новая' });
  const all = async () => Promise.all([viewer, worker, keeper, t.admin].map(async (who) => {
    const [h, card] = [(await who.get(`/rows/${id}/history`)).status, (await ok(who.get(`/rows/${id}`))).can.history];
    assert.equal(h === 200, card, 'вкладка есть, только если история откроется');
    return h;
  }));
  assert.deepEqual(await all(), [200, 200, 200, 200]);
  await choose('rowHistory', 'edit');
  assert.deepEqual(await all(), [403, 200, 200, 200]);
  await choose('rowHistory', 'bases');
  assert.deepEqual(await all(), [403, 403, 200, 200]);
  await refused(viewer, 'rowHistory', 'view');
  await usual();
});
