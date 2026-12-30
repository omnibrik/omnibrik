// В карточке строки видны все заявки, где её назвали: выбрали в поле, создали или нашли шагом. Спрятанное в заявке через карточку не узнать.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { everything } from '@crm/shared/fields';
import type { FormField, RecordStep } from '@crm/shared/process';
import { add, base, end, hire, ok, openBase, openProcess, publish, role, start, starter, task, testApp, work, type Client, type TestApp } from './accept-kit.ts';

let t: TestApp;
let clients: { id: string; f: Record<string, string> };
let repairs: { id: string; f: Record<string, string> };
let kindId: string;
before(async () => {
  t = await testApp();
  clients = await base(t, 'Клиенты мастерской', { Телефон: { type: 'phone' } });
  repairs = await base(t, 'Ремонты мастерской', { Клиент: { type: 'link', linkBaseId: clients.id } });
  kindId = (await ok(t.admin.post('/kinds', { name: 'Мастерская', icon: 'wrench', color: 'teal', about: '' }))).id;
});
after(() => t.close());

const client = (name: string) => add(t.admin, clients.id, { [clients.f.Название]: name });
const seen = async (who: Client, rowId: string): Promise<string[]> => (await ok<{ items: { id: string }[] }>(who.get(`/requests?rowId=${rowId}`))).items.map((r) => r.id).sort();
const who: FormField = { id: 'client', name: 'Клиент', type: 'link', required: true, linkBaseId: '' };
const form = (more: Partial<FormField> = {}): FormField[] => [{ ...who, linkBaseId: clients.id, ...more }, { id: 'what', name: 'Что сломалось', type: 'text' }];
const create = (): RecordStep => ({ id: 'add', kind: 'record', op: 'create', baseId: repairs.id, target: 'filter', filter: everything, set: [{ fieldId: repairs.f.Название, value: { value: 'Ремонт' } }, { fieldId: repairs.f.Клиент, value: { ref: 'data.client' } }] });
const repair = (name: string, more: Partial<FormField> = {}) => publish(t, name, kindId, { form: form(more), steps: [create(), task('fix', starter, 'чинит'), end('end', 'Готово')] });

test('заявка видна и у клиента, которого выбрали в форме, и у строки, которую создал её шаг', async () => {
  const process = await repair('Ремонт');
  const [anna, boris] = [await client('Анна'), await client('Борис')];
  const mine = await start(t.admin, process, { client: [anna] });
  const other = await start(t.admin, process, { client: [boris] });
  const fromCard = await start(t.admin, process, { client: [boris] }, { rowId: anna });
  await t.settle();
  assert.deepEqual(await seen(t.admin, anna), [mine, fromCard].sort(), 'выбранная в поле и запущенная из карточки');
  assert.deepEqual(await seen(t.admin, boris), [other, fromCard].sort());
  const [made] = await t.sql<{ id: string }[]>`select steps -> 'add' ->> 'rowId' as id from requests where id = ${mine}`;
  assert.deepEqual(await seen(t.admin, made.id), [mine], 'строка, которую создал шаг');
});

test('чужую заявку через карточку не увидеть, а закрытое поле не выдаёт связь', async () => {
  const roleId = await role(t, 'Приёмщик мастерской');
  await openBase(t, roleId, clients.id, { view: 'all' });
  const [open, shut] = [await repair('Ремонт открытый'), await repair('Ремонт с тайной', { see: { who: [{ who: 'starter', show: 'full' }], rest: 'none' } })];
  const own = await repair('Ремонт только своё');
  await openProcess(t, roleId, open, { start: true, watch: 'all' });
  await openProcess(t, roleId, shut, { start: true, watch: 'all' });
  await openProcess(t, roleId, own, { start: true, watch: 'own' });
  const lina = await hire(t, 'Лина', ['Приёмщик мастерской']);
  const vera = await client('Вера');
  const [a, b, c] = [await start(t.admin, open, { client: [vera] }), await start(t.admin, shut, { client: [vera] }), await start(t.admin, own, { client: [vera] })];
  const [d, e] = [await start(lina, shut, { client: [vera] }), await start(lina, own, { client: [vera] })];
  await t.settle();
  assert.deepEqual(await seen(t.admin, vera), [a, b, c, d, e].sort());
  assert.deepEqual(await seen(lina, vera), [a, d, e].sort(), 'b: поле спрятано, c: чужая заявка');
  // Строка, которую создал шаг заявки с тайной, тоже её не выдаёт.
  const [made] = await t.sql<{ id: string }[]>`select steps -> 'add' ->> 'rowId' as id from requests where id = ${b}`;
  assert.deepEqual(await seen(lina, made.id), []);
  assert.deepEqual(await seen(t.admin, made.id), [b]);
});

