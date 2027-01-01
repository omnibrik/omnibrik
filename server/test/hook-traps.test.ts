// Старт «Из другого сервиса»: места, где заказ терялся, удваивался или менял сумму, и никто об этом не узнавал.
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { after, before, test } from 'node:test';
import type { HookEntry, HookPreview } from '@crm/shared/builder';
import type { FormField, HookStart, Step } from '@crm/shared/process';
import { draft, makeBase, ok, publish, testApp, type TestApp } from './bricks-kit.ts';
import { sealSecret } from '../src/core/security.ts';
import { forgetLimits } from '../src/modules/engine/public.ts';

let t: TestApp;
const KEY = Buffer.from('ключ достаточной длины');
before(async () => {
  t = await testApp();
  await t.sql`insert into secrets (name, value) values ('Верный', ${sealSecret(`whsec_${KEY.toString('base64')}`)}), ('Кривой', ${sealSecret('тайна-не-base64')})`;
});
after(() => t.close());

const end: Step[] = [{ id: 'fin', kind: 'end', label: 'Принято', outcome: 'ok' }];
const f = (id: string, name: string, type: string, more: object = {}): FormField => ({ id, name, type, ...more }) as FormField;
const hook = (o: Partial<HookStart> = {}): HookStart => ({ kind: 'webhook', ...o });
const path = async (id: string): Promise<string> => new URL(((await ok(t.admin.get(`/processes/${id}/link`))).link ?? (await ok(t.admin.post(`/processes/${id}/link`))).link).url).pathname;
const send = async (url: string, body: unknown, headers: Record<string, string> = {}) => {
  forgetLimits();
  const r = await t.app.inject({ method: 'POST', url, headers: { 'content-type': 'application/json', ...headers }, payload: typeof body === 'string' ? body : JSON.stringify(body) });
  return { status: r.statusCode, body: r.json() };
};
const rows = async (id: string) => t.sql<{ id: string; title: string; data: Record<string, any> }[]>`select id, title, data from requests where process_id = ${id} order by no`;
const log = async (id: string): Promise<HookEntry[]> => (await ok(t.admin.get(`/processes/${id}/hook/log`))).items;
const history = async (id: string) => (await t.sql<{ text: string }[]>`select l.text from request_log l join requests r on r.id = l.request_id where r.process_id = ${id} order by l.id`).map((x) => x.text).join('\n');

test('пустой элемент в списке не съедает соседа: и заявки, и строки базы настоящие', async () => {
  const { id: goods, f: G } = await makeBase(t, { Товар: { type: 'text' } });
  const form = [f('x', 'Товар', 'text'), f('goods', 'Все товары', 'link', { linkBaseId: goods, many: true })];
  const start = hook({ each: 'items', take: [{ field: 'x', path: 'items.*.name' }, { field: 'goods', path: 'all', rows: { set: [{ field: G.Товар, path: 'all.*.name' }] } }] });
  const id = await publish(t, { start, form, title: '{{data.x}}', steps: end });
  assert.deepEqual((await send(await path(id), { items: [null, { name: 'А' }, { name: 'Б' }], all: [{ name: 'Стол' }, null, { name: 'Стул' }] })).body, { ok: true });
  assert.deepEqual((await rows(id)).map((r) => r.data.x), ['А', 'Б']);
  assert.deepEqual((await t.sql`select data ->> ${G.Товар} as name from rows where base_id = ${goods} order by no`).map((r) => r.name), ['Стол', 'Стул', 'Стол', 'Стул']);
  // Ключи без сопоставления берутся из самого элемента.
  const plain = await publish(t, { start: hook({ each: 'items' }), form: [f('name', 'Товар', 'text')], title: 'т', steps: end });
  await send(await path(plain), { items: [null, { name: 'А' }, { name: 'Б' }] });
  assert.deepEqual((await rows(plain)).map((r) => r.data.name), ['А', 'Б']);
});

