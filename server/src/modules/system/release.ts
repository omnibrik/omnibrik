// Файл выпуска: crm-1.2.0.tar. Внутри release.json (что это за версия и суммы всех файлов), release.sig (подпись Ed25519) и files.tar.gz.
// Подпись стоит на описании, а описание перечисляет каждый файл, поэтому поменять в архиве нельзя ничего.
// Проверяет его и сама CRM, когда файл загрузили, и служба обновления: ей словам CRM верить нельзя.
import { createHash, createPrivateKey, createPublicKey, sign, verify, type KeyObject } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, open, rm, symlink, writeFile, type FileHandle } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { createGunzip } from 'node:zlib';
import { z } from 'zod';
import { tr } from '@crm/shared/i18n';
import { RELEASE_KEYS } from '@crm/shared/upgrade/keys';
import { compareVersions, VERSION, type AllNews } from '@crm/shared/upgrade/system';
import { AppError, bad } from '../../core/errors.ts';
import { swap } from '../../core/swap.ts';
import { readHeader, readTar } from './tar.ts';

const version = z.string().regex(VERSION);
const sha = z.string().regex(/^[0-9a-f]{64}$/);
/** Путь внутри программы: без «..», без корня диска и обратных черт. */
const path = z.string().min(1).max(255).refine((p) => !/^\/|\\|:|\0/.test(p) && p.split('/').every((x) => x && x !== '.' && x !== '..'));
/** Язык → список изменений. Языков в новом выпуске может быть больше, чем знает эта версия. */
const news = z.record(z.string().max(10), z.array(z.object({ version, date: z.string().max(10), about: z.string().max(20_000), parts: z.array(z.object({ kind: z.enum(['new', 'changed', 'todo', 'fixed']), items: z.array(z.string().max(5000)).max(200) })).max(10) })).max(500));
const info = z.object({
  format: z.number().int(), product: z.literal('crm'), version, date: z.string().max(10),
  /** Самая старая версия, с которой умеет переходить эта. */
  from: version,
  platform: z.string().max(40), node: z.string().max(20), postgres: z.number().int(),
  migrations: z.array(z.string().max(200)).max(5000), news,
  payload: z.object({ size: z.number().int().positive(), sha256: sha }),
  /** Файл: размер, сумма и отметка «программа». */
  files: z.record(path, z.tuple([z.number().int().nonnegative(), sha, z.union([z.literal(0), z.literal(1)])])),
  links: z.record(path, z.string().max(255)),
});
export type Release = z.infer<typeof info> & { news: AllNews };
export const RELEASE_FORMAT = 1;
export const PLATFORM = `${process.platform}-${process.arch}`;
const HEAD = 'crm-release\n';
/** Описание с суммами нескольких тысяч файлов. */
const MAX_INFO = 16 * 1024 * 1024;
export const MAX_RELEASE = 600 * 1024 * 1024;

// ——— Подпись ———

const PUBLIC = Buffer.from('302a300506032b6570032100', 'hex');
export const publicOf = (key: KeyObject): string => createPublicKey(key.export({ type: 'pkcs8', format: 'pem' }) as string).export({ type: 'spki', format: 'der' }).subarray(PUBLIC.length).toString('base64');
export const signText = (text: Buffer, key: KeyObject | string): string => sign(null, Buffer.concat([Buffer.from(HEAD), text]), typeof key === 'string' ? createPrivateKey(key) : key).toString('base64');
export function needSign(text: Buffer, value: string, keys = RELEASE_KEYS): void {
  if (!keys.length) throw bad('В этой сборке CRM нет ключа выпусков, поэтому проверить подпись нечем. Обновить её файлом нельзя');
  const ok = keys.some((k) => {
    try {
      return verify(null, Buffer.concat([Buffer.from(HEAD), text]), createPublicKey({ key: Buffer.concat([PUBLIC, Buffer.from(k, 'base64')]), format: 'der', type: 'spki' }), Buffer.from(value, 'base64'));
    } catch {
      return false;
    }
  });
  if (!ok) throw new AppError(400, 'sign', tr('Подпись не сходится: этот файл выпустил кто-то другой или его изменили. Ставить его нельзя'));
}

// ——— Чтение ———

