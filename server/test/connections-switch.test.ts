// Выключатель «ИИ внутри CRM»: выключен по умолчанию, и пока он выключен, поставщику не уходит ни одного запроса.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { emptyDef, type ProcessDef, type Step } from '@crm/shared/process';
import { checkDef } from '@crm/shared/publish';
import { kindGroups } from '@crm/shared/steps';
import { draft, ok, publish, start, testApp, type TestApp } from './bricks-kit.ts';
import { ai, AI_KEY, claudeOn, fakeAi, letter, rest, taskOf, type FakeAi } from './connections-kit.ts';
import { loadUser } from '../src/core/access.ts';
import { loadWorld } from '../src/modules/processes/world.ts';

let t: TestApp;
let m: FakeAi;
const fill = [{ id: 'answer', name: 'Ответ клиенту', type: 'long' as const, required: true }];
const turn = (enabled: boolean) => ok(t.admin.put('/ai/enabled', { enabled }));
const probe = () => t.admin.post('/ai/try', { step: ai({ id: 'x', fill }), values: [{ ref: 'data.letter', name: 'Письмо', value: 'Где заказ?' }], talk: '' });
const provider = { provider: 'claude', model: 'claude-opus-5-6', key: AI_KEY, limit: null, priceIn: null, priceOut: null };

before(async () => {
  t = await testApp();
  m = await fakeAi();
  m.answer = () => ({ values: { field_1: 'Заказ в пути' }, why: 'Есть в письме', sure: true });
});
after(async () => {
  await t.close();
  await m.close();
});

test('по умолчанию выключен: шага нет в каталоге, процесс не опубликовать, пробы не отправляются', async () => {
  await ok(t.admin.put('/ai', provider));
  assert.deepEqual([(await ok(t.admin.get('/ai'))).enabled, (await ok(t.admin.get('/ai/state'))).enabled], [false, false], 'сам по себе ключ ИИ не включает');
  const kinds = (on: boolean) => kindGroups(on).flatMap((g) => g.kinds.map((k) => k.kind));
  assert.deepEqual(kinds(true).filter((k) => !kinds(false).includes(k)), ['ai']);
  assert.match(await (await draft(t, { form: letter, steps: [ai({ id: 'x', fill })] })).issues(), /x: ИИ внутри CRM выключен.+«Настройках», «ИИ»/);
  for (const r of [await probe(), await t.admin.post('/ai/check', provider)]) assert.deepEqual([r.status, r.body.error.code], [409, 'off']);
  assert.equal(m.seen.length, 0);

  await turn(true);
  await ok(t.admin.post('/ai/check', provider));
  assert.equal((await ok(probe())).values[0].value, 'Заказ в пути');
  const { items } = await ok(t.admin.get('/audit?limit=50'));
  assert.ok(items.some((x: any) => x.entity === 'ai' && x.action === 'enable'), 'включение видно в журнале');
  assert.equal((await ok(t.admin.post('/config/export', {}))).parts.ai.enabled, true);
  assert.equal((await t.admin.put('/ai', { ...provider, key: undefined, limit: 5 })).status, 200);
  assert.equal((await ok(t.admin.get('/ai'))).enabled, true, 'правка поставщика выключатель не трогает');
});

test('выключили при работающих процессах: поставщику не ушло ничего, поля заполняет человек', async () => {
  await claudeOn(t);
  const p = await publish(t, { form: letter, steps: [ai({ id: 'x', fill })] });
  const alone = await publish(t, { form: letter, steps: [ai({ id: 'x', fill, check: 'never', who: null })] });
  const spare = await publish(t, { form: letter, steps: [ai({ id: 'x', fill, check: 'never' })] });
  const n = m.seen.length;
  // Эта заявка уже встала в очередь к ИИ, когда его выключили.
  const queued = await start(t.admin, p, { data: { letter: 'Где заказ?' } });
  await turn(false);
  for (const r of [queued, await start(t.admin, p, { data: { letter: 'Где заказ?' } }), await start(t.admin, spare, { data: { letter: 'Где заказ?' } })]) {
    const state = await rest(t, r);
    assert.deepEqual([state.status, state.wait], ['active', ['task']], state.error ?? '');
    const id = await taskOf(t, r);
    const task = await ok(t.admin.get(`/tasks/${id}`));
    assert.deepEqual([task.title, task.ai], ['Заполните поля вместо ИИ', { why: 'ИИ внутри CRM выключен', drafted: false }]);
    await ok(t.admin.post(`/tasks/${id}/complete`, { data: { answer: 'Заказ завтра' } }));
    const done = await rest(t, r);
    assert.deepEqual([done.status, done.data.answer], ['done', 'Заказ завтра']);
  }
  const stopped = await start(t.admin, alone, { data: { letter: 'Где заказ?' } });
  assert.match((await rest(t, stopped)).error!, /ИИ внутри CRM выключен.+не выбран.+Повторить/);
  assert.equal(m.seen.length, n, 'к поставщику не ушёл ни один запрос');
  assert.equal((await t.sql`select count(*)::int as n from ai_calls where status = 'wait'`)[0].n, 0);

  await turn(true);
  await ok(t.admin.post(`/requests/${stopped}/retry`));
  assert.deepEqual((await rest(t, stopped)).data.answer, 'Заказ в пути', 'после включения заявка продолжается с того же шага');
});

