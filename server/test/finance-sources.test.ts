import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { testApp, type Client, type TestApp } from './helpers.ts';
import { rateNow } from '../src/core/rates.ts';
import { network } from '../src/modules/engine/http.ts';
import { ratesIdle } from '../src/modules/finance/providers.ts';

const KEY = 'ключ/биржи+77'.replace(/[^\x20-\x7e]/g, 'k');
const real = { ...network };
let t: TestApp;
let dir: Client;
let url = '';
let main = '';
let price: unknown = '1.25';
let seen: string[] = [];
const server = http.createServer((req, res) => {
  seen.push(String(req.headers['x-api-key'] ?? ''));
  res.end(JSON.stringify({ data: { items: [{ price }], echo: req.headers['x-api-key'] ?? null } }));
});
const ok = <T>(r: { status: number; body: T }): T => {
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
};
const tick = async () => {
  await t.settle();
  await ratesIdle();
  await t.settle();
};
const source = (o: object = {}) => ({ name: 'Биржа по договору', base: 'EUR', quote: 'USD', url, path: 'data.items.0.price', everyMinutes: 1, ...o });

before(async () => {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/ticker`;
  t = await testApp();
  dir = await t.user({ roles: ['findir'] });
  main = (await t.sql`select id from rate_sets where key = 'main'`)[0].id;
  ok(await dir.put('/finance/main', { currency: 'KZT' }));
  ok(await dir.put('/finance/rates', { setId: main, code: 'USD', rate: 500 }));
  ok(await t.admin.post('/secrets', { name: 'birzha', value: KEY }));
  await t.settle();
});
after(async () => {
  Object.assign(network, real);
  server.close();
  await t.close();
});

test('«Проверить»: внутренняя сеть закрыта, ответ и число видны, путь подсказывается, секрет скрыт', async () => {
  const fin = await t.user({ roles: ['finance'] });
  assert.equal((await fin.post('/finance/rate-sources/test', source())).status, 403);
  assert.match(JSON.stringify((await dir.post('/finance/rate-sources/test', { url, path: 'data' })).body), /внутреннюю сеть/);
  Object.assign(network, { isInternal: () => false });
  const good = ok(await dir.post('/finance/rate-sources/test', { url, path: 'data.items.0.price' }));
  assert.deepEqual([good.status, good.value, good.problem], [200, 1.25, null]);
  assert.match(good.text, /"price":"1.25"/);
  assert.match(ok(await dir.post('/finance/rate-sources/test', { url, path: 'data.rate' })).problem, /Внутри «data» есть: items, echo/);
  assert.match(ok(await dir.post('/finance/rate-sources/test', { url, path: 'data.items' })).problem, /лежит не курс/);

  const keyed = { url, path: 'data.items.0.price', header: 'X-Api-Key', headerValue: '{{secret}}', secret: 'birzha' };
  assert.equal((await dir.post('/finance/rate-sources/test', keyed)).status, 403, 'без права на секреты ключ на чужой адрес не отправить');
  seen = [];
  const r = ok(await t.admin.post('/finance/rate-sources/test', keyed));
  assert.deepEqual(seen, [KEY]);
  assert.ok(!r.text.includes(KEY) && r.text.includes('•••'));
});

test('курс приходит сам раз в минуту, скачок и ошибка его не портят', async () => {
  const id = ok(await t.admin.post('/finance/rate-sources', source({ header: 'X-Api-Key', secret: 'birzha' }))).id;
  assert.equal((await dir.post('/finance/rate-sources', source())).status, 409, 'названия не повторяются');
  assert.equal((await dir.post('/finance/rate-sources', source({ name: 'Чаще', everyMinutes: 0 }))).status, 400);
  assert.match(JSON.stringify((await dir.patch(`/finance/rate-sets/${main}`, { sources: ['kraken'] })).body), /Источника «kraken» нет/);
  ok(await dir.patch(`/finance/rate-sets/${main}`, { sources: [id] }));
  await tick();
  assert.equal(rateNow('EUR', 'KZT'), 625, 'цена в долларах пересчитана в основную валюту');
  const view = ok(await dir.get('/finance/rates'));
  assert.equal(view.cells[main].EUR.source, 'Биржа по договору');
  const left = new Date(view.sets.find((s: any) => s.id === main).nextAt).getTime() - Date.now();
  assert.ok(left > 30_000 && left <= 60_000, 'следующий вопрос через минуту');

  price = 12;
  await t.sql`update rate_sets set updated_at = null`;
  assert.deepEqual(ok(await dir.post(`/finance/rate-sets/${main}/update`)).doubts, ['EUR']);
  price = null;
  await t.sql`update rate_sets set updated_at = null`;
  assert.match(ok(await dir.post(`/finance/rate-sets/${main}/update`)).error, /Биржа по договору: По пути/);
  assert.equal(rateNow('EUR', 'KZT'), 625);
  price = '1.25';

  // Адрес с подключённым секретом настройщик финансов не меняет, а срок и название может.
  assert.equal((await dir.patch(`/finance/rate-sources/${id}`, { url: 'https://example.com/x' })).status, 403);
  ok(await dir.patch(`/finance/rate-sources/${id}`, { everyMinutes: 3 }));
  assert.equal((await dir.post(`/finance/rate-sources/${id}/archive`)).status, 409, 'источник нужен набору');
  assert.equal((await t.admin.post('/secrets/delete', { name: 'birzha' })).status, 409, 'секрет нужен источнику');
  assert.ok(!JSON.stringify([ok(await dir.get('/finance/rate-sources')), await t.sql`select data from audit_log where entity = 'rate_source'`]).includes(KEY));
});

test('у источников в одном наборе свои сроки', async () => {
  const b = ok(await dir.post('/finance/rate-sources', source({ name: 'Редкий', base: 'USDT', path: 'data.items.0.price', everyMinutes: 60 }))).id;
  const [old] = (await t.sql`select sources from rate_sets where id = ${main}`)[0].sources;
  ok(await dir.patch(`/finance/rate-sets/${main}`, { sources: [old, b] }));
  await tick();
  seen = [];
  // Прошло две с половиной минуты: частому пора, редкому ещё нет.
  const now = Date.now;
  Date.now = () => now() + 160_000;
  try {
    await t.sql`update rate_sets set next_at = now() where id = ${main}`;
    await tick();
  } finally {
    Date.now = now;
  }
  assert.deepEqual(seen, [KEY]);
});
