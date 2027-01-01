// Каждый процесс каталога у компании, которая всё назвала по-своему: садится на её базы и не заводит вторых клиентов. Идёт пару минут, поэтому живёт отдельным файлом.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { awake, byHand, done, everything, issues, later, listOf, make, need, stand } from './catalog-kit.ts';

test('каждый процесс ложится на чужую систему и не заводит вторых клиентов', async () => {
  const b = await stand();
  await byHand(b);
  for (const x of await listOf(b)) {
    await awake(b);
    const made = await make(b.admin, x.id);
    const clients = need(made.plan, 'bases.clients');
    if (clients) assert.equal(clients.options.find((o) => o.value === clients.value)?.label, 'Наши клиенты', x.id);
    assert.deepEqual((await issues(b, made.id)).filter((i) => !later.test(i.text)), [], x.id);
    await done(b, made.id);
  }
  const names = Object.values((await everything(b)).parts.bases as Record<string, { name: string }>).map((v) => v.name);
  assert.deepEqual([names.filter((n) => /клиенты/i.test(n)), names.filter((n) => n === 'Оплаты')], [['Наши клиенты'], ['Оплаты']]);
  // Недостающий вариант дописан к своему списку, а прежние остались.
  const pays = Object.values((await everything(b)).parts.bases as Record<string, { name: string; fields: Record<string, { name: string; options?: { label: string }[] }> }>).find((v) => v.name === 'Оплаты')!;
  const labels = Object.values(pays.fields).find((f) => f.name === 'Статус')!.options!.map((o) => o.label);
  assert.deepEqual(labels.slice(0, 2), ['Ждём', 'Оплачено']);
  assert.equal(new Set(labels).size, labels.length);
});
