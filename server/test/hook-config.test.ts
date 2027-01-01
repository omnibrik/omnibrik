// Приём чужих сообщений в файле настройки и у ИИ-агента: переносится без ключей, старая настройка читается, значения закрыты по правам ключа.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import type { ConfigDoc, Plan } from '@crm/shared/config/doc';
import type { FormField, HookStart, Step } from '@crm/shared/process';
import { all, makeKey } from './api-kit.ts';
import { makeBase, ok, publish, testApp, turn, type TestApp } from './bricks-kit.ts';
import { sealSecret } from '../src/core/security.ts';
import { forgetLimits } from '../src/modules/engine/public.ts';

let a: TestApp;
let b: TestApp;
before(async () => {
  a = await testApp();
  b = await testApp({ empty: true });
  for (const t of [a, b]) await t.sql`insert into secrets (name, value) values ('Ключ магазина', ${sealSecret('очень тайный ключ')})`;
});
after(async () => {
  await a?.close();
  await b?.close();
});
const end: Step[] = [{ id: 'fin', kind: 'end', label: 'Принято', outcome: 'ok' }];
const f = (id: string, name: string, type: string, more: object = {}): FormField => ({ id, name, type, ...more }) as FormField;
const send = async (t: TestApp, processId: string, body: unknown, headers: Record<string, string> = {}) => {
  forgetLimits();
  const [{ token }] = await t.sql<{ token: string }[]>`select token from process_links where process_id = ${processId}`;
  const r = await t.app.inject({ method: 'POST', url: `/api/hook/${token}`, headers: { 'content-type': 'application/json', ...headers }, payload: JSON.stringify(body) });
  return { status: r.statusCode, body: r.json() };
};

test('файл настройки: пути, условия и строки баз переезжают, ключа и значений с паролями в нём нет', async () => {
  const goods = await makeBase(a, { Товар: { type: 'text' }, Цена: { type: 'money', currency: 'USD' } });
  const start: HookStart = {
    kind: 'webhook', once: '@headers.webhook-id', each: 'orders', check: { echo: 'hub.challenge', word: { name: 'hub.verify_token', secret: 'Ключ магазина' } }, sign: { way: 'word', secret: 'Ключ магазина', in: 'header', name: 'X-Word' },
    accept: [{ path: 'shop_id', op: 'eq', value: '0199f1c0-0000-7000-8000-000000000000' }, { path: 'orders.*.token', op: 'ne', value: 'простое слово' }],
    take: [{ field: 'no', path: 'orders.*.answers.[ref=0199f1c0-1111-7000-8000-000000000000].text' }, { field: 'goods', path: 'orders.*.items', rows: { set: [{ field: goods.f.Товар, path: 'orders.*.items.*.name' }, { field: goods.f.Цена, path: 'orders.*.items.*.price', as: 'minor' }], key: goods.f.Товар } }],
  };
  const id = await publish(a, { start, form: [f('no', 'Номер', 'text'), f('goods', 'Товары', 'link', { linkBaseId: goods.id })], title: 'Заказ', steps: end });
  const plain = await publish(a, { start: { kind: 'webhook' }, form: [f('no', 'Номер', 'text')], title: 'Простой', steps: end });
  const names = Object.fromEntries((await a.sql<{ id: string; name: string }[]>`select id, name from processes where id = any(${[id, plain]}::uuid[])`).map((p) => [p.id, p.name]));

  const doc: ConfigDoc = await ok(a.admin.post('/config/export', {}));
  const text = JSON.stringify(doc);
  assert.equal(/очень тайный ключ|простое слово/.test(text), false);
  for (const x of [goods.id, goods.f.Товар]) assert.equal(text.includes(x), false, 'номера этой системы в файл не попадают');
  const kept = Object.values(doc.parts.processes as Record<string, any>).find((p) => p.name === names[id]).def.start as HookStart;
  assert.deepEqual([kept.once, kept.take![0].path, kept.accept![0].value, kept.sign!.secret], [start.once, start.take![0].path, start.accept![0].value, 'Ключ магазина'], 'номера чужого сервиса остаются как есть');
  assert.match(kept.take![1].rows!.set[0].field, /^[a-z_\d]+$/);

  const plan = await ok<Plan>(b.admin.post('/config/plan', { doc, publish: true }));
  assert.deepEqual(plan.problems, []);
  await ok(b.admin.post('/config/apply', { doc, publish: true, stamp: plan.stamp }));
  await turn(b);
  const there = Object.fromEntries((await b.sql<{ id: string; name: string; def: any; published: number | null }[]>`select id, name, draft as def, published from processes where name = any(${Object.values(names)})`).map((p) => [p.name, p]));
  assert.deepEqual(there[names[plain]].def.start, { kind: 'webhook' });
  assert.ok(there[names[plain]].published);
  assert.equal((await send(b, there[names[plain]].id, { Номер: '5' })).status, 200, 'простой вид работает и после переноса');
  // Условие с паролем заполняют на месте: без него процесс не включится, а не начнёт пускать всех.
  const moved = there[names[id]].def.start as HookStart;
  assert.deepEqual([moved.accept![1].value ?? null, there[names[id]].published], [null, null]);
  const [{ id: field }] = await b.sql<{ id: string }[]>`select f.id from fields f join bases b on b.id = f.base_id where f.name = 'Товар'`;
  assert.equal(moved.take![1].rows!.key, field);

  // Прошлый файл, где о приёме ничего не сказано, отменяет настройку словами, а не молча.
  const older = structuredClone(doc);
  const key = Object.keys(doc.parts.processes as object).find((k) => (doc.parts.processes as any)[k].name === names[id])!;
  (older.parts.processes as any)[key].def.start = { kind: 'webhook' };
  const back = await ok<Plan>(a.admin.post('/config/plan', { doc: older, publish: true }));
  assert.match(JSON.stringify(back.changes), /Сообщения сервиса, изменится: что в какое поле положить, по какому списку заводить несколько заявок, какие сообщения брать, защита от повторов, проверка отправителя, ответ на проверку адреса/);
  assert.deepEqual((await ok<Plan>(a.admin.post('/config/plan', { doc, publish: true }))).changes, [], 'свой же файл ничего не меняет');
});

