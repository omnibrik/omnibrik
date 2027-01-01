// Кто делает задачу, повторы одного события, отмена и новая версия посреди шага, запись на время при отказе.
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { addDays } from '@crm/shared/report';
import { ourToday } from '@crm/shared/zone';
import type { ApprovalStep, Executor, Step, TaskStep } from '@crm/shared/process';
import { newSlot } from '@crm/shared/slots';
import { handlerOf, on } from '../src/core/events.ts';
import { network } from '../src/modules/engine/http.ts';
import { testApp, type Client, type TestApp, draft, makeBase, ok, publish, start, turn, until, view, when } from './bricks-kit.ts';

let t: TestApp;
let tester = '';
before(async () => {
  t = await testApp();
  await ok(t.admin.put('/finance/main', { currency: 'USD' }));
  tester = await t.id('roles', 'tester');
});
after(() => t?.close());

const me: Executor = { kind: 'starter' };
const task = (id: string, o: Partial<TaskStep> = {}): TaskStep => ({ id, kind: 'task', who: me, action: id, form: [], due: null, late: 'remind', watchers: [], ...o });
const approval = (id: string, o: Partial<ApprovalStep> = {}): ApprovalStep => ({ id, kind: 'approval', who: me, action: id, form: [], mode: 'one', due: null, reject: null, watchers: [], ...o });
const open = (requestId: string) => t.sql<{ id: string; step_id: string; assignee_id: string | null }[]>`select id, step_id, assignee_id from tasks where request_id = ${requestId} and status = 'open' order by created_at, id`;
const team = async (name: string, parent: string | null = null) => (await t.sql<{ id: string }[]>`insert into teams (name, parent_id) values (${name}, ${parent}) returning id`)[0].id;
const day = (n: number) => addDays(ourToday(), n);

test('отказ не оставляет в заявке время, которое никто не занял', async () => {
  const slot = { ...newSlot(), hours: [{ days: [1, 2, 3, 4, 5, 6, 7], from: '10:00', to: '18:00' }], ahead: 60, holidays: false };
  const p = await publish(t, { steps: [task('a'), approval('ok', { reject: 'a', form: [{ id: 'at', name: 'Когда', type: 'datetime', slot }] })] });
  const at = `${day(5)}T12:00:00.000Z`;
  const [first, second] = [await start(t.admin, p), await start(t.admin, p)];
  const complete = async (r: string) => ok(t.admin.post(`/tasks/${(await open(r))[0].id}/complete`, { data: {} }));
  const decide = async (r: string, agree: boolean) => t.admin.post(`/tasks/${(await open(r))[0].id}/decide`, { ok: agree, comment: agree ? '' : 'не сейчас', data: { at } });
  await complete(first);
  await ok(decide(first, false));
  assert.equal((await view(t, first)).data.at, undefined, 'время никто не занял, и в заявке его нет');
  // То же время берёт другая заявка, а первая его уже не получит.
  await complete(second);
  await ok(decide(second, true));
  await complete(first);
  const late = await decide(first, true);
  assert.equal(late.status, 400, JSON.stringify(late.body));
  assert.equal(late.body.error.code, 'taken');
  assert.equal((await t.sql`select 1 from slot_bookings where request_field = 'at'`).length, 1);
});

test('исполнитель: роль, отдел, тимлид, отпуск с заместителем, уволенный, никого нет', async () => {
  const dept = await team('Отдел монтажа');
  await team('Бригада', dept);
  const [boss, one, two, sub] = await Promise.all(['Отдел монтажа', 'Бригада', 'Бригада', 'Бригада'].map((x, i) => t.user({ roles: [i === 0 || i === 3 ? 'junior' : 'tester'], team: x })));
  await t.sql`update teams set lead_id = ${boss.id} where id = ${dept}`;
  const who = async (x: Executor): Promise<string | null> => {
    const r = await start(t.admin, await publish(t, { steps: [task('a', { who: x })] }));
    return (await open(r))[0].assignee_id;
  };
  const role: Executor = { kind: 'role', roleId: tester, team: dept };
  assert.equal(await who(role), null, 'подходят двое: общая очередь');
  await t.sql`update users set away_from = ${day(-1)}, away_until = ${day(3)}, substitute_id = ${sub.id} where id = ${two.id}`;
  assert.equal(await who(role), one.id, 'один в отпуске: сразу второму');
  await t.sql`update users set away_from = ${day(-1)}, away_until = ${day(3)} where id = ${one.id}`;
  assert.equal(await who(role), sub.id, 'оба в отпуске: заместителю');
  const personal = await publish(t, { steps: [task('a', { who: { kind: 'user', userId: sub.id } })] });
  await t.sql`update users set status = 'dismissed' where id = ${sub.id}`;
  assert.equal(await who(role), boss.id, 'заместитель уволен: руководителю отдела');
  assert.equal((await open(await start(t.admin, personal)))[0].assignee_id, boss.id, 'назначен уволенный: руководителю отдела над его командой');
  await t.sql`update users set away_until = ${day(-1)} where id = ${one.id}`;
  assert.equal(await who(role), one.id, 'отпуск кончился вчера');
});

