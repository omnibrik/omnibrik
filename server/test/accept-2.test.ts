// Приёмка, пункт 2. Файл Excel на 10 000 строк загружается в новую базу, дубли и ошибки показаны списком.
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import ExcelJS from 'exceljs';
import type { Client, TestApp } from './accept-kit.ts';

const dir = resolve(import.meta.dirname, `.files-${process.pid}`);
process.env.CRM_DATA = dir;
const { add, base, hire, ok, openBase, role, send, testApp, until } = await import('./accept-kit.ts');

const TOTAL = 10_000;
const phone = (n: number) => `+1202${String(5_000_000 + n)}`;
/** Повторы внутри файла: строка файла, какую строку повторяет. */
const TWINS = new Map([[101, 51], [5_002, 3], [9_999, 9_998]]);
const BAD_DATE = [300, 7_777];
const NO_NAME = [4_321];
/** Настоящий файл Excel: первая строка с названиями, даты датами, числа числами. */
async function excel(rows = TOTAL): Promise<Uint8Array> {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('Клиенты');
  sheet.addRow(['Название', 'Телефон', 'Город', 'Сумма', 'Первая покупка']);
  for (let line = 2; line <= rows + 1; line++) {
    const same = TWINS.get(line);
    sheet.addRow([NO_NAME.includes(line) ? null : `Клиент ${line}`, phone(same ?? line), ['Лондон', 'Берлин', 'Варшава'][line % 3], line / 4, BAD_DATE.includes(line) ? 'когда-нибудь' : new Date(Date.UTC(2026, line % 12, 1 + (line % 28)))]);
  }
  return new Uint8Array(await book.xlsx.writeBuffer() as ArrayBuffer);
}
let t: TestApp;
let file: Uint8Array;
before(async () => {
  t = await testApp();
  file = await excel();
});
after(async () => {
  await t.close();
  rmSync(dir, { recursive: true, force: true });
});
const upload = async (who: Client, baseId: string, content = file) => ok(send(t, who, `/bases/${baseId}/import`, 'клиенты.xlsx', content));
const finish = (who: Client, id: string) => until('импорт закончился', 120, async () => {
  const x = await ok(who.get(`/imports/${id}`));
  return x.status !== 'running' && x;
});

let clients = '';
test('новая база: колонки становятся полями, дубли и ошибки видны списком до переноса и после него', async () => {
  const b = await base(t, 'Клиенты из файла', {});
  clients = b.id;
  const from = performance.now();
  const up = await upload(t.admin, b.id);
  assert.equal(up.total, TOTAL);
  assert.deepEqual(up.columns.map((c: any) => [c.name, c.fieldId, c.type]), [['Название', b.f.Название, 'text'], ['Телефон', null, 'phone'], ['Город', null, 'list'], ['Сумма', null, 'number'], ['Первая покупка', null, 'date']]);
  // Ровно то, что шлёт окно загрузки: первая колонка в «Название», остальные новыми полями, дубли по новому полю «Телефон».
  const plan = { columns: up.columns.map((c: any) => (c.fieldId ? { index: c.index, fieldId: c.fieldId } : { index: c.index, create: { name: c.name, type: c.type } })), mode: 'skip', dedupe: 'new:1' };
  const check = await ok(t.admin.post(`/imports/${up.id}/check`, plan));
  const bad = BAD_DATE.length + NO_NAME.length;
  assert.deepEqual([check.create, check.update, check.skip, check.errorCount], [TOTAL - TWINS.size - bad, 0, TWINS.size, bad]);
  assert.deepEqual(check.errors.map((e: any) => [e.line, e.column]), [[300, 'Первая покупка'], [4_321, 'Название'], [7_777, 'Первая покупка']]);
  assert.ok(check.errors.every((e: any) => e.message.length > 5), 'у каждой ошибки есть причина словами');
  const twins = [...TWINS].map(([line, same]) => ({ line, same }));
  assert.deepEqual(check.twins, twins, 'каждый дубль назван: какая строка файла и какую она повторяет');
  assert.equal((await ok(t.admin.post(`/bases/${b.id}/query`, {}))).total, 0, 'проверка ничего не пишет');

  await ok(t.admin.post(`/imports/${up.id}/run`, plan));
  const done = await finish(t.admin, up.id);
  console.log(`файл Excel на ${TOTAL} строк: от загрузки до конца переноса ${Math.round(performance.now() - from)} мс`);
  assert.deepEqual([done.status, done.report.created, done.report.skipped, done.report.errorCount], ['done', TOTAL - TWINS.size - bad, TWINS.size, bad], JSON.stringify(done).slice(0, 500));
  assert.deepEqual([done.report.twins, done.report.errors.map((e: any) => e.line)], [twins, [300, 4_321, 7_777]]);
  const { fields } = await ok(t.admin.get(`/bases/${b.id}`));
  assert.deepEqual(fields.map((f: any) => [f.name, f.type]), [['Название', 'text'], ['Телефон', 'phone'], ['Город', 'list'], ['Сумма', 'number'], ['Первая покупка', 'date']]);
  const f = Object.fromEntries(fields.map((x: any) => [x.name, x.id]));
  const [one] = (await ok(t.admin.post(`/bases/${b.id}/query`, { search: 'Клиент 1234' }))).rows.filter((r: any) => r.data[f.Название] === 'Клиент 1234');
  const city = fields.find((x: any) => x.name === 'Город').options.find((o: any) => o.id === one.data[f['Город']]).label;
  assert.deepEqual([one.data[f['Телефон']], city, one.data[f['Сумма']], one.data[f['Первая покупка']]], [phone(1234), 'Берлин', 308.5, `2026-${String(1234 % 12 + 1).padStart(2, '0')}-${String(1 + 1234 % 28).padStart(2, '0')}`]);
});

