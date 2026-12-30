// Подключённые сервисы: инструменты, разрешения, вход, защита от внутренних адресов.
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { after, before, test } from 'node:test';
import { z } from 'zod';
// Стенд подключается первым: он загружает модули сервера в том же порядке, что и сам сервер.
import { draft, ok, publish, start, testApp, view, type TestApp } from './bricks-kit.ts';
import { config } from '../src/config.ts';
import { safeFetch } from '../src/modules/connections/net.ts';
import { network } from '../src/modules/engine/http.ts';
import { connect, fakeService, rest, serve, tool, withLogin, type FakeService, type FakeTool } from './connections-kit.ts';

let t: TestApp;
let s: FakeService;
const KEY = 'service-key-0123456789';
const makeEvent: FakeTool = {
  name: 'create_event', title: 'Создать встречу', about: 'Добавляет встречу в календарь',
  input: z.object({ title: z.string().describe('Название'), minutes: z.number().int(), guests: z.array(z.string()).optional(), place: z.object({ city: z.string() }).optional() }),
  output: z.object({ id: z.string(), price: z.number(), link: z.string() }),
  run: (a) => ({ id: 'ev-1', price: 1500.5, link: `https://calendar.example/${encodeURIComponent(a.title)}?key=${KEY}` }),
};
const find: FakeTool = { name: 'find_event', title: 'Найти встречу', input: z.object({ text: z.string() }), reads: true, run: () => 'Нашлась одна встреча' };

before(async () => {
  t = await testApp();
  s = await fakeService([makeEvent, find]);
});
after(async () => {
  await t.close();
  await s.close();
});

test('инструмент подключён, вызван, и ответ попал в поля; ключ нигде не виден', async () => {
  s.gate = (req, res) => {
    if (req.path.startsWith('/mcp') && req.headers['x-token'] !== KEY) return res.writeHead(401).end(`bad ${req.headers['x-token']}`), true;
    return false;
  };
  const { id } = await ok(t.admin.post('/connections', { name: 'Календарь', url: `${s.url}/mcp`, auth: 'key', header: 'X-Token', key: 'wrong-key-123456' }));
  const bad = await ok(t.admin.post(`/connections/${id}/check`));
  assert.equal(bad.status, 'error');
  assert.match(bad.error, /не принял ключ/);
  await ok(t.admin.patch(`/connections/${id}`, { key: KEY }));
  const c = await ok(t.admin.post(`/connections/${id}/check`));
  assert.equal(c.status, 'ok', c.error);
  assert.deepEqual(c.tools.map((x: any) => [x.name, x.changes, x.allowed]), [['find_event', false, false], ['create_event', true, false]], 'сами инструменты не включаются');
  assert.deepEqual(c.tools[1].fields.map((f: any) => [f.name, f.required]), [['title', true], ['minutes', true], ['guests', false], ['place: city', false]]);

  const step = tool({
    id: 'ev', connectionId: id, tool: 'create_event',
    inputs: [{ path: 'title', text: 'Встреча: {{data.topic}}' }, { path: 'minutes', value: { ref: 'data.minutes' } }, { path: 'guests', text: 'один, два' }, { path: 'place.city', value: { value: 'Осло' } }],
    save: [{ path: 'id', field: { id: 'event', name: 'Номер встречи', type: 'text', required: true } }, { path: 'price', field: { id: 'price', name: 'Цена', type: 'money' } }, { path: 'link', field: { id: 'link', name: 'Ссылка', type: 'url' } }],
  });
  const form = [{ id: 'topic', name: 'Тема', type: 'text' as const }, { id: 'minutes', name: 'Минут', type: 'number' as const }];
  assert.match(await (await draft(t, { form, steps: [step] })).issues(), /ev: Инструмент «create_event».+не разрешён/);
  await ok(t.admin.put(`/connections/${id}/tools`, { allowed: ['create_event'] }));
  const p = await publish(t, { form, steps: [step] });
  const r = await start(t.admin, p, { data: { topic: 'Договор', minutes: 30 } });
  const done = await rest(t, r);
  assert.equal(done.status, 'done', done.error ?? '');
  assert.deepEqual(s.calls.at(-1), { name: 'create_event', args: { title: 'Встреча: Договор', minutes: 30, guests: ['один', 'два'], place: { city: 'Осло' } } });
  assert.equal(done.data.event, 'ev-1');
  assert.equal(done.data.price, 150050);
  assert.ok(done.data.link.endsWith('key=•••'), 'сервис прислал наш ключ обратно, а в заявку он не попал');
  assert.ok((await view(t, r)).log.some((l) => l.text.includes('Календарь')));

  // Неподходящее значение до сервиса не доходит.
  const n = s.calls.length;
  const wrong = await rest(t, await start(t.admin, p, { data: { topic: 'Договор', minutes: 1.5 } }));
  assert.match(wrong.error!, /minutes.+целое число/);
  assert.equal(s.calls.length, n);

  const everywhere = JSON.stringify([
    (await t.admin.get('/connections')).body, (await t.admin.get('/connections/tools')).body, (await t.admin.get('/audit?limit=200')).body, (await t.admin.get('/config')).body, await view(t, r),
    await t.sql`select payload from timers`, await t.sql`select * from connection_tools`, await t.sql`select data, steps, state from requests`, await t.sql`select text, data from request_log`, await t.sql`select error from connections`,
  ]);
  assert.ok(!everywhere.includes(KEY));
  assert.ok(everywhere.includes('Календарь'));

  // Ключ не уходит на новый адрес, если его не вписали заново.
  assert.match((await t.admin.patch(`/connections/${id}`, { url: 'https://other.example/mcp' })).body.error.message, /впишите ключ/);
  s.gate = null;
});

