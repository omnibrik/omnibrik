// Слово, за которым стоит ссылка: имя в строке остаётся именем, а нажатие открывает адрес из соседнего поля.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import ExcelJS from 'exceljs';
import type { ConfigDoc, Plan } from '@crm/shared/config/doc';
import { hrefOf, mayLead, type FieldDef } from '@crm/shared/fields';
import { hire, openBase, role } from './accept-kit.ts';
import { agent } from './agent-kit.ts';
import { everythingAllowed, makeKey } from './api-kit.ts';
import { makeBase, ok, testApp, type Client, type TestApp } from './bricks-kit.ts';

let t: TestApp;
let empty: TestApp;
before(async () => {
  [t, empty] = await Promise.all([testApp(), testApp({ empty: true })]);
});
after(async () => {
  await t?.close();
  await empty?.close();
});
const fieldsOf = async (base: string, who: Client = t.admin): Promise<FieldDef[]> => (await ok(who.get(`/bases/${base}`))).fields;
const field = async (base: string, id: string): Promise<FieldDef> => (await fieldsOf(base)).find((f) => f.id === id)!;
const named = async (base: string, name: string): Promise<FieldDef> => (await fieldsOf(base)).find((f) => f.name === name)!;
const page = 'https://example.com/anna';

test('ссылку берут из соседнего поля вида «Ссылка», остальное не подходит', async () => {
  const b = await makeBase(t, { Имя: { type: 'text' }, Профиль: { type: 'url' }, Почта: { type: 'email' }, Номер: { type: 'number' } });
  const set = (name: keyof typeof b.f, body: object) => t.admin.patch(`/fields/${b.f[name]}`, body);
  await ok(set('Имя', { urlField: b.f.Профиль }));
  await ok(set('Номер', { urlField: b.f.Профиль }));
  assert.deepEqual([(await field(b.id, b.f.Имя)).urlField, (await field(b.id, b.f.Номер)).urlField], [b.f.Профиль, b.f.Профиль]);
  for (const wrong of [b.f.Почта, b.f.Имя, 'нет такого']) {
    const r = await set('Имя', { urlField: wrong });
    assert.deepEqual([r.status, r.body.error.fields], [400, { urlField: 'Выберите поле со ссылкой' }], wrong);
  }
  // У почты нажатие уже занято: оно открывает письмо.
  await ok(set('Почта', { urlField: b.f.Профиль }));
  assert.equal((await field(b.id, b.f.Почта)).urlField, undefined);
  await ok(set('Номер', { urlField: null }));
  assert.equal((await field(b.id, b.f.Номер)).urlField, undefined);

  // Новое поле сразу с настройкой, а при копии базы ссылка ведёт на поле копии.
  const { id } = await ok(t.admin.post(`/bases/${b.id}/fields`, { name: 'Город', type: 'list', options: [{ label: 'Рим' }], urlField: b.f.Профиль }));
  assert.equal((await field(b.id, id)).urlField, b.f.Профиль);
  const copy = (await ok(t.admin.post('/bases', { name: 'Копия', copyFrom: b.id }))).id;
  const [name, profile] = [await named(copy, 'Имя'), await named(copy, 'Профиль')];
  assert.ok(profile.id !== b.f.Профиль && name.urlField === profile.id);

  // Поле со ссылкой удалили или сменили ему вид: всё остальное меняется как обычно, а настройка снимается.
  await ok(t.admin.del(`/fields/${b.f.Профиль}`));
  await ok(set('Имя', { name: 'Имя и фамилия', urlField: b.f.Профиль }));
  assert.deepEqual([(await field(b.id, b.f.Имя)).name, (await field(b.id, b.f.Имя)).urlField], ['Имя и фамилия', undefined]);
  await ok(t.admin.post(`/fields/${profile.id}/convert`, { type: 'text', apply: true }));
  assert.equal(hrefOf(await named(copy, 'Имя'), 'Анна', { [profile.id]: 'просто текст' }), null);
});

