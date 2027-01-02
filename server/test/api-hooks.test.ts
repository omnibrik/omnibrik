// Веб-хуки: подпись, что уходит в теле, повторы, внутренние адреса и получатель, который не отвечает.
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { FULL_BASE } from '@crm/shared/rights';
// Стенд первым: он собирает модули сервера в нужном порядке.
import { makeBase, makeRole, testApp, type TestApp } from './api-kit.ts';
import { drain, runTicks } from '../src/core/events.ts';
import { hooksIdle, PAUSES, sign } from '../src/modules/api/hooks.ts';
import { network } from '../src/modules/engine/http.ts';
import { receive } from '../src/core/channels.ts';
import { connectOne, openFakes, says } from './channels-kit.ts';
import { publishDef } from './talk-kit.ts';

interface Got {
  path: string;
  headers: IncomingMessage['headers'];
  body: string;
}
let t: TestApp;
let base: Awaited<ReturnType<typeof makeBase>>;
let server: Server;
let url: string;
const got: Got[] = [];
/** Что ответит получатель: по адресу. */
const replies: Record<string, (res: ServerResponse, n: number) => void> = {};
const real = { ...network };
/** Имена, которые «ведут» на местный сервер теста. Остальное проверяется по-настоящему. */
const fake = () => Object.assign(network, { isInternal: (ip: string) => ip !== '127.0.0.1' && real.isInternal(ip), resolve: async (host: string) => (host.endsWith('.test') ? [{ address: '127.0.0.1', family: 4 }] : [{ address: '10.0.0.5', family: 4 }]) });

before(async () => {
  t = await testApp();
  base = await makeBase(t, 'Поставки', [{ name: 'Название', type: 'text' }, { name: 'Сумма', type: 'number' }, { name: 'Паспорт', type: 'text', personal: true }]);
  server = createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on('data', (p) => parts.push(p)).on('end', () => {
      const path = req.url!;
      got.push({ path, headers: req.headers, body: Buffer.concat(parts).toString() });
      const reply = replies[path];
      if (reply) reply(res, got.filter((g) => g.path === path).length);
      else res.end('ok');
    });
  });
  await new Promise<void>((go) => server.listen(0, '127.0.0.1', go));
  url = `http://shop.test:${(server.address() as AddressInfo).port}`;
  fake();
});
after(async () => {
  Object.assign(network, real);
  server.closeAllConnections();
  server.close();
  await t.close();
});

const flush = async (times = 3) => {
  for (let i = 0; i < times; i++) {
    await drain(t.sql);
    await runTicks(t.sql);
    await hooksIdle();
  }
};
const hook = async (path: string, o: object): Promise<{ id: string; secret: string }> => {
  const r = await t.admin.post('/webhooks', { name: path, url: url + path, ...o });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
};
const add = async (data: object) => {
  const r = await t.admin.post(`/bases/${base.id}/rows`, { data });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.row.id as string;
};
const at = (path: string) => got.filter((g) => g.path === path);
const right = (g: Got, secret: string) => (g.headers['webhook-signature'] as string).split(' ').includes(sign(secret, g.headers['webhook-id'] as string, Number(g.headers['webhook-timestamp']), g.body));

test('подпись сходится с примером из Standard Webhooks', () => {
  assert.equal(sign('whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw', 'msg_p5jXN8AQM9LWM0D4loKWxJek', 1_614_265_330, '{"test": 2432232314}'), 'v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=');
  const total = PAUSES.reduce((a, b) => a + b);
  assert.ok(total > 80_000 && total < 90_000, 'повторы занимают около суток');
});

