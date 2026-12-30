// API: права ключа, человеческие значения, повтор без последствий, документ OpenAPI и сотрудник-агент.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { FULL_BASE, FULL_PROCESS } from '@crm/shared/rights';
import { listOperations } from '../src/core/operations.ts';
import { ipAllowed } from '../src/modules/api/keys.ts';
import { all, everythingAllowed, makeBase, makeKey, makeRole, openapiOf, testApp, useToken, type Key, type TestApp } from './api-kit.ts';
import { publishDef, upload } from './talk-kit.ts';

let t: TestApp;
let base: Awaited<ReturnType<typeof makeBase>>;
let key: Key;
before(async () => {
  t = await testApp();
  base = await makeBase(t, 'Поставки', [
    { name: 'Название', type: 'text', required: true }, { name: 'Телефон', type: 'phone' }, { name: 'Валюта', type: 'currency' }, { name: 'Сумма', type: 'money', currencyField: 'Валюта' }, { name: 'Цена', type: 'money' },
    { name: 'Этап', type: 'list', options: [{ id: '', label: 'Новый' }, { id: '', label: 'В работе' }] as never }, { name: 'Кто ведёт', type: 'user' }, { name: 'Паспорт', type: 'text', personal: true }, { name: 'Скан', type: 'file', personal: true },
  ]);
  key = await makeKey(t, t.admin, everythingAllowed);
});
after(() => t.close());

const task = (o: object) => ({ kind: 'task', who: { kind: 'starter' }, action: 'делает работу', form: [], due: null, late: 'remind', watchers: [], ...o }) as never;

test('значения человеческие: названия полей, основные единицы, подписи и имена', async () => {
  const ivan = await t.user({ roles: ['junior'], name: 'Иван Петров' });
  const { items: [made] } = await key.ok('rows.create', { base: 'поставки', items: [{ fields: { Название: 'Первый', телефон: '+1 200 111 22 33', Сумма: { amount: 1500.5, currency: 'usd' }, Этап: 'новый', 'Кто ведёт': 'Иван Петров' }, owner: ivan.id }] });
  assert.deepEqual(made.fields, { Название: 'Первый', Телефон: '+12001112233', Валюта: 'USD', Сумма: { amount: 1500.5, currency: 'USD' }, Этап: 'Новый', 'Кто ведёт': { id: ivan.id, name: 'Иван Петров' } });
  assert.deepEqual([made.owner.name, made.no, made.title], ['Иван Петров', 1, 'Первый']);
  const [raw] = await t.sql`select data from rows where id = ${made.id}`;
  assert.equal(raw.data[base.f['Сумма']], 150_050);

  // Те же значения по id полей, поиск условием и номером.
  const byId = await key.ok('rows.get', { base: 'Поставки', row: 1, keys: 'id' });
  assert.deepEqual(byId.fields[base.f['Сумма']], { amount: 1500.5, currency: 'USD' });
  const found = async (filter: unknown) => (await key.ok('rows.find', { base: base.id, filter })).total;
  assert.equal(await found([{ field: 'Этап', value: 'Новый' }, { field: 'Сумма', op: 'gte', value: 1500 }, { field: 'Кто ведёт', value: 'Иван Петров' }]), 1);
  assert.equal(await found([{ field: 'Сумма', op: 'gt', value: 1501 }]), 0);
  assert.equal(await found({ match: 'any', items: [{ field: 'Название', value: 'нет' }, { match: 'all', items: [{ field: '@no', value: 1 }] }] }), 1);

  // Ошибка называет поле и подсказывает варианты.
  const typo = await key.call('rows.create', { base: 'Поставки', items: [{ fields: { Назвние: 'x' } }] });
  assert.equal(typo.status, 400);
  assert.match(typo.body.error.fields['Назвние'], /«Название»/);
  const stage = await key.call('rows.create', { base: 'Поставки', items: [{ fields: { Название: 'x', Этап: 'Закрыт' } }] });
  assert.match(stage.body.error.fields['Этап'], /«Новый», «В работе»/);
  await t.user({ roles: ['junior'], name: 'Иван Петров' });
  const twins = await key.call('rows.find', { base: 'Поставки', filter: [{ field: 'Кто ведёт', value: 'Иван Петров' }] });
  assert.deepEqual([twins.status, twins.body.error.options.length], [400, 2]);
  const lost = await key.call('bases.get', { base: 'Поставк' });
  assert.deepEqual([lost.status, lost.body.error.options[0].name], [404, 'Поставки']);
  assert.equal((await key.call('rows.find', { base: 'Поставки', лимит: 5 })).body.error.fields['лимит'], 'Такого поля у операции нет');
});

