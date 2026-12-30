// Связки: карточка базы двигает заявку, даже если заявка началась не с неё. Срок ожидания, несколько строк, удаление и одновременные правки.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { Plan } from '@crm/shared/config/doc';
import type { ProcessDef, Step, WaitStep } from '@crm/shared/process';
import { everything } from '@crm/shared/fields';
import { draft, edit, makeBase, ok, publish, start, testApp, turn, until, view, when, type TestApp } from './bricks-kit.ts';

let t: TestApp;
before(async () => {
  t = await testApp();
});
after(() => t.close());

/** База с карточками на доске. s: варианты статуса, их номера выдаёт сервер. */
async function cardsBase() {
  const base = await makeBase(t, { Имя: { type: 'text' }, Статус: { type: 'list', options: [{ id: 'a', label: 'Новый' }, { id: 'b', label: 'В работе' }, { id: 'c', label: 'Готов' }] } });
  const [f] = await t.sql<{ config: { options: { id: string }[] } }[]>`select config from fields where id = ${base.f.Статус}`;
  const [fresh, work, ready] = f.config.options.map((o) => o.id);
  return { ...base, s: { fresh, work, ready }, is: (status: string) => when(base.f.Статус, 'eq', status), move: (rowId: string, status: string) => ok(edit(t, rowId, { [base.f.Статус]: status })) };
}
const wait = (o: Partial<WaitStep>): WaitStep => ({ id: 'w', kind: 'wait', mode: 'change', due: { n: 1, unit: 'day' }, until: null, filter: everything, ...o });
const end = (id: string, label: string): Step => ({ id, kind: 'end', label, outcome: 'ok' });
const create = (base: string, set: Record<string, unknown>): Step => ({ id: 'c', kind: 'record', op: 'create', baseId: base, target: 'source', filter: everything, set: Object.entries(set).map(([fieldId, value]) => ({ fieldId, value: { value: value as never } })) });
const made = async (id: string): Promise<string> => (await t.sql<{ id: string }[]>`select steps -> 'c' ->> 'rowId' as id from requests where id = ${id}`)[0].id;
const result = async (id: string) => { const r = await view(t, id); return r.status === 'active' ? r.now.map((n) => n.text).join() : `${r.status}: ${r.result}`; };
const late = (id: string) => t.sql`update timers set fire_at = now() - interval '1 second' where request_id = ${id} and done_at is null and isfinite(fire_at)`;

test('карточка, которую создала сама заявка, ведёт её дальше: на каждом столбце доски свой шаг', async () => {
  const orders = await cardsBase();
  const id = await publish(t, {
    steps: [create(orders.id, { [orders.f.Имя]: 'Заказ', [orders.f.Статус]: orders.s.fresh }), wait({ baseId: orders.id, target: 'step:c', filter: orders.is(orders.s.work) }), wait({ id: 'w2', baseId: orders.id, target: 'step:c', filter: orders.is(orders.s.ready) }), end('e', 'Отдан')],
  });
  const [one, two] = [await start(t.admin, id), await start(t.admin, id)];
  await turn(t);
  const card = await made(one);
  const { now } = await view(t, one);
  assert.deepEqual(now[0].row, { id: card, baseId: orders.id, title: 'Заказ' }, 'в заявке видно, какой строки она ждёт');
  await ok(edit(t, card, { [orders.f.Имя]: 'Заказ срочный' }));
  await turn(t);
  assert.equal((await view(t, one)).now[0].stepId, 'w', 'другая правка заявку не двигает');
  await orders.move(card, orders.s.work);
  await turn(t);
  assert.equal((await view(t, one)).now[0].stepId, 'w2');
  await orders.move(card, orders.s.ready);
  await turn(t);
  assert.equal(await result(one), 'done: Отдан');
  assert.equal((await view(t, two)).now[0].stepId, 'w', 'соседняя заявка ждёт свою карточку');
  // Два движения подряд, пока сервер занят: событие помнит, какой строка была, и ни один шаг не застревает.
  const other = await made(two);
  await orders.move(other, orders.s.work);
  await orders.move(other, orders.s.ready);
  await turn(t);
  assert.equal(await result(two), 'done: Отдан');
});