const torn = () => bad('Это не файл выпуска CRM, или он скачался не целиком');
async function entry(file: FileHandle, at: number, name: string, max: number): Promise<{ from: number; size: number; next: number }> {
  const head = Buffer.alloc(512);
  await file.read(head, 0, 512, at);
  let e;
  try {
    e = readHeader(head);
  } catch {
    e = null;
  }
  if (e?.path !== name || e.size > max) throw torn();
  return { from: at + 512, size: e.size, next: at + 512 + Math.ceil(e.size / 512) * 512 };
}
export interface Opened {
  info: Release;
  /** Описание и подпись, как они лежат в файле: служба хранит их рядом с программой. */
  text: Buffer;
  sign: string;
  payload: { from: number; size: number };
}
/** Читает и проверяет описание. Сами файлы ещё не проверены. */
export async function openRelease(at: string, keys = RELEASE_KEYS): Promise<Opened> {
  const file = await open(at, 'r').catch(() => {
    throw torn();
  });
  try {
    const part = async (e: { from: number; size: number }) => {
      const out = Buffer.alloc(e.size);
      if ((await file.read(out, 0, e.size, e.from)).bytesRead !== e.size) throw torn();
      return out;
    };
    const a = await entry(file, 0, 'release.json', MAX_INFO);
    const b = await entry(file, a.next, 'release.sig', 200);
    const text = await part(a);
    const mark = (await part(b)).toString('utf8').trim();
    needSign(text, mark, keys);
    let at = b.next;
    // Между подписью и файлами лежит install.sh для первой установки: он есть и среди подписанных файлов.
    const c = await entry(file, at, 'install.sh', 1024 * 1024);
    at = c.next;
    const d = await entry(file, at, 'files.tar.gz', MAX_RELEASE);
    const raw = JSON.parse(text.toString('utf8')) as { format?: number };
    if (typeof raw.format === 'number' && raw.format > RELEASE_FORMAT) throw bad('Этот выпуск упакован по-новому. Сначала поставьте предыдущую версию');
    const r = info.safeParse(raw);
    if (!r.success || r.data.payload.size !== d.size) throw torn();
    return { info: r.data as Release, text, sign: mark, payload: { from: d.from, size: d.size } };
  } finally {
    await file.close();
  }
}
/** Можно ли поставить эту версию вместо стоящей. */
export function needPath(info: Pick<Release, 'version' | 'from' | 'platform'>, now: string, platform = PLATFORM): void {
  if (info.platform !== platform) throw bad(tr('Этот выпуск собран для другой системы: {their}, а здесь {ours}', { their: info.platform, ours: platform }));
  if (compareVersions(info.version, now) === 0) throw bad(tr('Версия {version} уже стоит', { version: now }));
  if (compareVersions(info.version, now) < 0) throw bad(tr('Стоит более новая версия {now}. Чтобы вернуться назад, восстановите копию, сделанную перед обновлением', { now }));
  if (compareVersions(now, info.from) < 0) throw bad(tr('С версии {now} сразу на {version} перейти нельзя. Сначала поставьте {from}', { now, version: info.version, from: info.from }));
}
async function sumOf(at: string, from: number, size: number): Promise<string> {
  const hash = createHash('sha256');
  for await (const part of createReadStream(at, { start: from, end: from + size - 1 })) hash.update(part as Buffer);
  return hash.digest('hex');
}
/** Целы ли сами файлы: скачалось ли всё и то ли. */
export async function needWhole(at: string, r: Opened): Promise<void> {
  if ((await sumOf(at, r.payload.from, r.payload.size)) !== r.info.payload.sha256) throw bad('Файл выпуска скачался с ошибкой. Скачайте его ещё раз');
}

/** Раскладывает программу в папку. Каждый файл сверяется с подписанным списком: лишний, пропавший или изменённый останавливает распаковку. */
export async function unpack(at: string, r: Opened, to: string): Promise<void> {
  const temp = `${to}.new`;
  await rm(temp, { recursive: true, force: true });
  await mkdir(temp, { recursive: true, mode: 0o755 });
  const left = new Map(Object.entries(r.info.files));
  const made = new Set<string>();
  try {
    await readTar(createReadStream(at, { start: r.payload.from, end: r.payload.from + r.payload.size - 1 }).pipe(createGunzip()), (e) => {
      const want = left.get(e.path);
      if (!want || want[0] !== e.size) throw bad(tr('В архиве лишний или изменённый файл: {name}', { name: e.path }));
      left.delete(e.path);
      const full = resolve(temp, e.path);
      const hash = createHash('sha256');
      let file: FileHandle | null = null;
      const ready = async () => {
        if (file) return file;
        const dir = dirname(full);
        if (!made.has(dir)) await mkdir(dir, { recursive: true, mode: 0o755 });
        made.add(dir);
        return (file = await open(full, 'wx', want[2] ? 0o755 : 0o644));
      };
      return {
        async data(part) {
          hash.update(part);
          await (await ready()).writeFile(part);
        },
        async end() {
          await (await ready()).close();
          if (hash.digest('hex') !== want[1]) throw bad(tr('Файл {name} в архиве испорчен', { name: e.path }));
        },
      };
    });
    if (left.size) throw bad(tr('В архиве не хватает файлов: {names}', { names: [...left.keys()].slice(0, 5).join(', ') }));
    for (const [from, target] of Object.entries(r.info.links)) {
      await mkdir(dirname(resolve(temp, from)), { recursive: true });
      const full = resolve(dirname(resolve(temp, from)), target);
      if (!full.startsWith(resolve(temp))) throw torn();
      await symlink(process.platform === 'win32' ? full.replace(temp, to) : target, resolve(temp, from), 'junction');
    }
    await writeFile(resolve(temp, 'release.json'), r.text);
    await writeFile(resolve(temp, 'release.sig'), r.sign);
    await rm(to, { recursive: true, force: true });
    await swap(temp, to);
  } catch (e) {
    await rm(temp, { recursive: true, force: true });
    throw e;
  }
}

// ——— Список выпусков по адресу ———

const feed = z.object({ product: z.literal('crm'), releases: z.array(z.object({ version, date: z.string().max(10), from: version, platform: z.string().max(40), file: z.string().max(1000), bytes: z.number().int().positive().max(MAX_RELEASE), sha256: sha })).max(500), news });
export type Feed = z.infer<typeof feed> & { news: AllNews };
/** versions.json: { signed: «сам список текстом», sign }. */
export function readFeed(text: string, keys = RELEASE_KEYS): Feed {
  let raw: { signed?: unknown; sign?: unknown };
  try {
    raw = JSON.parse(text) as typeof raw;
  } catch {
    raw = {};
  }
  if (typeof raw?.signed !== 'string' || typeof raw.sign !== 'string') throw bad('По этому адресу нет списка выпусков CRM');
  needSign(Buffer.from(raw.signed), raw.sign, keys);
  const r = feed.safeParse(JSON.parse(raw.signed));
  if (!r.success) throw bad('Список выпусков записан по-новому. Скачайте новую версию файлом');
  return r.data as Feed;
}
export const writeFeed = (list: Feed, key: KeyObject | string): string => {
  const signed = JSON.stringify(list);
  return `${JSON.stringify({ signed, sign: signText(Buffer.from(signed), key) })}\n`;
};
