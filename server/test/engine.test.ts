import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { everything, type Filter, type RowData } from '@crm/shared/fields';
import { emptyDef, type ApprovalStep, type Executor, type IssueStep, type ProcessDef, type Step, type TaskStep } from '@crm/shared/process';
import { NO_PROCESS } from '@crm/shared/rights';
import type { RequestDetail, TaskCard, TaskDetail } from '@crm/shared/runtime';
import { createRow, updateRow } from '../src/core/rows.ts';
import { testApp, type Client, type TestApp } from './helpers.ts';

let t: TestApp;
const id = {} as Record<'lead' | 'junior' | 'tester' | 'services' | 'accounts' | 'kind' | 'team1' | 'team2', string>;
before(async () => {
  t = await testApp();
  for (const r of ['lead', 'junior', 'tester'] as const) id[r] = await t.id('roles', r);
  for (const b of ['services', 'accounts'] as const) id[b] = await t.id('bases', b);
  id.kind = await t.id('process_kinds', 'services');
  id.team1 = await t.id('teams', 'Команда 1');
  id.team2 = await t.id('teams', 'Команда 2');
});
after(() => t.close());

let n = 0;
async function publish(def: Partial<ProcessDef>, name = `Процесс ${++n}`): Promise<string> {
  const full = { ...emptyDef(), ...def };
  const [p] = await t.sql<{ id: string }[]>`insert into processes (kind_id, name, draft, published) values (${id.kind}, ${name}, ${t.sql.json(full as never)}, 1) returning id`;
  await t.sql`insert into process_versions (process_id, version, name, def) values (${p.id}, 1, ${name}, ${t.sql.json(full as never)})`;
  return p.id;
}
const role = (r: 'lead' | 'junior' | 'tester', team = 'request'): Executor => ({ kind: 'role', roleId: id[r], team });
const task = (o: Partial<TaskStep> & { id: string }): TaskStep => ({ kind: 'task', who: { kind: 'starter' }, action: 'делает работу', form: [], due: null, late: 'remind', watchers: [], ...o });
const approval = (o: Partial<ApprovalStep> & { id: string }): ApprovalStep => ({ kind: 'approval', who: { kind: 'starter' }, action: 'подтверждает', form: [], mode: 'one', due: null, reject: null, watchers: [], ...o });
const issue = (o: Partial<IssueStep> & { id: string }): IssueStep => ({
  kind: 'issue', baseId: id.accounts, filter: everything, who: { kind: 'starter' }, perTake: 1, perDay: null, repeat: 'scoped', scope: [], cooldownDays: null, order: 'old', returnHours: null, short: 'partial', exclusive: false, editable: [], ...o,
});
const when = (field: string, op: string, value?: unknown): Filter => ({ match: 'all', items: [{ id: 'c', field, op, value } as never] });
const row = (baseId: string, data: RowData, extra = {}) => t.sql.begin((tx) => createRow(tx, baseId, data, { userId: null, silent: true }, extra)) as unknown as Promise<{ id: string }>;
const start = async (u: Client, processId: string, body: object = {}) => {
  const r = await u.post(`/processes/${processId}/start`, { data: {}, ...body });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body as { requestId: string; no: number; taskId: string | null };
};
const request = async (requestId: string, u = t.admin) => (await u.get<RequestDetail>(`/requests/${requestId}`)).body;
const tasksOf = async (u: Client, requestId: string) => (await u.get<TaskCard[]>('/tasks')).body.filter((x) => x.requestId === requestId);
const ok = async (r: Promise<{ status: number; body: any }>) => {
  const x = await r;
  assert.equal(x.status, 200, JSON.stringify(x.body));
  return x.body;
};

