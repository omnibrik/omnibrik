// Шаг «только кто сейчас на смене», выдача строк и сроки по часам смены.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { everything } from '@crm/shared/fields';
import type { Due, Executor, IssueStep, ProcessDef, TaskStep } from '@crm/shared/process';
import type { RequestDetail, TaskCard } from '@crm/shared/runtime';
import { addDays } from '@crm/shared/report';
import type { ShiftEmpty } from '@crm/shared/shifts';
import { createRow } from '../src/core/rows.ts';
import { checkCases } from '../src/modules/watch/check.ts';
import { testApp, type Client, type TestApp } from './helpers.ts';
import { publish, start } from './motivation-kit.ts';
import { body, edit, near, ok, put, rules, today, wipe, workdays } from './shifts-kit.ts';

let t: TestApp;
let [lead, ann, bob, boss]: Client[] = [];
let [sales, accounts]: string[] = [];
let n = 0;
before(async () => {
  t = await testApp();
  lead = await t.user({ roles: ['lead'], team: 'Команда 1', name: 'Лида' });
  ann = await t.user({ roles: ['sales'], team: 'Команда 1', name: 'Анна' });
  bob = await t.user({ roles: ['sales'], team: 'Команда 1', name: 'Боб' });
  boss = t.admin;
  [sales, accounts] = [await t.id('roles', 'sales'), await t.id('bases', 'accounts')];
  await t.sql`update teams set lead_id = ${lead.id} where name = 'Команда 1'`;
  await workdays(t);
});
after(() => t?.close());

const role = (shift?: ShiftEmpty): Executor => ({ kind: 'role', roleId: sales, team: 'request', ...(shift ? { shift } : {}) });
const step = (who: Executor, more: Partial<TaskStep> = {}): TaskStep => ({ kind: 'task', id: 'do', who, action: 'делает работу', form: [], due: null, late: 'remind', watchers: [], ...more });
const process = (def: Partial<ProcessDef>) => publish(t, `Смены ${++n}`, def);
const run = async (shift: ShiftEmpty | undefined, more: Partial<TaskStep> = {}) => { const id = await start(lead, await process({ steps: [step(role(shift), more)] })); await t.settle(); return id; };
const taskOf = async (requestId: string) => (await t.sql`select id, assignee_id, shift, due_at from tasks where request_id = ${requestId} and status = 'open'`)[0];
const sees = async (u: Client, requestId: string) => ok(await u.get<TaskCard[]>('/tasks')).some((x) => x.requestId === requestId);
const detail = async (requestId: string) => ok(await boss.get<RequestDetail>(`/requests/${requestId}`));
const now = (a = -1, b = 3) => { const x = near(a, b); return [x.day, x.from, x.to] as const; };
const on = (u: Client, a = -1, b = 3) => put(lead, body(u.id, ...now(a, b)));
const off = async (...ids: string[]) => { await edit(lead, { remove: ids }); const d = today(); ok(await lead.post('/shifts/publish', { from: addDays(d, -1), to: addDays(d, 1) })); };

test('старый процесс без галочки работает, как раньше: смены на него не влияют', async () => {
  await wipe(t);
  await on(ann);
  const id = await run(undefined);
  const task = await taskOf(id);
  assert.deepEqual([task.assignee_id, task.shift], [null, null]);
  assert.deepEqual([await sees(ann, id), await sees(bob, id)], [true, true]);
  ok(await bob.post(`/tasks/${task.id}/take`));
  await t.settle();
  assert.equal((await taskOf(id)).assignee_id, bob.id, 'не на смене, а задача за ним');
  ok(await bob.post(`/tasks/${task.id}/complete`, { data: {} }));
  await t.settle();
  assert.equal((await detail(id)).status, 'done');
});

test('задача роли не попадает к тому, кто не на смене, и сама приходит к тому, кто на неё вышел', async () => {
  await wipe(t);
  const [first] = await on(ann);
  const id = await run('wait');
  assert.deepEqual([await sees(ann, id), await sees(bob, id)], [true, false]);
  const task = await taskOf(id);
  if (!task.assignee_id) assert.equal((await bob.post(`/tasks/${task.id}/take`)).status, 403);
  // Анну сняли со смены, Боб на неё вышел.
  await on(bob);
  await off(first);
  await t.settle();
  assert.deepEqual([await sees(ann, id), await sees(bob, id)], [false, true]);
});

test('пока ждут смены, заявка не застряла: отсчёт идёт с выхода исполнителя', async () => {
  await wipe(t);
  const id = await run('wait');
  /** Будто заявка пришла на шаг столько дней назад. */
  const stuck = async () => {
    await t.sql`update request_stays set from_at = now() - interval '20 days' where request_id = ${id}`;
    await checkCases(t.sql);
    return (await t.sql`select 1 from watch_cases where request_id = ${id} and kind = 'slow' and closed_at is null`).length;
  };
  assert.equal(await stuck(), 0);
  await on(ann);
  await t.settle();
  assert.equal((await taskOf(id)).shift, 'duty');
  assert.equal(await stuck(), 1, 'взяли и не делают: теперь это задержка');
});

