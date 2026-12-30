// Маленький tar: собрать архив с одинаковыми байтами на любом компьютере и прочитать его, не доверяя именам внутри.
import type { Readable } from 'node:stream';

const BLOCK = 512;
const octal = (n: number, size: number) => `${n.toString(8).padStart(size - 1, '0')}\0`;

/** Имя до 100 байт, вместе с папкой до 255. */
function split(name: string): [name: string, prefix: string] {
  if (Buffer.byteLength(name) <= 100) return [name, ''];
  for (let i = name.indexOf('/'); i > 0; i = name.indexOf('/', i + 1)) {
    if (Buffer.byteLength(name.slice(i + 1)) <= 100) {
      if (Buffer.byteLength(name.slice(0, i)) > 155) break;
      return [name.slice(i + 1), name.slice(0, i)];
    }
  }
  throw new Error(`Слишком длинное имя для архива: ${name}`);
}
export function tarHeader(path: string, size: number, exec = false): Buffer {
  const [name, prefix] = split(path);
  const h = Buffer.alloc(BLOCK);
  h.write(name, 0);
  h.write(octal(exec ? 0o755 : 0o644, 8), 100);
  h.write(octal(0, 8), 108);
  h.write(octal(0, 8), 116);
  // Больше 8 ГБ восьмеричное число не помещается, тогда размер пишется двоичным.
  if (size < 8 ** 11) h.write(octal(size, 12), 124);
  else {
    h[124] = 0x80;
    h.writeBigUInt64BE(BigInt(size), 128);
  }
  // Время у всех одно: тот же код даёт тот же архив.
  h.write(octal(0, 12), 136);
  h.write('        ', 148);
  h.write('0', 156);
  h.write('ustar\u000000', 257);
  h.write(prefix, 345);
  h.write(`${h.reduce((n, x) => n + x, 0).toString(8).padStart(6, '0')}\0 `, 148);
  return h;
}
export const tarPad = (size: number): Buffer => Buffer.alloc((BLOCK - (size % BLOCK)) % BLOCK);
export const TAR_END = Buffer.alloc(BLOCK * 2);

export interface Entry {
  path: string;
  size: number;
  exec: boolean;
}
export function readHeader(h: Buffer): Entry | null {
  if (h.length < BLOCK || h.every((x) => x === 0)) return null;
  const text = (from: number, to: number) => h.subarray(from, to).toString('utf8').replace(/\0[\s\S]*$/, '');
  const sum = parseInt(text(148, 156).trim(), 8);
  const real = h.reduce((n, x, i) => n + (i >= 148 && i < 156 ? 32 : x), 0);
  if (sum !== real) throw new Error('Архив испорчен');
  const prefix = text(345, 500);
  // Ссылок, папок и всего необычного в наших архивах нет.
  if (!['0', '\0'].includes(String.fromCharCode(h[156]))) throw new Error('В архиве есть то, чего там быть не должно');
  const size = h[124] & 0x80 ? Number(h.readBigUInt64BE(128)) : parseInt(text(124, 136).trim(), 8);
  return { path: prefix ? `${prefix}/${text(0, 100)}` : text(0, 100), size, exec: (parseInt(text(100, 108).trim(), 8) & 0o100) !== 0 };
}

/** Читает архив по порядку. take получает содержимое кусками и ждать следующий кусок не обязан. */
export async function readTar(input: Readable, take: (e: Entry) => { data: (part: Buffer) => Promise<void> | void; end: () => Promise<void> | void }): Promise<void> {
  let rest: Buffer = Buffer.alloc(0);
  let left = 0;
  let pad = 0;
  let now: ReturnType<typeof take> | null = null;
  for await (const part of input) {
    rest = rest.length ? Buffer.concat([rest, part as Buffer]) : (part as Buffer);
    for (;;) {
      if (now) {
        const n = Math.min(left, rest.length);
        if (n) await now.data(rest.subarray(0, n));
        rest = rest.subarray(n);
        left -= n;
        if (left) break;
        await now.end();
        now = null;
      }
      const skip = Math.min(pad, rest.length);
      rest = rest.subarray(skip);
      pad -= skip;
      if (pad || rest.length < BLOCK) break;
      const e = readHeader(rest.subarray(0, BLOCK));
      rest = rest.subarray(BLOCK);
      if (!e) continue;
      left = e.size;
      pad = (BLOCK - (e.size % BLOCK)) % BLOCK;
      now = take(e);
    }
  }
  if (now || left) throw new Error('Архив оборван');
}
