// Процессы: возвраты, деньги, расписания, замена исполнителей и повторы после сбоя.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { inWords } from '@crm/shared/cast';
import type { ApprovalStep, Executor, MoneyStep, ProcessDef, Step, TaskStep } from '@crm/shared/process';
import { calc } from '@crm/shared/expr';
import { checkDef } from '@crm/shared/publish';
import { exprEnv, ratesChanged } from '../src/core/rates.ts';
import { loadUser } from '../src/core/access.ts';
import { companyZone } from '../src/core/lang.ts';
import { cleanBases } from '../src/modules/bases/trash.ts';
import { loadWorld } from '../src/modules/processes/world.ts';
import { zoned } from '../src/modules/engine/time.ts';
import { testApp, type TestApp, draft, each, makeBase, ok, publish, start, turn, view, when } from './bricks-kit.ts';

let t: TestApp;
before(async () => {
  t = await testApp();
  await ok(t.admin.put('/finance/main', { currency: 'USD' }));
});
after(() => t?.close());

const me: Executor = { kind: 'starter' };
const task = (id: string, o: Partial<TaskStep> = {}): TaskStep => ({ id, kind: 'task', who: me, action: id, form: [], due: null, late: 'remind', watchers: [], ...o });
const approval = (id: string, o: Partial<ApprovalStep> = {}): ApprovalStep => ({ id, kind: 'approval', who: me, action: id, form: [], mode: 'one', due: null, reject: null, watchers: [], ...o });
const back = (id: string, target: string): Step => ({ id, kind: 'goto', target });
const cond = (id: string, rule: ReturnType<typeof when>, yes: Step[], no: Step[] = []): Step => ({ id, kind: 'condition', question: id, branches: [{ id: `${id}_y`, label: 'Да', rule, steps: yes }, { id: `${id}_n`, label: 'Нет', rule: null, steps: no }] });
const par = (id: string, join: 'all' | 'first', ...lists: Step[][]): Step => ({ id, kind: 'parallel', join, branches: lists.map((steps, i) => ({ id: `${id}_${i}`, label: `Ветка ${i}`, rule: null, steps })) });
const count = (id: string, expr: string): Step => ({ id, kind: 'calc', field: { id: `f_${id}`, name: `Итог ${id}`, type: 'number' }, expr });
const numbers = (...ids: string[]) => ids.map((id) => ({ id, name: `Поле ${id}`, type: 'number' as const }));
const answer = async (requestId: string, step: string, data = {}, agree?: boolean) => {
  const { now } = await view(t, requestId);
  const at = now.find((x) => x.stepId === step);
  assert.ok(at?.taskId, `нет задачи ${step}: ${JSON.stringify(now)}`);
  return ok(agree === undefined ? t.admin.post(`/tasks/${at.taskId}/complete`, { data }) : t.admin.post(`/tasks/${at.taskId}/decide`, { ok: agree, comment: agree ? '' : 'нет', data }));
};
const state = async (requestId: string) => { const r = await view(t, requestId); return `${r.status} [${r.now.map((x) => x.stepId).sort().join()}]`; };

test('вернуть заявку внутрь «Для каждой строки» нельзя: ни отказом, ни шагом «Вернуть»', async () => {
  const b = await makeBase(t, { Имя: { type: 'text' } });
  const loop = () => each({ id: 'loop', baseId: b.id, steps: [count('in', '1')] });
  assert.match(await (await draft(t, { steps: [loop(), approval('ok', { reject: 'in' })] })).issues(), /ok: Вернуть на шаг внутри «Для каждой строки» нельзя/);
  assert.match(await (await draft(t, { steps: [loop(), task('a', { form: numbers('x') }), cond('c', when('data.x', 'eq', 1), [back('g', 'in')]), task('z')] })).issues(), /g: Вернуть на шаг внутри «Для каждой строки» нельзя/);
  assert.equal(await (await draft(t, { steps: [task('first'), loop(), approval('ok', { reject: 'first' })] })).issues(), '');
});

