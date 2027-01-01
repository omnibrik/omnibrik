// Клиенты, ссылки, модули, документы и справочные адреса, которые раньше не вызывала ни одна проверка. Дело, без прав, негодное, повтор, чужой номер.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { after, before, beforeEach, test } from 'node:test';
import { addDays } from '@crm/shared/report';
import { ourToday } from '@crm/shared/zone';
import { emptyDef } from '@crm/shared/process';
import { NOWHERE } from './every-kit.ts';
import type { Client } from './helpers.ts';
import { HOME, MCP } from './agent-kit.ts';
import { done, file, put, work } from './plugins-kit.ts';
import { newPortalProcess } from '@crm/shared/portal';
import { newSlot, type SlotRules } from '@crm/shared/slots';
import { Browser, enter, fails, fakeSender, forgetLimits, kit, makeBase, nextIp, ok, publish, sendFile, step, testApp, type TestApp } from './portal-kit.ts';

let t: TestApp;
let a: Client;
let k: Awaited<ReturnType<typeof kit>>;
let junior: Client;
before(async () => {
  t = await testApp();
  a = t.admin;
  fakeSender('email', 'email');
  k = await kit(t);
  await k.save();
  await k.invite(k.anna, k.boris);
});
beforeEach(async () => {
  forgetLimits();
  junior = await t.user({ roles: ['junior'] });
});
after(() => done(t));
const shut = async (r: Promise<{ status: number; body: any }>) => {
  const x = await r;
  assert.ok([401, 403, 404].includes(x.status), `${x.status} ${JSON.stringify(x.body).slice(0, 200)}`);
};
const day = (n: number) => addDays(ourToday(), n);
const daily = (o: Partial<SlotRules> = {}): SlotRules => ({ ...newSlot(), hours: [{ days: [1, 2, 3, 4, 5, 6, 7], from: '09:00', to: '12:00' }], holidays: false, notice: 0, ...o });
const guest = () => new Browser(t, { ip: nextIp() });

test('кабинет клиента: документы, профиль и файлы видит только он сам', async () => {
  const anna = await enter(t, 'anna@example.com');
  const boris = await enter(t, 'boris@example.com');
  assert.deepEqual(await ok(anna.get('/portal/documents')), []);
  const profile = await ok(anna.get('/portal/profile'));
  assert.equal(profile.data[k.base.f.Имя], 'Анна');
  assert.ok(!JSON.stringify(profile).includes('внутренняя-заметка'), 'внутреннее поле в профиль не попало');
  for (const url of ['/portal/documents', '/portal/profile']) {
    await shut(guest().get(url));
    await shut(junior.get(url));
  }
  // Файлы: в профиле поля для файла нет, к сообщению файл приложить можно, если это разрешено.
  await assert.rejects(sendFile(t, anna, '/portal/profile/files', 'скан.txt'), /файл/i);
  await k.save({ files: true } as never);
  assert.ok(await sendFile(t, anna, '/portal/messages/files', 'фото.txt'));
  await k.save({ files: false } as never);
  await assert.rejects(sendFile(t, anna, '/portal/messages/files', 'фото.txt'), /404|не прикладывают|Файлы/);
  assert.deepEqual((await ok(a.get(`/portal-clients/${k.anna}`))).state !== undefined, true);
  await shut(junior.get(`/portal-clients/${k.anna}`));
  await fails(a.get(`/portal-clients/${NOWHERE}`), 404);

  // Вопрос клиенту с файлом и временем: открыть его может только тот клиент, которого спрашивают.
  const ask = await publish(t, {
    start: { kind: 'button' }, title: 'Приём', teams: null, form: [{ id: 'who', name: 'Клиент', type: 'link', linkBaseId: k.base.id }],
    steps: [step('task', { id: 'ask', title: 'Когда удобно?', who: { kind: 'external', label: 'Клиент' }, action: 'выбирает время', form: [{ id: 'at', name: 'Время', type: 'datetime', slot: daily({ roles: [await t.id('roles', 'lead')] }) }, { id: 'scan', name: 'Скан', type: 'file' }] })],
  });
  await k.save({ processes: [...k.settings.processes, { ...newPortalProcess(ask), name: 'Приём', by: 'who', answers: ['ask'], fields: [] }] });
  await ok(a.post(`/processes/${ask}/start`, { data: { who: k.anna } }));
  await t.settle();
  const [{ id: task }] = await t.sql`select k.id from tasks k join requests r on r.id = k.request_id where r.process_id = ${ask}`;
  const free = await ok(anna.get(`/portal/tasks/${task}/slots?field=at&from=${day(3)}`));
  assert.ok(free.days.length, JSON.stringify(free).slice(0, 200));
  await fails(anna.get(`/portal/tasks/${task}/slots`), 400);
  assert.ok(await sendFile(t, anna, `/portal/tasks/${task}/files`, 'скан.txt'));
  await shut(boris.get(`/portal/tasks/${task}/slots?field=at&from=${day(3)}`));
  await assert.rejects(sendFile(t, boris, `/portal/tasks/${task}/files`, 'скан.txt'), /404/);
  await fails(anna.get(`/portal/tasks/${NOWHERE}/slots?field=at&from=${day(3)}`), 404);
});