test('полный проход: условие, возврат с комментарием и вторая попытка', async () => {
  const [lead, junior] = [await t.user({ roles: ['lead'], team: 'Команда 1' }), await t.user({ roles: ['junior'], team: 'Команда 1' })];
  const other = await t.user({ roles: ['junior'], team: 'Команда 1' });
  await t.sql`update teams set lead_id = ${lead.id} where id = ${id.team1}`;
  const p = await publish({
    form: [{ id: 'sum', name: 'Сумма', type: 'money', required: true }],
    title: 'Проверка на {{data.sum}}',
    steps: [
      task({ id: 'do', who: role('junior'), form: [{ id: 'link', name: 'Результат', type: 'text', required: true }] }),
      { id: 'if', kind: 'condition', question: 'Большая сумма?', branches: [
        { id: 'big', label: 'Да', rule: when('data.sum', 'gt', 100_000), steps: [approval({ id: 'ok', who: { kind: 'lead' }, reject: 'do' })] },
        { id: 'small', label: 'Нет', rule: null, steps: [] },
      ] },
      { id: 'end', kind: 'end', label: 'Готово', outcome: 'ok' },
    ],
  });
  assert.equal((await lead.post(`/processes/${p}/start`, { data: {} })).body.error.fields.sum, 'Заполните поле');
  const { requestId } = await start(lead, p, { data: { sum: '2 000,00' } });

  // Свободную задачу видят оба, берёт один.
  const [free] = await tasksOf(junior, requestId);
  assert.equal((await tasksOf(other, requestId)).length, 1);
  const taken = await Promise.all([junior.post(`/tasks/${free.id}/take`), other.post(`/tasks/${free.id}/take`)]);
  assert.deepEqual(taken.map((r) => r.status).sort(), [200, 409]);
  const me = taken[0].status === 200 ? junior : other;
  const idle = me === junior ? other : junior;
  assert.equal((await idle.post(`/tasks/${free.id}/complete`, { data: { link: 'x' } })).status, 403);
  assert.equal((await me.post(`/tasks/${free.id}/complete`, { data: {} })).status, 400);
  await ok(me.post(`/tasks/${free.id}/complete`, { data: { link: 'первый' } }));

  const [decision] = await tasksOf(lead, requestId);
  assert.equal(decision.kind, 'approval');
  assert.equal((await lead.post(`/tasks/${decision.id}/decide`, { ok: false })).status, 400, 'отказ без комментария не принимается');
  await ok(lead.post(`/tasks/${decision.id}/decide`, { ok: false, comment: 'Не та ссылка' }));

  // Задача вернулась тому же сотруднику, минуя общую очередь.
  assert.equal((await tasksOf(idle, requestId)).length, 0);
  const [again] = await tasksOf(me, requestId);
  const detail = (await me.get<TaskDetail>(`/tasks/${again.id}`)).body;
  assert.equal(detail.returnedWith, 'Не та ссылка');
  assert.equal(detail.values.link, 'первый');
  assert.equal(detail.context[0].value, 200_000);
  await ok(me.post(`/tasks/${again.id}/complete`, { data: { link: 'второй' } }));
  await ok(lead.post(`/tasks/${(await tasksOf(lead, requestId))[0].id}/decide`, { ok: true }));

  const done = await request(requestId, lead);
  assert.deepEqual([done.status, done.result, done.data.link, done.now], ['done', 'Готово', 'второй', []]);
  assert.match(done.title, /Проверка на 2\s000/);
  assert.equal(done.log.filter((l) => l.kind === 'done').length, 2);
  assert.ok(done.log.some((l) => l.kind === 'rejected' && l.comment === 'Не та ссылка' && l.person));
  const visits = await t.sql`select visit, status from tasks where request_id = ${requestId} and step_id = 'do' order by visit`;
  assert.deepEqual(visits.map((v) => [v.visit, v.status]), [[1, 'done'], [2, 'done']]);

  // Посторонний заявку не откроет.
  const stranger = await t.user({ roles: ['junior'], team: 'Команда 2' });
  assert.equal((await stranger.get(`/requests/${requestId}`)).status, 404);
  assert.equal((await stranger.get(`/tasks/${again.id}`)).status, 404);
  assert.equal((await stranger.post(`/requests/${requestId}/cancel`)).status, 404);
});