test('связь следует за заявкой: поле поменяли на шаге, строки объединили, строку стёрли', async () => {
  const process = await publish(t, 'Смена клиента', kindId, { form: form(), steps: [task('fix', starter, 'уточняет', { form: [{ ...who, linkBaseId: clients.id }] }), task('done', starter, 'чинит'), end('end', 'Готово')] });
  const [glen, dora, twin] = [await client('Глен'), await client('Дора'), await client('Дора вторая')];
  const id = await start(t.admin, process, { client: [glen] });
  await t.settle();
  await work(t, t.admin, id, { client: [twin] });
  assert.deepEqual(await seen(t.admin, glen), [], 'выбрали другого клиента');
  assert.deepEqual(await seen(t.admin, twin), [id]);

  await ok(t.admin.post(`/rows/${dora}/merge`, { other: twin }));
  await t.settle();
  assert.deepEqual(await seen(t.admin, dora), [id], 'после объединения заявка у главной строки');

  await ok(t.admin.put('/choices/rowErase', { value: 'admin' }));
  await ok(t.admin.del(`/rows/${dora}`));
  const early = await t.admin.post(`/rows/${dora}/erase`);
  assert.equal(early.status, 409, 'клиента идущей заявки из корзины не стереть');
  assert.match(early.body.error.message, /идёт заявка/);
  await work(t, t.admin, id);
  await ok(t.admin.post(`/rows/${dora}/erase`));
  assert.equal((await t.sql`select 1 from request_rows where row_id = ${dora}`).length, 0);
});

test('массовый запуск ставит в поле саму строку, у каждой заявки свою', async () => {
  const process = await repair('Ремонт пачкой');
  const ids = [await client('Первый'), await client('Второй'), await client('Третий')];
  const r = await ok(t.admin.post(`/processes/${process}/start-many`, { rowIds: ids, data: { what: 'Осмотр' }, own: 'client' }));
  assert.equal(r.done.length, 3, JSON.stringify(r.failed));
  await t.settle();
  for (const { rowId, requestId } of r.done) {
    const [q] = await t.sql`select data from requests where id = ${requestId}`;
    assert.deepEqual(q.data.client, [rowId]);
    assert.deepEqual(await seen(t.admin, rowId), [requestId]);
  }
});

test('большая база: шаг заявки находит её строки по указателю, а не перечитывает всю таблицу', async () => {
  await t.sql`insert into rows (base_id, no, data) select ${clients.id}, 1000000 + i, '{}' from generate_series(1, 20000) i`;
  await t.sql`analyze rows`;
  const process = await repair('Ремонт в большой базе');
  const dina = await client('Дина');
  const id = await start(t.admin, process, { client: [dina] });
  await t.settle();
  const scans = await t.sql.begin(async (tx) => {
    const count = async () => Number((await tx`select seq_scan from pg_stat_xact_user_tables where relname = 'rows'`)[0]?.seq_scan ?? 0);
    const was = await count();
    await tx`update requests set steps = steps || '{"later": {"n": 1}}', data = data || '{"what": "Экран"}' where id = ${id}`;
    return (await count()) - was;
  });
  assert.equal(scans, 0);
  assert.deepEqual(await seen(t.admin, dina), [id]);
});
