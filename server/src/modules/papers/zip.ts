// Архив .docx: файл прислал человек, и внутри может оказаться что угодно любого размера. Распаковываем сами и считаем каждый байт:
// объявленному в архиве размеру верить нельзя, а библиотека узнаёт настоящий уже после того, как займёт память.
import { crc32, createInflateRaw, deflateRawSync, inflateRawSync } from 'node:zlib';
import { tr } from '@crm/shared/i18n';

export class ZipError extends Error {}
const MAX_FILES = 2000;
const MAX_TOTAL = 80 * 1024 * 1024;
/** Одна часть документа. Больше бывает только у картинок, а они и так не длиннее самого файла. */
const MAX_PART = 40 * 1024 * 1024;

/** Части архива по его оглавлению, ещё сжатые. */
function* parts(file: Buffer): Generator<{ name: string; method: number; body: Buffer }> {
  const end = file.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0 || end + 22 > file.length) throw new ZipError(tr('не архив'));
  const count = file.readUInt16LE(end + 10);
  if (count > MAX_FILES || count === 0xffff) throw new ZipError(tr('слишком много файлов'));
  let at = file.readUInt32LE(end + 16);
  // Оглавление одно и стоит вплотную к концу. Другая библиотека нашла бы второе, спрятанное рядом, и прочитала бы не то, что проверили мы.
  if (file.readUInt32LE(end + 4) !== 0 || file.readUInt16LE(end + 8) !== count || at + file.readUInt32LE(end + 12) !== end) throw new ZipError(tr('архив повреждён'));
  const seen = new Set<string>();
  for (let i = 0; i < count; i++) {
    if (at + 46 > file.length || file.readUInt32LE(at) !== 0x02014b50) throw new ZipError(tr('архив повреждён'));
    const flags = file.readUInt16LE(at + 8);
    const method = file.readUInt16LE(at + 10);
    const packed = file.readUInt32LE(at + 20);
    const [nameLength, extra, comment] = [file.readUInt16LE(at + 28), file.readUInt16LE(at + 30), file.readUInt16LE(at + 32)];
    const local = file.readUInt32LE(at + 42);
    const name = file.toString('utf8', at + 46, at + 46 + nameLength);
    at += 46 + nameLength + extra + comment;
    if (name.endsWith('/')) continue;
    if (flags & 1) throw new ZipError(tr('архив под паролем'));
    if (name.includes('..') || name.startsWith('/') || name.includes('\\') || seen.has(name)) throw new ZipError(tr('архив повреждён'));
    if (local + 30 > file.length || file.readUInt32LE(local) !== 0x04034b50) throw new ZipError(tr('архив повреждён'));
    const from = local + 30 + file.readUInt16LE(local + 26) + file.readUInt16LE(local + 28);
    const body = file.subarray(from, from + packed);
    if (body.length !== packed) throw new ZipError(tr('архив повреждён'));
    if (method !== 0 && method !== 8) throw new ZipError(tr('архив сжат незнакомым способом'));
    seen.add(name);
    yield { name, method, body };
  }
  if (at !== end) throw new ZipError(tr('архив повреждён'));
}

export function unzip(file: Buffer): Map<string, Buffer> {
  let total = 0;
  const out = new Map<string, Buffer>();
  for (const { name, method, body } of parts(file)) {
    let data: Buffer;
    if (method === 0) data = Buffer.from(body);
    else {
      try {
        data = inflateRawSync(body, { maxOutputLength: Math.max(1, Math.min(MAX_PART, MAX_TOTAL - total)) });
      } catch (e) {
        throw new ZipError((e as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE' ? tr('слишком большой после распаковки') : tr('архив повреждён'));
      }
    }
    total += data.length;
    if (total > MAX_TOTAL) throw new ZipError(tr('слишком большой после распаковки'));
    out.set(name, data);
  }
  return out;
}

/** Во сколько развернётся архив. Считает потоком и ничего не хранит: для файлов, которые дальше откроет чужая библиотека. */
export async function needSmall(file: Buffer, max: number): Promise<void> {
  let total = 0;
  for (const { method, body } of parts(file)) {
    if (method === 0) total += body.length;
    else {
      const stream = createInflateRaw();
      stream.end(body);
      try {
        for await (const chunk of stream) if ((total += (chunk as Buffer).length) > max) break;
      } catch {
        throw new ZipError(tr('архив повреждён'));
      }
    }
    if (total > max) throw new ZipError(tr('слишком большой после распаковки'));
  }
}

export function zip(files: Map<string, Buffer>): Buffer {
  const parts: Buffer[] = [];
  const list: Buffer[] = [];
  let at = 0;
  for (const [name, data] of files) {
    const title = Buffer.from(name, 'utf8');
    const packed = deflateRawSync(data);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(0x0800, 6);
    head.writeUInt16LE(8, 8);
    // Дата одинакова всегда: одинаковое содержимое даёт одинаковый файл.
    head.writeUInt16LE(0x21, 12);
    head.writeUInt32LE(crc32(data), 14);
    head.writeUInt32LE(packed.length, 18);
    head.writeUInt32LE(data.length, 22);
    head.writeUInt16LE(title.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    head.copy(entry, 6, 4, 28);
    entry.writeUInt32LE(at, 42);
    parts.push(head, title, packed);
    list.push(entry, title);
    at += head.length + title.length + packed.length;
  }
  const names = Buffer.concat(list);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.size, 8);
  end.writeUInt16LE(files.size, 10);
  end.writeUInt32LE(names.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, names, end]);
}
