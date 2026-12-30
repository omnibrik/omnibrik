// Кабинет клиента: вход кодом, стена между клиентами и сотрудниками, общие заявки фирмы, купленное и переписка.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { setMailCarrier } from '../src/core/mailer.ts';
import { routes } from './guard-kit.ts';
import { Browser, codeFor, enter, fails, fakeSender, forgetLimits, kit, makeBase, nextIp, ok, publish, sendFile, sent, step, testApp, turn, when, type TestApp } from './portal-kit.ts';
import { newPortalProcess } from '@crm/shared/portal';

let t: TestApp;
let k: Awaited<ReturnType<typeof kit>>;
let anna: Browser;
let boris: Browser;
let vera: Browser;
/** Чего клиент не должен увидеть нигде и никогда. */
const INNER = ['внутренняя-заметка', 'себестоимость-500', 'Мастер Тайнов', 'Внутреннее название', 'Внутренний осмотр', 'Подрядчик', 'между-нами', 'inner.txt'];
before(async () => {
  t = await testApp();
  setMailCarrier({ ready: async () => true, send: async () => {} });
  fakeSender('email', 'email');
  k = await kit(t);
});
after(() => t.close());

test('Пока администратор не включил, кабинет, чат и формы не отвечают, а настроить можно только целиком', async () => {
  const nobody = new Browser(t, { ip: nextIp() });
  for (const r of routes(t).filter((x) => /^\/(portal|site)\//.test(x.url))) {
    const x = await new Browser(t, { ip: nextIp() }).send(r.method as 'GET', r.url.replace(/:\w+/g, k.anna), r.method === 'GET' ? undefined : {});
    assert.equal(x.status, 404, `${r.method} ${r.url}: ${x.status} ${JSON.stringify(x.body)}`);
  }
  for (const url of ['/embed/chat', `/embed/form/${'x'.repeat(30)}`]) {
    const x = await t.app.inject({ url });
    assert.deepEqual([x.statusCode, x.headers['content-security-policy']], [404, "frame-ancestors 'none'"]);
  }
  assert.match((await t.admin.put('/settings/portal', { ...k.settings, emailField: null, phoneField: null })).body.error.message, /по нему система узнаёт клиента/);
  assert.match((await t.admin.put('/settings/portal', { ...k.settings, firmField: k.base.f.Имя })).body.error.message, /менять не может/);
  await k.save();
  assert.equal((await ok(nobody.get('/portal/look'))).title, 'Кабинет Ромашки');
  await fails(nobody.get('/portal/me'), 401, 'login');
});

test('Вход кодом: незнакомый и неприглашённый получают тот же ответ, но не код; закрытый доступ сразу прекращает вход', async () => {
  const b = new Browser(t, { ip: nextIp() });
  const say = async (address: string) => { const x = await new Browser(t, { ip: nextIp() }).post('/portal/code', { way: 'email', address }); return [x.status, x.body]; };
  assert.deepEqual(await say('nobody@example.com'), await say('vera@example.com'));
  assert.deepEqual(sent, []);
  await k.invite(k.anna, k.boris);
  await ok(b.post('/portal/code', { way: 'email', address: ' Anna@Example.com ' }));
  await fails(b.post('/portal/code', { way: 'email', address: 'anna@example.com' }), 429, 'wait');
  const code = await codeFor('anna@example.com');
  await fails(b.post('/portal/enter', { code: code === '000000' ? '000001' : '000000' }), 400);
  // Код без куки начатого входа бесполезен.
  await fails(new Browser(t, { ip: nextIp() }).post('/portal/enter', { code }), 400, 'flow');
  assert.deepEqual(await ok(b.post('/portal/enter', { code })), { next: 'in' });
  assert.equal((await ok(b.get('/portal/me'))).name, 'Анна');
  await fails(b.post('/portal/enter', { code }), 400);
  const boris = await enter(t, 'boris@example.com');
  await ok(t.admin.post(`/portal-clients/${k.boris}/close`));
  await fails(boris.get('/portal/me'), 401);
  assert.deepEqual((await ok(t.admin.get('/portal-clients'))).items.map((x: any) => [x.name, x.state]).sort(), [['Анна', 'active'], ['Борис', 'closed']]);
});

test('Кука клиента не открывает ни одного маршрута сотрудника, а сеанс сотрудника ни одного маршрута кабинета', async () => {
  await k.invite(k.boris, k.vera);
  [anna, boris, vera] = [await enter(t, 'anna@example.com'), await enter(t, 'boris@example.com'), await enter(t, 'vera@example.com')];
  const all = routes(t).map((r) => ({ ...r, url: r.url.replace(/:\w+(\|:\w+)*/g, k.anna).replace('*', 'x') }));
  // Даже если браузер прислал бы куку клиента не на свой адрес, она ничего не значит: ответ тот же, что и совсем без куки.
  const status = async (r: { method: string; url: string }, cookie: string) => (await t.app.inject({ method: r.method as 'GET', url: `/api${r.url}`, remoteAddress: nextIp(), headers: { 'x-crm': '1', ...(cookie ? { cookie } : {}) }, ...(r.method === 'GET' ? {} : { payload: {} }) })).statusCode;
  const jar = [...anna.jar].map(([a, b]) => `${a}=${b}`).join('; ');
  let n = 0;
  for (const r of all.filter((x) => !x.url.startsWith('/portal/'))) {
    const [nobody, client] = [await status(r, ''), await status(r, jar)];
    assert.equal(client, nobody, `${r.method} ${r.url}`);
    if (client === 401) n++;
  }
  assert.ok(n > 250, `закрытых маршрутов: ${n}`);
  const free = ['/portal/look', '/portal/code', '/portal/enter', '/portal/choose', '/portal/register', '/portal/logout'];
  for (const r of all.filter((x) => x.url.startsWith('/portal/') && !free.includes(x.url))) {
    const x = await t.app.inject({ method: r.method as 'GET', url: `/api${r.url}`, remoteAddress: nextIp(), headers: { cookie: t.admin.cookie, 'x-crm': '1' }, ...(r.method === 'GET' ? {} : { payload: {} }) });
    assert.equal(x.statusCode, 401, `${r.method} ${r.url}: ${x.statusCode}`);
  }
  const made = await t.app.inject({ method: 'POST', url: '/api/portal/logout', remoteAddress: nextIp(), headers: { cookie: 'crm_client=x' } });
  assert.equal(made.statusCode, 403, 'чужой сайт не отправит запрос от имени клиента');
});

test('Чужую заявку, документ, переписку и внутренние поля не получить ни прямым запросом, ни косвенно', async () => {
  const photo = await sendFile(t, anna, `/portal/processes/${k.process}/files`, 'photo.txt');
  const { id } = await ok(anna.post(`/portal/processes/${k.process}`, { data: { what: 'Не греет', photo: [photo], cost: 'подмена', who: [k.vera] } }));
  const [r] = await t.sql`select data, dialog_id from requests where id = ${id}`;
  assert.deepEqual([r.data.who, r.data.cost], [[k.anna], undefined], 'клиента ставит сервер, лишних полей нет');

  // Мастер работает внутри: себестоимость, файл, обсуждение.
  const [task] = await t.sql<{ id: string }[]>`select id from tasks where request_id = ${id} and status = 'open'`;
  const up = await t.app.inject({ method: 'POST', url: '/api/files', headers: { cookie: k.master.cookie, 'x-crm': '1', 'content-type': 'multipart/form-data; boundary=b' }, payload: Buffer.from('--b\r\ncontent-disposition: form-data; name="file"; filename="inner.txt"\r\ncontent-type: text/plain\r\n\r\nтайна\r\n--b--\r\n') });
  const scan = up.json().id;
  await ok(k.master.post(`/talk/requests/${id}`, { text: 'между-нами: клиент скандальный', files: [scan] }));
  assert.deepEqual([(await ok(anna.get(`/portal/requests/${id}`))).state, (await ok(anna.get('/portal/requests'))).items[0].name], ['Мастер смотрит', 'Ремонт']);
  await ok(k.master.post(`/tasks/${task.id}/complete`, { data: { cost: 'себестоимость-500', price: '9 000 ₸', scan: [scan], person: k.master.id }, comment: 'между-нами: завысили' }));

  const seen = await ok(anna.get(`/portal/requests/${id}`));
  assert.deepEqual(seen.fields.map((f: any) => [f.name, f.text]), [['Поломка', 'Не греет'], ['Фото', 'photo.txt'], ['Цена', '9 000 ₸'], ['Кто чинит', 'Поддержка']]);
  assert.deepEqual([seen.state, seen.tone, seen.tasks.map((x: any) => x.title)], ['Ждёт вашего ответа', 'wait', ['Подтвердите цену']]);
  assert.equal((await anna.get(`/portal/files/${photo}`)).status, 200);
  await fails(anna.get(`/portal/files/${scan}`), 404);

  // Другой клиент обходит все адреса со всеми номерами, которые есть в системе.
  const ids = new Set<string>([id, photo, scan, k.anna, k.vera, k.process, r.dialog_id]);
  for (const table of ['tasks', 'client_messages', 'contacts', 'dialogs', 'rows', 'files', 'portal_sessions', 'requests']) for (const x of await t.sql<{ id: string }[]>`select id from ${t.sql(table)} limit 30`) ids.add(x.id);
  const urls = routes(t).filter((x) => x.method === 'GET' && x.url.startsWith('/portal/')).flatMap((x) => (x.url.includes(':') ? [...ids].map((v) => x.url.replace(':id', v)) : [x.url]));
  const crawl = async (b: Browser, words: string[]) => {
    for (const url of [...urls, ...[...ids].map((v) => `/portal/messages?request=${v}`)]) {
      forgetLimits();
      const x = await b.get(url);
      const text = typeof x.body === 'string' ? x.body : JSON.stringify(x.body);
      for (const w of words) assert.ok(!text.includes(w), `${url} отдал «${w}»: ${text.slice(0, 300)}`);
    }
  };
  await crawl(anna, INNER);
  await crawl(vera, [...INNER, 'Не греет', 'photo.txt', 'Анна', 'anna@', '9 000', 'содержимое']);
  for (const [method, url, body] of [['POST', `/portal/requests/${id}/cancel`, {}], ['POST', `/portal/tasks/${seen.tasks[0].id}`, { data: { yes: 'да' } }], ['POST', '/portal/messages', { request: id, text: 'я чужой' }], ['PATCH', '/portal/profile', { data: { [k.base.f.Заметка]: 'взлом' } }]] as const) await fails(vera.send(method, url, body), 404);
  await fails(anna.send('PATCH', '/portal/profile', { data: { [k.base.f.Почта]: 'vera@example.com' } }), 404);
  await ok(anna.send('PATCH', '/portal/profile', { data: { [k.base.f.Адрес]: 'Абая, 1' } }));

  // Подрядчик тоже человек снаружи, но его шаг клиенту не показывают.
  await ok(anna.post(`/portal/tasks/${seen.tasks[0].id}`, { data: { yes: 'да' } }));
  const [alien] = await t.sql<{ id: string }[]>`select id from tasks where request_id = ${id} and status = 'open'`;
  await fails(anna.get(`/portal/tasks/${alien.id}`), 404);
  assert.deepEqual([(await ok(anna.get(`/portal/requests/${id}`))).tasks, (await ok(anna.get(`/portal/requests/${id}`))).state], [[], 'В работе']);
});

test('Люди одной фирмы видят заявки друг друга, но в чужой переписке только читают', async () => {
  const [{ id }] = (await ok(anna.get('/portal/requests'))).items;
  await ok(anna.post('/portal/messages', { request: id, text: 'Когда приедете?' }));
  await fails(boris.get(`/portal/requests/${id}`), 404);
  await k.save({ firmField: k.base.f.Фирма });
  const seen = await ok(boris.get(`/portal/requests/${id}`));
  assert.deepEqual([seen.owner, seen.talk], ['Анна', 'read']);
  assert.deepEqual((await ok(boris.get(`/portal/messages?request=${id}`))).messages.map((m: any) => [m.mine, m.who, m.text]), [[false, 'Анна', 'Когда приедете?']]);
  await fails(boris.post('/portal/messages', { request: id, text: 'Пишу за Анну' }), 404);
  // Ответ Анне непрочитан только у Анны, и пока она его не открыла.
  await t.sql`insert into client_messages (dialog_id, contact_id, request_id, incoming, text, status, external_id) select dialog_id, contact_id, request_id, false, 'Завтра в десять', 'sent', 'проверка-1' from client_messages where request_id = ${id} limit 1`;
  const unread = async (c: typeof anna) => (await ok(c.get('/portal/requests'))).items.map((x: any) => [x.id === id, x.unread]).filter((x: any[]) => x[1] || x[0]);
  assert.deepEqual([await unread(anna), await unread(boris)], [[[true, 1]], [[true, 0]]]);
  await ok(anna.get(`/portal/messages?request=${id}`));
  assert.deepEqual(await unread(anna), [[true, 0]]);
  await fails(vera.get(`/portal/requests/${id}`), 404);
  await k.save({ firmField: null });
});

test('Переписка: диалог во «Входящих», ответ без имени сотрудника, письмо без текста ответа, вредное имя остаётся текстом', async () => {
  const name = '<img src=x onerror=alert(1)>';
  await ok(vera.send('PATCH', '/portal/profile', { data: { [k.base.f.Имя]: name } }));
  await ok(vera.post('/portal/messages', { text: '<script>alert(1)</script>' }));
  const [d] = await t.sql<{ id: string; name: string; row_id: string }[]>`select d.id, d.name, d.row_id from dialogs d join contacts c on c.dialog_id = d.id where c.channel = 'portal' and c.address = ${k.vera}`;
  assert.deepEqual([d.name, d.row_id], [name, k.vera]);
  const inside = await ok(t.admin.get(`/inbox/${d.id}`));
  assert.ok(JSON.stringify(inside).includes('<script>alert(1)</script>'));
  await ok(t.admin.post(`/inbox/${d.id}/messages`, { text: 'Приедем завтра, секретный ответ' }));
  await t.sql`update portal_sessions set seen_at = now() - interval '1 hour' where row_id = ${k.vera}`;
  for (let i = 0; i < 4; i++) await turn(t);
  assert.equal((await ok(vera.get('/portal/me'))).unread, 1);
  const { messages } = await ok(vera.get('/portal/messages'));
  assert.deepEqual(messages.map((m: any) => [m.mine, m.who, m.text]), [[true, '', '<script>alert(1)</script>'], [false, 'Поддержка', 'Приедем завтра, секретный ответ']]);
  assert.equal((await ok(vera.get('/portal/me'))).unread, 0);
  assert.equal((await t.sql`select 1 from client_messages where dialog_id = ${d.id} and status = 'read'`).length, 1, 'сотрудник видит, что ответ прочитан');
  const mail = await t.sql<{ letter: object }[]>`select letter from mail_jobs where address = 'vera@example.com'`;
  assert.equal(mail.length, 1);
  assert.ok(!JSON.stringify(mail).includes('секретный') && JSON.stringify(mail).includes('/portal/messages'));
});

test('Купленное: клиент открывает каждый код из нескольких, и открыть можно ещё раз после ответа', async () => {
  const goods = await makeBase(t, { Товар: { type: 'text' }, Код: { type: 'secret' } });
  for (const x of ['KEY-AAA', 'KEY-BBB', 'KEY-CCC']) await goods.add({ Товар: 'Лицензия', Код: x });
  const shop = await publish(t, {
    start: { kind: 'button' }, title: 'Покупка', teams: null, form: [],
    steps: [
      step('record', { id: 'found', op: 'find', baseId: goods.id, filter: when(goods.f.Товар, 'eq', 'Лицензия') }),
      step('task', { id: 'give', title: 'Ваши ключи', who: { kind: 'external', label: 'Покупатель' }, action: 'получает', form: [], reveal: [`step.found.${goods.f.Код}`] }),
    ],
  });
  await k.save({ processes: [...k.settings.processes, { ...newPortalProcess(shop), name: 'Покупка ключей', answers: ['give'] }] });
  const { id } = await ok(vera.post(`/portal/processes/${shop}`, { data: {} }));
  const seen = await ok(vera.get(`/portal/requests/${id}`));
  assert.ok(!JSON.stringify(seen).includes('KEY-'));
  assert.ok(seen.goods.length >= 1, JSON.stringify(seen.goods));
  const open = async () => { const out: string[] = []; for (const g of seen.goods) out.push((await ok(vera.post(`/portal/tasks/${g.task}/reveal`, { n: g.n, ...(g.row ? { row: g.row } : {}) }))).value); return out.sort(); };
  const first = await open();
  assert.ok(first.every((x) => x.startsWith('KEY-')));
  await fails(anna.post(`/portal/tasks/${seen.goods[0].task}/reveal`, { n: 0 }), 404);
  await ok(vera.post(`/portal/tasks/${seen.goods[0].task}`, { data: {} }));
  assert.deepEqual(await open(), first);
  assert.equal((await t.sql`select 1 from secret_handouts where request_id = ${id}`).length, first.length);
});

test('Просмотр глазами клиента показывает то же самое, но ничего не меняет и не отмечает прочитанным', async () => {
  const b = new Browser(t, { ip: nextIp() });
  for (const [a, v] of t.admin.cookie.split('; ').map((x) => x.split('='))) b.jar.set(a, v);
  await ok(b.post('/settings/portal/preview', { rowId: k.anna }));
  const me = await ok(b.get('/portal/me'));
  assert.deepEqual([me.name, me.preview], ['Анна', true]);
  const [{ id }] = (await ok(b.get('/portal/requests'))).items;
  await fails(b.post(`/portal/requests/${id}/cancel`), 403, 'preview');
  await fails(b.post('/portal/messages', { text: 'от имени клиента' }), 403, 'preview');
  const worker = await t.user({ roles: ['junior'], team: 'Команда 1' });
  assert.equal((await worker.post('/settings/portal/preview', { rowId: k.anna })).status, 403);
});
