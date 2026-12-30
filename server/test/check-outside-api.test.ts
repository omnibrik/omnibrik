// API и веб-хуки в беде: получатель отвечает ошибкой раз за разом, секрет меняют дважды подряд, базу читают, пока в ней работают, а связь обрывается посреди запроса.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { makeBase, makeKey, testApp, type Key, type TestApp } from './api-kit.ts';
import { drain, runTicks } from '../src/core/events.ts';
import { listScopes } from '../src/core/operations.ts';
import { hooksIdle, PAUSES, sign } from '../src/modules/api/hooks.ts';
import { network } from '../src/modules/engine/http.ts';
import { serve, type Stub } from './connections-kit.ts';

let t: TestApp;
let base: Awaited<ReturnType<typeof makeBase>>;
let key: Key;
let stub: Stub;
const got: { path: string; headers: Record<string, any>; body: string; at: number }[] = [];
const answers: Record<string, (n: number) => { status: number; wait?: number }> = {};
const real = { ...network };
before(async () => {
  t = await testApp();
  // Получатель стоит на этом же компьютере. Остальные внутренние адреса закрыты как обычно.
  network.isInternal = (ip) => ip !== '127.0.0.1' && real.isInternal(ip);
  base = await makeBase(t, 'Заказы сайта', [{ name: 'Название', type: 'text' }, { name: 'Сумма', type: 'number' }]);
  key = await makeKey(t, t.admin, { scopes: Object.fromEntries(listScopes().map((s) => [s.id, { '*': 'remove' }])), extras: ['roles', 'secrets'] });
  stub = await serve(async (req, res) => {
    const n = got.filter((g) => g.path === req.path).length + 1;
    got.push({ path: req.path, headers: req.headers, body: typeof req.body === 'string' ? req.body : JSON.stringify(req.body), at: Date.now() });
    const a = answers[req.path]?.(n) ?? { status: 200 };
    if (a.wait) await new Promise((go) => setTimeout(go, a.wait));
    res.writeHead(a.status).end();
  });
});
after(async () => { Object.assign(network, real); await hooksIdle(); await stub.close(); await t.close(); });