test('новый инструмент не включается сам, а изменившийся ждёт решения', async () => {
  const id = await connect(t, s, ['find_event', 'create_event']);
  const names = async () => (await ok(t.admin.get('/connections/tools'))).find((x: any) => x.id === id).tools.map((x: any) => x.name).sort();
  assert.deepEqual(await names(), ['create_event', 'find_event']);

  const before = s.tools;
  s.tools = [{ ...find, reads: false, input: z.object({ text: z.string(), limit: z.number() }) }, { name: 'delete_all', input: z.object({}), destroys: true, run: () => 'удалено' }];
  const now = await ok(t.admin.post(`/connections/${id}/check`));
  const by = Object.fromEntries(now.tools.map((x: any) => [x.name, x]));
  assert.deepEqual([by.delete_all.allowed, by.delete_all.fresh, by.delete_all.destroys], [false, true, true]);
  assert.deepEqual([by.find_event.allowed, by.find_event.news], [false, ['теперь меняет данные', 'новое обязательное поле «limit»']]);
  assert.deepEqual([by.create_event.allowed, by.create_event.gone], [false, true]);
  assert.deepEqual(await names(), [], 'опасное и пропавшее в процессах не работает');

  await ok(t.admin.put(`/connections/${id}/tools`, { allowed: ['find_event'] }));
  assert.deepEqual(await names(), ['find_event']);
  const after = await ok(t.admin.post(`/connections/${id}/check`));
  assert.deepEqual(after.tools.map((x: any) => [x.name, x.fresh, x.news.length]), [['find_event', false, 0], ['delete_all', false, 0]]);
  s.tools = before;
});

