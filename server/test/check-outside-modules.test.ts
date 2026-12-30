// Модули целиком: агент делает с ними всё, что администратор на экране, а каждый пример из examples/modules ставится, обновляется, возвращается, выключается и удаляется, не мешая соседям.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { fullAccess } from '@crm/shared/operations';
import { z } from 'zod';
import { agent } from './agent-kit.ts';
import { fakeService } from './connections-kit.ts';
import { done, example, fails, file, json, ok, put, right, runs, serve, testApp, work, type TestApp } from './plugins-kit.ts';

let t: TestApp;
before(async () => { t = await testApp(); });
after(() => done(t));

const accept = async (ask: string) => {
  const seen = await ok(t.admin.get(`/agents/asks/${ask}`));
  await ok(t.admin.post(`/agents/asks/${ask}/accept`, {}));
  return seen.lines.map((x: any) => `${x.name}: ${x.value}`).join('\n');
};
const cardOf = (id: string) => ok(t.admin.get(`/modules/${id}`));

test('агент возвращает прошлую версию сам, а если она просит больше прав, согласия просит у человека', async () => {
  const a = await agent(t, t.admin, { full: fullAccess() });
  const of = (version: string, rights: object[]) => file({ id: 'test.versions', version, rights });
  const wide = [right('bases', 'write')];
  const narrow = [right('bases', 'read')];
  await put(t, of('1.0.0', wide));
  await put(t, of('1.1.0', narrow));
  await put(t, of('1.2.0', narrow));
  assert.deepEqual((await a.ok('read', { operation: 'modules.get', input: { module: 'test.versions' } })).versions, ['1.2.0', '1.1.0', '1.0.0']);

  // Прав больше не просит: возвращает сам, и ответ говорит, как вернуть обратно.
  const past = { module: 'test.versions', version: '1.1.0' };
  const seen = await a.ok('read', { operation: 'modules.check', input: { past } });
  assert.deepEqual([seen.version, seen.from, seen.consent], ['1.1.0', '1.2.0', false]);
  const back = await a.call('write', { operation: 'modules.update', input: { past, stamp: seen.stamp } });
  assert.match(back.text, /version: 1\.2\.0/);
  assert.equal((await cardOf('test.versions')).version, '1.1.0');

  // Самой первой когда-то разрешили больше. Она ждёт согласия, и согласиться с ней можно, хотя номер у неё меньше.
  const first = { module: 'test.versions', version: '1.0.0' };
  const more = await a.ok('read', { operation: 'modules.check', input: { past: first } });
  assert.equal(more.consent, true);
  assert.equal((await a.ok('write', { operation: 'modules.update', input: { past: first, stamp: more.stamp } })).waiting, true);
  const pending = await a.ok('read', { operation: 'modules.check', input: { pending: 'test.versions' } });
  assert.deepEqual([pending.version, pending.problems], ['1.0.0', []]);
  const { ask } = await a.ok('run', { operation: 'modules.install', input: { pending: 'test.versions', stamp: pending.stamp }, ask_human: true });
  assert.match(await accept(ask), /Базы: все\. Смотреть и менять|Базы.*менять/);
  const card = await cardOf('test.versions');
  assert.deepEqual([card.version, card.pending], ['1.0.0', null]);

  await a.fails('read', { operation: 'modules.check', input: { past: { module: 'test.versions', version: '9.9.9' } } }, /Такой версии не было/);
  await a.fails('read', { operation: 'modules.check', input: { past: first } }, /уже стоит/);
  await a.fails('read', { operation: 'modules.check', input: { past: first, pending: 'test.versions' } }, /что-то одно/);
});

