// Общая форма: один посетитель не закрывает её остальным.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Browser, forgetLimits, nextIp, ok, publish, step } from './portal-kit.ts';
import { testApp, type TestApp } from './helpers.ts';

let t: TestApp;
let token: string;
const send = (b: Browser, i: number) => t.app.inject({
  method: 'POST', url: `/api/start/${token}/files`, remoteAddress: b.ip, headers: { 'x-crm': '1', 'content-type': 'multipart/form-data; boundary=b' },
  payload: `--b\r\ncontent-disposition: form-data; name="file"; filename="f${i}.txt"\r\ncontent-type: text/plain\r\n\r\n${i}\r\n--b--\r\n`,
}).then((r) => ({ status: r.statusCode, body: r.json() }));
before(async () => {
  t = await testApp();
  const p = await publish(t, { start: { kind: 'link' }, title: 'Обращение', teams: null, form: [{ id: 'photo', name: 'Фото', type: 'file' }], steps: [step('notify', { id: 'n1', who: { kind: 'user', userId: t.admin.id }, text: 'Пришло' })] });
  token = String((await ok<any>(t.admin.get(`/processes/${p}/link`))).token ?? (await t.sql`select token from process_links where process_id = ${p}`)[0]?.token);
});
after(() => t.close());

test('сколько бы файлов ни прислал один посетитель, другой свой файл загрузит', async () => {
  const [bad, good] = [new Browser(t, { ip: nextIp() }), new Browser(t, { ip: nextIp() })];
  let taken = 0;
  for (let i = 0; i < 60; i++) {
    if (i % 15 === 0) forgetLimits();
    if ((await send(bad, i)).status === 200) taken++;
  }
  assert.ok(taken >= 10 && taken < 60, `принято ${taken}: предел на одного есть`);
  forgetLimits();
  const mine = await send(good, 1);
  assert.equal(mine.status, 200, JSON.stringify(mine.body));
});
