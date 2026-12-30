import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { testApp, type TestApp } from './helpers.ts';
import { registerHours } from '../src/core/ledger.ts';

let [a, b]: TestApp[] = [];
const PARTS = ['currencies', 'money', 'payroll', 'paySchemes', 'rateSources', 'rateSets'];
const KEY = 'q1w2e3r4t5y6u7i8o9p0';
const ok = <T>(r: { status: number; body: T }): T => {
  assert.ok(r.status < 300, `${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};
const read = async (t: TestApp) => Object.fromEntries(Object.entries((ok(await t.admin.post('/config/export')) as any).parts).filter(([k]) => PARTS.includes(k))) as any;
const plan = async (t: TestApp, body: object) => ok(await t.admin.post('/config/plan', body)) as any;
const apply = async (t: TestApp, body: object) => {
  const p = await plan(t, body);
  assert.deepEqual(p.problems, []);
  return ok(await t.admin.post('/config/apply', { ...body, stamp: p.stamp })) as any;
};
const doc = (parts: object) => ({ doc: { version: 1, parts } });

before(async () => {
  a = await testApp();
  b = await testApp({ empty: true });
  registerHours(async () => ({ hours: 0, waiting: 0 }));
});
after(async () => {
  registerHours(null);
  await a?.close();
  await b?.close();
});

test('схемы оплаты и источники курсов переносятся на пустую систему, секреты нет', async () => {
  const c = a.admin;
  ok(await c.put('/finance/main', { currency: 'USD' }));
  ok(await c.post('/secrets', { name: 'birzha', value: 'значение-секрета-9911' }));
  ok(await b.admin.post('/secrets', { name: 'birzha', value: 'другое значение' }));
  ok(await c.post('/finance/pay-schemes', { name: 'Почасовая', monthly: false, hourly: true, rate: '12,5' }));
  ok(await c.post('/finance/pay-schemes', { name: 'Оклад и часы', monthly: true, hourly: true }));
  const id = ok(await c.post('/finance/rate-sources', { name: 'Биржа', base: 'USDT', quote: 'USD', url: 'https://rates.example/usdt', path: 'data.price', everyMinutes: 1, header: 'Authorization', headerValue: 'Bearer {{secret}}', secret: 'birzha' })).id;
  const main = (await a.sql`select id from rate_sets where key = 'main'`)[0].id;
  ok(await c.patch(`/finance/rate-sets/${main}`, { sources: [id, 'frankfurter'] }));
  ok(await c.put('/finance/payroll-settings', { finalPay: 'payroll' }));

  const from = await read(a);
  assert.deepEqual(from.paySchemes.pochasovaya, { name: 'Почасовая', monthly: false, hourly: true, hourRate: 12.5, currency: 'USD' });
  assert.deepEqual(from.rateSets.main.sources, [`rateSources.${Object.keys(from.rateSources)[0]}`, 'frankfurter']);
  assert.ok(!JSON.stringify(from).includes('9911') && !JSON.stringify(from).includes(id));

  await apply(b, doc(from));
  assert.deepEqual(await read(b), from);
  const again = await plan(b, doc(from));
  assert.deepEqual([again.changes, again.problems], [[], []]);
});

test('ключ, вписанный прямо в адрес, в документ не попадает и при применении не теряется', async () => {
  const id = ok(await a.admin.post('/finance/rate-sources', { name: 'С ключом', base: 'EUR', quote: 'USD', url: `https://rates.example/eur?api_key=${KEY}`, path: 'price' })).id;
  const { rateSources } = await read(a);
  const key = Object.keys(rateSources).find((k) => rateSources[k].name === 'С ключом')!;
  assert.ok(!JSON.stringify(rateSources).includes(KEY));
  await apply(a, doc({ rateSources: { [key]: { ...rateSources[key], everyMinutes: 7 } } }));
  const [s] = await a.sql`select url, every_minutes from rate_sources where id = ${id}`;
  assert.deepEqual([s.url.endsWith(KEY), s.every_minutes], [true, 7]);
  assert.match(JSON.stringify((await plan(b, doc({ rateSources: { [key]: rateSources[key] } }))).problems), /заведите секрет/);
});

test('без учёта времени документ со схемой «за час» объясняет, что не так', async () => {
  registerHours(null);
  const p = await plan(b, doc({ paySchemes: { smena: { name: 'Смена', monthly: false, hourly: true, hourRate: 5 } } }));
  assert.match(JSON.stringify(p.problems), /нет учёта времени/);
});
