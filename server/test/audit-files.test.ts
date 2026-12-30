// Файл, присланный человеком: внутри может оказаться что угодно и любого размера.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import ExcelJS from 'exceljs';
import { readTable } from '../src/modules/bases/read-table.ts';
import { unzip, zip } from '../src/modules/papers/zip.ts';

const dir = mkdtempSync(join(tmpdir(), 'crm-files-'));
after(() => rmSync(dir, { recursive: true, force: true }));
const MB = 1024 * 1024;

async function book(more: [string, Buffer][] = []): Promise<Buffer> {
  const b = new ExcelJS.Workbook();
  const s = b.addWorksheet('Лист');
  s.addRows([['Имя', 'Телефон'], ['Анна', '+1 202 555 0147']]);
  const parts = unzip(Buffer.from(await b.xlsx.writeBuffer()));
  for (const [name, data] of more) parts.set(name, data);
  return zip(parts);
}
/** Память процесса, пока файл читается. */
async function peak(path: string): Promise<{ grew: number; result: string[][] | Error }> {
  const from = process.memoryUsage().rss;
  let top = from;
  const timer = setInterval(() => (top = Math.max(top, process.memoryUsage().rss)), 5);
  const result = await readTable(path, 'file.xlsx').catch((e: Error) => e);
  clearInterval(timer);
  return { grew: (top - from) / MB, result };
}

test('обычная книга читается, и картинка внутри не мешает', async () => {
  const path = join(dir, 'good.xlsx');
  writeFileSync(path, await book([['xl/media/image1.png', Buffer.alloc(2 * MB, 7)]]));
  assert.deepEqual((await peak(path)).result, [['Имя', 'Телефон'], ['Анна', '+1 202 555 0147']]);
});
test('книга, которая распаковывается в сотни мегабайт, не занимает память сервера', async () => {
  const path = join(dir, 'bomb.xlsx');
  const file = await book([['xl/media/image1.png', Buffer.alloc(400 * MB)]]);
  assert.ok(file.length < MB, `в архиве всего ${file.length} байт`);
  writeFileSync(path, file);
  const { grew, result } = await peak(path);
  assert.ok(result instanceof Error, 'такой файл не читается');
  assert.match((result as Error).message, /слишком большой/i);
  assert.ok(grew < 330, `память выросла на ${Math.round(grew)} МБ`);
});

test('второе оглавление архива не прячет от проверки то, что прочитает библиотека', async () => {
  const good = await book();
  const end = good.length - 22;
  const spoil = (change: (b: Buffer) => void) => { const b = Buffer.from(good); change(b); return b; };
  const count = good.readUInt16LE(end + 10);
  const bad: [string, Buffer][] = [
    ['записей меньше, чем есть', spoil((b) => { b.writeUInt16LE(count - 1, end + 8); b.writeUInt16LE(count - 1, end + 10); })],
    ['оглавление не вплотную', Buffer.concat([good.subarray(0, end), Buffer.alloc(8), good.subarray(end)])],
    ['признак zip64', spoil((b) => b.writeUInt16LE(0xffff, end + 4))],
  ];
  for (const [name, file] of bad) {
    const path = join(dir, 'odd.xlsx');
    writeFileSync(path, file);
    assert.ok((await peak(path)).result instanceof Error, name);
  }
});

test('одна длинная надпись в тысячах ячеек не размножается в памяти', async () => {
  const b = new ExcelJS.Workbook();
  const long = 'я'.repeat(30_000);
  b.addWorksheet('Лист').addRows([['Имя'], ...Array.from({ length: 4_000 }, () => [long])]);
  const path = join(dir, 'long.xlsx');
  writeFileSync(path, Buffer.from(await b.xlsx.writeBuffer()));
  const { result } = await peak(path);
  assert.ok(result instanceof Error && /слишком большой/i.test(result.message));
});
