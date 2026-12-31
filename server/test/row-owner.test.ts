// Ответственный за строку: поле «Он и отвечает за строку» и назначение из шага «Строка в базе».
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { ConfigDoc, Plan } from '@crm/shared/config/doc';
import { everything } from '@crm/shared/fields';
import { emptyDef, type Executor, type RecordStep, type Step, type TaskStep } from '@crm/shared/process';
import { checkDef } from '@crm/shared/publish';
import { draft, each, edit, finished, makeBase, ok, publish, start, testApp, when, type Client, type TestApp } from './bricks-kit.ts';
import { agent } from './agent-kit.ts';
import { all, makeKey } from './api-kit.ts';
import { loadUser } from '../src/core/access.ts';
import { loadWorld } from '../src/modules/processes/world.ts';

let t: TestApp;
let lead: Client;
let anna: Client;
let boris: Client;
let other: Client;
let junior: string;
before(async () => {
  t = await testApp();
  lead = await t.user({ roles: ['lead'], team: 'Команда 1', name: 'Вера' });
  anna = await t.user({ roles: ['junior'], team: 'Команда 1', name: 'Анна' });
  boris = await t.user({ roles: ['junior'], team: 'Команда 2', name: 'Борис' });
  other = await t.user({ roles: ['junior'], team: 'Команда 1', name: 'Ольга' });
  junior = await t.id('roles', 'junior');
});
after(() => t?.close());

const holds = async (rowId: string) => {
  const [r] = await t.sql<{ owner_id: string | null; team: string | null }[]>`select r.owner_id, (select name from teams where id = r.team_id) as team from rows r where r.id = ${rowId}`;
  return [r.owner_id, r.team];
};
const told = async (u: Client) => (await t.sql<{ text: string }[]>`select text from notifications where user_id = ${u.id} order by created_at`).map((x) => x.text);
const nameOf = async (baseId: string) => (await t.sql<{ name: string }[]>`select name from bases where id = ${baseId}`)[0].name;
/** Уведомления о строках этой базы и пустая чаша для следующих. */
const heard = async (baseId: string, ...list: Client[]) => {
  const base = await nameOf(baseId);
  const out = [];
  for (const u of list) out.push((await told(u)).filter((x) => x.includes(`«${base}»`)));
  await t.sql`delete from notifications where user_id = any(${list.map((u) => u.id)}::uuid[])`;
  return out;
};
const log = async (request: string) => (await t.sql<{ text: string }[]>`select text from request_log where request_id = ${request} order by id`).map((x) => x.text).join('\n');
const role = (o: Partial<Extract<Executor, { kind: 'role' }>> = {}): Executor => ({ kind: 'role', roleId: junior, team: 'any', ...o });
const create = (baseId: string, field: string, o: Partial<RecordStep> = {}): Step => ({ id: 'rec', kind: 'record', op: 'create', baseId, target: 'filter', filter: everything, set: [{ fieldId: field, value: { value: 'Новая' } }], ...o });
const grant = (baseId: string, rights: object) => ok(t.admin.put('/grants', { roleId: junior, object: 'base', objectId: baseId, rights: { view: 'all', create: true, edit: 'all', remove: 'none', import: true, export: false, hidden: [], readonly: [], ...rights } }));

