// Жизнь модуля: подпись, обновление с согласием, правки людей, прошлая версия, удаление и каталог.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { newAuthor, signFile } from '../src/modules/plugins/sign.ts';
import { done, fails, file, json, ok, put, right, serve, testApp, type TestApp } from './plugins-kit.ts';

let t: TestApp;
before(async () => {
  t = await testApp({ empty: true });
});
after(() => done(t));

const goods = (fields: object = {}, more: object = {}) => ({ bases: { goods: { name: 'Товары', title: 'name', fields: { name: { name: 'Название', type: 'text', required: true }, price: { name: 'Цена', type: 'money' }, ...fields }, ...more } } });
const preview = (f: object, more: object = {}) => t.admin.post('/modules/preview', { file: f, ...more });
const baseOf = async (code: string) => (await t.sql<{ id: string }[]>`select o.object_id as id from plugin_objects o join plugins p on p.id = o.plugin_id where p.code = ${code} and o.part = 'bases'`)[0].id;
const fieldsOf = async (base: string) => Object.fromEntries((await t.sql<{ id: string; name: string; archived: boolean }[]>`select id, name, archived_at is not null as archived from fields where base_id = ${base} order by position`).map((f) => [f.name, f]));

test('подменённый файл, чужое имя, __proto__, лишнее свойство и огромный файл отклоняются', async () => {
  const [author, thief] = [newAuthor(), newAuthor()];
  const good = signFile(file({ id: 'test.signed' }), author);
  assert.equal((await put(t, good)).sign, 'ok');
  await fails(preview({ ...good, about: 'Подменили' }), 400, /Подпись не сходится/);
  await fails(preview({ ...good, sign: { ...good.sign, key: thief.key } }), 400, /Подпись не сходится/);
  // Верная подпись, но другого автора: это не обновление, а чужой файл с тем же именем.
  await fails(preview(signFile(file({ id: 'test.signed', version: '1.1.0' }), thief)), 400, /подписан другим автором/);
  await fails(preview(file({ id: 'test.signed', version: '1.1.0' })), 400, /в этом файле подписи нет/);
  assert.equal((await ok(preview(signFile(file({ id: 'test.signed', version: '1.1.0' }), author)))).sameAuthor, true);

  await fails(t.admin.post('/modules/preview', { file: '{"format":1,"id":"test.proto","__proto__":{"admin":true}}' }), 400, /запрещённое имя «__proto__»/);
  await fails(preview(file({ config: { bases: { constructor: {} } } })), 400, /запрещённое имя/);
  await fails(preview(file({ admin: true })), 400, /незнакомое свойство admin/);
  await fails(preview(file({ id: '../../etc' })), 400, /Имя модуля/);
  await fails(preview(file({ code: 'x'.repeat(1_100_000) })), 413);
  await fails(preview(file({ rights: [right('config', 'write')] })), 400, /модулю не дают/);
  await fails(preview(file({ crm: '99.0.0' })), 400, /не ниже 99\.0\.0/);
  await fails(preview(file({ format: 2 })), 400, /более новой CRM/);
  await fails(preview(file({ config: { signin: {} } })), 400, /в модуле быть не может/);
  await fails(preview(file({ code: 'export const x = 1', check: { fn: 'go' } })), 400, /нет функций: go/);
});

