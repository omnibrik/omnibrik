// Готовые кадровые процессы и ведомость: проверяет каждый тимлид, а дела о сотруднике идут тимлиду его команды, а не чужому.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { ProcessDef, Step, TaskStep } from '@crm/shared/process';
import { validate } from '@crm/shared/validate';
import { loadUser } from '../src/core/access.ts';
import { checkDef } from '@crm/shared/publish';
import { loadWorld } from '../src/modules/processes/world.ts';
import { draft, makeBase, ok, publish, start, testApp, view, type Client, type TestApp } from './bricks-kit.ts';

let t: TestApp;
let [one, two, hr, fin, dir]: Client[] = [];
let teams: string[] = [];
before(async () => {
  t = await testApp();

  one = await t.user({ roles: ['lead'], team: 'Команда 1', name: 'Первый' });
  two = await t.user({ roles: ['lead'], team: 'Команда 2', name: 'Второй' });
  [hr, fin, dir] = [await t.user({ roles: ['hr'], team: 'Команда 1', name: 'Кадры' }), await t.user({ roles: ['finance'], name: 'Финансист' }), await t.user({ roles: ['findir'], name: 'Директор' })];
  teams = [await t.id('teams', 'Команда 1'), await t.id('teams', 'Команда 2')];
  for (const [i, u] of [one, two].entries()) await t.sql`update teams set lead_id = ${u.id} where id = ${teams[i]}`;
  await ok(dir.put('/finance/main', { currency: 'USD' }));
});
after(() => t?.close());

interface Open { id: string; step_id: string; assignee_id: string | null; title: string }
const open = async (requestId: string, step?: string): Promise<Open[]> => { await t.settle(); return (await t.sql<Open[]>`select id, step_id, assignee_id, title from tasks where request_id = ${requestId} and status = 'open' order by created_at, id`).filter((x) => !step || x.step_id === step); };
const only = async (requestId: string, step: string): Promise<Open> => { const list = await open(requestId, step); assert.equal(list.length, 1, `${step}: ${JSON.stringify(await open(requestId))}`); return list[0]; };
const decide = (u: Client, id: string, yes: boolean, data: object = {}) => ok(u.post(`/tasks/${id}/decide`, { ok: yes, comment: yes ? '' : 'Лишняя премия', data }));
const finish = (u: Client, id: string, data: object = {}) => ok(u.post(`/tasks/${id}/complete`, { data }));

test('ведомость проверяют все тимлиды по очереди, замечание возвращает её после правки, утверждает финансовый директор', async () => {
  const worker = await t.user({ roles: ['junior'], team: 'Команда 1', name: 'Анна' });
  const { id: card } = await ok(hr.post(`/users/${worker.id}/card`));
  await ok(hr.patch(`/rows/${card}`, { version: (await ok(hr.get(`/rows/${card}`))).row.version, data: { st_rate: '2000', st_hired: '2020-01-01' } }));
  const r = await start(fin, await t.id('processes', 'payroll'));
  await t.settle();
  assert.equal((await view(t, r)).error ?? null, null);
  const first = await only(r, 'pr_lead');
  assert.match(first.title, /своей команды/);
  const queue = [one, two].sort((a, b) => Number(a.id !== first.assignee_id) - Number(b.id !== first.assignee_id));
  await decide(queue[0], first.id, true);
  const second = await only(r, 'pr_lead');
  assert.equal(second.assignee_id, queue[1].id, 'второй тимлид тоже проверяет');
  await decide(queue[1], second.id, false, { pr_lead_note: 'У Анны лишняя премия' });
  // Ведомость поправляют и показывают снова: заявка не закрылась и не прошла мимо.
  const fix = await only(r, 'pr_fix');
  assert.match(fix.title, /У Анны лишняя премия/);
  await finish(fin, fix.id);
  for (let i = 0; i < 2; i++) { const x = await only(r, 'pr_lead'); await decide([one, two].find((u) => u.id === x.assignee_id)!, x.id, true); }
  assert.equal((await open(r, 'pr_lead')).length, 0);
  await finish(hr, (await only(r, 'pr_hr')).id);
  await finish(fin, (await only(r, 'pr_count')).id, { pr_total: 0 });
  await decide(dir, (await only(r, 'pr_approve')).id, true);
  await finish(fin, (await only(r, 'pr_send')).id);
  await t.settle();
  assert.equal((await view(t, r)).status, 'done', (await view(t, r)).error ?? '');
});