test('по умолчанию уходят только id и ссылка, подробности и поля по выбору, условие отбирает', async () => {
  const thin = await hook('/thin', { events: ['row.created', 'row.changed', 'row.deleted'], bases: [base.id] });
  await hook('/full', { events: ['row.created', 'row.changed'], bases: [base.id], details: true, fields: [base.f['Название'], base.f['Сумма']], filter: { match: 'all', items: [{ id: 'a', field: base.f['Сумма'], op: 'gte', value: 100 }] } });
  const small = await add({ [base.f['Название']]: 'Мелочь', [base.f['Сумма']]: 5, [base.f['Паспорт']]: 'N1234567' });
  await flush();
  const [first] = at('/thin');
  assert.deepEqual(Object.keys(JSON.parse(first.body)), ['type', 'timestamp', 'data']);
  assert.deepEqual(JSON.parse(first.body).data, { id: small, base: base.id, url: `http://localhost:5180/bases/${base.id}?row=${small}`, by: t.admin.id });
  assert.ok(!first.body.includes('Мелочь') && !first.body.includes('N1234567'));
  assert.match(first.headers['webhook-id'] as string, /^msg_[0-9a-f]{32}$/);
  assert.ok(right(first, thin.secret) && Math.abs(Number(first.headers['webhook-timestamp']) - Date.now() / 1000) < 60);
  assert.equal(at('/full').length, 0);

  assert.equal((await t.admin.patch(`/rows/${small}`, { version: 1, data: { [base.f['Сумма']]: 150 } })).status, 200);
  await t.admin.del(`/rows/${small}`);
  await flush();
  const full = JSON.parse(at('/full')[0].body);
  assert.deepEqual([full.type, full.data.title, full.data.changed, full.data.fields, full.data.by.id], ['row.changed', 'Мелочь', ['Сумма'], { Название: 'Мелочь', Сумма: 150 }, t.admin.id]);
  assert.deepEqual(at('/thin').map((g) => JSON.parse(g.body).type).sort(), ['row.changed', 'row.created', 'row.deleted']);

  // Личное поле требует отдельной отметки, чужие данные настроить нельзя.
  const personal = { name: 'x', url: `${url}/p`, events: ['row.created'], bases: [base.id], fields: [base.f['Паспорт']] };
  assert.equal((await t.admin.post('/webhooks', personal)).status, 400);
  assert.equal((await t.admin.post('/webhooks', { ...personal, personal: true, active: false })).status, 200);
  await makeRole(t, 'setup', [{ object: 'cap', id: 'settings', rights: true }, { object: 'base', id: base.id, rights: { ...FULL_BASE, view: 'own' } }]);
  const clerk = await t.user({ roles: ['setup'] });
  for (const body of [{ events: ['row.created'], bases: [base.id] }, { events: ['row.created'] }, { events: ['request.started'] }, { events: ['message.received'] }, { events: ['person.hired'] }]) assert.equal((await clerk.post('/webhooks', { name: 'x', url: `${url}/x`, ...body })).status, 403, JSON.stringify(body));
  const log = await clerk.get('/webhooks/deliveries');
  assert.ok(log.body.items.length && !JSON.stringify(log.body).includes('Мелочь'), 'тело с данными закрытой базы в журнале не видно');
  assert.ok(!JSON.stringify((await t.admin.get('/webhooks')).body).includes('whsec_'));
});

test('повтор с тем же webhook-id, смена секрета, 410 выключает и сообщает', async () => {
  replies['/again'] = (res, n) => { if (n === 1) res.writeHead(503, { 'retry-after': '120' }); res.end(n === 1 ? 'перегружен' : 'ok'); };
  const h = await hook('/again', { events: ['row.created'], bases: [base.id] });
  await add({ [base.f['Название']]: 'Повтор' });
  await flush();
  assert.equal(at('/again').length, 1);
  const [d] = await t.sql`select id, state, status, error, next_at from webhook_deliveries where hook_id = ${h.id}`;
  assert.deepEqual([d.state, d.status], ['waiting', 503]);
  assert.match(d.error, /503: перегружен/);
  assert.ok(d.next_at.getTime() - Date.now() > 100_000, 'получатель попросил подождать две минуты');
  // Пока получатель отдыхает, новое событие его не трогает.
  await add({ [base.f['Название']]: 'Ещё' });
  await flush();
  assert.equal(at('/again').length, 1);

  const next = await t.admin.post(`/webhooks/${h.id}/secret`);
  assert.equal((await t.admin.post(`/webhooks/deliveries/${d.id}/retry`)).status, 200);
  await flush();
  const [one, two] = at('/again');
  assert.equal(at('/again').length, 3);
  assert.equal(new Set(at('/again').map((g) => g.headers['webhook-id'])).size, 2);
  assert.ok(at('/again').slice(1).some((g) => g.headers['webhook-id'] === one.headers['webhook-id']));
  assert.ok(right(two, h.secret) && right(two, next.body.secret), 'сутки подходят оба секрета');
  await t.sql`update webhooks set old_until = now() - interval '1 minute' where id = ${h.id}`;
  await t.admin.post(`/webhooks/${h.id}/test`);
  await flush();
  assert.ok(!right(at('/again')[3], h.secret) && right(at('/again')[3], next.body.secret));

  replies['/gone'] = (res) => res.writeHead(410).end();
  const gone = await hook('/gone', { events: ['row.created'], bases: [base.id] });
  await add({ [base.f['Название']]: 'Уходит' });
  await flush();
  const view = (await t.admin.get('/webhooks')).body.find((x: any) => x.id === gone.id);
  assert.ok(!view.active && /410/.test(view.stopped));
  assert.ok((await t.admin.get('/notifications')).body.some((n: any) => n.text.includes('«/gone» выключен')));
});

