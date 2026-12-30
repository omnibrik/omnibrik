import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { everything } from '@crm/shared/fields';
import { draft, each, finished, makeBase, ok, publish, start, testApp, turn, view, when, type TestApp } from './bricks-kit.ts';
import { ChannelError, registerChannel } from '../src/core/channels.ts';
import { drain, runTicks } from '../src/core/events.ts';
import { closeEach, eachIdle } from '../src/modules/engine/each.ts';

let t: TestApp;
before(async () => {
  t = await testApp();
});
after(() => t.close());

const passed = async (requestId: string) => (await t.sql<{ n: number }[]>`select count(*) as n from row_history where request_id = ${requestId} and event = 'change'`)[0].n;

test('перезапуск посреди 500 строк: ни повторов, ни пропусков, остальные заявки не ждут', async () => {
  const b = await makeBase(t, { Имя: { type: 'text' }, Счёт: { type: 'number' }, Сумма: { type: 'number' } });
  await t.sql`insert into rows (base_id, no, data) select ${b.id}, i, jsonb_build_object(${b.f.Имя}::text, 'Строка ' || i, ${b.f.Счёт}::text, 0, ${b.f.Сумма}::text, 2) from generate_series(1, 500) i`;
  const p = await publish(t, {
    steps: [
      each({ id: 'all', baseId: b.id, sum: `step.all.${b.f.Сумма}`, steps: [
        { id: 'plus', kind: 'calc', field: { id: 'next', name: 'Дальше', type: 'number' }, expr: `{step.all.${b.f.Счёт}} + 1` },
        { id: 'save', kind: 'record', op: 'update', baseId: b.id, target: 'step:all', filter: everything, set: [{ fieldId: b.f.Счёт, value: { ref: 'data.next' } }] },
      ] }),
      { id: 'sum', kind: 'calc', field: { id: 'made', name: 'Итог', type: 'number' }, expr: '{step.all.@done} * 1000 + {step.all.@sum}' },
    ],
  });
  const quick = await publish(t, { steps: [{ id: 'end', kind: 'end', label: 'Быстро', outcome: 'ok' }] });
  const requestId = await start(t.admin, p);

  // Первая остановка: сервер закрывается сам и дожидается начатой строки.
  await runTicks(t.sql);
  await sleep(150);
  await closeEach();
  const first = await passed(requestId);
  assert.ok(first > 0 && first < 500, `остановились на ${first}`);
  const half = await view(t, requestId);
  assert.deepEqual([half.loops[0].done, half.loops[0].total, half.can.stop], [first, 500, true]);
  assert.match(half.now[0].text, new RegExp(`Обработано ${first} из 500`));

  // Вторая: связь с базой обрывается посреди работы, начатая строка откатывается.
  await drain(t.sql);
  await runTicks(t.sql);
  await sleep(100);
  await t.sql`select pg_terminate_backend(pid) from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid()`.catch(() => {});
  await eachIdle();
  assert.ok((await passed(requestId)) < 500);

  // Пока строки обрабатываются, другая заявка проходит целиком.
  await drain(t.sql);
  await runTicks(t.sql);
  const other = await start(t.admin, quick);
  assert.equal((await view(t, other)).status, 'done');
  assert.equal((await view(t, requestId)).status, 'active');

  await finished(t, requestId);
  const [{ low, high, n }] = await t.sql`select min((data ->> ${b.f.Счёт})::int) as low, max((data ->> ${b.f.Счёт})::int) as high, count(*) as n from rows where base_id = ${b.id}`;
  assert.deepEqual([low, high, n], [1, 1, 500], 'каждая строка обработана ровно один раз');
  assert.equal(await passed(requestId), 500);
  const done = await view(t, requestId);
  assert.deepEqual([done.status, done.data.made, done.loops[0].done, done.loops[0].running, done.can.stop], ['done', 501_000, 500, false, false]);
  assert.equal((await t.sql`select 1 from each_rows`).length, 0, 'обработанные строки не копятся');
});

