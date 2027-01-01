// Старт «Из другого сервиса»: пробное сообщение, разбор, повторы, подпись, журнал и кому что видно.
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { after, before, test } from 'node:test';
import type { HookEntry, HookEntryFull, HookPreview, HookView } from '@crm/shared/builder';
import type { FormField, HookStart, ProcessDef, Step } from '@crm/shared/process';
import { draft, makeBase, ok, publish, testApp, turn, type Client, type TestApp } from './bricks-kit.ts';
import { sealSecret } from '../src/core/security.ts';
import { forgetHookClean, hookTick } from '../src/modules/engine/hook/log.ts';
import { forgetLimits } from '../src/modules/engine/public.ts';
import { eraseDue } from '../src/modules/guard/erase.ts';

let t: TestApp;
before(async () => {
  t = await testApp();
  await t.sql`insert into secrets (name, value) values ('Ключ магазина', ${sealSecret('тайна')}), ('Слово', ${sealSecret('проверочное')})`;
});
after(() => t.close());

const end: Step[] = [{ id: 'fin', kind: 'end', label: 'Принято', outcome: 'ok' }];
const f = (id: string, name: string, type: string, more: object = {}): FormField => ({ id, name, type, ...more }) as FormField;
const hook = (o: Partial<HookStart> = {}): HookStart => ({ kind: 'webhook', ...o });
const path = async (id: string, renew = false): Promise<string> => {
  const { link } = await ok(renew ? t.admin.post(`/processes/${id}/link`) : t.admin.get(`/processes/${id}/link`));
  return new URL((link ?? (await ok(t.admin.post(`/processes/${id}/link`))).link).url).pathname;
};
const send = async (url: string, body: unknown, headers: Record<string, string> = {}, method: 'POST' | 'GET' | 'HEAD' = 'POST') => {
  forgetLimits();
  const r = await t.app.inject({ method, url, headers: { ...(method === 'POST' ? { 'content-type': 'application/json' } : {}), ...headers }, ...(method === 'POST' ? { payload: typeof body === 'string' ? body : JSON.stringify(body) } : {}) });
  return { status: r.statusCode, text: r.body, type: String(r.headers['content-type']), get body() { return r.json(); }, headers: r.headers };
};
const rows = async (id: string) => t.sql<{ id: string; no: number; title: string; data: Record<string, any> }[]>`select id, no, title, data from requests where process_id = ${id} order by no`;
const log = async (id: string, u: Client = t.admin): Promise<HookEntry[]> => (await ok(u.get(`/processes/${id}/hook/log`))).items;
const states = async (id: string) => (await log(id)).map((x) => x.state);
const order = (n: number | string, more: object = {}) => ({ id: `evt_${n}`, type: 'order.created', order: { number: n, total: 1099, currency: 'USD' }, customer: { first_name: 'Анна', last_name: 'Ли', phone: '+1 202 555 01 23' }, ...more });

test('простой вид работает как раньше: ключи по названиям, те же отказы, старый адрес', async () => {
  const id = await publish(t, { start: { kind: 'webhook' }, form: [f('name', 'Имя', 'text', { required: true }), f('sum', 'Сумма', 'money', { currency: 'USD' }), f('tags', 'Метки', 'multi', { options: [{ id: 'a', label: 'Срочно' }] }), f('note', 'Прочее', 'long')], title: '{{data.name}}', steps: end });
  const url = await path(id);
  assert.match(url, /^\/api\/hook\/[\w-]{43}$/);
  const r = await send(url, { ИМЯ: 'Анна', sum: 12.5, Метки: ['Срочно'], note: { a: 1 }, лишнее: 1 });
  assert.deepEqual([r.status, r.body], [200, { ok: true }]);
  const [one] = await rows(id);
  assert.deepEqual([one.title, one.data.sum, one.data.tags, one.data.note], ['Анна', 1250, ['a'], '{"a":1}']);
  // Повторы без настройки не считаются повторами: каждый запрос это заявка.
  assert.equal((await send(url, { name: 'Анна' })).status, 200);
  assert.equal((await rows(id)).length, 2);
  const bad = await send(url, { name: 'Б', sum: 'много' });
  assert.deepEqual([bad.status, Object.keys(bad.body.error.fields)], [400, ['sum']], 'в простом виде неверное значение это отказ, как и было');
  for (const x of ['[1]', '"x"', '', '{"name":', 'null']) assert.equal((await send(url, x)).status, 400, x);
  assert.equal((await rows(id)).length, 2);
  // Форма вместо JSON раньше не принималась вовсе, теперь это те же поля.
  assert.equal((await send(url, 'name=%D0%9D%D0%B8%D0%BD%D0%B0&sum=7', { 'content-type': 'application/x-www-form-urlencoded' })).status, 200);
  assert.equal((await rows(id))[2].data.sum, 700);
  for (const m of ['GET', 'HEAD'] as const) assert.equal((await send(url, '', {}, m)).status, 404, 'на проверку адреса без настройки не отвечаем');
  assert.equal((await send(`/api/hook/${'a'.repeat(43)}`, {})).status, 404);
  assert.equal((await send('/api/hook/коротко', {})).status, 404);
  const list = await log(id);
  assert.deepEqual(list.slice(0, 1).map((x) => [x.state, x.requests.length, x.kept]), [['taken', 1, true]]);
  assert.ok(list.some((x) => x.state === 'failed' && x.why!.includes('«Сумма»') && x.detail!.includes('нужна сумма')));
  await ok(t.admin.post(`/processes/${id}/archive`));
  await turn(t);
  assert.equal((await send(url, { name: 'x' })).status, 404);
});

