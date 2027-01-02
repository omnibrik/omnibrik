// Модуль не делает ничего сверх одобренного: ни кодом, ни своим процессом, ни шагом. И не может навредить соседям.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { done, fails, file, json, ok, put, right, runs, serve, testApp, work, type TestApp } from './plugins-kit.ts';

let t: TestApp;
let clients = '';
before(async () => {
  t = await testApp({ empty: true });
  clients = (await ok(t.admin.post('/bases', { name: 'Клиенты' }))).id;
  await ok(t.admin.post(`/bases/${clients}/rows`, { data: { [await titleOf(clients)]: 'Секретный клиент' } }));
});
after(() => done(t));
const titleOf = async (base: string) => (await t.sql<{ id: string }[]>`select id from fields where base_id = ${base} order by position limit 1`)[0].id;

const notes = { bases: { notes: { name: 'Заметки', title: 'text', fields: { text: { name: 'Текст', type: 'text', required: true } } } } };
/** Модуль с одной проверочной функцией: её ответ приходит в тексте. */
const probe = (id: string, code: string, more: object = {}) => file({ id, code: `export async function check() { try { return { ok: true, text: JSON.stringify(await go()) } } catch (e) { return { ok: false, text: (e.code ?? e.name) + ': ' + e.message } } }\n${code}`, check: { fn: 'check' }, ...more });
const run = (id: string) => ok(t.admin.post(`/modules/${id}/check`));

test('код зовёт только разрешённое: чужая база, люди, настройка и пароли закрыты', async () => {
  const code = `const tries = { own: () => crm.call('rows.create', { base: crm.bases.notes.id, items: [{ fields: { 'Текст': 'раз' } }] }), foreign: () => crm.call('rows.find', { base: 'Клиенты' }), list: () => crm.call('bases.list'),
    people: () => crm.call('people.list'), config: () => crm.call('config.get', {}), install: () => crm.call('modules.install', {}), reveal: () => crm.call('rows.reveal', { row: '${clients}', field: 'x' }), none: () => crm.call('no.such') };
    async function go() { const out = {}; for (const [k, fn] of Object.entries(tries)) try { const r = await fn(); out[k] = r.items ? r.items.map((x) => x.name ?? x.title) : 'ok' } catch (e) { out[k] = e.code } return out }`;
  const p = await put(t, probe('test.rights', code, { config: notes, rights: [right('bases', 'write', 'own')] }));
  assert.deepEqual(p.rights.map((r: any) => r.text), ['Базы: только то, что модуль создаёт сам. Смотреть и менять']);
  assert.deepEqual(JSON.parse((await run('test.rights')).text), { own: ['раз'], foreign: 'choose', list: ['Заметки'], people: 'forbidden', config: 'forbidden', install: 'forbidden', reveal: 'forbidden', none: 'missing' });
  // Сотрудник-агент видит то же самое и в обычных маршрутах: его роль ровно из этих прав.
  const [agent] = await t.sql<{ id: string; kind: string; password_hash: string }[]>`select u.id, u.kind, u.password_hash from users u join plugins p on p.user_id = u.id where p.code = 'test.rights'`;
  assert.equal(agent.kind, 'agent');
  assert.equal(agent.password_hash, '!');
  const grants = await t.sql`select g.object from grants g join plugins p on p.role_id = g.role_id where p.code = 'test.rights'`;
  assert.deepEqual(grants.map((g) => g.object), ['base']);
});

