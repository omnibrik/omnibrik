import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { testApp, type Client, type TestApp } from './helpers.ts';
import { bad } from '../src/core/errors.ts';
import { rateNow } from '../src/core/rates.ts';
import { parseEcb, providers, ratesIdle, type Prices } from '../src/modules/finance/providers.ts';

let t: TestApp;
let dir: Client;
let fin: Client;
let main = '';
let answer: () => Prices = () => ({ in: 'KZT', prices: {} });
let calls = 0;
/** Сегодня по часам компании: ночью это уже другой день, чем по всемирному времени. */
const today = () => new Date().toLocaleDateString('en-CA');
const ok = <T>(r: { status: number; body: T }): T => {
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
};
const kzt = (prices: Record<string, number>): Prices => ({ in: 'KZT', prices: Object.fromEntries(Object.entries(prices).map(([c, rate]) => [c, { rate, asOf: '2026-12-28' }])) });
const update = async () => {
  await t.sql`update rate_sets set updated_at = null`;
  const r = ok(await dir.post(`/finance/rate-sets/${main}/update`));
  await t.settle();
  return r;
};
const table = async () => ok(await dir.get('/finance/rates'));

before(async () => {
  // Настоящие поставщики в тестах не вызываются.
  for (const id of Object.keys(providers)) providers[id] = { ...providers[id], load: async () => { calls++; return answer(); } };
  t = await testApp();
  dir = await t.user({ roles: ['findir'] });
  fin = await t.user({ roles: ['finance'] });
  main = (await t.sql`select id from rate_sets where key = 'main'`)[0].id;
  // Источник выбирают сразу вслед за валютой, не дожидаясь очереди событий.
  ok(await dir.put('/finance/main', { currency: 'KZT' }));
  answer = () => kzt({ USD: 456.13, EUR: 487.28, USDT: 455 });
  ok(await dir.patch(`/finance/rate-sets/${main}`, { sources: ['ecb'], everyMinutes: 60 }));
  await t.settle();
  await ratesIdle();
  await t.settle();
});
after(() => t.close());

test('набор обновляется сам по расписанию', async () => {
  assert.equal(calls, 1);
  assert.equal(rateNow('USD', 'KZT'), 456.13);
  const s = (await table()).sets.find((x: any) => x.id === main);
  assert.ok(new Date(s.nextAt).getTime() > Date.now() + 50 * 60_000, 'следующий запрос через час');
});

test('ошибка, ноль и скачок у поставщика не портят действующий курс', async () => {
  answer = () => { throw bad('Поставщик ответил ошибкой 503'); };
  assert.match((await update()).error, /503/);
  let v = await table();
  assert.deepEqual([rateNow('USD', 'KZT'), v.cells[main].USD.asOf], [456.13, '2026-12-28'], 'старый курс остался со своей датой');
  assert.match(v.sets.find((s: any) => s.id === main).error, /503/);

  answer = () => kzt({ USD: 0, EUR: 490 });
  assert.match((await update()).error, /USD/);
  assert.deepEqual([rateNow('USD', 'KZT'), rateNow('EUR', 'KZT')], [456.13, 490], 'ноль отброшен, соседний курс принят');

  answer = () => kzt({ USD: 45.6, EUR: 491 });
  assert.deepEqual((await update()).doubts, ['USD']);
  v = await table();
  assert.equal(rateNow('USD', 'KZT'), 456.13);
  assert.deepEqual([v.doubts[0].code, v.doubts[0].rate, v.sets.find((s: any) => s.id === main).error], ['USD', 45.6, null]);
  assert.equal((await fin.post('/finance/rates/doubt', { setId: main, code: 'USD', rate: 45.6, accept: true })).status, 403);
  ok(await dir.post('/finance/rates/doubt', { setId: main, code: 'USD', rate: 45.6, accept: true }));
  await t.settle();
  assert.equal(rateNow('USD', 'KZT'), 45.6, 'человек подтвердил');
  assert.equal((await dir.post('/finance/rates/doubt', { setId: main, code: 'USD', rate: 45.6, accept: true })).status, 409);
});

