// Приёмка, пункт 5. Отказ, возврат на доработку, параллельные ветки, сроки и просрочки работают так, как нарисовано на схеме.
// Что нарисовано, говорит пробный запуск той же схемы: настоящая заявка обязана пройти по тем же шагам и закончиться тем же.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { ProcessDef } from '@crm/shared/process';
import { agent } from './agent-kit.ts';
import { approval, card, decide, end, fork, hire, lead, mine, ok, only, publish, request, start, starter, task, testApp, when, work, type Person, type TestApp } from './accept-kit.ts';

let t: TestApp;
let [boss, author, writer, lawyer, other]: Person[] = [];
let contract = '';
const def = (): Partial<ProcessDef> => ({
  form: [{ id: 'topic', name: 'О чём договор', type: 'text', required: true }],
  title: 'Договор: {{data.topic}}',
  steps: [
    task('draft', { kind: 'user', userId: writer.id }, 'пишет договор', { form: [{ id: 'text', name: 'Текст', type: 'text', required: true }] }),
    approval('check', { kind: 'lead' }, 'проверяет договор', 'draft'),
    { id: 'both', kind: 'parallel', join: 'all', branches: [
      { id: 'law', label: 'Юрист', rule: null, steps: [task('law_do', { kind: 'user', userId: lawyer.id }, 'сверяет реквизиты', { due: { n: 2, unit: 'hour' }, late: 'lead' }), task('law_more', { kind: 'user', userId: lawyer.id }, 'ставит визу')] },
      { id: 'pay', label: 'Деньги', rule: null, steps: [task('pay_do', starter, 'готовит счёт', { form: [{ id: 'sum', name: 'Сумма', type: 'number', required: true }] })] },
    ] },
    approval('final', { kind: 'lead' }, 'подписывает договор', null),
    fork('size', 'Большая сумма?', ['Да', when('data.sum', 'gt', 1000), [end('big', 'Подписан, крупный')]], ['Нет', null, [end('small', 'Подписан')]]),
  ],
});
before(async () => {
  t = await testApp();
  boss = await hire(t, 'Рита Руководитель', ['lead'], 'Команда 1');
  [author, writer, lawyer, other] = [await hire(t, 'Антон Автор', ['lead'], 'Команда 1'), await hire(t, 'Павел Писарь', ['junior'], 'Команда 1'), await hire(t, 'Юра Юрист', ['junior'], 'Команда 1'), await hire(t, 'Чужой', ['lead'], 'Команда 2')];
  await lead(t, 'Команда 1', boss);
  contract = await publish(t, 'Договор', await t.id('process_kinds', 'services'), def());
});
after(() => t.close());
const told = async (who: Person): Promise<string[]> => (await ok(who.get('/notifications'))).map((n: any) => n.text);
/** Время здесь двигают часы заявки: ждать два часа проверка не может. */
const later = async (requestId: string, stepId: string) => {
  const [x] = await t.sql`update tasks set due_at = now() - interval '1 minute' where request_id = ${requestId} and step_id = ${stepId} and status = 'open' returning id`;
  assert.ok(x, 'у задачи есть срок');
  await t.settle();
};

