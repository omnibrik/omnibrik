import assert from 'node:assert/strict';
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import type { Client, TestApp } from './helpers.ts';

// Файлы тестов не должны попасть в data, поэтому папка задаётся до загрузки сервера.
const dir = resolve(import.meta.dirname, `.files-${process.pid}`);
process.env.CRM_DATA = dir;
const { testApp } = await import('./helpers.ts');
const { cleanBases, emptyTrash } = await import('../src/modules/bases/trash.ts');
const { removeLostFiles } = await import('../src/modules/bases/files.ts');
const { on } = await import('../src/core/events.ts');
const { ratesChanged } = await import('../src/core/rates.ts');

let t: TestApp;
let events: string[] = [];
before(async () => {
  t = await testApp();
  on('row', async (_tx, e) => void events.push(e.event));
  await t.sql`insert into settings (key, value) values ('currency', '"USD"')`;
  await t.sql.begin((tx) => ratesChanged(tx));
  await t.settle();
});
after(async () => {
  await t.close();
  rmSync(dir, { recursive: true, force: true });
});

const send = async (c: Client, url: string, name: string, content: string | Uint8Array, type = 'application/octet-stream') => {
  const form = new FormData();
  form.append('file', new Blob([content as never], { type }), name);
  const r = new Response(form);
  const x = await t.app.inject({ method: 'POST', url: `/api${url}`, headers: { cookie: c.cookie, 'x-crm': '1', 'content-type': r.headers.get('content-type')! }, payload: Buffer.from(await r.arrayBuffer()) });
  return { status: x.statusCode, body: x.json() };
};
const download = (c: Client, url: string) => t.app.inject({ url: `/api${url}`, headers: { cookie: c.cookie } });
const f = (field: string, op: string, value?: unknown) => ({ match: 'all', items: [{ id: '1', field, op, value }] });
const ok = <T extends { status: number; body: any }>(r: T) => {
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
};
/** Новая база с полями; возвращает id базы и id полей по названиям. */
const makeBase = async (name: string, fields: { name: string; type: string; [k: string]: unknown }[]) => {
  const { id } = ok(await t.admin.post('/bases', { name }));
  const ids: Record<string, string> = {};
  for (const x of fields) ids[x.name] = ok(await t.admin.post(`/bases/${id}/fields`, x)).id;
  ids['Название'] = ok(await t.admin.get(`/bases/${id}`)).titleField;
  return { id: id as string, ids };
};
const add = async (c: Client, base: string, data: object) => ok(await c.post(`/bases/${base}/rows`, { data })).row;
const grant = async (role: string, base: string, rights: object) =>
  ok(await t.admin.put('/grants', { roleId: await t.id('roles', role), object: 'base', objectId: base, rights: { view: 'none', create: false, edit: 'none', remove: 'none', import: false, export: false, hidden: [], readonly: [], ...rights } }));

test('чужие строки не видны и не меняются по прямому запросу', async () => {
  const orders = await t.id('bases', 'orders');
  const [a, b] = [await t.user({ roles: ['sales'], team: 'Команда 1' }), await t.user({ roles: ['sales'], team: 'Команда 1' })];
  const lead = await t.user({ roles: ['lead'], team: 'Команда 1' });
  const stranger = await t.user({ roles: ['lead'], team: 'Команда 2' });
  const row = await add(a, orders, { ord_buyer: 'Анна' });
  assert.deepEqual([row.ownerId, row.teamId], [a.id, (await t.sql`select team_id from users where id = ${a.id}`)[0].team_id]);
  assert.equal(ok(await b.post(`/bases/${orders}/query`)).total, 0);
  assert.equal(ok(await lead.post(`/bases/${orders}/query`)).total, 1);
  for (const call of [() => b.get(`/rows/${row.id}`), () => b.patch(`/rows/${row.id}`, { version: 1, data: { ord_buyer: 'Б' } }), () => b.del(`/rows/${row.id}`), () => b.get(`/rows/${row.id}/history`), () => b.get(`/rows/${row.id}/comments`), () => b.post(`/rows/${row.id}/comments`, { text: 'x' }), () => stranger.get(`/rows/${row.id}`), () => lead.patch(`/rows/${row.id}`, { version: 1, data: {} })]) {
    assert.equal((await call()).status, 403);
  }
  const bulk = ok(await a.post(`/bases/${orders}/bulk`, { ids: [row.id], action: 'edit', data: { ord_contact: 'tg' } }));
  assert.equal(bulk.done, 1);
  const foreign = ok(await b.post(`/bases/${orders}/bulk`, { ids: [row.id], action: 'edit', data: { ord_contact: 'чужой' } }));
  assert.deepEqual([foreign.done, foreign.failed], [0, 1]);
  assert.deepEqual(ok(await b.get(`/bases/${orders}/lookup?q=`)), []);
  // Право запустить процесс не открывает названия строк базы, к которой у роли нет доступа.
  const outsider = await t.user({ roles: ['junior'] });
  assert.equal((await outsider.get(`/bases/${orders}/lookup?q=`)).status, 403);
  // Связь с чужой строкой не раскрывает её название.
  const deals = await makeBase('Сделки', [{ name: 'Заказ', type: 'link', linkBaseId: orders }]);
  await grant('sales', deals.id, { view: 'all', create: true });
  await add(t.admin, deals.id, { [deals.ids['Название']]: 'Д', [deals.ids['Заказ']]: [row.id] });
  assert.equal(ok(await b.post(`/bases/${deals.id}/query`)).labels[row.id], `№ ${row.no}`);
  assert.equal(ok(await a.post(`/bases/${deals.id}/query`)).labels[row.id], 'Анна');
  assert.equal((await b.post(`/bases/${deals.id}/rows`, { data: { [deals.ids['Название']]: 'x', [deals.ids['Заказ']]: [row.id] } })).status, 400);
});