test('новое право ждёт согласия, сужение действует сразу, правки людей остаются', async () => {
  const one = file({ id: 'test.update', config: goods(), rights: [right('bases', 'write', 'own'), right('people', 'read')] });
  await fails(t.admin.post('/modules', { file: one }), 409, /после согласия/);
  await put(t, one);
  const base = await baseOf('test.update');
  let f = await fieldsOf(base);
  const row = (await ok(t.admin.post(`/bases/${base}/rows`, { data: { [f['Название'].id]: 'Болт', [f['Цена'].id]: '100' } }))).row.id;
  // Человек переименовал поле и саму базу.
  await ok(t.admin.patch(`/fields/${f['Цена'].id}`, { name: 'Цена закупки' }));

  // Меньше прав: без вопросов, и действует сразу.
  const two = file({ id: 'test.update', version: '1.1.0', config: goods({ price: { name: 'Цена продажи', type: 'money' }, code: { name: 'Артикул', type: 'text' } }), rights: [right('bases', 'write', 'own')] });
  const p = await ok(preview(two));
  assert.equal(p.consent, false);
  assert.equal(p.dropped.length, 1);
  assert.deepEqual(p.kept.map((k: any) => k.lines), [['Поле «Цена закупки»: name']]);
  assert.equal((await ok(t.admin.post('/modules', { file: two, stamp: p.stamp }))).waiting, false);
  f = await fieldsOf(base);
  assert.ok(f['Цена закупки'], 'переименование человека осталось');
  assert.ok(f['Артикул'], 'новое поле появилось');
  const grants = async () => (await t.sql<{ object: string }[]>`select g.object || ':' || g.object_id as object from grants g join plugins p on p.role_id = g.role_id where p.code = 'test.update'`).map((g) => g.object);
  assert.deepEqual(await grants(), [`base:${base}`]);

  // Больше прав: прежняя версия работает, новая ждёт, администратор видит уведомление.
  const three = file({ id: 'test.update', version: '1.2.0', config: goods({ code: { name: 'Артикул', type: 'text' } }), rights: [right('bases', 'write', 'own'), right('inbox', 'read')], hosts: [{ host: 'api.example.com', why: 'Проверка' }] });
  assert.equal((await ok(t.admin.post('/modules', { file: three }))).waiting, true);
  let card = await ok(t.admin.get('/modules/test.update'));
  assert.deepEqual([card.version, card.pending], ['1.1.0', '1.2.0']);
  assert.deepEqual(await grants(), [`base:${base}`]);
  assert.equal((await t.sql`select 1 from notifications where text like '%просит больше прав%'`).length, 1);
  const wait = await ok(t.admin.post('/modules/preview', { pending: 'test.update' }));
  assert.deepEqual([wait.rights.map((r: any) => r.fresh), wait.hosts.map((h: any) => h.fresh)], [[false, true], [true]]);
  await fails(t.admin.post('/modules', { pending: 'test.update', consent: true, stamp: 'чужой' }), 409, /система изменилась/);
  await ok(t.admin.post('/modules', { pending: 'test.update', consent: true, stamp: wait.stamp }));
  card = await ok(t.admin.get('/modules/test.update'));
  assert.deepEqual([card.version, card.pending], ['1.2.0', null]);

  // Прошлая версия возвращается тем же путём, а версию модуля вместо своей правки берут отдельно.
  await fails(preview(two), 409, /версия новее/);
  const back = await ok(t.admin.post('/modules/test.update/revert', { version: '1.1.0', dry: true, take: p.kept.map((k: any) => k.path) }));
  await ok(t.admin.post('/modules/test.update/revert', { version: '1.1.0', stamp: back.preview.stamp, take: p.kept.map((k: any) => k.path) }));
  assert.equal((await ok(t.admin.get('/modules/test.update'))).version, '1.1.0');
  assert.deepEqual(Object.values((await t.sql<{ data: any }[]>`select data from rows where id = ${row}`)[0].data).slice(0, 1), ['Болт']);
});