test('список в списке: по заявке на каждый товар каждого заказа, повтор узнаётся', async () => {
  const start = hook({ each: 'orders.*.items', once: 'orders.*.no', take: [{ field: 'x', path: 'orders.*.items.*.name' }, { field: 'no', path: 'orders.*.no' }] });
  const form = [f('x', 'Товар', 'text'), f('no', 'Заказ', 'text')];
  const id = await publish(t, { start, form, title: '{{data.x}}', steps: end });
  const body = { orders: [{ no: 1, items: [{ name: 'А1' }, { name: 'А2' }] }, { no: 2, items: [{ name: 'Б1' }] }] };
  assert.equal((await send(await path(id), body)).status, 200);
  assert.deepEqual((await rows(id)).map((r) => [r.data.no, r.data.x]), [['1', 'А1'], ['1', 'А2'], ['2', 'Б1']]);
  assert.deepEqual((await send(await path(id), body)).body, { ok: true, result: 'repeat' });
  assert.equal((await rows(id)).length, 3);
  await ok(t.admin.put(`/processes/${id}/hook/sample`, { text: JSON.stringify(body) }));
  const seen = await ok<HookPreview>(t.admin.post(`/processes/${id}/hook/try`, {}));
  assert.deepEqual([seen.count, seen.once, seen.fields.map((x) => x.text)], [3, '1#0.0', ['А1', '1']]);
});

test('«1,299» долларов это тысяча двести девяносто девять, а у числа видно предупреждение', async () => {
  const start = hook({ take: [{ field: 'sum', path: 'total' }, { field: 'n', path: 'qty' }] });
  const id = await publish(t, { start, form: [f('sum', 'Сумма', 'money', { currency: 'USD' }), f('n', 'Количество', 'number')], title: 'Заказ', steps: end });
  const url = await path(id);
  for (const total of ['1,299', '$1,299', '1.299', '12,000', '1,299.00']) assert.equal((await send(url, { total, qty: '2' })).status, 200);
  assert.deepEqual((await rows(id)).map((r) => r.data.sum), [129_900, 129_900, 129_900, 1_200_000, 129_900]);
  assert.ok(!(await history(id)).includes('Проверьте'));
  await send(url, { total: '5', qty: '1,299' });
  assert.equal((await rows(id)).at(-1)!.data.n, 1.299);
  assert.match(await history(id), /Проверьте «Количество»: после точки или запятой ровно три цифры/);
  await ok(t.admin.put(`/processes/${id}/hook/sample`, { text: '{"total":"1,299","qty":"1,299"}' }));
  let seen = await ok<HookPreview>(t.admin.post(`/processes/${id}/hook/try`, {}));
  assert.deepEqual(seen.fields.map((x) => !!x.error), [false, true]);
  // Человек выбрал, как читать: предупреждать больше не о чем, и настройка это помнит.
  seen = await ok<HookPreview>(t.admin.post(`/processes/${id}/hook/try`, { start: hook({ take: [{ field: 'sum', path: 'total', as: 'comma' }, { field: 'n', path: 'qty', as: 'point' }] }) }));
  assert.deepEqual(seen.fields.map((x) => [x.value, !!x.error]), [[130, false], [1299, false]]);
});

test('двойное нажатие «Повторить» в журнале: одна заявка', async () => {
  const form = [f('no', 'Номер', 'text', { required: true })];
  const id = await publish(t, { start: hook({ take: [{ field: 'no', path: 'no' }] }), form, title: 'Заказ', steps: end });
  const url = await path(id);
  assert.equal((await send(url, { number: 5 })).status, 400);
  // Настройку исправили, и сообщение можно повторить.
  const full = await ok(t.admin.get(`/processes/${id}`));
  await ok(t.admin.put(`/processes/${id}/draft`, { rev: full.rev, def: { ...full.def, start: hook({ take: [{ field: 'no', path: 'number' }] }) } }));
  await ok(t.admin.post(`/processes/${id}/publish`, { rev: full.rev + 1 }));
  const [bad] = await log(id);
  const again = (body: object = {}) => t.admin.post(`/processes/${id}/hook/log/${bad.id}/again`, body);
  const two = await Promise.all([again(), again()]);
  assert.deepEqual(two.map((r) => r.status).toSorted(), [200, 409], JSON.stringify(two.map((r) => r.body)));
  assert.equal((await rows(id)).length, 1);
  assert.deepEqual((await log(id)).map((x) => [x.state, x.requests.length]), [['taken', 1]], 'отказ второму не портит запись');
  assert.equal((await again()).status, 409);
  // Нужна ещё одна заявка: одно подтверждение, одна заявка.
  const { at: seen } = (await log(id))[0];
  const more = await Promise.all([again({ force: true, seen }), again({ force: true, seen })]);
  assert.equal((await again({ force: true, seen })).status, 409, 'третье нажатие по старому экрану');
  assert.deepEqual(more.map((r) => r.status).toSorted(), [200, 409]);
  assert.equal((await rows(id)).length, 2);
});

