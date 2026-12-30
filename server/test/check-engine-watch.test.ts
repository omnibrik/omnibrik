// Присмотр: на здоровой системе молчит, о каждой по-настоящему стоящей заявке говорит один раз.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { everything } from '@crm/shared/fields';
import type { Executor, IssueStep, Step, TaskStep } from '@crm/shared/process';
import { checkCases, countSteps } from '../src/modules/watch/check.ts';
import { testApp, type TestApp, each, makeBase, publish, start, turn, until } from './bricks-kit.ts';

let t: TestApp;
before(async () => { t = await testApp(); });
after(() => t?.close());

const me: Executor = { kind: 'starter' };
const task = (id: string, o: Partial<TaskStep> = {}): TaskStep => ({ id, kind: 'task', who: me, action: id, form: [], due: null, late: 'remind', watchers: [], ...o });
const wait = (id: string, days: number): Step => ({ id, kind: 'wait', mode: 'time', due: { n: days, unit: 'day' }, until: null, filter: everything });
const cases = async (id: string) => (await t.sql<{ kind: string }[]>`select kind from watch_cases where request_id = ${id} and closed_at is null order by kind`).map((x) => x.kind);
/** Прошло столько дней: всё, что отмечено, сдвигается в прошлое. */
const later = async (days: number) => {
  await t.sql`update request_stays set came_at = came_at - make_interval(days => ${days}), from_at = from_at - make_interval(days => ${days}) where left_at is null`;
  await Promise.all([checkCases(t.sql), checkCases(t.sql)]);
  await countSteps(t.sql);
  await checkCases(t.sql);
};

test('ожидание, вложенная заявка и обход с вложенными не считаются застрявшими, сама вложенная считается', async () => {
  const b = await makeBase(t, { Имя: { type: 'text' } });
  await b.add({ Имя: 'а' });
  const child = await publish(t, { steps: [task('inner')] });
  const sub = (id: string): Step => ({ id, kind: 'subprocess', processId: child, wait: true, inputs: [] });
  const [long, nested, loop] = [
    await start(t.admin, await publish(t, { steps: [wait('w', 60)] })),
    await start(t.admin, await publish(t, { steps: [sub('s')] })),
    await start(t.admin, await publish(t, { steps: [each({ id: 'e', baseId: b.id, steps: [sub('es')] })] })),
  ];
  const kids = () => t.sql<{ id: string }[]>`select id from requests where parent_id = any(${[nested, loop]})`;
  await until(t, 'обе вложенные начались', async () => (await kids()).length === 2, 20);
  await turn(t);
  await later(30);
  for (const [name, id] of Object.entries({ long, nested, loop })) assert.deepEqual(await cases(id), [], name);
  for (const { id } of await kids()) assert.deepEqual(await cases(id), ['slow']);
  await later(50);
  assert.deepEqual(await cases(long), ['slow'], 'срок ожидания давно прошёл, а заявка стоит');
});

test('о каждой стоящей заявке один случай: своя задача, общая очередь, ссылка, нехватка строк, ошибка', async () => {
  const empty = await makeBase(t, { Имя: { type: 'text' } });
  const issue: IssueStep = { id: 'i', kind: 'issue', baseId: empty.id, filter: everything, who: me, perTake: 1, perDay: null, repeat: 'once', scope: [], cooldownDays: null, order: 'old', returnHours: null, short: 'wait', exclusive: true, editable: [] };
  const steps: Record<string, Step> = {
    own: task('a'),
    link: task('a', { who: { kind: 'external', label: 'Покупатель' } }),
    rows: issue,
  };
  const at = Object.fromEntries(await Promise.all(Object.entries(steps).map(async ([name, step]) => [name, await start(t.admin, await publish(t, { steps: [step] }))] as const)));
  await turn(t);
  await turn(t);
  await later(30);
  for (const [name, id] of Object.entries(at)) assert.deepEqual(await cases(id), ['slow'], name);
  const broken = await start(t.admin, await publish(t, { steps: [{ id: 'n', kind: 'calc', field: { id: 'f', name: 'Итог', type: 'number' }, expr: '1 / 0' }] }));
  assert.deepEqual(await cases(broken), ['error'], 'об ошибке сразу');
});