test('одну задачу не берут двое, а два ответа сразу проводят деньги один раз', async () => {
  await team('Касса');
  const people = await Promise.all(Array.from({ length: 6 }, () => t.user({ roles: ['tester'], team: 'Касса' })));
  const [category] = await t.sql`select id from categories where archived_at is null and kind = 'expense' limit 1`;
  const [account] = await t.sql`insert into accounts (name, currency) values ('Касса офиса', 'USD') returning id`;
  const p = await publish(t, { steps: [
    task('a', { who: { kind: 'role', roleId: tester, team: await t.id('teams', 'Касса') } }),
    { id: 'm', kind: 'money', op: 'expense', categoryId: category.id, accountId: account.id, amount: { value: '10' }, who: null, comment: '' },
    { id: 'n', kind: 'notify', who: me, text: 'Оплачено {{req.no}}' },
    task('b'),
  ] });
  const r = await start(t.admin, p);
  const [x] = await open(r);
  const took = await Promise.all(people.map((u: Client) => u.post(`/tasks/${x.id}/take`, {})));
  assert.equal(took.filter((y) => y.status === 200).length, 1, JSON.stringify(took.map((y) => y.status)));
  const owner = people[took.findIndex((y) => y.status === 200)];
  const done = await Promise.all(Array.from({ length: 5 }, () => owner.post(`/tasks/${x.id}/complete`, { data: {} })));
  assert.equal(done.filter((y) => y.status === 200).length, 1, JSON.stringify(done.map((y) => y.status)));
  assert.equal((await t.sql`select 1 from operations where request_id = ${r}`).length, 1);
  assert.deepEqual((await open(r)).map((y) => y.step_id), ['b']);
});

test('повтор события из очереди ничего не делает второй раз', async () => {
  const b = await makeBase(t, { Имя: { type: 'text' }, Готово: { type: 'bool' } });
  const child = await publish(t, { steps: [task('inner')] });
  const p = await publish(t, { start: { kind: 'row', on: 'create', baseId: b.id, filter: { match: 'all', items: [] } } as never, steps: [
    { id: 'w', kind: 'wait', mode: 'change', due: { n: 1, unit: 'min' }, until: null, filter: when(b.f.Готово, 'eq', true) },
    { id: 's', kind: 'subprocess', processId: child, wait: true, inputs: [] } as Step,
    task('last'),
  ] });
  const again = async (kind: string, payload: object) => { await t.sql.begin((tx) => handlerOf(kind)!(tx, payload)); await turn(t); };
  const rowId = await b.add({ Имя: 'а' });
  await turn(t);
  const [r] = await t.sql<{ id: string }[]>`select id from requests where process_id = ${p}`;
  const [timer] = await t.sql`select id from timers where request_id = ${r.id} and kind = 'change'`;
  const [{ version }] = await t.sql`select version from rows where id = ${rowId}`;
  await ok(t.admin.patch(`/rows/${rowId}`, { data: { [b.f.Готово]: true }, version }));
  await turn(t);
  const after = (await t.sql`select data from rows where id = ${rowId}`)[0].data;
  await again('engine_change', { timerId: timer.id, after });
  const kids = () => t.sql<{ id: string }[]>`select id from requests where parent_id = ${r.id}`;
  assert.equal((await kids()).length, 1, 'вложенная одна');
  await ok(t.admin.post(`/tasks/${(await open((await kids())[0].id))[0].id}/complete`, { data: {} }));
  await turn(t);
  await again('engine_child', { childId: (await kids())[0].id, parentId: r.id });
  await again('engine_run', { requestId: r.id });
  assert.deepEqual((await open(r.id)).map((x) => x.step_id), ['last']);
  assert.equal((await t.sql`select 1 from tasks where request_id = ${r.id}`).length, 1);
});

