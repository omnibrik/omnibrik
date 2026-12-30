// Файл с датами 12/31/2026 и суммами 1,500.50: компания выбрала вид дат, и таблица загружается без ошибок и без чужих месяцев.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import ExcelJS from 'exceljs';
import { testApp, type TestApp } from './helpers.ts';
import { ok } from './motivation-kit.ts';

let t: TestApp;
before(async () => {
  t = await testApp();
  await t.sql`insert into settings (key, value) values ('workdays', ${t.sql.json({ timezone: 'America/New_York' })})`;
});
after(async () => {
  ok(await t.admin.put('/choices/dateLook', { value: 'gb' }));
  await t.close();
});
/** Загружает таблицу целиком, как с экрана, и возвращает строки базы по порядку. */
async function load(name: string, data: Buffer): Promise<{ types: string[]; rows: Record<string, unknown>[]; errors: unknown[] }> {
  const base = ok(await t.admin.post('/bases', { name: `База ${name} ${Math.random()}` })).id as string;
  await t.sql`update fields set required = false where base_id = ${base}`;
  const mark = 'crm-test-part';
  const r = await t.app.inject({
    method: 'POST', url: `/api/bases/${base}/import`, headers: { cookie: t.admin.cookie, 'x-crm': '1', 'content-type': `multipart/form-data; boundary=${mark}` },
    payload: Buffer.concat([Buffer.from(`--${mark}\r\ncontent-disposition: form-data; name="file"; filename="${name}"\r\ncontent-type: application/octet-stream\r\n\r\n`), data, Buffer.from(`\r\n--${mark}--\r\n`)]),
  });
  assert.equal(r.statusCode, 200, r.body);
  const file = r.json() as { id: string; columns: { index: number; name: string; type: string; fieldId: string | null }[] };
  const columns = file.columns.map((c) => (c.fieldId ? { index: c.index, fieldId: c.fieldId } : { index: c.index, create: { name: c.name, type: c.name === 'Sum' ? 'money' : c.type } }));
  const plan = { columns, mode: 'create', dedupe: null, tz: 'America/New_York' };
  const check = ok(await t.admin.post(`/imports/${file.id}/check`, plan)) as { errors: unknown[] };
  ok(await t.admin.post(`/imports/${file.id}/run`, plan));
  for (let i = 0; i < 600 && ok(await t.admin.get(`/imports/${file.id}`)).status !== 'done'; i++) await new Promise((done) => setTimeout(done, 50));
  const fields = await t.sql`select id, name from fields where base_id = ${base}`;
  const rows = await t.sql`select data from rows where base_id = ${base} order by no`;
  return { types: file.columns.map((c) => c.type), errors: check.errors, rows: rows.map((x) => Object.fromEntries(fields.filter((f) => f.id in x.data).map((f) => [f.name, x.data[f.id]]))) };
}
const csv = (...rows: string[][]) => Buffer.from(rows.map((r) => r.map((x) => `"${x}"`).join(',')).join('\r\n'));

test('американский файл: месяц впереди, время с AM и PM, запятая делит тысячи', async () => {
  ok(await t.admin.put('/choices/dateLook', { value: 'us' }));
  await t.sql`update users set lang = 'en' where login = 'admin'`;
  const { types, rows, errors } = await load('us.csv', csv(['Day', 'Moment', 'Sum'], ['12/31/2026', '12/31/2026 2:30 PM', '1,500.50'], ['05/12/2026', '05/12/2026 12:05 AM', '1,234,567'], ['1/2/2026', '1/2/2026 23:59', '0.5']));
  assert.deepEqual([types.slice(0, 2), errors], [['date', 'datetime'], []]);
  assert.deepEqual(rows, [
    { Day: '2026-12-31', Moment: '2026-12-31T19:30:00.000Z', Sum: 150_050 }, { Day: '2026-05-12', Moment: '2026-05-12T04:05:00.000Z', Sum: 123_456_700 }, { Day: '2026-01-02', Moment: '2026-01-03T04:59:00.000Z', Sum: 50 },
  ]);
});

test('тот же файл у компании, где впереди день: 12/31 становится понятной ошибкой, а не другим месяцем', async () => {
  ok(await t.admin.put('/choices/dateLook', { value: 'gb' }));
  const { types, rows } = await load('gb.csv', csv(['Day'], ['05/12/2026'], ['31/12/2026']));
  assert.deepEqual([types, rows], [['date'], [{ Day: '2026-12-05' }, { Day: '2026-12-31' }]]);
  const mixed = await load('mixed.csv', csv(['Day'], ['05/12/2026'], ['12/31/2026']));
  assert.deepEqual(mixed.types, ['text'], 'колонка, где не всё похоже на дату, датой не становится');
});

test('настоящие даты Excel не зависят от вида дат', async () => {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('Лист');
  sheet.addRow(['Day', 'Sum']);
  for (const [d, n] of [['2026-12-31', 1500.5], ['2026-05-12', 0.07]] as const) sheet.addRow([new Date(`${d}T00:00:00Z`), n]).getCell(1).numFmt = 'mm/dd/yyyy';
  const data = Buffer.from(await book.xlsx.writeBuffer());
  for (const look of ['us', 'gb', 'iso']) {
    ok(await t.admin.put('/choices/dateLook', { value: look }));
    assert.deepEqual((await load(`${look}.xlsx`, data)).rows, [{ Day: '2026-12-31', Sum: 150_050 }, { Day: '2026-05-12', Sum: 7 }], look);
  }
});