test('ошибка на одной строке не останавливает остальные и видна с причиной, а «Остановить» пропускает оставшиеся', async () => {
  const b = await makeBase(t, { Имя: { type: 'text' }, Почта: { type: 'text' }, Готово: { type: 'email' } });
  const rows: string[] = [];
  for (const Почта of ['a@mail.test', 'не почта', 'c@mail.test']) rows.push(await b.add({ Имя: `Клиент ${rows.length}`, Почта }));
  const copy = each({ id: 'all', baseId: b.id, steps: [{ id: 'save', kind: 'record', op: 'update', baseId: b.id, target: 'step:all', filter: everything, set: [{ fieldId: b.f.Готово, value: { ref: `step.all.${b.f.Почта}` } }] }] });
  const p = await publish(t, { steps: [copy, { id: 'bad', kind: 'condition', question: 'Были ошибки?', branches: [{ id: 'yes', label: 'Да', rule: when('step.all.@failed', 'gt', 0), steps: [{ id: 'fix', kind: 'end', label: 'Есть что исправить', outcome: 'ok' }] }, { id: 'no', label: 'Нет', rule: null, steps: [] }] }] });
  const requestId = await start(t.admin, p);
  await finished(t, requestId);
  const done = await view(t, requestId);
  const [loop] = done.loops;
  assert.deepEqual([done.result, loop.done, loop.failed, loop.errors.length], ['Есть что исправить', 2, 1, 1]);
  assert.deepEqual([loop.errors[0].rowId, loop.errors[0].title], [rows[1], 'Клиент 1']);
  assert.match(loop.errors[0].error, /Изменение строки.*не почта/s);

  // Название строки видит только тот, кому открыта база.
  const watcher = await t.user({ roles: ['lead'] });
  await t.sql`update requests set starter_id = ${watcher.id} where id = ${requestId}`;
  await t.sql`delete from grants where object = 'base' and object_id = ${b.id}`;
  const hidden = (await ok(watcher.get(`/requests/${requestId}`))).loops[0].errors[0];
  assert.deepEqual([hidden.rowId, hidden.title], [null, 'Строка № 2']);

  // Остановка: две строки ждут людей в дочерних заявках, третья ещё не начата.
  const child = await publish(t, { start: { kind: 'row', baseId: b.id, on: 'create', filter: when(b.f.Имя, 'eq', 'никогда') }, title: 'Проверить {{row.' + b.f.Имя + '}}', steps: [{ id: 'look', kind: 'task', who: { kind: 'starter' }, action: 'смотрит', form: [], due: null, late: 'remind', watchers: [] }] });
  const people = await publish(t, { steps: [each({ id: 'all', baseId: b.id, steps: [{ id: 'ask', kind: 'subprocess', processId: child, wait: true, inputs: [] }] }), { id: 'end', kind: 'end', label: 'Дальше', outcome: 'ok' }] });
  const second = await start(t.admin, people);
  for (let i = 0; i < 3; i++) await turn(t);
  const waiting = await view(t, second);
  assert.deepEqual(waiting.children.map((c) => c.title).sort(), ['Проверить Клиент 0', 'Проверить Клиент 1', 'Проверить Клиент 2'], 'дочерняя заявка получает текущую строку');
  const stranger = await t.user({ roles: ['junior'] });
  assert.equal((await stranger.post(`/requests/${second}/rows/stop`)).status, 404);
  const [task] = (await ok(t.admin.get('/tasks'))).filter((x: any) => x.requestId === waiting.children[0].id);
  await ok(t.admin.post(`/tasks/${task.id}/complete`, { data: {} }));
  await turn(t);
  assert.deepEqual(await ok(t.admin.post(`/requests/${second}/rows/stop`)), { ok: true, skipped: 2 });
  await finished(t, second);
  const stopped = await view(t, second);
  assert.deepEqual([stopped.result, stopped.loops[0].done, stopped.loops[0].skipped, stopped.loops[0].stopped], ['Дальше', 1, 2, true]);
  assert.equal((await t.admin.post(`/requests/${second}/rows/stop`)).status, 409);

  // Отмена заявки закрывает и заявки, запущенные по строкам.
  const third = await start(t.admin, people);
  for (let i = 0; i < 3; i++) await turn(t);
  await ok(t.admin.post(`/requests/${third}/cancel`, {}));
  await turn(t);
  assert.deepEqual((await view(t, third)).children.map((c) => c.status), ['cancelled', 'cancelled', 'cancelled']);
});

