// Новые шаги вокруг движка: пробный запуск со строкой базы, ИИ-агент, документ настройки, комиссии и кабинет клиента.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { advance, asks, fromRows, isAuto, startRun, START_ROW, type RunWorld } from '@crm/shared/dry-run';
import { everything, type FieldDef, type Json, type RowData } from '@crm/shared/fields';
import { minding } from '@crm/shared/flow';
import { emptyCommission, paidRefusals, type RuleOptions, type RuleRow } from '@crm/shared/motivation';
import { newPortalProcess } from '@crm/shared/portal';
import { emptyDef, type ApprovalStep, type Branch, type NotifyStep, type ProcessDef, type Step, type TaskStep } from '@crm/shared/process';
import { processValues } from '@crm/shared/values';
import { agent } from './agent-kit.ts';
import { makeBase, ok, publish, start, testApp, view, type Client, type TestApp } from './bricks-kit.ts';
import { loadUser } from '../src/core/access.ts';
import { exprEnv } from '../src/core/rates.ts';
import { reasonOf, stateOf, type RequestRow } from '../src/modules/portal/sight.ts';
import { loadWorld } from '../src/modules/processes/world.ts';

let t: TestApp;
let boss: Client;
before(async () => {
  t = await testApp();
  boss = await t.user({ roles: ['lead'], name: 'Вера' });
});
after(() => t?.close());

const task = (id: string, o: Partial<TaskStep> = {}): TaskStep => ({ id, kind: 'task', who: { kind: 'starter' }, action: `Задача ${id}`, form: [], due: null, late: 'remind', watchers: [], ...o });
const vote = (id: string, o: Partial<ApprovalStep> = {}): ApprovalStep => ({ id, kind: 'approval', who: { kind: 'user', userId: boss.id }, action: `Решение ${id}`, form: [], mode: 'one', due: null, reject: null, watchers: [], ...o });
const note = (id: string, text = id): NotifyStep => ({ id, kind: 'notify', who: { kind: 'starter' }, text });
const fork = (yes: Step[] = [], no: Step[] = []): Branch[] => [{ id: 'yes', label: 'Подтверждено', rule: null, steps: yes }, { id: 'no', label: 'Отказ', rule: null, steps: no }];
const answer = async (requestId: string, yes: boolean) => {
  const [x] = await t.sql<{ id: string }[]>`select id from tasks where request_id = ${requestId} and status = 'open' and kind = 'approval'`;
  await ok(boss.post(`/tasks/${x.id}/decide`, { ok: yes, comment: yes ? '' : 'Дорого', data: {} }));
};
const world = async (def: Partial<ProcessDef>, row?: RunWorld['row']): Promise<RunWorld> => {
  const full = { ...emptyDef(), ...def };
  const w = await loadWorld(t.sql, (await loadUser(t.sql, t.admin.id))!.access);
  return { def: full, values: processValues(full, w), env: exprEnv, show: (_f: FieldDef | undefined, v: Json | undefined) => String(v ?? ''), row };
};