test('нажатие открывает только настоящий адрес и только у заполненного значения', () => {
  const f: FieldDef = { id: 'n', name: 'Имя', type: 'text', urlField: 'u' };
  assert.equal(hrefOf(f, 'Анна', { u: page }), page);
  for (const u of ['javascript:alert(1)', 'data:text/html,x', '//example.com', 'example.com', 'https://a b', '', null, 5]) assert.equal(hrefOf(f, 'Анна', { u } as never), null, String(u));
  assert.deepEqual([hrefOf(f, '', { u: page }), hrefOf(f, undefined, { u: page }), hrefOf(f, 'Анна', {}), hrefOf(f, 'Анна')], [null, null, null, null]);
  assert.equal(hrefOf({ id: 'u', name: 'Сайт', type: 'url' }, page), page);
  assert.equal(hrefOf({ ...f, type: 'phone' }, '+12025550147', { u: page }), null);
  assert.equal(hrefOf({ ...f, type: 'number' }, 0, { u: page }), page, 'ноль это тоже значение');
  assert.deepEqual([mayLead({ type: 'secret' }), mayLead({ type: 'text', mask: 2 }), mayLead({ type: 'formula', resultType: 'text' }), mayLead({ type: 'list' })], [false, false, true, true]);
});

test('сводное поле помнит, что открывает нажатие и складывать ли его, когда меняется связанная база', async () => {
  const people = await makeBase(t, { Имя: { type: 'text' }, Профиль: { type: 'url' } });
  const orders = await makeBase(t, { Клиент: { type: 'link', linkBaseId: people.id }, Сумма: { type: 'number' } });
  const { id } = await ok(t.admin.post(`/bases/${people.id}/fields`, { name: 'Заказано', type: 'rollup', via: orders.f.Клиент, back: true, op: 'max', of: orders.f.Сумма, total: false, urlField: people.f.Профиль }));
  const first = await field(people.id, id);
  assert.deepEqual([first.total, first.urlField], [false, people.f.Профиль]);
  await ok(t.admin.patch(`/fields/${orders.f.Сумма}`, { name: 'Сумма заказа' }));
  await ok(t.admin.post(`/bases/${orders.id}/fields`, { name: 'Заметка', type: 'text' }));
  await t.settle();
  const later = await field(people.id, id);
  assert.deepEqual([later.total, later.urlField], [false, people.f.Профиль]);
  // Адрес из связанной строки тоже ссылка: номер заказа открывает профиль клиента.
  const near = await ok(t.admin.post(`/bases/${orders.id}/fields`, { name: 'Профиль клиента', type: 'lookup', via: orders.f.Клиент, of: people.f.Профиль }));
  await ok(t.admin.patch(`/fields/${orders.f.Сумма}`, { urlField: near.id }));
  const anna = await people.add({ Имя: 'Анна', Профиль: page });
  const order = await orders.add({ Клиент: [anna], Сумма: 5 });
  await t.settle();
  const [{ data }] = await t.sql`select data from rows where id = ${order}`;
  assert.equal(hrefOf(await field(orders.id, orders.f.Сумма), 5, data), page);
});