const flush = async (times = 2) => {
  for (let i = 0; i < times; i++) { await drain(t.sql); await runTicks(t.sql); await hooksIdle(); }
};
const hook = async (path: string): Promise<{ id: string; secret: string }> => {
  const r = await t.admin.post('/webhooks', { name: path, url: stub.url + path, events: ['row.created'], bases: [base.id] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
};
const add = async (name: string): Promise<string> => (await key.ok('rows.create', { base: 'Заказы сайта', items: [{ fields: { Название: name } }] })).items[0].id;
const at = (path: string) => got.filter((g) => g.path === path);

test('ошибка 500 раз за разом: паузы растут, событие не теряется, а когда получатель ожил, приходит с тем же номером', async () => {
  answers['/down'] = (n) => ({ status: n <= PAUSES.length ? 500 : 200 });
  const h = await hook('/down');
  await add('Первый');
  await flush();
  const waits: number[] = [];
  for (let i = 0; i < PAUSES.length; i++) {
    const [d] = await t.sql<{ state: string; attempts: number; pause: number }[]>`select state, attempts, extract(epoch from next_at - sent_at)::float as pause from webhook_deliveries where hook_id = ${h.id}`;
    assert.deepEqual([d.state, d.attempts], ['waiting', i + 1]);
    waits.push(d.pause);
    // Наступило назначенное время.
    await t.sql`update webhook_deliveries set next_at = now() where hook_id = ${h.id}`;
    await t.sql`update webhooks set rest_until = null where id = ${h.id}`;
    await flush();
  }
  waits.forEach((w, i) => assert.ok(w >= PAUSES[i] * 0.89 && w <= PAUSES[i] * 1.11 + 1, `пауза ${i + 1}: ${w}`));
  assert.equal((await t.sql`select state from webhook_deliveries where hook_id = ${h.id}`)[0].state, 'ok');
  assert.equal(at('/down').length, PAUSES.length + 1);
  assert.equal(new Set(at('/down').map((g) => g.headers['webhook-id'])).size, 1);
  assert.equal(new Set(at('/down').map((g) => g.body)).size, 1);

  // И десятая неудача подряд: попытки кончились, отправка видна как неудачная, её можно повторить операцией.
  answers['/dead'] = () => ({ status: 500 });
  const dead = await hook('/dead');
  await add('Второй');
  for (let i = 0; i < PAUSES.length + 3; i++) {
    await t.sql`update webhook_deliveries set next_at = now() where hook_id = ${dead.id} and state = 'waiting'`;
    await t.sql`update webhooks set rest_until = null where id = ${dead.id}`;
    await flush();
  }
  assert.equal(at('/dead').length, PAUSES.length + 1, 'дальше не стучимся');
  const { items: [log] } = await key.ok('hooks.log', { hook: '/dead', state: 'failed' });
  assert.match(log.error, /500/);
  answers['/dead'] = () => ({ status: 200 });
  await key.ok('hooks.retry', { delivery: log.id });
  await flush();
  assert.equal((await key.ok('hooks.log', { hook: '/dead', state: 'ok' })).items[0].id, log.id);
});

test('условие веб-хука сравнивает деньги по курсу, а «сегодня» берёт по часам компании', async () => {
  for (const code of ['USD', 'EUR']) await t.admin.post('/finance/currencies', { codes: [code] });
  await t.admin.put('/finance/main', { currency: 'EUR' });
  const setId = (await t.admin.get('/finance/rates')).body.sets.find((x: any) => x.key === 'main').id;
  const rated = await t.admin.put('/finance/rates', { setId, code: 'USD', rate: 0.5, date: '2026-01-01', sure: true });
  assert.equal(rated.status, 200, JSON.stringify(rated.body));
  const pay = await makeBase(t, 'Платежи сайта', [{ name: 'Название', type: 'text' }, { name: 'Валюта', type: 'currency' }, { name: 'День', type: 'date' }]);
  const made = await t.admin.post(`/bases/${pay.id}/fields`, { name: 'Цена', type: 'money', currency: 'EUR', currencyField: pay.f['Валюта'] });
  assert.equal(made.status, 200, JSON.stringify(made.body));
  const settings = (await t.admin.get('/settings')).body.workdays;
  // Пояс, где сейчас другой день, чем по Гринвичу.
  const timezone = new Date().getUTCHours() >= 10 ? 'Pacific/Kiritimati' : 'Pacific/Pago_Pago';
  assert.equal((await t.admin.put('/settings', { workdays: { ...settings, timezone } })).status, 200);
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(new Date());
  assert.notEqual(today, new Date().toISOString().slice(0, 10));
  const add = async (path: string, field: string, op: string, value: unknown) => {
    const r = await t.admin.post('/webhooks', { name: path, url: stub.url + path, events: ['row.created'], bases: [pay.id], filter: { match: 'all', items: [{ id: 'c', field, op, value }] } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  };
  await add('/rich', made.body.id, 'gt', 100_00);
  await add('/today', pay.f['День'], 'eq', { ref: 'today' });
  const row = async (Название: string, currency: string, amount: number, День: string) => (await key.ok('rows.create', { base: 'Платежи сайта', items: [{ fields: { Название, Валюта: currency, Цена: { amount, currency }, День } }] })).items[0].id;
  const small = await row('150 долларов это 75 евро', 'USD', 150, today);
  const big = await row('300 долларов это 150 евро', 'USD', 300, new Date().toISOString().slice(0, 10));
  await flush();
  const ids = (path: string) => at(path).map((g) => JSON.parse(g.body).data.id);
  assert.deepEqual(ids('/rich'), [big]);
  assert.deepEqual(ids('/today'), [small]);
  await t.admin.put('/settings', { workdays: settings });
});

test('медленный получатель не держит соседа, порядок восстанавливают по timestamp', async () => {
  answers['/slow'] = () => ({ status: 200, wait: 1500 });
  await hook('/slow');
  await hook('/quick');
  for (const n of [1, 2, 3]) await add(`Срочный ${n}`);
  const from = Date.now();
  await drain(t.sql);
  await runTicks(t.sql);
  for (let i = 0; i < 1500 && at('/quick').length < 3; i++) await new Promise((go) => setTimeout(go, 20));
  assert.equal(at('/quick').length, 3);
  assert.ok(Date.now() - from < 1500, 'сосед получил своё, пока первый думает');
  const times = at('/quick').map((g) => JSON.parse(g.body).timestamp as string);
  assert.equal(new Set(times).size, 3, 'у каждого события своё время');
  await flush();
  assert.equal(at('/slow').length, 3);
});

test('секрет сменили дважды подряд: получатель с самым первым ещё сутки читает подпись', async () => {
  const h = await hook('/secret');
  const second = (await t.admin.post(`/webhooks/${h.id}/secret`)).body.secret;
  const third = (await t.admin.post(`/webhooks/${h.id}/secret`)).body.secret;
  await add('Подпись');
  await flush();
  const [g] = at('/secret');
  const signs = String(g.headers['webhook-signature']).split(' ');
  for (const s of [h.secret, second, third]) assert.ok(signs.includes(sign(s, g.headers['webhook-id'], Number(g.headers['webhook-timestamp']), g.body)));
  await t.sql`update webhooks set old_until = now() - interval '1 second' where id = ${h.id}`;
  await add('Прошли сутки');
  await flush();
  assert.equal(String(at('/secret')[1].headers['webhook-signature']).split(' ').length, 1);
});

test('база читается до конца без пропусков и повторов, пока в ней добавляют и удаляют', async () => {
  for (let i = 0; i < 3; i++) await key.ok('rows.create', { base: 'Заказы сайта', items: Array.from({ length: 100 }, (_, n) => ({ fields: { Название: `Строка ${i}-${n}`, Сумма: n } })) });
  const first = (await key.ok('rows.find', { base: 'Заказы сайта', sort: [{ field: '@no' }], limit: 200 })).items;
  const all = new Map<string, number>();
  const stay = new Set((await t.sql<{ id: string }[]>`select id from rows where base_id = ${base.id} and deleted_at is null`).map((r) => r.id));
  let last = 0;
  for (let page = 0; ; page++) {
    const { items } = await key.ok('rows.find', { base: 'Заказы сайта', sort: [{ field: '@no' }], filter: [{ field: '@no', op: 'gt', value: last }], limit: 50 });
    if (!items.length) break;
    for (const r of items) all.set(r.id, (all.get(r.id) ?? 0) + 1);
    last = items.at(-1).no;
    if (page > 3) continue;
    // Пока читают: удалили уже прочитанную строку, поменяли ещё не прочитанную, добавили новую.
    await key.ok('rows.remove', { rows: [first[page].id] });
    stay.delete(first[page].id);
    await key.ok('rows.update', { base: 'Заказы сайта', items: [{ row: first[150 + page].id, fields: { Сумма: 1000 } }] });
    stay.add(await add(`Новая ${page}`));
  }
  assert.deepEqual([...stay].filter((id) => !all.has(id)), [], 'ничего не пропущено');
  assert.ok([...all.values()].every((n) => n === 1), 'ничего не пришло дважды');
});

test('Idempotency-Key действует и там, где у операции свои транзакции', async () => {
  const doc = (name: string) => ({ doc: { version: 1, parts: { projects: { [`p_${name}`]: { name: `Проект ${name}` } } } } });
  const stamp = async (d: object) => (await key.ok('config.plan', d)).stamp;
  const one = { ...doc('a'), stamp: await stamp(doc('a')) };
  const count = async () => (await t.sql<{ n: number }[]>`select count(*)::int as n from config_history`)[0].n;
  const was = await count();
  const [x, y] = await Promise.all([1, 2].map(() => key.call('config.apply', one, { 'idempotency-key': 'k-1' })));
  assert.deepEqual([x.status, y.status].sort(), [200, y.status === 200 && x.status === 200 ? 200 : 409].sort(), JSON.stringify([x.body, y.body]));
  const again = await key.call('config.apply', one, { 'idempotency-key': 'k-1' });
  assert.deepEqual([again.status, again.headers['idempotency-replayed']], [200, 'true'], JSON.stringify(again.body));
  assert.equal(await count(), was + 1, 'применено один раз');
  assert.equal((await key.call('config.apply', { ...one, stamp: 'другой' }, { 'idempotency-key': 'k-1' })).status, 422);
  // Отказ ключ не занимает: исправили и прислали снова.
  const wrong = await key.call('config.apply', { ...doc('b'), stamp: 'устарел' }, { 'idempotency-key': 'k-2' });
  assert.equal(wrong.status, 409, JSON.stringify(wrong.body));
  assert.equal((await key.call('config.apply', { ...doc('b'), stamp: await stamp(doc('b')) }, { 'idempotency-key': 'k-2' })).status, 200);
  // Прошлый запрос оборвался на середине: второй раз сам не выполнится, а ответ говорит, что делать.
  await t.sql`update operation_replies set reply = null where key = 'k-1'`;
  const cut = await key.call('config.apply', one, { 'idempotency-key': 'k-1' });
  assert.equal(cut.status, 409);
  assert.match(cut.body.error.message, /Проверьте, сделано ли дело/);
});
