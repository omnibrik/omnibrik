// Откат шаблона, где базы ссылаются друг на друга по кругу: «Проекты» складывают «Оплаты», а в оплате выбран проект.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import type { ConfigDoc, Plan } from '@crm/shared/config/doc';
import { ok, Stand } from './business-kit.ts';

const stands: Stand[] = [];
after(async () => { for (const s of stands) await s.close(); });
const agency = async (): Promise<Stand> => { const s = await Stand.empty(); stands.push(s); await s.install({ templateId: 'agency' }); return s; };
const doc = async (s: Stand): Promise<ConfigDoc> => ok(s.t.admin.post('/config/export', {}));
const bases = async (s: Stand): Promise<string[]> => Object.keys((await doc(s)).parts.bases as object).sort();
/** Отменить установку шаблона: ручные изменения после неё стоят в истории выше. Возвращает то, о чём предупредили. */
async function undo(s: Stand): Promise<string[]> {
  const { id } = (await ok(s.t.admin.get('/config/history'))).items.at(-1);
  const back = await ok<Plan>(s.t.admin.post('/config/plan', { undo: id }));
  assert.deepEqual(back.problems, []);
  await ok(s.t.admin.post('/config/apply', { undo: id, stamp: back.stamp }));
  return back.warnings.map((w) => w.text);
}

test('базы уходят вместе и вместе возвращаются, а суммы между ними считаются как раньше', async () => {
  const s = await agency();
  const was = await doc(s);
  // По одной их по-прежнему не удалить: сервер называет, что мешает.
  const one = await s.t.admin.del(`/bases/${await s.base('payments')}`);
  assert.equal(one.status, 400);
  assert.match(JSON.stringify(one.body), /Из этой базы берёт значение поле/);
  assert.deepEqual((await undo(s)).filter((x) => x.startsWith('База')).map((x) => x.split(':')[0]), ['База «Сотрудники»']);
  assert.deepEqual(await bases(s), ['staff']);
  await s.install({ templateId: 'agency' });
  assert.deepEqual((await doc(s)).parts.bases, was.parts.bases);
  const id = await s.add('projects', { ap_name: 'Сайт', ap_budget: 100_000_00 });
  await s.add('payments', { pm_what: 'Аванс', pm_sum: 30_000_00, pm_status: 'paid', agp_project: [id] });
  const project = (await s.rows('projects'))[0].data;
  assert.ok(Object.values(project).includes(30_000_00), JSON.stringify(project));
});

test('на базу опирается своя: остаётся вся цепочка, и ни одно поле не ведёт в пустоту', async () => {
  const s = await agency();
  const mine = await ok(s.t.admin.post('/bases', { name: 'Моя база' }));
  await ok(s.t.admin.post(`/bases/${mine.id}/fields`, { name: 'Проект', type: 'link', linkBaseId: await s.base('projects') }));
  const said = await undo(s);
  const left = await bases(s);
  // «Проекты» нужны моей базе, проектам нужны клиенты и оплаты. «Заявки» никому не нужны.
  for (const key of ['projects', 'clients', 'payments', 'staff']) assert.ok(left.includes(key), `${key}: ${left}. ${said}`);
  assert.ok(!left.includes('leads'), `${left}. ${said.join('\n')}`);
  const lost = await s.t.sql`select f.name from fields f join bases b on b.id = f.base_id and b.archived_at is null join bases o on o.id::text = f.config ->> 'linkBaseId' where f.type = 'link' and f.archived_at is null and o.archived_at is not null`;
  assert.deepEqual(lost.map((r) => r.name), []);
});