test('весь путь: доработка, обе ветки сразу, решение, нужный конец', async () => {
  const id = await start(author, contract, { topic: 'Аренда' });
  assert.deepEqual((await request(author, id)).now.map((x) => [x.stepId, x.person]), [['draft', 'Павел Писарь']]);
  await work(t, writer, id, { text: 'Первый вариант' });

  // Возврат на доработку: без причины нельзя, с причиной уходит туда, куда нарисовано, и прежний ответ на месте.
  const check = await only(t, boss, id);
  assert.equal((await boss.post(`/tasks/${check.id}/decide`, { ok: false })).status, 400);
  await decide(t, boss, id, false, 'Нет срока аренды');
  const again = await card(writer, (await only(t, writer, id)).id);
  assert.deepEqual([again.returnedWith, again.values.text], ['Нет срока аренды', 'Первый вариант']);
  assert.equal((await mine(lawyer, id)).length, 0, 'дальше возврата заявка не ушла');
  await work(t, writer, id, { text: 'Второй вариант' });
  await decide(t, boss, id, true);

  // Обе ветки идут одновременно, порядок внутри ветки сохраняется, после них один общий шаг.
  assert.deepEqual((await request(author, id)).now.map((x) => x.stepId).sort(), ['law_do', 'pay_do']);
  await work(t, author, id, { sum: 1500 });
  assert.equal((await mine(boss, id)).length, 0, 'подпись ждёт обе ветки');
  await work(t, lawyer, id);
  assert.deepEqual((await request(author, id)).now.map((x) => x.stepId), ['law_more']);
  await work(t, lawyer, id);
  await decide(t, boss, id, true);
  const done = await request(author, id);
  assert.deepEqual([done.status, done.result, done.data.text], ['done', 'Подписан, крупный', 'Второй вариант']);

  // Пробный запуск с теми же ответами проходит по тем же шагам и приходит туда же.
  const robot = await agent(t, t.admin, {});
  const plan = await robot.ok('simulate_process', { process: 'Договор', answers: { start: { values: { topic: 'Аренда' } }, draft: [{ values: { text: 'Первый вариант' } }, { values: { text: 'Второй вариант' } }], check: [{ approve: false }, { approve: true }], pay_do: { values: { sum: 1500 } }, final: { approve: true } } });
  const people = (list: { step: string; kind: string }[]) => list.filter((x) => ['task', 'approval'].includes(x.kind)).map((x) => x.step);
  const walked = (await t.sql<{ step: string; kind: string }[]>`select step_id as step, kind from tasks where request_id = ${id} order by done_at`);
  assert.deepEqual([plan.finished, plan.result], [true, 'Подписан, крупный'], JSON.stringify(plan));
  // Кто из двух веток закончит раньше, решают люди, поэтому середина сравнивается без порядка.
  const [drawn, real] = [people(plan.path), people(walked)];
  assert.deepEqual([real.slice(0, 4), real.slice(4, 7).sort(), real.slice(7)], [drawn.slice(0, 4), drawn.slice(4, 7).sort(), drawn.slice(7)]);
  assert.deepEqual(real, ['draft', 'check', 'draft', 'check', 'pay_do', 'law_do', 'law_more', 'final']);
});

test('отказ, у которого на схеме нет возврата, закрывает заявку, и причина видна автору', async () => {
  const id = await start(author, contract, { topic: 'Отказ' });
  await work(t, writer, id, { text: 'Вариант' });
  await decide(t, boss, id, true);
  await work(t, author, id, { sum: 10 });
  await work(t, lawyer, id);
  await work(t, lawyer, id);
  await decide(t, boss, id, false, 'Условия изменились');
  const r = await request(author, id);
  assert.equal(r.status, 'failed');
  assert.ok(r.log.some((l) => l.comment === 'Условия изменились' && l.person === 'Рита Руководитель'));
  assert.deepEqual(r.now, []);
  assert.ok((await told(author)).some((x: string) => /отказ|Отказ/.test(x)), JSON.stringify(await told(author)));
});

test('срок и просрочка: время видно, при просрочке знают исполнитель и руководитель, один раз, вторая ветка не страдает', async () => {
  const id = await start(author, contract, { topic: 'Срочный' });
  await work(t, writer, id, { text: 'Вариант' });
  await decide(t, boss, id, true);
  const law = await only(t, lawyer, id);
  const minutes = (new Date(law.dueAt!).getTime() - Date.now()) / 60_000;
  assert.ok(minutes > 115 && minutes <= 120, `срок через ${minutes} минут`);
  assert.equal(law.late, false);
  assert.equal((await only(t, author, id)).dueAt, null, 'у шага без срока его нет');

  const heard = () => Promise.all([lawyer, boss, author, other].map(async (p) => (await told(p)).length));
  const before = await heard();
  await later(id, 'law_do');
  for (let i = 0; i < 3; i++) await t.settle();
  // На схеме выбрано «напомнить и сообщить руководителю»: по одному сообщению им двоим, задача остаётся у исполнителя.
  assert.deepEqual((await heard()).map((n, i) => n - before[i]), [1, 1, 0, 0], JSON.stringify([await told(lawyer), await told(boss)]));
  const now = (await request(author, id)).now;
  assert.deepEqual(now.map((x) => [x.stepId, x.person, x.late]).sort(), [['law_do', 'Юра Юрист', true], ['pay_do', 'Антон Автор', false]]);
  assert.equal((await only(t, lawyer, id)).late, true);
  await work(t, lawyer, id);
  await work(t, author, id, { sum: 10 });
  await work(t, lawyer, id);
  await decide(t, boss, id, true);
  assert.equal((await request(author, id)).result, 'Подписан');
});