test('ошибка сервиса останавливает шаг или пропускает его, а меняющий вызов сам не повторяется', async () => {
  const tools: FakeTool[] = [
    { name: 'fail', input: z.object({}), run: () => { throw new Error('Мест нет'); } },
    { name: 'slow', input: z.object({}), reads: true, run: () => new Promise((r) => setTimeout(() => r('поздно'), 8000)) },
    { name: 'pay', input: z.object({}), run: () => 'оплачено' },
  ];
  const x = await fakeService(tools);
  const id = await connect(t, x, ['fail', 'slow', 'pay']);
  const stop = await rest(t, await start(t.admin, await publish(t, { steps: [tool({ id: 'a', connectionId: id, tool: 'fail' })] })));
  assert.equal(stop.status, 'error');
  assert.match(stop.error!, /Мест нет/);
  const skip = await publish(t, {
    steps: [tool({ id: 'a', connectionId: id, tool: 'fail', onError: 'continue' }), { id: 'q', kind: 'condition', question: 'Сервис выполнил?', branches: [{ id: 'y', label: 'Да', rule: { match: 'all', items: [{ id: 'c', field: 'step.a.called', op: 'eq', value: true }] }, steps: [] }, { id: 'n', label: 'Нет', rule: null, steps: [{ id: 'e', kind: 'end', label: 'Без сервиса', outcome: 'fail' }] }] }],
  });
  assert.equal((await rest(t, await start(t.admin, skip))).status, 'failed');
  const late = await rest(t, await start(t.admin, await publish(t, { steps: [tool({ id: 'a', connectionId: id, tool: 'slow', seconds: 5 })] })));
  assert.match(late.error!, /не ответил за 5 секунд/);

  // Сервер упал посреди вызова: сделал ли сервис дело, неизвестно.
  const p = await publish(t, { steps: [tool({ id: 'a', connectionId: id, tool: 'pay' })] });
  const r = await start(t.admin, p);
  await t.sql`update timers set payload = payload || '{"started": true}' where request_id = ${r}`;
  assert.match((await rest(t, r)).error!, /Связь прервалась/);
  assert.equal(x.calls.filter((c) => c.name === 'pay').length, 0);
  // Разрешение забрали, пока заявка стояла: вызова не будет.
  const q = await start(t.admin, p);
  await ok(t.admin.put(`/connections/${id}/tools`, { allowed: [] }));
  assert.match((await rest(t, q)).error!, /не разрешён/);
  assert.equal(x.calls.filter((c) => c.name === 'pay').length, 0);
  await x.close();
});

test('внутренний адрес закрыт: прямо, через перенаправление и через смену DNS', async () => {
  const add = (url: string) => t.admin.post('/connections', { name: `Адрес ${url}`.slice(0, 80), url, auth: 'none' });
  for (const url of ['http://example.com/mcp', 'http://127.0.0.1:1/mcp', 'ftp://example.com', 'https://user:pass@example.com/mcp', 'мусор']) assert.equal((await add(url)).status, 400, url);
  // Через интерфейс внутренний адрес не разрешить: имя сохранится, а соединения не будет.
  const real = { ...network };
  const looked: string[] = [];
  let answers: string[][] = [];
  network.resolve = async (host) => (looked.push(host), (answers.shift() ?? ['10.0.0.5']).map((address) => ({ address, family: 4 })));
  try {
    for (const url of ['https://inside.example/mcp', 'https://10.0.0.5/mcp', 'https://[::1]/mcp', 'https://169.254.169.254/latest']) {
      const { id } = await ok(add(url));
      const c = await ok(t.admin.post(`/connections/${id}/check`));
      assert.equal(c.status, 'error');
      assert.match(c.error, /внутреннюю сеть/, url);
      await ok(t.admin.del(`/connections/${id}`));
    }

    // Разрешённый сервис перенаправляет внутрь. За ним не идут, даже если адрес меняется только портом.
    let hit = 0;
    const inside = await serve((_req, res) => (hit++, res.end('{}')));
    config.innerHosts = config.innerHosts.filter((h) => h !== inside.host);
    for (const to of [`${inside.url}/mcp`, 'https://inside.example/mcp']) {
      s.gate = (_req, res) => (res.writeHead(307, { location: to }).end(), true);
      const { id } = await ok(t.admin.post('/connections', { name: `Перенаправление ${to}`, url: `${s.url}/mcp`, auth: 'none' }));
      assert.equal((await ok(t.admin.post(`/connections/${id}/check`))).status, 'error');
    }
    s.gate = null;
    assert.equal(hit, 0);
    await inside.close();

    // Имя сначала ведёт наружу, потом внутрь. Подключаемся к тому адресу, который проверили, и второй раз имя не спрашиваем.
    let connected = 0;
    const plain = createServer((c) => (connected++, c.destroy()));
    await new Promise<void>((r) => plain.listen(0, '127.0.0.1', r));
    const port = (plain.address() as { port: number }).port;
    network.isInternal = (ip) => ip !== '127.0.0.1' && real.isInternal(ip);
    looked.length = 0;
    answers = [['127.0.0.1'], ['10.0.0.5'], ['127.0.0.1', '10.0.0.5']];
    await assert.rejects(safeFetch(`https://change.example:${port}/`), /Не удалось связаться/);
    assert.deepEqual([connected, looked.length], [1, 1]);
    await assert.rejects(safeFetch(`https://change.example:${port}/`), /внутреннюю сеть/);
    await assert.rejects(safeFetch(`https://change.example:${port}/`), /внутреннюю сеть/, 'один из двух адресов внутренний');
    assert.equal(connected, 1);
    plain.close();
  } finally {
    Object.assign(network, real);
  }
});

