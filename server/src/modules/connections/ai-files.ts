// Файлы заявки для ИИ: картинки и PDF уходят как есть, документы и таблицы превращаются в текст.
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { tr } from '@crm/shared/i18n';
import { bad } from '../../core/errors.ts';
import type { Db } from '../../db.ts';
import { filesDir } from '../bases/files.ts';
import { decode, readTable } from '../bases/read-table.ts';
import type { Part } from './ai.ts';
import { readDocx } from './docx.ts';

const MB = 1024 * 1024;
const MAX_FILES = 10;
/** Вместе с кодированием запрос к Claude не может быть больше 32 МБ. */
const MAX_TOTAL = 20 * MB;
const MAX_IMAGE = 7 * MB;
const MAX_TEXT = 200_000;
/** Настоящий вид картинки по первым байтам: названию и заявленному виду верить нельзя. */
function imageOf(b: Buffer): string | null {
  if (b.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'image/jpeg';
  if (b.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) return 'image/png';
  if (b.subarray(0, 4).toString('latin1') === 'GIF8') return 'image/gif';
  return b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP' ? 'image/webp' : null;
}

export interface FileText {
  name: string;
  text: string;
}
/** texts: содержимое, которое кладётся к данным заявки; parts: то, что модель смотрит сама. */
export async function readFiles(db: Db, ids: string[]): Promise<{ parts: Part[]; texts: FileText[] }> {
  const parts: Part[] = [];
  const texts: FileText[] = [];
  if (!ids.length) return { parts, texts };
  if (ids.length > MAX_FILES) throw bad(tr('ИИ можно передать не больше {n} файлов за раз', { n: MAX_FILES }));
  const list = await db<{ id: string; name: string; size: number; path: string }[]>`select id, name, size, path from files where id = any(${ids}::uuid[])`;
  if (list.length < new Set(ids).size) throw bad('Одного из файлов больше нет');
  if (list.reduce((n, f) => n + f.size, 0) > MAX_TOTAL) throw bad(tr('Файлы для ИИ вместе больше {n} МБ', { n: MAX_TOTAL / MB }));
  for (const f of list) {
    const path = resolve(filesDir(), f.path);
    const body = await readFile(path).catch(() => {
      throw bad(tr('Файл «{name}» не прочитать', { name: f.name }));
    });
    const image = imageOf(body);
    const ext = /\.(\w+)$/.exec(f.name)?.[1].toLowerCase() ?? '';
    if (image) {
      if (body.length > MAX_IMAGE) throw bad(tr('Картинка «{name}» больше {n} МБ. Уменьшите её', { name: f.name, n: MAX_IMAGE / MB }));
      parts.push({ kind: 'image', name: f.name, mime: image, data: body.toString('base64') });
    } else if (body.subarray(0, 1024).includes('%PDF-')) parts.push({ kind: 'pdf', name: f.name, mime: 'application/pdf', data: body.toString('base64') });
    else {
      let text: string;
      if (ext === 'docx') text = await readDocx(path);
      else if (ext === 'xlsx') text = (await readTable(path, f.name)).map((r) => r.join('\t')).join('\n');
      else if (['txt', 'csv', 'tsv', 'json', 'xml', 'html', 'htm', 'md', 'eml', 'log'].includes(ext) && !body.includes(0)) text = decode(body);
      else throw bad(tr('Файл «{name}» ИИ не прочитает. Подойдут картинки, PDF, Word (docx), Excel (xlsx) и текст', { name: f.name }));
      if (text.length > MAX_TEXT) throw bad(tr('В файле «{name}» слишком много текста для ИИ', { name: f.name }));
      texts.push({ name: f.name, text });
    }
  }
  return { parts, texts };
}