test('файл настройки, агент и API понимают ссылку под словом', async () => {
  const a = await agent(t, t.admin, { extras: ['roles', 'publish'] });
  assert.match((await a.call('get_guide', { topic: 'values' })).text, /urlField/);
  await a.ok('apply_config', { doc: { parts: { bases: { Знакомые: { fields: { Имя: { type: 'text', urlField: 'Профиль' }, Профиль: { type: 'url' }, Почта: { type: 'email' } } } } } } });
  const id = await t.id('bases', 'Знакомые');
  assert.equal((await named(id, 'Имя')).urlField, (await named(id, 'Профиль')).id);
  await a.fails('apply_config', { doc: { parts: { bases: { Знакомые: { fields: { Имя: { urlField: 'Почта' } } } } } } }, /«Имя».*ссылку для нажатия берут из поля вида «Ссылка»/);

  const key = await makeKey(t, t.admin, everythingAllowed);
  const about = await key.ok('bases.get', { base: 'Знакомые' });
  assert.equal(about.fields.find((f: any) => f.name === 'Имя').urlField, 'Профиль');
  assert.ok(!('urlField' in about.fields.find((f: any) => f.name === 'Почта')));

  const doc: ConfigDoc = await ok(t.admin.post('/config/export', {}));
  const saved = Object.values<any>(doc.parts.bases as object).find((b) => b.name === 'Знакомые');
  assert.equal(saved.fields.imya.urlField, 'profil');
  const apply = async (x: ConfigDoc): Promise<void> => {
    const plan: Plan = await ok(empty.admin.post('/config/plan', { doc: x, publish: true }));
    assert.deepEqual(plan.problems, []);
    await ok(empty.admin.post('/config/apply', { doc: x, publish: true, stamp: plan.stamp }));
  };
  await apply(doc);
  const again: Plan = await ok(empty.admin.post('/config/plan', { doc, publish: true }));
  assert.deepEqual([again.changes, again.problems], [[], []]);
  const there = async (): Promise<FieldDef> => (await ok(empty.admin.get(`/bases/${await empty.id('bases', 'Знакомые')}`))).fields.find((f: FieldDef) => f.name === 'Имя');
  assert.ok((await there()).urlField);
  // Пустая строка убирает настройку, а поле остаётся.
  const [address] = Object.entries<any>(doc.parts.bases as object).find(([, b]) => b.name === 'Знакомые')!;
  await apply({ version: doc.version, parts: { bases: { [address]: { ...saved, fields: { imya: { ...saved.fields.imya, urlField: '' } } } } } } as ConfigDoc);
  assert.equal((await there()).urlField, undefined);
});

// ——— Excel ———

interface Up { id: string; columns: { index: number; name: string; type: string; fieldId: string | null; samples: string[] }[] }
type Cell = string | number | ExcelJS.CellHyperlinkValue | ExcelJS.CellFormulaValue | null;
const link = (text: string, hyperlink: string): ExcelJS.CellHyperlinkValue => ({ text, hyperlink });
const formula = (text: string, x: string): ExcelJS.CellFormulaValue => ({ formula: x, result: text } as ExcelJS.CellFormulaValue);
async function sheet(...rows: Cell[][]): Promise<Buffer> {
  const book = new ExcelJS.Workbook();
  book.addWorksheet('Лист').addRows(rows);
  return Buffer.from(await book.xlsx.writeBuffer());
}
async function upload(base: string, data: Buffer, lang?: string): Promise<Up> {
  const mark = 'crm-test-part';
  const r = await t.app.inject({
    method: 'POST', url: `/api/bases/${base}/import`, headers: { cookie: t.admin.cookie, 'x-crm': '1', 'content-type': `multipart/form-data; boundary=${mark}`, ...(lang ? { 'accept-language': lang } : {}) },
    payload: Buffer.concat([Buffer.from(`--${mark}\r\ncontent-disposition: form-data; name="file"; filename="a.xlsx"\r\ncontent-type: application/octet-stream\r\n\r\n`), data, Buffer.from(`\r\n--${mark}--\r\n`)]),
  });
  assert.equal(r.statusCode, 200, r.body);
  return r.json() as Up;
}
/** Переносит файл, как это делает окно загрузки: подошедшие колонки в свои поля, остальные в новые. */
async function move(up: Up, skip: number[] = []): Promise<void> {
  const columns = up.columns.filter((c) => !skip.includes(c.index)).map((c) => (c.fieldId ? { index: c.index, fieldId: c.fieldId } : { index: c.index, create: { name: c.name, type: c.type } }));
  await ok(t.admin.post(`/imports/${up.id}/run`, { columns, mode: 'create', dedupe: null, tz: 'UTC' }));
  let done: any;
  for (let i = 0; i < 1200 && !['done', 'failed'].includes((done = await ok(t.admin.get(`/imports/${up.id}`))).status); i++) await new Promise((next) => setTimeout(next, 25));
  assert.deepEqual([done.status, done.error, done.report?.errors], ['done', null, []]);
}
const rowsOf = async (base: string): Promise<Record<string, unknown>[]> => {
  const fields = await fieldsOf(base);
  return (await t.sql`select data from rows where base_id = ${base} order by no`).map((r) => Object.fromEntries(fields.filter((f) => f.id in r.data).map((f) => [f.name, r.data[f.id]])));
};
const names = (up: Up) => up.columns.map((c) => [c.name, c.type]);