test('внешняя ссылка задачи: свободное время и файл без входа, с чужой ссылкой ничего', async () => {
  const id = await publish(t, {
    start: { kind: 'button' }, title: 'Подрядчик', teams: null, form: [],
    steps: [step('task', { id: 'out', title: 'Когда приедете?', who: { kind: 'external', label: 'Подрядчик' }, action: 'приезжает', form: [{ id: 'at', name: 'Время', type: 'datetime', slot: daily({ roles: [await t.id('roles', 'lead')] }) }, { id: 'scan', name: 'Акт', type: 'file' }] })],
  });
  await ok(a.post(`/processes/${id}/start`, { data: {} }));
  await t.settle();
  const [task] = await t.sql`select k.token from tasks k join requests r on r.id = k.request_id where r.process_id = ${id}`;
  assert.ok(task.token);
  const g = guest();
  assert.ok((await ok(g.get(`/x/${task.token}/slots?field=at&from=${day(2)}`))).days.length);
  await fails(g.get(`/x/${task.token}/slots?field=at&from=завтра`), 400);
  await fails(g.get(`/x/${task.token}/slots?field=нет&from=${day(2)}`), 400).catch(() => fails(g.get(`/x/${task.token}/slots?field=нет&from=${day(2)}`), 404));
  await fails(g.get(`/x/${'a'.repeat(32)}/slots?field=at&from=${day(2)}`), 404);
  const own = await sendFile(t, g, `/x/${task.token}/files`, 'акт.txt');
  await assert.rejects(sendFile(t, g, `/x/${'a'.repeat(32)}/files`, 'акт.txt'));
  await ok(g.post(`/x/${task.token}`, { data: { scan: [own] } }));
  await t.settle();
  const late = await g.get(`/x/${task.token}/slots?field=at&from=${day(2)}`);
  assert.ok(late.status >= 400 && late.status < 500, `после ответа ссылка закрыта: ${late.status}`);
  await fails(g.post(`/answer/${'a'.repeat(40)}`, { status: 'paid' }), 404);
});

test('форма на сайте: свободное время и файл только с разрешённого сайта', async () => {
  const site = 'https://shop.example.com';
  const lead = await publish(t, {
    start: { kind: 'link' }, title: '', teams: null, form: [{ id: 'at', name: 'Когда', type: 'datetime', required: true, slot: daily({ roles: [await t.id('roles', 'lead')] }) }, { id: 'photo', name: 'Фото', type: 'file' }],
    steps: [step('task', { id: 's', who: { kind: 'user', userId: k.master.id }, action: 'звонит' })],
  });
  const [{ token }] = await t.sql`select token from process_links where process_id = ${lead}`;
  await k.save({ site: { ...k.settings.site, chat: true, sites: [site], forms: [lead], title: 'Помощь', hello: 'Здравствуйте!' } });
  const g = guest();
  const from = (url: string, at: string) => g.send('GET', url, undefined, { 'x-site': at });
  assert.ok((await ok(from(`/site/forms/${token}/slots?field=at&from=${day(2)}`, site))).days.length);
  await fails(from(`/site/forms/${token}/slots?field=at&from=${day(2)}`, 'https://evil.example'), 403);
  await fails(from(`/site/forms/${'b'.repeat(32)}/slots?field=at&from=${day(2)}`, site), 404);
  await shut(from(`/site/files/${NOWHERE}`, site));
  const up = (at: string) => t.app.inject({ method: 'POST', url: `/api/site/forms/${token}/files`, remoteAddress: g.ip, headers: { 'x-crm': '1', 'x-site': at, 'content-type': 'multipart/form-data; boundary=b' }, payload: Buffer.from('--b\r\ncontent-disposition: form-data; name="file"; filename="a.txt"\r\ncontent-type: text/plain\r\n\r\nпривет\r\n--b--\r\n') });
  assert.equal((await up(site)).statusCode, 200);
  assert.equal((await up('https://evil.example')).statusCode, 403);
});