test('движение заявки, которое долго не удавалось, не теряется', async () => {
  const child = await publish(t, { steps: [task('inner')] });
  const p = await publish(t, { steps: [{ id: 's', kind: 'subprocess', processId: child, wait: true, inputs: [] }, task('last')] });
  const r = await start(t.admin, p);
  await turn(t);
  const [kid] = await t.sql<{ id: string }[]>`select id from requests where parent_id = ${r}`;
  const real = handlerOf('engine_child')!;
  on('engine_child', async () => { throw new Error('проверка: пока не выходит'); });
  const { error } = console;
  console.error = () => {};
  try {
    await ok(t.admin.post(`/tasks/${(await open(kid.id))[0].id}/complete`, { data: {} }));
    for (let i = 0; i < 12; i++) { await t.sql`update outbox set run_at = now() where done_at is null and kind = 'engine_child'`; await turn(t); }
  } finally {
    console.error = error;
    on('engine_child', real);
  }
  assert.equal((await ok(t.admin.get('/health/state'))).queue.failed, 1, 'администратор об этом знает');
  await t.sql`update outbox set run_at = now() where done_at is null and kind = 'engine_child'`;
  await turn(t);
  assert.deepEqual((await open(r)).map((x) => x.step_id), ['last']);
});

test('отмена заявки на любом ожидании снимает всё: задачи, таймеры, вложенные, обход', async () => {
  const b = await makeBase(t, { Имя: { type: 'text' } });
  await b.add({ Имя: 'а' });
  const child = await publish(t, { steps: [task('inner')] });
  const branch = (id: string, ...steps: Step[]) => ({ id, label: id, rule: null, steps });
  const p = await publish(t, { steps: [{ id: 'p', kind: 'parallel', join: 'all', branches: [
    branch('one', task('a')),
    branch('two', { id: 'w', kind: 'wait', mode: 'time', due: { n: 1, unit: 'min' }, until: null, filter: { match: 'all', items: [] } }),
    branch('three', { id: 's', kind: 'subprocess', processId: child, wait: true, inputs: [] }),
    branch('four', { id: 'e', kind: 'each', baseId: b.id, filter: { match: 'all', items: [] }, order: 'old', limit: 10, sum: null, branches: [branch('eb', { id: 'es', kind: 'subprocess', processId: child, wait: true, inputs: [] })] }),
  ] }] });
  const r = await start(t.admin, p);
  const kids = () => t.sql<{ status: string }[]>`select status from requests where parent_id = ${r}`;
  await until(t, 'обе вложенные', async () => (await kids()).length === 2, 20);
  await ok(t.admin.post(`/requests/${r}/cancel`, { comment: 'передумали' }));
  await turn(t);
  await turn(t);
  assert.equal((await view(t, r)).status, 'cancelled');
  assert.deepEqual((await kids()).map((x) => x.status), ['cancelled', 'cancelled']);
  const left = await t.sql`select 1 from timers m join requests q on q.id = m.request_id where (q.id = ${r} or q.parent_id = ${r}) and m.done_at is null`;
  assert.equal(left.length, 0);
  assert.equal((await t.sql`select 1 from tasks m join requests q on q.id = m.request_id where (q.id = ${r} or q.parent_id = ${r}) and m.status = 'open'`).length, 0);
});

test('новая версия не трогает заявку, которая стоит на удалённом из неё шаге', async () => {
  const { id } = await draft(t, { steps: [task('a'), task('b')] });
  await ok(t.admin.post(`/processes/${id}/publish`, { rev: 1 }));
  const r = await start(t.admin, id);
  const { rev, def } = await ok(t.admin.get(`/processes/${id}`));
  const saved = await ok(t.admin.put(`/processes/${id}/draft`, { def: { ...def, steps: [task('c')] }, rev }));
  await ok(t.admin.post(`/processes/${id}/publish`, { rev: saved.rev }));
  await ok(t.admin.post(`/tasks/${(await open(r))[0].id}/complete`, { data: {} }));
  assert.deepEqual((await open(r)).map((x) => x.step_id), ['b']);
  assert.deepEqual((await open(await start(t.admin, id))).map((x) => x.step_id), ['c']);
});