test('не администратор модули не ставит, а настраивает только с правом на настройки', async () => {
  const [r] = await t.sql<{ id: string }[]>`insert into roles (key, name) values ('setup', 'Настройщик') returning id`;
  await t.sql`insert into grants (role_id, object, object_id, rights) values (${r.id}, 'cap', 'settings', 'true')`;
  const [setup, nobody] = [await t.user({ roles: ['setup'] }), await t.user({ roles: [] })];
  await put(t, file({ id: 'test.setup', config: goods(), rights: [right('bases', 'read', 'chosen')], settings: [{ id: 'n', name: 'Число', kind: 'number', default: 1 }, { id: 'base', name: 'База', kind: 'base' }] }));
  await fails(setup.post('/modules', { file: file({ id: 'test.sneak' }), consent: true }), 403);
  await fails(setup.del('/modules/test.setup'), 403);
  await ok(setup.put('/modules/test.setup/settings', { values: { n: 5 } }));
  // Выбрать базу значит открыть её модулю: это решает администратор.
  await fails(setup.put('/modules/test.setup/settings', { values: { base: await baseOf('test.setup') } }), 403, /ставит администратор/);
  await fails(setup.put('/modules/test.setup/settings', { values: { нет: 1 } }), 400);
  for (const url of ['/modules', '/modules/test.setup', '/modules/test.setup/runs']) await fails(nobody.get(url), 403);
  assert.deepEqual(await ok(nobody.get('/modules/spots')), { buttons: [], panels: [] });
});

test('удаление не трогает данные и чужую настройку, а повторная установка подхватывает прежнюю базу', async () => {
  const [before] = await t.sql<{ n: number }[]>`select count(*)::int as n from bases where archived_at is null`;
  const f = file({ id: 'test.gone', settings: [{ id: 'key', name: 'Ключ', kind: 'secret' }], config: { ...goods(), kinds: { g: { name: 'Склад' } }, processes: { p: { name: 'Приёмка', kind: 'kinds.g', published: true, def: { start: { kind: 'button' }, form: [], title: 'Приёмка', teams: null, steps: [{ id: 'n', kind: 'notify', who: { kind: 'starter' }, text: 'Принято' }] } } } } });
  await put(t, f);
  await ok(t.admin.put('/modules/test.gone/settings', { secrets: { key: 'gone-secret' } }));
  const base = await baseOf('test.gone');
  const name = (await fieldsOf(base))['Название'].id;
  await ok(t.admin.post(`/bases/${base}/rows`, { data: { [name]: 'Гайка' } }));
  const plan = await ok(t.admin.get('/modules/test.gone/removal'));
  assert.deepEqual([plan.gone.map((x: any) => x.name), plan.stays.map((x: any) => [x.name, x.rows])], [['Приёмка'], [['Товары', 1]]]);
  await ok(t.admin.del('/modules/test.gone', { bases: [] }));
  assert.equal((await t.sql`select 1 from rows where base_id = ${base} and deleted_at is null`).length, 1);
  assert.equal((await t.sql`select 1 from bases where id = ${base} and archived_at is null`).length, 1);
  assert.equal((await t.sql`select 1 from processes where name = 'Приёмка' and archived_at is null`).length, 0);
  assert.equal((await t.sql`select 1 from plugin_secrets s join plugins p on p.id = s.plugin_id where p.code = 'test.gone'`).length, 0);
  assert.equal((await t.sql<{ status: string }[]>`select u.status from users u join plugins p on p.user_id = u.id where p.code = 'test.gone'`)[0].status, 'dismissed');
  assert.equal((await t.sql<{ n: number }[]>`select count(*)::int as n from bases where archived_at is null`)[0].n, before.n + 1, 'остальные базы на месте');
  assert.ok(!(await ok(t.admin.get('/modules'))).items.some((x: any) => x.id === 'test.gone'));
  await fails(t.admin.get('/modules/test.gone'), 404);

  await put(t, f);
  assert.equal(await baseOf('test.gone'), base, 'та же база, а не вторая такая же');
  await ok(t.admin.del('/modules/test.gone', { bases: (await ok(t.admin.get('/modules/test.gone/removal'))).stays.map((x: any) => x.path) }));
  assert.equal((await t.sql`select 1 from bases where id = ${base} and archived_at is not null`).length, 1, 'базу попросили убрать: она в корзине');
});