test('модуль: входящий адрес тремя методами, ответ неизвестно на что, повтор только упавшего', async () => {
  await put(t, file({ id: 'test.every', hooks: [{ id: 'now', name: 'Сразу', answer: true, run: { fn: 'now' } }, { id: 'later', name: 'Потом', run: { fn: 'later' } }], code: "export async function now({ method, body }) { return { method, n: body?.n ?? null } }\nexport async function later() { throw new Error('Не вышло') }" }));
  const urls = Object.fromEntries((await ok(a.get('/modules/test.every'))).hookUrls.map((h: any) => [h.id, new URL(h.url).pathname.split('/').at(-2)]));
  const [token] = Object.values(urls) as string[];
  const g = guest();
  assert.deepEqual([(await ok(g.get(`/modules/hook/${token}/now`))).method, (await ok(g.post(`/modules/hook/${token}/now`, { n: 1 }))).n, (await ok(g.send('PUT', `/modules/hook/${token}/now`, { n: 2 }))).n], ['GET', 1, 2]);
  await fails(g.post(`/modules/hook/${token}/нет`, {}), 404);
  await fails(g.post(`/modules/hook/${'c'.repeat(43)}/now`, {}), 404);
  await fails(g.post(`/modules/answer/1-${'c'.repeat(43)}`, { output: {} }), 404);
  await fails(g.post('/modules/answer/мусор', { output: {} }), 404);
  await ok(g.post(`/modules/hook/${token}/later`, {}));
  await work(t);
  await t.sql`update plugin_runs set state = 'failed', attempts = 8 where kind = 'hook' and title = 'later'`;
  const [run] = await t.sql`select id from plugin_runs where kind = 'hook' and title = 'later'`;
  await shut(junior.post(`/modules/test.every/runs/${run.id}/retry`, {}));
  await ok(a.post(`/modules/test.every/runs/${run.id}/retry`, {}));
  await fails(a.post(`/modules/test.every/runs/${run.id}/retry`, {}), 400);
  await fails(a.post(`/modules/test.every/runs/${NOWHERE}/retry`, {}), 400);
  assert.equal((await t.app.inject({ url: '/api/modules/crm-page.js' })).statusCode, 200);
});

test('документы: вид образца, поля процесса, лист согласия', async () => {
  const def = { source: { kind: 'base', baseId: k.base.id }, title: 'Справка', formats: ['pdf'], number: null, blocks: [{ id: 'h', kind: 'heading', text: 'Справка', size: 'big', align: 'left' }] };
  const made = await t.app.inject({ method: 'POST', url: '/api/papers/preview', headers: { cookie: a.cookie, 'x-crm': '1' }, payload: { def } });
  assert.equal(made.statusCode, 200, made.body.slice(0, 300));
  assert.ok(made.rawPayload.subarray(0, 5).toString().startsWith('%PDF'));
  await fails(junior.post('/papers/preview', { def }), 403);
  await fails(a.post('/papers/preview', { def: { ...def, blocks: [{ id: 'h', kind: 'нет такого' }] } }), 400);
  await fails(a.post('/papers/preview', { def, rowId: NOWHERE }), 404);
  assert.ok((await ok(a.get('/papers/setup'))).logo);
  await fails(junior.get('/papers/setup'), 403);
  assert.ok((await ok(a.get(`/papers/processes/${k.process}`))).values);
  await fails(a.get(`/papers/processes/${NOWHERE}`), 404);
  await fails(junior.get(`/papers/processes/${k.process}`), 403);
  await fails(guest().get(`/agree/${'d'.repeat(32)}/sheet`), 404);
});

test('справочные адреса отвечают своим и закрыты чужим', async () => {
  const forAdmin = ['/config/parts', '/config/setup', '/roles/objects', '/keys/operations', `/processes/${k.process}/access`, `/processes/${k.process}/versions/1`];
  for (const url of forAdmin) {
    assert.ok(await ok(a.get(url)), url);
    await shut(junior.get(url));
  }
  // Те же адреса буквально: GET '/config/parts', '/config/setup', '/roles/objects', '/keys/operations'.
  await fails(a.get(`/processes/${NOWHERE}/access`), 404);
  await fails(a.get(`/processes/${k.process}/versions/999`), 404);
  await fails(a.get(`/processes/${k.process}/versions/не-число`), 400).catch(() => fails(a.get(`/processes/${k.process}/versions/не-число`), 404));
  assert.ok((await ok(junior.get('/kinds'))).length);
  assert.ok(await ok(junior.get('/learning/me')));
  assert.match((await ok(junior.get('/system/version'))).version, /^\d+\.\d+/);
  await fails(guest().get('/system/version'), 401);
  const card = await guest().get('/connections/client.json');
  assert.ok([200, 404].includes(card.status));
  await fails(guest().get('/brand/logo'), 404);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  const up = await t.app.inject({ method: 'POST', url: '/api/files', headers: { cookie: a.cookie, 'x-crm': '1', 'content-type': 'multipart/form-data; boundary=b' }, payload: Buffer.concat([Buffer.from('--b\r\ncontent-disposition: form-data; name="file"; filename="logo.png"\r\ncontent-type: image/png\r\n\r\n'), png, Buffer.from('\r\n--b--\r\n')]) });
  const brand = await ok(a.get('/brand'));
  await ok(a.put('/brand', { ...brand, name: 'Проверка', logoId: up.json().id }));
  assert.equal((await t.app.inject({ url: '/api/brand/logo' })).headers['content-type'], 'image/png');
});

