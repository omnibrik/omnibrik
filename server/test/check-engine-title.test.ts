// Название заявки заполняется при любом запуске: шаблон в списке заявок человек не видит никогда.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { ProcessDef, Step, TaskStep } from '@crm/shared/process';
import { everything } from '@crm/shared/fields';
import { checkDef } from '@crm/shared/publish';
import { loadUser } from '../src/core/access.ts';
import { loadWorld } from '../src/modules/processes/world.ts';
import { testApp, type TestApp, each, makeBase, publish, start, turn } from './bricks-kit.ts';

let t: TestApp;
before(async () => { t = await testApp(); });
after(() => t?.close());
const wait = (): TaskStep => ({ id: 'a', kind: 'task', who: { kind: 'starter' }, action: 'Сделать {{data.what}}', form: [], due: null, late: 'remind', watchers: [] });
const what = { id: 'what', name: 'Что', type: 'text' as const };

test('кнопка, ссылка, веб-хук, строка, дата, расписание и другая заявка: название без шаблонов', async () => {
  const b = await makeBase(t, { Имя: { type: 'text' }, Срок: { type: 'date' } });
  const title = 'Заказ {{data.what}} {{ data.what }} №{{req.no}}';
  const own = (startKind: object, o: Partial<ProcessDef> = {}) => publish(t, { start: startKind as ProcessDef['start'], title, form: [what], steps: [wait()], ...o });
  const byRow = 'Строка {{row.' + b.f.Имя + '}} {{data.what}}';
  await start(t.admin, await own({ kind: 'button' }), { data: { what: 'стол' } });
  for (const kind of ['link', 'webhook']) {
    const p = await own({ kind });
    const [{ token }] = await t.sql<{ token: string }[]>`select token from process_links where process_id = ${p}`;
    const r = await t.app.inject({ method: 'POST', url: `/api/${kind === 'webhook' ? 'hook' : 'start'}/${token}`, headers: { 'x-crm': '1' }, payload: kind === 'webhook' ? { Что: 'стол', what: 'стол' } : { data: { what: 'стол' } } });
    assert.ok(r.statusCode < 300, `${kind}: ${r.statusCode} ${r.body}`);
  }
  await own({ kind: 'row', baseId: b.id, on: 'create', filter: everything }, { title: byRow });
  await own({ kind: 'schedule', every: 'day', day: 1, time: '09:00' });
  const child = await own({ kind: 'button' });
  const rowChild = await publish(t, { start: { kind: 'button' }, title: byRow.replace('row.', 'data.'), form: [{ ...what, id: b.f.Имя }, what], steps: [wait()] });
  await b.add({ Имя: 'стул' });
  const sub = (id: string, processId: string, fieldId: string, value: object, wait = false): Step => ({ id, kind: 'subprocess', processId, inputs: [{ fieldId, value }], wait } as Step);
  await start(t.admin, await publish(t, { form: [what], title, steps: [sub('s1', child, 'what', { ref: 'data.what' }), sub('s2', child, 'what', { value: 'Полка' }), each({ id: 'l', baseId: b.id, steps: [sub('s3', rowChild, b.f.Имя, { ref: `step.l.${b.f.Имя}` })] })] }), { data: { what: 'стол' } });
  await t.sql`update timers set fire_at = now() where kind = 'schedule' and done_at is null`;
  for (let i = 0; i < 6; i++) await turn(t);
  const list = (await t.sql<{ title: string; tasks: string[] }[]>`select r.title, array(select title from tasks where request_id = r.id) as tasks from requests r order by r.created_at`);
  assert.ok(list.length >= 8, String(list.length));
  assert.deepEqual(list.filter((x) => /\{\{/.test(`${x.title} ${x.tasks}`)), []);
});

test('шаблон внутри своего значения не подставляется, и публикация об этом предупреждает', async () => {
  const child = await publish(t, { title: '{{data.what}}', form: [what], steps: [wait()] });
  const p = await publish(t, { form: [what], steps: [{ id: 's', kind: 'subprocess', processId: child, inputs: [{ fieldId: 'what', value: { value: 'Заказ {{data.what}}' } }], wait: false } as Step] });
  const [{ draft: def }] = await t.sql<{ draft: ProcessDef }[]>`select draft from processes where id = ${p}`;
  const world = await loadWorld(t.sql, (await loadUser(t.sql, t.admin.id))!.access, p);
  assert.deepEqual(checkDef(def, world).issues.map((x) => [x.stepId, x.warn, /останутся скобки/.test(x.text)]), [['s', true, true]]);
  const plain = { ...def, steps: def.steps.map((s) => ({ ...s, inputs: [{ fieldId: 'what', value: { value: 'Заказ {срочно}' } }] }) as Step) };
  assert.deepEqual(checkDef(plain, world).issues, []);
});
