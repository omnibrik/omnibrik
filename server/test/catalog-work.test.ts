// Процессы каталога в работе: то, что обещает карточка, происходит и тогда, когда человек сделал не так, как задумал автор.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, test } from 'node:test';
import { addDays } from '@crm/shared/report';
import { ourToday } from '@crm/shared/zone';
import type { CatalogAnswers, CatalogMade, CatalogPlan } from '@crm/shared/config/catalog';
import type { ConfigDoc, Plan } from '@crm/shared/config/doc';
import { checkDef } from '@crm/shared/publish';
import { loadUser } from '../src/core/access.ts';
import { dateTick } from '../src/modules/engine/dates.ts';
import { loadWorld } from '../src/modules/processes/world.ts';
import { testApp, type TestApp } from './helpers.ts';

const old = JSON.parse(readFileSync(resolve(import.meta.dirname, 'templates-1.3.0.json'), 'utf8')) as Record<string, ConfigDoc>;
const stands: TestApp[] = [];
const stand = async (): Promise<TestApp> => { const t = await testApp({ empty: true }); stands.push(t); return t; };
// Каждая система держит свои соединения с базой: оставить их открытыми до конца файла значит однажды занять все.
afterEach(async () => { for (const t of stands.splice(0)) await t.close(); });

const ok = async <T = any>(r: Promise<{ status: number; body: T }>): Promise<T> => {
  const { status, body } = await r;
  assert.ok(status < 300, `${status} ${JSON.stringify(body)}`);
  return body;
};
async function install(t: TestApp, target: object): Promise<void> {
  const p = await ok<Plan>(t.admin.post('/config/plan', { publish: true, ...target }));
  assert.deepEqual(p.problems, []);
  await ok(t.admin.post('/config/apply', { publish: true, ...target, stamp: p.stamp }));
}
/** Из каталога, сразу опубликован, все роли у администратора. */
async function work(t: TestApp, id: string, body: CatalogAnswers = {}): Promise<CatalogMade & { plan: CatalogPlan }> {
  const p = await ok<CatalogPlan>(t.admin.post(`/catalog/${id}/plan`, body));
  assert.deepEqual(p.plan.problems, []);
  const made = await ok<CatalogMade>(t.admin.post(`/catalog/${id}/create`, { ...body, stamp: p.plan.stamp }));
  const [{ draft_rev: rev }] = await t.sql`select draft_rev from processes where id = ${made.id}`;
  await ok(t.admin.post(`/processes/${made.id}/publish`, { rev }));
  await t.sql`insert into user_roles (user_id, role_id) select ${t.admin.id}, id from roles on conflict do nothing`;
  return { ...made, plan: p };
}
const baseId = async (t: TestApp, key: string): Promise<string> => (await t.sql`select object_id as id from config_keys where scope = 'bases' and key = ${key}`)[0].id;
/** Строка по ключам полей документа. */
async function keyed(t: TestApp, base: string, data: Record<string, unknown>): Promise<Record<string, unknown>> {
  const ids = new Map((await t.sql<{ key: string; id: string }[]>`select key, object_id as id from config_keys where scope = ${`bases/${await baseId(t, base)}/fields`}`).map((r) => [r.key, r.id]));
  return Object.fromEntries(Object.entries(data).map(([k, v]) => [ids.get(k)!, v]));
}
const add = async (t: TestApp, base: string, data: Record<string, unknown>): Promise<{ id: string; version: number }> => (await ok(t.admin.post(`/bases/${await baseId(t, base)}/rows`, { data: await keyed(t, base, data) }))).row;
const rows = async (t: TestApp, base: string) => (await t.sql<{ id: string; data: Record<string, any> }[]>`select id, data from rows where base_id = ${await baseId(t, base)} and deleted_at is null order by created_at`);
const requests = async (t: TestApp) => (await t.sql<{ status: string }[]>`select status from requests order by created_at`).map((r) => r.status);

