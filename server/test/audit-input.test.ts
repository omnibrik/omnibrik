// Вложенность тела запроса: ответ «проверьте заполнение», а не поломка сервера.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { nextIp, ok, publish, step } from './portal-kit.ts';
import { testApp, type TestApp } from './helpers.ts';

let t: TestApp;
let token: string;
const nest = (n: number, open: string, close: string, inside = '1') => open.repeat(n) + inside + close.repeat(n);
const send = (url: string, payload: string, cookie = '') => t.app.inject({
  method: 'POST', url: `/api${url}`, remoteAddress: nextIp(), headers: { 'x-crm': '1', 'content-type': 'application/json', cookie }, payload,
});
before(async () => {
  t = await testApp();
  const p = await publish(t, { start: { kind: 'link' }, title: 'Обращение', teams: null, form: [{ id: 'name', name: 'Имя', type: 'text' }], steps: [step('notify', { id: 'n1', who: { kind: 'starter' }, text: '1' })] } as never);
  token = String((await ok<any>(t.admin.get(`/processes/${p}/link`))).token ?? (await t.sql`select token from process_links where process_id = ${p}`)[0]?.token);
});
after(() => t.close());

for (const [name, deep] of [['списки', nest(3000, '[', ']')], ['объекты', nest(3000, '{"a":', '}')], ['самое глубокое, что помещается в тело', nest(1_500_000, '[', ']')]] as const) {
  test(`слишком вложенное тело: ${name}`, async () => {
    for (const [url, body, cookie] of [
      [`/start/${token}`, `{"data":{"name":${deep}}}`, ''],
      [`/bases/${await t.id('bases', 'services')}/rows`, `{"data":{"name":${deep}}}`, t.admin.cookie],
    ] as const) {
      const r = await send(url, body, cookie);
      assert.equal(r.statusCode, 400, `${url}: ${r.body.slice(0, 200)}`);
      assert.equal(r.json().error.code, 'bad');
    }
  });
}

test('обычная вложенность проходит', async () => {
  const r = await send(`/start/${token}`, `{"data":{"name":"Анна"},"extra":${nest(60, '{"a":', '}')}}`);
  assert.equal(r.statusCode, 200, r.body.slice(0, 200));
});

test('тип ответа браузер не угадывает', async () => {
  for (const url of ['/api/signin', '/api/me', '/api/none', `/api/start/${token}`]) assert.equal((await t.app.inject({ url })).headers['x-content-type-options'], 'nosniff', url);
});