test('каталог: без адреса наружу ничего не уходит, а файл по адресу ставится таким, каким его показали', async (x) => {
  const f = file({ id: 'test.catalog', version: '2.0.0' });
  const shelf = await serve((req, res) => (req.path === '/list.json' ? json(res, 200, { modules: [{ id: 'test.catalog', name: { ru: 'Из каталога', en: 'From catalog' }, version: '2.0.0', author: 'Автор', url: 'one.json' }, { id: 'сломанная запись' }] }) : json(res, 200, f)));
  x.after(() => shelf.close());
  assert.deepEqual((await ok(t.admin.get('/modules/catalog'))).items, []);
  assert.equal(shelf.seen.length, 0);
  await fails(t.admin.put('/modules/rules', { catalog: 'http://example.com/list.json' }), 400, /https/);
  await ok(t.admin.put('/modules/rules', { catalog: `${shelf.url}/list.json` }));
  const { items } = await ok(t.admin.get('/modules/catalog'));
  assert.deepEqual(items.map((i: any) => [i.id, i.name, i.url, i.installed]), [['test.catalog', 'Из каталога', `${shelf.url}/one.json`, null]]);
  const p = await ok(t.admin.post('/modules/preview', { url: items[0].url }));
  f.about = 'Подменили между показом и установкой';
  await fails(t.admin.post('/modules', { url: items[0].url, consent: true, stamp: p.stamp }), 409);
  f.about = 'Модуль для проверки';
  await ok(t.admin.post('/modules', { url: items[0].url, consent: true, stamp: p.stamp }));
  assert.equal((await ok(t.admin.get('/modules/catalog'))).items[0].installed, '2.0.0');
  // Адрес каталога переезжает вместе с остальной настройкой.
  const doc = await ok(t.admin.post('/config/export', { pick: ['modules'] }));
  assert.equal(doc.parts.modules.catalog, `${shelf.url}/list.json`);
  await ok(t.admin.put('/modules/rules', { catalog: null }));
  const plan = await ok(t.admin.post('/config/plan', { doc }));
  await ok(t.admin.post('/config/apply', { doc, stamp: plan.stamp }));
  assert.equal((await ok(t.admin.get('/modules'))).rules.catalog, `${shelf.url}/list.json`);
  await ok(t.admin.put('/modules/rules', { catalog: null }));
});

test('форма процесса модуля берёт свободное время только из его собственной базы', async () => {
  const slot = (same: string) => ({ id: 'at', name: 'Время', type: 'datetime', required: true, slot: { same } });
  const visits = { name: 'Приём', title: 'text', fields: { text: { name: 'О чём', type: 'text' }, at: { name: 'Время', type: 'datetime', slot: { minutes: 60, gap: 0, hours: [{ days: [1, 2, 3, 4, 5], from: '08:00', to: '20:00' }], notice: 0, ahead: 60, cancel: 0 } } } };
  const f = (same: string) => file({ id: 'test.visits', config: { bases: { visits }, kinds: { v: { name: 'Приём' } }, processes: { p: { name: 'Записаться', kind: 'kinds.v', published: true, def: { start: { kind: 'button' }, form: [slot(same)], title: 'Приём', teams: null, steps: [{ id: 'n', kind: 'notify', who: { kind: 'starter' }, text: 'Записали' }] } } } } });
  // База компании с тем же ключом, что у модуля.
  await put(t, { ...f('bases.visits.at'), id: 'test.before' });
  const p = await put(t, f('bases.visits.at'));
  assert.ok(p.changes.some((c: any) => c.path === 'bases.visits_2'), JSON.stringify(p.changes.map((c: any) => c.path)));
  const doc = await ok(t.admin.post('/config/export', {}));
  assert.deepEqual(Object.values(doc.parts.processes).filter((x: any) => x.name === 'Записаться').map((x: any) => x.def.form[0].slot.same), ['bases.visits.at', 'bases.visits_2.at']);
  const seen = await ok(preview({ ...f('bases.goods.price'), id: 'test.peek' }));
  assert.match(seen.problems.join(), /ссылается на «bases\.goods», а это не объект модуля/);
});