test('агент: пример, подсказки, настройка, журнал и повтор; чужие значения закрыты без права на заявки', async () => {
  const id = await publish(a, { start: { kind: 'webhook', take: [{ field: 'phone', path: 'tel' }] }, form: [f('phone', 'Телефон', 'phone', { required: true }), f('name', 'Клиент', 'text')], title: 'Заявка с сайта', steps: end });
  const [{ name }] = await a.sql<{ name: string }[]>`select name from processes where id = ${id}`;
  const full = await makeKey(a, a.admin, { scopes: all('write', 'processes', 'system'), extras: ['personal'] });
  const narrow = await makeKey(a, a.admin, { scopes: all('write', 'system') });

  const example = '{"id":"m1","customer":{"name":"Анна Проверкина","phone":"+12025550123"}}';
  const s = await full.ok('processes.sample', { process: name, example });
  assert.deepEqual([s.waits, s.once, s.suggest.map((x: any) => [x.name, x.path])], [null, 'id', [['Клиент', 'customer.name']]], 'занятое поле не предлагается');
  assert.deepEqual(s.values.find((x: any) => x.path === 'customer.phone'), { path: 'customer.phone', kind: 'phone', example: '+12025550123' });
  assert.deepEqual(s.result, { count: 1, why: null, note: null, fields: [{ field: 'phone', text: '' }] }, 'старый путь ничего не нашёл');
  assert.ok((await full.ok('processes.sample', { process: name, wait: true })).waits);
  assert.equal((await full.ok('processes.sample', { process: name, wait: false, clear: true })).at, null);

  assert.equal((await send(a, id, JSON.parse(example))).status, 400);
  const log = await full.ok('processes.messages', { process: name, state: 'failed' });
  assert.deepEqual([log.items.length, log.items[0].state, log.items[0].kept], [1, 'failed', true]);
  const one = await full.ok('processes.messages', { process: name, id: log.items[0].id });
  assert.ok(one.values.some((x: any) => x.example === 'Анна Проверкина'));
  const closed = await narrow.ok('processes.messages', { process: name, id: log.items[0].id });
  assert.equal(JSON.stringify(closed).includes('Проверкина'), false);
  assert.ok(closed.values.length > 0 && closed.values.every((x: any) => x.example === null));
  await a.admin.put(`/processes/${id}/hook/sample`, { from: log.items[0].id });
  const blind = JSON.stringify(await narrow.ok('processes.sample', { process: name }));
  assert.equal(/Проверкина|2025550123/.test(blind), false);

  const card = await ok(a.admin.get(`/processes/${id}`));
  await ok(a.admin.put(`/processes/${id}/draft`, { rev: card.rev, def: { ...card.def, start: { kind: 'webhook', take: [{ field: 'phone', path: 'customer.phone' }] } } }));
  assert.equal((await narrow.ok('processes.sample', { process: name })).result.fields[0].text, '•••');
  await ok(a.admin.post(`/processes/${id}/publish`, { rev: card.rev + 1 }));
  await turn(a);
  const done = await full.ok('processes.messages.retry', { process: name, id: log.items[0].id });
  assert.deepEqual([done.state, done.requests.length], ['taken', 1]);
  assert.equal((await full.call('processes.messages.retry', { process: name, id: log.items[0].id })).status, 409);
  assert.equal((await full.ok('processes.messages.retry', { process: name, id: log.items[0].id, force: true })).requests.length, 1);
  assert.equal((await full.call('processes.messages.retry', { process: name, id: 10 ** 9 })).status, 404);
  const reader = await makeKey(a, a.admin, { scopes: all('read', 'system') });
  assert.equal((await reader.call('processes.messages.retry', { process: name, id: 1 })).status, 403);
  assert.equal((await reader.call('processes.sample', { process: name })).status, 403);
  // Сотрудник без права менять процесс не получает журнал и своим ключом.
  const worker = await a.user({ roles: ['lead'] });
  await a.sql`insert into grants (role_id, object, object_id, rights) select role_id, 'cap', 'agents', 'true' from user_roles where user_id = ${worker.id} on conflict do nothing`;
  assert.equal((await (await makeKey(a, worker, { scopes: all('read', 'system') })).call('processes.messages', { process: name })).status, 403);
});

