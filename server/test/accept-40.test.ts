// Приёмка, пункт 40. Сайт магазина по ключу создаёт заявку, сеть моргнула и запрос ушёл второй раз, сотрудник закончил, сайт узнал об этом от CRM.
// Всё идёт по настоящей сети: ключ стучится в порт сервера, веб-хук приходит на адрес сайта. Подпись, паузы и чужие адреса: api-hooks.test.ts.
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import type { Step } from '@crm/shared/process';
import { makeBase, makeKey, testApp, type TestApp } from './api-kit.ts';
import { ok, publish, turn } from './bricks-kit.ts';
import { json, serve, type Stub } from './connections-kit.ts';
import { listOperations } from '../src/core/operations.ts';
import { hooksIdle, sign } from '../src/modules/api/hooks.ts';
import { network } from '../src/modules/engine/http.ts';

let t: TestApp;
let site: Stub;
let url: string;
const real = { ...network };
before(async () => {
  t = await testApp();
  // Первый раз сайт занят и просит повторить.
  site = await serve((_req, res) => (site.seen.length === 1 ? json(res, 503, {}) : json(res, 200, {})));
  Object.assign(network, { isInternal: (ip: string) => ip !== '127.0.0.1' && real.isInternal(ip) });
  await t.app.listen({ port: 0, host: '127.0.0.1' });
  url = `http://127.0.0.1:${(t.app.server.address() as AddressInfo).port}/api/v1`;
});
after(async () => {
  Object.assign(network, real);
  await t.close();
  await site.close();
});

test('ключ → заявка → повтор того же запроса → сотрудник закончил → сайт узнал и спросил итог', async () => {
  const master = await t.user({ roles: ['sales'], team: 'Команда 1', name: 'Мастер' });
  const paid: Step = { id: 'pack', kind: 'task', who: { kind: 'user', userId: master.id }, action: 'собирает заказ', due: null, late: 'remind', watchers: [], form: [{ id: 'track', name: 'Номер посылки', type: 'text', required: true }, { id: 'cost', name: 'Себестоимость', type: 'money', required: true }] } as unknown as Step;
  const orders = await publish(t, { title: 'Заказ {{data.no}}', form: [{ id: 'no', name: 'Номер заказа', type: 'text', required: true }, { id: 'sum', name: 'Сумма', type: 'number', required: true }], steps: [paid] });
  const other = await publish(t, { title: 'Кадры', form: [], steps: [{ ...paid, id: 'x' } as Step] });
  const salaries = await makeBase(t, 'Оклады', [{ name: 'Оклад', type: 'number' }]);
  await ok(t.admin.post(`/bases/${salaries.id}/rows`, { data: { [salaries.f['Название']]: 'Тайная строка 40', [salaries.f['Оклад']]: 777_123 } }));
  const hidden = await ok(t.admin.post(`/processes/${other}/start`, { data: {} }));

  const { token } = await makeKey(t, t.admin, { scopes: { processes: { [orders]: 'write' } } });
  const hook = await ok(t.admin.post('/webhooks', { name: 'Сайт', url: `${site.url}/crm`, events: ['request.finished'], processes: [orders] }));
  const seen: string[] = [];
  const call = async (operation: string, input: object, headers: Record<string, string> = {}) => {
    const r = await fetch(`${url}/${operation}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...headers }, body: JSON.stringify(input) });
    const text = await r.text();
    seen.push(text);
    return { status: r.status, body: JSON.parse(text), again: r.headers.get('idempotency-replayed') };
  };

  const order = { process: orders, fields: { 'Номер заказа': 'A-1024', Сумма: 150 } };
  // Ответ потерялся по дороге: сайт шлёт то же самое ещё раз, а потом две копии сразу.
  const sent = [await call('requests.start', order, { 'idempotency-key': 'order-A-1024' }), await call('requests.start', order, { 'idempotency-key': 'order-A-1024' }), ...(await Promise.all([1, 2].map(() => call('requests.start', order, { 'idempotency-key': 'order-A-1024' }))))];
  assert.deepEqual(sent.map((r) => [r.status, r.again]), [[200, null], [200, 'true'], [200, 'true'], [200, 'true']]);
  assert.equal(new Set(sent.map((r) => r.body.id)).size, 1);
  assert.equal((await t.sql`select count(*)::int as n from requests where process_id = ${orders}`)[0].n, 1, 'заявка одна');
  assert.equal((await t.sql`select count(*)::int as n from tasks where request_id = ${sent[0].body.id}`)[0].n, 1, 'и задача одна');
  assert.equal((await call('requests.start', { ...order, fields: { ...order.fields, Сумма: 1 } }, { 'idempotency-key': 'order-A-1024' })).status, 422, 'другой заказ под тем же ключом не принят');
  await turn(t);
  assert.equal(site.seen.length, 0, 'пока заявка идёт, сайту писать не о чем');

  const task = (await ok(master.get('/tasks'))).find((x: { requestId: string }) => x.requestId === sent[0].body.id);
  assert.match(JSON.stringify(task), /A-1024/, 'сотрудник видит, какой заказ собирать');
  await ok(master.post(`/tasks/${task.id}/complete`, { data: { track: 'RR-7', cost: 90 } }));
  await turn(t);
  await hooksIdle();
  assert.equal(site.seen.length, 1);
  // Сайт был занят: CRM повторит сама, время ожидания здесь только подвинуто.
  await t.sql`update webhook_deliveries set next_at = now() where state = 'waiting'`;
  await t.sql`update webhooks set rest_until = null`;
  await turn(t);
  await hooksIdle();
  assert.equal(site.seen.length, 2);
  const [first, second] = site.seen;
  assert.equal(first.headers['webhook-id'], second.headers['webhook-id'], 'по номеру сайт поймёт, что это то же самое сообщение');
  assert.equal(second.headers['webhook-signature'], sign(hook.secret, second.headers['webhook-id'] as string, Number(second.headers['webhook-timestamp']), second.body));
  const news = JSON.parse(second.body);
  assert.deepEqual([news.type, news.data.id], ['request.finished', sent[0].body.id]);
  assert.ok(!second.body.includes('A-1024') && !second.body.includes('RR-7'), 'сами данные без спроса не уходят');
  const end = await call('requests.get', { request: news.data.id });
  assert.deepEqual([end.body.status, end.body.fields['Номер посылки']], ['done', 'RR-7']);

  // Лишнего ключ не видит: ни другого процесса, ни баз, ни людей.
  assert.deepEqual((await call('requests.find', {})).body.items.map((r: { id: string }) => r.id), [news.data.id]);
  for (const [operation, input] of [['requests.get', { request: hidden.requestId }], ['requests.start', { process: other, fields: {} }], ['rows.find', { base: salaries.id }], ['bases.list', {}], ['people.list', {}], ['payroll.get', {}], ['money.balances', {}], ['dialogs.find', {}], ['config.get', {}]] as const) {
    assert.ok(listOperations().some((o) => o.id === operation), operation);
    const r = await call(operation, input);
    assert.ok([403, 404].includes(r.status), `${operation}: ${r.status}`);
  }
  for (const word of ['Тайная строка 40', '777123', 'Кадры']) assert.ok(!seen.join('\n').includes(word), word);
  // С этим же ключом экраны CRM закрыты.
  assert.equal((await fetch(`${url.replace('/v1', '')}/requests`, { headers: { authorization: `Bearer ${token}` } })).status, 401);
});
