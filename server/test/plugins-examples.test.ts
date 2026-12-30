// Каждый пример из examples/modules собирается, ставится и работает.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { done, example, json, ok, put, runs, serve, testApp, work, fails, type TestApp } from './plugins-kit.ts';

let t: TestApp;
before(async () => {
  t = await testApp({ empty: true });
});
after(() => done(t));

const base = async (key: string): Promise<{ id: string; f: Record<string, string> }> => {
  const [b] = await t.sql<{ id: string }[]>`select object_id as id from config_keys where scope = 'bases' and key = ${key}`;
  return { id: b.id, f: Object.fromEntries((await t.sql<{ key: string; id: string }[]>`select key, object_id as id from config_keys where scope = ${`bases/${b.id}/fields`}`).map((x) => [x.key, x.id])) };
};
const dataOf = async (id: string): Promise<Record<string, any>> => (await t.sql<{ data: any }[]>`select data from rows where id = ${id}`)[0].data;

test('«Бронирование переговорок» ставится без кода, и занятое время второй раз не занять', async () => {
  const p = await put(t, await example('rooms'));
  assert.equal(p.rights.length, 0);
  assert.equal(p.sign, 'none');
  assert.ok(p.changes.some((c: any) => /Переговорные/.test(c.title)));
  const rooms = await base('rooms');
  const room = (await ok(t.admin.post(`/bases/${rooms.id}/rows`, { data: { [rooms.f.name]: 'Большая', [rooms.f.seats]: 8 } }))).row.id;
  const [process] = await t.sql<{ id: string; published: number | null }[]>`select id, published from processes where name = 'Забронировать переговорную'`;
  assert.ok(process.published);
  const [s] = await t.sql<{ value: { timezone?: string } }[]>`select value from settings where key = 'main'`;
  assert.ok(s !== null);
  // Ближайший понедельник, полдень по UTC: в рабочие часы попадает в любом разумном поясе компании.
  const day = new Date(Date.now() + 7 * 86_400_000);
  day.setUTCDate(day.getUTCDate() + ((8 - day.getUTCDay()) % 7));
  const free = await ok(t.admin.get(`/bases/${(await base('bookings')).id}`));
  assert.ok(free);
  day.setUTCHours(10, 0, 0, 0);
  const start = () => t.admin.post(`/processes/${process.id}/start`, { data: { topic: 'Планёрка', room: [room], start: day.toISOString() } });
  await ok(start());
  await work(t);
  const bookings = await base('bookings');
  const made = await t.sql<{ data: any }[]>`select data from rows where base_id = ${bookings.id}`;
  assert.equal(made.length, 1);
  assert.equal(made[0].data[bookings.f.topic], 'Планёрка');
  assert.notEqual((await start()).status, 200, 'второй раз то же время');
});

