import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { TaskCard } from '@crm/shared/runtime';
import { emptyCommission, forecast, type Growth, type LevelReply, type LinesReply, type PeopleReply, type Progress, type PromotionRow } from '@crm/shared/motivation';
import { testApp, type Client, type TestApp } from './helpers.ts';
import { close, DEAL, finish, ok, publish, rowsOf, start } from './motivation-kit.ts';
import { drain, emit } from '../src/core/events.ts';
import { checkEveryone } from '../src/modules/motivation/growth.ts';

let t: TestApp;
let [boss, lead, chief, ann, bob]: Client[] = [];
let deal = '';
const g = {} as Record<'line' | 'one' | 'two' | 'three' | 'rule', string>;
const closed = (value: number) => ({ metric: 'closed', value });
const save = (x: object) => ({ fromId: g.one, toId: g.two, period: 'grade', items: [closed(2)], waitDays: 30, ...x });
const proposals = (c: Client) => t.sql`select status, reason, decided_by, request_id, to_id, again_at from promotions where user_id = ${c.id} order by created_at`;
const waiting = async (c: Client) => ok(await c.get<TaskCard[]>('/tasks')).filter((x) => x.processName === 'Повышение');
const level = async (c: Client) => ok(await c.get<Growth>('/motivation/me')).lines[0];
const notes = async (c: Client) => (await t.sql`select text from notifications where user_id = ${c.id} and kind = 'growth' order by created_at`).map((x) => x.text as string);

before(async () => {
  t = await testApp();
  const c = t.admin;
  boss = await t.user({ roles: ['admin'], name: 'Владелец' });
  [lead, chief] = [await t.user({ roles: ['lead'], team: 'Команда 1', name: 'Тимлид' }), await t.user({ roles: ['lead'], team: 'Команда 2', name: 'Руководитель' })];
  await t.sql`update teams set lead_id = ${lead.id}, parent_id = (select id from teams where name = 'Команда 2') where name = 'Команда 1'`;
  await t.sql`update teams set lead_id = ${chief.id} where name = 'Команда 2'`;
  ok(await c.put('/finance/main', { currency: 'KZT' }));
  await t.settle();
  g.line = ok<any>(await c.post('/motivation/lines', { name: 'Джуны', roleId: await t.id('roles', 'junior') })).id;
  for (const [key, name] of [['one', 'Джун 1'], ['two', 'Джун 2'], ['three', 'Старший']] as const) g[key] = ok<any>(await c.post('/motivation/grades', { lineId: g.line, name })).id;
  deal = await publish(t, 'Быстрая сделка', DEAL);
  await t.sql`insert into grants (role_id, object, object_id, rights) select id, 'process', ${deal}, ${t.sql.json({ start: true, watch: 'own', edit: false })} from roles where key in ('junior', 'lead')`;
  [ann, bob] = [await t.user({ roles: ['junior'], team: 'Команда 1', name: 'Анна' }), await t.user({ roles: ['junior'], team: 'Команда 1', name: 'Боб' })];
});
after(() => t?.close());

test('новый сотрудник с ролью получает первый уровень, историю пишет и ручная смена', async () => {
  const mine = ok(await ann.get<Growth>('/motivation/me'));
  assert.deepEqual([mine.lines[0].grade.name, mine.lines[0].next, mine.history.map((h) => [h.how, h.by])], ['Джун 1', null, [['role', null]]]);
  // Пришли раньше, чем линейку привязали к роли: ставит на первый уровень кнопка.
  await t.sql`delete from user_grades where user_id = ${bob.id}`;
  assert.equal(ok(await boss.get<LinesReply>('/motivation/lines')).lines[0].waiting, 1);
  assert.equal(ok<any>(await boss.post(`/motivation/lines/${g.line}/fill`)).people, 1);
  assert.equal((await boss.post(`/motivation/users/${bob.id}/grade`, { lineId: g.line, gradeId: g.two })).status, 400, 'без причины уровень не меняется');
  assert.equal((await boss.post(`/motivation/grades/${g.one}/archive`)).status, 409, 'на уровне есть люди');
  const card = ok(await lead.get<LevelReply>(`/motivation/users/${bob.id}/level`));
  assert.deepEqual([card.lines[0].grade.name, card.manage, card.history[0].by], ['Джун 1', false, 'Владелец']);
  assert.equal((await t.sql`select 1 from audit_log where entity = 'grade' and entity_id = ${bob.id}`).length, 1);
});