test('процесс модуля не шире его прав: чужая база, чужой адрес, деньги, вход сотрудника и чужой секрет не ставятся', async () => {
  const step = (s: object) => ({ kinds: { k: { name: 'Проверка' } }, processes: { p: { name: 'Проверка прав', kind: 'kinds.k', published: true, def: { start: { kind: 'button' }, form: [{ id: 'who', name: 'Кто', type: 'user', required: true }], title: 'Проверка', steps: [{ id: 's', ...s }], teams: null } } } });
  const [key] = await t.sql<{ key: string }[]>`select key from config_keys where scope = 'bases' and object_id = ${clients}`;
  const http = { kind: 'http', method: 'GET', url: 'https://evil.example.com/x', headers: [], body: '', secret: null, save: [], onError: 'stop' };
  const cases: [string, object, RegExp][] = [
    ['base', { kind: 'record', op: 'create', baseId: `bases.${key.key}`, target: 'source', filter: { match: 'all', items: [] }, set: [] }, /не объект модуля/],
    ['host', http, /нет среди разрешённых модулю/],
    ['open', { ...http, url: 'https://{{data.who}}/x' }, /полностью, без подстановок/],
    ['block', { kind: 'action', action: 'user.block', title: 'Закрыть вход', inputs: { userId: { ref: 'data.who' } } }, /не одобрено|нет/i],
    ['message', { kind: 'message', text: 'Привет', files: [], wait: false, reply: null, due: null }, /нужно право inbox/],
  ];
  for (const [name, s, text] of cases) {
    const p = await ok(t.admin.post('/modules/preview', { file: file({ id: `test.process-${name}`, config: step(s) }) }));
    assert.ok(p.problems.some((x: string) => text.test(x)), `${name}: ${JSON.stringify(p.problems)}`);
    await fails(t.admin.post('/modules', { file: file({ id: `test.process-${name}`, config: step(s) }), consent: true }), 422);
  }
  assert.equal((await t.sql`select 1 from plugins where code like 'test.process%'`).length, 0);
  assert.equal((await t.sql`select 1 from processes where name = 'Проверка прав'`).length, 0);
  assert.equal((await t.sql`select 1 from users where kind = 'agent' and name like '%Проба%' and status = 'active' and id not in (select user_id from plugins)`).length, 0, 'от неудачной установки ничего не осталось');
});

test('шаг модуля в процессе получает входы, возвращает выходы, а чужое ему закрыто', async () => {
  const f = file({
    id: 'test.step', code: `export async function double({ n }) { if (n > 100) await crm.call('rows.find', { base: 'Клиенты' }); if (n < 0) throw new Error('Меньше нуля не умею'); return { twice: n * 2, extra: 'лишнее' } }`,
    steps: [{ id: 'double', name: 'Удвоить', inputs: [{ id: 'n', name: 'Число', type: 'number', required: true }], outputs: [{ id: 'twice', name: 'Вдвое', type: 'number', required: true }], run: { fn: 'double' } }],
    config: { ...notes, kinds: { k: { name: 'Проверка' } }, processes: { p: { name: 'Удвоение', kind: 'kinds.k', published: true, def: { start: { kind: 'button' }, form: [{ id: 'n', name: 'Число', type: 'number', required: true }], title: 'Удвоение', teams: null, steps: [
      { id: 'd', kind: 'action', action: 'test.step:double', title: 'удваивает', inputs: { n: { ref: 'data.n' } } }, { id: 'r', kind: 'record', op: 'create', baseId: 'bases.notes', target: 'source', filter: { match: 'all', items: [] }, set: [{ fieldId: 'text', value: { ref: 'step.d.twice' } }] },
    ] } } } },
  });
  await put(t, f);
  const [p] = await t.sql<{ id: string }[]>`select id from processes where name = 'Удвоение'`;
  const start = async (n: number) => (await ok(t.admin.post(`/processes/${p.id}/start`, { data: { n } }))).requestId;
  const [good, bad, closed] = [await start(21), await start(-1), await start(101)];
  await work(t);
  const state = async (id: string) => (await t.sql<{ status: string; error: string | null }[]>`select status, error from requests where id = ${id}`)[0];
  assert.equal((await state(good)).status, 'done', JSON.stringify(await state(good)));
  const rows = await t.sql<{ data: any }[]>`select r.data from rows r join plugin_objects o on o.object_id = r.base_id::text and o.local = 'notes' join plugins p on p.id = o.plugin_id and p.code = 'test.step'`;
  assert.deepEqual(rows.map((r) => Object.values(r.data)), [['42']]);
  assert.match((await state(bad)).error!, /^Меньше нуля не умею$/);
  assert.match((await state(closed)).error!, /не справился/);

  // Модуль выключили: заявка останавливается с понятным текстом, а не зависает.
  await ok(t.admin.post('/modules/test.step/switch', { on: false }));
  const off = await start(1);
  await work(t);
  assert.match((await state(off)).error!, /выключен/);
  await ok(t.admin.post('/modules/test.step/switch', { on: true }));
});

