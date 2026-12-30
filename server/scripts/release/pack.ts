// Собирает файл выпуска из готового списка файлов. Одинаковое содержимое даёт одинаковый архив на любом компьютере.
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { readFile, rm, stat } from 'node:fs/promises';
import { once } from 'node:events';
import { finished } from 'node:stream/promises';
import { createGzip } from 'node:zlib';
import type { KeyObject } from 'node:crypto';
import type { AllNews } from '@crm/shared/upgrade/system';
import { RELEASE_FORMAT, signText, type Release } from '../../src/modules/system/release.ts';
import { TAR_END, tarHeader, tarPad } from '../../src/modules/system/tar.ts';

export interface Pack {
  version: string;
  date: string;
  from: string;
  platform: string;
  node: string;
  news: AllNews;
  migrations: string[];
  /** Путь внутри программы → файл на диске или само содержимое. */
  files: Map<string, string | Buffer>;
  exec: (path: string) => boolean;
  links: Record<string, string>;
  install: Buffer;
}
/** Возвращает описание выпуска и сумму готового файла. */
export async function packRelease(p: Pack, to: string, key: KeyObject | string): Promise<{ info: Release; bytes: number; sha256: string }> {
  const inner = `${to}.files`;
  const files: Release['files'] = {};
  try {
    const gz = createGzip({ level: 9 });
    const out = gz.pipe(createWriteStream(inner));
    const put = async (x: Buffer) => void (x.length && !gz.write(x) && (await once(gz, 'drain')));
    const hash = createHash('sha256');
    for (const path of [...p.files.keys()].sort()) {
      const from = p.files.get(path)!;
      const body = typeof from === 'string' ? await readFile(from) : from;
      const exec = p.exec(path);
      files[path] = [body.length, createHash('sha256').update(body).digest('hex'), exec ? 1 : 0];
      await put(tarHeader(path, body.length, exec));
      await put(body);
      await put(tarPad(body.length));
    }
    await put(TAR_END);
    gz.end();
    await finished(out);
    const { size } = await stat(inner);
    const packed = await readFile(inner);
    hash.update(packed);
    const info: Release = {
      format: RELEASE_FORMAT, product: 'crm', version: p.version, date: p.date, from: p.from, platform: p.platform, node: p.node, postgres: 18, migrations: p.migrations, news: p.news,
      payload: { size, sha256: hash.digest('hex') }, files, links: p.links,
    };
    const text = Buffer.from(JSON.stringify(info));
    const whole = createHash('sha256');
    let bytes = 0;
    const file = createWriteStream(to);
    for (const [name, body] of [['release.json', text], ['release.sig', Buffer.from(signText(text, key))], ['install.sh', p.install], ['files.tar.gz', packed]] as [string, Buffer][]) {
      for (const x of [tarHeader(name, body.length, name.endsWith('.sh')), body, tarPad(body.length)]) {
        whole.update(x);
        bytes += x.length;
        if (!file.write(x)) await once(file, 'drain');
      }
    }
    whole.update(TAR_END);
    bytes += TAR_END.length;
    file.end(TAR_END);
    await finished(file);
    return { info, bytes, sha256: whole.digest('hex') };
  } finally {
    await rm(inner, { force: true });
  }
}
