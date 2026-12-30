import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import type { AnswerStep, Step } from '@crm/shared/process';
import { finished, ok, publish, start, testApp, turn, view, when, type TestApp } from './bricks-kit.ts';
import { sealSecret } from '../src/core/security.ts';
import { network } from '../src/modules/engine/http.ts';
import { forgetLimits } from '../src/modules/engine/public.ts';

let t: TestApp;
const real = { ...network };
/** Платёжный сервис: запоминает, на какой адрес прислать ответ. */
const bills: { url: string; id: string }[] = [];
let onBill: (url: string) => Promise<void> = async () => {};
const pay = http.createServer((req, res) => {
  let text = '';
  req.on('data', (d) => (text += d));
  req.on('end', async () => {
    const bill = JSON.parse(text);
    bills.push(bill);
    await onBill(bill.url);
    res.setHeader('content-type', 'application/json').end(JSON.stringify({ bill: bills.length }));
  });
});
before(async () => {
  t = await testApp();
  await new Promise<void>((done) => pay.listen(0, '127.0.0.1', done));
  Object.assign(network, { isInternal: () => false, resolve: async () => [{ address: '127.0.0.1', family: 4 }] });
  await t.sql`insert into secrets (name, value) values ('Ключ кассы', ${sealSecret('тайна')})`;
});
after(async () => {
  Object.assign(network, real);
  pay.close();
  await t.close();
});

const answer = (o: Partial<AnswerStep> = {}): AnswerStep => ({
  id: 'paid', kind: 'answer', accept: [{ path: 'status', op: 'eq', value: 'paid' }], save: [{ path: 'data.amount', field: { id: 'got', name: 'Получено', type: 'money', currency: 'USD' } }], sign: null, due: { n: 1, unit: 'day' },
  branches: [{ id: 'yes', label: 'Ответ пришёл', rule: null, steps: [{ id: 'fine', kind: 'end', label: 'Оплачено', outcome: 'ok' }] }, { id: 'no', label: 'Не ответили', rule: null, steps: [{ id: 'sad', kind: 'end', label: 'Не оплатили', outcome: 'fail' }] }], ...o,
});
const bill = (): Step => ({ id: 'bill', kind: 'http', method: 'POST', url: `http://pay.test:${(pay.address() as AddressInfo).port}/bill`, headers: [], body: '{"url": {{step.paid.url}}, "id": {{req.no}}}', secret: null, save: [], onError: 'stop' });
const send = (url: string, body: unknown, headers: Record<string, string> = {}) =>
  t.app.inject({ method: 'POST', url: new URL(url).pathname, headers: { 'content-type': 'application/json', ...headers }, payload: typeof body === 'string' ? body : JSON.stringify(body) }).then((r) => r.statusCode);
const events = async (requestId: string) => (await view(t, requestId)).log.map((l) => l.text);

test('ответ раньше ожидания не теряется, повтор ничего не делает дважды, неподходящий ждёт следующего', async () => {
  const p = await publish(t, { steps: [bill(), answer()] });
  // Касса отвечает на свой запрос раньше, чем заявка узнала, что счёт выставлен.
  onBill = async (url) => {
    assert.equal(await send(url, { status: 'paid', data: { amount: 1500.5 } }), 200);
    assert.equal(await send(url, { status: 'paid', data: { amount: 1500.5 } }), 200);
  };
  const early = await start(t.admin, p);
  await finished(t, early);
  const done = await view(t, early);
  assert.deepEqual([done.status, done.result, done.data.got], ['done', 'Оплачено', 150_050]);
  assert.equal(done.log.filter((l) => l.kind === 'answer').length, 1);
  assert.equal((await t.sql`select 1 from answers`).length, 0, 'тело ответа после шага не хранится');
  const later = bills.at(-1)!.url;
  assert.equal(await send(later, { status: 'paid', data: { amount: 9 } }), 200);
  assert.equal((await view(t, early)).data.got, 150_050);

  onBill = async () => {};
  const slow = await start(t.admin, p);
  await turn(t);
  await turn(t);
  const { url } = bills.at(-1)!;
  assert.notEqual(url, later);
  assert.match((await view(t, slow)).now[0].text, /^Ожидание ответа сервиса\. До \d/);
  assert.equal(await send(url, { status: 'pending' }), 200);
  assert.equal((await view(t, slow)).status, 'active');
  assert.ok((await events(slow)).some((x) => /не подходит: status = "pending"/.test(x)));
  // Два одинаковых ответа одновременно, один из них обычной формой.
  const both = await Promise.all([send(url, { status: 'PAID', data: { amount: '20' } }), send(url, 'status=paid', { 'content-type': 'application/x-www-form-urlencoded' })]);
  assert.deepEqual(both, [200, 200]);
  const paid = await view(t, slow);
  assert.deepEqual([paid.result, paid.log.filter((l) => l.kind === 'answer' && l.text === 'Сервис прислал ответ').length], ['Оплачено', 1]);

  assert.equal(await send(url.slice(0, -5) + 'aaaaa', { status: 'paid' }), 404);
  assert.equal(await send(url, '{"status": '), 200, 'после принятого ответа сервису отвечаем одинаково');
});