test('пробный запуск «Проката»: цена берётся из велосипеда, правка строки видна дальше, закрытое спрашивают', async () => {
  const bikes = await makeBase(t, { Велосипед: { type: 'text' }, Цена: { type: 'money', currency: 'USD' }, Залог: { type: 'number' }, Состояние: { type: 'text' } });
  const row: RowData = { [bikes.f.Велосипед]: 'Горный', [bikes.f.Цена]: 1500, [bikes.f.Залог]: 100, [bikes.f.Состояние]: 'Свободен' };
  const def: Partial<ProcessDef> = {
    form: [{ id: 'bike', name: 'Велосипед', type: 'link', linkBaseId: bikes.id, required: true }, { id: 'days', name: 'Дней', type: 'number', required: true }],
    steps: [
      { id: 'sum', kind: 'calc', field: { id: 'total', name: 'Сумма', type: 'money', currency: 'USD' }, expr: `{data.bike.${bikes.f.Цена}} * {data.days} + {data.bike.${bikes.f.Залог}}` },
      { id: 'give', kind: 'record', op: 'update', baseId: bikes.id, target: 'ref:data.bike', filter: everything, set: [{ fieldId: bikes.f.Состояние, value: { value: 'В прокате' } }, { fieldId: bikes.f.Залог, op: 'sub', value: { value: 40 } }] },
      note('say', `{{data.bike.${bikes.f.Состояние}}}, {{data.bike.${bikes.f.Залог}}}`),
    ],
  };
  const price = `data.bike.${bikes.f.Цена}`;
  const walk = (w: RunWorld, values: RowData) => { let s = advance(startRun(w), w, { values }); while (s.current) { assert.ok(isAuto(w, def.steps!.find((x) => x.id === s.current)!, s.values), s.current); s = advance(s, w); } return s; };

  const w = await world(def, (base, id) => (base === bikes.id && id === 'bike-1' ? row : null));
  assert.ok(!asks(w, 'start', startRun(w).values).some((f) => f.id === price), 'строку не выбрали: её поля пусты, как в настоящей заявке');
  assert.ok(!asks(w, 'start', { 'data.bike': ['bike-1'] }).some((f) => f.id === price), 'выбрали: спрашивать нечего');
  assert.deepEqual(fromRows(w, { 'data.bike': ['bike-1'] }).map((v) => v.ref).sort(), [price, `data.bike.${bikes.f.Залог}`, `data.bike.${bikes.f.Состояние}`].sort());
  assert.deepEqual(fromRows(w, { 'data.bike': null }), [], 'не выбрали: показывать рядом с формой нечего');
  const done = walk(w, { 'data.bike': ['bike-1'], 'data.days': 3 });
  assert.equal(done.values['data.total'], 14_500, '15 × 3 + 100');
  assert.match(done.log.at(-1)!.note!, /В прокате, 60/);
  assert.deepEqual([row[bikes.f.Состояние], row[bikes.f.Залог]], ['Свободен', 100], 'сама строка не тронута');

  // Поля, которого человек не видит, в ответе нет: это не «пусто», и его спрашивают.
  const { [bikes.f.Цена]: _, ...rest } = row;
  const part = await world(def, () => rest);
  assert.ok(asks(part, 'start', { 'data.bike': ['bike-1'] }).some((f) => f.id === price));
  const shut = await world(def, () => null);
  assert.ok(asks(shut, 'start', { 'data.bike': ['x'] }).some((f) => f.id === price), 'строка не открывается: всё как раньше');
  // Конструктор без строк (старый вызов) ведёт себя по-прежнему.
  assert.ok(!asks(await world({ ...def, start: { kind: 'row', baseId: bikes.id, on: 'create', filter: everything } }), 'start').some((f) => f.id === START_ROW));
  const byRow = await world({ start: { kind: 'row', baseId: bikes.id, on: 'create', filter: everything }, steps: [note('n', `{{row.${bikes.f.Велосипед}}}`)] }, () => row);
  assert.deepEqual(asks(byRow, 'start').map((f) => f.id), [START_ROW, `row.${bikes.f.Велосипед}`]);
  assert.match(advance(startRun(byRow), byRow, { values: { [START_ROW]: ['bike-1'] } }).values[`row.${bikes.f.Велосипед}`] as string, /Горный/);
});

test('пробный запуск отказа: своя ветка, конец отказом и «Продолжить дальше»', async () => {
  const steps = (o: Partial<ApprovalStep> = {}): Step[] => [vote('ok', { branches: fork([note('good')], [task('call')]), ...o }), { id: 'if', kind: 'condition', question: '?', branches: [{ id: 'a', label: 'Отказали', rule: { match: 'all', items: [{ id: 'c', field: 'step.ok.decision', op: 'eq', value: 'reject' }] }, steps: [note('refused', '{{step.call.@by}}')] }, { id: 'b', label: 'Нет', rule: null, steps: [note('fine')] }] }];
  const w = await world({ steps: steps() });
  let s = advance(startRun(w), w, { reject: true });
  assert.equal(s.current, 'call');
  assert.deepEqual(asks(w, 'call').map((f) => f.id), ['step.call.@by'], 'кто выполнил, пробный запуск знать не может');
  s = advance(s, w);
  assert.deepEqual([s.current, s.failed, s.result, s.visited.includes('closed-no'), s.visited.includes('finish')], [null, true, 'Заявка закрыта после отказа', true, false]);

  const on = await world({ steps: steps({ afterReject: 'next' }) });
  s = advance(startRun(on), on, { reject: true });
  while (s.current) s = advance(s, on, s.current === 'call' ? { values: { 'step.call.@by': boss.id } } : {});
  assert.deepEqual([s.failed, s.log.map((l) => l.id)], [undefined, ['ok', 'call', 'if', 'refused']]);
  // Исполнитель, которого дальше только ставят на шаг, ни на что в пробном запуске не влияет.
  const quiet = await world({ steps: [task('look'), task('fix', { who: { kind: 'ref', ref: 'step.look.@by' } })] });
  assert.deepEqual(asks(quiet, 'look'), []);
});

