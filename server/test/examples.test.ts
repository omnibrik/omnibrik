// Примеры строк в шаблоне: человек видит их до установки, получает по галочке, а откат убирает только нетронутые.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import type { ConfigDoc, Plan } from '@crm/shared/config/doc';
import { agent } from './agent-kit.ts';
import { all, makeKey } from './api-kit.ts';
import { ok, Stand } from './business-kit.ts';
import type { Client } from './helpers.ts';

const stands: Stand[] = [];
const empty = async (): Promise<Stand> => { const s = await Stand.empty(); stands.push(s); return s; };
after(async () => { for (const s of stands) await s.close(); });

const SOLO = { templateId: 'solo_practice' };
const RU = ['Первая встреча', 'Индивидуальное занятие', 'Консультация', 'Короткая встреча'];
const titles = async (s: Stand) => (await s.rows('price_list')).map((r) => r.data.sv_name);
const undo = async (s: Stand, by: Client = s.t.admin): Promise<Plan> => {
  const [{ id }] = (await ok(by.get('/config/history'))).items;
  const plan = await ok<Plan>(by.post('/config/plan', { undo: id }));
  assert.deepEqual(plan.problems, []);
  await ok(by.post('/config/apply', { undo: id, stamp: plan.stamp }));
  return plan;
};

test('список виден до установки, а строки появляются только по галочке и один раз', async () => {
  const s = await empty();
  const seen = await ok<Plan>(s.t.admin.post('/config/plan', SOLO));
  assert.deepEqual(seen.examples, [{ base: 'bases.price_list', name: 'Услуги', rows: RU }]);
  await s.install(SOLO);
  assert.deepEqual(await titles(s), [], 'без галочки строк нет');
  // Строк в базе ещё нет: вторая установка с галочкой их добавит, третья уже нет.
  await s.install({ ...SOLO, examples: true });
  assert.deepEqual(await titles(s), RU);
  const [row] = await s.t.sql`select created_by, owner_id from rows where deleted_at is null order by no limit 1`;
  assert.deepEqual([row.created_by, row.owner_id], [s.t.admin.id, s.t.admin.id], 'их создал тот, кто ставил');
  assert.equal((await s.install({ ...SOLO, examples: true })).examples, undefined);
  assert.equal((await titles(s)).length, 4);
  assert.deepEqual(await s.requests(), [], 'процессы от примеров не запускаются');
  // В базе, где человек уже работает, примерам не место, даже если он всё лишнее удалил.
  const t = await empty();
  await t.install(SOLO);
  await t.add('price_list', { sv_name: 'Своя' });
  await t.install({ ...SOLO, examples: true });
  assert.deepEqual(await titles(t), ['Своя']);
});

test('на английском примеры английские, числа и отметки те же', async () => {
  const s = await empty();
  const say = (url: string, payload: object) => s.t.app.inject({ method: 'POST', url: `/api${url}`, headers: { cookie: s.t.admin.cookie, 'x-crm': '1', 'x-lang': 'en' }, payload });
  const plan = (await say('/config/plan', SOLO)).json() as Plan;
  assert.equal((await say('/config/apply', { ...SOLO, examples: true, stamp: ((await say('/config/plan', { ...SOLO, examples: true })).json() as Plan).stamp })).statusCode, 200);
  const rows = await s.rows('price_list');
  assert.deepEqual(rows.map((r) => r.data.sv_name), plan.examples![0].rows);
  assert.ok(rows.every((r) => !/[а-яё]/i.test(JSON.stringify(r.data))), JSON.stringify(rows.map((r) => r.data)));
  assert.deepEqual(rows.map((r) => [r.data.sv_minutes, r.data.sv_open]), [[60, true], [60, true], [50, true], [30, true]]);
});

test('откат убирает нетронутые примеры, а поправленные и нужные оставляет; откат отката их возвращает', async () => {
  const s = await empty();
  await s.install(SOLO);
  await s.install({ ...SOLO, examples: true });
  const [first, second, third] = await s.rows('price_list');
  await s.edit('price_list', first.id, { sv_price: 5_000_00 });
  const [at] = await s.free((await s.names('visits')).get('vi_at')!, { service: second.id });
  await s.add('visits', { vi_name: 'Анна', vi_service: [second.id], vi_at: at });
  const plan = await undo(s);
  assert.deepEqual(plan.changes.map((c) => [c.kind, c.title, c.lines]), [['remove', 'Примеры в базе «Услуги»', ['Консультация, Короткая встреча']]]);
  assert.ok(plan.warnings.some((w) => w.text.includes('«Первая встреча», «Индивидуальное занятие»')), JSON.stringify(plan.warnings));
  assert.deepEqual(await titles(s), RU.slice(0, 2));
  await undo(s);
  assert.deepEqual((await titles(s)).sort(), [...RU].sort());
  assert.equal((await s.rows('price_list')).find((r) => r.data.sv_name === 'Консультация')!.id, third.id, 'вернулись те же строки, а не новые');
  // Вся установка целиком: примеры уходят вместе с ней, хотя базы, которые ссылаются друг на друга, система оставляет.
  const t = await empty();
  await t.install({ ...SOLO, examples: true });
  assert.ok((await undo(t)).changes.some((c) => c.path === 'bases.price_list.examples' && c.kind === 'remove'));
  assert.deepEqual(await titles(t), []);
});

