// Пробная копия целиком: наружу ничего не уходит, рабочая система не меняется и не зависит от того, жива ли копия.
import assert from 'node:assert/strict';
import net from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { after, before, test } from 'node:test';
import type { ExitView } from '@crm/shared/sandbox';
import { agent } from './agent-kit.ts';
import { ok, publish } from './bricks-kit.ts';
import { ai, letter, tool } from './connections-kit.ts';
import { copyApp, type CopyApp, type Tab } from './sandbox-kit.ts';
import { SMS_PRESETS } from '@crm/shared/signin';
import { config } from '../src/config.ts';
import { sealSecret } from '../src/core/security.ts';
import type { Sql } from '../src/db.ts';
import { network } from '../src/modules/engine/http.ts';

let t: CopyApp;
let a: Tab;
let process: string;
let simple: string;
let hits = 0;
const world = net.createServer((s) => {
  hits++;
  s.destroy();
});
let url = '';

/** Отпечаток каждой таблицы. Сеансы не в счёт: рабочая система помнит, когда человек был здесь последний раз. */
async function prints(sql: Sql): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const { name } of await sql<{ name: string }[]>`select table_name as name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' and table_name <> 'sessions' order by 1`) {
    out[name] = (await sql<{ h: string }[]>`select count(*) || ':' || coalesce(md5(string_agg(md5(x::text), '' order by md5(x::text))), '') as h from ${sql(name)} x`)[0].h;
  }
  return out;
}
const sent = async (): Promise<ExitView[]> => (await ok(a.get('/copy/sent'))).items;
async function wait<T>(what: string, look: () => Promise<T | null | undefined | false>): Promise<T> {
  for (let i = 0; i < 100; i++) {
    const x = await look();
    if (x) return x;
    await sleep(150);
  }
  assert.fail(`Не дождались: ${what}`);
}
const request = async (id: string) => ok(a.get(`/requests/${id}`));
const start = async (p: string, data: object = {}) => (await ok(a.post(`/processes/${p}/start`, { data }))).requestId as string;

before(async () => {
  await new Promise<void>((done) => world.listen(0, '127.0.0.1', done));
  url = `http://127.0.0.1:${(world.address() as net.AddressInfo).port}`;
  config.innerHosts.push(url.slice('http://'.length));
  t = await copyApp();
  a = t.tab(t.admin.cookie);
  // Всё, чем система умеет выйти наружу, настроено на один местный адрес: если копия туда постучится, мы услышим.
  await t.sql`insert into secrets (name, value) values ('ключ', ${sealSecret('настоящий-ключ-7781')})`;
  const [c] = await t.sql<{ id: string }[]>`insert into connections (name, url, auth, secret, status) values ('Календарь', ${`${url}/mcp`}, 'key', ${sealSecret('настоящий-ключ-7782')}, 'ok') returning id`;
  await t.sql`insert into connection_tools (connection_id, name, title, input, allowed, seen_at, agreed) values (${c.id}, 'book', 'Записать', ${JSON.stringify({ type: 'object', properties: { day: { type: 'string', description: 'День' } }, required: ['day'] })}, true, now(), '{"changes":true,"destroys":false}')`;
  await t.sql`insert into ai_settings (enabled, provider, url, model, key) values (true, 'other', ${`${url}/v1`}, 'm', ${sealSecret('настоящий-ключ-7783')}) on conflict (one) do update set enabled = true, provider = 'other', url = excluded.url, model = 'm', key = excluded.key`;
  const [port] = url.split(':').slice(-1);
  const [box] = await t.sql<{ id: string }[]>`insert into mailboxes (name, address, sender, login, secret, smtp, status) values ('Общий', 'shop@example.com', 'Магазин', 'shop', ${sealSecret('настоящий-ключ-7784')}, ${t.sql.json({ host: '127.0.0.1', port: Number(port), tls: 'none' })}, 'ok') returning id`;
  await t.sql`insert into settings (key, value) values ('mail', ${t.sql.json({ systemBoxId: box.id, details: false })}) on conflict (key) do update set value = excluded.value`;
  const { isInternal } = network;
  network.isInternal = () => false;
  await ok(t.admin.post('/webhooks', { name: 'Склад', url: `${url}/hook`, events: ['request.started'], bases: null, processes: null, details: true, fields: [], personal: false }));
  network.isInternal = isInternal;
  process = await publish(t, {
    form: letter,
    steps: [
      { id: 'rate', kind: 'http', method: 'POST', url: `${url}/rate`, headers: [{ name: 'Authorization', value: 'Bearer {{secret}}' }], body: '{"text":"{{data.letter}}"}', secret: 'ключ', save: [{ path: 'data.rate', field: { id: 'rate', name: 'Курс', type: 'number' } }], onError: 'stop' },
      tool({ id: 'book', connectionId: c.id, tool: 'book', inputs: [{ path: 'day', text: 'завтра' }], save: [{ path: 'no', field: { id: 'no', name: 'Номер записи', type: 'text' } }] }),
      ai({ id: 'think', fill: [{ id: 'topic', name: 'Тема', type: 'text' }] }),
      { id: 'mail', kind: 'mail', mailboxId: null, to: { value: 'client@example.com' }, subject: 'Готово', text: 'Ваш номер {{data.no}}', files: [] },
      { id: 'ask', kind: 'message', text: 'Всё верно?', files: [], wait: true, reply: { id: 'said', name: 'Ответ', type: 'text' }, due: null },
    ],
  });
  simple = await publish(t, { steps: [{ id: 'pause', kind: 'wait', mode: 'time', due: { n: 3, unit: 'day' }, until: null, filter: { match: 'all', items: [] } } as never] });
  const s = await t.make(a);
  assert.deepEqual([s.status, s.error, s.notes], ['ready', null, []]);
});
after(async () => {
  await t.close();
  world.close();
});