test('пакет целиком или никак, создать или обновить, чужая правка не теряется', async () => {
  const count = async () => (await key.ok('rows.find', { base: 'Поставки', limit: 1 })).total;
  const before = await count();
  const bad = await key.call('rows.create', { base: 'Поставки', items: [{ fields: { Название: 'раз' } }, { fields: { Название: 'два', Телефон: 'не телефон' } }] });
  assert.deepEqual([bad.status, Object.keys(bad.body.error.fields), await count()], [400, ['items.1.Телефон'], before]);
  assert.equal((await key.call('rows.create', { base: 'Поставки', items: Array.from({ length: 201 }, () => ({ fields: { Название: 'x' } })) })).status, 400);

  const save = (name: string) => key.ok('rows.save', { base: 'Поставки', by: 'Телефон', items: [{ fields: { Телефон: '8 (700) 555-00-11', Название: name } }] });
  const both = await Promise.all([save('А'), save('Б')]);
  assert.deepEqual(both.map((r) => r.items[0].created).sort(), [false, true]);
  assert.equal(await count(), before + 1);
  const { id, version } = (await key.ok('rows.get', { row: both[0].items[0].id }));
  await key.ok('rows.update', { base: 'Поставки', items: [{ row: id, fields: { Название: 'В' }, version }] });
  assert.equal((await key.call('rows.update', { base: 'Поставки', items: [{ row: id, fields: { Название: 'Г' }, version }] })).status, 409);
  await key.ok('rows.remove', { rows: [id] });
  assert.equal(await count(), before);
  await key.ok('rows.restore', { rows: [id] });
  assert.equal((await key.ok('rows.get', { row: id })).fields['Название'], 'В');
});

test('Idempotency-Key: два одинаковых запроса сразу создают одну строку, пробный запуск ничего не пишет', async () => {
  const input = { base: 'Поставки', items: [{ fields: { Название: 'Однажды' } }] };
  const same = await Promise.all(Array.from({ length: 6 }, () => key.call('rows.create', input, { 'idempotency-key': 'заказ-1'.replace(/[^\x20-\x7e]/g, 'z') })));
  assert.deepEqual(same.map((r) => r.status), [200, 200, 200, 200, 200, 200]);
  assert.equal(new Set(same.map((r) => r.body.items[0].id)).size, 1);
  assert.equal(same.filter((r) => r.headers['idempotency-replayed'] === 'true').length, 5);
  assert.equal((await key.ok('rows.find', { base: 'Поставки', search: 'Однажды' })).total, 1);
  assert.equal((await key.call('rows.create', { ...input, keys: 'id' }, { 'idempotency-key': 'zzzzz-1' })).status, 422);
  // Неудача не запоминается: исправленный запрос с тем же ключом проходит.
  const retry = { 'idempotency-key': 'retry' };
  assert.equal((await key.call('rows.create', { base: 'Поставки', items: [{ fields: {} }] }, retry)).status, 400);
  await key.ok('rows.create', input, retry);

  const dry = await key.ok('rows.create', { base: 'Поставки', items: [{ fields: { Название: 'Понарошку' } }] }, { 'dry-run': 'true' });
  assert.equal(dry.items[0].title, 'Понарошку');
  assert.equal((await key.ok('rows.find', { base: 'Поставки', search: 'Понарошку' })).total, 0);
});

test('каждая операция: без разрешения, без ключа, с просроченным, отозванным и ключом заблокированного', async () => {
  const boss = await t.user({ roles: ['admin'] });
  const none = await makeKey(t, t.admin, {});
  const expired = await makeKey(t, t.admin, everythingAllowed);
  const revoked = await makeKey(t, t.admin, everythingAllowed);
  const blocked = await makeKey(t, boss, everythingAllowed);
  await t.sql`update api_keys set expires_at = now() - interval '1 minute' where id = ${expired.id}`;
  assert.equal((await t.admin.post(`/keys/${revoked.id}/revoke`)).status, 200);
  assert.equal((await blocked.ok('me.get')).user.id, boss.id);
  assert.equal((await t.admin.post(`/users/${boss.id}/block`)).status, 200);
  assert.ok(listOperations().length > 30);
  for (const op of listOperations()) {
    for (const k of [expired, revoked, blocked, useToken(t, 'crm_wrong'), useToken(t, '')]) assert.equal((await k.call(op.id, op.example)).status, 401, op.id);
    if (op.scope !== null) assert.equal((await none.call(op.id, op.example)).status, 403, op.id);
    // Ступень ниже нужной тоже не подходит.
    if (op.kind !== 'read') assert.equal((await reader().then((k) => k.call(op.id, op.example))).status, 403, op.id);
  }
});
let readOnly: Promise<Key> | undefined;
const reader = () => (readOnly ??= makeKey(t, t.admin, { ...everythingAllowed, scopes: all('read', 'bases', 'processes', 'inbox', 'files', 'people', 'reports', 'config') }));

