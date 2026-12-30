// Большой счёт на листе Letter: длинные названия, пустые поля, несколько валют. Итог считаем отдельно.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { emptyPaper } from '@crm/shared/papers';
import { fileOf, makeDoc, pdfPages, savePaper, shop, testApp, type Shop, type TestApp } from './papers-kit.ts';

let t: TestApp;
let s: Shop;
before(async () => {
  t = await testApp();
  s = await shop(t);
});
after(() => t.close());
/** Для просмотра глазами: CHECK_OUT=папка. */
const keep = (name: string, data: Buffer) => process.env.CHECK_OUT && writeFileSync(`${process.env.CHECK_OUT}/${name}`, data);

test('700 строк на листе Letter: ни одна не потерялась, итог по каждой валюте верный', async () => {
  const order = await s.orders.add({ Номер: 'Большой', Клиент: [s.client] });
  const list = Array.from({ length: 700 }, (_, i) => ({ name: i % 50 === 7 ? `Длинное${'оченьдлинноеслово'.repeat(9)} ${i}` : i % 50 === 9 ? `Набор из ${'многих разных частей, '.repeat(12)}${i}` : `Товар ${i}`, code: ['USD', 'EUR', 'KZT'][i % 3], sum: i % 11 ? (i * 7_919_333) % 90_000_000 : null }));
  const f = s.items.f;
  await t.sql`insert into rows (base_id, no, data) select ${s.items.id}, 20000 + n, d::jsonb from unnest(${list.map((x) => JSON.stringify({ [f.Товар]: x.name, [f.Заказ]: [order], [f['Кол-во']]: 1, ...(x.sum === null ? {} : { [f.Сумма]: x.sum, [f.Валюта]: x.code }) }))}::text[]) with ordinality v(d, n)`;
  const started = Date.now();
  const d = await makeDoc(t.admin, { paperId: await savePaper(t, s.invoice({ page: { ...emptyPaper().page, size: 'Letter' } }), 'Letter'), rowId: order });
  assert.equal(d.status, 'ready', d.error ?? '');
  assert.ok(Date.now() - started < 60_000);
  const file = await fileOf(t, d.pdf);
  keep('letter.pdf', file);
  const boxes = [...file.toString('latin1').matchAll(/\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/g)].map((m) => [Math.round(Number(m[1])), Math.round(Number(m[2]))]);
  assert.ok(boxes.length > 10 && boxes.every(([w, h]) => w === 612 && h === 792), JSON.stringify(boxes[0]));
  const text = pdfPages(file).join(' ');
  for (let i = 0; i < 700; i++) if (i % 50 !== 7 && i % 50 !== 9) assert.ok(text.includes(`Товар ${i} `), `пропала строка ${i}`);
  for (const [code, sign] of [['USD', '$'], ['EUR', '€'], ['KZT', '₸']]) {
    const sum = list.filter((x) => x.code === code).reduce((a, x) => a + (x.sum ?? 0), 0);
    const shown = `${(sum / 100).toLocaleString('ru-RU', { minimumFractionDigits: 2 })} ${sign}`.replace(/\s/g, ' ');
    assert.ok(text.includes(shown), `${code}: нет «${shown}»`);
  }
});

test('пустой заказ: нет строк, клиента и даты, а документ собирается без слов undefined и null', async () => {
  const order = await s.orders.add({ Номер: 'Пустой' });
  const def = s.invoice({ page: { ...emptyPaper().page, size: 'Letter' } });
  const extra = { id: 'x', kind: 'text' as const, text: `Дата: {{row.${s.orders.f.Дата}|long}}. Клиент: {{row.${s.orders.f.Клиент}.${s.clients.f.Имя}}}.`, align: 'left' as const, size: 0 };
  const d = await makeDoc(t.admin, { paperId: await savePaper(t, { ...def, blocks: [...def.blocks, extra] }, 'Пустой'), rowId: order });
  assert.equal(d.status, 'ready', d.error ?? '');
  const file = await fileOf(t, d.pdf);
  keep('empty.pdf', file);
  const text = pdfPages(file).join(' ');
  assert.doesNotMatch(text, /undefined|null|NaN|\{\{/);
  assert.match(text, /Итого/);
  assert.match(text, /Дата: \. Клиент: \./);
});
