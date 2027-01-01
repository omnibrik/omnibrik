// Шаг «Код»: песочница не даёт навредить серверу, а результат проверяется как чужой ввод.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { addDays } from '@crm/shared/report';
import { ourToday } from '@crm/shared/zone';
import type { FieldDef } from '@crm/shared/fields';
import { emptyDef, type CodeStep, type Operand, type ProcessDef, type TaskStep } from '@crm/shared/process';
import type { RequestDetail, TaskCard } from '@crm/shared/runtime';
// Стенд первым: вместе с ним загружаются все модули в нужном порядке.
import { testApp, type Client, type TestApp } from './helpers.ts';
import { codeIdle } from '../src/modules/engine/code/step.ts';
import { runCode } from '../src/modules/engine/code/sandbox.ts';

let t: TestApp;
let kind: string;
before(async () => {
  t = await testApp();
  kind = await t.id('process_kinds', 'services');
});
after(() => t.close());

const f = (id: string, name: string, type: FieldDef['type'], more: Partial<FieldDef> = {}): FieldDef => ({ id, name, type, ...more });
const code = (text: string, inputs: Record<string, Operand> = {}, outputs: FieldDef[] = [f('out', 'Итог', 'text')], id = 'calc'): CodeStep => ({
  kind: 'code', id, inputs: Object.entries(inputs).map(([name, value]) => ({ name, value })), code: text, outputs: outputs.map((field) => ({ key: field.id, field })),
});
const task = (o: Partial<TaskStep> & { id: string }): TaskStep => ({ kind: 'task', who: { kind: 'starter' }, action: 'делает работу', form: [], due: null, late: 'remind', watchers: [], ...o });
const ok = async (r: Promise<{ status: number; body: any }>) => {
  const x = await r;
  assert.equal(x.status, 200, JSON.stringify(x.body));
  return x.body;
};
let n = 0;
async function publish(def: Partial<ProcessDef>, u = t.admin): Promise<string> {
  const { id } = await ok(u.post('/processes', { kindId: kind, name: `Код ${++n}`, def: { ...emptyDef(), ...def } }));
  await ok(u.post(`/processes/${id}/publish`, { rev: 1 }));
  return id;
}
const start = async (processId: string, data: object = {}, u = t.admin): Promise<string> => (await ok(u.post(`/processes/${processId}/start`, { data }))).requestId;
const request = async (id: string, u = t.admin): Promise<RequestDetail> => (await u.get<RequestDetail>(`/requests/${id}`)).body;
/** Код выполняется в стороне от очереди событий, поэтому ждём и его. */
async function settle(): Promise<void> {
  for (let i = 0; i < 4; i++) {
    await t.settle();
    await codeIdle();
  }
}