test('приём и увольнение: задача приходит тимлиду команды, где человек работает, хотя заявку завела другая команда', async () => {
  const hire = await start(hr, await t.id('processes', 'hiring'), { data: { hr_name: 'Новый', hr_job: 'Оператор', hr_team: teams[1], hr_rate: 1000, hr_date: '2026-06-01', hr_role: await t.id('roles', 'junior') } });
  assert.equal((await only(hire, 'hr_lead')).assignee_id, two.id);

  const [staff] = await t.sql<{ id: string }[]>`select id from bases where key = 'staff'`;
  const worker = await t.user({ roles: ['junior'], team: 'Команда 2', name: 'Уходит' });
  let [card] = await t.sql<{ id: string }[]>`select id from rows where base_id = ${staff.id} and data ->> 'st_user' = ${worker.id} and deleted_at is null`;
  card ??= { id: (await ok(t.admin.post(`/bases/${staff.id}/rows`, { data: { st_name: 'Уходит', st_user: worker.id, st_team: teams[1], st_status: 'works' } }))).row.id };
  await ok(t.admin.patch(`/rows/${card.id}`, { data: { st_team: teams[1] }, version: (await t.sql`select version from rows where id = ${card.id}`)[0].version }));
  const leave = await start(hr, await t.id('processes', 'dismissal'), { data: { ds_person: [card.id], ds_reason: 'Сам', ds_last: '2026-06-30' } });
  assert.equal((await only(leave, 'ds_hand')).assignee_id, two.id);
});

test('тимлид команды из поля: команда, сотрудник, пустое поле, поле другого типа и документ настройки', async () => {
  const people = await makeBase(t, { Имя: { type: 'text' }, Отдел: { type: 'team' } });
  const card = await people.add({ Имя: 'Анна', Отдел: teams[1] });
  const worker = await t.user({ roles: ['junior'], team: 'Команда 1' });
  const ask = (id: string, of?: string): TaskStep => ({ id, kind: 'task', who: { kind: 'lead', ...(of === undefined ? {} : { of }) }, action: `Дело ${id}`, form: [], due: null, late: 'remind', watchers: [] });
  const form: ProcessDef['form'] = [{ id: 'team', name: 'Команда', type: 'team' }, { id: 'man', name: 'Кто', type: 'user' }, { id: 'card', name: 'Карточка', type: 'link', linkBaseId: people.id }, { id: 'note', name: 'Заметка', type: 'text' }];
  const steps: Step[] = [{ id: 'all', kind: 'parallel', join: 'all', branches: [['a', undefined], ['b', 'data.team'], ['c', 'data.man'], ['d', `data.card.${people.f.Отдел}`]].map(([id, of]) => ({ id: `${id}_b`, label: id!, rule: null, steps: [ask(id!, of)] })) }];
  const process = await publish(t, { form, steps });
  await t.sql`update users set team_id = ${teams[0]} where id = ${t.admin.id}`;
  const r = await start(t.admin, process, { data: { team: teams[1], man: worker.id, card: [card] } });
  assert.deepEqual((await open(r)).map((x) => [x.step_id, x.assignee_id]).sort(), [['a', one.id], ['b', two.id], ['c', one.id], ['d', two.id]]);
  // Поле не заполнили: дело не теряется, а почему оно пришло не тому, сказано в истории.
  const blank = await start(t.admin, process, { data: {} });
  assert.ok((await only(blank, 'b')).assignee_id);
  assert.match((await view(t, blank)).log.map((x) => x.text).join('\n'), /команда не указана/i);

  const issues = await (await draft(t, { form, steps: [ask('bad', 'data.note'), ask('none', ''), ask('gone', 'data.old')] })).issues();
  assert.match(issues, /bad: Руководителя команды находят по команде или сотруднику, а поле «Заметка» другого типа/);
  assert.match(issues, /none: Не выбрано поле, по которому найти руководителя команды/);
  assert.match(issues, /gone: Используется поле заявки, которого уже нет/);
  const world = await loadWorld(t.sql, (await loadUser(t.sql, t.admin.id))!.access);
  assert.deepEqual(validate({ start: { kind: 'button' }, title: '', teams: null, form, steps }, world), []);
  assert.deepEqual(checkDef({ start: { kind: 'button' }, title: '', teams: null, form, steps }, world).issues, []);

  const doc = await ok(t.admin.post('/config/export', {}));
  const mine = Object.values<any>(doc.parts.processes).find((p) => JSON.stringify(p.def).includes('Дело d'))!;
  assert.match(mine.def.steps[0].branches[3].steps[0].who.of, /^data\.card\.otdel$/);
  assert.deepEqual((await ok(t.admin.post('/config/plan', { doc }))).changes, []);
});