test('параллельные ветки: ждут всех, а «первая» отменяет задачи, таймеры, строки и дочерние заявки остальных', async () => {
  const u = await t.user({ roles: ['lead'], team: 'Команда 3' });
  const all = await publish({ steps: [
    { id: 'par', kind: 'parallel', join: 'all', branches: [{ id: 'a', label: 'А', rule: null, steps: [task({ id: 'a1' })] }, { id: 'b', label: 'Б', rule: null, steps: [task({ id: 'b1' })] }] },
    task({ id: 'last' }),
  ] });
  const one = await start(u, all);
  const pair = await tasksOf(u, one.requestId);
  assert.equal(pair.length, 2);
  // Обе ветки заканчиваются одновременно: общий шаг после них появляется один раз.
  await Promise.all(pair.map((x) => ok(u.post(`/tasks/${x.id}/complete`))));
  assert.equal((await tasksOf(u, one.requestId)).length, 1);

  const child = await publish({ steps: [task({ id: 'c' })] });
  await row(id.accounts, { acc_name: 'ветка' });
  const first = await publish({ steps: [
    { id: 'par', kind: 'parallel', join: 'first', branches: [
      { id: 'a', label: 'А', rule: null, steps: [task({ id: 'a1' })] },
      { id: 'b', label: 'Б', rule: null, steps: [{ id: 'w', kind: 'wait', mode: 'time', due: { n: 1, unit: 'hour' }, until: null, filter: everything }] },
      { id: 'c', label: 'В', rule: null, steps: [{ id: 's', kind: 'subprocess', processId: child, wait: true, inputs: [] }] },
      { id: 'd', label: 'Г', rule: null, steps: [issue({ id: 'i', scope: ['process'] }), task({ id: 'd1' })] },
    ] },
    task({ id: 'last' }),
  ] });
  const two = await start(u, first);
  await t.settle();
  const [inner] = await t.sql`select id, status from requests where parent_id = ${two.requestId}`;
  assert.equal(inner.status, 'active');
  const now = await request(two.requestId);
  assert.equal(now.now.length, 4);
  await ok(u.post(`/tasks/${now.now.find((x) => x.stepId === 'a1')!.taskId}/complete`));
  assert.deepEqual((await tasksOf(u, two.requestId)).length, 1);
  assert.equal((await t.sql`select status from requests where id = ${inner.id}`)[0].status, 'cancelled');
  assert.equal((await t.sql`select count(*) as n from timers where request_id = ${two.requestId} and done_at is null`)[0].n, 0);
  assert.equal((await t.sql`select status from issued_rows where request_id = ${two.requestId}`)[0].status, 'returned');
  await t.settle();
  assert.equal((await request(two.requestId)).status, 'active');
});

test('50 человек одновременно получают строки, и ни одна не достаётся двоим', async () => {
  const [u] = [await t.user({ roles: ['lead'], team: 'Команда 4' })];
  const base = await t.id('bases', 'partners');
  await t.sql`insert into rows (base_id, no, data) select ${base}, i, jsonb_build_object('pt_name', 'строка ' || i) from generate_series(1, 240) i`;
  await t.sql`update bases set next_no = 1000 where id = ${base}`;
  const people = await t.sql<{ id: string }[]>`insert into users (login, name, password_hash, must_change_password, team_id)
    select 'many' || i, 'Много ' || i, 'x', false, ${id.team2} from generate_series(1, 50) i returning id`;
  const p = await publish({ form: [{ id: 'who', name: 'Кому', type: 'user' }], steps: [issue({ id: 'i', baseId: base, who: { kind: 'ref', ref: 'data.who' }, perTake: 5, scope: ['process'] }), task({ id: 'x' })] });
  const replies = await Promise.all(people.map((x) => start(u, p, { data: { who: x.id } })));
  assert.equal(replies.length, 50);
  const list = await t.sql`select row_id, user_id from issued_rows where process_id = ${p}`;
  assert.equal(new Set(list.map((x) => x.row_id)).size, list.length, 'строка выдана дважды');
  assert.equal(list.length, 240, 'строки остались невыданными');
  const byUser = Map.groupBy(list, (x) => x.user_id);
  assert.ok([...byUser.values()].every((x) => x.length <= 5));

  // Строка, которую соседняя заявка только что обработала и закрыла, тоже не выдаётся второй раз.
  const once = await publish({ steps: [issue({ id: 'i', baseId: base, perTake: 2, repeat: 'once' }), task({ id: 'x' })] });
  await Promise.all(Array.from({ length: 40 }, async () => {
    for (let i = 0; i < 4; i++) await ok(u.post(`/tasks/${(await start(u, once)).taskId}/complete`));
  }));
  const [sold] = await t.sql`select count(*) as n, count(distinct row_id) as unique_rows, count(*) filter (where status <> 'done') as open from issued_rows where process_id = ${once}`;
  assert.deepEqual({ ...sold }, { n: 240, unique_rows: 240, open: 0 });
});