test('пробное сообщение ловится до публикации, показывает пути и подсказывает, а проверку адреса CRM проходит сама', async () => {
  const p = await draft(t, { start: hook(), form: [f('phone', 'Телефон', 'phone'), f('name', 'Клиент', 'text')], title: 'Заказ', steps: end });
  const url = await path(p.id, true);
  assert.equal((await send(url, order(1))).status, 404, 'пока не ждём, адрес закрыт');
  const waits = await ok<HookView>(t.admin.post(`/processes/${p.id}/hook/wait`, { on: true }));
  assert.ok(Date.parse(waits.waits!) > Date.now() + 25 * 60_000);
  assert.equal((await t.admin.post(`/processes/${p.id}/hook/try`, {})).status, 409);

  // Сервис проверяет адрес, прежде чем сохранить его у себя.
  const asked = await send(`${url}?hub.mode=subscribe&hub.challenge=%3Cb%3E42&hub.verify_token=abc`, '', {}, 'GET');
  assert.deepEqual([asked.status, asked.text, asked.type, asked.headers['content-security-policy'], asked.headers['x-content-type-options']], [200, '<b>42', 'text/plain; charset=utf-8', "sandbox; default-src 'none'", 'nosniff']);
  assert.deepEqual((await ok<HookView>(t.admin.get(`/processes/${p.id}/hook`))).probe, { echo: 'hub.challenge', word: 'hub.verify_token' });

  const caught = await send(`${url}?from=shop&token=xyz`, order(1), { authorization: 'Bearer abc', 'x-shop-topic': 'orders/create', 'x-api-key': 'k' });
  assert.deepEqual(caught.body, { ok: true, result: 'sample' });
  assert.equal((await rows(p.id)).length, 0, 'пробное сообщение заявку не начинает');
  assert.equal((await send(url, order(2))).status, 404, 'поймали одно и закрылись');
  const v = await ok<HookView>(t.admin.get(`/processes/${p.id}/hook`));
  assert.equal(v.waits, null);
  const by = new Map(v.sample!.leaves.map((l) => [l.path, l]));
  assert.deepEqual([by.get('customer.phone')!.kind, by.get('customer.phone')!.text, by.get('order.number')!.text, by.get('@query.from')!.text, by.get('@headers.x-shop-topic')!.text], ['phone', '+1 202 555 01 23', '1', 'shop', 'orders/create']);
  assert.equal(/abc|xyz|"k"/i.test(JSON.stringify(v.sample)), false, 'ключей в примере нет');
  assert.deepEqual(v.sample!.hidden, ['authorization', 'x-api-key'], 'а имена заголовков подскажут проверку');
  // В базе сообщение лежит запечатанным.
  const [raw] = await t.sql<{ body: Buffer }[]>`select body from hook_samples where process_id = ${p.id}`;
  assert.equal(raw.body.includes('555'), false);

  const start = hook({ take: [{ field: 'phone', path: 'customer.phone' }, { field: 'name', path: 'customer.first_name' }, { field: 'name', path: 'customer.last_name' }], once: 'id' });
  const seen = await ok<HookPreview>(t.admin.post(`/processes/${p.id}/hook/try`, { start, form: [f('phone', 'Телефон', 'phone'), f('name', 'Клиент', 'text')] }));
  assert.deepEqual([seen.count, seen.why, seen.once, seen.fields.map((x) => x.text)], [1, null, 'evt_1', ['+12025550123', 'Анна Ли']]);
  assert.deepEqual((await ok<HookPreview>(t.admin.post(`/processes/${p.id}/hook/try`, { start: { ...start, accept: [{ path: 'type', op: 'eq', value: 'refund' }] } }))).count, 0);

  // Пример можно вставить: телом, формой или целым запросом с заголовками.
  const paste = (text: string) => t.admin.put(`/processes/${p.id}/hook/sample`, { text });
  assert.deepEqual((await ok<HookView>(paste('a[b]=1&c=2'))).sample!.leaves.map((l) => l.path), ['a.b', 'c']);
  assert.deepEqual((await ok<HookView>(paste('POST /hook HTTP/1.1\nX-Topic: paid\nAuthorization: Bearer q\n\n{"sum": 5}'))).sample!.leaves.map((l) => l.path), ['sum', '@headers.x-topic']);
  for (const x of ['', 'просто текст', '{"a":']) assert.equal((await paste(x)).status, 400, x);
  assert.equal((await t.admin.put(`/processes/${p.id}/hook/sample`, { from: 10 ** 9 })).status, 404);
  await ok(t.admin.del(`/processes/${p.id}/hook/sample`));
  assert.equal((await ok<HookView>(t.admin.get(`/processes/${p.id}/hook`))).sample, null);
  // Срок ожидания вышел: адрес снова закрыт.
  await ok(t.admin.post(`/processes/${p.id}/hook/wait`, {}));
  await t.sql`update hook_samples set waits_until = now() - interval '1 second' where process_id = ${p.id}`;
  assert.equal((await send(url, order(3))).status, 404);
});