test('внутренний адрес отклонён при настройке и при отправке', async () => {
  Object.assign(network, real);
  for (const bad of ['http://127.0.0.1:55432/', 'http://[::1]/', 'http://169.254.169.254/latest/meta-data', 'http://localhost/', 'https://user:pass@example.com/', 'file:///etc/passwd', 'мусор']) {
    const r = await t.admin.post('/webhooks', { name: 'x', url: bad, events: ['row.created'] });
    assert.deepEqual([r.status, typeof r.body.error.fields.url], [400, 'string'], bad);
  }
  fake();
  assert.equal((await t.admin.post('/webhooks', { name: 'x', url: 'https://inside.example/', events: ['row.created'] })).status, 400);
  // Имя стало вести внутрь уже после настройки.
  const h = await hook('/moved', { events: ['row.created'], bases: [base.id] });
  await t.sql`update webhooks set url = 'http://moved.example/' where id = ${h.id}`;
  await add({ [base.f['Название']]: 'x' });
  await flush();
  const [d] = await t.sql`select state, error from webhook_deliveries where hook_id = ${h.id}`;
  assert.deepEqual([d.state, d.error], ['waiting', 'Адрес ведёт во внутреннюю сеть, запросы туда запрещены']);
  await t.admin.del(`/webhooks/${h.id}`);
});

test('получатель, который молчит, никого не задерживает, а через сутки выключается', async () => {
  const hanging: ServerResponse[] = [];
  replies['/silent'] = (res) => void hanging.push(res);
  const silent = await hook('/silent', { events: ['row.created'], bases: [base.id] });
  const quick = await hook('/quick', { events: ['row.created'], bases: [base.id] });
  const begun = performance.now();
  for (let i = 0; i < 30; i++) await add({ [base.f['Название']]: `Строка ${i}` });
  for (let i = 0; i < 400 && at('/quick').length < 30; i++) {
    await drain(t.sql);
    await runTicks(t.sql);
    await new Promise((go) => setTimeout(go, 25));
  }
  assert.equal(at('/quick').length, 30);
  assert.ok(performance.now() - begun < 10_000, 'остальные события и получатели не ждут');
  assert.ok(at('/silent').length <= 2, 'к молчащему идёт не больше двух запросов сразу');
  for (const res of hanging) res.destroy();
  await hooksIdle();
  await t.sql`update webhooks set failing_since = now() - interval '25 hours', rest_until = null where id = ${silent.id}`;
  await t.sql`update webhook_deliveries set next_at = now() where hook_id = ${silent.id} and state = 'waiting'`;
  replies['/silent'] = (res) => void res.destroy();
  await flush(1);
  const list = (await t.admin.get('/webhooks')).body;
  assert.match(list.find((x: any) => x.id === silent.id).stopped, /больше суток/);
  assert.equal(list.find((x: any) => x.id === quick.id).active, true);
  const [{ left }] = await t.sql`select count(*) as left from webhook_deliveries where hook_id = ${silent.id} and state = 'waiting'`;
  assert.equal(left, 0);
  const again = await t.admin.patch(`/webhooks/${silent.id}`, { active: true });
  assert.equal(again.status, 200, JSON.stringify(again.body));
});

test('заявки, задачи, сообщения и люди', async () => {
  const processId = await publishDef(t, [{ kind: 'task', id: 'a', who: { kind: 'starter' }, action: 'делает', form: [], due: null, late: 'remind', watchers: [] } as never], { form: [{ id: 'topic', name: 'Тема', type: 'text' }] as never });
  await hook('/work', { events: ['request.started', 'request.finished', 'request.stuck', 'task.created', 'task.done'], processes: [processId], details: true, fields: ['topic'] });
  await hook('/people', { events: ['person.hired', 'person.dismissed', 'message.received'] });
  const { body: { taskId, requestId } } = await t.admin.post(`/processes/${processId}/start`, { data: { topic: 'Счёт' } });
  await t.admin.post(`/tasks/${taskId}/stuck`, { note: 'Нет счёта' });
  await t.admin.post(`/tasks/${taskId}/complete`, { data: {} });
  await flush();
  const work = at('/work').map((g) => JSON.parse(g.body));
  assert.deepEqual(work.map((w) => w.type).sort(), ['request.finished', 'request.started', 'request.stuck', 'task.created', 'task.done']);
  const by = (type: string) => work.find((w) => w.type === type).data;
  assert.deepEqual([by('request.started').fields, by('request.stuck').reason, by('request.finished').status, by('task.done').request, by('task.done').status], [{ Тема: 'Счёт' }, 'Нет счёта', 'done', requestId, 'done']);

  const roleId = await t.id('roles', 'junior');
  const hired = await t.admin.post('/users', { name: 'Новый Сотрудник', roleIds: [roleId] });
  await t.admin.post(`/users/${hired.body.id}/dismiss`);
  await t.admin.post('/keys/agents', { name: 'Агент', roleIds: [roleId] });
  await t.sql.begin((tx) => receive(tx, { channel: 'phone', address: '+12001112233', externalId: 'c1', call: { state: 'ended', missed: true } }));
  await flush();
  const people = at('/people').map((g) => JSON.parse(g.body));
  assert.deepEqual(people.map((p) => p.type).sort(), ['message.received', 'person.dismissed', 'person.hired'], 'об агенте не сообщаем');
  assert.ok(!JSON.stringify(people).includes('Новый Сотрудник') && !JSON.stringify(people).includes('12001112233'));
});

