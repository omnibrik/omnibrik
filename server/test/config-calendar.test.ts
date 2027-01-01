// Вид календаря при установке документом: правила брони появляются после разделов, а у компании дата может быть обычной.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ConfigDoc, Plan } from '@crm/shared/config/doc';
import { ok, testApp, type TestApp } from './bricks-kit.ts';

type Blocks = { kind: string; view?: string; field?: string; calendar?: string; processId?: string }[];
const all = (t: TestApp) => ok<ConfigDoc>(t.admin.post('/config/export', {}));
async function put(t: TestApp, body: { templateId: string } | { doc: unknown }): Promise<Plan> {
  const p = await ok<Plan>(t.admin.post('/config/plan', { ...body, publish: true }));
  assert.deepEqual(p.problems, []);
  await ok(t.admin.post('/config/apply', { ...body, publish: true, stamp: p.stamp }));
  return p;
}
const calendars = (doc: ConfigDoc) => Object.values(doc.parts.sections as Record<string, { blocks: Blocks }>).flatMap((s) => s.blocks).filter((b) => b.view === 'calendar' && b.field === 'rnl_from');

test('шахматка ставится вместе с бронью и переезжает в другую систему целиком', async () => {
  const [from, to] = [await testApp({ empty: true }), await testApp({ empty: true })];
  try {
    await put(from, { templateId: 'rental' });
    const doc = await all(from);
    const blocks = calendars(doc);
    assert.ok(blocks.length, 'в прокате есть календарь броней');
    for (const b of blocks) assert.equal(b.calendar, 'plan');
    assert.ok(blocks.some((b) => b.processId), 'свободное место открывает процесс');
    await put(to, { doc });
    assert.deepEqual(calendars(await all(to)), blocks);
    assert.deepEqual((await ok<Plan>(to.admin.post('/config/plan', { doc, publish: true }))).changes, []);
  } finally {
    await Promise.all([from.close(), to.close()]);
  }
});

test('у компании дата обычная: шаблон ставится, а календарь открывается месяцем', async () => {
  const t = await testApp({ empty: true });
  try {
    const field = (name: string, type: string) => ({ name, type });
    await put(t, { doc: { format: 'crm-config', version: 1, parts: { bases: { rentals: { name: 'Прокаты', fields: { rnl_name: field('Что взяли', 'text'), rnl_from: field('Когда взять', 'date'), rnl_until: field('Когда вернуть', 'date') } } } } } });
    await put(t, { templateId: 'rental' });
    const doc = await all(t);
    const mine = (doc.parts.bases as Record<string, { fields: Record<string, { stay?: unknown }> }>).rentals.fields.rnl_from;
    const blocks = calendars(doc);
    assert.equal(mine.stay, undefined, 'правила брони своей дате не навязаны');
    assert.ok(blocks.length);
    for (const b of blocks) assert.equal(b.calendar, undefined);
  } finally {
    await t.close();
  }
});