test('выбор строки в форме задачи, в выданной строке и в кабинете: чужое поле и чужая задача закрыты', async () => {
  const goods = await makeBase(t, { Товар: { type: 'text' } });
  await goods.add({ Товар: 'Стол' });
  const list = await makeBase(t, { Имя: { type: 'text' }, Товар: { type: 'link', linkBaseId: goods.id } });
  const row = await list.add({ Имя: 'Заказ' });
  const id = await publish(t, {
    ...emptyDef(), title: 'Выбор', steps: [
      step('task', { id: 'pick', who: { kind: 'user', userId: a.id }, action: 'выбирает', form: [{ id: 'good', name: 'Товар', type: 'link', linkBaseId: goods.id }] }),
    ],
  });
  await ok(a.post(`/processes/${id}/start`, { data: {} }));
  await t.settle();
  const [{ id: task }] = await t.sql`select k.id from tasks k join requests r on r.id = k.request_id where r.process_id = ${id}`;
  const got = await ok(a.post(`/tasks/${task}/pick`, { field: 'good', q: '', data: {} }));
  assert.match(JSON.stringify(got), /Стол/);
  await fails(a.post(`/tasks/${task}/pick`, { q: 5 }), 400);
  await fails(a.post(`/tasks/${task}/pick`, { field: 'нет', q: '', data: {} }), 404).catch(() => fails(a.post(`/tasks/${task}/pick`, { field: 'нет', q: '', data: {} }), 400));
  await shut(junior.post(`/tasks/${task}/pick`, { field: 'good', q: '', data: {} }));
  await fails(a.post(`/tasks/${NOWHERE}/pick`, { field: 'good', q: '', data: {} }), 404);
  const issue = await publish(t, { title: 'Выдача', steps: [step('issue', { id: 'give', baseId: list.id, who: { kind: 'user', userId: a.id }, perTake: 1, perDay: 10, editable: [list.f.Товар] }),
    // Пока есть шаг после выдачи, строка в работе: иначе заявка закрылась бы и строка сразу считалась бы готовой.
    step('task', { id: 'then', who: { kind: 'user', userId: a.id }, action: 'проверяет' })] });
  await ok(a.post(`/processes/${issue}/start`, { data: {} }));
  await t.settle();
  const [issued] = await t.sql`select id from issued_rows where row_id = ${row}`;
  assert.match(JSON.stringify(await ok(a.post(`/issued/${issued.id}/pick`, { field: list.f.Товар, q: 'Ст', data: {} }))), /Стол/);
  await shut(junior.post(`/issued/${issued.id}/pick`, { field: list.f.Товар, q: '', data: {} }));
  await fails(a.post(`/issued/${issued.id}/pick`, { field: 'нет', q: '', data: {} }), 404);
  await fails(a.post('/issued/999999999/pick', { field: list.f.Товар, q: '', data: {} }), 404);
  await fails(junior.post('/cabinet/pick', { field: 'нет', q: '', data: {} }), 400);
});

test('программа просит доступ: отказ возвращает её с причиной, чужой адрес возврата не проходит', async () => {
  const back = 'http://localhost:8090/callback';
  const reg = await t.app.inject({ method: 'POST', url: '/api/oauth/register', payload: { client_name: 'Чужая', redirect_uris: [back] } });
  const query = { response_type: 'code', client_id: reg.json().client_id, redirect_uri: back, state: 's1', code_challenge: createHash('sha256').update(randomBytes(32).toString('base64url')).digest('base64url'), code_challenge_method: 'S256', resource: MCP.href, scope: 'crm' };
  const to = new URL((await ok(a.post('/oauth/deny', { query }))).to);
  assert.deepEqual([to.origin + to.pathname, to.searchParams.get('error'), to.searchParams.get('state')], [back, 'access_denied', 's1']);
  assert.equal(to.searchParams.has('code'), false);
  const wrong = await a.post('/oauth/deny', { query: { ...query, redirect_uri: 'https://evil.example/x' } });
  assert.ok(wrong.status >= 400 && wrong.status < 500, `${HOME}: ${wrong.status}`);
  for (const body of [{}, { query: 'x' }, { query: { response_type: 'code' } }]) {
    const r = await a.post('/oauth/deny', body);
    assert.ok(r.status >= 400 && r.status < 500, JSON.stringify(body));
  }
});
