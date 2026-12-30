// Приёмка, пункт 28. Из заявки получается счёт в PDF: сумма в файле та, что посчитала заявка, номера одновременных счетов не повторяются.
// Файл читается так же, как его прочитает любая программа: через таблицу знаков внутри самого PDF.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { emptyPaper, type PaperDef } from '@crm/shared/papers';
import { makeStep } from '@crm/shared/steps';
import { makeBase, ok, pdfText, publish, savePaper, start, testApp, until, type Client, type TestApp } from './papers-kit.ts';

let t: TestApp;
let seller: Client;
let clients: Awaited<ReturnType<typeof makeBase<'Имя'>>>;
before(async () => {
  t = await testApp();
  clients = await makeBase(t, { Имя: { type: 'text' } });
  await ok(t.admin.patch(`/bases/${clients.id}`, { titleField: clients.f.Имя }));
  seller = await t.user({ roles: ['admin'], name: 'Продавец' });
});
after(() => t.close());

const step = (kind: Parameters<typeof makeStep>[0], o: object) => ({ ...makeStep(kind), ...o }) as never;
const plain = (text: string) => text.replace(/\s/g, ' ');

test('тридцать заявок разом: у каждой свой счёт, свой номер и своя сумма, и в файле, и в заявке', { timeout: 180_000 }, async () => {
  const processId = await publish(t, {
    title: 'Продажа', form: [
      { id: 'client', name: 'Клиент', type: 'link', linkBaseId: clients.id, required: true }, { id: 'price', name: 'Цена', type: 'money', currency: 'EUR', required: true },
      { id: 'count', name: 'Сколько', type: 'number', required: true }, { id: 'sale', name: 'Скидка, %', type: 'number' },
    ] as never,
    steps: [step('calc', { id: 'sum', field: { id: 'total', name: 'К оплате', type: 'money', currency: 'EUR' }, expr: '{data.price} * {data.count} * (100 - {data.sale}) / 100' }), step('task', { id: 'hold', who: { kind: 'starter' }, action: 'готовит счёт' })],
  });
  const def: PaperDef = {
    ...emptyPaper({ kind: 'process', processId } as never), title: 'Счёт № {{doc.no}}', formats: ['pdf'], number: { mask: 'INV-{no}', digits: 4, yearly: false, byCompany: false },
    blocks: [
      { id: 'h', kind: 'heading', text: 'Счёт № {{doc.no}}', size: 'big', align: 'left' }, { id: 'c', kind: 'text', text: 'Покупатель: {{data.client}}', align: 'left', size: 0 },
      { id: 's', kind: 'text', text: 'К оплате: {{data.total}} ({{data.total|words}})', align: 'left', size: 0 },
    ],
  };
  const paperId = await savePaper(t, def, 'Счёт из заявки');
  // Шаблон готов: теперь его собирает сам процесс.
  const p = await ok(t.admin.get(`/processes/${processId}`));
  const steps = [p.def.steps[0], step('paper', { id: 'doc', paperId, row: null, format: 'pdf', field: { id: 'file', name: 'Счёт', type: 'file' }, rowField: null, consent: null }), step('task', { id: 'send', who: { kind: 'starter' }, action: 'отправляет счёт {{step.doc.number}}' })];
  const { rev } = await ok(t.admin.put(`/processes/${processId}/draft`, { rev: p.rev, def: { ...p.def, steps } }));
  await ok(t.admin.post(`/processes/${processId}/publish`, { rev }));

  const people = await Promise.all(Array.from({ length: 30 }, (_, i) => clients.add({ Имя: `Покупатель ${i + 1}` })));
  const orders = await Promise.all(people.map(async (id, i) => {
    const [price, count, sale] = [1234.56 + i, i + 1, i % 3 ? 10 : 0];
    return { id: await start(i % 2 ? t.admin : seller, processId, { data: { client: [id], price: String(price), count, sale } }), name: `Покупатель ${i + 1}`, cents: Math.round((Math.round(price * 100) * count * (100 - sale)) / 100) };
  }));
  await until(t, 'все счета собраны', async () => (await t.sql`select 1 from documents where paper_id = ${paperId} and status = 'ready'`).length === 30, 600);

  const numbers: string[] = [];
  for (const o of orders) {
    const r = await ok(t.admin.get(`/requests/${o.id}`));
    assert.equal(r.data.total, o.cents, o.name);
    const [file] = r.data.file;
    const x = await t.app.inject({ url: `/api/files/${file}`, headers: { cookie: t.admin.cookie } });
    assert.match(String(x.headers['content-type']), /pdf/);
    const text = plain(pdfText(x.rawPayload));
    const number = /Счёт № (INV-\d{4})/.exec(text)?.[1];
    assert.ok(number, text);
    numbers.push(number);
    assert.equal(r.steps?.doc?.number ?? (await t.sql`select number from documents where request_id = ${o.id}`)[0].number, number, 'номер в заявке и в файле один');
    assert.ok(text.includes(`Покупатель: ${o.name} `) || text.endsWith(`Покупатель: ${o.name}`) || text.includes(`${o.name} К оплате`), text);
    const money = plain((o.cents / 100).toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
    assert.ok(text.includes(`К оплате: ${money} €`), `ждали ${money} €: ${text}`);
  }
  assert.deepEqual([...numbers].sort(), Array.from({ length: 30 }, (_, i) => `INV-${String(i + 1).padStart(4, '0')}`), 'номера по порядку, без повторов и пропусков');
});