test('сообщение раскладывается по полям, повтор и два одинаковых сразу дают одну заявку', async () => {
  const form = [f('no', 'Номер', 'text', { required: true }), f('name', 'Клиент', 'text'), f('phone', 'Телефон', 'phone'), f('sum', 'Сумма', 'money', { currencyField: 'cur' }), f('cur', 'Валюта', 'currency'), f('site', 'Сайт', 'url')];
  const take = [{ field: 'no', path: 'order.number' }, { field: 'name', path: 'customer.first_name' }, { field: 'name', path: 'customer.last_name' }, { field: 'phone', path: 'customer.phone' }, { field: 'sum', path: 'order.total', as: 'minor' as const }, { field: 'cur', path: 'order.currency' }, { field: 'site', path: 'site' }];
  const id = await publish(t, { start: hook({ take, once: 'id', accept: [{ path: 'type', op: 'in', value: 'order.created, order.paid' }] }), form, title: 'Заказ {{data.no}}', steps: end });
  const url = await path(id);
  assert.deepEqual((await send(url, order(7))).body, { ok: true });
  const [one] = await rows(id);
  assert.deepEqual([one.title, one.data.name, one.data.phone, one.data.sum, one.data.cur, one.data.site ?? null], ['Заказ 7', 'Анна Ли', '+12025550123', 1099, 'USD', null]);
  assert.deepEqual((await send(url, order(7))).body, { ok: true, result: 'repeat' });
  // Тело другое, номер тот же: это тот же заказ.
  assert.deepEqual((await send(url, order(7, { attempt: 2 }))).body, { ok: true, result: 'repeat' });
  const both = await Promise.all(Array.from({ length: 6 }, () => send(url, order(8))));
  assert.deepEqual([both.every((x) => x.status === 200), both.filter((x) => !x.body.result).length, (await rows(id)).length], [true, 1, 2]);
  assert.deepEqual((await log(id)).filter((x) => x.state === 'repeat')[0].requests.map((x) => x.no), [(await rows(id))[1].no], 'у повтора видно, какая заявка уже есть');

  assert.deepEqual((await send(url, order(9, { type: 'order.deleted' }))).body, { ok: true, result: 'skipped' });
  const skipped = (await log(id))[0];
  assert.deepEqual([skipped.state, skipped.why, skipped.detail], ['skipped', 'Не подошло под условие: type', 'Пришло type = order.deleted']);
  const { type: _gone, ...bare } = order(9);
  await send(url, bare);
  assert.equal((await log(id))[0].detail, 'Такого значения в сообщении нет');

  // Необязательное поле с мусором остаётся пустым, заявка не теряется, причина есть в истории.
  assert.equal((await send(url, { ...order(10), customer: { phone: 'не указан' }, order: { number: 10, total: 5, currency: 'XXX' } })).status, 200);
  const odd = (await rows(id)).at(-1)!;
  assert.deepEqual([odd.data.phone, odd.data.sum, odd.data.cur, odd.data.name].map((x) => x ?? null), [null, null, null, null]);
  const notes = (await t.sql<{ text: string }[]>`select text from request_log where request_id = ${odd.id} and kind = 'note'`).map((x) => x.text).join('\n');
  assert.match(notes, /Из сообщения не взято «Телефон»: похоже, это не телефон/);
  assert.match(notes, /«Сумма»: валюту этой суммы прочитать не удалось/);
  // Номера нет: защита не сработала, но сообщение не потеряно.
  assert.equal((await send(url, { type: 'order.paid', order: { number: 11 } })).status, 200);
  assert.equal((await rows(id)).length, 4);
});