test('срок: не дождались, и заявка идёт по своей ветке или просто дальше; изменение в последнюю секунду не теряется', async () => {
  const orders = await cardsBase();
  const ready = orders.is(orders.s.ready);
  const rule = wait({ baseId: orders.id, target: 'step:c', filter: ready, within: { n: 3, unit: 'day' } });
  const split = await publish(t, { steps: [create(orders.id, { [orders.f.Статус]: orders.s.fresh }), { ...rule, branches: [{ id: 'yes', label: 'Дождались', rule: null, steps: [end('y', 'Готов')] }, { id: 'no', label: 'Не дождались', rule: null, steps: [end('n', 'Просрочен')] }] }] });
  const plain = await publish(t, {
    steps: [create(orders.id, { [orders.f.Статус]: orders.s.fresh }), rule, { id: 'q', kind: 'condition', question: 'Дождались?', branches: [{ id: 'a', label: 'Да', rule: when('step.w.came', 'eq', true), steps: [end('y', 'Успели')] }, { id: 'b', label: 'Нет', rule: null, steps: [end('n', 'Не успели')] }] }],
  });
  const [a, b, c, d] = [await start(t.admin, split), await start(t.admin, split), await start(t.admin, plain), await start(t.admin, plain)];
  await turn(t);
  assert.match(await result(a), /Ждёт изменения строки до /);
  await late(a);
  await late(c);
  // Срок и изменение пришли вместе: строка уже готова, и это важнее часов.
  await orders.move(await made(b), orders.s.ready);
  await late(b);
  await orders.move(await made(d), orders.s.ready);
  await turn(t);
  assert.deepEqual([await result(a), await result(b), await result(c), await result(d)], ['done: Просрочен', 'done: Готов', 'done: Не успели', 'done: Успели']);
  // Запоздалая правка закрытую заявку не трогает.
  await orders.move(await made(a), orders.s.ready);
  await turn(t);
  assert.equal(await result(a), 'done: Просрочен');
  assert.equal((await t.sql`select 1 from timers where kind = 'change' and done_at is null and request_id = any(${[a, b, c, d]})`).length, 0, 'после заявки таймеров не остаётся');
});

test('несколько строк: из поля связи ждём всех или любую, удалённая не держит, без строк шаг говорит, что ждать нечего', async () => {
  const bikes = await cardsBase();
  const field = { id: 'bikes', name: 'Велосипеды', type: 'link' as const, linkBaseId: bikes.id };
  const def = (rows?: 'any'): Partial<ProcessDef> => ({ form: [field], steps: [wait({ baseId: bikes.id, target: 'ref:data.bikes', filter: bikes.is(bikes.s.ready), ...(rows ? { rows } : {}) }), end('e', 'Вернули')] });
  const [all, any] = [await publish(t, def()), await publish(t, def('any'))];
  const three = async () => [await bikes.add({ Статус: bikes.s.fresh }), await bikes.add({ Статус: bikes.s.fresh }), await bikes.add({ Статус: bikes.s.ready })];
  const [x, y] = [await three(), (await three()).slice(0, 2)];
  const [a, b] = [await start(t.admin, all, { data: { bikes: x } }), await start(t.admin, any, { data: { bikes: y } })];
  await turn(t);
  await bikes.move(x[0], bikes.s.ready);
  await bikes.move(y[1], bikes.s.ready);
  await turn(t);
  assert.equal(await result(b), 'done: Вернули');
  assert.match(await result(a), /Ждёт изменения строки/, 'одна ещё не готова');
  await ok(t.admin.del(`/rows/${x[1]}`));
  await turn(t);
  assert.equal(await result(a), 'done: Вернули', 'удалённая строка больше не держит');

  const lone = await bikes.add({ Статус: bikes.s.fresh });
  const c = await start(t.admin, all, { data: { bikes: [lone] } });
  await turn(t);
  await ok(t.admin.del(`/rows/${lone}`));
  await turn(t);
  assert.match((await view(t, c)).error ?? '', /Строка, за которой следит заявка, удалена/);
  await ok(t.admin.post(`/rows/${lone}/restore`));
  await ok(t.admin.post(`/requests/${c}/retry`));
  await bikes.move(lone, bikes.s.ready);
  await turn(t);
  assert.equal(await result(c), 'done: Вернули', 'строку вернули, шаг повторили');
  const d = await start(t.admin, all);
  await turn(t);
  assert.match((await view(t, d)).error ?? '', /Ждать нечего: строки базы/);
});