test('рассылка: каждому своё сообщение, в отчёте видно, кому дошло', async () => {
  const sent: { address: string; text: string }[] = [];
  registerChannel({
    id: 'probe', name: 'Проверочный канал', icon: 'mail', address: 'email', first: true, limits: { text: 1000, files: 0, fileSize: 0 },
    send: async (m: { address: string; text: string }) => {
      if (m.address.startsWith('bad')) throw new ChannelError('ящик не существует', { fatal: true });
      sent.push({ address: m.address, text: m.text });
    },
  } as never);
  const b = await makeBase(t, { Имя: { type: 'text' }, Почта: { type: 'email' }, Согласие: { type: 'bool' } });
  await ok(t.admin.put('/inbox/settings', { ...(await ok(t.admin.get('/inbox/settings'))), baseId: b.id, emailField: b.f.Почта, phoneField: null, nickField: null, nameField: b.f.Имя }));
  for (const [Имя, Почта, Согласие] of [['Анна', 'anna@mail.test', true], ['Борис', 'bad@mail.test', true], ['Вера', 'vera@mail.test', true], ['Глеб', 'gleb@mail.test', false], ['Дина', undefined, true]] as const) await b.add({ Имя, Почта, Согласие });
  const p = await publish(t, { steps: [each({ id: 'all', baseId: b.id, filter: when(b.f.Согласие, 'eq', true), steps: [{ id: 'write', kind: 'message', text: `Здравствуйте, {{step.all.${b.f.Имя}}}!`, files: [], wait: false, reply: null, due: null }] })] });
  const requestId = await start(t.admin, p);
  await finished(t, requestId);
  assert.deepEqual(sent.sort((x, y) => x.address.localeCompare(y.address)), [{ address: 'anna@mail.test', text: 'Здравствуйте, Анна!' }, { address: 'vera@mail.test', text: 'Здравствуйте, Вера!' }]);
  const done = await view(t, requestId);
  assert.deepEqual([done.loops[0].done, done.loops[0].failed], [2, 2]);
  assert.deepEqual(done.loops[0].errors.map((e) => e.title), ['Борис', 'Дина']);
  assert.match(done.loops[0].errors[0].error, /не дошло: ящик не существует/);
  assert.match(done.loops[0].errors[1].error, /Писать некуда/);
});

test('публикация не пропускает людей и ожидания внутри прохода и ссылки, которых снаружи нет', async () => {
  const b = await makeBase(t, { Имя: { type: 'text' }, Цена: { type: 'money' } });
  const p = await draft(t, {
    title: 'Итог {{data.inner}}',
    steps: [
      each({ id: 'all', baseId: b.id, sum: `step.all.${b.f.Имя}`, steps: [
        { id: 'ask', kind: 'task', who: { kind: 'starter' }, action: 'смотрит', form: [], due: null, late: 'remind', watchers: [] },
        { id: 'inner_calc', kind: 'calc', field: { id: 'inner', name: 'Внутри', type: 'number' }, expr: '{step.all.@total} + 1' },
      ] }),
      { id: 'after', kind: 'notify', who: { kind: 'starter' }, text: `{{step.all.${b.f.Имя}}}` },
    ],
  });
  const texts = await p.issues();
  for (const part of [/start: Поле заполняется для каждой строки отдельно/, /all: Сложить «Имя» нельзя/, /ask: Этого шага внутри «Для каждой строки» быть не может/, /inner_calc: Итоги шага «Для каждой строки» известны только после него/, /after: Поля текущей строки доступны только внутри/]) assert.match(texts, part);
});