test('«Реквизиты»: кнопка в форме спрашивает справочник и заполняет поля, ключ модулю не виден', async (x) => {
  const registry = await serve((req, res) => {
    if (req.headers.authorization !== 'Bearer registry-key') return json(res, 401, {});
    if (req.path.endsWith('/123456789012')) return json(res, 200, { name: 'ТОО «Пример»', address: 'Город, улица, 1', director: 'Анна Белова' });
    return json(res, req.path.includes('limit=1') ? 200 : 404, {});
  });
  x.after(() => registry.close());
  const f = JSON.parse(JSON.stringify(await example('requisites')).replaceAll('https://companies.example.com', registry.url).replaceAll('companies.example.com', registry.host));
  const p = await put(t, f);
  assert.deepEqual(p.hosts.map((h: any) => h.host), [registry.host]);
  const { id } = await ok(t.admin.post('/bases', { name: 'Компании' }));
  const field = async (name: string) => (await ok(t.admin.post(`/bases/${id}/fields`, { name, type: 'text' }))).id;
  const [number, address, director] = [await field('БИН'), await field('Адрес'), await field('Руководитель')];
  const [title] = await t.sql<{ id: string }[]>`select id from fields where base_id = ${id} order by position limit 1`;
  // Пока база не выбрана, кнопки нет нигде.
  assert.deepEqual((await ok(t.admin.get('/modules/spots'))).buttons.filter((b: any) => b.module === 'example.requisites'), []);
  await ok(t.admin.put('/modules/example.requisites/settings', { values: { base: id, number, title: title.id, address, director }, secrets: { key: 'registry-key' } }));
  assert.deepEqual((await ok(t.admin.get('/modules/spots'))).buttons.find((b: any) => b.module === 'example.requisites').bases, [id]);
  assert.equal((await ok(t.admin.post('/modules/example.requisites/check'))).text, 'Справочник отвечает');
  const press = (values: object) => t.admin.post('/modules/example.requisites/buttons/fill', { subject: { kind: 'form', baseId: id }, values });
  const got = await ok(press({ [number]: '1234 5678 9012' }));
  assert.deepEqual(got.set, { [title.id]: 'ТОО «Пример»', [address]: 'Город, улица, 1', [director]: 'Анна Белова' });
  await fails(press({ [number]: '999999999999' }), 422, /^Компании с таким номером/);
  await fails(press({}), 422, /^Сначала впишите/);
  // Секрета нет ни в карточке, ни в журнале, ни в базе открытым текстом.
  for (const x of [await t.admin.get('/modules/example.requisites'), await t.admin.get('/modules/example.requisites/runs')]) assert.doesNotMatch(JSON.stringify(x.body), /registry-key/);
  assert.equal((await t.sql`select 1 from audit_log where data::text like '%registry-key%'`).length, 0);
});

test('«Склад»: событие пересчитывает остаток, страница и панель работают от имени модуля', async () => {
  await put(t, await example('stock'));
  const [goods, moves] = [await base('goods'), await base('moves')];
  const good = (await ok(t.admin.post(`/bases/${goods.id}/rows`, { data: { [goods.f.name]: 'Болт' } }))).row.id;
  await ok(t.admin.post(`/bases/${moves.id}/rows`, { data: { [moves.f.good]: [good], [moves.f.kind]: 'in', [moves.f.count]: 10 } }));
  await work(t);
  assert.equal(Number((await dataOf(good))[goods.f.left]), 10, JSON.stringify((await runs(t, 'example.stock'))[0]));
  const press = await ok(t.admin.post('/modules/example.stock/buttons/takeOne', { subject: { kind: 'row', id: good } }));
  assert.equal(press.message, 'Списано. Осталось: 9');
  const panel = await ok(t.admin.post('/modules/example.stock/panels/history', { subject: { kind: 'row', id: good } }));
  assert.deepEqual(panel.blocks.map((b: any) => b.kind), ['numbers', 'form', 'table']);
  const after = await ok(t.admin.post('/modules/example.stock/panels/history', { subject: { kind: 'row', id: good }, run: 'add', data: { kind: 'out', count: 4 } }));
  assert.equal(after.message, 'Записано. Осталось: 5');
  await fails(t.admin.post('/modules/example.stock/panels/history', { subject: { kind: 'row', id: good }, run: 'add', data: { kind: 'out', count: 400 } }), 422, /^Столько нет/);

  const [section] = await t.sql<{ id: string }[]>`select id from sections where name = 'Склад'`;
  const seen = await ok(t.admin.get(`/sections/${section.id}`));
  assert.deepEqual(seen.blocks[0].view, { name: 'Склад', kind: 'html', height: 420 });
  const frame = await ok(t.admin.post('/modules/example.stock/panels/board/frame', { subject: { kind: 'section', id: section.id } }));
  assert.equal(frame.origin, null);
  const ask = async (body: object) => (await t.app.inject({ method: 'POST', url: '/api/modules/ask', payload: { ticket: frame.ticket, ...body } })).json();
  assert.deepEqual((await ask({ run: 'list' })).value.map((g: any) => [g.name, g.left]), [['Болт', 5]]);
  assert.equal((await ask({ run: 'move', input: { good, kind: 'in', count: 3 } })).value.left, 8);
  assert.match((await ask({ run: 'recountAll' })).error.message, /нет среди actions/);
});