test('код получает понятные значения и пишет в поля нужного типа, лишнее отбрасывается', async () => {
  const p = await publish({
    form: [
      f('sum', 'Сумма', 'money', { currency: 'USDT' }), f('level', 'Уровень', 'list', { options: [{ id: 'o1', label: 'Важный' }] }), f('day', 'День', 'date'),
      f('tags', 'Метки', 'multi', { options: [{ id: 'a', label: 'Первая' }, { id: 'b', label: 'Вторая' }] }),
    ],
    steps: [code(`console.log('вход', input);
return { fee: input.sum * 0.1, rating: input.level === 'Важный' ? 5 : 1, next: new Date(input.day + 'T00:00:00Z'), tag: input.tags[1], level2: 'важный', лишнее: 1, sum: 9 };`,
    { sum: { ref: 'data.sum' }, level: { ref: 'data.level' }, day: { ref: 'data.day' }, tags: { ref: 'data.tags' } },
    [f('fee', 'Комиссия', 'money', { currency: 'USDT' }), f('rating', 'Рейтинг', 'number'), f('next', 'Дальше', 'date'), f('tag', 'Метка', 'text'), f('level2', 'Уровень 2', 'list', { options: [{ id: 'z', label: 'Важный' }] })]),
    task({ id: 'last' })],
  });
  const id = await start(p, { sum: '1 500,50', level: 'o1', day: '2026-01-31', tags: ['a', 'b'] });
  await settle();
  const r = await request(id);
  assert.equal(r.status, 'active', r.error ?? '');
  assert.deepEqual([r.data.fee, r.data.rating, r.data.next, r.data.tag, r.data.level2], [150_050_000, 5, '2026-01-31', 'Вторая', 'z']);
  assert.equal(r.data.sum, 1_500_500_000, 'код не может записать поле, которого нет в его выходах');
  const [log] = await t.sql`select data from request_log where request_id = ${id} and kind = 'code'`;
  assert.ok(log.data.now && Number.isInteger(log.data.seed), 'время и случайность записаны');
  const [timer] = await t.sql`select payload from timers where request_id = ${id} and kind = 'code'`;
  assert.deepEqual(timer.payload, {}, 'значения заявки в задании не остаются');
  // Вывод виден тому, кто может менять процесс, и не виден остальным.
  assert.match(r.log.find((l) => l.output)!.output![0], /вход .*1500\.5/);
  const lead = await t.user({ roles: ['lead'], team: 'Команда 1' });
  await t.sql`update requests set team_id = (select id from teams where name = 'Команда 1'), starter_id = ${lead.id} where id = ${id}`;
  const seen = await request(id, lead);
  assert.equal(seen.id, id);
  assert.ok(!seen.log.some((l) => l.output));
});

const EVIL: [string, string, RegExp][] = [
  ['вечный цикл', 'let i = 0;\nfor (;;) i++;', /дольше секунды/],
  ['вечный цикл внутри регулярного выражения', 'return { out: /^(a+)+$/.test("a".repeat(60) + "!") }', /дольше секунды/],
  ['память', 'const a = [];\nfor (;;) a.push({ a: [1, 2, 3] });', /памяти|дольше секунды/],
  ['рекурсия', 'function f() { return f() + 1; }\nreturn { out: f() };', /строка \d.*сама себя/],
  ['огромный результат', 'return { out: "я".repeat(300000) };', /больше 256 КБ/],
  ['глубокая вложенность', 'let d = [];\nfor (let i = 0; i < 900; i++) d = [d];\nreturn { out: d };', /список или объект|сама себя/],
  ['constructor.constructor', 'return { out: constructor.constructor("return process.env.PATH")() };', /process/],
  ['process', 'return { out: process.pid };', /строка 1: имя «process» нигде не задано/],
  ['require', 'return { out: require("node:fs").readFileSync("/etc/passwd") };', /require/],
  ['import()', 'return import("node:fs");', /import здесь не работают/],
  ['сеть', 'return { out: fetch("http://localhost") };', /fetch/],
  ['таймер', 'setTimeout(() => {}, 1);\nreturn {};', /setTimeout/],
  ['не объект', 'return 5;', /должен вернуть объект/],
  ['не число', 'return { out: 1 / 0 };', /«out» получилось не число/],
  ['своя ошибка автора', 'const a = 1;\nif (a) throw new Error("Сумма меньше минимальной");', /строка 2: Сумма меньше минимальной/],
];
test('опасный код останавливает только свою заявку, сервер жив и причина понятна', async () => {
  const made: [string, RegExp][] = [];
  for (const [, text, reason] of EVIL) made.push([await start(await publish({ steps: [code(text), task({ id: 'last' })] })), reason]);
  await settle();
  for (const [i, [id, reason]] of made.entries()) {
    const r = await request(id);
    assert.equal(r.status, 'error', EVIL[i][0]);
    assert.match(r.error!, reason, EVIL[i][0]);
  }
  assert.equal((await t.admin.get('/me')).status, 200);
});

