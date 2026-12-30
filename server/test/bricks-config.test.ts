// Новые шаги, старты и условия полей переезжают в пустую систему документом настройки без потерь.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { ConfigDoc, Plan } from '@crm/shared/config/doc';
import { everything } from '@crm/shared/fields';
import { emptyDef, type ProcessDef, type Step } from '@crm/shared/process';
import { each, makeBase, ok, publish, testApp, when, type TestApp } from './bricks-kit.ts';
import { sealSecret } from '../src/core/security.ts';

let a: TestApp;
let b: TestApp;
before(async () => {
  a = await testApp();
  b = await testApp({ empty: true });
  for (const t of [a, b]) await t.sql`insert into secrets (name, value) values ('Ключ кассы', ${sealSecret('тайна')})`;
});
after(async () => {
  await a?.close();
  await b?.close();
});

test('документ настройки: собранное руками на другой системе становится тем же самым', async () => {
  const [{ id: rates }] = await a.sql<{ id: string }[]>`select id from rate_sets where key = 'main'`;
  const base = await makeBase(a, { Имя: { type: 'text' }, Вид: { type: 'list', options: [{ id: '', label: 'Человек' }, { id: '', label: 'Компания' }] }, Остаток: { type: 'number' }, Валюта: { type: 'currency' }, Долг: { type: 'money', currencyField: 'Валюта' }, Конец: { type: 'date' } });
  const kinds = (await ok(a.admin.get(`/bases/${base.id}`))).fields.find((f: any) => f.id === base.f.Вид).options;
  const company = when(base.f.Вид, 'eq', kinds[1].id);
  await ok(a.admin.post(`/bases/${base.id}/fields`, { name: 'Реквизиты', type: 'text', showWhen: company, requiredWhen: { ...company, items: [...company.items, { id: 'd', field: base.f.Остаток, op: 'gt', value: '1,5' }] } }));
  const step = (id: string, label: string, steps: Step[] = []) => ({ id, label, rule: null, steps });
  const def: Partial<ProcessDef> = {
    start: { kind: 'date', baseId: base.id, field: base.f.Конец, shift: { n: 2, unit: 'week', dir: 'after' }, time: '08:30', yearly: true, filter: company },
    form: [{ id: 'way', name: 'Способ', type: 'list', options: [{ id: 'x', label: 'Почта' }, { id: 'y', label: 'Курьер' }] }, { id: 'where', name: 'Куда', type: 'text', showWhen: when('way', 'eq', 'y'), requiredWhen: when('way', 'eq', 'y') }],
    steps: [
      { id: 'sum', kind: 'total', baseId: base.id, filter: company, op: 'sum', of: base.f.Долг, field: { id: 'debt', name: 'Долги', type: 'money', currency: 'USD' }, rates: { setId: rates } },
      { id: 'new', kind: 'total', baseId: base.id, filter: everything, op: 'last', of: base.f.Имя, order: base.f.Конец, field: { id: 'fresh', name: 'Последний', type: 'text' } },
      each({ id: 'all', baseId: base.id, filter: company, order: base.f.Остаток, orderDesc: true, limit: 50, sum: `step.all.${base.f.Долг}`, rates: { setId: null }, steps: [
        { id: 'take', kind: 'record', op: 'update', baseId: base.id, target: 'step:all', filter: everything, set: [{ fieldId: base.f.Остаток, op: 'sub', value: { ref: `step.all.${base.f.Остаток}` }, min: { value: 0 } }], branches: [step('yes', 'Хватило'), step('no', 'Не хватило')] },
      ] }),
      { id: 'send', kind: 'http', method: 'POST', url: 'https://pay.test/{{step.paid.url}}', headers: [], body: '{{step.all.@sum}}', secret: null, save: [], onError: 'stop' },
      { id: 'paid', kind: 'answer', accept: [{ path: 'status', op: 'eq', value: 'paid' }, { path: 'sum', op: 'gte', value: { ref: 'data.debt' } }], save: [{ path: 'data.id', field: { id: 'bill', name: 'Счёт', type: 'text' } }], sign: { secret: 'Ключ кассы', header: 'X-Sign', algo: 'sha512' }, due: { n: 2, unit: 'day' }, branches: [step('came', 'Ответ пришёл'), step('late', 'Не ответили')] },
      { id: 'luck', kind: 'condition', question: 'Проверить?', branches: [{ ...step('some', 'Да'), share: { expr: `если({row.${base.f.Остаток}} > 5; 100; 10)` } }, step('rest', 'Нет')] },
    ],
  };
  await publish(a, def);
  await publish(a, { ...emptyDef(), start: { kind: 'schedule', every: 'min', day: 1, time: '00:00', n: 15, days: [1, 3, 5] }, steps: [{ id: 'e', kind: 'end', label: 'Готово', outcome: 'ok' }] });
  await publish(a, { ...emptyDef(), start: { kind: 'schedule', every: 'month', day: 1, time: '10:00', last: true, workdays: true }, steps: [{ id: 'e', kind: 'end', label: 'Готово', outcome: 'ok' }] });

  const doc: ConfigDoc = await ok(a.admin.post('/config/export', {}));
  const text = JSON.stringify(doc);
  for (const id of [base.id, rates]) assert.ok(!text.includes(id), 'в документе адреса, а не id этой системы');
  const plan = await ok<Plan>(b.admin.post('/config/plan', { doc, publish: true }));
  assert.deepEqual([plan.problems, plan.warnings.filter((w) => w.kind === 'loss')], [[], []]);
  await ok(b.admin.post('/config/apply', { doc, publish: true, stamp: plan.stamp }));

  const again: ConfigDoc = await ok(b.admin.post('/config/export', {}));
  assert.deepEqual([again.parts.processes, again.parts.bases], [doc.parts.processes, doc.parts.bases]);
  assert.deepEqual((await ok<Plan>(b.admin.post('/config/plan', { doc, publish: true }))).changes, []);

  // Условие поля работает и там: компании реквизиты нужны, человеку их не сохранят.
  const [{ name }] = await a.sql<{ name: string }[]>`select name from bases where id = ${base.id}`;
  const [{ id: there }] = await b.sql<{ id: string }[]>`select id from bases where name = ${name}`;
  const { fields } = await ok(b.admin.get(`/bases/${there}`));
  const [kind, left, papers] = ['Вид', 'Остаток', 'Реквизиты'].map((x) => fields.find((f: any) => f.name === x));
  const row = (label: string, more: object) => b.admin.post(`/bases/${there}/rows`, { data: { [kind.id]: kind.options.find((o: any) => o.label === label).id, ...more } });
  const bare = await row('Компания', { [left.id]: '2' });
  assert.deepEqual([bare.status, Object.keys(bare.body.error.fields)], [400, [papers.id]]);
  assert.equal((await ok(row('Человек', { [papers.id]: 'лишнее' }))).row.data[papers.id], undefined);
});