test('условия выполнены: процесс запущен один раз, тимлид одобрил, сменились уровень и ставка', async () => {
  const bad = await boss.post('/motivation/promotions', save({ processId: deal }));
  assert.match(bad.body.error.fields.processId, /не подходит/);
  g.rule = ok<any>(await boss.post('/motivation/promotions', save({}))).id;
  ok(await boss.post(`/motivation/promotions/${g.rule}/on`));
  const [row] = ok(await boss.get<PromotionRow[]>('/motivation/promotions'));
  assert.deepEqual([row.name, row.text, row.broken], ['Джун 1 → Джун 2', 'закрыто 2 заявки', null]);
  const rule = ok<any>(await boss.post('/motivation/rules', { name: 'За сделку', def: { ...emptyCommission(), processes: [deal], how: 'fixed', rate: 100, lineId: g.line, rates: { [g.two]: 250 } } })).id;
  ok(await boss.post(`/motivation/rules/${rule}/on`));

  await close(t, ann, deal);
  const half = await level(ann);
  assert.deepEqual([half.next?.items[0].text, half.next?.ready, (await proposals(ann)).length], ['1 из 2 процессов', false, 0]);
  const rates = ok(await ann.get<Growth>('/motivation/me')).rates!;
  assert.deepEqual([rates[0].rate, rates[0].next], [100, 250]);
  assert.ok(!rates[0].text.includes('250'), 'фраза показывает только свою ставку');

  // Две заявки закрыты разом, проверка пришла несколько раз.
  const two = [await start(ann, deal), await start(ann, deal)];
  for (const x of two) await finish(ann, x);
  await t.sql.begin(async (tx) => { for (let i = 0; i < 4; i++) await emit(tx, 'growth_check', { userId: ann.id }); });
  await Promise.all([drain(t.sql), drain(t.sql), drain(t.sql)]);
  await t.settle();
  assert.deepEqual((await proposals(ann)).map((p) => [p.status, p.to_id]), [['open', g.two]]);
  assert.equal((await t.sql`select 1 from requests r join processes p on p.id = r.process_id where p.key = 'promotion'`).length, 1);
  assert.equal((await level(ann)).proposal?.to, 'Джун 2');
  assert.ok(ok(await lead.get<PeopleReply>('/motivation/people')).people.find((p) => p.name === 'Анна')!.lines[0].request);

  assert.equal((await waiting(ann)).length, 0);
  const [task] = await waiting(lead);
  assert.equal(task.requestTitle, 'Повышение: Анна, Джун 2');
  ok(await lead.post(`/tasks/${task.id}/decide`, { ok: true }));
  await t.settle();
  const now = ok(await ann.get<Growth>('/motivation/me'));
  assert.deepEqual([now.lines[0].grade.name, now.lines[0].proposal, now.history[0].how, now.history[0].by, now.history[0].reason], ['Джун 2', null, 'process', 'Тимлид', 'Закрыто процессов: 3 из 2 процессов']);
  assert.deepEqual((await proposals(ann)).map((p) => [p.status, p.decided_by]), [['accepted', lead.id]]);
  assert.match((await notes(ann)).at(-1)!, /Ваш новый уровень: «Джун 2»/);
  assert.deepEqual((await rowsOf(t, await close(t, ann, deal))).map((x) => Number(x.accrued)), [25_000]);
  assert.deepEqual((await rowsOf(t, two[0])).map((x) => Number(x.accrued)), [10_000]);
});