test('ИИ-агент: короткая запись, прогон отказа и строка только с правом на базы', async () => {
  const goods = await makeBase(t, { Товар: { type: 'text' }, Цена: { type: 'money', currency: 'USD' } });
  const lamp = await goods.add({ Товар: 'Лампа', Цена: '15' });
  const [{ name }] = await t.sql<{ name: string }[]>`select name from bases where id = ${goods.id}`;
  const def = {
    form: [{ id: 'item', name: 'Товар', type: 'link', linkBaseId: name }],
    steps: [
      { id: 'osmotr', kind: 'task', who: 'Руководитель команды', action: 'осматривает' },
      { id: 'reshenie', kind: 'approval', who: 'lead', action: 'решает', branches: [{ label: 'Подтверждено', steps: [] }, { label: 'Отказ', steps: [{ id: 'skazat', kind: 'notify', who: 'starter', text: 'Цена {{data.Товар.Цена}}' }] }] },
      { id: 'remont', kind: 'task', who: { kind: 'ref', ref: 'step.osmotr.@by', otherwise: 'Руководитель команды' }, action: 'чинит' }, { id: 'eshe', kind: 'task', who: 'step:osmotr', action: 'ещё' },
    ],
  };
  const setup = await agent(t, t.admin, {});
  const made = await setup.ok('create_process', { name: 'Ремонт ламп', kind: 'Работа', new_kind: true, def });
  assert.deepEqual(made.issues, []);
  const { def: saved } = await setup.ok('get_process', { process: made.key });
  assert.deepEqual([saved.steps[2].who.ref, saved.steps[2].who.otherwise.kind, saved.steps[3].who], ['step.osmotr.@by', 'role', { kind: 'ref', ref: 'step.osmotr.@by' }]);

  const answers = { start: { values: { Товар: lamp } }, reshenie: { approve: false } };
  const blind = await setup.ok('simulate_process', { process: made.key, answers });
  assert.equal(blind.result, 'Заявка закрыта после отказа');
  assert.deepEqual(blind.not_visited, ['remont', 'eshe']);
  assert.match(JSON.stringify(blind.path), /Цена \$\s?100|Цена 100/, 'базы этому подключению не открыты: цену прогон придумал');
  assert.ok(!JSON.stringify(blind).includes('15.00'));
  const reader = await agent(t, t.admin, { scopes: { config: { '*': 'write' }, bases: { '*': 'read' } } });
  const seen = await reader.ok('simulate_process', { process: made.key, answers });
  assert.match(JSON.stringify(seen.path), /15/, 'цена взята из самой строки');
  assert.deepEqual(seen.invented, {});
  assert.match(String(await setup.ok('get_guide', { topic: 'executors' })), /step:osmotr/);
  assert.match(String(await setup.ok('get_guide', { topic: 'steps', name: 'approval' })), /afterReject/);
});