test('сервер стоял три дня: расписание, просрочка и ожидание срабатывают по одному разу, следующий запуск в будущем', async () => {
  const daily = await publish(t, { start: { kind: 'schedule', every: 'day', day: 1, time: '09:00' }, steps: [task('a')] });
  const waits = await start(t.admin, await publish(t, { steps: [{ id: 'w', kind: 'wait', mode: 'time', due: { n: 1, unit: 'hour' }, until: null, filter: { match: 'all', items: [] } }, task('b')] }));
  const doer = await t.user({ roles: ['tester'], team: 'Команда 2' });
  const late = await start(t.admin, await publish(t, { steps: [task('c', { who: { kind: 'user', userId: doer.id }, due: { n: 1, unit: 'hour' } })] }));
  await t.sql`update timers set fire_at = now() - interval '3 days' where done_at is null and (process_id = ${daily} or request_id = ${waits})`;
  await t.sql`update tasks set due_at = now() - interval '3 days' where request_id = ${late}`;
  await Promise.all([turn(t), turn(t)]);
  await turn(t);
  assert.equal((await t.sql`select 1 from requests where process_id = ${daily}`).length, 1, 'пропущенные три дня не запускают три заявки');
  const next = await t.sql<{ ok: boolean }[]>`select fire_at > now() and fire_at < now() + interval '25 hours' as ok from timers where process_id = ${daily} and done_at is null`;
  assert.deepEqual(next.map((x) => x.ok), [true]);
  assert.deepEqual((await open(waits)).map((x) => x.step_id), ['b']);
  assert.equal((await t.sql`select 1 from notifications where user_id = ${doer.id} and kind = 'late'`).length, 1);
});

test('заявку отменили, пока отвечал сервис: ответ её не оживляет, а сбой повторяется без второго запроса на успешный', async () => {
  let release = () => {};
  const held = new Promise<void>((go) => (release = go));
  const hits: string[] = [];
  let broken = true;
  const server = http.createServer(async (req, res) => {
    hits.push(req.url!);
    if (req.url === '/slow') await held;
    if (req.url === '/shaky' && broken) return void res.writeHead(500).end('сбой');
    res.end('{"ok": true}');
  });
  await new Promise<void>((go) => server.listen(0, '127.0.0.1', go));
  const real = { ...network };
  Object.assign(network, { isInternal: () => false, resolve: async () => [{ address: '127.0.0.1', family: 4 }] });
  const api = `http://api.test:${(server.address() as AddressInfo).port}`;
  const ask = (id: string, path: string): Step => ({ id, kind: 'http', method: 'POST', url: `${api}${path}`, headers: [], body: '{}', secret: null, save: [], onError: 'stop' });
  try {
    const slow = await start(t.admin, await publish(t, { steps: [ask('h', '/slow'), task('after')] }));
    const going = turn(t);
    for (let i = 0; i < 1500 && !hits.includes('/slow'); i++) await new Promise((go) => setTimeout(go, 20));
    await ok(t.admin.post(`/requests/${slow}/cancel`, { comment: 'не нужно' }));
    release();
    await going;
    await turn(t);
    assert.equal((await view(t, slow)).status, 'cancelled');
    assert.equal((await t.sql`select 1 from tasks where request_id = ${slow}`).length, 0);

    const shaky = await start(t.admin, await publish(t, { steps: [ask('one', '/good'), ask('two', '/shaky'), task('after')] }));
    await until(t, 'второй запрос не прошёл', async () => (await view(t, shaky)).status === 'error', 60);
    broken = false;
    await ok(t.admin.post(`/requests/${shaky}/retry`, {}));
    await until(t, 'дошла до задачи', async () => (await open(shaky)).length === 1, 60);
    assert.deepEqual([hits.filter((x) => x === '/good').length, hits.filter((x) => x === '/slow').length], [1, 1]);
  } finally {
    release();
    Object.assign(network, real);
    server.close();
  }
});