test('отказ: сотрудник видит причину, новое предложение приходит только через срок', async () => {
  await close(t, bob, deal);
  await close(t, bob, deal);
  const [task] = await waiting(lead);
  assert.equal((await lead.post(`/tasks/${task.id}/decide`, { ok: false })).status, 400);
  ok(await lead.post(`/tasks/${task.id}/decide`, { ok: false, comment: 'Сначала закройте долги по отчётам' }));
  await t.settle();
  const after = await level(bob);
  assert.deepEqual([after.grade.name, after.refusal?.reason, after.proposal], ['Джун 1', 'Сначала закройте долги по отчётам', null]);
  assert.match((await notes(bob)).at(-1)!, /не одобрен: Сначала закройте долги по отчётам/);

  await close(t, bob, deal);
  assert.equal((await proposals(bob)).length, 1, 'срок ещё не прошёл');
  await t.sql`update promotions set again_at = now() - interval '1 minute' where user_id = ${bob.id}`;
  // Проверка раз в день находит его сама, без новой закрытой заявки.
  await t.sql`delete from growth_days`;
  assert.deepEqual([await checkEveryone(t.sql), await checkEveryone(t.sql)], [true, false]);
  await t.settle();
  assert.deepEqual((await proposals(bob)).map((p) => p.status), ['declined', 'open']);

  // Уровень поставили руками: открытое предложение закрывается вместе со своей заявкой.
  ok(await boss.post(`/motivation/users/${bob.id}/grade`, { lineId: g.line, gradeId: g.three, reason: 'Перевели сразу' }));
  await t.settle();
  const [, last] = await proposals(bob);
  assert.deepEqual([last.status, (await t.sql`select status from requests where id = ${last.request_id}`)[0].status, (await waiting(lead)).length], ['declined', 'cancelled', 0]);
});

test('тимлида повышает руководитель над ним, а свой уровень одобрить нельзя', async () => {
  const line = ok<any>(await boss.post('/motivation/lines', { name: 'Тимлиды' })).id;
  const [first, second] = [ok<any>(await boss.post('/motivation/grades', { lineId: line, name: 'Тимлид 1' })).id, ok<any>(await boss.post('/motivation/grades', { lineId: line, name: 'Тимлид 2' })).id];
  ok(await boss.post(`/motivation/users/${lead.id}/grade`, { lineId: line, gradeId: first, reason: 'Начало' }));
  ok(await boss.post(`/motivation/promotions/${ok<any>(await boss.post('/motivation/promotions', save({ fromId: first, toId: second, items: [closed(1)] }))).id}/on`));
  await close(t, lead, deal);
  assert.equal((await waiting(lead)).length, 0);
  const [task] = await waiting(chief);
  // Решение передали самому сотруднику: система всё равно не даст.
  await t.sql`update tasks set assignee_id = ${lead.id} where id = ${task.id}`;
  await lead.post(`/tasks/${task.id}/decide`, { ok: true });
  await t.settle();
  const [r] = await t.sql`select r.status, r.error from promotions p join requests r on r.id = p.request_id where p.user_id = ${lead.id}`;
  assert.equal(r.status, 'error');
  assert.equal(ok(await lead.get<Growth>('/motivation/me')).lines.find((x) => x.name === 'Тимлиды')!.grade.name, 'Тимлид 1');
});

test('прогноз: когда при таком темпе выполнятся условия', () => {
  const item = (metric: Progress['metric'], now: number, value: number): Progress => ({ metric, now, value, done: false, as: 'doer', processes: [], kinds: [], of: [] });
  const pace = { count: 30, sum: 3000 };
  assert.deepEqual(forecast('all', 'grade', [item('closed', 37, 50), item('days', 80, 90)], pace, '2026-12-10').days, 13);
  assert.deepEqual(forecast('any', 'grade', [item('closed', 37, 50), item('days', 80, 90)], pace, '2026-12-10').days, 10);
  // До конца месяца 22 дня, успеть 25 нельзя, а со следующего счёт с нуля: 22 + 30 дней.
  assert.equal(forecast('all', 'month', [item('closed', 5, 30)], pace, '2026-12-10').days, 52);
  assert.equal(forecast('all', 'month', [item('closed', 5, 31)], pace, '2026-12-10').days, null);
  assert.equal(forecast('all', 'grade', [item('late', 12, 5)], pace, '2026-12-10').blocked.length, 1);
});
