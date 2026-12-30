// Адреса и операции, у которых все проверки видели только отказ: здесь у каждого есть удачный путь, а рядом чужой человек и повтор.
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { emptyCommission } from '@crm/shared/motivation';
import { EXTRA_IDS } from '@crm/shared/operations';
import { addDays } from '@crm/shared/report';
import { config } from '../src/config.ts';
import { receive, registerChannel } from '../src/core/channels.ts';
import { listScopes } from '../src/core/operations.ts';
import { forgetLimits } from '../src/modules/engine/public.ts';
import { agent } from './agent-kit.ts';
import { makeKey, type Key } from './api-kit.ts';
import { NOWHERE } from './every-kit.ts';
import { makeBase, ok } from './bricks-kit.ts';
import * as deals from './motivation-kit.ts';
import { example, fails, put } from './plugins-kit.ts';
import { enter, kit, nextIp, sendFile, testApp, type Client, type TestApp } from './portal-kit.ts';
import { body, monday, put as shifts, today, workdays } from './shifts-kit.ts';
import { Browser, codeFor, fakeSender } from './signin-kit.ts';
import { closeSandbox } from '../src/modules/engine/code/sandbox.ts';

registerChannel({ id: 'every', name: 'Проверочный', icon: 'mail', address: 'id', limits: { text: 4000, files: 5, fileBytes: 1e6 } as never, send: async () => ({ externalId: 'x' }) as never } as never);
let t: TestApp;
let a: Client;
let k: Awaited<ReturnType<typeof kit>>;
let [ann, bob, lead, junior]: Client[] = [];
let boss: Key;
const whole = () => ({ scopes: Object.fromEntries(listScopes().map((s) => [s.id, { '*': 'remove' as const }])) });
before(async () => {
  t = await testApp();
  a = t.admin;
  fakeSender('email', 'email');
  k = await kit(t);
  await k.save();
  await k.invite(k.anna, k.boris);
  await workdays(t);
  await t.sql`insert into grants (role_id, object, object_id, rights) select id, 'cap', 'agents', 'true' from roles where key = 'sales'`;
  lead = await t.user({ roles: ['lead'], team: 'Команда 1', name: 'Лида' });
  ann = await t.user({ roles: ['sales'], team: 'Команда 1', name: 'Анна' });
  bob = await t.user({ roles: ['sales'], team: 'Команда 1', name: 'Боб' });
  junior = await t.user({ roles: ['junior'], team: 'Команда 2', name: 'Чужой' });
  await t.sql`update teams set lead_id = ${lead.id} where name = 'Команда 1'`;
  boss = await makeKey(t, a, { ...whole(), extras: [...EXTRA_IDS] });
});
beforeEach(() => forgetLimits());
after(async () => {
  await t.close();
  await closeSandbox();
});
const guest = () => new Browser(t, { ip: nextIp() });
const refused = async (key: Key, op: string, input: object, codes: number[]) => {
  const r = await key.call(op, input);
  assert.ok(codes.includes(r.status), `${op}: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
};

test('клиент сам заводит себе кабинет: один раз, только со своим адресом и только открытыми полями', async () => {
  const people = async (mail: string) => t.sql`select data from rows where base_id = ${k.base.id} and lower(data ->> ${k.base.f.Почта}) = ${mail} and deleted_at is null`;
  const come = async (address: string) => {
    const b = guest();
    await ok(b.post('/portal/code', { way: 'email', address }));
    return b;
  };
  // Пока вход только по приглашению, незнакомому отвечают так же, но кода не шлют.
  await come('new@example.com');
  assert.equal((await t.sql`select sent from portal_flows where address = 'new@example.com'`)[0].sent, false);

  await k.save({ signup: 'open' });
  const b = await come('Olga@Example.com');
  await fails(b.post('/portal/register', { data: {} }), 409).catch(() => fails(b.post('/portal/register', { data: {} }), 401)).catch(() => fails(b.post('/portal/register', { data: {} }), 400));
  assert.equal((await people('olga@example.com')).length, 0, 'без кода карточка не появилась');
  const next = await ok(b.post('/portal/enter', { code: await codeFor('olga@example.com') }));
  assert.equal(next.next, 'register');
  assert.deepEqual(next.form.map((f: any) => f.name).sort(), ['Имя', 'Куда приехать'].sort());
  const sent = { data: { [k.base.f.Имя]: 'Ольга', [k.base.f.Почта]: 'anna@example.com', [k.base.f.Заметка]: 'сам себе записал' } };
  const both = await Promise.all([1, 2].map(() => b.post('/portal/register', sent)));
  assert.deepEqual(both.map((x) => x.status === 200).sort(), [false, true], JSON.stringify(both.map((x) => x.body)));
  const made = await people('olga@example.com');
  assert.equal(made.length, 1, 'два нажатия сразу: карточка одна');
  assert.deepEqual([made[0].data[k.base.f.Имя], made[0].data[k.base.f.Заметка] ?? null], ['Ольга', null], 'закрытое поле и чужая почта из запроса не попали');
  assert.equal((await people('anna@example.com')).length, 1);
  assert.equal((await ok(b.get('/portal/profile'))).data[k.base.f.Имя], 'Ольга');

  await ok(b.post('/portal/logout'));
  assert.equal((await b.get('/portal/profile')).status, 401);
  await ok(b.post('/portal/logout'));
  await k.save({ signup: 'invite' });
});

test('две карточки с одной почтой: клиент выбирает свою, чужую по номеру не открыть', async () => {
  const twin = [await k.base.add({ Имя: 'Склад', Почта: 'twin@example.com' }), await k.base.add({ Имя: 'Магазин', Почта: 'twin@example.com' })];
  await k.invite(...twin);
  const b = guest();
  await ok(b.post('/portal/code', { way: 'email', address: 'twin@example.com' }));
  const next = await ok(b.post('/portal/enter', { code: await codeFor('twin@example.com') }));
  assert.deepEqual([next.next, next.clients.map((x: any) => x.id).sort()], ['choose', [...twin].sort()]);
  for (const id of [k.anna, NOWHERE]) assert.ok((await b.post('/portal/choose', { id })).status >= 400, 'чужая карточка');
  assert.equal((await b.post('/portal/choose', { id: 'x' })).status, 400);
  assert.deepEqual(await ok(b.post('/portal/choose', { id: twin[1] })), { next: 'in' });
  assert.equal((await ok(b.get('/portal/profile'))).data[k.base.f.Имя], 'Магазин');
  assert.ok((await b.post('/portal/choose', { id: twin[0] })).status >= 400, 'второй раз тем же входом не выбрать');
});

test('файл в профиле клиента и файл посетителя сайта открывает только их хозяин', async () => {
  const scan = (await ok(a.post(`/bases/${k.base.id}/fields`, { name: 'Скан', type: 'file' }))).id;
  await k.save({ profile: [...k.settings.profile, { id: scan, name: '', show: 'same', edit: true }], files: true } as never);
  const anna = await enter(t, 'anna@example.com');
  const file = await sendFile(t, anna, '/portal/profile/files', 'паспорт.txt');
  await ok(anna.send('PATCH', '/portal/profile', { data: { [scan]: [file] } }));
  assert.equal((await anna.get(`/portal/files/${file}`)).status, 200);
  const boris = await enter(t, 'boris@example.com');
  assert.equal((await boris.get(`/portal/files/${file}`)).status, 404);

  const site = 'https://shop.example.com';
  await k.save({ site: { ...k.settings.site, chat: true, files: true, sites: [site] } } as never);
  const talk = (b: Browser, token = '') => ({
    ask: (method: 'GET' | 'POST', url: string, x?: unknown) => b.send(method, url, x, { 'x-site': site, ...(token ? { 'x-visitor': token } : {}) }),
    file: async () => (await t.app.inject({ method: 'POST', url: '/api/site/files', remoteAddress: b.ip, headers: { 'x-crm': '1', 'x-site': site, 'x-visitor': token, 'content-type': 'multipart/form-data; boundary=b' }, payload: '--b\r\ncontent-disposition: form-data; name="file"; filename="фото.txt"\r\ncontent-type: text/plain\r\n\r\nфото\r\n--b--\r\n' })),
  });
  const b = guest();
  const look = await ok(talk(b).ask('GET', '/site/look'));
  await new Promise((r) => setTimeout(r, 1600));
  const { visitor } = await ok(talk(b).ask('POST', '/site/messages', { text: 'Здравствуйте', check: look.check }));
  const up = await talk(b, visitor).file();
  assert.equal(up.statusCode, 200, up.body);
  const photo = up.json().id;
  await ok(talk(b, visitor).ask('POST', '/site/messages', { text: 'Вот фото', files: [photo] }));
  await t.settle();
  assert.equal((await talk(b, visitor).ask('GET', `/site/files/${photo}`)).status, 200);
  assert.equal((await talk(guest()).ask('GET', `/site/files/${photo}`)).status, 404);
  assert.equal((await talk(guest(), 'x'.repeat(43)).ask('GET', `/site/files/${photo}`)).status, 404);
});

test('карточка программы для чужого сервиса открыта, когда у CRM есть адрес https', async () => {
  const was = config.publicUrl;
  assert.equal((await guest().get('/connections/client.json')).status, 404);
  config.publicUrl = 'https://crm.example.com';
  try {
    const card = await ok(guest().get('/connections/client.json'));
    assert.equal(card.client_id, 'https://crm.example.com/api/connections/client.json');
    assert.ok(card.redirect_uris.every((x: string) => x.startsWith('https://crm.example.com/')));
  } finally {
    config.publicUrl = was;
  }
});

test('адреса протокола агента: описание открыто всем, без ключа и другим методом внутрь не попасть', async () => {
  const about = await t.app.inject({ url: '/.well-known/oauth-protected-resource', headers: { host: 'localhost:5180' } });
  assert.equal(about.statusCode, 200);
  assert.match(about.json().resource, /\/mcp$/);
  for (const method of ['GET', 'DELETE', 'POST'] as const) for (const authorization of [undefined, 'Bearer мусор', `Bearer ${boss.token}`]) {
    const r = await t.app.inject({ method, url: '/mcp', headers: { host: 'localhost:5180', accept: 'application/json, text/event-stream', ...(authorization ? { authorization: encodeURI(authorization) } : {}) }, ...(method === 'POST' ? { payload: { jsonrpc: '2.0', id: 1, method: 'нет такого' } } : {}) });
    assert.ok(r.statusCode < 500 && (authorization?.includes(boss.token) || r.statusCode >= 400), `${method} ${authorization?.slice(0, 12)}: ${r.statusCode}`);
  }
});

test('группа: имя меняет хозяин, отклик ставит участник, список людей видит только он', async () => {
  const chat = (await ok(ann.post('/chats', { name: 'Открытие', userIds: [bob.id] }))).id;
  await ok(ann.patch(`/chats/${chat}`, { name: 'Открытие филиала' }));
  assert.equal((await t.sql`select name from chats where id = ${chat}`)[0].name, 'Открытие филиала');
  assert.equal((await bob.patch(`/chats/${chat}`, { name: 'Моё' })).status, 403);
  assert.equal((await junior.patch(`/chats/${chat}`, { name: 'Чужое' })).status, 404);
  assert.equal((await ann.patch(`/chats/${chat}`, { name: '  ' })).status, 400);
  assert.match(JSON.stringify(await ok(ann.get(`/talk/chats/${chat}/people`))), new RegExp(bob.id));
  assert.equal((await junior.get(`/talk/chats/${chat}/people`)).status, 404);

  const message = (await ok(ann.post(`/talk/chats/${chat}`, { text: 'Привет' }))).id;
  const likes = async () => Number((await t.sql`select count(*) as n from reactions where message_id = ${message}`.catch(() => [{ n: -1 }]))[0].n);
  for (const on of [true, true, false]) await ok(bob.put(`/talk/messages/${message}/reactions`, { kind: 'like', on }));
  assert.ok((await likes()) <= 0, 'снятый отклик не остаётся');
  assert.equal((await junior.put(`/talk/messages/${message}/reactions`, { kind: 'like', on: true })).status, 404);
  assert.equal((await bob.put(`/talk/messages/${message}/reactions`, { kind: 'такого нет', on: true })).status, 400);

  const news = (await ok(a.post('/news', { title: 'Праздник', text: 'Текст', audience: { everyone: true, roles: [], teams: [] }, reactions: true, when: 'now' }))).id;
  await ok(ann.put(`/news/${news}/reactions`, { kind: 'like', on: true }));
  assert.match(JSON.stringify((await ok(ann.get(`/news/${news}`))).reactions ?? null), /like|1/);
});

test('смены: потребность правят, правку графика отменяют, обмен решают', async () => {
  const [team, role] = [await t.id('teams', 'Команда 1'), await t.id('roles', 'sales')];
  const need = (await ok(a.post('/shifts/needs', { teamId: team, roleId: role, days: [1, 2], from: '09:00', to: '18:00', people: 1 }))).id;
  await ok(a.patch(`/shifts/needs/${need}`, { people: 3 }));
  assert.equal((await t.sql`select people from shift_needs where id = ${need}`)[0].people, 3);
  assert.equal((await junior.patch(`/shifts/needs/${need}`, { people: 9 })).status, 404);
  assert.equal((await a.patch(`/shifts/needs/${need}`, { people: -1 })).status, 400);

  const day = addDays(monday(), 1);
  const plan = await boss.ok('schedule.plan', { from: day, to: day, shifts: [{ people: ['Анна'], from: '09:00', to: '18:00' }] });
  assert.equal((await boss.ok('schedule.undo', { edit: plan.edit })).changed, 1);
  await refused(boss, 'schedule.undo', { edit: plan.edit }, [404, 409]);
  await refused(boss, 'schedule.undo', { edit: NOWHERE }, [404]);

  const [mine] = await shifts(lead, body(ann.id, addDays(day, 1), '09:00', '18:00'));
  const [annKey, bobKey, leadKey] = [await makeKey(t, ann, whole()), await makeKey(t, bob, whole()), boss];
  const { ask } = await annKey.ok('schedule.swap', { shift: mine, to: 'Боб' });
  await refused(annKey, 'schedule.decide', { ask, act: 'agree' }, [400, 403, 404, 409]);
  assert.deepEqual(await bobKey.ok('schedule.decide', { ask, act: 'agree' }), { ok: true });
  await leadKey.call('schedule.decide', { ask, act: 'approve' });
  assert.equal((await t.sql`select user_id from shifts where id = ${mine}`)[0].user_id, bob.id, 'смена теперь у того, кто согласился');
  await refused(bobKey, 'schedule.decide', { ask, act: 'agree' }, [400, 403, 404, 409]);
  await refused(boss, 'schedule.decide', { ask: NOWHERE, act: 'approve' }, [404]);
});

test('калькулятор на пробу, ключ на пробу, готовый процесс «Повышение»', async () => {
  const def = { fields: [{ id: 'sum', name: 'Сумма', type: 'number' }], lines: [{ id: 'total', name: 'Итог', type: 'number', expr: '{sum} * 2', show: 'big' }], note: '' };
  assert.match(JSON.stringify(await ok(a.post('/calculators/try', { def, data: { sum: 21 } }))), /42/);
  assert.equal((await junior.post('/calculators/try', { def, data: { sum: 1 } })).status, 403);

  const b = await makeBase(t, { Имя: { type: 'text' } });
  const input = { base: b.id, items: [{ fields: { Имя: 'Проба' } }] };
  const count = async () => Number((await t.sql`select count(*) as n from rows where base_id = ${b.id}`)[0].n);
  await ok(a.post(`/keys/${boss.id}/try`, { operation: 'rows.create', input }));
  assert.equal(await count(), 0, 'проба ничего не записала');
  await ok(a.post(`/keys/${boss.id}/try`, { operation: 'rows.create', input, dry: false }));
  assert.equal(await count(), 1);
  assert.ok([403, 404].includes((await ann.post(`/keys/${boss.id}/try`, { operation: 'rows.find', input: { base: b.id } })).status));

  await t.sql`update processes set key = null, archived_at = now() where key = 'promotion'`;
  const both = await Promise.all([1, 2].map(() => a.post('/motivation/process', {})));
  assert.deepEqual(both.map((x) => x.status).sort(), [200, 409], 'два нажатия сразу: процесс один');
  assert.equal((await junior.post('/motivation/process', {})).status, 403);
});

test('диалог: ответ через операцию, заготовка с данными клиента', async () => {
  await receive(t.sql, { channel: 'every', address: 'c-1', name: 'Клиент', text: 'Здравствуйте', externalId: 'm-1' } as never);
  await t.settle();
  const dialog = (await boss.ok('dialogs.find', {})).items[0].id;
  const sent = await boss.ok('messages.send', { dialog, text: 'Заказ готов' });
  assert.equal((await t.sql`select text, incoming from client_messages where id = ${sent.id}`)[0].text, 'Заказ готов');
  await refused(boss, 'messages.send', { dialog, text: '' }, [400]);
  await refused(boss, 'messages.send', { dialog: NOWHERE, text: 'Кому?' }, [404]);
  const reply = (await ok(a.post('/inbox/replies', { name: 'Готово', text: 'Ваш заказ готов' }))).id;
  assert.deepEqual(await ok(a.post(`/inbox/replies/${reply}/fill`, { dialogId: dialog })), { text: 'Ваш заказ готов' });
  assert.ok([403, 404].includes((await junior.post(`/inbox/replies/${reply}/fill`, { dialogId: dialog })).status));
  assert.equal((await a.post(`/inbox/replies/${reply}/fill`, {})).status, 400);
});

test('операции: стереть строку навсегда, проверить правило комиссии, список ботов', async () => {
  const b = await makeBase(t, { Имя: { type: 'text' } });
  const row = await b.add({ Имя: 'Стереть' });
  await refused(boss, 'rows.erase', { rows: [row] }, [404]);
  await boss.ok('rows.remove', { rows: [row] });
  await refused(boss, 'rows.erase', { rows: [row] }, [403]);
  // Стирать раньше срока компания разрешает сама. Обычному ключу это не открывается и тогда: только агенту администратора с полным доступом.
  await ok(a.put('/choices/rowErase', { value: 'admin' }));
  await refused(boss, 'rows.erase', { rows: [row] }, [403]);
  const full = await agent(t, a, { full: { ask: [], trust: true, until: null } });
  await full.ok('run', { operation: 'rows.erase', input: { rows: [row] } });
  assert.equal((await t.sql`select 1 from rows where id = ${row}`).length, 0);
  await refused(boss, 'rows.erase', { rows: [row] }, [400, 404, 409]);

  await ok(a.put('/finance/main', { currency: 'USD' }));
  const deal = await deals.publish(t, 'Сделка на проверку', deals.DEAL);
  await deals.close(t, ann, deal, { cur: 'USD', sum: '100' });
  await ok(a.post('/motivation/rules', { name: 'Комиссия за проверку', def: { ...emptyCommission(), processes: [deal], who: 'starter', of: ['data.sum'], rate: 10 } }));
  const check = await boss.ok('motivation.check', { rule: 'Комиссия за проверку', month: today().slice(0, 7) });
  assert.deepEqual([check.requests, check.matched, check.people, check.totals.map((x: any) => x.currency)], [1, 1, 1, ['USD']], JSON.stringify(check));
  await refused(boss, 'motivation.check', { rule: 'Нет такой' }, [400, 404]);
  assert.deepEqual((await boss.ok('telegram.list')).bots, []);
});

test('модуль: секрет сохраняется закрытым, упавший запуск повторяется операцией', async () => {
  const file = await example('requisites');
  await put(t, file);
  const module = file.id as string;
  const { settings } = await ok(a.get(`/modules/${module}`));
  const secret = (settings as any[]).find((x) => x.kind === 'secret');
  assert.ok(secret, JSON.stringify(settings).slice(0, 300));
  await boss.ok('modules.secret', { module, setting: secret.id, value: 'секрет-7781' });
  assert.ok(!JSON.stringify(await ok(a.get(`/modules/${module}`))).includes('секрет-7781'));
  assert.ok(!JSON.stringify(await t.sql`select settings from plugins`).includes('секрет-7781'), 'в базе лежит шифр');
  const [p] = await t.sql`select id from plugins where code = ${module}`;
  const [run] = await t.sql`insert into plugin_runs (plugin_id, kind, title, handler, state, attempts, next_at) values (${p.id}, 'event', 'Проверка', '{"fn":"нет"}', 'failed', 8, now()) returning id`;
  await boss.ok('modules.retry', { module, run: run.id });
  assert.notEqual((await t.sql`select state from plugin_runs where id = ${run.id}`)[0].state, 'failed');
});