test('все виды исходящего проходят до конца, и ни одно соединение не открыто', async () => {
  const before = await prints(t.sql);
  const were = hits;
  await a.enter();
  const id = await start(process, { letter: 'Привет' });
  await wait('сообщение клиенту', async () => (await sent()).some((x) => x.kind === 'message' && x.body === 'Всё верно?'));
  // Ответ за клиента, которого в копии нет.
  const mine = (await sent()).find((x) => x.body === 'Всё верно?')!;
  assert.equal(mine.replies, true);
  await ok(a.post(`/copy/sent/${mine.id}/reply`, { text: 'Да, всё так' }));
  await wait('заявка закончилась', async () => (await request(id)).status === 'done');
  const { data } = await request(id);
  assert.deepEqual([data.rate, data.no, data.topic, data.said], [1, 'Пример: Номер записи', 'Пример: Тема', 'Да, всё так']);
  const list = await wait('веб-хук', async () => ((await sent()).some((x) => x.kind === 'hook') ? await sent() : null));
  assert.deepEqual([...new Set(list.map((x) => x.kind))].sort(), ['ai', 'hook', 'http', 'message', 'tool']);
  const http = list.find((x) => x.kind === 'http')!;
  assert.match(http.to, /^POST http:.*\/rate$/);
  assert.match(http.body, /Authorization: Bearer •••[\s\S]*"Привет"/);
  assert.ok(!JSON.stringify(list).includes('настоящий-ключ'), 'ключей рабочей системы в копии нет');
  // Кнопки «Проверить» и вход в сервис тоже никуда не идут.
  assert.equal((await a.post('/ai/check', { provider: 'other', url: `${url}/v1`, model: 'm', key: 'x', limit: null, priceIn: null, priceOut: null })).status, 400);
  await ok(a.post('/settings/signin/sms', { phone: '+79990001122', service: { ...SMS_PRESETS[0].service, url: `${url}/sms`, secret: 'ключ' } }));
  assert.ok((await sent()).some((x) => x.kind === 'sms' && x.to.includes('79990001122')));
  assert.equal(hits, were, 'копия не открыла ни одного соединения');
  await a.leave();
  assert.deepEqual(await prints(t.sql), before, 'в рабочей базе не изменилась ни одна запись');
});

test('ответ сервиса вписывает человек, и он действует дальше', async () => {
  await a.enter();
  await ok(a.put('/copy/answers', { wait: true }));
  const id = await start(process, { letter: 'Ждём' });
  const first = await wait('запрос ждёт', async () => (await ok(a.get('/copy/sent?waiting=1'))).items.find((x: ExitView) => x.request?.id === id));
  assert.deepEqual([first.state, first.ask], ['waiting', [{ id: 'data.rate', name: 'Курс', example: '1' }]]);
  await sleep(1500);
  assert.equal((await request(id)).status, 'active', 'без ответа процесс стоит');
  assert.equal((await a.post(`/copy/sent/${first.id}/answer`, { values: { чужое: 1 } })).status, 400);
  await ok(a.post(`/copy/sent/${first.id}/answer`, { values: { 'data.rate': 512 }, keep: true }));
  const next = await wait('следующий вопрос', async () => (await ok(a.get('/copy/sent?waiting=1'))).items.find((x: ExitView) => x.request?.id === id));
  assert.equal(next.kind, 'tool');
  // Сервис «отказал»: процесс останавливается так же, как от настоящего отказа.
  await (await agent(t, t.admin, { place: 'copy' })).ok('write', { operation: 'sandbox.answer', input: { id: next.id, error: 'Нет мест' } });
  const stuck = await wait('ошибка шага', async () => { const r = await request(id); return r.status === 'error' && r; });
  assert.match(JSON.stringify(stuck), /Нет мест/);
  assert.equal(stuck.data.rate, 512);
  // Запомненный ответ второй раз не спрашивают.
  const again = await start(process, { letter: 'Снова' });
  const asked = await wait('второй запрос', async () => (await ok(a.get('/copy/sent?waiting=1'))).items.find((x: ExitView) => x.request?.id === again));
  assert.equal(asked.kind, 'tool');
  assert.equal((await request(again)).data.rate, 512);
  // Ответ забыли: следующая заявка спрашивает снова. Забыть второй раз не ошибка.
  await ok(a.del(`/copy/sent/${first.id}/kept`));
  await ok(a.del(`/copy/sent/${first.id}/kept`));
  const third = await start(process, { letter: 'Третья' });
  const anew = await wait('вопрос задан снова', async () => (await ok(a.get('/copy/sent?waiting=1'))).items.find((x: ExitView) => x.request?.id === third));
  assert.deepEqual(anew.ask, first.ask);
  // Список чистят целиком, а то, что ещё ждёт ответа, остаётся.
  const listed = await sent();
  await ok(a.del('/copy/sent'));
  // Письмо последней заявки уходит своей очередью и может появиться уже после чистки: смотрим только на прежние строки.
  const left = new Set((await sent()).map((x) => x.id));
  assert.deepEqual(new Set(listed.filter((x) => left.has(x.id)).map((x) => x.state)), new Set(['waiting']));
  await ok(a.put('/copy/answers', { wait: false }));
  await a.leave();
});

