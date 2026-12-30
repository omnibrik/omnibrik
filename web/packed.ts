// Рядом с каждым файлом интерфейса кладёт сжатую копию: сервер отдаёт её как есть и не тратит время на сжатие.
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { brotliCompress, constants, gzip } from 'node:zlib';
import type { Plugin } from 'vite';

const [br, gz] = [promisify(brotliCompress), promisify(gzip)];

export function packed(): Plugin {
  let dir = '';
  return {
    name: 'crm-packed',
    apply: 'build',
    configResolved: (c) => { dir = resolve(c.root, c.build.outDir); },
    async closeBundle() {
      const files = (await readdir(dir, { recursive: true })).filter((x) => /\.(js|css|html|svg)$/.test(x));
      await Promise.all(files.map(async (file) => {
        const body = await readFile(join(dir, file));
        if (body.length < 1024) return;
        // Самое сильное сжатие большому файлу стоит десятка секунд и почти ничего не выигрывает.
        const quality = body.length > 300_000 ? 9 : 11;
        const [small, usual] = await Promise.all([br(body, { params: { [constants.BROTLI_PARAM_QUALITY]: quality, [constants.BROTLI_PARAM_SIZE_HINT]: body.length } }), gz(body, { level: 9 })]);
        await Promise.all([writeFile(join(dir, `${file}.br`), small), writeFile(join(dir, `${file}.gz`), usual)]);
      }));
    },
  };
}