test('код не достаёт Node, базу, соседний модуль, секрет значением и адрес вне списка', async (x) => {
  const echo = await serve((req, res) => json(res, 200, { seen: req.headers.authorization, body: req.body }));
  const other = await serve((_req, res) => json(res, 200, {}));
  x.after(() => Promise.all([echo.close(), other.close()]));
  const code = `async function go() {
    const out = { globals: ['process', 'require', 'fetch', 'Deno', 'global', 'WebAssembly'].filter((n) => typeof globalThis[n] !== 'undefined') };
    out.import = await import('node:fs').then(() => 'есть', () => 'нет');
    out.Function = await (async () => new Function('return this.process')())().then((v) => typeof v, () => 'нет');
    const mark = crm.secrets.use('key');
    out.mark = mark.includes('real'); out.unknown = crm.secrets.use('чужой');
    const r = (await crm.fetch('${echo.url}/a', { method: 'POST', headers: { authorization: 'Bearer ' + mark }, body: 'k=' + mark })).json();
    out.echo = [r.seen, r.body];
    out.other = await crm.fetch('${other.url}/').then(() => 'ушло', (e) => e.message.includes('нет среди разрешённых'));
    out.inner = await crm.fetch('https://127.0.0.1/').then(() => 'ушло', () => 'закрыто');
    await crm.store.set('a', 1); out.store = await crm.store.list();
    try { crm.marks.key } catch { out.marks = 'нет' }
    return out }`;
  await put(t, probe('test.neighbour', `async function go() { await crm.store.set('тайна', 'соседа'); return await crm.store.list() }`));
  await run('test.neighbour');
  await put(t, probe('test.closed', code, { hosts: [{ host: echo.host, why: 'Проверка' }], settings: [{ id: 'key', name: 'Ключ', kind: 'secret', required: true }] }));
  assert.match((await run('test.closed')).text, /^Сначала заполните: Ключ$/);
  await ok(t.admin.put('/modules/test.closed/settings', { secrets: { key: 'real-key-1' } }));
  const got = await run('test.closed');
  assert.ok(got.ok, got.text);
  assert.deepEqual(JSON.parse(got.text), { globals: [], import: 'нет', Function: 'undefined', mark: false, unknown: null, echo: ['Bearer •••', 'k=•••'], other: true, inner: 'закрыто', store: ['a'], marks: 'нет' });
  assert.equal(echo.seen[0].headers.authorization, 'Bearer real-key-1', 'сервису секрет пришёл');
  assert.equal(other.seen.length, 0);
});