test('ответственный и команда строки следуют за полем, откуда бы его ни поменяли', async () => {
  const b = await makeBase(t, { Имя: { type: 'text' }, Ведёт: { type: 'user', owner: true } });
  assert.match((await t.admin.post(`/bases/${b.id}/fields`, { name: 'Второй', type: 'user', owner: true })).body.error.fields.owner, /одно/);
  await grant(b.id, {});

  const empty = await b.add({ Имя: 'Без человека' });
  assert.deepEqual((await holds(empty))[0], t.admin.id, 'поле пустое: отвечает тот, кто создал');
  const row = await b.add({ Имя: 'Первая', Ведёт: anna.id });
  assert.deepEqual(await holds(row), [anna.id, 'Команда 1']);
  await ok(edit(t, row, { [b.f.Ведёт]: boris.id }));
  assert.deepEqual(await holds(row), [boris.id, 'Команда 2'], 'команда идёт за ответственным');

  // Ответственного поменяли в самой строке: поле не расходится с ним.
  const [{ version }] = await t.sql<{ version: number }[]>`select version from rows where id = ${row}`;
  await ok(t.admin.patch(`/rows/${row}`, { data: {}, ownerId: other.id, version }));
  assert.equal((await b.row(row)).Ведёт, other.id);
  assert.deepEqual(await holds(row), [other.id, 'Команда 1']);
  await ok(edit(t, row, { [b.f.Ведёт]: null }));
  assert.equal((await holds(row))[0], null, 'поле очистили: ответственного нет');

  // Все строки сразу и правка другого поля, которая никого не меняет.
  await ok(t.admin.post(`/bases/${b.id}/bulk`, { action: 'edit', ids: [row, empty], data: { [b.f.Ведёт]: anna.id } }));
  assert.deepEqual([(await holds(row))[0], (await holds(empty))[0]], [anna.id, anna.id]);
  await ok(edit(t, row, { [b.f.Имя]: 'Переименована' }));
  assert.equal((await holds(row))[0], anna.id);

  await t.settle();
  assert.deepEqual((await told(anna)).filter((x) => /отвечаете/.test(x)), [`Теперь вы отвечаете за новые строки базы «${await nameOf(b.id)}»: 2`], 'о строках, которые ему отдали, сотрудник узнаёт одним уведомлением');
  const history = await ok(t.admin.get(`/rows/${row}/history`));
  assert.match(JSON.stringify(history), /@owner/);
});

test('кому поле закрыто для правки, тот и ответственного не поменяет', async () => {
  const b = await makeBase(t, { Имя: { type: 'text' }, Ведёт: { type: 'user', owner: true } });
  await grant(b.id, { readonly: [b.f.Ведёт] });
  const row = await b.add({ Имя: 'Сделка', Ведёт: anna.id });
  const [{ version }] = await t.sql<{ version: number }[]>`select version from rows where id = ${row}`;
  const no = await boris.patch(`/rows/${row}`, { data: {}, ownerId: boris.id, version });
  assert.equal(no.status, 403, JSON.stringify(no.body));
  assert.equal((await holds(row))[0], anna.id);
  await grant(b.id, { hidden: [b.f.Ведёт] });
  const closed = await boris.patch(`/rows/${row}`, { data: {}, ownerId: boris.id, version });
  assert.equal(closed.status, 403);
  assert.doesNotMatch(JSON.stringify(closed.body), /Ведёт/, 'название закрытого поля в отказе не названо');
});

test('отметку включают в базе со строками: старые строки идут за полем, пустые остаются при своих', async () => {
  const b = await makeBase(t, { Имя: { type: 'text' }, Ведёт: { type: 'user' } });
  const [full, empty] = [await b.add({ Имя: 'А', Ведёт: boris.id }), await b.add({ Имя: 'Б' })];
  assert.equal((await holds(full))[0], t.admin.id, 'без отметки поле ни на что не влияет');
  const field = (await ok(t.admin.get('/directory'))).bases.find((x: any) => x.id === b.id).fields.find((x: any) => x.id === b.f.Ведёт);
  await ok(t.admin.patch(`/fields/${b.f.Ведёт}`, { ...field, owner: true }));
  assert.deepEqual(await holds(full), [boris.id, 'Команда 2']);
  assert.equal((await holds(empty))[0], t.admin.id);
  await ok(t.admin.patch(`/fields/${b.f.Ведёт}`, { ...field, owner: false }));
  await ok(edit(t, full, { [b.f.Ведёт]: anna.id }));
  assert.equal((await holds(full))[0], boris.id, 'отметку сняли: снова сами по себе');
});