test('ссылки под словами из Excel и Google Таблиц переносятся вместе со словами', async () => {
  const b = await makeBase(t, { Имя: { type: 'text' } });
  const up = await upload(b.id, await sheet(
    ['Имя', null, 'Сайт', 'Откуда'],
    [link('Анна', page), 7, link('https://a.example', 'https://a.example/'), 'Рим'],
    [formula('Борис', 'HYPERLINK("https://example.com/boris","Борис")'), link('восемь', 'https://example.com/8'), link('www.b.example', 'http://b.example'), 'Париж'],
    ['Вера', 9, 'https://c.example', link('Осло', 'mailto:oslo@example.com')],
    [formula('Глеб', 'HYPERLINK("https://example.com/"&"gleb","Глеб")'), 10, 'https://d.example', 'Берн'],
  ));
  // Адрес, который и так виден, второй раз не нужен. Номер колонки без названия такой же, как в самом файле.
  assert.deepEqual(names(up), [['Имя', 'text'], ['Имя: ссылка', 'url'], ['Колонка 2', 'number'], ['Колонка 2: ссылка', 'url'], ['Сайт', 'url'], ['Откуда', 'text']]);
  assert.deepEqual(up.columns[1].samples, [page, 'https://example.com/boris']);
  await move(up, [2, 3]);
  const [name, to] = [await named(b.id, 'Имя'), await named(b.id, 'Имя: ссылка')];
  assert.deepEqual([name.id, name.urlField, to.type], [b.f.Имя, to.id, 'url'], 'нажатие на имя сразу открывает ссылку');
  assert.deepEqual((await rowsOf(b.id)).map((r) => [r.Имя, r['Имя: ссылка']]), [['Анна', page], ['Борис', 'https://example.com/boris'], ['Вера', undefined], ['Глеб', undefined]]);

  // Второй файл находит те же поля сам, даже если поле со ссылкой переименовали.
  await ok(t.admin.patch(`/fields/${to.id}`, { name: 'Страница' }));
  const next = await upload(b.id, await sheet(['Имя'], [link('Дина', 'https://example.com/a b')]));
  assert.deepEqual(next.columns.map((c) => c.fieldId), [name.id, to.id]);
  await move(next);
  assert.equal((await rowsOf(b.id)).at(-1)!.Страница, 'https://example.com/a%20b');
});

test('когда адреса уже стоят в соседней колонке файла, лишней не появляется, а слово всё равно открывает ссылку', async () => {
  const b = await makeBase(t, { Имя: { type: 'text' } });
  const up = await upload(b.id, await sheet(
    ['Адрес', 'Имя', 'Заказ'],
    ['https://example.com/anna', formula('Анна', 'HYPERLINK(A2,"Анна")'), link('№ 1', 'https://shop.example/1')],
    ['example.com/boris', link('Борис', 'https://example.com/boris/'), '№ 2'],
  ));
  assert.deepEqual(names(up), [['Адрес', 'url'], ['Имя', 'text'], ['Заказ', 'text'], ['Заказ: ссылка', 'url']]);
  await move(up);
  assert.deepEqual([(await named(b.id, 'Имя')).urlField, (await named(b.id, 'Заказ')).urlField], [(await named(b.id, 'Адрес')).id, (await named(b.id, 'Заказ: ссылка')).id]);
  // Свою настройку человека загрузка не меняет.
  const own = await upload(b.id, await sheet(['Имя', 'Ещё'], [link('Вера', page), link('слово', 'https://example.com/more')]));
  assert.equal(own.columns[1].fieldId, (await named(b.id, 'Адрес')).id);
  await move(own);
  assert.equal((await named(b.id, 'Имя')).urlField, (await named(b.id, 'Адрес')).id);
});

test('на английском колонка со ссылками называется по-английски', async () => {
  const b = await makeBase(t, { Name: { type: 'text' } });
  await t.sql`update users set lang = 'en' where login = 'admin'`;
  try {
    const up = await upload(b.id, await sheet(['Name', null], [link('Anna', page), link('one', 'https://example.com/1')]));
    assert.deepEqual(up.columns.map((c) => c.name), ['Name', 'Name: link', 'Column 2', 'Column 2: link']);
    await move(up);
    assert.equal((await named(b.id, 'Name')).urlField, (await named(b.id, 'Name: link')).id);
  } finally {
    await t.sql`update users set lang = null where login = 'admin'`;
  }
});