test('подпись: с неверной ответ не принимается, с верной проходит', async () => {
  forgetLimits();
  const p = await publish(t, { steps: [bill(), answer({ sign: { secret: 'Ключ кассы', header: 'X-Signature', algo: 'sha256' }, save: [] })] });
  const requestId = await start(t.admin, p);
  await turn(t);
  await turn(t);
  const { url } = bills.at(-1)!;
  const body = '{"status":  "paid"}';
  const sign = (key: string, text = body) => createHmac('sha256', key).update(text);
  for (const headers of [{}, { 'x-signature': sign('чужой ключ').digest('hex') }, { 'x-signature': sign('тайна', '{"status": "paid"}').digest('hex') }, { 'x-signature': '' }]) assert.equal(await send(url, body, headers as Record<string, string>), 401);
  assert.equal((await view(t, requestId)).status, 'active');
  assert.equal((await events(requestId)).filter((x) => /неверной подписью/.test(x)).length, 1, 'в историю попадает одна запись, а не каждая попытка');
  assert.equal(await send(url, body, { 'x-signature': `sha256=${sign('тайна').digest('base64')}` }), 200);
  assert.equal((await view(t, requestId)).result, 'Оплачено');
  assert.ok(!JSON.stringify(await view(t, requestId)).includes('тайна'));
});

test('срок вышел: другая ветка, а опоздавший ответ виден в истории; после возврата адрес новый', async () => {
  forgetLimits();
  const p = await publish(t, { steps: [bill(), answer()] });
  const requestId = await start(t.admin, p);
  await turn(t);
  await turn(t);
  const { url } = bills.at(-1)!;
  await t.sql`update timers set fire_at = now() where request_id = ${requestId} and kind = 'answer' and done_at is null`;
  await turn(t);
  assert.equal((await view(t, requestId)).result, 'Не оплатили');
  assert.equal(await send(url, { status: 'paid', data: { amount: 5 } }), 200);
  assert.equal(await send(url, { status: 'paid', data: { amount: 5 } }), 200);
  assert.equal((await events(requestId)).filter((x) => /когда заявка его уже не ждала/.test(x)).length, 1);

  // Счёт переделали: ответ на старый адрес новую попытку не закрывает.
  const again = await publish(t, {
    steps: [
      { id: 'check', kind: 'task', who: { kind: 'starter' }, action: 'проверяет счёт', form: [], due: null, late: 'remind', watchers: [] }, bill(),
      answer({ accept: [], save: [{ path: 'status', field: { id: 'state', name: 'Состояние', type: 'text' } }], branches: [{ id: 'yes', label: 'Да', rule: null, steps: [] }, { id: 'no', label: 'Нет', rule: null, steps: [] }] }),
      { id: 'if', kind: 'condition', question: 'Оплачен?', branches: [{ id: 'a', label: 'Нет', rule: when('data.state', 'ne', 'paid'), steps: [{ id: 'back', kind: 'goto', target: 'check' }] }, { id: 'b', label: 'Да', rule: null, steps: [] }] },
    ],
  });
  const second = await start(t.admin, again);
  const next = async () => {
    const [task] = (await ok(t.admin.get('/tasks'))).filter((x: any) => x.requestId === second);
    await ok(t.admin.post(`/tasks/${task.id}/complete`, { data: {} }));
    await turn(t);
    await turn(t);
    return bills.at(-1)!.url;
  };
  const first = await next();
  assert.equal(await send(first, { status: 'cancelled' }), 200);
  const fresh = await next();
  assert.notEqual(first, fresh);
  assert.equal(await send(first, { status: 'paid' }), 200);
  assert.equal((await view(t, second)).status, 'active');
  assert.equal(await send(fresh, { status: 'paid' }), 200);
  assert.equal((await view(t, second)).status, 'done');
});