test('обязательного поля нет: сервис узнаёт об отказе, запись в журнале одна, повтор после исправления', async () => {
  const lead = await t.user({ roles: ['lead'] });
  const id = await publish(t, { start: hook({ take: [{ field: 'no', path: 'order.nomer' }], once: 'id' }), form: [f('no', 'Номер', 'text', { required: true })], title: '{{data.no}}', steps: end });
  const url = await path(id);
  const before = (await t.sql`select 1 from notifications where user_id = ${t.admin.id} and link = ${`/processes/${id}`}`).length;
  for (let i = 0; i < 3; i++) assert.equal((await send(url, order(20))).status, 400);
  assert.equal((await send(url, order(21))).status, 400);
  const list = await log(id);
  assert.deepEqual(list.map((x) => [x.state, x.times, x.kept]), [['failed', 1, true], ['failed', 3, true]]);
  assert.match(list[0].why!, /Не подошли поля: «Номер»/);
  assert.equal((await t.sql`select 1 from notifications where user_id = ${t.admin.id} and link = ${`/processes/${id}`}`).length, before + 1, 'предупреждение одно на день');
  assert.equal((await ok<HookView>(t.admin.get(`/processes/${id}/hook`))).failed, 4);
  assert.equal((await t.admin.post(`/processes/${id}/hook/log/${list[0].id}/again`, {})).status, 422, 'настройка та же');

  // Из неудачного сообщения делают пример, поправляют путь и повторяют.
  await ok(t.admin.put(`/processes/${id}/hook/sample`, { from: list[1].id }));
  const full = await ok(t.admin.get(`/processes/${id}`));
  await ok(t.admin.put(`/processes/${id}/draft`, { rev: full.rev, def: { ...full.def, start: hook({ take: [{ field: 'no', path: 'order.number' }], once: 'id' }) } }));
  await ok(t.admin.post(`/processes/${id}/publish`, { rev: full.rev + 1 }));
  await turn(t);
  assert.equal((await ok(t.admin.post(`/processes/${id}/hook/log/${list[1].id}/again`, {}))).state, 'taken');
  assert.deepEqual((await rows(id)).map((x) => x.title), ['20']);
  // Сервис прислал отвергнутое сам: прежняя запись становится принятой, а не остаётся ошибкой навсегда.
  assert.deepEqual((await send(url, order(21))).body, { ok: true });
  assert.deepEqual((await log(id)).map((x) => [x.state, x.times]), [['taken', 2], ['taken', 3]]);
  assert.deepEqual((await send(url, order(20))).body, { ok: true, result: 'repeat' });
  const again = (force: boolean) => t.admin.post(`/processes/${id}/hook/log/${list[1].id}/again`, { force });
  assert.equal((await again(false)).status, 409);
  assert.equal((await ok(again(true))).requests.length, 1);
  assert.equal((await rows(id)).length, 3);
  assert.equal((await log(id)).at(-1)!.requests.length, 2, 'запись помнит обе заявки');
  for (const [m, u] of [['get', `/processes/${id}/hook`], ['get', `/processes/${id}/hook/log`], ['get', `/processes/${id}/hook/log/${list[1].id}`], ['post', `/processes/${id}/hook/wait`], ['post', `/processes/${id}/hook/log/${list[1].id}/again`], ['put', `/processes/${id}/hook/sample`], ['del', `/processes/${id}/hook/sample`], ['post', `/processes/${id}/hook/try`]] as const) assert.equal((await lead[m](u, m === 'get' ? undefined : { text: '{}' })).status, 403, u);
});

test('связь с базой оборвалась посреди записи: вторая попытка не заводит вторую заявку', async () => {
  const id = await publish(t, { start: hook({ take: [{ field: 'no', path: 'order.number' }], once: 'id' }), form: [f('no', 'Номер', 'text')], title: '{{data.no}}', steps: end });
  const url = await path(id);
  await t.sql`create table hook_break (n int)`;
  await t.sql`create sequence hook_break_n`;
  await t.sql.unsafe(`create function hook_break() returns trigger language plpgsql as $$ begin if nextval('hook_break_n') = 1 then raise exception 'обрыв' using errcode = '40001'; elsif currval('hook_break_n') = 3 then raise exception 'сбой' using errcode = 'XX000'; end if; return new; end $$`);
  await t.sql`create trigger hook_break before insert on hook_log for each row when (new.state = 'taken') execute function hook_break()`;
  assert.equal((await send(url, order(30))).status, 200, 'столкновение повторяется само');
  assert.equal((await rows(id)).length, 1);
  assert.equal((await send(url, order(31))).status, 500, 'настоящий сбой: сервис пришлёт ещё раз');
  assert.equal((await rows(id)).length, 1, 'ни заявки, ни номера от неудачной попытки не осталось');
  assert.match((await log(id))[0].why!, /Сбой на сервере/);
  await t.sql`drop trigger hook_break on hook_log`;
  assert.deepEqual((await send(url, order(31))).body, { ok: true });
  assert.deepEqual([(await rows(id)).length, (await states(id))[0]], [2, 'taken']);
});