test('документ настройки переносит ветку отказа и запасного исполнителя, старый процесс читается как был', async () => {
  const role = await t.id('roles', 'junior');
  const steps: Step[] = [task('look'), vote('ok', { who: { kind: 'role', roleId: role, team: 'any' }, branches: fork([], [note('sorry', '{{step.look.@by}}, {{step.look.@at}}')]), afterReject: 'next' }), task('fix', { who: { kind: 'ref', ref: 'step.look.@by', otherwise: { kind: 'role', roleId: role, team: 'any' } } })];
  const id = await publish(t, { steps });
  const doc = await ok(t.admin.post('/config/export', {}));
  const mine = Object.values<any>(doc.parts.processes).find((p) => JSON.stringify(p.def).includes('step.look.@at'))!;
  assert.deepEqual([mine.def.steps[1].branches[1].label, mine.def.steps[1].afterReject, mine.def.steps[2].who.otherwise.roleId], ['Отказ', 'next', 'roles.junior']);
  assert.deepEqual((await ok(t.admin.post('/config/plan', { doc, publish: true }))).changes, []);
  mine.def.steps[1].afterReject = 'close';
  mine.def.steps[2].who.otherwise = { kind: 'starter' };
  const plan = await ok(t.admin.post('/config/plan', { doc, publish: true }));
  assert.match(JSON.stringify(plan.changes), /что после ветки «Отказ»/);
  await ok(t.admin.post('/config/apply', { doc, publish: true, stamp: plan.stamp }));
  const { def } = (await t.sql<{ def: ProcessDef }[]>`select v.def from processes p join process_versions v on v.process_id = p.id and v.version = p.published where p.id = ${id}`)[0];
  assert.deepEqual([(def.steps[1] as ApprovalStep).afterReject, (def.steps[2] as TaskStep).who], ['close', { kind: 'ref', ref: 'step.look.@by', otherwise: { kind: 'starter' } }]);

  // Опубликованное до этой версии: ни веток, ни новых значений в описании нет, отказ закрывает заявку как раньше.
  const old = await start(t.admin, await publish(t, { steps: [vote('ok'), note('tail')] }));
  await answer(old, false);
  assert.deepEqual((await t.sql`select status, result from requests where id = ${old}`)[0], { status: 'failed', result: 'Отказано' });
});

test('комиссия и отказ: правило предупреждает, готовое условие платит только за согласованное', async () => {
  const form = [{ id: 'sum', name: 'Сумма', type: 'money' as const, currency: 'USD' }];
  const client = { id: 'yes', name: 'Согласны', type: 'bool' as const };
  const deal = await publish(t, { form, steps: [vote('ok', { branches: fork(), afterReject: 'next' }), task('do', { who: { kind: 'starter' } })] });
  const strict = await publish(t, { form, steps: [vote('ok', { branches: fork() }), task('do')] });
  const repair = await publish(t, { form, steps: [task('ask', { who: { kind: 'external', label: 'Клиент' }, form: [client] }), { id: 'if', kind: 'condition', question: '?', branches: [{ id: 'a', label: 'Да', rule: { match: 'all', items: [{ id: 'c', field: 'data.yes', op: 'eq', value: true }] }, steps: [task('fix')] }, { id: 'b', label: 'Нет', rule: null, steps: [] }] }] });
  const plain = await publish(t, { form, steps: [task('do')] });
  const options = await ok<RuleOptions>(t.admin.get('/motivation/options'));
  const risk = (id: string) => paidRefusals({ processes: [id], kinds: [], filter: everything }, options).map((r) => r.kind);
  assert.deepEqual([risk(deal), risk(strict), risk(repair), risk(plain)], [['decision'], [], ['answer'], []]);

  const def = { ...emptyCommission(), processes: [deal, repair, plain], who: 'starter' as const, how: 'fixed' as const, rate: 5 };
  const { id } = await ok<{ id: string }>(t.admin.post('/motivation/rules', { name: 'За сделку', def }));
  const rule = async () => (await ok<RuleRow[]>(t.admin.get('/motivation/rules'))).find((r) => r.id === id)!;
  assert.match((await rule()).warn!, /На шаге «Решение ok» отказали, а заявка процесса «.+» всё равно может закрыться успешно\. Правило заплатит и за неё/);
  let { filter } = def;
  for (const r of paidRefusals(def, options)) filter = minding(filter, r);
  assert.deepEqual(paidRefusals({ ...def, filter }, options), []);
  await ok(t.admin.patch(`/motivation/rules/${id}`, { name: 'За сделку', def: { ...def, filter } }));
  assert.equal((await rule()).warn, null);
  assert.match((await rule()).text, /если .*решение.* не равно «Отказ»/i);
  await ok(t.admin.post(`/motivation/rules/${id}/on`));

  const finish = async (requestId: string, data: object = {}) => {
    const [x] = await t.sql<{ id: string; token: string | null }[]>`select id, token from tasks where request_id = ${requestId} and status = 'open'`;
    if (!x) return;
    if (!x.token) await ok(t.admin.post(`/tasks/${x.id}/complete`, { data }));
    else await ok((async () => { const r = await t.app.inject({ method: 'POST', url: `/api/x/${x.token}`, headers: { 'x-crm': '1' }, payload: { data } }); return { status: r.statusCode, body: r.json() }; })());
  };
  const run = async (processId: string, steps: (id: string) => Promise<void>) => {
    const requestId = await start(t.admin, processId, { data: { sum: '100' } });
    await steps(requestId);
    await t.settle();
    const [{ status, paid }] = await t.sql<{ status: string; paid: number }[]>`select r.status, (select count(*) from commissions c where c.request_id = r.id) as paid from requests r where r.id = ${requestId}`;
    return [status, paid];
  };
  assert.deepEqual(await run(deal, async (x) => { await answer(x, true); await finish(x); }), ['done', 1]);
  assert.deepEqual(await run(deal, async (x) => { await answer(x, false); await finish(x); }), ['done', 0], 'отказали: не платим');
  assert.deepEqual(await run(plain, (x) => finish(x)), ['done', 1], 'процесс без решений условие не задело');
  assert.deepEqual(await run(repair, async (x) => { await finish(x, { yes: true }); await finish(x); }), ['done', 1]);
  assert.deepEqual(await run(repair, (x) => finish(x, { yes: false })), ['done', 0], 'клиент ответил «Нет»');
});

