// Руководство агента: каждая тема и каждый раздел настройки читаются целиком. Без этого агент не знает, как описать базу или правило комиссии.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { configParts } from '../src/modules/config/registry.ts';
import { PROCESS_ABOUT } from '../src/modules/config/schema.ts';
import { stepShapes } from '../src/modules/agent/friendly.ts';
import { agent, testApp, type AgentClient, type TestApp } from './agent-kit.ts';

let t: TestApp;
let a: AgentClient;
before(async () => {
  t = await testApp();
  a = await agent(t, t.admin, { full: { ask: [], trust: true, until: null } });
});
after(() => t.close());

test('руководство рассказывает обо всех разделах настройки и видах шагов', async () => {
  for (const p of configParts()) {
    const text = String(await a.ok('get_guide', { topic: 'config', name: p.key }));
    assert.ok(text.length > 80, `${p.key}: ${text}`);
  }
  for (const kind of stepShapes().keys()) assert.match(String(await a.ok('get_guide', { topic: 'steps', name: kind })), new RegExp(`## ${kind}: `));
  const bases = String(await a.ok('get_guide', { topic: 'config', name: 'bases' }));
  for (const word of ['fields', 'currencyField', 'showWhen', 'options', 'personal']) assert.ok(bases.includes(word), `в описании баз нет «${word}»`);
});

test('у каждого свойства каждого шага есть своё пояснение', () => {
  const kinds: string[] = [...stepShapes().keys()];
  const lost: string[] = [];
  for (const [kind, { props }] of stepShapes()) for (const p of Object.keys(props)) {
    if (['id', 'title', 'guide', 'kind'].includes(p) || PROCESS_ABOUT[`${kind}.${p}`]) continue;
    // Общее пояснение подошло бы, только если это не описание вида шага с тем же именем.
    if (p === 'op' || !PROCESS_ABOUT[p] || kinds.includes(p)) lost.push(`${kind}.${p}`);
  }
  assert.deepEqual(lost, []);
});