test('по заявке на элемент списка и строки базы: прежний клиент узнаётся по телефону', async () => {
  const each = await publish(t, { start: hook({ each: 'items', take: [{ field: 'what', path: 'items.*.name' }, { field: 'no', path: 'number' }], accept: [{ path: 'items.*.kind', op: 'ne', value: 'delivery' }], once: 'number' }), form: [f('what', 'Что', 'text'), f('no', 'Заказ', 'text')], title: '{{data.what}}', steps: end });
  const url = await path(each);
  const body = { number: 5, items: [{ name: 'Стол' }, { name: 'Доставка', kind: 'delivery' }, { name: 'Стул' }] };
  assert.equal((await send(url, body)).status, 200);
  assert.deepEqual((await rows(each)).map((x) => [x.title, x.data.no]), [['Стол', '5'], ['Стул', '5']]);
  assert.equal((await send(url, body)).body.result, 'repeat');
  assert.deepEqual([(await send(url, { number: 6 })).body.result, (await log(each))[0].why], ['skipped', 'В сообщении нет списка «items» или он пустой']);
  assert.equal((await send(url, { number: 7, items: Array.from({ length: 101 }, (_, i) => ({ name: `n${i}` })) })).status, 400);

  const clients = await makeBase(t, { Имя: { type: 'text' }, Телефон: { type: 'phone' } });
  const goods = await makeBase(t, { Товар: { type: 'text' }, Цена: { type: 'money', currency: 'USD' }, Штук: { type: 'number' } });
  const old = await clients.add({ Имя: 'Анна', Телефон: '+1 (202) 555-01-23' });
  const id = await publish(t, {
    form: [f('client', 'Клиент', 'link', { linkBaseId: clients.id }), f('goods', 'Товары', 'link', { linkBaseId: goods.id })], title: 'Заказ', steps: end,
    start: hook({ once: 'id', take: [
      { field: 'client', path: 'customer', rows: { set: [{ field: clients.f.Имя, path: 'customer.*.name' }, { field: clients.f.Телефон, path: 'customer.*.phone' }], key: clients.f.Телефон } },
      { field: 'goods', path: 'items', rows: { set: [{ field: goods.f.Товар, path: 'items.*.name' }, { field: goods.f.Цена, path: 'items.*.price' }, { field: goods.f.Штук, path: 'items.*.qty' }] } },
    ] }),
  });
  const to = await path(id);
  assert.equal((await send(to, { id: 1, customer: { name: 'Анна Ли', phone: '12025550123' }, items: [{ name: 'Стол', price: '120.50', qty: 1 }, { name: 'Стул', price: 30, qty: 'много' }] })).status, 200);
  const [one] = await rows(id);
  assert.deepEqual(one.data.client, [old], 'прежний клиент найден, хотя номер записан иначе');
  assert.equal(one.data.goods.length, 2);
  const made = await Promise.all(one.data.goods.map((x: string) => goods.row(x)));
  assert.deepEqual(made.map((x) => [x.Товар, x.Цена, x.Штук ?? null]), [['Стол', 12_050, 1], ['Стул', 3000, null]]);
  assert.match((await t.sql<{ text: string }[]>`select text from request_log where request_id = ${one.id} and kind = 'note'`)[0].text, /«Товары: Штук»: нужно число/);
  // Два заказа нового клиента в один миг заводят его один раз.
  await Promise.all([2, 3].map((n) => send(to, { id: n, customer: { name: 'Борис', phone: '+44 20 7946 0958' }, items: [] })));
  assert.equal((await t.sql`select 1 from rows where base_id = ${clients.id} and deleted_at is null`).length, 2);
  // Заявка не началась: строк от неё тоже нет.
  const strict = await publish(t, { form: [f('goods', 'Товары', 'link', { linkBaseId: goods.id }), f('no', 'Номер', 'text', { required: true })], title: 'x', steps: end, start: hook({ take: [{ field: 'goods', path: 'items', rows: { set: [{ field: goods.f.Товар, path: 'items.*.name' }] } }, { field: 'no', path: 'no' }] }) });
  const count = async () => (await t.sql`select 1 from rows where base_id = ${goods.id}`).length;
  const was = await count();
  assert.equal((await send(await path(strict), { items: [{ name: 'Лишний' }] })).status, 400);
  assert.equal(await count(), was);
});