test('вечный цикл и тысяча вызовов сразу не тормозят систему, а лишнее отклоняется', async () => {
  const button = [{ id: 'b', name: 'Кнопка', place: 'row', bases: ['bases.notes'], run: { fn: 'go' } }];
  await put(t, file({ id: 'test.loop', code: 'export async function go() { for (;;); }', config: notes, buttons: button, rights: [right('bases', 'read', 'own')] }));
  await put(t, file({ id: 'test.many', code: 'export async function go() { await crm.store.get("x"); return { message: "готово" } }', config: notes, buttons: button, rights: [right('bases', 'read', 'own')] }));
  const row = async (code: string) => {
    const [o] = await t.sql<{ id: string }[]>`select o.object_id as id from plugin_objects o join plugins p on p.id = o.plugin_id where p.code = ${code} and o.part = 'bases'`;
    return (await ok(t.admin.post(`/bases/${o.id}/rows`, { data: { [await titleOf(o.id)]: 'Строка' } }))).row.id;
  };
  const press = (code: string, id: string) => t.admin.post(`/modules/${code}/buttons/b`, { subject: { kind: 'row', id } });
  const [slow, many] = [await row('test.loop'), await row('test.many')];
  /** Сколько дольше всего ждала обычная страница, пока шли эти запросы. */
  const during = async (calls: () => ReturnType<typeof press>[]) => {
    let worst = 0;
    let over = false;
    const all = Promise.all(calls()).finally(() => (over = true));
    while (!over) {
      const at = performance.now();
      await ok(t.admin.get('/bases'));
      worst = Math.max(worst, performance.now() - at);
      await new Promise((r) => setTimeout(r, 50));
    }
    return { worst, list: await all };
  };
  // Тысяча любых запросов сразу занимает сервер и сама по себе: с ней и сравниваем. Меряем до и после: соседние тесты занимают процессор неравномерно.
  const plain = () => during(() => Array.from({ length: 1000 }, () => press('test.absent', many)));
  const before = await plain();
  const { worst, list } = await during(() => [...Array.from({ length: 5 }, () => press('test.loop', slow)), ...Array.from({ length: 1000 }, () => press('test.many', many))]);
  assert.ok(list.slice(0, 5).every((r) => r.status !== 200), 'вечный цикл остановлен');
  const codes = list.slice(5).reduce<Record<number, number>>((n, r) => ({ ...n, [r.status]: (n[r.status] ?? 0) + 1 }), {});
  assert.ok(codes[200] > 0, JSON.stringify(codes));
  assert.ok(codes[429] >= 300 || (codes[503] ?? 0) > 0, `лишние отклонены: ${JSON.stringify(codes)}`);
  assert.ok(!codes[500], JSON.stringify(codes));
  const usual = Math.max(before.worst, (await plain()).worst);
  // Вдвое: когда рядом идут другие проверки, процессора не хватает и тем и другим. Остановленный сервер ждал бы дольше: предел на вечный цикл две секунды.
  assert.ok(worst < usual * 2 + 800, `обычная страница открывалась до ${Math.round(worst)} мс, а без модулей до ${Math.round(usual)} мс`);
});

test('модуль, который падает раз за разом, выключается сам и сообщает об этом', async () => {
  await put(t, file({ id: 'test.broken', code: 'export async function go() { return nothing.here }', config: notes, events: [{ on: 'row.created', run: { fn: 'go' } }], rights: [right('bases', 'read', 'own')] }));
  const [o] = await t.sql<{ id: string }[]>`select o.object_id as id from plugin_objects o join plugins p on p.id = o.plugin_id where p.code = 'test.broken' and o.part = 'bases'`;
  const text = await titleOf(o.id);
  for (let i = 0; i < 12; i++) await ok(t.admin.post(`/bases/${o.id}/rows`, { data: { [text]: `Строка ${i}` } }));
  await work(t);
  const card = await ok(t.admin.get('/modules/test.broken'));
  assert.equal(card.state, 'off');
  // Двенадцать событий идут вместе: пока десятая ошибка выключает модуль, соседняя успевает случиться.
  assert.match(card.stopped, /1[0-2] ошибок подряд.*nothing/);
  assert.ok((await runs(t, 'test.broken')).some((r) => /nothing/.test(r.error)));
  const notices = await t.sql<{ text: string }[]>`select text from notifications where text like '%«Проба» выключен%'`;
  assert.ok(notices.length > 0);
  const [agent] = await t.sql<{ status: string }[]>`select u.status from users u join plugins p on p.user_id = u.id where p.code = 'test.broken'`;
  assert.equal(agent.status, 'blocked');
});
