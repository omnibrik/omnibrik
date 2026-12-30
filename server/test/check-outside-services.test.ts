// Чужой сервис и поставщик ИИ отвечают чем попало: страницей вместо данных, обрывом, пустотой, перенаправлением. Заявка каждый раз останавливается с причиной словами и продолжается, когда сервис ожил.
import assert from 'node:assert/strict';
import type { ServerResponse } from 'node:http';
import { after, before, test } from 'node:test';
import { z } from 'zod';
import { ok, publish, start, testApp, type TestApp } from './bricks-kit.ts';
import { ai, connect, fakeService, json, letter, rest, serve, tool, type Seen } from './connections-kit.ts';

let t: TestApp;
before(async () => { t = await testApp(); });
after(() => t.close());

const NOISE: Record<string, (req: Seen, res: ServerResponse) => unknown> = {
  'страница вместо данных': (_q, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<html><body>Технические работы</body></html>'); },
  'пустой ответ': (_q, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(); },
  'чужой JSON': (_q, res) => json(res, 200, { hello: [1, 2, 3] }),
  'обрезанный JSON': (_q, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"jsonrpc":"2.0","id":1,"res'); },
  'обрыв связи': (_q, res) => { res.destroy(); },
  'ошибка 500': (_q, res) => { res.writeHead(500); res.end('oops'); },
  'перенаправление во внутреннюю сеть': (_q, res) => { res.writeHead(302, { location: 'http://10.0.0.1/' }); res.end(); },
};
/** Причина понятна человеку: по-русски и без внутренностей. */
const plain = (text: string | null, where: string) => {
  assert.match(text ?? '', /[а-яё]{4}/i, `${where}: ${text}`);
  assert.doesNotMatch(text ?? '', /undefined|\bat \w+|Error:|ECONN|fetch failed|Unexpected|zod|\[object/i, where);
};

test('сервис отвечает мусором: шаг стоит с причиной, после ремонта «Повторить» доводит до конца', { timeout: 100_000 }, async () => {
  const s = await fakeService([{ name: 'find', input: z.object({}), reads: true, run: () => 'нашлось' }]);
  const id = await connect(t, s, ['find']);
  const p = await publish(t, { steps: [tool({ id: 'a', connectionId: id, tool: 'find', save: [{ path: 'text', field: { id: 'found', name: 'Нашли', type: 'text' } }] })] });
  for (const [name, reply] of Object.entries(NOISE)) {
    s.gate = (req, res) => { reply(req, res); return true; };
    const r = await start(t.admin, p);
    const bad = await rest(t, r);
    assert.equal(bad.status, 'error', name);
    plain(bad.error, name);
    const seen = await ok(t.admin.post(`/connections/${id}/check`));
    assert.notEqual(seen.status, 'ok', `${name}: страница «Сервисы» говорит, что сервис не в порядке`);
    plain(seen.error, `${name}, проверка`);
    s.gate = null;
    await ok(t.admin.post(`/connections/${id}/check`));
    await ok(t.admin.post(`/requests/${r}/retry`));
    const good = await rest(t, r);
    assert.deepEqual([good.status, good.data.found], ['done', 'нашлось'], `${name}: ${good.error}`);
  }
  await s.close();
});

test('поставщик ИИ отвечает мусором: поля заполняет человек, а не выдумка', { timeout: 100_000 }, async () => {
  let reply = NOISE['пустой ответ'];
  const m = await serve((req, res) => (req.path === '/v1/models' ? json(res, 200, { data: [{ id: 'm' }] }) : reply(req, res)));
  await ok(t.admin.put('/ai', { enabled: true, provider: 'other', url: `${m.url}/v1`, model: 'm', key: '', limit: null, priceIn: 1, priceOut: 1 }));
  const p = await publish(t, { form: letter, steps: [ai({ id: 'x', fill: [{ id: 'answer', name: 'Ответ', type: 'long', required: true }] })] });
  const more: typeof NOISE = {
    ...NOISE, 'ответ без полей': (_q, res) => json(res, 200, { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'Я не буду отвечать в JSON' } }] }),
    'ответ оборван на полуслове': (_q, res) => json(res, 200, { choices: [{ finish_reason: 'length', message: { role: 'assistant', content: '{"values":{"field_1":"Зак' } }] }), 'пустой выбор': (_q, res) => json(res, 200, { choices: [] }),
  };
  for (const [name, x] of Object.entries(more)) {
    reply = x;
    const r = await start(t.admin, p, { data: { letter: 'Где заказ?' } });
    const state = await rest(t, r, { hurry: true });
    assert.ok(state.status === 'error' || state.wait.includes('task'), `${name}: ${JSON.stringify(state)}`);
    if (state.status === 'error') plain(state.error, name);
    else {
      const [{ id }] = await t.sql<{ id: string }[]>`select id from tasks where request_id = ${r} and status = 'open'`;
      const task = await ok(t.admin.get(`/tasks/${id}`));
      plain(task.ai?.why ?? null, name);
    }
    assert.equal(state.data.answer, undefined, `${name}: выдуманного ответа в заявке нет`);
  }
  await m.close();
});