test('подпись и секретное слово: чужое не принимается и не хранится, сервис с верной подписью проходит', async () => {
  const id = await publish(t, { start: hook({ take: [{ field: 'no', path: 'order.number' }], sign: { way: 'hmac', secret: 'Ключ магазина', header: 'X-Shop-Hmac', algo: 'sha256' } }), form: [f('no', 'Номер', 'text')], title: '{{data.no}}', steps: end });
  const url = await path(id);
  const text = JSON.stringify(order(1));
  const good = { 'x-shop-hmac': createHmac('sha256', 'тайна').update(text).digest('base64') };
  assert.equal((await send(url, text, good)).status, 200);
  for (const h of [{} as Record<string, string>, { 'x-shop-hmac': 'мимо'.replace(/./g, 'a') }, { 'x-shop-hmac': createHmac('sha256', 'другая').update(text).digest('hex') }]) assert.equal((await send(url, text, h)).status, 401);
  assert.equal((await send(url, `${text} `, good)).status, 401, 'подписано другое тело');
  assert.equal((await rows(id)).length, 1);
  const list = await log(id);
  assert.deepEqual(list.map((x) => [x.state, x.times, x.kept]).sort(), [['refused', 1, false], ['refused', 3, false], ['taken', 1, true]]);
  const refused = list.find((x) => x.times === 3)!;
  assert.equal((await t.admin.post(`/processes/${id}/hook/log/${refused.id}/again`, { force: true })).status, 409);
  assert.equal(JSON.stringify(list).includes('тайна'), false);
  // Секрет удалили: лучше отказать, чем принимать всё подряд.
  await t.sql`update secrets set name = 'Ключ магазина 2' where name = 'Ключ магазина'`;
  assert.equal((await send(url, text, good)).status, 401);
  assert.match((await log(id))[0].why!, /секрета «Ключ магазина» нет в настройках/);
  await t.sql`update secrets set name = 'Ключ магазина' where name = 'Ключ магазина 2'`;

  const word = await publish(t, { start: hook({ take: [{ field: 'no', path: 'n' }, { field: 'all', path: '@body' }], sign: { way: 'word', secret: 'Слово', in: 'body', name: 'secret' }, check: { echo: 'hub.challenge', word: { name: 'hub.verify_token', secret: 'Слово' } } }), form: [f('no', 'Номер', 'text'), f('all', 'Всё', 'long')], title: '{{data.no}}', steps: end });
  const to = await path(word);
  assert.deepEqual([(await send(to, { n: 1, secret: 'проверочное' })).status, (await send(to, { n: 2, secret: 'нет' })).status, (await send(to, { n: 3 })).status], [200, 401, 401]);
  assert.equal((await rows(word))[0].data.all, '{"n":1}', 'секретное слово в заявку не попадает');
  const check = (q: string) => send(`${to}?${q}`, '', {}, 'GET');
  assert.deepEqual([await check('hub.challenge=77&hub.verify_token=%D0%BF%D1%80%D0%BE%D0%B2%D0%B5%D1%80%D0%BE%D1%87%D0%BD%D0%BE%D0%B5'), await check('hub.challenge=77&hub.verify_token=no'), await check('hub.challenge=77')].map((x) => [x.status, x.status === 200 ? x.text : '']), [[200, '77'], [403, ''], [403, '']]);
  const plain = await publish(t, { start: hook({ check: { echo: null } }), form: [f('n', 'Номер', 'text')], title: 'x', steps: end });
  assert.deepEqual([(await send(await path(plain), '', {}, 'HEAD')).status, (await send(await path(plain), '', {}, 'GET')).text], [200, 'ok']);
  const slack = await publish(t, { start: hook({ check: { echo: 'challenge' } }), form: [f('n', 'Номер', 'text')], title: 'x', steps: end });
  const said = await send(await path(slack), { type: 'url_verification', challenge: 'abc', token: 'x' });
  assert.deepEqual([said.status, said.text, (await rows(slack)).length], [200, 'abc', 0]);
});

test('кому что видно: без права на все заявки и у закрытых полей значений нет', async () => {
  const masked = { see: { who: [{ who: 'role:никто', show: 'full' }], rest: 'none' } };
  const admin = (await t.sql<{ id: string }[]>`select id from roles where is_admin limit 1`)[0].id;
  masked.see.who[0].who = `role:${admin}`;
  const form = [f('name', 'Имя', 'text'), f('pass', 'Паспорт', 'text', masked), f('pin', 'Код', 'secret'), f('card', 'Карта', 'text', { mask: 4 })];
  const take = [{ field: 'name', path: 'name' }, { field: 'pass', path: 'docs.0.passport' }, { field: 'pin', path: 'entry' }, { field: 'card', path: 'card' }];
  const id = await publish(t, { start: hook({ take }), form, title: 'Гость', steps: end });
  const url = await path(id);
  const body = { name: 'Анна', docs: [{ passport: 'AB1234567' }], entry: '9876', card: '4111222233334444', password: 'qwerty' };
  assert.equal((await send(url, body)).status, 200);
  const [e] = await log(id);
  const mine = await ok(t.admin.get(`/processes/${id}/hook/log/${e.id}`));
  const text = (x: any) => Object.fromEntries(x.leaves.map((l: any) => [l.path, l.shut ? '•••' : l.text]));
  assert.deepEqual([text(mine).name, text(mine)['docs.*.passport'], text(mine).entry, text(mine).card, text(mine).password], ['Анна', 'AB1234567', '•••', '•••', '•••'], 'секрет, маска и пароль закрыты и от администратора: их открывают в самой заявке');

  // Человек меняет процесс, но заявки ему не открыты.
  const [{ kind_id }] = await t.sql<{ kind_id: string }[]>`select kind_id from processes where id = ${id}`;
  const role = (await ok(t.admin.post('/roles', { name: 'Настройщик', color: 'blue', copyOf: null }))).id;
  await t.sql`insert into grants (role_id, object, object_id, rights) values (${role}, 'process', ${id}, ${t.sql.json({ start: false, watch: 'none', edit: true })}) on conflict (role_id, object, object_id) do update set rights = excluded.rights`;
  const builder = await t.user({ roles: ['junior'] });
  await t.sql`insert into user_roles (user_id, role_id) values (${builder.id}, ${role})`;
  assert.ok(kind_id);
  const blind = await ok(builder.get(`/processes/${id}/hook/log/${e.id}`));
  assert.equal(blind.open, false);
  assert.ok(blind.leaves.every((l: any) => l.shut && l.text === ''));
  assert.equal(/Анна|AB123|4111/.test(JSON.stringify([blind, await ok(builder.get(`/processes/${id}/hook/log`))])), false);
  // Пример из журнала прав не добавляет, даже если поле в черновике отвязать.
  await ok(builder.put(`/processes/${id}/hook/sample`, { from: e.id }));
  const view = await ok<HookView>(builder.get(`/processes/${id}/hook`));
  assert.deepEqual([view.sample!.open, /Анна|AB123/.test(JSON.stringify(view))], [false, false]);
  const tried = await ok<HookPreview>(builder.post(`/processes/${id}/hook/try`, { start: hook({ take: [{ field: 'name', path: 'docs.0.passport' }] }), form }));
  assert.deepEqual([tried.fields[0].text, tried.fields[0].shut], ['•••', true]);
  // Видит все заявки, но не это поле.
  await t.sql`update grants set rights = ${t.sql.json({ start: false, watch: 'all', edit: true })} where role_id = ${role} and object = 'process'`;
  const partly = text(await ok(builder.get(`/processes/${id}/hook/log/${e.id}`)));
  assert.deepEqual([partly.name, partly['docs.*.passport'], partly.card], ['Анна', '•••', '•••']);
  const leak = await ok<HookPreview>(builder.post(`/processes/${id}/hook/try`, { start: hook({ take: [{ field: 'name', path: 'docs.*.passport' }, { field: 'name', path: 'name' }] }), form: [f('name', 'Имя', 'text')] }));
  assert.equal(JSON.stringify(leak).includes('AB123'), false, 'закрытое не открывается через другое поле');
  // Свой пример человек видит целиком.
  assert.equal((await ok<HookView>(builder.put(`/processes/${id}/hook/sample`, { text: '{"name":"Проба"}' }))).sample!.leaves[0].text, 'Проба');
  // Тому, кто процесс не меняет, настройка приёма не видна вовсе.
  await t.sql`update grants set rights = ${t.sql.json({ start: false, watch: 'all', edit: false })} where role_id = ${role} and object = 'process'`;
  assert.deepEqual((await ok(builder.get(`/processes/${id}`))).def.start, { kind: 'webhook' });
});

