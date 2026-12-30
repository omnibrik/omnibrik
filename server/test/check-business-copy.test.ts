// Систему собрали с нуля вместе с повышениями: пробная копия обязана создаться, и повышения в ней работают так же.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { agent } from './agent-kit.ts';
import { copyApp, type CopyApp } from './sandbox-kit.ts';

let t: CopyApp;
before(async () => { t = await copyApp({ empty: true }); });
after(() => t.close());

test('копия системы с условиями повышения создаётся, и условия в ней включены', async () => {
  const a = await agent(t, t.admin, { full: { ask: [], trust: true, until: null } });
  await a.ok('apply_config', { doc: { parts: {
    roles: { operator: { name: 'Оператор' } }, gradeLines: { lineika: { name: 'Операторы' } },
    grades: { pervyi: { name: 'Первый', line: 'gradeLines.lineika' }, vtoroi: { name: 'Второй', line: 'gradeLines.lineika' } },
    promotionRules: { vyshe: { name: 'Выше', from: 'grades.pervyi', to: 'grades.vtoroi', active: true, items: [{ metric: 'days', value: 30 }] } },
  } } });
  const tab = t.tab(t.admin.cookie);
  const state = await t.make(tab);
  assert.equal(state.status, 'ready', JSON.stringify(state));
  const [r] = await t.inside()`select r.active, p.published is not null as works from promotion_rules r join processes p on p.id = r.process_id`;
  assert.deepEqual({ ...r }, { active: true, works: true });
});