test('часы копии идут вперёд, и наступает срок', async () => {
  await a.enter();
  const id = await start(simple);
  await sleep(1500);
  assert.equal((await request(id)).status, 'active');
  const before = Date.now();
  assert.equal((await ok(a.post('/copy/time', { hours: 73 }))).shift, 73 * 3_600_000);
  await wait('пауза в три дня прошла', async () => (await request(id)).status === 'done');
  const done = await request(id);
  assert.ok(new Date(done.finishedAt ?? done.createdAt).getTime() >= before - 60_000);
  const [{ gap }] = await t.inside()<{ gap: number }[]>`select extract(epoch from now() - clock_timestamp())::float8 as gap`;
  assert.ok(Math.abs(gap) < 5);
  assert.equal((await a.get('/me')).status, 200, 'вход в копию от перевода часов не закончился');
  await a.leave();
  const [{ real }] = await t.sql<{ real: number }[]>`select extract(epoch from now())::float8 as real`;
  assert.ok(Math.abs(real * 1000 - Date.now()) < 5000, 'часы рабочей системы прежние');
});

test('кука копии не открывает рабочую систему, а сеанс рабочей в копию не попадает', async () => {
  await a.enter();
  const copy = a.cookies.get('crm_copy_session')!;
  const ask = (cookie: string, path = '/api/me', headers = {}) => fetch(`${t.url}${path}`, { headers: { cookie, ...headers } }).then((r) => r.status);
  assert.equal(await ask(`crm_copy_session=${copy}`), 401);
  assert.equal(await ask(`crm_session=${copy}`), 401);
  assert.equal(await ask(`crm_session=${copy}; crm_place=copy`), 401);
  assert.equal(await ask(`crm_copy_session=${copy}; crm_place=copy`), 401, 'без входа в рабочую систему копия не отвечает');
  const [{ n }] = await t.inside()<{ n: number }[]>`select count(*) as n from sessions where token_hash = sha256(${a.cookies.get('crm_session')!}::text::bytea)`;
  assert.equal(n, 0);
  // Внутренние адреса копии закрыты и для того, кто уже внутри.
  for (const path of ['/sandbox/doc', '/sandbox/inside', '/sandbox/sent']) assert.equal((await a.get(path)).status, 404, path);
  assert.equal(await ask([...a.cookies].map(([k, v]) => `${k}=${v}`).join('; '), '/api/sandbox/doc', { 'x-crm-copy': 'x' }), 404);
  // Билет подходит один раз.
  const { ticket } = await ok(a.post('/copy/enter'));
  await ok(a.post('/sandbox/enter', { ticket }));
  assert.equal((await a.post('/sandbox/enter', { ticket })).status, 403);
  // Вкладка осталась в копии, а в соседней из неё вышли: действие не должно случиться в рабочей системе.
  await a.leave();
  a.copy = true;
  const lost = await a.post('/teams', { name: 'Не туда' });
  assert.deepEqual([lost.status, lost.body.error.code], [409, 'place']);
  a.copy = false;
  assert.equal((await t.sql`select 1 from teams where name = 'Не туда'`).length, 0);
  // Без права на копию её не открыть ни кнопкой, ни кукой.
  const clerk = t.tab((await t.user({ roles: ['lead'] })).cookie);
  assert.equal((await clerk.post('/copy/enter')).status, 403);
  clerk.cookies.set('crm_place', 'copy');
  clerk.copy = true;
  assert.equal((await clerk.get('/me')).status, 409);
});

test('упавшая копия не задевает рабочий сервер и поднимается сама', async () => {
  await a.enter();
  const [{ pid }] = await t.inside()<{ pid: number }[]>`select 1 as pid`;
  assert.equal(pid, 1);
  const { crash } = await import('../src/modules/sandbox/runner.ts');
  crash();
  const live = t.tab(t.admin.cookie);
  live.cookies.set('crm_session', a.cookies.get('crm_session')!);
  assert.equal((await live.get('/me')).status, 200);
  const next = await wait('копия поднялась', async () => { const r = await a.get('/me'); return r.status === 200 && r; });
  assert.match(next.body.name, /^Администратор/);
  await a.leave();
  assert.equal((await a.get('/me')).body.name, 'Администратор');
});