test('срок хранения: стёртое поле уходит и из журнала, старые записи убираются', async () => {
  const later = { see: { who: [], rest: 'full', later: { do: 'erase', days: 0 } } };
  const id = await publish(t, { start: hook({ take: [{ field: 'doc', path: 'doc' }] }), form: [f('doc', 'Документ', 'text', later)], title: 'Гость', steps: end });
  assert.equal((await send(await path(id), { doc: 'AB7654321' })).status, 200);
  assert.equal((await log(id))[0].kept, true);
  await eraseDue(t.sql);
  assert.deepEqual([(await rows(id))[0].data.doc ?? null, (await log(id))[0].kept], [null, false]);
  await t.sql`update hook_log set at = now() - interval '400 days' where process_id = ${id}`;
  await t.sql`insert into hook_samples (process_id, at) values (${id}, now() - interval '400 days') on conflict (process_id) do update set at = excluded.at`;
  forgetHookClean();
  await hookTick(t.sql);
  assert.deepEqual([(await log(id)).length, (await t.sql`select 1 from hook_samples where process_id = ${id}`).length], [0, 0]);
  // Слишком большое принимается, но в журнале остаётся без содержимого.
  const big = await publish(t, { start: hook({ take: [{ field: 'n', path: 'n' }] }), form: [f('n', 'Номер', 'text')], title: '{{data.n}}', steps: end });
  assert.equal((await send(await path(big), { n: 1, junk: 'я'.repeat(200_000) })).status, 200);
  assert.equal((await log(big))[0].kept, false);
  assert.equal((await send(await path(big), JSON.stringify({ n: 'x'.repeat(4_300_000) }))).status, 413);
});