test('строка выдаётся один раз на сервис, но в другой сервис попадает; возвращённая подходит снова', async () => {
  const u = await t.user({ roles: ['lead'], team: 'Команда 5' });
  const [a, b] = [await row(id.services, { srv_name: 'Сервис А', srv_country: 'gb' }), await row(id.services, { srv_name: 'Сервис Б', srv_country: 'gb' })];
  await row(id.accounts, { acc_name: 'чужая страна', acc_country: 'pl', acc_status: 'active' });
  // У стран в разных базах разные id вариантов: сравнение идёт по подписи.
  await t.sql`update fields set config = ${t.sql.json({ options: [{ id: 'country-77', label: 'великобритания' }, { id: 'pl', label: 'Польша' }] })} where id = 'acc_country'`;
  await t.sql`insert into rows (base_id, no, data) values (${id.accounts}, 9001, '{"acc_name":"подходит","acc_country":"country-77","acc_status":"active"}')`;
  const filter: Filter = { match: 'all', items: [{ id: '1', field: 'acc_status', op: 'eq', value: 'active' }, { id: '2', field: 'acc_country', op: 'eq', value: { ref: 'data.service.srv_country' } }] };
  const p = await publish({ form: [{ id: 'service', name: 'Сервис', type: 'link', linkBaseId: id.services }], steps: [issue({ id: 'i', filter, scope: ['data.service'], editable: ['acc_note'] }), task({ id: 'x' })] });
  const got = async (service: string) => {
    const r = await start(u, p, { data: { service: [service] } });
    const detail = (await u.get<TaskDetail>(`/tasks/${r.taskId}`)).body;
    return { ...r, rows: detail.issued.flatMap((g) => g.rows) };
  };
  const first = await got(a.id);
  assert.equal(first.rows.length, 1);
  assert.equal(first.rows[0].data.acc_name, 'подходит');
  assert.equal((await got(a.id)).rows.length, 0, 'в тот же сервис второй раз не попадает');
  assert.equal((await got(b.id)).rows.length, 1, 'в другой сервис попадает');

  const issued = first.rows[0].id;
  assert.equal((await u.patch(`/issued/${issued}`, { data: { acc_status: 'blocked' } })).status, 403, 'закрытое поле не меняется');
  await ok(u.patch(`/issued/${issued}`, { data: { acc_note: 'проверено' } }));
  const other = await t.user({ roles: ['junior'], team: 'Команда 5' });
  assert.equal((await other.post(`/issued/${issued}/done`)).status, 404);
  await ok(u.post(`/issued/${issued}/return`));
  assert.equal((await u.post(`/issued/${issued}/return`)).status, 409);
  const again = await got(a.id);
  assert.equal(again.rows[0].data.acc_note, 'проверено');
  // Успешный конец заявки закрывает выдачу как использованную.
  await ok(u.post(`/tasks/${again.taskId}/complete`));
  assert.equal((await t.sql`select status from issued_rows where id = ${again.rows[0].id}`)[0].status, 'done');
  assert.equal((await got(a.id)).rows.length, 0);
});

test('«ждать строк» продолжает заявку, когда строка появилась; дневной лимит и отмена соблюдаются', async () => {
  const u = await t.user({ roles: ['lead'], team: 'Команда 6' });
  const base = await t.id('bases', 'goods');
  const p = await publish({ steps: [issue({ id: 'i', baseId: base, repeat: 'once', short: 'wait', perDay: 1 }), task({ id: 'x' })] });
  const r = await start(u, p);
  assert.equal(r.taskId, null);
  assert.match((await request(r.requestId)).now[0].text, /Ждёт строк/);
  await t.sql.begin((tx) => createRow(tx, base, { good_name: 'Ключ' }, { userId: null }));
  await t.settle();
  assert.equal((await tasksOf(u, r.requestId)).length, 1);
  await row(base, { good_name: 'Ключ 2' });
  const second = await start(u, p);
  assert.match(JSON.stringify((await request(second.requestId)).log), /дневной лимит/);
  await ok(u.post(`/requests/${r.requestId}/cancel`, { comment: 'не нужно' }));
  assert.equal((await t.sql`select status from issued_rows where request_id = ${r.requestId}`)[0].status, 'returned');
  assert.equal((await u.post(`/requests/${r.requestId}/cancel`)).status, 409);
});