test('агент видит каталог, ставит из него и берёт версию модуля вместо правки человека', async (x) => {
  const config = (name: string) => ({ bases: { list: { name, fields: { name: { name: 'Название', type: 'text' } } } } });
  let shown = file({ id: 'test.shelf', config: config('Полка') });
  const shelf = await serve((req, res) => (req.path === '/list.json' ? json(res, 200, { modules: [{ id: 'test.shelf', name: 'Полка', version: shown.version, author: 'Автор', url: 'one.json' }] }) : json(res, 200, shown)));
  x.after(() => shelf.close());
  const a = await agent(t, t.admin, { full: fullAccess() });
  assert.deepEqual((await a.ok('read', { operation: 'modules.catalog', input: {} })).items, []);
  await ok(t.admin.put('/modules/rules', { catalog: `${shelf.url}/list.json` }));
  const [found] = (await a.ok('read', { operation: 'modules.catalog', input: {} })).items;
  const checked = await a.ok('read', { operation: 'modules.check', input: { url: found.url } });
  const { ask } = await a.ok('run', { operation: 'modules.install', input: { url: found.url, stamp: checked.stamp }, ask_human: true });
  await accept(ask);

  const [base] = await t.sql<{ id: string }[]>`select id from bases where name = 'Полка'`;
  await ok(t.admin.patch(`/bases/${base.id}`, { name: 'Моя полка' }));
  shown = file({ id: 'test.shelf', version: '1.1.0', config: config('Полка 2') });
  const next = await a.ok('read', { operation: 'modules.check', input: { url: found.url } });
  assert.equal(next.kept.length, 1, JSON.stringify(next));
  const take = [next.kept[0].split(':')[0]];
  const taken = await a.ok('read', { operation: 'modules.check', input: { url: found.url, take } });
  await a.ok('write', { operation: 'modules.update', input: { url: found.url, take, stamp: taken.stamp } });
  assert.equal((await t.sql`select name from bases where id = ${base.id}`)[0].name, 'Полка 2');
  await ok(t.admin.put('/modules/rules', { catalog: null }));
});

test('агент нажимает кнопку формы и получает значения, которыми она её заполнила', async (x) => {
  const registry = await serve((req, res) => json(res, 200, { name: 'Company Ltd', address: '1 Main Street', director: 'Anna White', q: req.path }));
  x.after(() => registry.close());
  const f = JSON.parse(JSON.stringify(await example('requisites')).replaceAll('https://companies.example.com', registry.url).replaceAll('companies.example.com', registry.host));
  await put(t, f);
  const { id } = await ok(t.admin.post('/bases', { name: 'Компании' }));
  const number = (await ok(t.admin.post(`/bases/${id}/fields`, { name: 'Номер', type: 'text' }))).id;
  const [title] = await t.sql<{ id: string; name: string }[]>`select id, name from fields where base_id = ${id} order by position limit 1`;
  const a = await agent(t, t.admin, { full: fullAccess() });
  await a.ok('run', { operation: 'modules.open', input: { module: 'example.requisites', setting: 'base', object: 'Компании' }, ask_human: true }).then((r) => accept(r.ask));
  await a.ok('write', { operation: 'modules.settings', input: { module: 'example.requisites', values: { number, title: title.id } } });
  await ok(t.admin.put('/modules/example.requisites/settings', { secrets: { key: 'registry-key' } }));
  const card = await a.ok('read', { operation: 'modules.get', input: { module: 'example.requisites' } });
  assert.deepEqual(card.buttons, [{ id: 'fill', name: 'Заполнить по номеру', place: 'form' }]);
  const press = (input: object) => ({ operation: 'modules.press', input: { module: 'example.requisites', button: 'fill', ...input } });
  const got = await a.ok('run', press({ base: 'Компании', fields: { Номер: '1234 5678 9012' } }));
  assert.equal(got.set[title.name], 'Company Ltd', JSON.stringify(got));
  const row = (await ok(t.admin.post(`/bases/${id}/rows`, { data: { [title.id]: 'Без названия', [number]: '123456789012' } }))).row.id;
  assert.equal((await a.ok('run', press({ row }))).set[title.name], 'Company Ltd', 'номер взят из самой строки');
  await a.fails('run', press({ request: row }), /форме строки/);
  await a.fails('run', press({}), /row, request или base/);
});