test('публикация проверяет настройку и права автора', async () => {
  const base = await makeBase(t, { Товар: { type: 'text' }, Файл: { type: 'file' } });
  const say = async (start: HookStart, form: FormField[] = [f('a', 'Имя', 'text')]) => (await draft(t, { start, form, title: 'x', steps: end } as Partial<ProcessDef>)).issues();
  assert.match(await say(hook({ take: [{ field: 'zzz', path: 'x' }] })), /«x» некуда положить/);
  assert.match(await say(hook({ take: [{ field: 'u', path: 'x' }] }), [f('u', 'Менеджер', 'user')]), /«Менеджер» нельзя заполнить из сообщения/);
  assert.match(await say(hook({ take: [{ field: 'l', path: 'x' }] }), [f('l', 'Товары', 'link', { linkBaseId: base.id })]), /«Товары»: выберите, что записать/);
  assert.match(await say(hook({ take: [{ field: 'l', path: 'x', rows: { set: [{ field: base.f.Файл, path: 'x.*.f' }] } }] }), [f('l', 'Товары', 'link', { linkBaseId: base.id })]), /нельзя взять из сообщения/);
  assert.match(await say(hook({ accept: [{ path: 'type', op: 'eq' }] })), /Не дописано, какие сообщения брать/);
  assert.match(await say(hook({ sign: { way: 'standard', secret: 'Нет такого' } })), /Секрета «Нет такого» нет/);
  assert.match(await say(hook({ sign: { way: 'hmac', secret: 'Слово', header: '', algo: 'sha256' } })), /в каком заголовке/);
  assert.match(await say(hook({ sign: { way: 'hmac', secret: 'Слово', header: 'x', algo: 'sha256', over: 'v0:{time}' } })), /\{body\}/);
  assert.match(await say(hook({ check: { echo: 'c', word: { name: '', secret: '' } } })), /Не указано слово/);
  assert.equal(await say(hook({ take: [{ field: 'a', path: 'x' }], sign: { way: 'word', secret: 'Слово', in: 'header', name: 'X-Word' } })), '');

  // Секреты и строки чужой базы настраивает тот, у кого есть на них право.
  const maker = await t.user({ roles: ['junior'] });
  const role = (await ok(t.admin.post('/roles', { name: 'Сборщик', color: 'blue', copyOf: null }))).id;
  await t.sql`insert into user_roles (user_id, role_id) values (${maker.id}, ${role})`;
  await t.sql`insert into grants (role_id, object, object_id, rights) values (${role}, 'cap', 'processes', 'true') on conflict do nothing`;
  const kindId = (await t.sql<{ id: string }[]>`select id from process_kinds order by position limit 1`)[0].id;
  const made = await maker.post('/processes', { kindId, name: 'Чужими руками', def: { start: hook({ take: [{ field: 'l', path: 'x', rows: { set: [{ field: base.f.Товар, path: 'x.*.n' }] } }], sign: { way: 'standard', secret: 'Слово' } }), form: [f('l', 'Товары', 'link', { linkBaseId: base.id })], title: 'x', steps: end, teams: null } });
  assert.equal(made.status, 200, JSON.stringify(made.body));
  const no = (await maker.post(`/processes/${made.body.id}/publish`, { rev: 1 })).body.error.fields.start;
  assert.match(no, /Нужно право добавлять строки/);
  assert.match(no, /секреты для других сервисов настраивает/);
});

test('испорченное сообщение: текст и место ошибки в журнале, повторить нельзя, пустая заявка не начинается', async () => {
  const form = [f('no', 'Номер', 'text'), f('name', 'Клиент', 'text')];
  const id = await publish(t, { start: hook({ take: [{ field: 'no', path: 'order.number' }, { field: 'name', path: 'name' }] }), form, title: 'Заказ {{data.no}}', steps: end });
  const url = await path(id);
  const r = await send(url, '{\n  "order": {"number": 7},\n  "name" "Анна", "token": "секрет-1"\n}');
  assert.equal(r.status, 400);
  const [one] = await log(id);
  assert.equal(one.state, 'failed');
  assert.match(one.why!, /строка 3, знак 10/);
  const full = await ok<HookEntryFull>(t.admin.get(`/processes/${id}/hook/log/${one.id}`));
  assert.ok(full.spoiled && full.raw!.includes('"number": 7') && !full.raw!.includes('секрет-1'), full.raw!);
  const again = await t.admin.post(`/processes/${id}/hook/log/${one.id}/again`);
  assert.equal(again.status, 409);
  assert.match(again.body.error.message, /ошибкой в самом тексте/);
  assert.equal((await t.admin.put(`/processes/${id}/hook/sample`, { from: one.id })).status, 409, 'и примером оно не станет');
  const [same] = await log(id);
  assert.deepEqual([same.state, same.why, same.times], [one.state, one.why, one.times], 'причина в журнале прежняя');
  assert.equal((await rows(id)).length, 0);
  // Пустое: в журнале так и сказано.
  assert.equal((await send(url, '')).status, 400);
  assert.match((await log(id))[0].why!, /Сообщение пришло пустым/);
  // Пример вставляют руками: ошибка стоит у самого поля и называет строку.
  const paste = await t.admin.put(`/processes/${id}/hook/sample`, { text: '{"a":1,\n "b" 2}' });
  assert.equal(paste.status, 400);
  assert.match(paste.body.error.fields.text, /строка 2, знак 6/);
});

test('взято не всё: в журнале это видно сразу и отбирается отдельно', async () => {
  const form = [f('no', 'Номер', 'text'), f('phone', 'Телефон', 'phone')];
  const id = await publish(t, { start: hook({ take: [{ field: 'no', path: 'no' }, { field: 'phone', path: 'phone' }] }), form, title: 'Заказ {{data.no}}', steps: end });
  const url = await path(id);
  assert.equal((await send(url, { no: '1', phone: '+1 202 555 01 23' })).status, 200);
  assert.equal((await send(url, { no: '2', phone: 'не указан' })).status, 200);
  const [two, one] = await log(id);
  assert.deepEqual([two.state, two.partly, one.state, one.partly], ['taken', true, 'taken', false]);
  assert.match(two.why!, /Взято не всё: «?Телефон»?/);
  assert.deepEqual((await ok<{ items: HookEntry[] }>(t.admin.get(`/processes/${id}/hook/log?state=partly`))).items.map((x) => x.id), [two.id]);
});