test('закрытый номер: его сообщения получает веб-хук только того, кому номер открыт, а почта ходит как раньше', async () => {
  openFakes();
  const reads = [{ object: 'cap', id: 'settings', rights: true }, { object: 'inbox', id: '*', rights: { scope: 'all' } }];
  await makeRole(t, 'Настройка и переписка', reads);
  const sales = await makeRole(t, 'Отдел продаж', reads);
  const [maker, seller, boss] = [await t.user({ roles: ['Настройка и переписка'] }), await t.user({ roles: ['Отдел продаж'] }), await t.user({ roles: ['admin'] })];
  const body = (path: string) => ({ name: path, url: url + path, events: ['message.received'], details: true });
  const made = async (who: typeof maker, path: string) => { const r = await who.post('/webhooks', body(path)); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body.id as string; };
  const wrote = async (channel: string, account: string, text: string) => { await says(t, { channel, account, address: `${text}@example.com`, externalId: text, text, name: 'Клиент' }); await flush(); };
  const texts = (path: string) => at(path).map((g) => JSON.parse(g.body).data.text);

  // Веб-хуки завели, когда закрытого ещё не было.
  const old = await made(maker, '/maker');
  const ours = await made(seller, '/seller');
  const all = await made(boss, '/boss');
  const number = await connectOne(t, 'own', 'Номер директора', { roleIds: [sales] });
  const [{ id: box }] = await t.sql<{ id: string }[]>`insert into mailboxes (name, address, login, smtp, role_ids) values ('Бухгалтерия', 'bills@example.com', 'bills', ${t.sql.json({ host: 'smtp.example.com', port: 465, tls: 'ssl' })}, ${[sales]}) returning id`;
  await wrote('own', number, 'closed');
  await wrote('plain', '', 'open');
  await wrote('mail', box, 'letter');
  assert.deepEqual(texts('/maker'), ['open', 'letter'], 'номер закрыт от автора веб-хука, а письма закрытого ящика уходили и до обновления');
  assert.deepEqual([texts('/seller'), texts('/boss')], [['closed', 'open', 'letter'], ['closed', 'open', 'letter']]);

  // Завести новый, сменить адрес и прочитать уже отправленное такому человеку нельзя.
  const no = await maker.post('/webhooks', body('/maker2'));
  assert.deepEqual([no.status, no.body.error.message], [403, 'Подключение «Номер директора» вам не открыто, поэтому события о сообщениях отправлять нельзя. Попросите администратора настроить этот веб-хук']);
  for (const r of [maker.patch(`/webhooks/${all}`, { url: `${url}/mine` }), maker.patch(`/webhooks/${old}`, { url: `${url}/mine` }), maker.post(`/webhooks/${all}/secret`)]) assert.equal((await r).status, 403);
  const shown = async (who: typeof maker) => (await who.get(`/webhooks/deliveries?hook=${all}`)).body.items.some((d: { body: string }) => d.body.includes('closed'));
  assert.deepEqual([await shown(maker), await shown(seller)], [false, true]);
  // Выключить чужой веб-хук может любой с настройками. Окно присылает все поля сразу.
  const settings = async (id: string) => { const { name, url, events, bases, processes, filter, details, fields, personal, active } = (await t.admin.get('/webhooks')).body.find((h: { id: string }) => h.id === id); return { name, url, events, bases, processes, filter, details, fields, personal, active }; };
  assert.equal((await maker.patch(`/webhooks/${ours}`, { ...(await settings(ours)), active: false })).status, 200);

  // Уже отправленное лежит в журнале и может уйти ещё раз. Человек без «Входящих» меняет чужому веб-хуку события на безобидные: ни прочитать прежнее, ни увести его на свой адрес это не помогает.
  await makeRole(t, 'Одни настройки', reads.slice(0, 1));
  const setter = await t.user({ roles: ['Одни настройки'] });
  const harmless = { events: ['row.created'], bases: [] };
  const stolen = await setter.patch(`/webhooks/${all}`, { ...harmless, url: `${url}/mine` });
  assert.deepEqual([stolen.status, stolen.body.error?.message], [403, 'Через этот веб-хук уже уходили данные, которые вам не открыты, поэтому сменить ему адрес нельзя. Попросите администратора или добавьте свой веб-хук']);
  assert.equal((await setter.patch(`/webhooks/${all}`, harmless)).status, 200);
  assert.deepEqual([await shown(setter), await shown(maker), await shown(seller), (await setter.patch(`/webhooks/${all}`, { url: `${url}/mine` })).status], [false, false, true, 403]);
  const own = (await setter.post('/webhooks', { name: 'Свой', url: `${url}/mine`, ...harmless })).body.id;
  assert.equal((await setter.patch(`/webhooks/${own}`, { url: `${url}/mine2` })).status, 200, 'свой веб-хук меняется как раньше');
  assert.equal((await boss.patch(`/webhooks/${all}`, { events: ['message.received'] })).status, 200);

  // Остался только закрытый ящик. Прежний веб-хук можно переименовать, включить и сменить ему секрет, а новый завести нельзя.
  await t.sql`update channel_accounts set archived_at = now() where id = ${number}`;
  assert.equal((await maker.patch(`/webhooks/${old}`, { active: false })).status, 200);
  for (const r of [maker.patch(`/webhooks/${old}`, { ...(await settings(old)), name: 'Прежний', active: true }), maker.post(`/webhooks/${old}/secret`)]) assert.equal((await r).status, 200);
  const late = await maker.post('/webhooks', body('/maker2'));
  assert.deepEqual([late.status, late.body.error.message], [403, 'Ящик «Бухгалтерия» вам не открыт, поэтому события о сообщениях отправлять нельзя. Попросите администратора настроить этот веб-хук']);
  await t.sql`update channel_accounts set archived_at = null where id = ${number}`;

  // Кто решил, куда и что уходит, по тому и смотрим: администратор сменил адрес, и закрытое пошло.
  assert.equal((await boss.patch(`/webhooks/${old}`, { name: 'Ещё раз' })).status, 200);
  await wrote('own', number, 'closed-2');
  assert.ok(!texts('/maker').includes('closed-2'), 'новое название закрытого не открывает');
  assert.equal((await boss.patch(`/webhooks/${old}`, { url: `${url}/moved` })).status, 200);
  await t.sql`update users set status = 'dismissed' where id = ${boss.id}`;
  await wrote('own', number, 'closed-3');
  assert.deepEqual([texts('/moved'), texts('/boss').at(-1)], [['closed-3'], 'closed-3'], 'администратор уволился, а работа компании не встала');
});