test('двойное подтверждение не проводит деньги дважды, большинство и «все по очереди» считаются верно', async () => {
  const lead = await t.user({ roles: ['lead'], team: 'Команда 7' });
  const [acc] = await t.sql<{ id: string }[]>`insert into accounts (name, currency) values ('Счёт', 'USD') returning id`;
  const money: Step = { id: 'pay', kind: 'money', op: 'expense', categoryId: await t.id('categories', 'services'), accountId: acc.id, amount: { ref: 'data.sum' }, who: null, comment: 'Оплата {{req.no}}' };
  const p = await publish({ form: [{ id: 'sum', name: 'Сумма', type: 'money' }], steps: [approval({ id: 'a' }), money] });
  const r = await start(lead, p, { data: { sum: 5000 } });
  const answers = await Promise.all(Array.from({ length: 6 }, () => lead.post(`/tasks/${r.taskId}/decide`, { ok: true })));
  assert.deepEqual(answers.map((x) => x.status).sort(), [200, 409, 409, 409, 409, 409]);
  assert.deepEqual((await t.sql`select amount from operations where request_id = ${r.requestId}`).map((o) => o.amount), [5000]);

  const voters = [await t.user({ roles: ['tester'], team: 'Команда 7' }), await t.user({ roles: ['tester'], team: 'Команда 7' }), await t.user({ roles: ['tester'], team: 'Команда 7' })];
  const vote = await publish({ steps: [approval({ id: 'v', who: role('tester'), mode: 'majority' }), approval({ id: 'q', who: role('tester'), mode: 'all' })] });
  const s = await start(lead, vote);
  const ids = await Promise.all(voters.map(async (v) => (await tasksOf(v, s.requestId))[0].id));
  const both = await Promise.all([0, 1].map((i) => voters[i].post('/tasks/decide', { ids: [ids[i]], ok: true })));
  assert.ok(both.every((x) => x.body.done.length === 1), JSON.stringify(both.map((x) => x.body)));
  // Двух голосов из трёх хватило, третий снят, дальше очередь по одному.
  const queue: number[] = [];
  for (let i = 0; i < 3; i++) {
    const open = (await Promise.all(voters.map((v) => tasksOf(v, s.requestId)))).flatMap((list, k) => list.map((x) => ({ k, id: x.id })));
    assert.equal(open.length, 1);
    queue.push(open[0].k);
    await ok(voters[open[0].k].post(`/tasks/${open[0].id}/decide`, { ok: true }));
  }
  assert.equal(new Set(queue).size, 3);
  assert.equal((await request(s.requestId)).status, 'done');
});

test('просрочка напоминает один раз и возвращает строки, время на обработку возвращает их само', async () => {
  const [lead, junior] = [await t.user({ roles: ['lead'], team: 'Команда 8' }), await t.user({ roles: ['junior'], team: 'Команда 8' })];
  await t.sql`update teams set lead_id = ${lead.id} where name = 'Команда 8'`;
  await row(id.accounts, { acc_name: 'срок 1', acc_quality: 'low' });
  await row(id.accounts, { acc_name: 'срок 2', acc_quality: 'low' });
  const p = await publish({ steps: [issue({ id: 'i', who: role('junior'), filter: when('acc_quality', 'eq', 'low'), perTake: 1, scope: ['process'], returnHours: 24 }), task({ id: 'x', who: role('junior'), due: { n: 1, unit: 'hour' }, late: 'return' })] });
  const r = await start(lead, p);
  const active = async (x: string) => (await t.sql`select count(*) as n from issued_rows where request_id = ${x} and status = 'active'`)[0].n;
  assert.equal(await active(r.requestId), 1);
  await t.sql`update tasks set due_at = now() - interval '1 minute' where request_id = ${r.requestId}`;
  await t.settle();
  await t.settle();
  const late = await t.sql`select user_id from notifications where text like '%рок прошёл%' or text like 'Просрочена%'`;
  assert.deepEqual(late.map((x) => x.user_id).sort(), [lead.id, junior.id].sort());
  assert.equal(await active(r.requestId), 0);
  assert.equal((await tasksOf(junior, r.requestId))[0].late, true);

  const r2 = await start(lead, p);
  await t.sql`update issued_rows set return_at = now() - interval '1 minute' where request_id = ${r2.requestId}`;
  await t.settle();
  assert.equal(await active(r2.requestId), 0);
  assert.match(JSON.stringify((await request(r2.requestId)).log), /вышло время/);
});