test('оплата пришла: доход записывается один раз, даже если дату человек вписал сам', async () => {
  const t = await stand();
  await work(t, 'payment_in');
  const change = async (row: { id: string }, data: Record<string, unknown>) => {
    const [{ version }] = await t.sql`select version from rows where id = ${row.id}`;
    await ok(t.admin.patch(`/rows/${row.id}`, { version, data: await keyed(t, 'payments', data) }));
    await t.settle();
  };
  const sums = async () => (await t.sql`select amount from operations order by created_at`).map((r) => r.amount);
  const first = await add(t, 'payments', { pm_what: 'Аренда', pm_sum: 500_000 });
  await t.settle();
  assert.deepEqual(await sums(), []);
  await change(first, { pm_status: 'paid', pm_paid: '2026-12-01' });
  assert.deepEqual(await sums(), [500_000]);
  const [{ data }] = await rows(t, 'payments');
  assert.equal(data[Object.keys(await keyed(t, 'payments', { pm_paid: 0 }))[0]], '2026-12-01', 'вписанный день остаётся');
  // Правят оплаченное, снимают и снова ставят отметку: второго дохода нет.
  await change(first, { pm_what: 'Аренда за май' });
  await change(first, { pm_status: 'wait' });
  await change(first, { pm_status: 'paid' });
  assert.deepEqual(await sums(), [500_000]);
  // Сразу оплаченная строка без даты: день ставит процесс.
  await add(t, 'payments', { pm_what: 'Предоплата', pm_sum: 100, pm_status: 'paid' });
  await t.settle();
  assert.deepEqual(await sums(), [500_000, 100]);
  const day = Object.keys(await keyed(t, 'payments', { pm_paid: 0 }))[0];
  assert.match((await rows(t, 'payments'))[1].data[day], /^\d{4}-\d\d-\d\d$/);
});

async function lead(t: TestApp, id: string, name: string, phone: string): Promise<void> {
  const [{ token }] = await t.sql`select token from process_links where process_id = ${id}`;
  const r = await t.app.inject({ method: 'POST', url: `/api/start/${token}`, payload: { data: { ln_name: name, ln_phone: phone } } });
  assert.ok(r.statusCode < 300, r.body);
  await t.settle();
}
const agreed = async (t: TestApp) => {
  const [task] = await ok(t.admin.get('/tasks?tab=tasks'));
  await ok(t.admin.post(`/tasks/${task.id}/complete`, { data: { ln_said: 'won' } }));
  await t.settle();
};
test('заявка с сайта: кто обращался раньше, вторым клиентом не становится', async () => {
  for (const [doc, clients] of [[null, 'clients'], [old.shop, 'clients'], [old.workshop, 'ws_clients']] as const) {
    const t = await stand();
    if (doc) await install(t, { doc });
    const made = await work(t, 'lead_new');
    // Телефон без повторов процесс не пугает: сначала он ищет.
    assert.deepEqual(made.plan.notes, []);
    for (const name of ['Иван Петров', 'Иван']) { await lead(t, made.id, name, '+77010000001'); await agreed(t); }
    await lead(t, made.id, 'Мария', '+77010000002');
    await agreed(t);
    assert.deepEqual(await requests(t), ['done', 'done', 'done']);
    assert.equal((await rows(t, clients)).length, 2);
  }
});