test('импорт: ответственный берётся из поля, в пустых строках отвечает тот, кто переносит, обновление меняет обоих', async () => {
  const b = await makeBase(t, { Имя: { type: 'text' }, Ведёт: { type: 'user', owner: true } });
  const load = async (text: string, mode: string) => {
    const form = new FormData();
    form.append('file', new Blob([text]), 'rows.csv');
    const r = new Response(form);
    const x = await t.app.inject({ method: 'POST', url: `/api/bases/${b.id}/import`, headers: { cookie: t.admin.cookie, 'x-crm': '1', 'content-type': r.headers.get('content-type')! }, payload: Buffer.from(await r.arrayBuffer()) });
    assert.equal(x.statusCode, 200, x.body);
    const made = x.json();
    await ok(t.admin.post(`/imports/${made.id}/run`, { columns: made.columns.filter((c: any) => c.fieldId).map((c: any) => ({ index: c.index, fieldId: c.fieldId })), mode, dedupe: b.f.Имя, silent: true }));
    for (let i = 0; i < 200 && (await ok(t.admin.get(`/imports/${made.id}`))).status === 'running'; i++) await new Promise((done) => setTimeout(done, 20));
    return Object.fromEntries((await t.sql<{ name: string; owner: string | null; team: string | null }[]>`select r.data ->> ${b.f.Имя} as name, u.name as owner, g.name as team from rows r left join users u on u.id = r.owner_id left join teams g on g.id = r.team_id where r.base_id = ${b.id}`).map((x) => [x.name, [x.owner, x.team]]));
  };
  await grant(b.id, {});
  const first = await load('Имя;Ведёт\r\nОдин;Анна\r\nДва;\r\nТри;Анна\r\n', 'create');
  assert.deepEqual(first.Один, ['Анна', 'Команда 1']);
  await t.settle();
  assert.deepEqual(await heard(b.id, anna), [[`Теперь вы отвечаете за новые строки базы «${await nameOf(b.id)}»: 2`]], 'перенос тоже сообщает один раз');
  assert.equal(first.Два[0], (await t.sql`select name from users where id = ${t.admin.id}`)[0].name);
  assert.deepEqual((await load('Имя;Ведёт\r\nОдин;Борис\r\n', 'update')).Один, ['Борис', 'Команда 2']);
});

test('шаг назначает ответственного: автор, сотрудник из поля, исполнитель шага, роль по очереди', async () => {
  const b = await makeBase(t, { Имя: { type: 'text' } });
  const last = async () => (await t.sql<{ id: string }[]>`select id from rows where base_id = ${b.id} order by no desc limit 1`)[0].id;
  const go = async (o: Partial<RecordStep>, more: Parameters<typeof publish>[1] = {}, data: object = {}) => {
    const id = await publish(t, { steps: [create(b.id, b.f.Имя, o)], ...more });
    const request = await start(lead, id, { data });
    await t.settle();
    return request;
  };
  await go({});
  assert.deepEqual(await holds(await last()), [lead.id, 'Команда 1'], 'без выбора как раньше: отвечает автор заявки');
  await go({ owner: null });
  assert.equal((await holds(await last()))[0], lead.id);
  await go({ owner: { kind: 'ref', ref: 'data.who' } }, { form: [{ id: 'who', name: 'Кому', type: 'user' }] }, { who: boris.id });
  assert.deepEqual(await holds(await last()), [boris.id, 'Команда 2']);
  await t.settle();
  assert.ok(!(await told(boris)).some((x) => /Новая/.test(x)), 'строку базы, которая ему не открыта, сотрудник в уведомлении не увидит');

  // Очередь: дольше всех не получал. Борис уже получил строку этой базы, поэтому начинают не с него.
  const id = await publish(t, { steps: [create(b.id, b.f.Имя, { owner: role() })] });
  const got: string[] = [];
  for (let i = 0; i < 4; i++) {
    await start(lead, id);
    got.push((await holds(await last()))[0]!);
  }
  assert.deepEqual([...got.slice(0, 2)].sort(), [anna.id, other.id].sort());
  assert.equal(got[2], boris.id);
  assert.equal(got[3], got[0], 'по кругу');
  const only = await publish(t, { steps: [create(b.id, b.f.Имя, { owner: role({ team: await t.id('teams', 'Команда 2') }) })] });
  await start(lead, only);
  assert.equal((await holds(await last()))[0], boris.id);

  // Одновременные заявки не достаются одному человеку.
  const before = await t.sql<{ id: string }[]>`select id from rows where base_id = ${b.id}`;
  await Promise.all([start(lead, id), start(lead, id), start(lead, id)]);
  const fresh = await t.sql<{ owner_id: string }[]>`select owner_id from rows where base_id = ${b.id} and not (id = any(${before.map((x) => x.id)}::uuid[]))`;
  assert.equal(new Set(fresh.map((x) => x.owner_id)).size, 3);
});