test('увольнение и отпуск не останавливают заявку', async () => {
  const [lead, a, b] = [await t.user({ roles: ['lead'], team: 'Команда 9' }), await t.user({ roles: ['junior'], team: 'Команда 9' }), await t.user({ roles: ['tester'], team: 'Команда 9' })];
  await t.sql`update teams set lead_id = ${lead.id} where name = 'Команда 9'`;
  await row(id.accounts, { acc_name: 'передать', acc_quality: 'high' });
  const p = await publish({ steps: [issue({ id: 'i', who: role('junior'), filter: when('acc_quality', 'eq', 'high'), scope: ['process'] }), task({ id: 'x', who: role('junior') }), task({ id: 'y', who: { kind: 'user', userId: b.id } })] });
  const r = await start(lead, p);
  assert.equal((await tasksOf(a, r.requestId)).length, 1);
  await t.sql`update users set status = 'dismissed' where id = ${a.id}`;
  await t.settle();
  // Другого джуна в команде нет: задача вместе со строкой у тимлида.
  const [mine] = await tasksOf(lead, r.requestId);
  assert.equal((await lead.get<TaskDetail>(`/tasks/${mine.id}`)).body.issued[0].rows.length, 1);
  await t.sql`update users set away_from = current_date - 1, away_until = current_date + 5, substitute_id = ${lead.id} where id = ${b.id}`;
  await ok(lead.post(`/tasks/${mine.id}/complete`));
  const [sub] = await tasksOf(lead, r.requestId);
  assert.ok(sub, 'задача отпускника у заместителя');
  assert.equal((await lead.post(`/tasks/${sub.id}/reassign`, { userId: a.id })).status, 400);
  assert.match(JSON.stringify((await request(r.requestId)).log), /в отпуске/);
});

test('ошибка шага останавливает только его, после исправления заявка идёт дальше', async () => {
  const u = await t.user({ roles: ['lead'], team: 'Команда 1' });
  const service = await row(id.services, { srv_name: 'Без ссылки' });
  const p = await publish({
    start: { kind: 'row', baseId: id.services, on: 'create', filter: when('srv_name', 'eq', 'никогда') },
    steps: [
      { id: 'k', kind: 'calc', field: { id: 'k', name: 'Счётчик', type: 'number' }, expr: '1 + 1' },
      { id: 'c', kind: 'calc', field: { id: 'price', name: 'Цена', type: 'money' }, expr: '100 / {row.srv_reward}' },
      { id: 'r', kind: 'record', op: 'update', baseId: id.services, target: 'source', filter: everything, set: [{ fieldId: 'srv_note', value: { ref: 'data.price' } }] },
      { id: 'e', kind: 'end', label: 'Записано', outcome: 'ok' },
    ],
  });
  const r = await start(u, p, { rowId: service.id });
  const stopped = await request(r.requestId);
  assert.deepEqual([stopped.status, stopped.error, stopped.data.k], ['error', 'Ошибка в формуле: Деление на ноль', 2]);
  assert.equal(stopped.can.retry, true);
  assert.equal((await t.sql`select count(*) as n from notifications where user_id = ${t.admin.id} and text like '%Деление на ноль%'`)[0].n, 1);
  assert.equal((await u.post(`/requests/${r.requestId}/retry`)).status, 403);
  await t.admin.post(`/requests/${r.requestId}/retry`);
  assert.equal((await request(r.requestId)).status, 'error');
  await t.sql`update rows set data = data || '{"srv_reward": 2500}' where id = ${service.id}`;
  await ok(t.admin.post(`/requests/${r.requestId}/retry`));
  const done = await request(r.requestId);
  assert.deepEqual([done.status, done.data.price], ['done', 400]);
  assert.equal((await t.sql`select data ->> 'srv_note' as note from rows where id = ${service.id}`)[0].note.startsWith('4'), true);
});

