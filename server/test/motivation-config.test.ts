import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { emptyCommission } from '@crm/shared/motivation';
import { testApp, type TestApp } from './helpers.ts';
import { all, makeKey } from './api-kit.ts';
import { close, DEAL, ok, publish } from './motivation-kit.ts';
import { getPart } from '../src/modules/config/registry.ts';
import { loadWorkdays, zoned } from '../src/modules/engine/time.ts';

let [a, b]: TestApp[] = [];
const PARTS = ['gradeLines', 'grades', 'commissionRules', 'promotionRules'];
const read = async (t: TestApp) => Object.fromEntries(Object.entries((ok<any>(await t.admin.post('/config/export'))).parts).filter(([k]) => PARTS.includes(k))) as any;
const plan = async (t: TestApp, body: object) => ok<any>(await t.admin.post('/config/plan', body));

before(async () => {
  a = await testApp();
  b = await testApp({ empty: true });
});
after(async () => {
  await a?.close();
  await b?.close();
});

test('ключ API проверяет правило без имён и сумм людей, а включает его только человек', async () => {
  const c = a.admin;
  ok(await c.put('/finance/main', { currency: 'KZT' }));
  await a.settle();
  const deal = await publish(a, 'Разовая сделка', DEAL);
  await close(a, c, deal, { cur: 'KZT', sum: '5000' });
  ok(await c.post('/motivation/rules', { name: 'Черновик', def: { ...emptyCommission(), processes: [deal], of: ['data.sum'], rate: 10 } }));
  const key = await makeKey(a, c, { scopes: all('read', 'motivation') });
  assert.deepEqual((await key.ok('motivation.rules')).items.map((r: any) => [r.name, r.active, r.broken]), [['Черновик', false, null]]);
  // Месяц по часам компании: в последний вечер месяца по Гринвичу у неё уже следующий.
  const month = zoned(new Date(), (await loadWorkdays(a.sql)).timezone).date.slice(0, 7);
  const r = await key.ok('motivation.check', { rule: 'черновик', month });
  assert.deepEqual([r.matched, r.people, r.totals], [1, 1, [{ currency: 'KZT', amount: 500 }]]);
  assert.ok(!JSON.stringify(r).includes('Администратор'));
  assert.equal((await (await makeKey(a, c, { scopes: all('read', 'people') })).call('motivation.check', { rule: 'Черновик' })).status, 403);

  const human = (part: string, before: object | undefined, after: object | undefined) => !!getPart(part)!.human?.(before, after);
  assert.deepEqual([human('commissionRules', undefined, { active: false }), human('commissionRules', { active: false }, { active: true }), human('commissionRules', { active: true }, undefined), human('grades', { hourRate: null }, { hourRate: 5 }), human('grades', { hourRate: 5 }, { hourRate: 5 })], [false, true, true, true, false]);
  await a.sql`update commission_rules set archived_at = now()`;
  await a.sql`update processes set archived_at = now() where id = ${deal}`;
});

