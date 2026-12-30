// Поле удалили, а отчёт и правило на него смотрят: копия создаётся без них и называет их по имени, перенос настройки тоже.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { ConfigDoc, Plan } from '@crm/shared/config/doc';
import { emptyCommission } from '@crm/shared/motivation';
import { by, count, report } from '@crm/shared/report-samples';
import { makeBase, ok } from './bricks-kit.ts';
import { publish } from './motivation-kit.ts';
import { copyApp, type CopyApp } from './sandbox-kit.ts';

let t: CopyApp;
before(async () => { t = await copyApp({ empty: true }); });
after(() => t?.close());

test('копия и перенос настройки называют отчёт и правило, которые смотрят на удалённое поле', async () => {
  const base = await makeBase(t, { Сделка: { type: 'text' }, Город: { type: 'text' }, Разряд: { type: 'number' } });
  const [{ id: kind }] = await t.sql<{ id: string }[]>`insert into process_kinds (key, name) values ('deals', 'Сделки') on conflict do nothing returning id`;
  assert.ok(kind);
  await ok(t.admin.post('/reports', { name: 'Сделки по городам', config: report('base', base.id, { groups: [by(base.f.Город)], measures: [count('n', 'Сколько')] }) }));
  await t.sql`update fields set archived_at = now() where id = ${base.f.Город}`;
  const tab = t.tab(t.admin.cookie);
  const state = await t.make(tab);
  assert.equal(state.status, 'ready', JSON.stringify(state));
  assert.match(JSON.stringify(state), /Отчёт «Сделки по городам» не вошёл в копию/);
  const now = await ok(t.admin.post('/config/export', {}));
  const [id, broken] = Object.entries<any>(now.parts.reports)[0];
  const seen: Plan = await ok(t.admin.post('/config/plan', { doc: { ...now, parts: { reports: { [id]: { ...broken, name: 'Сделки' } } } } }));
  assert.match(seen.problems.map((p) => p.text).join('\n'), /Отчёт «Сделки»/);

  // Тот же текст у правила комиссий: его видит человек, который переносит настройку файлом.
  await t.sql`update fields set archived_at = null where id = ${base.f.Город}`;
  const deal = await publish(t, 'Сделка', { form: [{ id: 'sum', name: 'Сумма', type: 'money' }, { id: 'item', name: 'Товар', type: 'link', linkBaseId: base.id }], steps: [] }, 'deals');
  await ok(t.admin.post('/motivation/rules', { name: 'За разряд', def: { ...emptyCommission(), processes: [deal], how: 'formula', expr: `{data.item.${base.f.Разряд}} * {rate}`, rate: 2, who: 'starter' } }));
  await t.sql`update fields set archived_at = now() where id = ${base.f.Разряд}`;
  const doc: ConfigDoc = await ok(t.admin.post('/config/export', {}));
  const rules = (doc.parts as any).commissionRules;
  const key = Object.keys(rules)[0];
  const plan: Plan = await ok(t.admin.post('/config/plan', { doc: { ...doc, parts: { commissionRules: { [key]: { ...rules[key], name: 'За разряд', rate: 3 } } } } }));
  assert.match(plan.problems.map((p) => p.text).join('\n'), /Правило «За разряд»/);
});