test('клиент не получает ответ ИИ незаметно: публикация предупреждает, если человек его не видел', async () => {
  await turn(true);
  const world = await loadWorld(t.sql, (await loadUser(t.sql, t.admin.id))!.access);
  const warns = (steps: Step[], def: Partial<ProcessDef> = {}) => checkDef({ ...emptyDef(), form: letter, ...def, steps }, world).issues.filter((i) => i.text === 'Клиент получит ответ ИИ без проверки человеком').map((i) => [i.stepId, i.warn]);
  const say = (text = '{{data.answer}}'): Step => ({ id: 'say', kind: 'message', text, files: [], wait: false, reply: null, due: null });
  const mail: Step = { id: 'mail', kind: 'mail', mailboxId: null, to: { value: 'client@example.com' }, subject: 'Ответ', text: 'Добрый день! {{data.answer}}', files: [] };
  const step = ai({ id: 'x', fill });
  const approve: Step = { id: 'yes', kind: 'approval', who: { kind: 'starter' }, action: 'проверяет ответ', form: [], mode: 'one', due: null, reject: null, watchers: [] };
  const look: Step = { id: 'look', kind: 'task', who: { kind: 'starter' }, action: 'правит ответ', form: fill, due: null, late: 'remind', watchers: [] };
  assert.deepEqual(warns([step, say(), mail]), [['say', true], ['mail', true]]);
  assert.deepEqual(warns([{ ...step, check: 'never' }, say()]), [['say', true]]);
  // Обязательная проверка, подтверждение или задача с этим полем: человек ответ видел.
  for (const safe of [[{ ...step, check: 'always' as const }, say()], [step, approve, say()], [step, look, say()], [step, say('{{data.letter}}')]]) assert.deepEqual(warns(safe), []);
  // Текст, собранный из ответа ИИ, остаётся ответом ИИ.
  const calc: Step = { id: 'c', kind: 'calc', field: { id: 'full', name: 'Письмо целиком', type: 'text' }, expr: '{data.answer}' } as Step;
  assert.deepEqual(warns([step, calc, say('{{data.full}}')]), [['say', true]]);
  // Телеграм это такое же сообщение: клиенту с предупреждением, своим без него, и публиковать его не запрещают.
  const telegram = (to: string): Step => ({ id: 'tg', kind: 'action', action: 'telegram.send', inputs: { to: { value: to }, text: { value: '{{data.answer}}' } } }) as Step;
  assert.deepEqual(warns([step, telegram('client')]), [['tg', true]]);
  assert.deepEqual(warns([step, telegram('group')]), []);
  assert.deepEqual(warns([step, approve, telegram('client')]), []);
  const stops = (s: Step) => checkDef({ ...emptyDef(), form: letter, steps: [step, s] }, world).issues.filter((i) => i.stepId === s.id && i.text.includes('Раньше отвечает ИИ')).map((i) => i.text);
  assert.deepEqual(stops(telegram('client')), []);
  // Остальные действия и шаги модулей без сотрудника после ИИ не идут, и причина названа верно.
  assert.match(stops({ id: 'off', kind: 'action', action: 'users.deactivate', inputs: {} } as Step)[0], /^Этот шаг меняет людей, права или выплаты/);
  assert.match(stops({ id: 'mod', kind: 'action', action: 'acme.sms:send', inputs: {} } as Step)[0], /^Это шаг модуля: система не знает/);
});