test('тридцать карточек двигают в ту же секунду, когда заявки встают на ожидание: не застряла ни одна, никто не прошёл дважды', async () => {
  const orders = await cardsBase();
  const cards = await Promise.all(Array.from({ length: 30 }, () => orders.add({ Статус: orders.s.fresh })));
  const id = await publish(t, { form: [{ id: 'o', name: 'Заказ', type: 'link', linkBaseId: orders.id }], steps: [wait({ baseId: orders.id, target: 'ref:data.o', filter: orders.is(orders.s.ready), within: { n: 1, unit: 'hour' } }), end('e', 'Готов')] });
  const [requests] = await Promise.all([Promise.all(cards.map((o) => start(t.admin, id, { data: { o: [o] } }))), ...cards.map((o) => orders.move(o, orders.s.ready)), turn(t), turn(t)]);
  await until(t, 'все заявки закрыты', async () => (await t.sql`select 1 from requests where id = any(${requests}) and status = 'done'`).length === 30);
  assert.equal((await t.sql`select request_id from request_log where request_id = any(${requests}) and kind = 'finish' group by 1 having count(*) > 1`).length, 0);
});

test('публикация говорит, чего не хватает, а документ настройки и пробная правка переносят ожидание целиком', async () => {
  const [orders, clients] = [await cardsBase(), await cardsBase()];
  const ready = orders.is(orders.s.ready);
  const card = create(orders.id, { [orders.f.Статус]: orders.s.fresh });
  const say = async (steps: Step[]) => (await draft(t, { steps })).issues();
  assert.match(await say([wait({ filter: ready })]), /Не выбрано, за какой строкой следить/);
  assert.match(await say([wait({ baseId: orders.id, target: 'step:gone', filter: ready })]), /удалён/);
  assert.match(await say([card, wait({ baseId: clients.id, target: 'step:c', filter: clients.is(clients.s.ready) })]), /уже с другой базой/);
  assert.match(await say([card, wait({ baseId: orders.id, target: 'step:c' })]), /Не указано, чего ждать/);
  assert.match(await say([card, wait({ baseId: orders.id, target: 'step:c', filter: ready, branches: [{ id: 'a', label: 'Дождались', rule: null, steps: [] }, { id: 'b', label: 'Не дождались', rule: null, steps: [] }] })]), /никогда не сработает/);

  const branches = [{ id: 'a', label: 'Дождались', rule: null, steps: [end('y', 'Готов')] }, { id: 'b', label: 'Не дождались', rule: null, steps: [end('n', 'Нет')] }];
  const id = await publish(t, { steps: [card, wait({ baseId: orders.id, target: 'step:c', filter: ready, rows: 'any', within: { n: 2, unit: 'workday' }, branches })] });
  const [{ key }] = await t.sql<{ key: string }[]>`select key from processes where id = ${id}`;
  const doc = await ok(t.admin.post('/config/export', {}));
  const entry = Object.values(doc.parts.processes as Record<string, { def: ProcessDef }>).find((p) => p.def.steps[1]?.kind === 'wait' && (p.def.steps[1] as WaitStep).rows === 'any')!;
  const said = entry.def.steps[1] as WaitStep;
  assert.match(said.baseId!, /^bases\./, `${key}: база записана адресом`);
  assert.deepEqual([said.target, said.within, said.branches?.map((b) => b.label)], ['step:c', { n: 2, unit: 'workday' }, ['Дождались', 'Не дождались']]);
  const plan = await ok<Plan>(t.admin.post('/config/plan', { doc }));
  assert.deepEqual([plan.changes, plan.problems], [[], []], 'повторное применение ничего не меняет');
});