test('готовая настройка из рецепта загружается и принимает сообщение, которое стоит в рецепте', async () => {
  for (const lang of ['ru', 'en']) {
    const read = (p: string) => readFileSync(new URL(`../../docs/${p}`, import.meta.url), 'utf8');
    const doc = JSON.parse(read(`files/${lang}/orders.json`)) as ConfigDoc;
    const t = await testApp({ empty: true });
    try {
      const plan = await ok<Plan>(t.admin.post('/config/plan', { doc, publish: true }));
      assert.deepEqual(plan.problems, []);
      await ok(t.admin.post('/config/apply', { doc, publish: true, stamp: plan.stamp }));
      const [p] = await t.sql<{ id: string; published: number | null }[]>`select id, published from processes`;
      assert.ok(p.published, 'процесс включается сразу');
      await ok(t.admin.post(`/processes/${p.id}/link`));
      const example = JSON.parse(/```json\n([\s\S]*?)```/.exec(read(`${lang}/recipes/orders.md`).replaceAll('\r', ''))![1]);
      assert.equal((await send(t, p.id, example)).status, 200);
      assert.equal((await send(t, p.id, example)).body.result, 'repeat');
      assert.equal((await send(t, p.id, { ...example, type: 'order.created' })).body.result, 'skipped');
      await turn(t);
      const rows = await t.sql<{ data: Record<string, unknown>; fields: { id: string; name: string }[] }[]>`select r.data, (select json_agg(json_build_object('id', f.id, 'name', f.name)) from fields f where f.base_id = r.base_id) as fields from rows r`;
      assert.equal(rows.length, 1);
      const by = Object.fromEntries(rows[0].fields.map((x) => [x.name, rows[0].data[x.id]]));
      const [no, who, goods, sum] = lang === 'ru' ? ['Номер', 'Клиент', 'Товары', 'Сумма'] : ['Number', 'Client', 'Items', 'Amount'];
      assert.deepEqual([by[no], by[who], by[goods], by[sum]], ['1042', lang === 'ru' ? 'Анна Петрова' : 'Anna Smith', lang === 'ru' ? 'Чайник, Кружка' : 'Kettle, Mug', 10990]);
    } finally {
      await t.close();
    }
  }
});