test('на смене никого: ждать, отдать тимлиду или назначить как обычно', async () => {
  await wipe(t);
  const [wait, chief, usual] = [await run('wait'), await run('lead'), await run('usual')];
  assert.deepEqual([(await taskOf(wait)).assignee_id, await sees(ann, wait), await sees(bob, wait)], [null, false, false]);
  assert.match(JSON.stringify((await detail(wait)).now), /Ждёт смены/);
  assert.ok((await detail(wait)).log.some((l) => /никого нет/.test(JSON.stringify(l))));
  assert.equal((await taskOf(chief)).assignee_id, lead.id);
  assert.deepEqual([await sees(ann, usual), await sees(bob, usual)], [true, true]);

  const [id] = await on(bob);
  await t.settle();
  assert.deepEqual([await sees(ann, wait), await sees(bob, wait)], [false, true], 'дождалась вышедшего');
  assert.equal((await taskOf(chief)).assignee_id, lead.id, 'у тимлида уже не забирают');
  await off(id);
});

test('смену отменили посреди дня: начатая задача возвращается и уходит тому, кто работает', async () => {
  await wipe(t);
  const [a] = await on(ann);
  await on(bob);
  const id = await run('wait');
  const task = await taskOf(id);
  ok(await ann.post(`/tasks/${task.id}/take`));
  await t.settle();
  assert.equal((await taskOf(id)).assignee_id, ann.id);
  await off(a);
  await t.settle();
  assert.deepEqual([(await taskOf(id)).assignee_id === ann.id, await sees(ann, id), await sees(bob, id)], [false, false, true]);
  assert.equal((await ann.post(`/tasks/${task.id}/complete`, { data: {} })).status, 403);
  ok(await bob.post(`/tasks/${task.id}/take`).then((r) => (r.status === 409 ? { status: 200, body: null } : r)));
  ok(await bob.post(`/tasks/${task.id}/complete`, { data: {} }));
});

test('смена кончилась: начатое остаётся за человеком столько минут, сколько выбрала компания', async () => {
  await wipe(t);
  const [a] = await on(ann);
  await on(bob);
  const id = await run('wait');
  ok(await ann.post(`/tasks/${(await taskOf(id)).id}/take`));
  const x = near(-4, -0.2);
  await t.sql`update shifts set day = ${x.day}, from_at = ${x.from}, to_at = ${x.to} where id = ${a}`;
  await t.settle();
  assert.equal((await taskOf(id)).assignee_id, ann.id, 'полчаса доделать');
  await rules(t, { keep: 0 });
  await t.settle();
  assert.notEqual((await taskOf(id)).assignee_id, ann.id);
  await rules(t);
});

test('где смену отмечают кнопкой, на смене тот, кто её нажал, если компания не решила иначе', async () => {
  await wipe(t);
  await boss.put('/settings/time', { activity: false, shifts: true, off: [], maxShift: 14 });
  await on(ann);
  const id = await run('wait');
  assert.equal(await sees(ann, id), false, 'в графике стоит, но не вышла');
  ok(await bob.post('/time/shift', { act: 'start' }));
  await t.settle();
  assert.deepEqual([await sees(ann, id), await sees(bob, id)], [false, true]);
  await rules(t, { duty: 'plan' });
  const other = await run('wait');
  assert.deepEqual([await sees(ann, other), await sees(bob, other)], [true, false]);
  await rules(t);
  await t.sql`truncate work_shifts, work_fixes`;
  await boss.put('/settings/time', { activity: false, shifts: false, off: [], maxShift: 14 });
});

test('выдача строк ждёт смены и выдаётся вышедшему', async () => {
  await wipe(t);
  await t.sql.begin((tx) => createRow(tx, accounts, { acc_name: 'Аккаунт' }, { userId: null, silent: true }));
  const issue: IssueStep = { kind: 'issue', id: 'give', baseId: accounts, filter: everything, who: role('wait'), perTake: 1, perDay: null, repeat: 'scoped', scope: [], cooldownDays: null, order: 'old', returnHours: null, short: 'partial', exclusive: false, editable: [] };
  const id = await start(lead, await process({ steps: [issue, step({ kind: 'starter' })] }));
  await t.settle();
  assert.equal((await t.sql`select 1 from issued_rows where request_id = ${id}`).length, 0);
  assert.match(JSON.stringify((await detail(id)).now), /Ждёт смены/);
  await on(bob);
  await t.settle();
  await t.sql`update timers set fire_at = now() where kind = 'shift' and done_at is null`;
  await t.settle();
  assert.deepEqual((await t.sql`select user_id from issued_rows where request_id = ${id}`).map((x) => x.user_id), [bob.id]);
});

test('срок «2 часа» идёт только в смену и сдвигается вместе с графиком', async () => {
  await wipe(t);
  const later = addDays(today(), 2);
  const [, next] = await put(lead, body(ann.id, ...now(-1, 1)), body(ann.id, later, '09:00', '18:00'));
  const due: Due = { n: 2, unit: 'hour', shift: true };
  const who: Executor = { kind: 'user', userId: ann.id };
  const id = await start(lead, await process({ steps: [step(who, { due })] }));
  await t.settle();
  const at = async () => (await taskOf(id)).due_at.getTime();
  const near10 = Date.parse(`${later}T10:00:00+05:00`);
  assert.ok(Math.abs((await at()) - near10) <= 2 * 60_000, `${new Date(await at()).toISOString()} рядом с ${later} 10:00`);
  await edit(lead, { change: [{ id: next, from: '12:00' }] });
  ok(await lead.post('/shifts/publish', { from: later, to: later }));
  assert.ok(Math.abs((await at()) - near10 - 3 * 3_600_000) <= 2 * 60_000, 'смену сдвинули, срок за ней');
  // Обычный срок смен не замечает.
  const plain = await start(lead, await process({ steps: [step(who, { due: { n: 2, unit: 'hour' } })] }));
  assert.ok(Math.abs((await taskOf(plain)).due_at.getTime() - Date.now() - 2 * 3_600_000) < 60_000);
});
