// Страницы, билеты, входящие адреса и внешняя программа. Страница модуля не видит ни кук, ни содержимого CRM, а права у неё не шире, чем у смотрящего и у модуля.
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { config, root } from '../src/config.ts';
import { channelsIdle } from '../src/core/channels.ts';
import { done, example, fails, file, json, ok, put, right, runs, serve, testApp, work, type Client, type TestApp } from './plugins-kit.ts';

let t: TestApp;
let [open, closed] = ['', ''];
before(async () => {
  t = await testApp();
  // Базы, которые видит и человек, и модуль; только модуль; только человек.
  open = (await ok(t.admin.post('/bases', { name: 'Общая' }))).id;
  closed = (await ok(t.admin.post('/bases', { name: 'Закрытая' }))).id;
});
after(() => done(t));

const send = async (url: string, body?: unknown, headers: Record<string, string> = {}, method: 'GET' | 'POST' = 'POST') => {
  const r = await t.app.inject({ method, url: `/api${url}`, headers, ...(body === undefined ? {} : { payload: body as object }) });
  return { status: r.statusCode, body: String(r.headers['content-type']).includes('json') ? r.json() : r.body, headers: r.headers };
};
/** Сотрудник, которому открыта одна база. */
async function reader(base: string, name: string): Promise<Client> {
  const [r] = await t.sql<{ id: string }[]>`insert into roles (key, name) values (${name}, ${name}) returning id`;
  await t.sql`insert into grants (role_id, object, object_id, rights) values (${r.id}, 'base', ${base}, ${t.sql.json({ view: 'all', create: false, edit: 'none', remove: 'none', import: false, export: false, hidden: [], readonly: [] })})`;
  return t.user({ roles: [name] });
}
const row = async (base: string, text: string) => {
  const [f] = await t.sql<{ id: string }[]>`select id from fields where base_id = ${base} order by position limit 1`;
  return (await ok(t.admin.post(`/bases/${base}/rows`, { data: { [f.id]: text } }))).row.id as string;
};
const page = (id: string, more: object = {}) => file({
  id, rights: [right('bases', 'write', 'chosen')], settings: [{ id: 'a', name: 'База', kind: 'base' }, { id: 'b', name: 'Ещё база', kind: 'base' }], pages: { main: '<p id="x">страница</p><script>crm.ready.then(() => {})</script>' }, code: 'export async function hello({ data }) { return { who: crm.user.name, data } } export async function hidden() { return 1 }',
  panels: [{ id: 'main', name: 'Страница', place: 'row', bases: ['a'], view: { html: 'main' }, actions: ['hello'] }], ...more,
});