test('возврат внутрь веток, между ветками и из глубины не теряет и не удваивает задачи', async () => {
  const p = await publish(t, { steps: [
    task('s'),
    par('p', 'all',
      [par('q', 'first', [task('q1')], [task('q2', { form: numbers('x') }), cond('cq', when('data.x', 'eq', 1), [back('gq', 's')]), task('q3')]), task('a2', { form: numbers('w') }), cond('ca', when('data.w', 'eq', 1), [back('ga', 'b1')])],
      [task('b1'), task('b2')]),
    task('z', { form: numbers('y') }),
    cond('cz', when('data.y', 'eq', 1), [back('gz', 'a2')]),
  ] });
  const r = await start(t.admin, p);
  await answer(r, 's');
  await answer(r, 'b1');
  assert.equal(await state(r), 'active [b2,q1,q2]');
  await answer(r, 'q2', { x: 1 });
  assert.equal(await state(r), 'active [s]');
  await answer(r, 's');
  await answer(r, 'q1');
  assert.equal(await state(r), 'active [a2,b1]', '«Первая» снимает задачи второй ветки');
  await answer(r, 'b1');
  await answer(r, 'a2', { w: 1 });
  assert.equal(await state(r), 'active [b1]', 'ветка Б началась заново одна');
  await answer(r, 'b1');
  await answer(r, 'b2');
  assert.equal(await state(r), 'active [z]');
  await answer(r, 'z', { y: 1 });
  assert.equal(await state(r), 'active [a2]');
  await answer(r, 'a2', { w: 2 });
  await answer(r, 'z', { y: 2 });
  assert.equal(await state(r), 'done []');
  assert.equal((await t.sql`select 1 from tasks where request_id = ${r} and status = 'open'`).length, 0);
});

test('постоянная сумма одинакова в любой валюте: в операции, обмене, поле строки и форме', async () => {
  const [category] = await t.sql`select id from categories where archived_at is null and kind = 'expense' limit 1`;
  await t.sql`insert into currencies (code, name, symbol, digits, position) values ('JPY', null, '¥', 0, 9) on conflict do nothing`;
  await t.sql`insert into rates (set_id, code, rate) select s.id, x.code, x.rate from rate_sets s, (values ('EUR', 1.25), ('USDT', 1), ('JPY', 0.01)) x(code, rate) where s.key = 'main'`;
  await t.sql.begin((tx) => ratesChanged(tx));
  await turn(t);
  const digits = new Map((await t.sql`select code, digits from currencies`).map((c) => [c.code, c.digits as number]));
  for (const code of ['USD', 'USDT', 'JPY']) {
    const [account] = await t.sql`insert into accounts (name, currency) values (${`Счёт ${code}`}, ${code}) returning id`;
    const p = await publish(t, { steps: [
      { id: 'm', kind: 'money', op: 'expense', categoryId: category.id, accountId: account.id, amount: { value: '10' }, who: null, comment: '' },
      { id: 'ex', kind: 'convert', amount: { value: '10' }, from: { value: code }, to: { value: 'EUR' }, rate: { kind: 'set', setId: null }, markup: 0, field: { id: 'f_ex', name: 'Стало', type: 'money', currency: 'EUR' }, rateField: null },
      task('a', { form: [{ id: 'sum', name: 'Сумма', type: 'money', currency: code, default: { value: '10' } }] as never }),
    ] });
    const r = await start(t.admin, p);
    const [op] = await t.sql`select amount from operations where request_id = ${r}`;
    assert.equal(Number(op?.amount), 10 * 10 ** digits.get(code)!, `операция ${code}: ${JSON.stringify((await view(t, r)).error)}`);
    const { data, now: [at] } = await view(t, r);
    const [{ draft: saved }] = await t.sql<{ draft: ProcessDef }[]>`select draft from processes where id = ${p}`;
    // В шаге сменили счёт: сумма снова становится записью «10», а не числом минимальных единиц прежней валюты.
    assert.deepEqual(inWords((saved.steps[0] as MoneyStep).amount, code), { value: '10' });
    assert.equal(data.f_ex, { USD: 800, USDT: 800, JPY: 8 }[code], `обмен ${code}`);
    assert.equal((await ok(t.admin.get(`/tasks/${at.taskId}`))).values.sum, 10 * 10 ** digits.get(code)!, `значение по умолчанию ${code}`);
  }
});