test('из песочницы не видно ничего чужого, а подмена прототипов действует только внутри', async () => {
  const at = { now: Date.UTC(2026, 0, 31, 12), seed: 7 };
  const names = await runCode('return { list: Object.getOwnPropertyNames(globalThis) }', {}, at);
  for (const x of ['process', 'require', 'module', 'fetch', 'setTimeout', 'setInterval', 'WebAssembly', 'Buffer', 'XMLHttpRequest', 'postMessage']) assert.ok(!(names.value as any).list.includes(x), x);
  const first = await runCode('globalThis.secret = input.who; Object.prototype.leak = input.who; Array.prototype.map = () => "взлом"; JSON.parse = null; return { r: Math.random(), d: Date.now(), n: new Date().toISOString() }', { who: 'Клиент' }, at);
  const second = await runCode('return { secret: typeof secret, leak: typeof ({}).leak, map: [1].map((x) => x + 1), r: Math.random(), d: Date.now(), n: new Date().toISOString() }', {}, at);
  assert.equal(first.error, null);
  const [a, b] = [first.value as any, second.value as any];
  assert.deepEqual([b.secret, b.leak, b.map], ['undefined', 'undefined', [2]]);
  assert.equal((({}) as any).leak, undefined);
  // Те же время и случайность дают тот же ответ.
  assert.deepEqual([a.r, a.d, a.n], [b.r, at.now, '2026-01-31T12:00:00.000Z']);
  // Ключ __proto__ в ответе остаётся обычным ключом.
  const proto = await runCode('return JSON.parse(\'{"__proto__": {"admin": true}, "x": 1}\')', {}, at);
  assert.equal((proto.value as any).admin, undefined);
});