test('ключ не шире владельца и своих разрешений: другая база, скрытое и личное', async () => {
  const other = await makeBase(t, 'Тайная', [{ name: 'Слово', type: 'text' }]);
  await t.admin.post(`/bases/${other.id}/rows`, { data: { [other.f['Название']]: 'Т', [other.f['Слово']]: 'секретное' } });
  const { items: [row] } = await key.ok('rows.create', { base: 'Поставки', items: [{ fields: { Название: 'Личное дело', Паспорт: 'N1234567', Цена: 99 } }] });

  // Администратор дал ключу одну базу и не дал личного.
  const one = await makeKey(t, t.admin, { scopes: { bases: { [base.id]: 'read' } } });
  assert.deepEqual((await one.ok('bases.list')).items.map((b: any) => b.name), ['Поставки']);
  assert.equal((await one.call('rows.find', { base: other.id })).status, 404);
  assert.equal((await one.call('rows.create', { base: 'Поставки', items: [{ fields: { Название: 'x' } }] })).status, 403);
  const seen = await one.ok('rows.get', { row: row.id });
  assert.ok(!('Паспорт' in seen.fields) && seen.fields['Цена'].amount === 99);
  assert.ok(!JSON.stringify(await one.ok('bases.get', { base: 'Поставки' })).includes('Паспорт'));
  assert.equal((await one.ok('rows.find', { base: 'Поставки', search: 'N1234567' })).total, 0);
  assert.equal((await one.call('rows.find', { base: 'Поставки', filter: [{ field: base.f['Паспорт'], value: 'N1234567' }] })).status, 404);
  assert.equal((await key.ok('rows.get', { row: row.id })).fields['Паспорт'], 'N1234567');

  // Сотруднику с ролью ключ с любыми разрешениями ничего не добавляет: видны только свои строки, скрытое поле скрыто.
  await makeRole(t, 'own', [{ object: 'base', id: base.id, rights: { ...FULL_BASE, view: 'own', edit: 'own', remove: 'none', hidden: [base.f['Цена']] } }]);
  const clerk = await t.user({ roles: ['own'] });
  assert.equal((await clerk.post('/keys', { name: 'x', rights: { scopes: {}, extras: ['personal'] } })).status, 403);
  const own = await makeKey(t, clerk, { scopes: all('remove', 'bases') });
  assert.equal((await own.ok('rows.find', { base: 'Поставки' })).total, 0);
  assert.equal((await own.call('rows.get', { row: row.id })).status, 403);
  const mine = (await own.ok('rows.create', { base: 'Поставки', items: [{ fields: { Название: 'Моя' } }] })).items[0];
  assert.equal((await own.call('rows.create', { base: 'Поставки', items: [{ fields: { Название: 'x', Цена: 1 } }] })).status, 400);
  assert.equal((await own.call('rows.remove', { rows: [mine.id] })).status, 403);
  // Право забрали: ключ узнаёт об этом сразу.
  await t.sql`delete from grants where role_id = (select id from roles where key = 'own') and object = 'base'`;
  assert.equal((await own.call('rows.get', { row: mine.id })).status, 403);
  assert.deepEqual((await own.ok('bases.list')).items, []);
});