test('новая версия не меняет идущую заявку, круги и цепочки процессов останавливаются', async () => {
  const u = await t.user({ roles: ['lead'], team: 'Команда 1' });
  const p = await publish({ steps: [task({ id: 'one' }), { id: 'e', kind: 'end', label: 'Старый конец', outcome: 'ok' }] });
  const r = await start(u, p);
  const next = { ...emptyDef(), steps: [{ id: 'e2', kind: 'end', label: 'Новый конец', outcome: 'ok' }] };
  await t.sql`insert into process_versions (process_id, version, name, def) values (${p}, 2, 'v2', ${t.sql.json(next as never)})`;
  await t.sql`update processes set published = 2 where id = ${p}`;
  await ok(u.post(`/tasks/${r.taskId}/complete`));
  assert.equal((await request(r.requestId)).result, 'Старый конец');
  assert.equal((await request((await start(u, p)).requestId)).result, 'Новый конец');

  const loop = await publish({ steps: [
    { id: 'c', kind: 'calc', field: { id: 'i', name: 'Шаг', type: 'number' }, expr: '{data.i} + 1' },
    { id: 'g', kind: 'condition', question: 'Ещё?', branches: [{ id: 'y', label: 'Да', rule: when('data.i', 'gt', 0), steps: [{ id: 'back', kind: 'goto', target: 'c' }] }, { id: 'no', label: 'Нет', rule: null, steps: [] }] },
  ] });
  assert.match((await request((await start(u, loop)).requestId)).error ?? '', /500 автоматических шагов/);

  // Процесс, который создаёт строку и сам от неё запускается.
  const base = await t.id('bases', 'orders');
  await publish({ start: { kind: 'row', baseId: base, on: 'create', filter: when('ord_buyer', 'eq', 'эхо') }, steps: [{ id: 'r', kind: 'record', op: 'create', baseId: base, target: 'source', filter: everything, set: [{ fieldId: 'ord_buyer', value: { value: 'эхо' } }] }] }, 'Эхо');
  await t.sql.begin((tx) => createRow(tx, base, { ord_buyer: 'эхо' }, { userId: u.id }));
  await t.settle();
  const chain = await t.sql`select r.depth, r.status, r.error from requests r join processes p on p.id = r.process_id where p.name = 'Эхо' order by depth`;
  assert.equal(chain.length, 7);
  assert.equal(chain.at(-1)!.status, 'error');
  assert.match(chain.at(-1)!.error, /по кругу/);
});

test('условие строки стало верным, ожидание изменения, подпроцесс и его поля', async () => {
  const u = await t.user({ roles: ['lead'], team: 'Команда 1' });
  const child = await publish({ form: [{ id: 'q', name: 'Вопрос', type: 'text', required: true }], title: 'Дочерняя: {{data.q}}', steps: [task({ id: 'c', who: { kind: 'user', userId: u.id }, form: [{ id: 'a', name: 'Ответ', type: 'number', required: true }] })] });
  const p = await publish({
    start: { kind: 'row', baseId: id.services, on: 'change', filter: when('srv_status', 'eq', 'testing') },
    steps: [
      { id: 's', kind: 'subprocess', processId: child, wait: true, inputs: [{ fieldId: 'q', value: { ref: 'row.srv_name' } }] },
      { id: 'c', kind: 'calc', field: { id: 'x', name: 'Итог', type: 'number' }, expr: '{step.s.a} * 2' },
      { id: 'w', kind: 'wait', mode: 'change', due: { n: 1, unit: 'day' }, until: null, filter: when('srv_status', 'eq', 'ready') },
      { id: 'e', kind: 'end', label: 'Проверен', outcome: 'ok' },
    ],
  });
  const service = await row(id.services, { srv_name: 'Наблюдаемый', srv_status: 'new' });
  const change = async (data: RowData) => {
    await t.sql.begin((tx) => updateRow(tx, service.id, data, { userId: t.admin.id }));
    await t.settle();
  };
  const mine = () => t.sql`select id, status, result from requests where process_id = ${p}`;
  await change({ srv_status: 'testing' });
  await change({ srv_note: 'правка без смены статуса' });
  assert.equal((await mine()).length, 1, 'повторная правка вторую заявку не запускает');
  const [{ id: requestId }] = await mine();
  const inner = (await u.get<TaskCard[]>('/tasks')).body.find((x) => x.requestTitle === 'Дочерняя: Наблюдаемый')!;
  await ok(u.post(`/tasks/${inner.id}/complete`, { data: { a: '21' } }));
  await t.settle();
  assert.equal((await request(requestId)).data.x, 42);
  await change({ srv_status: 'ready' });
  assert.equal((await request(requestId)).result, 'Проверен');
});