test('изменить строку: без выбора ответственный прежний, исполнитель шага забирает строку себе', async () => {
  const b = await makeBase(t, { Имя: { type: 'text' }, Ведёт: { type: 'user', owner: true } });
  const row = await b.add({ Имя: 'Сделка', Ведёт: anna.id });
  const doing: TaskStep = { id: 'do', kind: 'task', who: { kind: 'user', userId: boris.id }, action: 'Берёт', form: [], due: null, late: 'remind', watchers: [] };
  const change = (o: Partial<RecordStep>): Step => ({ id: 'rec', kind: 'record', op: 'update', baseId: b.id, target: 'ref:data.deal', filter: everything, set: [], ...o });
  const form = [{ id: 'deal', name: 'Сделка', type: 'link' as const, linkBaseId: b.id }];
  const keep = await publish(t, { form, steps: [change({ set: [{ fieldId: b.f.Имя, value: { value: 'Правка' } }] })] });
  await start(t.admin, keep, { data: { deal: [row] } });
  assert.equal((await holds(row))[0], anna.id);

  // Ничего, кроме ответственного, шаг может и не записывать.
  const take = await publish(t, { form, steps: [doing, change({ owner: { kind: 'ref', ref: 'step.do.@by' } })] });
  const request = await start(t.admin, take, { data: { deal: [row] } });
  await t.settle();
  const [task] = await t.sql<{ id: string }[]>`select id from tasks where request_id = ${request} and status = 'open'`;
  await ok(boris.post(`/tasks/${task.id}/complete`, { data: {} }));
  await t.settle();
  assert.deepEqual(await holds(row), [boris.id, 'Команда 2']);
  assert.equal((await b.row(row)).Ведёт, boris.id, 'поле, за которым следует ответственный, меняется вместе с ним');
  assert.match(JSON.stringify(await ok(t.admin.get(`/requests/${request}`))), /Отвечает Борис/);

  // Отдать некому: строка остаётся у прежнего, а причина видна в заявке.
  const gone = await publish(t, { form: [...form, { id: 'who', name: 'Кому', type: 'user' }], steps: [change({ owner: { kind: 'ref', ref: 'data.who' } })] });
  const late = await start(t.admin, gone, { data: { deal: [row] } });
  await t.settle();
  assert.equal((await holds(row))[0], boris.id);
  assert.match(JSON.stringify(await ok(t.admin.get(`/requests/${late}`))), /Ответственный не назначен: сотрудник не указан/);
});

test('очередь помнит выдачу, даже когда строку передали дальше, а свои строки в счёт не идут', async () => {
  const b = await makeBase(t, { Имя: { type: 'text' }, Ведёт: { type: 'user', owner: true } });
  await grant(b.id, {});
  const id = await publish(t, { steps: [create(b.id, b.f.Имя, { owner: role() })] });
  const last = async () => (await t.sql<{ id: string }[]>`select id from rows where base_id = ${b.id} order by no desc limit 1`)[0].id;
  // Анна занесла строку сама: это не выдача, и в конец очереди она не уходит.
  await ok(anna.post(`/bases/${b.id}/rows`, { data: { [b.f.Имя]: 'Своя' } }));
  const got: Record<string, number> = {};
  for (let i = 0; i < 6; i++) {
    await start(lead, id);
    const row = await last();
    const [owner] = await holds(row);
    got[owner!] = (got[owner!] ?? 0) + 1;
    // Отработал и отдал руководителю, а через раз поле просто очистили.
    await ok(edit(t, row, { [b.f.Ведёт]: i % 2 ? null : lead.id }));
  }
  assert.deepEqual(got, { [anna.id]: 2, [boris.id]: 2, [other.id]: 2 });
  // Строку назначил процесс, хоть и не по очереди: следующая этому человеку не достанется.
  const next = (await t.sql<{ id: string }[]>`select user_id as id from row_turns where base_id = ${b.id} order by at limit 1`)[0].id;
  await start(lead, await publish(t, { steps: [create(b.id, b.f.Имя, { owner: { kind: 'user', userId: next } })] }));
  await start(lead, id);
  assert.notEqual((await holds(await last()))[0], next);
  // Забрал сам: очередь стоит на месте.
  const [before] = await t.sql`select max(at) as at from row_turns where base_id = ${b.id}`;
  await start(lead, await publish(t, { steps: [create(b.id, b.f.Имя, { owner: { kind: 'starter' } })] }));
  assert.deepEqual((await t.sql`select max(at) as at from row_turns where base_id = ${b.id}`)[0], before);
});