test('скрытое поле нельзя узнать: ответ, поиск, фильтр, порядок, формула, история и выгрузка', async () => {
  const { id, ids } = await makeBase('Клиенты', [{ name: 'Долг', type: 'number' }, { name: 'Тайна', type: 'text' }, { name: 'Паспорт', type: 'text', personal: true }]);
  const twice = ok(await t.admin.post(`/bases/${id}/fields`, { name: 'Вдвое', type: 'formula', expr: `{${ids['Долг']}} * 2` })).id;
  await grant('lead', id, { view: 'all', create: true, edit: 'all', export: true, hidden: [ids['Долг'], ids['Тайна']], readonly: [ids['Название']] });
  const row = await add(t.admin, id, { [ids['Название']]: 'Ромашка', [ids['Долг']]: 500, [ids['Тайна']]: 'секретик', [ids['Паспорт']]: 'N777' });
  assert.equal(row.data[twice], 1000);
  const lead = await t.user({ roles: ['lead'] });
  const q = (body: object) => lead.post(`/bases/${id}/query`, body);
  assert.deepEqual(ok(await q({})).rows[0].data, { [ids['Название']]: 'Ромашка' });
  assert.equal(ok(await lead.get(`/bases/${id}`)).fields.length, 1);
  for (const word of ['секретик', '500', '1000', 'N777']) assert.equal(ok(await q({ search: word })).total, 0, word);
  assert.equal(ok(await q({ search: 'ромаш' })).total, 1);
  for (const field of [ids['Долг'], ids['Тайна'], ids['Паспорт'], twice]) {
    assert.equal((await q({ filter: f(field, 'filled') })).status, 400);
    assert.equal((await q({ filter: { match: 'any', items: [f(field, 'filled')] } })).status, 400);
    assert.equal((await q({ sort: [{ field }] })).status, 400);
    assert.equal((await q({ group: field })).status, 400);
    assert.equal((await lead.patch(`/rows/${row.id}`, { version: 1, data: { [field]: '1' } })).status, 403);
  }
  assert.deepEqual(ok(await lead.post(`/bases/${id}/totals`, { fields: [ids['Долг'], twice] })), {});
  assert.equal((await lead.patch(`/rows/${row.id}`, { version: 1, data: { [ids['Название']]: 'x' } })).status, 403, 'только чтение');
  ok(await t.admin.patch(`/rows/${row.id}`, { version: 1, data: { [ids['Тайна']]: 'новая' } }));
  const history = ok(await lead.get(`/rows/${row.id}/history`)).items;
  assert.deepEqual(history.map((h: any) => [h.event, h.changes.length]), [['create', 1]]);
  const csv = await lead.post(`/bases/${id}/export`, { format: 'csv' });
  assert.ok(csv.body.includes('Ромашка') && !/секретик|новая|500|N777|Тайна/.test(csv.body));
  // Удалённое поле с личными данными тоже не должно всплыть.
  ok(await t.admin.del(`/fields/${ids['Паспорт']}`));
  assert.ok(!JSON.stringify(ok(await t.admin.post(`/bases/${id}/query`, {}))).includes('N777'));
});