test('каждый пример проходит весь путь, пока у соседа нажата кнопка и идёт его шаг', async (x) => {
  // Сосед отвечает медленно: его кнопка и шаг всё время в работе.
  let calls = 0;
  let hold: (() => void)[] = [];
  const slow = await serve(async (req, res) => {
    calls++;
    if (req.path !== '/fast') await new Promise<void>((go) => hold.push(go));
    json(res, 200, req.path === '/step' ? { mark: 'готово' } : { message: 'Нажато' });
  });
  x.after(() => { hold.forEach((go) => go()); return slow.close(); });
  const near = file({
    id: 'test.near', service: { url: slow.url }, rights: [right('bases', 'read')], buttons: [{ id: 'slow', name: 'Долго', place: 'row', run: { url: '/slow' } }, { id: 'fast', name: 'Быстро', place: 'row', run: { url: '/fast' } }],
    steps: [{ id: 'score', name: 'Оценить', inputs: [{ id: 'n', name: 'Число', type: 'number', required: true }], outputs: [{ id: 'mark', name: 'Оценка', type: 'text', required: true }], run: { url: '/step' } }],
    config: { kinds: { k: { name: 'Проверка' } }, processes: { p: { name: 'Оценка', kind: 'kinds.k', published: true, def: { start: { kind: 'button' }, form: [{ id: 'n', name: 'Число', type: 'number', required: true }], title: 'Оценка', teams: null, steps: [{ id: 's', kind: 'action', action: 'test.near:score', title: 'оценивает', inputs: { n: { ref: 'data.n' } } }] } } } },
  });
  await put(t, near);
  const { id: base } = await ok(t.admin.post('/bases', { name: 'Строки соседа' }));
  const row = (await ok(t.admin.post(`/bases/${base}/rows`, { data: {} }).then(async (r) => (r.status === 200 ? r : t.admin.post(`/bases/${base}/rows`, { data: { [(await t.sql`select id from fields where base_id = ${base} limit 1`)[0].id]: 'Строка' } }))))).row.id;
  const press = (b: string) => t.admin.post(`/modules/test.near/buttons/${b}`, { subject: { kind: 'row', id: row } });
  const [p] = await t.sql<{ id: string }[]>`select id from processes where name = 'Оценка'`;

  for (const name of ['stock', 'requisites', 'rooms', 'messenger']) {
    const f = await example(name) as any;
    const next = { ...f, version: '1.1.0', about: { ru: 'Новая версия', en: 'New version' } };
    if (!(await t.admin.get(`/modules/${f.id}`)).body.id) await put(t, f);
    const { requestId } = await ok(t.admin.post(`/processes/${p.id}/start`, { data: { n: 1 } }));
    const long = press('slow');
    const going = work(t);
    // Сосед занят, а с примером делают всё подряд.
    await put(t, next);
    assert.equal((await cardOf(f.id)).version, '1.1.0', name);
    const seen = (await ok(t.admin.post(`/modules/${f.id}/revert`, { version: '1.0.0', dry: true }))).preview;
    await ok(t.admin.post(`/modules/${f.id}/revert`, { version: '1.0.0', stamp: seen.stamp, consent: seen.consent }));
    assert.equal((await cardOf(f.id)).version, '1.0.0', name);
    await ok(t.admin.post(`/modules/${f.id}/switch`, { on: false }));
    assert.equal((await press('fast')).body.message, 'Нажато', `${name}: сосед отвечает, пока пример выключен`);
    await ok(t.admin.post(`/modules/${f.id}/switch`, { on: true }));
    const bases = (await cardOf(f.id)).objects.filter((o: any) => o.part === 'bases').map((o: any) => o.id);
    await ok(t.admin.del(`/modules/${f.id}`, { bases: [] }));
    assert.equal((await t.admin.get(`/modules/${f.id}`)).status, 404);
    assert.equal((await t.sql`select 1 from bases where id = any(${bases}) and archived_at is null`).length, bases.length, `${name}: базы с данными остались`);
    // Медленное доходит до конца, как будто ничего не было.
    for (let i = 0; i < 1500 && hold.length < 2; i++) await new Promise((r) => setTimeout(r, 20));
    hold.splice(0).forEach((go) => go());
    assert.equal((await long).body.message, 'Нажато', name);
    await going;
    await work(t);
    const [end] = await t.sql`select status, error from requests where id = ${requestId}`;
    assert.equal(end.status, 'done', `${name}: заявка соседа дошла. ${end.error}`);
    // И ставится снова, подхватив свои базы.
    await put(t, f);
    assert.deepEqual((await cardOf(f.id)).objects.filter((o: any) => o.part === 'bases').map((o: any) => o.id).sort(), bases.sort(), name);
  }
  assert.ok(calls >= 12);
});