test('документ настройки: выгрузка и применение на пустую систему дают то же самое', async () => {
  const pick = ['webhooks'];
  await t.admin.post('/webhooks', { name: 'С ключом', url: `${url}/hook?token=abcdef123456`, events: ['row.created'], bases: [base.id], active: false });
  const one = (await t.admin.post('/config/export', { pick })).body;
  assert.ok(!JSON.stringify(one).includes('abcdef123456') && !JSON.stringify(one).includes('whsec_'));
  assert.deepEqual((await t.admin.post('/config/plan', { doc: one })).body.changes, [], 'повторный план пуст');
  const [secret] = Object.keys(one.parts.webhooks).filter((k) => one.parts.webhooks[k].name === 'С ключом');
  delete one.parts.webhooks[secret];
  const fresh = await testApp({ empty: true });
  try {
    const plan = await fresh.admin.post('/config/plan', { doc: one });
    assert.deepEqual(plan.body.problems, [], JSON.stringify(plan.body));
    assert.ok(plan.body.warnings.some((w: any) => w.text.includes('Сменить секрет')));
    assert.equal((await fresh.admin.post('/config/apply', { doc: one, stamp: plan.body.stamp })).status, 200);
    const two = (await fresh.admin.post('/config/export', { pick })).body;
    assert.deepEqual(two.parts.webhooks, one.parts.webhooks);
    assert.deepEqual(two.parts.bases, one.parts.bases);
  } finally {
    await fresh.close();
  }
});