test('заявки и файлы: только разрешённые процессы, личное в форме и файле не отдаётся', async () => {
  const form = [{ id: 'title', name: 'Тема', type: 'text', required: true }, { id: 'pass', name: 'Документ', type: 'text', personal: true }, { id: 'scan', name: 'Снимок', type: 'file', personal: true }] as never;
  const [open, closed] = [await publishDef(t, [task({ id: 'a' })], { form }), await publishDef(t, [task({ id: 'a' })], { form })];
  const scan = await upload(t, t.admin, 'паспорт.txt', 'text/plain');
  const hidden = await t.admin.post(`/processes/${closed}/start`, { data: { title: 'Закрытая' } });
  const k = await makeKey(t, t.admin, { scopes: { processes: { [open]: 'write' }, files: { '*': 'write' } } });
  assert.equal((await k.ok('processes.list')).items.length, 1);
  const started = await t.admin.post(`/processes/${open}/start`, { data: { title: 'Открытая', pass: 'N7654321', scan: [scan] } });
  const r = await k.ok('requests.get', { request: started.body.requestId });
  assert.deepEqual(r.fields, { Тема: 'Открытая' });
  const work = await k.ok('tasks.list');
  assert.deepEqual(work.items.map((x: any) => x.request.id), [started.body.requestId], 'задачи закрытого процесса не видны, хотя владелец ключа их выполняет');
  assert.ok(!JSON.stringify(await k.ok('tasks.get', { task: work.items[0].id })).includes('N7654321'));
  assert.deepEqual((await k.ok('requests.find', {})).items.map((x: any) => x.id), [started.body.requestId]);
  for (const [op, input] of [['requests.get', { request: hidden.body.requestId }], ['tasks.get', { task: hidden.body.taskId }], ['tasks.complete', { task: hidden.body.taskId }], ['requests.start', { process: closed }], ['comments.add', { request: hidden.body.requestId, text: 'x' }], ['files.get', { file: scan }]] as const) {
    assert.equal((await k.call(op, input)).status, 404, op);
  }
  const personal = await makeKey(t, t.admin, { scopes: { processes: { [open]: 'read' }, files: { '*': 'read' } }, extras: ['personal'] });
  assert.equal(Buffer.from((await personal.ok('files.get', { file: scan })).content, 'base64').toString(), 'содержимое');
  assert.equal((await personal.ok('requests.get', { request: started.body.requestId })).fields['Документ'], 'N7654321');
  assert.equal((await personal.call('requests.cancel', { request: started.body.requestId })).status, 403);

  // Файл: в JSON, формой и потоком обратно.
  const added = await k.ok('files.add', { name: 'счёт.txt', mime: 'text/plain', content: Buffer.from('счёт').toString('base64') });
  const raw = await t.app.inject({ url: `/api/v1/files/${added.id}`, headers: { authorization: `Bearer ${k.token}` } });
  assert.deepEqual([raw.statusCode, raw.body, raw.headers['content-type']], [200, 'счёт', 'application/octet-stream']);
  assert.equal((await t.app.inject({ url: `/api/v1/files/${added.id}` })).statusCode, 401);
  const edge = 'xxxxxxxx';
  const sent = await t.app.inject({ method: 'POST', url: '/api/v1/files', headers: { authorization: `Bearer ${k.token}`, 'content-type': `multipart/form-data; boundary=${edge}` }, payload: `--${edge}\r\ncontent-disposition: form-data; name="file"; filename="a.txt"\r\ncontent-type: text/plain\r\n\r\nтекст\r\n--${edge}--\r\n` });
  assert.equal(sent.statusCode, 200, sent.body);
});

test('частота, адреса сети и язык', async () => {
  const slow = await makeKey(t, t.admin, {}, { rate: 3 });
  const list = [];
  for (let i = 0; i < 4; i++) list.push(await slow.call('me.get', {}, i ? {} : { 'x-lang': 'ru' }));
  // Минута могла смениться посреди проверки, тогда счёт начался заново.
  if (Number(list[3].headers['ratelimit-reset'] ?? 0) <= Number(list[0].headers['ratelimit-reset'])) {
    assert.deepEqual(list.map((r) => r.status), [200, 200, 200, 429]);
    assert.ok(Number(list[3].headers['retry-after']) >= 1 && Number(list[3].headers['retry-after']) <= 60);
  }
  const office = await makeKey(t, t.admin, {}, { ips: ['203.0.113.0/24'] });
  assert.equal((await office.call('me.get')).status, 403);
  assert.ok(ipAllowed(['203.0.113.0/24'], '::ffff:203.0.113.9') && !ipAllowed(['203.0.113.0/24'], '203.0.114.1') && ipAllowed(['2001:db8::/32'], '2001:db8::1') && !ipAllowed(['10.0.0.1'], 'мусор'));
  assert.equal((await t.admin.post('/keys', { name: 'x', rights: { scopes: {} }, ips: ['офис'] })).status, 400);
  // Ключ хранится хешем и показывается один раз.
  const [{ found }] = await t.sql`select count(*) as found from api_keys where to_jsonb(api_keys)::text like ${`%${office.token}%`}`;
  assert.equal(found, 0);
  assert.ok(!JSON.stringify((await t.admin.get('/keys')).body).includes(office.token));
});