test('модуль обновляют, выключают и удаляют, пока нажата его кнопка и идёт его шаг: ничего не теряется и не падает', async (x) => {
  let hold: (() => void)[] = [];
  const seen: string[] = [];
  const own = await serve(async (req, res) => {
    seen.push(req.path);
    await new Promise<void>((go) => hold.push(go));
    json(res, 200, req.path === '/step' ? { mark: 'готово' } : { message: 'Нажато' });
  });
  const release = async (n: number) => {
    for (let i = 0; i < 1500 && hold.length < n; i++) await new Promise((r) => setTimeout(r, 20));
    assert.ok(hold.length >= n, `ждали ${n}, в работе ${hold.length}: ${seen.join()}`);
    hold.splice(0).forEach((go) => go());
  };
  x.after(() => { hold.forEach((go) => go()); return own.close(); });
  const make = (version: string) => file({
    id: 'test.busy', version, service: { url: own.url }, rights: [right('bases', 'read')], buttons: [{ id: 'slow', name: 'Долго', place: 'row', run: { url: '/slow' } }],
    steps: [{ id: 'score', name: 'Оценить', inputs: [{ id: 'n', name: 'Число', type: 'number', required: true }], outputs: [{ id: 'mark', name: 'Оценка', type: 'text', required: true }], run: { url: '/step' } }],
    config: { kinds: { k: { name: 'Работа' } }, processes: { p: { name: 'Занятый', kind: 'kinds.k', published: true, def: { start: { kind: 'button' }, form: [{ id: 'n', name: 'Число', type: 'number', required: true }], title: 'Занятый', teams: null, steps: [{ id: 's', kind: 'action', action: 'test.busy:score', title: 'оценивает', inputs: { n: { ref: 'data.n' } } }] } } } },
  });
  await put(t, make('1.0.0'));
  const [row] = await t.sql<{ id: string }[]>`select r.id from rows r join bases b on b.id = r.base_id where b.name = 'Строки соседа'`;
  const [p] = await t.sql<{ id: string }[]>`select id from processes where name = 'Занятый'`;
  const press = () => t.admin.post('/modules/test.busy/buttons/slow', { subject: { kind: 'row', id: row.id } });
  const start = async () => (await ok(t.admin.post(`/processes/${p.id}/start`, { data: { n: 1 } }))).requestId as string;
  const state = async (id: string) => (await t.sql<{ status: string; error: string | null }[]>`select status, error from requests where id = ${id}`)[0];

  // Обновление.
  let [button, request, going] = [press(), await start(), work(t)];
  await put(t, make('1.1.0'));
  await release(2);
  assert.equal((await button).body.message, 'Нажато');
  await going; await work(t);
  assert.equal((await state(request)).status, 'done', JSON.stringify(await state(request)));

  // Выключение: начатое либо доходит, либо ждёт с понятной причиной, а после включения доделывается.
  [button, request, going] = [press(), await start(), work(t)];
  for (let i = 0; i < 1500 && hold.length < 2; i++) await new Promise((r) => setTimeout(r, 20));
  await ok(t.admin.post('/modules/test.busy/switch', { on: false }));
  await release(2);
  assert.ok([200, 400, 422].includes((await button).status), JSON.stringify((await button).body));
  await going; await work(t);
  const stopped = await start();
  await work(t);
  assert.notEqual((await state(stopped)).status, 'done');
  assert.match((await state(stopped)).error ?? '', /выключен/);
  await fails(press(), 400, /выключен/);
  await ok(t.admin.post('/modules/test.busy/switch', { on: true }));
  // Модуль включили: заявку, которая на нём встала, продолжают кнопкой «Повторить».
  await ok(t.admin.post(`/requests/${stopped}/retry`));
  going = work(t);
  await release(1);
  await going; await work(t);
  assert.equal((await state(stopped)).status, 'done', JSON.stringify(await state(stopped)));
  const left = await state(request);
  assert.ok(left.status === 'done' || /выключен/.test(left.error ?? ''), JSON.stringify(left));

  // Удаление: система говорит, кто встанет, а соседний модуль работает дальше.
  [button, request, going] = [press(), await start(), work(t)];
  for (let i = 0; i < 1500 && hold.length < 2; i++) await new Promise((r) => setTimeout(r, 20));
  await ok(t.admin.del('/modules/test.busy', { bases: [] }));
  hold.splice(0).forEach((go) => go());
  assert.ok((await button).status < 500, JSON.stringify((await button).body));
  await going; await work(t);
  assert.ok(['done', 'active'].includes((await state(request)).status), JSON.stringify(await state(request)));
  assert.equal((await t.admin.get('/modules/test.busy')).status, 404);
  assert.equal((await ok(t.admin.post('/modules/test.near/buttons/fast', { subject: { kind: 'row', id: row.id } })).catch((e) => ({ message: String(e) }))).message.length > 0, true);
  assert.ok((await runs(t, 'test.near')).length > 0);
});

