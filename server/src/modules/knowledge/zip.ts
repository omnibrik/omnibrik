// Архив zip в памяти: ровно столько, сколько нужно папке со статьями. Чужому архиву не верим: число файлов и размер после распаковки ограничены.
import { crc32, deflateRawSync, inflateRawSync } from 'node:zlib';
import { tr } from '@crm/shared/i18n';
import { bad } from '../../core/errors.ts';

export interface Entry {
  /** Путь внутри папки через косую черту. На диск по нему никто не пишет. */
  path: string;
  body: Buffer;
}
export const MAX_FILES = 2000;
export const MAX_TOTAL = 100 * 1024 * 1024;

export function zip(list: Entry[]): Buffer {
  const parts: Buffer[] = [];
  const index: Buffer[] = [];
  let at = 0;
  for (const { path, body } of list) {
    const name = Buffer.from(path, 'utf8');
    const small = deflateRawSync(body);
    const [method, data] = small.length < body.length ? [8, small] : [0, body];
    const head = Buffer.alloc(26);
    // Версия, имена в UTF-8, способ сжатия, время (1 января 1980), сумма и размеры.
    head.writeUInt16LE(20, 0);
    head.writeUInt16LE(0x800, 2);
    head.writeUInt16LE(method, 4);
    head.writeUInt16LE(0, 6);
    head.writeUInt16LE(33, 8);
    head.writeUInt32LE(crc32(body), 10);
    head.writeUInt32LE(data.length, 14);
    head.writeUInt32LE(body.length, 18);
    head.writeUInt16LE(name.length, 22);
    const local = Buffer.concat([Buffer.from('PK\u0003\u0004', 'latin1'), head, name, data]);
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(at, 10);
    index.push(Buffer.concat([Buffer.from('PK\u0001\u0002', 'latin1'), Buffer.from([20, 0]), head, tail, name]));
    parts.push(local);
    at += local.length;
  }
  const central = Buffer.concat(index);
  const end = Buffer.alloc(18);
  end.writeUInt16LE(list.length, 4);
  end.writeUInt16LE(list.length, 6);
  end.writeUInt32LE(central.length, 8);
  end.writeUInt32LE(at, 12);
  return Buffer.concat([...parts, central, Buffer.from('PK\u0005\u0006', 'latin1'), end]);
}

const broken = () => bad(tr('Архив повреждён или это не zip. Соберите его заново'));
/** Windows пишет русские имена в старой кодировке, если архив собран проводником. */
const nameOf = (raw: Buffer, utf8: boolean): string => {
  if (utf8) return raw.toString('utf8');
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(raw);
  } catch {
    return new TextDecoder('ibm866').decode(raw);
  }
};
export function unzip(file: Buffer): Entry[] {
  const end = file.lastIndexOf(Buffer.from('PK\u0005\u0006', 'latin1'));
  if (end < 0 || end + 22 > file.length) throw broken();
  const n = file.readUInt16LE(end + 10);
  if (n > MAX_FILES) throw bad(tr('В архиве больше {n} файлов. Загрузите его по частям', { n: MAX_FILES }));
  const out: Entry[] = [];
  let at = file.readUInt32LE(end + 16);
  let left = MAX_TOTAL;
  for (let i = 0; i < n; i++) {
    if (at + 46 > file.length || file.readUInt32LE(at) !== 0x02014b50) throw broken();
    const [flags, method] = [file.readUInt16LE(at + 8), file.readUInt16LE(at + 10)];
    const [packed, size] = [file.readUInt32LE(at + 20), file.readUInt32LE(at + 24)];
    const [nameLength, extra, note] = [file.readUInt16LE(at + 28), file.readUInt16LE(at + 30), file.readUInt16LE(at + 32)];
    const local = file.readUInt32LE(at + 42);
    const path = nameOf(file.subarray(at + 46, at + 46 + nameLength), !!(flags & 0x800)).replaceAll('\\', '/');
    at += 46 + nameLength + extra + note;
    if (path.endsWith('/')) continue;
    if (flags & 1) throw bad(tr('Архив закрыт паролем. Загрузите обычный'));
    if (local + 30 > file.length || file.readUInt32LE(local) !== 0x04034b50) throw broken();
    if (size > left) throw bad(tr('После распаковки архив больше 100 МБ. Загрузите его по частям'));
    const from = local + 30 + file.readUInt16LE(local + 26) + file.readUInt16LE(local + 28);
    const data = file.subarray(from, from + packed);
    let body: Buffer;
    try {
      // Объявленному размеру не верим: распаковка сама остановится на пределе.
      body = method === 0 ? Buffer.from(data) : method === 8 ? (data.length ? inflateRawSync(data, { maxOutputLength: Math.max(1, Math.min(left, size + 1)) }) : Buffer.alloc(0)) : (() => { throw broken(); })();
    } catch {
      throw broken();
    }
    if (body.length > left) throw bad(tr('После распаковки архив больше 100 МБ. Загрузите его по частям'));
    left -= body.length;
    out.push({ path, body });
  }
  return out;
}
