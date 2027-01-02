// Вложения. Мост присылает файл раньше сообщения, поэтому он сразу ложится в общее хранилище CRM, а сообщение забирает его оттуда.
// Снимки людей и групп приходят тем же путём. Мост забирает их обратно, и после этого они стираются: CRM их не хранит.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { rm, stat } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { resolve } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Db, Sql } from '../../db.ts';
import { filesDir, storeFile } from '../bases/files.ts';
import { absent, DOMAIN, MAX_FILE, WireError } from './kit.ts';
import type { Net } from './nets/index.ts';

const big = () => new WireError(413, 'M_TOO_LARGE');
export async function upload(sql: Sql, req: IncomingMessage, name: string): Promise<string> {
  if (Number(req.headers['content-length'] ?? 0) > MAX_FILE) throw big();
  let size = 0;
  const limit = new Transform({ transform(x: Buffer, _e, done) { size += x.length; done(size > MAX_FILE ? big() : null, x); } });
  req.pipe(limit);
  // Обрыв посреди файла: половину вложения сохранять нельзя.
  req.on('close', () => { if (!req.complete) limit.destroy(new WireError(400, 'M_UNKNOWN')); });
  const mime = String(req.headers['content-type'] ?? '').split(';')[0].trim() || 'application/octet-stream';
  const f = await storeFile(sql, { name, mime, body: limit }, null);
  await sql`insert into messenger_media (id) values (${f.id})`;
  return `mxc://${DOMAIN}/${f.id}`;
}
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const idIn = (url: unknown): string | null => { const id = /^mxc:\/\/crm\.local\/([\w-]+)$/.exec(String(url ?? ''))?.[1] ?? ''; return UUID.test(id) ? id : null; };
/** Адрес файла для моста. ours: его отправляет сотрудник, остальные прислал сам мост. */
export const fileUrl = (id: string, ours = true): string => `mxc://${DOMAIN}/${ours ? 'f' : ''}${id}`;

/** Мосту отдаём только то, что он прислал сам, и то, что приложено к нашим сообщениям этого канала. */
export async function download(sql: Sql, net: Net, id: string, res: ServerResponse): Promise<void> {
  const own = id.startsWith('f') && UUID.test(id.slice(1)) ? id.slice(1) : null;
  const [f] = own ? await sql<{ path: string; mime: string }[]>`select f.path, f.mime from files f where f.id = ${own} and exists (select 1 from client_files x join client_messages m on m.id = x.message_id and not m.incoming join contacts c on c.id = m.contact_id where x.file_id = f.id and c.channel = ${net.channel})`
    : UUID.test(id) ? await sql<{ path: string; mime: string }[]>`select f.path, f.mime from files f join messenger_media m on m.id = f.id where f.id = ${id}` : [];
  const full = f && resolve(filesDir(), f.path);
  const at = full && (await stat(full).catch(() => null));
  if (!at) throw absent('Media not found');
  res.writeHead(200, { 'content-type': f.mime, 'content-length': at.size });
  await pipeline(createReadStream(full), res);
}

/** Файл сообщения: его имя меняется на понятное, а вид и размер уже проверены хранилищем. mime: настоящий вид, если мост назвал его неверно. null: мост назвал то, чего не присылал. */
export async function takeFile(tx: Db, url: unknown, name: (was: string) => string, mime?: string): Promise<{ id: string; path: string; mime: string } | null> {
  const id = idIn(url);
  const [f] = id ? await tx<{ id: string; name: string; path: string; mime: string }[]>`select f.id, f.name, f.path, f.mime from files f join messenger_media m on m.id = f.id where f.id = ${id}` : [];
  if (!f) return null;
  const next = name(f.name);
  if (next !== f.name || (mime && mime !== f.mime)) await tx`update files set name = ${next}, mime = ${mime ?? f.mime} where id = ${f.id}`;
  return { ...f, mime: mime ?? f.mime };
}
/** Одно ли это содержимое. Имя ни о чём не говорит: снимки у моста называются одинаково. null: файла нет. */
export async function sameFile(db: Db, a: string | null, b: string | null): Promise<boolean> {
  if (!a || !b) return a === b;
  const list = await db<{ size: number; path: string }[]>`select size, path from files where id in (${a}, ${b})`;
  if (list.length < 2 || list[0].size !== list[1].size) return false;
  const [x, y] = await Promise.all(list.map(async (f) => { const hash = createHash('sha256'); await pipeline(createReadStream(resolve(filesDir(), f.path)), hash); return hash.digest('hex'); }));
  return x === y;
}
/** Снимок или уменьшенная копия: больше не нужны. То, что уже взяло сообщение, остаётся. */
export async function dropMedia(sql: Sql, url: unknown): Promise<void> {
  const id = idIn(url);
  const [f] = id ? await sql<{ path: string }[]>`delete from files f using messenger_media m where f.id = ${id} and m.id = f.id and f.used_at is null returning f.path` : [];
  if (f) await rm(resolve(filesDir(), f.path), { force: true });
}