test('свой сервер MCP у модуля: его инструмент становится шагом, ключ уходит только ему, а с удалением модуля связь рвётся', async (x) => {
  const s = await fakeService([{ name: 'score', input: z.object({ n: z.number() }), output: z.object({ mark: z.string() }), run: ({ n }) => ({ mark: n > 5 ? 'много' : 'мало' }) }]);
  x.after(() => s.close());
  const f = file({
    id: 'test.mcp', mcp: { url: `${s.url}/mcp`, name: 'Оценщик', key: 'key' }, settings: [{ id: 'key', name: 'Ключ', kind: 'secret', required: true, host: s.host }],
    steps: [{ id: 'score', name: 'Оценить', inputs: [{ id: 'n', name: 'Число', type: 'number', required: true }], outputs: [{ id: 'mark', name: 'Оценка', type: 'text', required: true }], run: { tool: 'score' } }],
    config: { kinds: { k: { name: 'Через MCP' } }, processes: { p: { name: 'Оценка по MCP', kind: 'kinds.k', published: true, def: { start: { kind: 'button' }, form: [{ id: 'n', name: 'Число', type: 'number', required: true }], title: 'Оценка {{data.n}}', teams: null, steps: [{ id: 's', kind: 'action', action: 'test.mcp:score', title: 'оценивает', inputs: { n: { ref: 'data.n' } } }] } } } },
  });
  await put(t, f);
  const [p] = await t.sql<{ id: string }[]>`select id from processes where name = 'Оценка по MCP'`;
  const run = async () => {
    const { requestId } = await ok(t.admin.post(`/processes/${p.id}/start`, { data: { n: 7 } }));
    await work(t);
    return { id: requestId as string, ...(await t.sql<{ status: string; error: string | null; steps: any }[]>`select status, error, steps from requests where id = ${requestId}`)[0] };
  };
  const early = await run();
  assert.equal(early.status, 'error', 'без ключа шаг не идёт');
  assert.match(early.error!, /[а-яё]{4}/);
  await ok(t.admin.put('/modules/test.mcp/settings', { secrets: { key: 'mcp-secret-1' } }));
  const good = await run();
  assert.equal(good.status, 'done', good.error ?? '');
  assert.equal(JSON.stringify(good.steps).includes('много'), true, JSON.stringify(good.steps));
  assert.deepEqual(s.calls.at(-1), { name: 'score', args: { n: 7 } });
  assert.ok(s.seen.every((q) => !q.headers.authorization || q.headers.authorization.includes('mcp-secret-1')));
  assert.doesNotMatch(JSON.stringify([(await t.admin.get('/modules/test.mcp')).body, (await t.admin.get('/connections')).body, await runs(t, 'test.mcp')]), /mcp-secret-1/);
  const n = s.calls.length;
  await ok(t.admin.del('/modules/test.mcp', { bases: [] }));
  assert.equal((await t.sql`select 1 from connections where archived_at is null and name = 'Оценщик'`).length, 0);
  assert.equal((await t.admin.post(`/requests/${early.id}/retry`)).status < 500, true);
  await work(t);
  assert.equal(s.calls.length, n, 'удалённый модуль к своему серверу не ходит');
});

test('часы компании перевели в другой пояс: расписание модуля переезжает вместе с ними', async () => {
  await put(t, file({ id: 'test.clock', code: 'export async function night() {}', schedule: [{ id: 'night', run: { fn: 'night' }, every: 'day', time: '03:00' }] }));
  const at = async () => {
    const [{ hour }] = await t.sql<{ hour: string }[]>`select to_char(next_at at time zone (select value ->> 'timezone' from settings where key = 'workdays'), 'HH24:MI') as hour from plugin_schedule s join plugins p on p.id = s.plugin_id where p.code = 'test.clock'`;
    return hour;
  };
  const { workdays } = await ok(t.admin.get('/settings'));
  for (const timezone of ['Europe/London', 'America/New_York', 'Asia/Tokyo']) {
    await ok(t.admin.put('/settings', { workdays: { ...workdays, timezone } }));
    await t.settle();
    assert.equal(await at(), '03:00', timezone);
  }
  // Запуск, которому уже пора, перевод часов не отменяет.
  await t.sql`update plugin_schedule set next_at = now() - interval '1 minute' where plugin_id = (select id from plugins where code = 'test.clock')`;
  await ok(t.admin.put('/settings', { workdays: { ...workdays, timezone: 'Europe/London' } }));
  assert.equal((await t.sql`select count(*)::int as n from plugin_schedule where next_at <= now() and plugin_id = (select id from plugins where code = 'test.clock')`)[0].n, 1);
  await ok(t.admin.put('/settings', { workdays }));
});