test('документ OpenAPI проходит официальную проверку, ссылки ведут на существующее', async () => {
  const doc = await openapiOf(t);
  const ajv = new Ajv2020({ strict: false, validateFormats: false });
  // ajv не понимает динамических ссылок, а здесь такая ссылка всегда ведёт в одно место. Сами схемы проверяются ниже: ajv их собирает.
  const official = readFileSync(new URL('openapi-3.1.schema.json', import.meta.url), 'utf8').replaceAll('"$dynamicRef": "#meta"', '"$ref": "#/$defs/schema"');
  const check = ajv.compile(JSON.parse(official));
  const correct: boolean = check(structuredClone(doc));
  assert.ok(correct, ajv.errorsText(check.errors));
  const refs = [...JSON.stringify(doc).matchAll(/"\$ref":"([^"]+)"/g)].map((m) => m[1]);
  for (const r of new Set(refs)) assert.ok(r.slice(2).split('/').reduce((x, k) => x?.[k], doc), r);
  for (const op of listOperations()) {
    const { post } = doc.paths[`/${op.id}`];
    const schema = post.requestBody.content['application/json'].schema;
    const valid = ajv.compile(schema);
    assert.ok(valid(op.example ?? {}), `${op.id}, пример: ${ajv.errorsText(valid.errors)}`);
    for (const [name, p] of Object.entries<any>(schema.properties ?? {})) assert.ok(p.description, `${op.id}.${name}: нет описания`);
  }
  assert.equal((await t.app.inject({ method: 'GET', url: '/api/v1/rows.find' })).statusCode, 405);
});

test('сотрудник-агент берёт и выполняет задачу, войти паролем не может', async () => {
  const roleId = await makeRole(t, 'robot', []);
  const processId = await publishDef(t, [task({ id: 'check', who: { kind: 'role', roleId, team: 'any' }, form: [{ id: 'sum', name: 'Сумма счёта', type: 'money', required: true }, { id: 'ok', name: 'Всё верно', type: 'bool' }] })], { form: [{ id: 'topic', name: 'Тема', type: 'text' }] as never });
  await t.sql`insert into grants (role_id, object, object_id, rights) values (${roleId}, 'process', ${processId}, ${t.sql.json({ ...FULL_PROCESS, edit: false } as never)})`;
  const made = await t.admin.post('/keys/agents', { name: 'Проверяющий агент', roleIds: [roleId] });
  assert.equal(made.status, 200, JSON.stringify(made.body));
  const agentId = made.body.id as string;
  // Второй сотрудник с этой ролью: задача сначала свободна, а не назначена единственному исполнителю.
  await t.user({ roles: ['robot'] });
  assert.equal((await t.admin.post('/keys/agents', { name: 'x', roleIds: [await t.id('roles', 'admin')] })).status, 400);
  const [{ login }] = await t.sql`select login from users where id = ${agentId}`;
  for (const password of ['!', '', 'нет такого сотрудника']) assert.equal((await t.app.inject({ method: 'POST', url: '/api/login', payload: { login, password } })).statusCode, 401);
  assert.equal((await t.admin.post(`/users/${agentId}/password`)).status, 400);
  assert.ok((await t.admin.get('/directory')).body.users.find((u: any) => u.id === agentId).agent);

  const agent = await makeKey(t, t.admin, { scopes: all('write', 'processes') }, { agentId });
  assert.equal((await agent.ok('me.get')).user.name, 'Проверяющий агент');
  const { body: { requestId } } = await t.admin.post(`/processes/${processId}/start`, { data: { topic: 'Счёт 12' } });
  const [free] = (await agent.ok('tasks.list')).items;
  assert.deepEqual([free.request.id, free.mine], [requestId, false]);
  await agent.ok('tasks.take', { task: free.id });
  const detail = await agent.ok('tasks.get', { task: free.id });
  assert.deepEqual([detail.mine, detail.context, detail.form.map((f: any) => f.name)], [true, { Тема: 'Счёт 12' }, ['Сумма счёта', 'Всё верно']]);
  await agent.ok('tasks.stuck', { task: free.id, note: 'Не вижу счёта' });
  assert.ok((await agent.ok('requests.get', { request: requestId })).now[0].blocked);
  assert.ok('Сумма счёта' in (await agent.call('tasks.complete', { task: free.id, fields: {} })).body.error.fields);
  await agent.ok('tasks.complete', { task: free.id, fields: { 'Сумма счёта': 250.75, 'Всё верно': true }, comment: 'Сходится' });
  const [done] = await t.sql`select r.status, r.data, x.done_by from requests r join tasks x on x.request_id = r.id where r.id = ${requestId}`;
  assert.deepEqual([done.status, done.data.sum, done.done_by], ['done', 25_075, agentId]);
  const log = await t.sql`select data from audit_log where entity = 'key' and entity_id = ${agent.id} and action = 'operation' order by id`;
  assert.deepEqual(log.map((x) => x.data.operation), ['tasks.take', 'tasks.stuck', 'tasks.complete']);

  // За ключ отвечает создатель: закрыли доступ ему, остановился и ключ. Другой администратор забирает его себе.
  const boss = await t.user({ roles: ['admin'] });
  const orphan = await makeKey(t, boss, { scopes: all('read', 'processes') }, { agentId });
  await t.admin.post(`/users/${boss.id}/block`);
  assert.equal((await orphan.call('me.get')).status, 401);
  assert.equal((await t.admin.patch(`/keys/${orphan.id}`, { takeOver: true })).status, 200);
  await orphan.ok('me.get');
  // Не вправе выдать роль: не вправе и отвечать за агента с ней.
  await makeRole(t, 'weak', []);
  assert.equal((await (await t.user({ roles: ['weak'] })).post('/keys', { name: 'x', rights: { scopes: {} }, agentId })).status, 403);
});

