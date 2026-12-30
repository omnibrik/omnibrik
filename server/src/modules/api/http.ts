// /api/v1: внешний вход. Маршруты без сессии, каждый запрос проверяет ключ.
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { tr } from '@crm/shared/i18n';
import { crashedAt } from '../../core/crashes.ts';
import { describe, read } from '../../core/read.ts';
import { AppError, bad, missing } from '../../core/errors.ts';
import { userLang } from '../../core/lang.ts';
import { audit } from '../../core/events.ts';
import { ChoiceError, getOperation, needOperation, runOperation } from '../../core/operations.ts';
import { filesDir, saveFile } from '../bases/files.ts';
import { LimitError, openToken, type Opened } from './keys.ts';
import { openapi } from './openapi.ts';

const open = { config: { public: true } };

export default async function v1(app: FastifyInstance) {
  const { sql } = app;

  app.setErrorHandler((e, req, reply) => {
    const x = describe(e);
    if (!x) {
      crashedAt(e, `${req.method} ${req.routeOptions.url ?? ''}`);
      console.error(`${req.method} ${req.url.split('?')[0]}`, e);
      return reply.status(500).send({ error: { code: 'crash', message: tr('Что-то сломалось на сервере. Попробуйте ещё раз') } });
    }
    if (x instanceof LimitError) reply.header('retry-after', x.retryAfter);
    if (x.status === 401) reply.header('www-authenticate', 'Bearer');
    return reply.status(x.status).send({
      error: { code: x.code, message: tr(x.message), ...(x.fields ? { fields: Object.fromEntries(Object.entries(x.fields).map(([k, v]) => [k, tr(v)])) } : {}), ...(x instanceof ChoiceError && x.options.length ? { options: x.options } : {}) },
    });
  });

  async function enter(req: FastifyRequest, reply: FastifyReply): Promise<Opened> {
    const o = await openToken(sql, req.headers.authorization, req.ip);
    userLang(req, o.caller.user.lang);
    reply.header('ratelimit-limit', o.key.rate).header('ratelimit-remaining', o.left).header('ratelimit-reset', o.reset).header('cache-control', 'no-store');
    return o;
  }

  app.get('/openapi.json', open, async () => openapi());

  /** Файл целиком, без base64: содержимое идёт потоком и не занимает память. */
  app.get('/files/:id', open, async (req, reply) => {
    const { caller } = await enter(req, reply);
    const { id } = read(z.object({ id: z.guid() }), req.params);
    // Открыт ли файл ключу, решает операция.
    await runOperation(app, caller, 'files.get', { file: id });
    const [f] = await sql<{ name: string; path: string; size: number }[]>`select name, path, size from files where id = ${id}`;
    const full = resolve(filesDir(), f.path);
    if (!(await stat(full).catch(() => null))) throw missing(tr('Файл потерян. Загрузите его заново'));
    return reply.header('content-type', 'application/octet-stream').header('content-length', f.size).header('content-disposition', `attachment; filename="file"; filename*=UTF-8''${encodeURIComponent(f.name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`)
      .header('x-content-type-options', 'nosniff').send(createReadStream(full));
  });
  app.post('/files', open, async (req, reply) => {
    const { caller } = await enter(req, reply);
    needOperation(caller.rights, 'files.add');
    if (!req.isMultipart()) throw bad(tr('Пришлите файл формой multipart/form-data'));
    const part = await req.file();
    if (!part) throw bad(tr('В форме нет файла'));
    const f = await saveFile(sql, part, caller.user.id);
    await audit(sql, { userId: caller.user.id, action: 'operation', entity: caller.via.kind, entityId: caller.via.id, title: caller.via.name, data: { operation: 'files.upload', file: f.id } });
    return f;
  });

  app.post('/:operation', { ...open, bodyLimit: 6 * 1024 * 1024 }, async (req, reply) => {
    const { caller } = await enter(req, reply);
    const { operation } = read(z.object({ operation: z.string().max(60) }), req.params);
    const op = getOperation(operation);
    const dry = req.headers['dry-run'] === 'true';
    if (dry && op?.own && op.kind !== 'read') throw bad(tr('Эту операцию нельзя проверить без записи'));
    const once = req.headers['idempotency-key'];
    if (once !== undefined && (typeof once !== 'string' || !once || once.length > 200)) throw new AppError(400, 'bad', tr('Idempotency-Key это строка до 200 знаков'));
    const r = await runOperation(app, caller, operation, req.body, { dry, once });
    if (r.repeated) reply.header('idempotency-replayed', 'true');
    return r.output;
  });
  for (const method of ['GET', 'PUT', 'PATCH', 'DELETE'] as const) {
    app.route({ method, url: '/:operation', ...open, handler: async (_req, reply) => { reply.header('allow', 'POST'); throw new AppError(405, 'method', tr('Все операции вызываются методом POST с телом JSON')); } });
  }
}