test('вход через сервис: код одноразовый и только для того, кто начал; токен обновляется сам', async () => {
  const x = await fakeService([find]);
  const { state, agree } = withLogin(x);
  const other = await t.user({ roles: ['admin'] });
  const { id } = await ok(t.admin.post('/connections', { name: 'Диск', url: `${x.url}/mcp`, auth: 'oauth' }));
  assert.equal((await ok(t.admin.post(`/connections/${id}/check`))).status, 'login');
  const { url } = await ok(t.admin.post(`/connections/${id}/login`));
  assert.ok(url.startsWith(`${x.url}/authorize?`));
  assert.equal(new URL(url).searchParams.get('code_challenge_method'), 'S256');
  const back = agree(url);
  assert.equal((await other.post('/connections/back', back)).status, 400, 'чужой вход не закончить');
  assert.equal((await t.admin.post('/connections/back', { ...back, state: 'x' })).status, 400);
  const c = await ok(t.admin.post('/connections/back', back));
  assert.equal(c.status, 'ok', c.error);
  assert.equal((await t.admin.post('/connections/back', back)).status, 400, 'второй раз код не принимается');

  await ok(t.admin.put(`/connections/${id}/tools`, { allowed: ['find_event'] }));
  const old = state.access;
  state.access = 'срок вышел';
  const p = await publish(t, { steps: [tool({ id: 'a', connectionId: id, tool: 'find_event', inputs: [{ path: 'text', text: 'встреча' }], save: [{ path: 'text', field: { id: 'found', name: 'Нашли', type: 'text' } }] })] });
  // Две заявки сразу обновляют токен один раз: ключ обновления одноразовый.
  const runs = await Promise.all([start(t.admin, p), start(t.admin, p)]);
  for (const r of runs) {
    const done = await rest(t, r);
    assert.equal(done.status, 'done', done.error ?? '');
    assert.equal(done.data.found, 'Нашлась одна встреча');
  }
  assert.equal(state.refreshed, 1);
  assert.notEqual(state.access, old);
  const all = JSON.stringify([(await t.admin.get('/connections')).body, (await t.admin.get('/config')).body, (await t.admin.get('/audit?limit=200')).body]);
  assert.ok(![state.access, state.refresh, back.code].some((secret) => all.includes(secret)));

  // Доступ отозвали: шаг просит войти, а не падает непонятно.
  state.access = 'отозван';
  state.refresh = 'отозван';
  assert.match((await rest(t, await start(t.admin, p))).error!, /нужно войти/);
  await x.close();
});

test('настройки сервисов открыты только тем, у кого есть право на настройки', async () => {
  const id = await connect(t, s, ['find_event']);
  const lead = await t.user({ roles: ['lead'] });
  for (const [method, url] of [['get', '/connections'], ['post', '/connections'], ['post', `/connections/${id}/check`], ['put', `/connections/${id}/tools`], ['del', `/connections/${id}`], ['post', `/connections/${id}/login`], ['post', '/connections/back'], ['post', '/connections/try'], ['get', '/connections/asks'], ['post', '/connections/permits'], ['get', '/ai'], ['put', '/ai'], ['post', '/ai/check'], ['get', '/ai/usage']] as const) {
    assert.equal((await lead[method](url, method === 'get' ? undefined : {})).status, 403, `${method} ${url}`);
  }
  const step = tool({ id: 'a', connectionId: id, tool: 'find_event', inputs: [{ path: 'text', text: '{{data.q}}' }], save: [{ path: 'text', field: { id: 'found', name: 'Нашли', type: 'text' } }] });
  const tried = await ok(t.admin.post('/connections/try', { step, values: { 'data.q': 'встреча' } }));
  assert.deepEqual(tried, { text: 'Нашлась одна встреча', saved: [{ name: 'Нашли', path: 'text', value: 'Нашлась одна встреча' }] });
});