test('задача отдела ждёт в общей очереди: система не считает её потерянной', async () => {
  const [d] = await t.sql`insert into teams (name) values ('Отдел доставки') returning id`;
  await t.sql`insert into teams (name, parent_id) values ('Курьеры', ${d.id})`;
  const [a, b] = [await t.user({ roles: ['tester'], team: 'Курьеры' }), await t.user({ roles: ['tester'], team: 'Курьеры' })];
  const p = await publish(t, { steps: [task('a', { who: { kind: 'role', roleId: await t.id('roles', 'tester'), team: d.id } })] });
  const r = await start(t.admin, p);
  const read = async () => (await t.sql`select assignee_id, xmin::text as v from tasks where request_id = ${r}`)[0];
  assert.equal((await read()).assignee_id, null);
  // Движок трогает задачу только под блокировкой: пока её держит другая транзакция, лишняя проверка застряла бы на ней.
  let free = () => {};
  const held = t.sql.begin(async (tx) => { await tx`select 1 from requests where id = ${r} for update`; await new Promise<void>((go) => (free = go)); });
  await new Promise((go) => setTimeout(go, 100));
  const done = await Promise.race([turn(t).then(() => 'прошёл'), new Promise((go) => setTimeout(() => go('ждёт'), 3000))]);
  free();
  await held;
  assert.equal(done, 'прошёл');
  // Оба ушли из роли: теперь она правда потеряна и достаётся руководителю или администратору.
  await t.sql`delete from user_roles where user_id = any(${[a.id, b.id]})`;
  await turn(t);
  assert.ok((await read()).assignee_id);
});

test('смена пояса компании переносит расписания и «сегодня» в формулах', async () => {
  const { workdays } = await ok(t.admin.get('/settings'));
  const p = await publish(t, { start: { kind: 'schedule', every: 'day', day: 1, time: '09:00' } as ProcessDef['start'], steps: [count('n', '1')] });
  const b = await makeBase(t, { Имя: { type: 'text' } });
  const made = await ok(t.admin.post(`/bases/${b.id}/fields`, { name: 'Сегодня', type: 'formula', expr: 'сегодня()', resultType: 'date' }));
  const dated = await b.add({ Имя: 'а' });
  const at = async () => (await t.sql`select fire_at from timers where process_id = ${p} and kind = 'schedule' and done_at is null`)[0].fire_at as Date;
  for (const timezone of ['Pacific/Kiritimati', 'Pacific/Pago_Pago', 'Europe/London']) {
    await ok(t.admin.put('/settings', { workdays: { ...workdays, timezone } }));
    await turn(t);
    assert.equal(zoned(await at(), timezone).minutes, 9 * 60, timezone);
    assert.equal(companyZone(), timezone);
    assert.equal(calc('сегодня()', () => null, undefined, exprEnv), zoned(new Date(), timezone).date, timezone);
    assert.equal((await ok(t.admin.get('/directory'))).timezone, timezone);
    await cleanBases(t.sql);
    assert.equal(calc(`дней(сегодня(); "${zoned(new Date(), timezone).date}")`, () => null, undefined, exprEnv), 0);
    assert.equal((await t.sql`select data from rows where id = ${dated}`)[0].data[made.id], zoned(new Date(), timezone).date, `строка с «сегодня», ${timezone}`);
  }
  const now = new Date('2026-03-01T23:30:00Z');
  assert.equal(calc('дней({a}; сегодня())', () => '2026-03-01T20:00:00.000Z', now, { timezone: 'Asia/Tokyo' }), 0, 'в Токио обе даты уже 2 марта');
});


test('значение из соседней ветки: публикация предупреждает, а после веток и в своей ветке молчит', async () => {
  const lanes = (...after: Step[]) => ({ steps: [par('p', 'all', [task('a', { form: numbers('x') }), count('own', '{data.x} + 1')], [count('near', '{data.x} + 1')]), ...after] });
  const { id } = await draft(t, lanes(count('later', '{data.x} + 1')));
  const [{ draft: def }] = await t.sql<{ draft: ProcessDef }[]>`select draft from processes where id = ${id}`;
  const { issues } = checkDef(def, await loadWorld(t.sql, (await loadUser(t.sql, t.admin.id))!.access, id));
  assert.deepEqual(issues.map((x) => [x.stepId, x.warn]), [['near', true]]);
  assert.equal((await t.admin.post(`/processes/${id}/publish`, { rev: 1 })).status, 200, 'предупреждение не мешает публикации');
});