test('два человека правят одну строку: второй получает понятный отказ', async () => {
  const { id, ids } = await makeBase('Правки', []);
  const row = await add(t.admin, id, { [ids['Название']]: 'А' });
  const save = (name: string) => t.admin.patch(`/rows/${row.id}`, { version: 1, data: { [ids['Название']]: name } });
  const both = await Promise.all([save('Б'), save('В')]);
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
  assert.match(both.find((r) => r.status === 409)!.body.error.message, /уже изменил кто-то другой/);
});

test('смена типа: предпросмотр честно считает потери, применение переносит', async () => {
  const { id, ids } = await makeBase('Смена типа', [{ name: 'Сумма', type: 'text' }, { name: 'Статус', type: 'text' }]);
  const { Сумма: sum, Статус: status, Название: name } = ids;
  for (const [a, b] of [['1 500,50', 'новый'], ['100', 'Готов'], ['договорная', 'Новый'], [null, null]]) await add(t.admin, id, { [name]: 'x', [sum]: a, [status]: b });
  const seen = ok(await t.admin.post(`/fields/${sum}/convert`, { type: 'money' }));
  assert.deepEqual([seen.total, seen.ok, seen.lost, seen.samples[0].from], [3, 2, 1, 'договорная']);
  assert.equal(ok(await t.admin.get(`/bases/${id}`)).fields.find((x: any) => x.id === sum).type, 'text', 'предпросмотр ничего не меняет');
  assert.equal((await t.admin.post(`/fields/${sum}/convert`, { type: 'money', apply: true, lost: 0 })).status, 409, 'потерь больше, чем человек видел');
  ok(await t.admin.post(`/fields/${sum}/convert`, { type: 'money', apply: true, lost: 1 }));
  const list = ok(await t.admin.post(`/bases/${id}/query`, { sort: [{ field: '@no' }] })).rows;
  assert.deepEqual(list.map((r: any) => r.data[sum]), [150_050, 10_000, undefined, undefined]);

  const made = ok(await t.admin.post(`/fields/${status}/convert`, { type: 'list', autoOptions: true, apply: true }));
  assert.deepEqual([made.lost, made.newOptions.length], [0, 2]);
  const options = ok(await t.admin.get(`/bases/${id}`)).fields.find((x: any) => x.id === status).options;
  // Вариант, который стоит в строках, нельзя убрать молча.
  const left = options.slice(1);
  const refused = await t.admin.patch(`/fields/${status}`, { options: left });
  assert.deepEqual([refused.status, refused.body.error.code], [409, 'option_used']);
  ok(await t.admin.patch(`/fields/${status}`, { options: left, replace: { [options[0].id]: left[0].id } }));
  assert.equal(ok(await t.admin.post(`/bases/${id}/query`, { filter: f(status, 'eq', left[0].id) })).total, 3);
});

test('смена валюты поля не меняет сами суммы', async () => {
  const { id, ids } = await makeBase('Цены', [{ name: 'Цена', type: 'money' }, { name: 'Валюта', type: 'currency' }]);
  const { Цена: price, Валюта: cur, Название: name } = ids;
  await add(t.admin, id, { [name]: 'а', [price]: '1500,50', [cur]: 'USDT' });
  await add(t.admin, id, { [name]: 'б', [price]: '0,07' });
  const query = async () => ok(await t.admin.post(`/bases/${id}/query`, { sort: [{ field: '@no' }] })).rows.map((r: any) => r.data[price]);
  assert.deepEqual(await query(), [150_050, 7]);
  assert.equal((await t.admin.patch(`/fields/${price}`, { currency: 'BTC' })).status, 400, 'без предпросмотра валюту не сменить');
  const set = async (o: object) => ok(await t.admin.post(`/fields/${price}/convert`, { type: 'money', apply: true, ...o }));
  assert.equal((await set({ currencyField: cur })).lost, 0);
  assert.deepEqual(await query(), [1_500_500_000, 7], 'у USDT шесть знаков, без выбора осталась основная валюта');
  assert.deepEqual(ok(await t.admin.post(`/bases/${id}/totals`, { fields: [price] }))[price], [{ currency: 'USD', sum: 7 }, { currency: 'USDT', sum: 1_500_500_000 }]);
  const mixed = ok(await t.admin.post(`/bases/${id}/fields`, { name: 'Доля', type: 'formula', expr: `{${price}} / 2`, resultType: 'number' })).id;
  assert.deepEqual(ok(await t.admin.post(`/bases/${id}/totals`, { fields: [mixed] })), {}, 'числа из разных валют не складываются');
  assert.equal((await t.admin.del(`/fields/${cur}`)).status, 400, 'валюта нужна сумме');
  await set({ currency: 'USD' });
  assert.deepEqual(await query(), [150_050, 7]);
});

