// Временная ссылка на файл сообщения: Instagram не принимает файл в запросе, а скачивает его сам. Ссылку подписывает ключ сервера, и живёт она недолго.
import { createReadStream } from 'node:fs';
import { resolve } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { config } from '../../config.ts';
import { missing } from '../../core/errors.ts';
import { codeHash, sameHash } from '../../core/security.ts';
import { filesDir } from '../bases/files.ts';
import { limit } from '../engine/public.ts';

/** Meta ждёт файл до 75 секунд, но может прийти за ним и позже: повтор, превью. */
const MINUTES = 60;
const sign = (id: string, until: string): string => codeHash('instagram-file', `${id}.${until}`).toString('base64url').slice(0, 32);

export function fileLink(id: string, now = Date.now()): string {
  const until = Math.ceil(now / 60_000 + MINUTES).toString(36);
  return new URL(`/api/instagram/file/${id}.${until}.${sign(id, until)}`, config.publicUrl).href;
}
export function openLinks(app: FastifyInstance): void {
  app.get('/instagram/file/:token', { config: { public: true }, exposeHeadRoute: true }, async (req, res) => {
    limit(`meta-file:${req.ip}`, 600);
    const [id, until, mac] = String((req.params as { token: string }).token).split('.');
    const good = !config.sandbox && /^[0-9a-f-]{36}$/i.test(id) && /^[0-9a-z]{1,10}$/.test(until ?? '') && sameHash(Buffer.from(mac ?? ''), Buffer.from(sign(id, until))) && Number.parseInt(until, 36) * 60_000 > Date.now();
    // Отдаём только то, что действительно приложено к сообщению клиенту: ссылка на другой файл бесполезна, даже если её как-то получили.
    const [f] = good ? await app.sql<{ mime: string; size: number; path: string }[]>`select f.mime, f.size, f.path from files f where f.id = ${id} and exists (select 1 from client_files x join client_messages m on m.id = x.message_id where x.file_id = f.id and not m.incoming)` : [];
    if (!f) throw missing('Ссылка не работает');
    return res.type(f.mime).header('content-length', f.size).header('x-content-type-options', 'nosniff').header('content-disposition', 'attachment').header('cache-control', 'no-store').header('x-robots-tag', 'noindex').send(createReadStream(resolve(filesDir(), f.path)));
  });
}