test('кого не разрешает поле, того нет и в очереди, а заявка не встаёт', async () => {
  const b = await makeBase(t, { Имя: { type: 'text' }, Ведёт: { type: 'user', owner: true, people: { team: await t.id('teams', 'Команда 1') } } });
  const def = { ...emptyDef(), steps: [create(b.id, b.f.Имя, { owner: role() })] };
  const say = async (d: typeof def) => checkDef(d, await loadWorld(t.sql, (await loadUser(t.sql, t.admin.id))!.access)).issues.map((x) => `${x.warn}: ${x.text}`).join();
  assert.match(await say(def), /true: Поле «Ведёт», за которым следует ответственный, разрешает выбрать не всех/);
  assert.equal(await say({ ...def, steps: [create(b.id, b.f.Имя, { owner: role({ team: await t.id('teams', 'Команда 1') }) })] }), '');
  const id = await publish(t, def);
  for (let i = 0; i < 4; i++) await finished(t, await start(lead, id));
  const owners = await t.sql<{ owner_id: string; n: number }[]>`select owner_id, count(*) as n from rows where base_id = ${b.id} group by 1`;
  assert.deepEqual(Object.fromEntries(owners.map((x) => [x.owner_id, x.n])), { [anna.id]: 2, [other.id]: 2 });

  // Назвали того, кого поле не пускает, или в роли таких нет вовсе: заявка идёт дальше и говорит почему.
  const who = await start(lead, await publish(t, { form: [{ id: 'who', name: 'Кому', type: 'user' }], steps: [create(b.id, b.f.Имя, { owner: { kind: 'ref', ref: 'data.who' } })] }), { data: { who: boris.id } });
  await finished(t, who);
  assert.match(await log(who), /Ответственный не назначен: поле «Ведёт» не разрешает выбрать сотрудника Борис/);
  const none = await start(lead, await publish(t, { steps: [create(b.id, b.f.Имя, { owner: role({ team: await t.id('teams', 'Команда 2') }) })] }));
  await finished(t, none);
  assert.match(await log(none), /поле «Ведёт» не разрешает выбрать никого из этой роли/);
});

test('история заявки называет того, кто отвечает на деле', async () => {
  const b = await makeBase(t, { Имя: { type: 'text' }, Ведёт: { type: 'user', owner: true } });
  const form = [{ id: 'deal', name: 'Сделка', type: 'link' as const, linkBaseId: b.id }];
  const change = (o: Partial<RecordStep>): Step => ({ id: 'rec', kind: 'record', op: 'update', baseId: b.id, target: 'ref:data.deal', filter: everything, set: [], owner: { kind: 'user', userId: boris.id }, ...o });
  const row = await b.add({ Имя: 'Сделка', Ведёт: anna.id });
  // Шаг сам пишет в поле Анну, а ответственным выбран Борис.
  const both = await start(t.admin, await publish(t, { form, steps: [change({ set: [{ fieldId: b.f.Ведёт, value: { value: other.id } }] })] }), { data: { deal: [row] } });
  await finished(t, both);
  assert.equal((await holds(row))[0], other.id);
  assert.match(await log(both), /Отвечает Ольга/);
  assert.doesNotMatch(await log(both), /Борис/);
  // Поле скрыто своим условием: ответственный остаётся прежним.
  const field = (await ok(t.admin.get('/directory'))).bases.find((x: any) => x.id === b.id).fields.find((x: any) => x.id === b.f.Ведёт);
  await ok(t.admin.patch(`/fields/${b.f.Ведёт}`, { ...field, showWhen: when(b.f.Имя, 'eq', 'Другое') }));
  const shut = await start(t.admin, await publish(t, { form, steps: [change({})] }), { data: { deal: [row] } });
  await finished(t, shut);
  assert.equal((await holds(row))[0], other.id);
  assert.match(await log(shut), /Ответственный не назначен: поле «Ведёт» скрыто своим условием/);
  assert.doesNotMatch(await log(shut), /Отвечает/);
  assert.equal((await t.sql`select 1 from row_turns where base_id = ${b.id}`).length, 0, 'строка не досталась никому, и очередь не сдвинулась');
});