test('импорт: дубли в трёх режимах, ошибки по строкам, 1251, валюты и новые поля', async () => {
  const { id, ids } = await makeBase('Импорт', [{ name: 'Телефон', type: 'phone' }, { name: 'Город', type: 'list', options: [{ label: 'Осло' }, { label: 'Рим' }] }, { name: 'Валюта', type: 'currency' }]);
  const { Название: name, Телефон: phone } = ids;
  const sum = ok(await t.admin.post(`/bases/${id}/fields`, { name: 'Сумма', type: 'money', currencyField: ids['Валюта'] })).id;
  await add(t.admin, id, { [name]: 'Старый', [phone]: '+12010000001' });
  const text = 'Название;Телефон;Город;Сумма;Валюта;Заметка\r\n"Анна ""А""";+1 201 000-00-01;Осло;0,015;BTC;один\r\nБорис;+1 201 000-00-02;рим;1 500,50;usd;два\r\nВера;+12010000002;;20;$;\r\nГ;не телефон;Париж;5;USD;x\r\n';
  const cp1251 = Uint8Array.from([...text].map((c) => (c >= 'А' && c <= 'я' ? c.charCodeAt(0) - 0x350 : c.charCodeAt(0))));
  const upload = async () => {
    const x = ok(await send(t.admin, `/bases/${id}/import`, 'клиенты.csv', cp1251));
    assert.deepEqual([x.total, x.columns.slice(0, 5).map((c: any) => c.fieldId)], [4, [name, phone, ids['Город'], sum, ids['Валюта']]]);
    return { id: x.id, columns: [...x.columns.filter((c: any) => c.fieldId).map((c: any) => ({ index: c.index, fieldId: c.fieldId }))] };
  };
  const wait = async (importId: string) => {
    for (let i = 0; i < 200; i++) {
      const x = ok(await t.admin.get(`/imports/${importId}`));
      if (x.status !== 'running') return x;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error('Импорт не закончился');
  };
  const first = await upload();
  const check = async (mode: string) => {
    const r = ok(await t.admin.post(`/imports/${first.id}/check`, { columns: first.columns, mode, dedupe: phone }));
    return [r.create, r.update, r.skip, r.errorCount];
  };
  assert.deepEqual(await check('create'), [3, 0, 0, 1]);
  assert.deepEqual(await check('skip'), [1, 0, 2, 1]);
  assert.deepEqual(await check('update'), [1, 1, 1, 1]);
  assert.equal(ok(await t.admin.post(`/bases/${id}/query`)).total, 1, 'проверка ничего не пишет');

  await t.settle();
  events = [];
  const plan = { columns: [...first.columns, { index: 5, create: { name: 'Заметка', type: 'text' } }], mode: 'update', dedupe: phone };
  const twice = await Promise.all([t.admin.post(`/imports/${first.id}/run`, plan), t.admin.post(`/imports/${first.id}/run`, plan)]);
  assert.deepEqual(twice.map((r) => r.status).sort(), [200, 409], 'двойное нажатие переносит один раз');
  const done = await wait(first.id);
  assert.deepEqual([done.status, done.report.created, done.report.updated, done.report.errorCount], ['done', 1, 1, 1]);
  assert.deepEqual(done.report.errors.map((e: any) => [e.line, e.column]), [[5, 'Телефон'], [5, 'Город']]);
  await t.settle();
  assert.deepEqual(events.sort(), ['change', 'create']);
  const rows = ok(await t.admin.post(`/bases/${id}/query`, { sort: [{ field: '@no' }] })).rows;
  assert.deepEqual(rows.map((r: any) => [r.data[name], r.data[sum], r.data[ids['Валюта']]]), [['Анна "А"', 1_500_000, 'BTC'], ['Вера', 2000, 'USD']]);

  events = [];
  const quiet = await upload();
  ok(await t.admin.post(`/imports/${quiet.id}/run`, { columns: quiet.columns, mode: 'create', silent: true }));
  assert.equal((await wait(quiet.id)).report.created, 3);
  await t.settle();
  assert.deepEqual(events, [], 'процессы не запускались');
});

test('выгрузка обезвреживает формулы, xlsx читается обратно', async () => {
  const { id, ids } = await makeBase('Выгрузка', [{ name: 'Сумма', type: 'money', currency: 'USDT' }, { name: 'Дата', type: 'date' }]);
  await add(t.admin, id, { [ids['Название']]: '=HYPERLINK("http://x")', [ids['Сумма']]: '-12,5', [ids['Дата']]: '2026-03-05' });
  const csv = (await t.admin.post(`/bases/${id}/export`, { format: 'csv' })).body as string;
  assert.match(csv, /"'=HYPERLINK\(""http:\/\/x""\)";-12,5;USDT;05\.03\.2026/);
  const x = await t.app.inject({ method: 'POST', url: `/api/bases/${id}/export`, headers: { cookie: t.admin.cookie, 'x-crm': '1' }, payload: { format: 'xlsx' } });
  const back = ok(await send(t.admin, `/bases/${id}/import`, 'x.xlsx', x.rawPayload));
  assert.deepEqual(back.columns.slice(0, 5).map((c: any) => [c.name, c.samples[0]]), [['№', '1'], ['Название', '=HYPERLINK("http://x")'], ['Сумма', '-12.5'], ['Сумма, валюта', 'USDT'], ['Дата', '2026-03-05']]);
  const [log] = await t.sql`select data from audit_log where action = 'export' and entity_id = ${id} order by id desc limit 1`;
  assert.equal(log.data.rows, 1);
  const lead = await t.user({ roles: ['lead'] });
  await grant('lead', id, { view: 'all' });
  assert.equal((await lead.post(`/bases/${id}/export`, { format: 'csv' })).status, 403);
});

test('файлы: чужой не скачать и не присвоить, брошенный удаляется', async () => {
  const { id, ids } = await makeBase('Файлы', [{ name: 'Документ', type: 'file' }]);
  await grant('sales', id, { view: 'own', create: true, edit: 'own' });
  await grant('lead', id, { view: 'all' });
  const [owner, thief, lead] = [await t.user({ roles: ['sales'] }), await t.user({ roles: ['sales'] }), await t.user({ roles: ['lead'] })];
  const file = ok(await send(owner, '/files', '../../договор.html', '<script>alert(1)</script>', 'text/html'));
  assert.equal(file.name, 'договор.html');
  assert.equal((await download(lead, `/files/${file.id}`)).statusCode, 404, 'ещё не прикреплён');
  assert.equal((await thief.post(`/bases/${id}/rows`, { data: { [ids['Название']]: 'кража', [ids['Документ']]: [file.id] } })).status, 400);
  const row = await add(owner, id, { [ids['Название']]: 'мой', [ids['Документ']]: [file.id] });
  assert.equal((await download(thief, `/files/${file.id}`)).statusCode, 404);
  const got = await download(lead, `/files/${file.id}`);
  assert.deepEqual([got.statusCode, got.headers['x-content-type-options'], got.headers['content-type']], [200, 'nosniff', 'application/octet-stream']);
  assert.match(String(got.headers['content-disposition']), /^attachment/);
  const svg = ok(await send(owner, '/files', 'a.svg', '<svg/>', 'image/svg+xml'));
  assert.match(String((await download(owner, `/files/${svg.id}`)).headers['content-disposition']), /^attachment/);
  assert.equal((await send(owner, '/files', 'big.bin', new Uint8Array(26 * 1024 * 1024))).status, 413);
  assert.equal((await send(owner, '/files', 'ok.bin', new Uint8Array(6 * 1024 * 1024))).status, 200);

  // Файл, который прикрепил движок процессов, отметки не имеет, но удалять его нельзя.
  await t.sql`update files set used_at = null, created_at = now() - interval '2 days'`;
  await removeLostFiles(t.sql);
  assert.deepEqual((await t.sql`select name from files`).map((x) => x.name), ['договор.html']);
  assert.equal(readdirSync(resolve(dir, 'files'), { recursive: true, withFileTypes: true }).filter((x) => x.isFile() && !x.name.endsWith('.json')).length >= 1, true);

  ok(await owner.get(`/rows/${row.id}`));
  ok(await t.admin.del(`/rows/${row.id}`));
  await t.sql`update rows set deleted_at = now() - interval '31 days' where id = ${row.id}`;
  await emptyTrash(t.sql);
  await removeLostFiles(t.sql);
  assert.deepEqual([(await t.sql`select 1 from rows where id = ${row.id}`).length, (await t.sql`select 1 from files where id = ${file.id}`).length], [0, 0]);
  assert.equal(existsSync(dir), true);
});

test('корзина, личные данные в журнале и защищённая база сотрудников', async () => {
  const staff = await t.id('bases', 'staff');
  const hr = await t.user({ roles: ['hr'], team: 'Команда 3' });
  const lead = await t.user({ roles: ['lead'], team: 'Команда 3' });
  const row = await add(hr, staff, { st_name: 'Иван', st_rate: '1000', st_phone: '+12015554433' });
  for (let i = 0; i < 3; i++) ok(await hr.get(`/rows/${row.id}`));
  assert.equal(ok(await lead.get(`/rows/${row.id}`)).row.data.st_rate, undefined);
  const log = await t.sql`select user_id from audit_log where action = 'view_personal' and entity_id = ${row.id}`;
  assert.deepEqual(log.map((x) => x.user_id), [hr.id], 'одна запись на несколько обновлений экрана, просмотр без личных полей не пишется');
  assert.equal((await t.admin.del('/fields/st_rate')).status, 400);
  assert.equal((await t.admin.del(`/bases/${staff}`)).status, 400);
  assert.equal((await lead.del(`/rows/${row.id}`)).status, 403);
  ok(await hr.del(`/rows/${row.id}`));
  assert.equal((await hr.get(`/rows/${row.id}`)).status, 404);
  assert.equal(ok(await hr.get(`/bases/${staff}/trash`)).rows[0].title, 'Иван');
  assert.equal((await lead.post(`/rows/${row.id}/restore`)).status, 403);
  ok(await hr.post(`/rows/${row.id}/restore`));
  await cleanBases(t.sql);
  assert.equal(ok(await hr.get(`/rows/${row.id}`)).title, 'Иван');
});

test('поля и формулы: круг, личная зависимость, пересчёт, копия базы', async () => {
  const { id, ids } = await makeBase('Формулы', [{ name: 'А', type: 'number' }, { name: 'Личное', type: 'number', personal: true }]);
  const row = await add(t.admin, id, { [ids['Название']]: 'x', [ids['А']]: 10, [ids['Личное']]: 3 });
  const one = ok(await t.admin.post(`/bases/${id}/fields`, { name: 'Раз', type: 'formula', expr: `{${ids['А']}} + 1` }));
  const two = ok(await t.admin.post(`/bases/${id}/fields`, { name: 'Два', type: 'formula', expr: `{${one.id}} * {${ids['Личное']}}` }));
  assert.equal(two.personal, true);
  const data = async () => ok(await t.admin.get(`/rows/${row.id}`)).row.data;
  assert.deepEqual([(await data())[one.id], (await data())[two.id]], [11, 33], 'новая формула посчитана у старых строк');
  assert.match((await t.admin.patch(`/fields/${one.id}`, { expr: `{${two.id}}` })).body.error.message, /сама на себя/);
  assert.match((await t.admin.patch(`/fields/${one.id}`, { expr: '1 +' })).body.error.message, /не закончена/);
  ok(await t.admin.patch(`/fields/${one.id}`, { expr: `{${ids['А']}} * 2` }));
  assert.deepEqual([(await data())[one.id], (await data())[two.id]], [20, 60]);
  assert.match((await t.admin.del(`/fields/${ids['А']}`)).body.error.message, /нужно формуле/);
  const copy = ok(await t.admin.post('/bases', { name: 'Копия', copyFrom: id }));
  const fields = ok(await t.admin.get(`/bases/${copy.id}`)).fields;
  const by = (n: string) => fields.find((x: any) => x.name === n);
  const twin = await add(t.admin, copy.id, { [by('Название').id]: 'y', [by('А').id]: 5, [by('Личное').id]: 1 });
  assert.deepEqual([twin.data[by('Раз').id], twin.data[by('Два').id]], [10, 10]);
  const lead = await t.user({ roles: ['lead'] });
  assert.equal((await lead.post('/bases', { name: 'x' })).status, 403);
  assert.equal((await lead.patch(`/fields/${one.id}`, { name: 'x' })).status, 403);
});