test('номера для защиты от повторов в сообщении нет: заявка есть, а журнал, история и проба об этом говорят', async () => {
  const id = await publish(t, { start: hook({ take: [{ field: 'x', path: 'x' }], once: 'order.id' }), form: [f('x', 'Текст', 'text')], title: 'Заказ', steps: end });
  const url = await path(id);
  await send(url, { x: 'а' });
  await send(url, { x: 'а' });
  assert.equal((await rows(id)).length, 2);
  assert.deepEqual((await log(id)).map((x) => [x.state, x.why]), Array(2).fill(['taken', 'Номера «order.id» в сообщении нет, поэтому повтор не проверен']));
  assert.match(await history(id), /Номера «order\.id» в сообщении нет/);
  await ok(t.admin.put(`/processes/${id}/hook/sample`, { text: '{"x":"а"}' }));
  assert.match((await ok<HookPreview>(t.admin.post(`/processes/${id}/hook/try`, {}))).note!, /повтор не проверен/);
  await ok(t.admin.put(`/processes/${id}/hook/sample`, { text: '{"x":"а","order":{"id":7}}' }));
  assert.equal((await ok<HookPreview>(t.admin.post(`/processes/${id}/hook/try`, {}))).note, null);
  await send(url, { x: 'б', order: { id: 7 } });
  assert.equal((await log(id))[0].why, null);
});

test('секрет Standard Webhooks: неверный не публикуется, не сохраняется и не принимает подделку', async () => {
  const p = await draft(t, { start: hook({ sign: { way: 'standard', secret: 'Кривой' } }), form: [f('x', 'Текст', 'text')], title: 'Заказ', steps: end });
  const refused = await t.admin.post(`/processes/${p.id}/publish`, { rev: 1 });
  assert.equal(refused.status, 422);
  assert.match(JSON.stringify(refused.body), /Секрет для Standard Webhooks вписан неверно/);
  // Секрет заменяют в настройках: короткий и кривой не пройдут и там.
  for (const value of ['тайна-не-base64', 'whsec_c2hvcnQ=', 'whsec_']) {
    const r = await t.admin.post('/secrets', { name: 'Кривой', value, replace: true });
    assert.equal(r.status, 400, value);
    assert.ok(value.length < 10 || !JSON.stringify(r.body).includes(value));
  }
  await ok(t.admin.post('/secrets', { name: 'Кривой', value: `whsec_${KEY.toString('base64')}`, replace: true }));
  await ok(t.admin.post('/secrets', { name: 'Не для подписи', value: 'коротко' }));
  await ok(t.admin.post(`/processes/${p.id}/publish`, { rev: 1 }));
  const url = await path(p.id);
  const signed = (key: Buffer) => { const at = String(Math.floor(Date.now() / 1000)); const raw = '{"x":"а"}'; return send(url, raw, { 'webhook-id': 'm1', 'webhook-timestamp': at, 'webhook-signature': `v1,${createHmac('sha256', key).update(`m1.${at}.${raw}`).digest('base64')}` }); };
  assert.equal((await signed(KEY)).status, 200);
  // Настройка старая, секрет испортили мимо экрана: подпись, посчитанная остатком ключа, не принимается.
  await t.sql`update secrets set value = ${sealSecret('тайна-не-base64')} where name = 'Кривой'`;
  assert.equal((await signed(Buffer.from('тайна-не-base64', 'base64'))).status, 401);
  assert.match((await log(p.id))[0].why!, /вписан неверно/);
  assert.equal((await rows(p.id)).length, 1);
});
