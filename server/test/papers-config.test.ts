// Шаблоны документов в едином документе настройки: перенос на другую систему и готовое решение.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ConfigDoc, Plan } from '@crm/shared/config/doc';
import { paperIssues, type PaperDef, type PaperItem } from '@crm/shared/papers';
import type { ProcessDef } from '@crm/shared/process';
import { checkDef } from '@crm/shared/publish';
import { loadUser } from '../src/core/access.ts';
import { loadPaperWorld } from '../src/modules/papers/world.ts';
import { loadWorld } from '../src/modules/processes/world.ts';
import { fileOf, makeDoc, ok, pdfText, shop, savePaper, publish, testApp, type TestApp } from './papers-kit.ts';

async function apply(t: TestApp, body: object): Promise<Plan> {
  const plan = await ok<Plan>(t.admin.post('/config/plan', body));
  assert.deepEqual(plan.problems, []);
  await ok(t.admin.post('/config/apply', { ...body, stamp: plan.stamp }));
  return plan;
}

test('готовое решение ставится на пустую систему, и счёт из него сразу собирается', async () => {
  const t = await testApp({ empty: true });
  try {
    const body = { templateId: 'documents', publish: true };
    const plan = await apply(t, body);
    assert.deepEqual(plan.warnings.filter((w) => w.kind === 'note'), []);
    assert.deepEqual((await ok<Plan>(t.admin.post('/config/plan', body))).changes, []);
    const { access } = (await loadUser(t.sql, t.admin.id))!;
    const papers = (await ok<PaperItem[]>(t.admin.get('/papers')));
    assert.deepEqual(papers.map((p) => p.name), ['Счёт', 'Акт', 'Договор', 'Этикетка с QR']);
    for (const p of papers) assert.deepEqual(paperIssues(p.def, await loadPaperWorld(t.sql, access)).filter((i) => !i.warn), [], p.name);
    const [process] = await t.sql<{ id: string; draft: ProcessDef; published: number | null }[]>`select id, draft, published from processes where key = 'doc_contract'`;
    assert.ok(process.published);
    assert.deepEqual(checkDef(process.draft, await loadWorld(t.sql, access, process.id)).issues, []);

    const add = async (key: string, data: object) => (await ok(t.admin.post(`/bases/${await t.id('bases', key)}/rows`, { data }))).row.id;
    const client = await add('doc_clients', { dc_name: 'ООО «Ромашка»', dc_tax: '7701234567' });
    const order = await add('doc_orders', { do_name: 'Заказ 7', do_client: [client] });
    await add('doc_items', { di_name: 'Стул', di_order: [order], di_count: 3, di_price: 1_000_000 });
    for (const [i, part] of [[0, 'К оплате: 30 000,00'], [1, 'Всего на сумму 30 000,00'], [2, '1. Предмет договора'], [3, 'Заказ 7']] as const) {
      const d = await makeDoc(t.admin, { paperId: papers[i].id, rowId: order });
      assert.equal(d.status, 'ready', d.error ?? '');
      const text = pdfText(await fileOf(t, d.pdf));
      assert.ok(text.includes(part), `${papers[i].name}: нет «${part}» в\n${text}`);
      if (i < 3) assert.ok(text.includes('ООО «Ромашка»') && text.includes('Стул'), text);
    }
  } finally {
    await t.close();
  }
});

test('выгрузка на другую систему даёт тот же шаблон: ссылки через связи, условия, документ заявки и шаг процесса', async () => {
  const from = await testApp();
  const to = await testApp({ empty: true });
  try {
    const s = await shop(from);
    const rows = { ...s.rows, filter: { match: 'all' as const, items: [{ id: 'c', field: s.items.f.Сумма, op: 'gt' as const, value: 150_000 }] }, order: s.items.f.Товар };
    const def = s.invoice({ open: [`row.${s.orders.f.Клиент}.${s.clients.f.Почта}`] });
    def.blocks = def.blocks.map((b) => (b.kind === 'table' ? { ...b, rows } : b));
    const paperId = await savePaper(from, def, 'Счёт с условием');
    const processId = await publish(from, {
      form: [{ id: 'pf_order', name: 'Заказ', type: 'link', linkBaseId: s.orders.id }],
      steps: [{ id: 'ps_doc', kind: 'paper', paperId, row: 'data.pf_order', format: 'pdf', field: { id: 'pf_file', name: 'Счёт', type: 'file' }, rowField: s.orders.f.Файлы, consent: null }],
    });
    const request: PaperDef = { ...def, source: { kind: 'process', processId }, title: 'Заявка {{req.no}}', open: [], blocks: [{ id: 'a', kind: 'text', text: `{{data.pf_order.${s.orders.f.Клиент}.${s.clients.f.ИНН}}} {{data.pf_order.${s.orders.f.Дата}|long}}`, align: 'left', size: 0 }, { id: 'pic', kind: 'image', file: 'logo', ref: null, width: 30, align: 'left' }] };
    await savePaper(from, request, 'По заявке');

    const doc = await ok<ConfigDoc>(from.admin.post('/config/export', {}));
    const text = JSON.stringify(doc.parts.papers);
    assert.doesNotMatch(text, /[0-9a-f]{8}-[0-9a-f]{4}-/, 'в документе остались id этой системы');
    assert.match(text, /"value":1500/, 'сумма в условии записана в основных единицах');
    await apply(to, { doc, publish: true });
    const back = await ok<ConfigDoc>(to.admin.post('/config/export', {}));
    assert.deepEqual(back.parts.papers, doc.parts.papers);
    assert.deepEqual((back.parts.processes as Record<string, { def: unknown }>), doc.parts.processes);
    assert.ok((await to.sql`select published from processes where name = (select name from processes where draft::text like '%ps_doc%' limit 1)`)[0].published);
  } finally {
    await from.close();
    await to.close();
  }
});