test('сколько бы строк ни досталось, уведомление одно', async () => {
  const b = await makeBase(t, { Имя: { type: 'text' }, Ведёт: { type: 'user', owner: true } });
  await grant(b.id, {});
  const team = await t.id('teams', 'Команда 1');
  for (let i = 0; i < 6; i++) await b.add({ Имя: `Лид ${i}` });
  await t.settle();
  const base = await nameOf(b.id);
  const change: Step = { id: 'rec', kind: 'record', op: 'update', baseId: b.id, target: 'step:all', filter: everything, set: [], owner: role({ team }) };
  // По одной строке в своей транзакции: узнают обо всех, когда проход закончится.
  await finished(t, await start(t.admin, await publish(t, { steps: [each({ id: 'all', baseId: b.id, steps: [change] })] })));
  await t.settle();
  assert.deepEqual(await heard(b.id, anna, other), [[`Теперь вы отвечаете за новые строки базы «${base}»: 3`], [`Теперь вы отвечаете за новые строки базы «${base}»: 3`]]);
  // Одним шагом по условию.
  await finished(t, await start(t.admin, await publish(t, { steps: [{ ...change, target: 'filter', filter: when(b.f.Имя, 'has', 'Лид'), owner: { kind: 'user', userId: boris.id } } as Step] })));
  await t.settle();
  assert.deepEqual(await heard(b.id, boris, anna), [[`Теперь вы отвечаете за новые строки базы «${base}»: 6`], []]);
  // Руками сразу во многих строках.
  const ids = (await t.sql<{ id: string }[]>`select id from rows where base_id = ${b.id}`).map((x) => x.id);
  await ok(t.admin.post(`/bases/${b.id}/bulk`, { action: 'edit', ids, data: { [b.f.Ведёт]: anna.id } }));
  await t.settle();
  assert.deepEqual(await heard(b.id, anna, boris), [[`Теперь вы отвечаете за новые строки базы «${base}»: 6`], []]);
  // Пачка из другой программы.
  const key = await makeKey(t, t.admin, { scopes: all('write', 'bases') });
  await key.ok('rows.create', { base, items: [1, 2, 3].map((i) => ({ fields: { Имя: `Из API ${i}`, Ведёт: other.id } })) });
  await t.settle();
  assert.deepEqual(await heard(b.id, other), [[`Теперь вы отвечаете за новые строки базы «${base}»: 3`]]);
  // Одна строка называется по имени, а удалённая до обработки не называется вовсе.
  await b.add({ Имя: 'Последняя', Ведёт: other.id });
  const gone = await b.add({ Имя: 'Лишняя', Ведёт: other.id });
  await ok(t.admin.del(`/rows/${gone}`));
  await t.settle();
  assert.deepEqual(await heard(b.id, other), [[`Теперь вы отвечаете за строку «Последняя» базы «${base}»`]]);
});

test('до включения отметки видно, кого она коснётся, а уволенному строки не уходят', async () => {
  const b = await makeBase(t, { Имя: { type: 'text' }, Ведёт: { type: 'user' } });
  await grant(b.id, { view: 'own', edit: 'own', hidden: [b.f.Ведёт] });
  const left = await t.user({ roles: ['junior'], team: 'Команда 2', name: 'Фёдор' });
  const [mine, moves] = [await b.add({ Имя: 'У Анны', Ведёт: left.id }), await b.add({ Имя: 'К Борису', Ведёт: boris.id })];
  await b.add({ Имя: 'Пусто' });
  for (const id of [mine, moves]) await ok(t.admin.patch(`/rows/${id}`, { data: {}, ownerId: anna.id, version: 1 }));
  await t.sql`update users set status = 'dismissed' where id = ${left.id}`;
  assert.deepEqual(await ok(t.admin.get(`/fields/${b.f.Ведёт}/follow`)), { rows: 1, gone: 1, closed: ['«Джун»'] });
  assert.equal((await anna.get(`/fields/${b.f.Ведёт}/follow`)).status, 403);
  assert.equal((await t.admin.get('/fields/f_none/follow')).status, 404);

  const doc: ConfigDoc = await ok(t.admin.post('/config/export', {}));
  const bases = doc.parts.bases as Record<string, any>;
  const base = await nameOf(b.id);
  const key = Object.keys(bases).find((k) => bases[k].name === base)!;
  const [field] = Object.entries<any>(bases[key].fields).find(([, f]) => f.name === 'Ведёт')!;
  const patch = { version: doc.version, parts: { bases: { [key]: { fields: { [field]: { owner: true } } } } } };
  const plan = await ok<Plan>(t.admin.post('/config/plan', { doc: patch }));
  const said = plan.warnings.map((w) => `${w.kind}: ${w.text}`).join('\n');
  assert.match(said, /rights: .*ответственный сменится в 1 строке/);
  assert.match(said, /note: .*в 1 строке записан тот, кто уже не работает/);
  assert.match(said, /rights: .*поле «Ведёт» скрыто, но кого в нём записали, всё равно видно.*«Джун»/);

  const { historyId } = await ok(t.admin.post('/config/apply', { doc: patch, stamp: plan.stamp }));
  assert.deepEqual([(await holds(mine))[0], (await holds(moves))[0]], [anna.id, boris.id]);
  const back = await ok<Plan>(t.admin.post('/config/plan', { undo: historyId }));
  assert.match(back.warnings.map((w) => w.text).join('\n'), /ответственные за строки останутся нынешние/);
  assert.equal((await anna.get(`/rows/${mine}`)).status, 200, 'кто вёл строку, тот её и видит');
  // Закрыли поле, за которым уже следует ответственный: об этом тоже сказано до применения.
  const open = await ok<Plan>(t.admin.post('/config/plan', { doc: { version: doc.version, parts: { rights: { tester: { bases: { [key]: { view: 'all', hidden: [field] } } } } } } }));
  assert.match(open.warnings.map((w) => w.text).join('\n'), /скрыто, но кого в нём записали, всё равно видно/);
});