test('звонок всплывает у ответственного и дополняется, ответ клиенту и обсуждение идут от имени владельца', async () => {
  const seller = await t.user({ roles: ['admin'], name: 'Анна Продавец' });
  const first = await key.ok('calls.save', { id: 'c-1', phone: '+1 200 222 33 44', name: 'Клиент', state: 'ringing', to: ['Анна Продавец'] });
  const push = await t.sql`select payload from outbox where kind = 'client_message' order by id desc limit 1`;
  assert.equal(push.length, 1);
  const ended = await key.ok('calls.save', { id: 'c-1', phone: '+12002223344', state: 'ended', seconds: 42 });
  assert.deepEqual([ended.id, ended.repeated], [first.id, true]);
  const d = await key.ok('dialogs.get', { dialog: first.dialog });
  assert.deepEqual([d.name, d.messages.length, d.messages[0].call.seconds, d.messages[0].call.state], ['Клиент', 1, 42, 'ended']);
  const [m] = await t.sql`select call from client_messages where id = ${first.id}`;
  assert.deepEqual(m.call.userIds, [seller.id]);
  assert.equal((await key.call('messages.send', { dialog: first.dialog, text: 'Привет' })).status, 400, 'на телефон написать нельзя');
  await key.ok('dialogs.change', { dialog: first.dialog, take: true });
  assert.equal((await key.ok('dialogs.find', { tab: 'mine' })).items.length, 1);
  const { items: [row] } = await key.ok('rows.create', { base: 'Поставки', items: [{ fields: { Название: 'С обсуждением' } }] });
  await key.ok('comments.add', { row: row.id, text: 'Проверил' });
  assert.equal((await key.ok('comments.list', { row: row.id })).items[0].text, 'Проверил');
});

test('настройка через ключ: план, применение и отказы без отдельных разрешений', async () => {
  const setup = await makeKey(t, t.admin, { scopes: all('write', 'config') });
  const { doc } = await setup.ok('config.get', { pick: ['teams'] });
  assert.ok(doc.parts.teams);
  const next = { version: doc.version, parts: { bases: { suppliers: { name: 'Поставщики', fields: { title: { name: 'Название', type: 'text' } } } } } };
  const plan = await setup.ok('config.plan', { doc: next });
  assert.deepEqual(plan.problems, []);
  await setup.ok('config.apply', { doc: next, stamp: plan.stamp });
  assert.equal((await t.sql`select 1 from bases where name = 'Поставщики'`).length, 1);
  assert.ok((await setup.ok('config.plan', { doc: { version: doc.version, parts: { roles: { fresh: { name: 'Новая роль' } } } } })).problems.length);
  const rates = await setup.ok('rates.get', { from: 'USD', to: 'USD', amount: 5 });
  assert.equal(rates.amount, 5);
});
