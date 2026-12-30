// Ответ ИИ, который вернул вложенный процесс: клиент получает его без проверки, и публикация об этом предупреждает.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { emptyDef, type Step } from '@crm/shared/process';
import { checkDef } from '@crm/shared/publish';
import { ok, publish, testApp, type TestApp } from './bricks-kit.ts';
import { ai, claudeOn, letter } from './connections-kit.ts';
import { loadUser } from '../src/core/access.ts';
import { loadWorld } from '../src/modules/processes/world.ts';

let t: TestApp;
const fill = [{ id: 'answer', name: 'Ответ клиенту', type: 'long' as const, required: true }];
const sub = (processId: string): Step => ({ id: 'sub', kind: 'subprocess', processId, wait: true, inputs: [{ fieldId: 'letter', value: { ref: 'data.letter' } }] });
const look: Step = { id: 'look', kind: 'task', who: { kind: 'starter' }, action: 'правит ответ', form: fill, due: null, late: 'remind', watchers: [] };
const approve: Step = { id: 'yes', kind: 'approval', who: { kind: 'starter' }, action: 'проверяет ответ', form: [], mode: 'one', due: null, reject: null, watchers: [] };
const whole: Step = { id: 'c', kind: 'calc', field: { id: 'full', name: 'Письмо целиком', type: 'text' }, expr: '{data.answer}' } as Step;

before(async () => {
  t = await testApp();
  await ok(t.admin.put('/ai/enabled', { enabled: true }));
  await claudeOn(t);
});
after(() => t.close());

test('публикация предупреждает об ответе ИИ из вложенного процесса', async () => {
  const child = (...steps: Step[]) => publish(t, { form: letter, steps });
  const plain = await child(ai({ id: 'x', fill, check: 'never' }), whole);
  const seen = await child(ai({ id: 'x', fill, check: 'never' }), look);
  const always = await child(ai({ id: 'x', fill, check: 'always' }));
  const deep = await publish(t, { form: letter, steps: [sub(plain), { id: 'c', kind: 'calc', field: { id: 'pass', name: 'Передано', type: 'text' }, expr: '{step.sub.answer}' } as Step] });
  const world = await loadWorld(t.sql, (await loadUser(t.sql, t.admin.id))!.access);
  const say = (ref: string): Step => ({ id: 'say', kind: 'message', text: `{{${ref}}}`, files: [], wait: false, reply: null, due: null });
  const warns = (...steps: Step[]) => checkDef({ ...emptyDef(), form: letter, steps }, world).issues.filter((i) => i.text === 'Клиент получит ответ ИИ без проверки человеком').map((i) => [i.stepId, i.warn]);
  assert.deepEqual(warns(sub(plain), say('step.sub.answer')), [['say', true]]);
  assert.deepEqual(warns(sub(plain), say('step.sub.full')), [['say', true]], 'текст, собранный из ответа, остаётся ответом');
  assert.deepEqual(warns(sub(deep), say('step.sub.pass')), [['say', true]], 'через два процесса тоже видно');
  // Остальные поля того же процесса, проверенный внутри ответ и подтверждение перед отправкой вопросов не вызывают.
  assert.deepEqual(warns(sub(plain), say('step.sub.letter')), []);
  assert.deepEqual(warns(sub(seen), say('step.sub.answer')), []);
  assert.deepEqual(warns(sub(always), say('step.sub.answer')), []);
  assert.deepEqual(warns(sub(plain), approve, say('step.sub.answer')), []);
});