test('о том, что помешает в своей базе, говорят до создания', async () => {
  const t = await stand();
  await install(t, { doc: old.agency });
  const { id } = await ok(t.admin.post('/bases', { name: 'Заявки', icon: 'inbox' }));
  await ok(t.admin.post(`/bases/${id}/fields`, { name: 'Город', type: 'text', required: true }));
  await ok(t.admin.post(`/bases/${id}/fields`, { name: 'Источник', type: 'list', required: true, options: [{ label: 'Сайт' }], initial: null }));
  const p = await ok<CatalogPlan>(t.admin.post('/catalog/lead_new/plan', {}));
  assert.equal(p.notes.length, 3, p.notes.join('\n'));
  assert.ok(p.notes.some((n) => n.includes('«Клиенты»') && n.includes('«Клиент» без повторов')), p.notes.join('\n'));
  assert.ok(p.notes.some((n) => n.includes('«Заявки»') && n.includes('обязательно поле «Город»')));
  // Замечание остаётся и в черновике: его видит «Проверить», а публикации оно не мешает.
  const made = await work(t, 'lead_new');
  const { access } = (await loadUser(t.sql, t.admin.id))!;
  const { issues } = checkDef((await t.sql`select draft from processes where id = ${made.id}`)[0].draft, await loadWorld(t.sql, access, made.id));
  assert.deepEqual(issues.map((i) => [!!i.warn, /«(.+?)»/.exec(i.text)![1]]), [[true, 'Город'], [true, 'Источник']]);
  // Другой процесс, который ждёт новых строк этой базы.
  const u = await stand();
  await install(u, { doc: old.p2p });
  const q = await ok<CatalogPlan>(u.admin.post('/catalog/lead_new/plan', { use: { 'bases.clients': 'p2p_clients' } }));
  assert.ok(q.notes.some((n) => n.includes('«Проверка клиента»')) && q.notes.some((n) => n.includes('«Имя или ник» без повторов')), q.notes.join('\n'));
});

test('срок внесли поздно: задача приходит сразу, а не пропадает', async () => {
  const t = await stand();
  const made = await work(t, 'date_remind');
  const day = (n: number) => addDays(ourToday(), n);
  await t.sql`update date_checks set until = now() where process_id = ${made.id}`;
  await add(t, 'deadlines', { tm_what: 'Аренда', tm_until: day(5) });
  await add(t, 'deadlines', { tm_what: 'Страховка', tm_until: day(40) });
  await add(t, 'deadlines', { tm_what: 'Лицензия', tm_until: day(-3) });
  for (let i = 0; i < 3; i++) await dateTick(t.sql);
  await t.settle();
  const titles = async () => (await t.sql`select title from requests order by created_at`).map((r) => r.title);
  assert.equal((await ok(t.admin.get('/tasks?tab=tasks'))).length, 1);
  assert.deepEqual(await titles(), ['Скоро закончится: Аренда']);
  // Старый долг, который внесли только сейчас: менеджер узнаёт о нём сразу, один раз.
  await work(t, 'payment_late');
  await add(t, 'payments', { pm_what: 'Долг с весны', pm_sum: 100, pm_until: day(-200) });
  await add(t, 'payments', { pm_what: 'Закрыли тогда же', pm_sum: 100, pm_until: day(-100), pm_status: 'paid' });
  for (let i = 0; i < 3; i++) await dateTick(t.sql);
  await t.settle();
  assert.match((await titles()).slice(1).join(), /^Не оплачено: Долг с весны, [^,]+$/);
});

test('склад: товар без цены не сохранить, а в базе, которая была раньше, продажа останавливается до списания', async () => {
  const t = await stand();
  await install(t, { templateId: 'stock' });
  const bad = await t.admin.post(`/bases/${await baseId(t, 'goods')}/rows`, { data: await keyed(t, 'goods', { gd_name: 'Чай' }) });
  assert.equal(bad.status, 400);
  const u = await stand();
  await install(u, { doc: old.shop });
  await install(u, { templateId: 'stock' });
  await u.sql`insert into user_roles (user_id, role_id) select ${u.admin.id}, id from roles on conflict do nothing`;
  const tea = await add(u, 'goods', { sg_name: 'Чай', sg_stock: 10 });
  const sale = (await u.sql`select id from processes where key = 'stock_sale'`)[0].id;
  await ok(u.admin.post(`/processes/${sale}/start`, { data: { sa_goods: [tea.id], sa_count: 2, sa_way: 'here' } }));
  await u.settle();
  assert.deepEqual((await u.sql`select status, result, error from requests`).map((r) => [r.status, r.result, r.error]), [['failed', 'У товара нет цены', null]]);
  assert.deepEqual([(await rows(u, 'goods'))[0].data[Object.keys(await keyed(u, 'goods', { sg_stock: 0 }))[0]], (await rows(u, 'stock_moves')).length, (await u.sql`select 1 from operations`).length], [10, 0, 0]);
});