test('ручной курс: опечатка требует подтверждения, свой курс поверх наценки снимается', async () => {
  const sell = (await t.sql`select id from rate_sets where key = 'sell'`)[0].id;
  assert.equal((await dir.put('/finance/rates', { setId: main, code: 'USD', rate: '4561' })).body.error.code, 'jump');
  assert.equal((await dir.put('/finance/rates', { setId: main, code: 'USD', rate: '0' })).status, 400);
  assert.equal((await fin.put('/finance/rates', { setId: main, code: 'USD', rate: '50' })).status, 403);
  ok(await dir.put('/finance/rates', { setId: main, code: 'USD', rate: '456,5', sure: true }));
  await t.settle();
  ok(await dir.patch(`/finance/rate-sets/${sell}`, { markup: 2 }));
  ok(await dir.put('/finance/rates', { setId: sell, code: 'USD', rate: '470' }));
  await t.settle();
  assert.equal(rateNow('USD', 'KZT', 'sell'), 470);
  ok(await dir.post('/finance/rates/reset', { setId: sell, code: 'USD' }));
  await t.settle();
  assert.equal(rateNow('USD', 'KZT', 'sell'), 456.5 * 1.02);
  const day = today();
  const h = ok(await dir.get(`/finance/rates/history?setId=${sell}&code=USD&from=2026-01-01&to=${day}`)).points.map((p: any) => p.rate);
  assert.deepEqual(h.slice(-3), [456.5 * 1.02, 470, 456.5 * 1.02]);
  assert.equal((await dir.patch(`/finance/rate-sets/${main}`, { parentId: sell })).status, 400, 'круг из наборов');
  const c = ok(await fin.post('/finance/convert', { amount: '100', from: 'USD', to: 'KZT', set: 'sell' }));
  assert.deepEqual([c.amount, c.rate], [4_656_300, 456.5 * 1.02]);
  assert.equal((await fin.post('/finance/convert', { amount: 1, from: 'BTC', to: 'KZT' })).status, 400);
});

test('цены поставщика в чужой валюте пересчитываются, операции без курса досчитываются', async () => {
  const [acc, cat] = [ok(await dir.post('/finance/accounts', { name: 'Биткоин', currency: 'BTC' })).id, await t.id('categories', 'sales')];
  const day = today();
  assert.equal(ok(await fin.post('/finance/operations', { kind: 'income', date: day, accountId: acc, categoryId: cat, amount: '0,01' })).unrated, true);
  let flow = ok(await fin.get(`/finance/cashflow?from=${day.slice(0, 7)}&to=${day.slice(0, 7)}`));
  assert.deepEqual([flow.missing, flow.income[0]], [1, 0], 'отчёт говорит, сколько операций не вошло');
  ok(await dir.patch(`/finance/rate-sets/${main}`, { sources: ['frankfurter'] }));
  answer = () => ({ in: 'USD', prices: { BTC: { rate: 50_000, asOf: day }, USDT: { rate: 1, asOf: day } } });
  await update();
  assert.equal(rateNow('BTC', 'KZT'), 50_000 * 456.5);
  assert.equal(ok(await fin.post('/finance/operations/fill')).filled, 1);
  flow = ok(await fin.get(`/finance/cashflow?from=${day.slice(0, 7)}&to=${day.slice(0, 7)}`));
  assert.deepEqual([flow.missing, flow.income[0]], [0, 22_825_000]);
  // Биткоин подорожал: разница между остатком по новому курсу и тем, как его учли.
  ok(await dir.put('/finance/rates', { setId: main, code: 'BTC', rate: 60_000 * 456.5 }));
  await t.settle();
  assert.equal(ok(await fin.get('/finance/accounts')).find((a: any) => a.id === acc).difference, 4_565_000);
});

test('ответ Европейского центрального банка разбирается', () => {
  const ecb = parseEcb("<Cube time='2026-12-28'><Cube currency='USD' rate='1.25'/></Cube>");
  assert.deepEqual(ecb, { in: 'EUR', prices: { USD: { rate: 0.8, asOf: '2026-12-28' } } });
  assert.throws(() => parseEcb('<Cube></Cube>'), /нет курсов/);
});