test('пример со связью находит строку по названию: у одной она одна, у другой их несколько', async () => {
  const s = await empty();
  await s.install({ templateId: 'auto', examples: true });
  const bays = await s.rows('bays');
  const bayOf = new Map((await s.rows('price_list')).map((r) => [r.data.sv_name, ((r.data.aus_bay ?? []) as string[]).map((id) => bays.find((b) => b.id === id)!.data.bay_name)]));
  assert.deepEqual([bayOf.get('Диагностика')!.sort(), bayOf.get('Мойка кузова'), bayOf.get('Сезонная замена колёс')], [['Пост 1', 'Пост 2'], ['Мойка'], ['Шиномонтаж']]);
});

test('права: без права на строки шаблон ставится без примеров, и об этом сказано', async () => {
  const s = await empty();
  await s.install(SOLO);
  // Настройку этот человек меняет, а строк базы не видит.
  const { id: roleId } = await ok(s.t.admin.post('/roles', { name: 'Настройщик' }));
  for (const cap of ['settings', 'bases', 'processes']) await ok(s.t.admin.put('/grants', { roleId, object: 'cap', objectId: cap, rights: true }));
  const setter = await s.t.user({ roles: [] });
  await s.t.sql`insert into user_roles (user_id, role_id) values (${setter.id}, ${roleId})`;
  const doc = { version: 1, parts: { bases: { price_list: {} } }, examples: { price_list: [{ sv_name: 'Чужая' }] } };
  const plan = await ok<Plan>(setter.post('/config/plan', { doc, examples: true }));
  assert.equal(plan.examples, undefined);
  assert.deepEqual(plan.warnings.map((w) => w.text), ['Примеры в базе «Услуги» не появятся: создавать в ней строки вам нельзя']);
  await setter.post('/config/apply', { doc, examples: true, stamp: plan.stamp });
  assert.deepEqual(await titles(s), []);
});

test('негодный пример в файле называется до установки', async () => {
  const s = await empty();
  const doc = (examples: unknown): ConfigDoc => ({ version: 1, parts: { bases: { things: { name: 'Вещи', icon: 'package', fields: { tn_name: { name: 'Название', type: 'text' }, tn_count: { name: 'Сколько', type: 'number' } } } } }, examples }) as never;
  const problems = async (examples: unknown) => { const r = await s.t.admin.post('/config/plan', { doc: doc(examples), examples: true }); return r.status === 200 ? (r.body as Plan).problems.map((p) => p.text).join() : `${r.status} ${JSON.stringify(r.body)}`; };
  assert.match(await problems({ things: [{ tn_none: 'x' }] }), /tn_none/);
  assert.notEqual(await problems({ things: 'мусор' }), '');
  assert.notEqual(await problems({ things: Array.from({ length: 1000 }, (_, i) => ({ tn_name: `№ ${i}` })) }), '');
  assert.equal(await problems({ things: [{ tn_name: 'Стул', tn_count: 3 }] }), '');
  // Свой шаблон хранит примеры вместе с настройкой.
  await s.install({ doc: doc({ things: [{ tn_name: 'Стул', tn_count: 3 }] }), examples: true });
  assert.deepEqual((await s.rows('things')).map((r) => [r.data.tn_name, r.data.tn_count]), [['Стул', 3]]);
});

test('ИИ-агент и внешняя программа ставят с тем же выбором', async () => {
  const s = await empty();
  const full = await agent(s.t, s.t.admin, { scopes: all('write', 'config', 'bases'), extras: ['roles', 'publish'] });
  const plan = await full.ok('plan_config', { template: 'solo_practice' });
  assert.deepEqual(plan.examples[0].rows, RU);
  const bare = await agent(s.t, s.t.admin, { scopes: all('write', 'config'), extras: ['roles', 'publish'] });
  assert.equal((await bare.ok('plan_config', { template: 'solo_practice' })).changes.some((c: string) => JSON.stringify(c).includes('Примеры')), false, 'ключ без строк ставит без примеров');
  const key = await makeKey(s.t, s.t.admin, { scopes: all('write', 'config', 'bases'), extras: ['roles', 'publish'] });
  const p = await key.ok('config.plan', { template: 'solo_practice', examples: true });
  assert.deepEqual(p.examples[0].rows, RU);
  await key.ok('config.apply', { template: 'solo_practice', examples: true, stamp: p.stamp });
  assert.deepEqual(await titles(s), RU);
});