test('у своей страницы нет адреса, кук и сети, а уйти на чужой адрес ей нечем', async () => {
  await put(t, page('test.page'));
  await ok(t.admin.put('/modules/test.page/settings', { values: { a: open, b: closed } }));
  const id = await row(open, 'Первая');
  const f = await ok(t.admin.post('/modules/test.page/panels/main/frame', { subject: { kind: 'row', id } }));
  assert.doesNotMatch(f.sandbox, /same-origin|top-navigation|popups/);
  const r = await send(f.src.replace('/api', ''), undefined, {}, 'GET');
  assert.equal(r.status, 200);
  const policy = String(r.headers['content-security-policy']);
  for (const x of [/^sandbox allow-scripts allow-forms;/, /default-src 'none'/, /connect-src 'none'/, /frame-src 'none'/, /form-action 'none'/, /webrtc 'block'/]) assert.match(policy, x);
  assert.equal(r.headers['set-cookie'], undefined);
  assert.match(r.body, /<iframe sandbox="allow-scripts allow-forms" srcdoc="/);
  assert.doesNotMatch(r.body, new RegExp(f.ticket), 'билета внутри страницы нет');
});

test('билет даёт не больше, чем есть и у смотрящего, и у модуля; чужой, подделанный и просроченный не работают', async (x) => {
  const [who, stranger] = [await reader(open, 'seer'), await reader(closed, 'other')];
  const [mine, hidden] = [await row(open, 'Моя'), await row(closed, 'Не моя')];
  const { ticket } = await ok(who.post('/modules/test.page/panels/main/frame', { subject: { kind: 'row', id: mine } }));
  const ask = (body: object, tk = ticket) => send('/modules/ask', { ticket: tk, ...body });
  assert.equal((await ask({ call: 'rows.get', input: { row: mine } })).status, 200);
  // Модулю эта база открыта, а человеку нет. Писать модулю можно, а этому человеку нельзя.
  assert.equal((await ask({ call: 'rows.get', input: { row: hidden } })).status, 403);
  assert.notEqual((await ask({ call: 'rows.update', input: { base: 'Общая', items: [{ row: mine, fields: { Название: 'Взлом' } }] } })).status, 200);
  for (const call of ['people.list', 'config.get', 'modules.install', 'rows.reveal']) assert.equal((await ask({ call })).status, 403, call);
  assert.deepEqual((await ask({ run: 'hello', input: 5 })).body.value, { who: (await t.sql<{ name: string }[]>`select name from users where id = ${who.id}`)[0].name, data: 5 });
  assert.equal((await ask({ run: 'hidden' })).status, 404);
  // Чужая строка: ни страницы, ни билета.
  await fails(who.post('/modules/test.page/panels/main/frame', { subject: { kind: 'row', id: hidden } }), 403);
  await fails(stranger.post('/modules/test.page/panels/main/frame', { subject: { kind: 'row', id: mine } }), 403);

  // Разработчик знает секрет подписи, но выписать билет на чужое имя не может.
  const { secret } = await ok(t.admin.post('/modules/test.page/sign-secret', {}));
  const [head, claims] = ticket.split('.');
  const c = JSON.parse(Buffer.from(claims, 'base64url').toString());
  const signed = (more: object) => {
    const body = `${head}.${Buffer.from(JSON.stringify({ ...c, ...more })).toString('base64url')}`;
    return `${body}.${createHmac('sha256', Buffer.from(secret.replace('whsec_', ''), 'base64')).update(body).digest('base64url')}`;
  };
  assert.equal((await ask({ run: 'hello' }, signed({}))).status, 200, 'тот же билет');
  for (const more of [{ sub: t.admin.id }, { exp: c.exp + 9999 }, { object: hidden }, { aud: 'test.other' }]) assert.equal((await ask({ run: 'hello' }, signed(more))).status, 401, JSON.stringify(more));
  assert.equal((await ask({ run: 'hello' }, `${ticket}x`)).status, 401);
  assert.equal((await ask({ run: 'hello' }, '')).status, 401);

  x.mock.timers.enable({ apis: ['Date'], now: Date.now() + 301_000 });
  assert.equal((await ask({ run: 'hello' })).status, 401, 'через пять минут билет не служит');
  assert.equal((await send(`/modules/page?ticket=${ticket}`, undefined, {}, 'GET')).status, 401);
  x.mock.timers.reset();
  await t.sql`update users set status = 'blocked' where id = ${who.id}`;
  assert.equal((await ask({ run: 'hello' })).status, 401, 'человеку закрыли вход');
});

test('страница разработчика не может лежать на адресе CRM и получает билет в адресе', async (x) => {
  const own = new URL(config.publicUrl);
  config.innerHosts.push(own.host, 'pages.test');
  x.after(() => (config.innerHosts = config.innerHosts.filter((h) => h !== own.host && h !== 'pages.test')));
  const f = (url: string) => page('test.outer', { panels: [{ id: 'main', name: 'Страница', place: 'row', bases: ['a'], view: { url } }] });
  await fails(t.admin.post('/modules/preview', { file: f(`${own.origin}/evil`) }), 400, /адресе самой CRM/);
  const p = await put(t, f('http://pages.test/panel'));
  assert.deepEqual(p.hosts.map((h: any) => h.host), ['pages.test']);
  await ok(t.admin.put('/modules/test.outer/settings', { values: { a: open } }));
  const frame = await ok(t.admin.post('/modules/test.outer/panels/main/frame', { subject: { kind: 'row', id: await row(open, 'Для панели') } }));
  assert.equal(frame.origin, 'http://pages.test');
  assert.equal(new URL(frame.src).searchParams.get('ticket'), frame.ticket);
  // Тот же сервер под другим именем: страница оказалась бы на адресе, с которого открыта CRM.
  const same = await t.app.inject({ method: 'POST', url: '/api/modules/test.outer/panels/main/frame', headers: { cookie: t.admin.cookie, 'x-crm': '1', host: 'pages.test' }, payload: { subject: { kind: 'row', id: await row(open, 'Ещё') } } });
  assert.equal(same.statusCode, 400);
});

test('входящий адрес модуля принимает запрос, отвечает чужому сервису и не выполняется в браузере', async () => {
  const f = file({
    id: 'test.hook', settings: [{ id: 'key', name: 'Ключ', kind: 'secret', required: true }], hooks: [{ id: 'now', name: 'Сразу', answer: true, run: { fn: 'now' } }, { id: 'later', name: 'Потом', run: { fn: 'later' } }],
    code: `export async function now({ method, query, raw, headers }) { if (method === 'GET') return { type: 'text/html', body: '<script>alert(' + query.x + ')</script>' }; if (headers['x-sign'] !== await crm.secrets.sign('key', raw)) throw new Error('Подпись не подошла'); return { got: JSON.parse(raw).n } }
      export async function later({ body }) { await crm.store.set('last', body); crm.log('принято', body.n); }`,
  });
  await put(t, f);
  await ok(t.admin.put('/modules/test.hook/settings', { secrets: { key: 'hook-key' } }));
  const urls = Object.fromEntries((await ok(t.admin.get('/modules/test.hook'))).hookUrls.map((h: any) => [h.id, new URL(h.url).pathname.replace('/api', '')]));
  const body = { n: 7 };
  const sign = createHmac('sha256', 'hook-key').update(JSON.stringify(body)).digest('hex');
  assert.deepEqual((await send(urls.now, body, { 'x-sign': sign })).body, { got: 7 });
  assert.equal((await send(urls.now, body, { 'x-sign': 'нет'.length.toString() })).body.error.message, 'Подпись не подошла');
  const html = await send(`${urls.now}?x=1`, undefined, {}, 'GET');
  assert.match(String(html.headers['content-security-policy']), /^sandbox; default-src 'none'$/);
  assert.equal(html.headers['x-content-type-options'], 'nosniff');
  assert.deepEqual((await send(urls.later, body)).body, { ok: true });
  await work(t);
  assert.deepEqual((await runs(t, 'test.hook')).find((r) => r.title === 'Потом').log, ['принято 7']);
  assert.equal((await send(urls.now.replace(/hook\/.*\//, `hook/${'x'.repeat(43)}/`), body)).status, 404);
  assert.equal((await send(urls.later, 'x'.repeat(1_100_000), { 'content-type': 'text/plain' })).status, 413);
  await ok(t.admin.post('/modules/test.hook/switch', { on: false }));
  assert.equal((await send(urls.later, body)).status, 503);
});

test('«Свой мессенджер»: внешняя программа принимает и отправляет сообщения, показывает панель', async (x) => {
  const sent: any[] = [];
  const chat = await serve((req, res) => {
    sent.push([req.headers.authorization, JSON.parse(req.body)]);
    return json(res, JSON.parse(req.body).chat === 'chat-gone' ? 404 : 200, { id: `out-${sent.length}` });
  });
  // CRM слушает по-настоящему: программа обращается к ней по сети.
  const crmUrl = await t.app.listen({ port: 0, host: '127.0.0.1' });
  const port = await new Promise<number>((r) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => r(p));
    });
  });
  config.innerHosts.push(`127.0.0.1:${port}`);
  const f = JSON.parse(JSON.stringify(await example('messenger')).replaceAll('https://messenger.example.com', `http://127.0.0.1:${port}`));
  // Уборка до первой проверки: иначе упавшая проверка оставит службы работать, и тест не закончится.
  let app: ChildProcess | null = null;
  x.after(async () => {
    app?.kill();
    config.innerHosts = config.innerHosts.filter((h) => h !== `127.0.0.1:${port}`);
    await chat.close();
  });
  await put(t, f);
  const clients = (await ok(t.admin.post('/bases', { name: 'Клиенты мессенджера' }))).id;
  await ok(t.admin.put('/modules/example.messenger/settings', { values: { clients } }));
  const [{ token }, { secret }] = [await ok(t.admin.post('/modules/example.messenger/key')), await ok(t.admin.post('/modules/example.messenger/sign-secret', {}))];
  const program = spawn(process.execPath, [resolve(root, 'examples/modules/messenger/server.ts')], { env: { ...process.env, CRM_URL: crmUrl, CRM_KEY: token, CRM_SECRET: secret, MESSENGER_URL: chat.url, MESSENGER_TOKEN: 'messenger-token', PORT: String(port) }, stdio: ['ignore', 'pipe', 'inherit'] });
  app = program;
  await new Promise((r) => program.stdout.once('data', r));
  assert.deepEqual(await ok(t.admin.post('/modules/example.messenger/check')), { ok: true, text: 'Программа отвечает, ключ CRM подходит', log: [] });

  const from = (body: object, key = 'messenger-token') => fetch(`http://127.0.0.1:${port}/messenger`, { method: 'POST', headers: { 'x-token': key }, body: JSON.stringify(body) });
  assert.equal((await from({ type: 'message', id: 'in-1', chat: 'chat-1' }, 'чужой'.length.toString())).status, 401);
  const got = await (await from({ type: 'message', id: 'in-1', chat: 'chat-1', name: 'Ольга', text: 'Здравствуйте' })).json() as { dialog: string; repeated: boolean };
  assert.equal(((await (await from({ type: 'message', id: 'in-1', chat: 'chat-1', text: 'Здравствуйте' })).json()) as any).repeated, true);
  const dialog = await ok(t.admin.get(`/inbox/${got.dialog}`));
  assert.deepEqual(dialog.messages.map((m: any) => m.text), ['Здравствуйте']);
  await ok(t.admin.post(`/inbox/${got.dialog}/messages`, { text: 'Добрый день' }));
  await work(t);
  await channelsIdle();
  assert.deepEqual(sent, [['Bearer messenger-token', { chat: 'chat-1', text: 'Добрый день' }]]);
  await from({ type: 'read', id: 'out-1', chat: 'chat-1' });
  assert.equal((await ok(t.admin.get(`/inbox/${got.dialog}`))).messages.at(-1).status, 'read');

  // Чужой запрос без подписи программа не выполняет, а панель отдаёт только с билетом.
  assert.equal((await fetch(`http://127.0.0.1:${port}/crm/send`, { method: 'POST', body: '{}' })).status, 401);
  const id = await row(clients, 'chat-1');
  const frame = await ok(t.admin.post('/modules/example.messenger/panels/talk/frame', { subject: { kind: 'row', id } }));
  assert.equal((await fetch(frame.src)).status, 200);
  assert.equal((await fetch(frame.src.replace(/ticket=[^&]+/, 'ticket=a.b.c'))).status, 401);
  // Канал принадлежит модулю: другой модуль и обычный ключ в него писать не могут.
  const key = await ok(t.admin.post('/keys', { name: 'Проверка', rights: { scopes: { inbox: { '*': 'write' } }, extras: [] } }));
  assert.equal((await send('/v1/channels.receive', { channel: 'chat', address: 'a', id: '1', text: 'x' }, { authorization: `Bearer ${key.token}` })).status, 403);
  // Ключ программы не может больше, чем одобрили модулю, а у выключенного не работает вовсе.
  assert.equal((await send('/v1/people.list', {}, { authorization: `Bearer ${token}` })).status, 403);
  await ok(t.admin.post('/modules/example.messenger/switch', { on: false }));
  assert.equal((await send('/v1/me.get', {}, { authorization: `Bearer ${token}` })).status, 401);
});