test('в выгрузке Excel слово нажимается, а ссылку из закрытого поля человек не получит', async () => {
  const b = await makeBase(t, { Имя: { type: 'text' }, Профиль: { type: 'url' }, Сколько: { type: 'number' } });
  await ok(t.admin.patch(`/fields/${b.f.Имя}`, { urlField: b.f.Профиль }));
  await b.add({ Имя: 'Длинный', Профиль: `https://example.com/${'д'.repeat(400)}`, Сколько: 7 });
  await b.add({ Имя: 'Особый', Профиль: 'https://example.com/Рим[1]?a=1&b="2"', Сколько: 8 });
  await b.add({ Имя: 'Анна', Профиль: page, Сколько: 5 });
  await b.add({ Имя: '=1+1', Сколько: 6 });
  const file = async (who: Client) => {
    const x = await t.app.inject({ method: 'POST', url: `/api/bases/${b.id}/export`, headers: { cookie: who.cookie, 'x-crm': '1' }, payload: { format: 'xlsx', tz: 'UTC' } });
    assert.equal(x.statusCode, 200, x.body);
    return x;
  };
  const load = async (who: Client): Promise<ExcelJS.Worksheet> => {
    const x = await file(who);
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(x.rawPayload as never);
    return book.worksheets[0];
  };
  const all = await load(t.admin);
  const column = (s: ExcelJS.Worksheet, name: string) => (s.getRow(1).values as string[]).indexOf(name);
  assert.deepEqual([2, 3, 4, 5].map((n) => ['Имя', 'Сколько'].map((c) => all.getRow(n).getCell(column(all, c)).value)), [
    ['=1+1', 6], [link('Анна', page), 5], [link('Особый', 'https://example.com/%D0%A0%D0%B8%D0%BC%5B1%5D?a=1&b=%222%22'), 8], ['Длинный', 7],
  ]);

  // Колонку с адресами не выбрали: слово всё равно ведёт по ссылке, и журнал это знает.
  const x = await t.app.inject({ method: 'POST', url: `/api/bases/${b.id}/export`, headers: { cookie: t.admin.cookie, 'x-crm': '1' }, payload: { format: 'xlsx', tz: 'UTC', columns: [b.f.Имя] } });
  const few = new ExcelJS.Workbook();
  await few.xlsx.load(x.rawPayload as never);
  assert.deepEqual(few.worksheets[0].getRow(3).getCell(2).value, link('Анна', page));
  assert.deepEqual((await t.sql`select data -> 'fields' as fields from audit_log where action = 'export' order by at desc limit 1`)[0].fields, ['Имя', 'Профиль']);

  const roleId = await role(t, 'Без ссылок');
  await openBase(t, roleId, b.id, { view: 'all', export: true, hidden: [b.f.Профиль] });
  const some = await load(await hire(t, 'Вера Смирнова', ['Без ссылок']));
  assert.equal(some.getRow(3).getCell(column(some, 'Имя')).value, 'Анна');
  assert.ok(!JSON.stringify(some.getSheetValues()).includes('example.com'));

  // Свой же файл обратно: колонка с адресами одна, и слово снова ведёт по ссылке.
  const back = await makeBase(t, { Имя: { type: 'text' } });
  const up = await upload(back.id, (await file(t.admin)).rawPayload);
  assert.deepEqual(up.columns.filter((c) => c.type === 'url').map((c) => c.name), ['Профиль']);
  await move(up, up.columns.filter((c) => !['Имя', 'Профиль'].includes(c.name)).map((c) => c.index));
  assert.equal((await named(back.id, 'Имя')).urlField, (await named(back.id, 'Профиль')).id);
  assert.deepEqual((await rowsOf(back.id)).map((r) => [r.Имя, r.Профиль]), [['=1+1', undefined], ['Анна', page], ['Особый', 'https://example.com/Рим[1]?a=1&b="2"'], ['Длинный', `https://example.com/${'д'.repeat(400)}`]]);
});