test('уровни, правила комиссий и повышений переносятся на пустую систему, повтор ничего не меняет', async () => {
  const c = a.admin;
  ok(await c.put('/finance/main', { currency: 'KZT' }));
  await a.settle();
  const person = await a.user({ roles: ['junior'], name: 'Секретный Человек' });
  const base = await a.id('bases', 'orders');
  // Процесс от строки базы: в правиле стоят и поля формы, и поля строки, у которых в документе ключи вместо id.
  const field = ok<any>(await c.post(`/bases/${base}/fields`, { name: 'Маржа', type: 'money' })).id;
  const deal = await publish(a, 'Быстрая сделка', { ...DEAL, start: { kind: 'row', baseId: base, on: 'create', filter: { match: 'all', items: [] } } as never });
  const line = ok<any>(await c.post('/motivation/lines', { name: 'Джуны', about: 'Кто только пришёл', roleId: await a.id('roles', 'junior') })).id;
  const grade = async (name: string, more = {}) => ok<any>(await c.post('/motivation/grades', { lineId: line, name, ...more })).id;
  const [senior, first] = [await grade('Старший', { color: 'violet', hourRate: '2500' }), await grade('Джун', { hourRate: 3, hourCurrency: 'USDT' })];
  ok(await c.put('/motivation/grades/order', { ids: [first, senior] }));
  const def = {
    ...emptyCommission(), processes: [deal], kinds: [await a.id('process_kinds', 'sales')], of: [`row.${field}`, 'data.sum'], rate: 1, lineId: line, rates: { [senior]: 1.5, [first]: 1.2 }, limit: 100_000, from: '2026-01-01',
    filter: { match: 'all', items: [{ id: 'm', field: `row.${field}`, op: 'gt', value: 50_000 }, { id: 's', field: 'data.size', op: 'eq', value: 'big' }] },
  };
  const rule = ok<any>(await c.post('/motivation/rules', { name: 'За сделку', def })).id;
  ok(await c.post(`/motivation/rules/${rule}/on`));
  ok(await c.post('/motivation/rules', { name: 'Формула', def: { ...emptyCommission(), processes: [deal], how: 'formula', expr: `{row.${field}} * {rate} / 100`, rate: 2, who: 'step', steps: ['do'] } }));
  const next = ok<any>(await c.post('/motivation/promotions', { fromId: first, toId: senior, match: 'any', period: 'days90', items: [{ metric: 'sum', value: 1_000_000, processes: [deal], of: [`row.${field}`] }, { metric: 'late', value: 5 }], waitDays: 14 })).id;
  ok(await c.post(`/motivation/promotions/${next}/on`));

  const from = await read(a);
  const text = JSON.stringify(from);
  assert.ok(![field, deal, line, senior, person.id, 'Секретный'].some((x) => text.includes(x)), 'ни id, ни людей в документе нет');
  const [paid] = Object.values<any>(from.commissionRules);
  const key = paid.of[0];
  assert.match(key, /^row\.marzha/);
  assert.deepEqual([paid.processes, paid.line, paid.rates, paid.filter.items[0].field, paid.filter.items[0].value], [['processes.bystraya_sdelka'], 'gradeLines.dzhuny', [{ grade: 'grades.dzhun', rate: 1.2 }, { grade: 'grades.starshiy', rate: 1.5 }], key, 500]);
  assert.equal(Object.values<any>(from.commissionRules)[1].formula, `{${key}} * {rate} / 100`);
  assert.deepEqual(Object.keys(from.grades), ['dzhun', 'starshiy']);
  assert.deepEqual(from.promotionRules, { [Object.keys(from.promotionRules)[0]]: { name: 'Джун → Старший', from: 'grades.dzhun', to: 'grades.starshiy', active: true, match: 'any', period: 'days90', process: 'processes.promotion', waitDays: 14, items: [
    { metric: 'sum', value: 1_000_000, as: 'doer', processes: ['processes.bystraya_sdelka'], kinds: [], of: [key] }, { metric: 'late', value: 5, as: 'doer', processes: [], kinds: [], of: [] },
  ] } });

  const whole = ok<any>(await a.admin.post('/config/export'));
  const publishAll = Object.keys(whole.parts.processes).map((k) => `processes.${k}`);
  const body = { doc: whole, publish: publishAll };
  const p = await plan(b, body);
  assert.deepEqual(p.problems, []);
  ok(await b.admin.post('/config/apply', { ...body, stamp: p.stamp }));
  await b.settle();
  assert.deepEqual(await read(b), from);
  assert.deepEqual((await plan(b, body)).changes, []);
  assert.deepEqual((await b.sql`select active from commission_rules order by position`).map((r) => r.active), [true, false]);

  // Правка документом: новая ставка становится новой версией, снятое с документа уходит в архив.
  const edit = { doc: { version: 1, parts: { commissionRules: { [Object.keys(from.commissionRules)[0]]: { rate: 4 } } }, remove: [`commissionRules.${Object.keys(from.commissionRules)[1]}`] } };
  const e = await plan(b, edit);
  assert.match(JSON.stringify(e.changes), /Ставка: 1 → 4/);
  ok(await b.admin.post('/config/apply', { ...edit, stamp: e.stamp }));
  assert.deepEqual((await b.sql`select version, archived_at is null as live from commission_rules order by position`).map((r) => [r.version, r.live]), [[2, true], [1, false]]);
});
