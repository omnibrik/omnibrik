// Чтение xlsx и csv в отдельном потоке: большой файл не останавливает сервер, а опасный упирается в лимит памяти.
import { readFileSync } from 'node:fs';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import ExcelJS from 'exceljs';
import { phrase, recall, told, tr, type Phrase } from '@crm/shared/i18n';
import { AppError, bad } from '../../core/errors.ts';
import { needSmall } from '../papers/zip.ts';

export const MAX_ROWS = 100_000;
const MAX_COLUMNS = 250;
/** Библиотека распаковывает книгу целиком, вместе с картинками, и предел памяти потока на них не действует. */
const MAX_BOOK = 300 * 1024 * 1024;
/** Одна длинная надпись хранится в книге один раз, а стоять может в каждой ячейке: в таблице она размножится. */
const MAX_TEXT = 100_000_000;
/** leads: какая колонка слов ведёт по ссылкам из какой. */
export interface Table { rows: string[][]; leads: [word: number, url: number][] }
/** added: колонки ссылок, которых в самом файле не было. */
type Read = Table & { added: number[] };

/** Читает файл в таблицу строк. Первая строка: названия колонок. */
export const readTable = async (path: string, name: string): Promise<string[][]> => (await readBook(path, name)).rows;
export async function readBook(path: string, name: string): Promise<Table> {
  const read = await inThread(path, name);
  // Поток не знает, на каком языке читает человек, поэтому слова появляются здесь.
  if ('error' in read) throw bad(told(read.error));
  const { rows, leads, added } = read;
  const word = new Map(leads.map(([from, to]) => [to, from]));
  const title = (i: number): string => rows[0][i] || tr('Колонка {value}', { value: i + 1 - added.filter((x) => x < i).length });
  if (leads.length) rows[0] = rows[0].map((x, i) => (!x && word.has(i) ? tr('{name}: ссылка', { name: title(word.get(i)!).slice(0, 60) }) : title(i)));
  return { rows, leads };
}
function inThread(path: string, name: string): Promise<Read | { error: Phrase | string }> {
  return new Promise((done, fail) => {
    const worker = new Worker(new URL(import.meta.url), { workerData: { path, name, flags: [tr('Нет'), tr('Да')] }, resourceLimits: { maxOldGenerationSizeMb: 768 } });
    const timer = setTimeout(() => void worker.terminate().then(() => fail(tooBig())), 90_000);
    const tooBig = () => new AppError(413, 'large', 'Файл слишком большой. Разделите его на части или сохраните как CSV');
    worker.once('message', done);
    worker.once('error', (e: NodeJS.ErrnoException) => fail(e.code === 'ERR_WORKER_OUT_OF_MEMORY' ? tooBig() : bad('Файл не удалось прочитать. Подойдёт таблица xlsx или csv')));
    worker.once('exit', () => clearTimeout(timer));
  });
}

/** UTF-8 или Windows-1251: настоящий русский текст в 1251 почти никогда не бывает правильным UTF-8. */
export function decode(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1251').decode(bytes);
  }
}