test('тот же файл второй раз: все строки уже есть, и названо, какая строка файла какой строке базы равна', async () => {
  const { fields } = await ok(t.admin.get(`/bases/${clients}`));
  const key = fields.find((f: any) => f.name === 'Телефон').id;
  const small = await upload(t.admin, clients, await excel(60));
  const columns = small.columns.map((c: any) => ({ index: c.index, fieldId: c.fieldId }));
  assert.ok(columns.every((c: any) => c.fieldId), 'колонки узнали свои поля');
  const no = Object.fromEntries((await ok(t.admin.post(`/bases/${clients}/query`, { sort: [{ field: '@no' }], limit: 100 }))).rows.map((r: any) => [r.data[key], r.no]));
  for (const mode of ['skip', 'update']) {
    const r = await ok(t.admin.post(`/imports/${small.id}/check`, { columns, mode, dedupe: key }));
    assert.deepEqual([r.create, r.skip + r.update, r.errorCount], [0, 60, 0], mode);
    assert.deepEqual(r.twins.slice(0, 3), [2, 3, 4].map((line) => ({ line, no: no[phone(line)] })), mode);
    assert.equal(r.twins.length, 60);
  }
});

test('скрытое поле: список дублей не говорит, какие номера из файла уже есть у чужих клиентов', async () => {
  const b = await base(t, 'Закрытые номера', { Телефон: { type: 'phone', mask: 4 } as never });
  await add(t.admin, b.id, { [b.f.Название]: 'Чужой клиент', [b.f['Телефон']]: phone(7) });
  const roleId = await role(t, 'Загружает файлы');
  await openBase(t, roleId, b.id, { view: 'own', create: true, edit: 'own', import: true });
  const u = await hire(t, 'Загрузчик', ['Загружает файлы']);
  // Каждый номер дважды: повтор внутри файла виден у всех одинаково, и у чужого клиента тоже.
  const lines = ['Название;Телефон', ...[5, 6, 7, 8].flatMap((n) => [`Кто-то ${n};${phone(n)}`, `Ещё раз ${n};${phone(n)}`])];
  const up = await ok(send(t, u, `/bases/${b.id}/import`, 'номера.csv', lines.join('\n')));
  const r = await ok(u.post(`/imports/${up.id}/check`, { columns: up.columns.map((c: any) => ({ index: c.index, fieldId: c.fieldId })), mode: 'skip', dedupe: b.f['Телефон'] }));
  assert.deepEqual([r.create, r.skip], [3, 5]);
  assert.deepEqual(r.twins, [{ line: 3, same: 2 }, { line: 5, same: 4 }, { line: 7, same: 6 }, { line: 9, same: 8 }]);
});