test('отказ по ветке видят кабинет, веб-хуки и отчёты, а подписать им ведомость или уровень нельзя', async () => {
  await t.sql`insert into webhooks (name, url, events, secret, created_by) select 'Проверка', 'https://example.com', array['request.finished'], (select value from secrets limit 1), ${t.admin.id} where exists (select 1 from secrets)`.catch(() => null);
  const p = await publish(t, { steps: [vote('ok', { branches: fork([], [note('sorry')]) })] });
  const r = await start(t.admin, p);
  await answer(r, false);
  const [row] = await t.sql<RequestRow[]>`select r.*, 'Процесс' as process_name, null as owner from requests r where id = ${r}`;
  const [{ def }] = await t.sql<{ def: ProcessDef }[]>`select def from process_versions where process_id = ${p}`;
  const portal = { ...newPortalProcess(p), reason: true };
  assert.deepEqual([row.status, stateOf(row, portal, def, null).tone, await reasonOf(t.sql, row, portal)], ['failed', 'closed', 'Дорого']);
  // Причину читают сотрудники. Клиенту она видна, только если это разрешил администратор, а в отчёте все отказы стоят одной строкой.
  assert.deepEqual([row.result, (await view(t, r)).result], ['Отказано', 'Отказано: Дорого']);
  const quiet = { ...portal, reason: false, stateWords: 'steps' as const };
  assert.deepEqual([stateOf(row, quiet, def, null).state, await reasonOf(t.sql, row, quiet)], ['Отказано', null]);

  const line = (await ok(t.admin.post('/motivation/lines', { name: 'Мастера' }))).id;
  const grade = (await ok(t.admin.post('/motivation/grades', { lineId: line, name: 'Мастер' }))).id;
  const raise: Step = { id: 'raise', kind: 'action', action: 'grade.set', inputs: { userId: { value: boss.id }, gradeId: { value: grade } } } as Step;
  const up = await start(t.admin, await publish(t, { steps: [task('first'), vote('ok', { branches: fork(), afterReject: 'next' }), raise] }));
  const [first] = await t.sql<{ id: string }[]>`select id from tasks where request_id = ${up}`;
  await ok(t.admin.post(`/tasks/${first.id}/complete`, { data: {} }));
  await answer(up, false);
  const [stuck] = await t.sql<{ status: string; error: string }[]>`select status, error from requests where id = ${up}`;
  assert.equal(stuck.status, 'error');
  assert.match(stuck.error, /Последнее решение в заявке это отказ/);
  assert.equal((await t.sql`select 1 from user_grades where user_id = ${boss.id}`).length, 0);
});