test('двадцать зависших заявок сразу: соседние запросы отвечают быстро, обычный код доходит до конца', async () => {
  const loop = await publish({ steps: [code('for (;;);'), task({ id: 'last' })] });
  const good = await publish({ steps: [code('return { out: "готово" };'), task({ id: 'last' })] });
  const stuck = await Promise.all(Array.from({ length: 20 }, () => start(loop)));
  const fine = await start(good);
  const work = settle();
  let slowest = 0;
  for (let i = 0; i < 40; i++) {
    const at = performance.now();
    assert.equal((await t.admin.get('/tasks')).status, 200);
    slowest = Math.max(slowest, performance.now() - at);
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.ok(slowest < 700, `самый долгий соседний запрос ${Math.round(slowest)} мс`);
  await work;
  await settle();
  for (const id of stuck) assert.equal((await request(id)).status, 'error');
  assert.deepEqual([(await request(fine)).status, (await request(fine)).data.out], ['active', 'готово']);
  // Остановленную заявку повторяют, и она снова останавливается с той же причиной, а не теряется.
  await ok(t.admin.post(`/requests/${stuck[0]}/retry`));
  await settle();
  assert.equal((await request(stuck[0])).status, 'error');
});

test('без права «code» изменённый код не публикуется, остальные шаги этого процесса править можно', async () => {
  const [maker] = await t.sql<{ id: string }[]>`insert into roles (key, name) values ('maker', 'Настройщик') returning id`;
  await t.sql`insert into grants (role_id, object, object_id, rights) values (${maker.id}, 'cap', 'processes', 'true'), (${maker.id}, 'kind', '*', '{"start": true, "watch": "all", "edit": true}')`;
  const u: Client = await t.user({ roles: ['maker'] });
  const step = code('return { out: "раз" };');
  const p = await publish({ steps: [step, task({ id: 'last' })] });
  const save = async (steps: ProcessDef['steps']) => {
    const { rev, def } = (await u.get(`/processes/${p}`)).body;
    const next = (await ok(u.put(`/processes/${p}/draft`, { rev, def: { ...def, steps } }))).rev;
    return u.post(`/processes/${p}/publish`, { rev: next });
  };
  const refused = await save([{ ...step, code: 'return { out: "два" };' }, task({ id: 'last' })]);
  assert.equal(refused.status, 422);
  assert.match(refused.body.error.fields.calc, /Код изменён.*Добавлять код в процессы/);
  assert.equal((await save([{ ...step, inputs: [{ name: 'x', value: { ref: 'req.no' } }] }, task({ id: 'last' })])).status, 422, 'другие данные для того же кода это тоже изменение');
  assert.equal((await save([step, code('return { out: 1 };', {}, [f('out2', 'Ещё', 'text')], 'more'), task({ id: 'last' })])).status, 422, 'новый код');
  await ok(save([{ ...step, title: 'Считает итог' }, task({ id: 'last', action: 'проверяет итог' })]));
  assert.equal((await u.post('/processes/code-test', { step, input: {} })).status, 403);

  // С правом всё это можно, а в журнале остаётся разница.
  await t.sql`insert into grants (role_id, object, object_id, rights) values (${maker.id}, 'cap', 'code', 'true')`;
  await ok(save([{ ...step, code: 'const x = 2;\nreturn { out: x };' }, task({ id: 'last' })]));
  const [row] = await t.sql`select user_id, data from audit_log where action = 'change_code' and entity_id = ${p} order by id desc limit 1`;
  assert.equal(row.user_id, u.id);
  assert.equal(row.data.diff, '- return { out: "раз" };\n+ const x = 2;\n+ return { out: x };');
  const wrong = await save([{ ...step, code: 'const x = {\nreturn x;' }, task({ id: 'last' })]);
  assert.equal(wrong.status, 422, 'код с ошибкой записи не публикуется');
  assert.match(wrong.body.error.fields.calc, /строка 2/);
  const tried = await ok(u.post('/processes/code-test', { step: { ...step, inputs: [{ name: 'a', value: { ref: 'data.x' } }], code: 'console.log(input.a);\nreturn { out: input.a * 2 };' }, input: { a: 21, чужое: 1 } }));
  assert.deepEqual([tried.value, tried.log, tried.error], [{ out: 42 }, ['21'], null]);
});

test('срок из поля: прошедшая дата сразу даёт просрочку и напоминание, будущая ждёт, пустая остаётся без срока', async () => {
  const u = await t.user({ roles: ['lead'], team: 'Команда 2' });
  const p = await publish({ form: [f('until', 'Срок', 'date')], steps: [task({ id: 'do', due: { ref: 'data.until' } })] });
  const card = async (data: object): Promise<TaskCard> => {
    const id = await start(p, data, u);
    return (await u.get<TaskCard[]>('/tasks')).body.find((x) => x.requestId === id)!;
  };
  const day = (shift: number) => addDays(ourToday(), shift);
  const [past, future, none] = [await card({ until: day(-3) }), await card({ until: day(3) }), await card({})];
  assert.deepEqual([past.late, future.late, none.dueAt], [true, false, null]);
  assert.ok(Date.parse(future.dueAt!) > Date.now() + 2 * 86_400_000);
  await t.settle();
  const notes = await t.sql`select link from notifications where user_id = ${u.id} and kind = 'late'`;
  assert.deepEqual(notes.map((x) => x.link), [`/tasks/${past.id}`]);
  // Наступил срок и у второй.
  await t.sql`update tasks set due_at = now() - interval '1 second' where id = ${future.id}`;
  await t.settle();
  assert.equal((await t.sql`select 1 from notifications where user_id = ${u.id} and kind = 'late'`).length, 2);
  // Готовое «Поручение» напоминает само.
  const [{ published, def }] = await t.sql`select p.published, v.def from processes p join process_versions v on v.process_id = p.id and v.version = p.published where p.key = 'assignment'`;
  assert.ok(published);
  assert.deepEqual(def.steps[0].due, { ref: 'data.as_until' });
  const text = await t.admin.post('/processes', { kindId: kind, name: 'Срок из текста', def: { ...emptyDef(), form: [f('x', 'Текст', 'text')], steps: [task({ id: 'do', due: { ref: 'data.x' } })] } });
  assert.match((await t.admin.post(`/processes/${text.body.id}/publish`, { rev: 1 })).body.error.fields.do, /Срок можно взять только из поля с датой/);
});