export function parseCsv(text: string): string[][] {
  // Разделитель: тот, который чаще встречается в первой строке вне кавычек.
  const first = /^(?:"(?:[^"]|"")*"|[^"\r\n])*/.exec(text)![0].replace(/"(?:[^"]|"")*"/g, '');
  const delimiter = [';', '\t', ','].map((d) => [d, first.split(d).length] as const).sort((a, b) => b[1] - a[1])[0][0];
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') (cell += '"'), i++;
      else quoted = false;
    } else if (c === '"' && !cell) quoted = true;
    else if (c === delimiter) row.push(cell), (cell = '');
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      [row, cell] = [[], ''];
    } else cell += c;
  }
  if (cell || row.length) rows.push([...row, cell]);
  // Апостроф перед =, +, -, @ ставит наша же выгрузка.
  return rows.map((r) => r.map((x) => x.replace(/^'(?=[=+\-@])/, '')));
}

const two = (n: number) => String(n).padStart(2, '0');
function cellText(v: ExcelJS.CellValue): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : Number(v.toPrecision(15)).toFixed(10).replace(/\.?0+$/, '');
  if (typeof v === 'boolean') return workerData.flags[Number(v)];
  if (v instanceof Date) {
    if (Number.isNaN(v.getTime())) return '';
    const day = v.toISOString().slice(0, 10);
    return v.getUTCHours() || v.getUTCMinutes() ? `${day} ${two(v.getUTCHours())}:${two(v.getUTCMinutes())}` : day;
  }
  if (typeof v === 'object') {
    if ('richText' in v) return v.richText.map((x) => x.text).join('');
    if ('error' in v) return '';
    if ('text' in v) return cellText(v.text as ExcelJS.CellValue);
    if ('result' in v) return cellText(v.result as ExcelJS.CellValue);
    return '';
  }
  return String(v);
}

/** Адрес под словом: обычная ссылка в ячейке или формула HYPERLINK, которой пишут её Google Таблицы. В формуле адрес бывает и из другой ячейки. */
function cellLink(c: ExcelJS.Cell): string {
  const f = c.formula ? /^\s*HYPERLINK\(\s*(?:"((?:[^"]|"")+)"|\$?([A-Z]{1,3})\$?(\d+))\s*[,)]/i.exec(c.formula) : null;
  const to = f ? (f[1]?.replaceAll('""', '"') ?? cellText(c.worksheet.findCell(Number(f[3]), f[2])?.value)) : (c.hyperlink ?? '');
  const url = to.trim().replace(/\s/g, '%20');
  return /^https?:\/\/\S+$/i.test(url) ? url : '';
}
/** Адрес в том виде, который принимает Excel: русские буквы и скобки записаны процентами. */
export const excelUrl = (s: string): string | null => (URL.canParse(s) ? new URL(s).href.replace(/(?<=\/\/[^/]+\/.*)[[\]^`{|}]/g, encodeURIComponent) : null);
/** Один и тот же адрес, как бы его ни записали: «example.com» и «https://example.com/». */
function bare(s = ''): string {
  return (excelUrl(/^https?:/i.test(s) ? s : `https://${s}`) ?? s).toLowerCase().replace(/^https?:\/\/(www\.)?/, '').replace(/\/+$/, '');
}
const isAddress = (s: string) => /^(https?:\/\/|www\.)\S+$/i.test(s);
const NONE: Links = new Map();
type Links = Map<number, string>;
/**
 * Рядом с колонкой, где под словами спрятаны ссылки, встаёт колонка с самими ссылками: иначе при переносе они бы пропали.
 * Если такие же адреса уже стоят в другой колонке файла, новая не нужна.
 */
function withLinks(rows: string[][], links: Links[]): Read {
  const words = new Set<number>();
  for (let n = 1; n < rows.length; n++) for (const [c, to] of links[n]) if (!isAddress(rows[n][c]) && bare(rows[n][c]) !== bare(to)) words.add(c);
  const ready = new Map<number, number>();
  for (const c of words) {
    let same: number[] | undefined;
    for (let n = 1; n < rows.length && same?.length !== 0; n++) {
      const to = links[n].get(c);
      if (to) same = (same ?? [...rows[n].keys()]).filter((x) => x !== c && bare(rows[n][x]) === bare(to));
    }
    if (same?.length) ready.set(c, same[0]);
  }
  const width = rows.reduce((n, r) => Math.max(n, r.length), 0);
  const fresh = [...words].filter((c) => !ready.has(c)).sort((a, b) => a - b).slice(0, Math.max(0, MAX_COLUMNS - width));
  const place = (c: number) => c + fresh.filter((x) => x < c).length;
  const leads = [...ready].map(([c, to]): [number, number] => [place(c), place(to)]).concat(fresh.map((c) => [place(c), place(c) + 1]));
  if (!fresh.length) return { rows, leads, added: [] };
  const insert = new Set(fresh);
  const wide = rows.map((r, n) => Array.from({ length: n ? r.length : width }, (_, c) => (insert.has(c) ? [r[c] ?? '', n ? (links[n].get(c) ?? '') : ''] : [r[c] ?? ''])).flat());
  return { rows: wide, leads, added: fresh.map((c) => place(c) + 1) };
}

async function parse(path: string, name: string): Promise<Read> {
  const bytes = readFileSync(path);
  let rows: string[][] = [];
  const links: Links[] = [];
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
    await needSmall(bytes, MAX_BOOK).catch((e: Error) => {
      throw new Error(tr('Файл не удалось прочитать: {problem}', { problem: e.message }));
    });
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(bytes as never);
    const sheet = book.worksheets.find((s) => s.actualRowCount > 0);
    sheet?.eachRow((r) => {
      if (rows.length > MAX_ROWS + 1) return;
      const line: string[] = [];
      let under = NONE;
      r.eachCell((c, i) => {
        if (i > MAX_COLUMNS) return;
        line[i - 1] = cellText(c.value);
        const to = cellLink(c);
        if (to) (under = under === NONE ? new Map() : under).set(i - 1, to);
      });
      rows.push(Array.from(line, (x) => x ?? ''));
      links.push(under);
    });
  } else {
    if (/\.xls$/i.test(name) || (bytes[0] === 0xd0 && bytes[1] === 0xcf)) throw new Error(tr('Это старый формат Excel. Откройте файл и сохраните как xlsx'));
    if (bytes.subarray(0, 4000).includes(0) && bytes[0] !== 0xff) throw new Error(tr('Это не таблица. Подойдёт файл xlsx или csv'));
    rows = parseCsv(decode(bytes)).map((r) => r.slice(0, MAX_COLUMNS));
  }
  const lines = rows.map((r, i) => ({ cells: r.map((x) => x.trim()), links: links[i] ?? NONE })).filter((x) => x.cells.some(Boolean) || x.links.size);
  if (lines.length > MAX_ROWS + 1) throw new Error(tr('В файле больше {n} строк. Разделите его на части', { n: MAX_ROWS }));
  const read = withLinks(lines.map((x) => x.cells), lines.map((x) => x.links));
  if (read.rows.reduce((n, r) => r.reduce((m, x) => m + x.length, n), 0) > MAX_TEXT) throw new Error(tr('Файл слишком большой. Разделите его на части или сохраните как CSV'));
  if (read.rows.length < 2) throw new Error(tr('В файле нет строк. Первая строка должна содержать названия колонок, дальше идут данные'));
  return read;
}

if (!isMainThread && workerData?.path) {
  parse(workerData.path, workerData.name)
    .catch((e) => ({ error: e instanceof Error && /[а-я]/i.test(e.message) ? recall(e.message) : phrase('Файл не удалось прочитать. Подойдёт таблица xlsx или csv') }))
    .then((r) => parentPort!.postMessage(r));
}