test('джун не запускает процесс со строкой, которую не видит, и не подставляет чужие значения', async () => {
  const junior = await t.user({ roles: ['junior'], team: 'Команда 1' });
  const partners = await t.id('bases', 'partners');
  const secret = await row(partners, { pt_name: 'Секретный' });
  const p = await publish({ form: [{ id: 's', name: 'Контрагент', type: 'link', linkBaseId: partners }, { id: 'f', name: 'Файл', type: 'file' }, { id: 'who', name: 'Кто', type: 'user' }, { id: 'r', name: 'Роль', type: 'text', pick: 'role' }], steps: [task({ id: 'x' })] });
  assert.equal((await junior.post(`/processes/${p}/start`, { data: {} })).status, 404, 'без права процесс не виден');
  await t.sql`insert into grants (role_id, object, object_id, rights) values (${id.junior}, 'process', ${p}, ${t.sql.json({ ...NO_PROCESS, start: true })})`;
  const [file] = await t.sql<{ id: string }[]>`insert into files (name, mime, size, path, created_by) values ('чужой', 'text/plain', 1, 'x', ${t.admin.id}) returning id`;
  const fields = async (data: RowData) => {
    const r = await junior.post(`/processes/${p}/start`, { data });
    assert.equal(r.status, 400, JSON.stringify(r.body));
    return r.body.error.fields;
  };
  assert.deepEqual(await fields({ s: [secret.id] }), { s: 'Выберите из списка' });
  assert.deepEqual(Object.keys(await fields({ f: [file.id], who: secret.id, r: secret.id })).sort(), ['f', 'r', 'who']);
  assert.equal((await junior.post(`/processes/${p}/start`, { data: {}, rowId: secret.id })).status, 403);
  assert.equal((await junior.post(`/processes/${p}/start`, { data: {}, teamId: id.team2 })).status, 403);
  await start(junior, p, { data: { who: junior.id, r: id.junior } });
});

test('значения через связь, изменение строки по ссылке, поля найденной строки и названия в тексте', async () => {
  const u = await t.user({ roles: ['lead'], team: 'Команда 1', name: 'Пётр Тимлид' });
  const service = await row(id.services, { srv_name: 'Связанный', srv_status: 'ready', srv_reward: 70_000 });
  const p = await publish({
    form: [{ id: 's', name: 'Сервис', type: 'link', linkBaseId: id.services }, { id: 'r', name: 'Роль', type: 'text', pick: 'role' }],
    title: '{{data.s}}: {{data.s.srv_status}}, {{data.s.srv_reward}}, {{req.starter}}, {{data.r}}, {{req.team}}',
    steps: [
      { id: 'up', kind: 'record', op: 'update', baseId: id.services, target: 'ref:data.s', filter: everything, set: [{ fieldId: 'srv_note', value: { ref: 'req.starter' } }, { fieldId: 'srv_status', value: { value: 'testing' } }] },
      { id: 'f', kind: 'record', op: 'find', baseId: id.services, target: 'filter', filter: { match: 'all', items: [{ id: '1', field: 'srv_name', op: 'eq', value: { ref: 'data.s.srv_name' } }] }, set: [] },
      { id: 'if', kind: 'condition', question: 'На проверке?', branches: [{ id: 'y', label: 'Да', rule: when('step.f.srv_status', 'eq', 'testing'), steps: [task({ id: 'x', action: 'проверяет {{step.f.srv_note}}' })] }, { id: 'n', label: 'Нет', rule: null, steps: [] }] },
    ],
  });
  const r = await start(u, p, { data: { s: [service.id], r: id.junior } });
  const x = await request(r.requestId);
  assert.equal(x.error, null);
  assert.match(x.title, /^Связанный: Проверен, 700.*, Пётр Тимлид, Джун, Команда 1$/);
  assert.equal(x.now[0].text, 'Проверяет Пётр Тимлид');
});

test('контроль: наблюдатель шага видит только свой шаг, посторонний ничего', async () => {
  const [u, tester, junior] = [await t.user({ roles: ['lead'], team: 'Команда 10' }), await t.user({ roles: ['sales'], team: 'Команда 1' }), await t.user({ roles: ['junior'], team: 'Команда 1' })];
  const sales = await t.id('roles', 'sales');
  const p = await publish({ steps: [{ id: 'par', kind: 'parallel', join: 'all', branches: [{ id: 'a', label: 'А', rule: null, steps: [task({ id: 'open', watchers: [sales] })] }, { id: 'b', label: 'Б', rule: null, steps: [task({ id: 'closed' })] }] }] });
  const r = await start(u, p);
  const live = (await tester.get(`/processes/${p}/live`)).body;
  assert.deepEqual(Object.keys(live.steps), ['open']);
  assert.equal(live.steps.open.items[0].no, r.no);
  assert.equal((await t.admin.get(`/processes/${p}/live`)).body.steps.closed.count, 1);
  assert.equal((await tester.get(`/requests/${r.requestId}`)).status, 200);
  assert.equal((await junior.get(`/processes/${p}/live`)).status, 404);
  assert.equal((await junior.get('/requests')).body.items.some((x: any) => x.id === r.requestId), false);
});