test('публикация не пускает нелепый выбор', async () => {
  const b = await makeBase(t, { Имя: { type: 'text' }, Кто: { type: 'text' } });
  const say = async (o: Partial<RecordStep>, form: object[] = []) => (await draft(t, { form: form as never, steps: [create(b.id, b.f.Имя, o)] })).issues();
  assert.match(await say({ owner: { kind: 'external', label: 'Клиент' } }), /только сотрудник/);
  assert.match(await say({ owner: { kind: 'ref', ref: '' } }), /Не выбрано поле/);
  assert.match(await say({ owner: { kind: 'role', roleId: '00000000-0000-4000-8000-000000000000', team: 'any' } }), /роли больше нет/);
  assert.match(await say({ owner: { kind: 'ref', ref: 'data.t' } }, [{ id: 't', name: 'Текст', type: 'text' }]), /rec: /);
  assert.match(await say({ op: 'find', target: 'filter', filter: { match: 'all', items: [{ id: 'c', field: b.f.Имя, op: 'filled' }] }, set: [], owner: { kind: 'starter' } }), /Найденной строке/);
});

test('файл настройки и ИИ-агент знают и поле, и назначение', async () => {
  const b = await makeBase(t, { Имя: { type: 'text' }, Ведёт: { type: 'user', owner: true } });
  await publish(t, { steps: [create(b.id, b.f.Имя, { owner: role() })] });
  const doc: ConfigDoc = await ok(t.admin.post('/config/export', {}));
  assert.match(JSON.stringify(doc), /"owner":true/);
  assert.match(JSON.stringify(doc), /"owner":\{"kind":"role","roleId":"roles\.junior"/);
  assert.deepEqual((await ok<Plan>(t.admin.post('/config/plan', { doc }))).changes, [], 'свой же файл ничего не меняет');
  const fresh = await testApp();
  try {
    const plan = await ok<Plan>(fresh.admin.post('/config/plan', { doc, publish: true }));
    assert.deepEqual(plan.problems, []);
    await ok(fresh.admin.post('/config/apply', { doc, publish: true, stamp: plan.stamp }));
    const again: ConfigDoc = await ok(fresh.admin.post('/config/export', {}));
    assert.match(JSON.stringify(again), /"owner":true/);
    assert.match(JSON.stringify(again), /"owner":\{"kind":"role","roleId":"roles\.junior"/);
  } finally {
    await fresh.close();
  }

  const [{ name }] = await t.sql<{ name: string }[]>`select name from bases where id = ${b.id}`;
  const ai = await agent(t, t.admin, {});
  const step = { id: 'novaya', kind: 'record', op: 'create', baseId: name, set: { Имя: 'Из заявки' } };
  const made = await ai.ok('create_process', { name: 'Раздача', kind: 'Раздачи', new_kind: true, def: { steps: [{ ...step, owner: 'Джун' }] } });
  assert.deepEqual(made.issues, []);
  const { def } = await ai.ok('get_process', { process: made.key });
  assert.equal(def.steps[0].owner.kind, 'role');
  const say = await ai.ok('create_process', { name: 'Раздача 2', kind: 'Раздачи', def: { steps: [{ ...step, owner: { kind: 'external', label: 'Клиент' } }] } });
  assert.match(JSON.stringify(say.issues), /только сотрудник/);
  assert.match(String(await ai.ok('get_guide', { topic: 'executors' })), /owner/);
});
