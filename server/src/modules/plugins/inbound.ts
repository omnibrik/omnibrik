// Адреса модуля, на которые пишут чужие сервисы. Входа у них нет, поэтому открывает их только случайная часть адреса, а частота и размер ограничены.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Json } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { say, type PluginHook } from '@crm/shared/plugin';
import { AppError, missing } from '../../core/errors.ts';
import { sameHash, tokenHash } from '../../core/security.ts';
import type { Sql } from '../../db.ts';
import { guard } from '../engine/public.ts';
import { enqueue, execute, note, type Work } from './runner.ts';
import { answerStep } from './steps.ts';
import { plugins, type Live } from './store.ts';

const LIMIT = 1024 * 1024;

/** Тело как объект, если это JSON или форма; рядом всегда лежит исходный текст: по нему считают подпись. */
function parse(raw: string, type: string): Json {
  if (type.includes('json') || /^\s*[[{]/.test(raw)) {
    try {
      return JSON.parse(raw) as Json;
    } catch {
      return null;
    }
  }
  return type.includes('x-www-form-urlencoded') ? Object.fromEntries(new URLSearchParams(raw)) : null;
}
function find(token: string, id: string): { p: Live; hook: PluginHook } {
  const mine = tokenHash(token);
  const p = plugins().find((x) => x.state !== 'removed' && sameHash(tokenHash(x.hookToken), mine));
  const hook = p?.file.hooks.find((h) => h.id === id);
  if (!p || !hook) throw missing('Этот адрес не работает');
  // Сервис повторит запрос позже, когда модуль снова включат.
  if (p.state !== 'on') throw new AppError(503, 'off', tr('Модуль «{name}» выключен', { name: p.name }));
  return { p, hook };
}

/** Что вернула функция: { status, type, body } или просто значение, оно уйдёт как JSON. */
function reply(res: FastifyReply, value: Json): FastifyReply {
  const own = typeof value === 'object' && value !== null && !Array.isArray(value) && Object.keys(value).length > 0 && Object.keys(value).every((k) => ['status', 'type', 'body'].includes(k)) ? (value as { status?: unknown; type?: unknown; body?: unknown }) : null;
  const status = typeof own?.status === 'number' && own.status >= 200 && own.status < 600 ? Math.floor(own.status) : 200;
  const body = own ? (own.body ?? '') : value;
  const type = own && typeof own.type === 'string' && /^[\w.+-]+\/[\w.+-]+$/.test(own.type) ? own.type : typeof body === 'string' ? 'text/plain' : 'application/json';
  // Адрес открыт на домене CRM, поэтому в браузере такой ответ не выполнит ни строчки кода.
  return res.status(status).header('content-security-policy', "sandbox; default-src 'none'").header('x-content-type-options', 'nosniff').type(`${type}; charset=utf-8`).send(typeof body === 'string' ? body : JSON.stringify(body));
}

async function take(app: FastifyInstance, req: FastifyRequest, res: FastifyReply): Promise<unknown> {
  const { token, id } = req.params as { token: string; id: string };
  const { p, hook } = find(token, id);
  const sql: Sql = app.sql;
  const raw = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';
  const headers = Object.fromEntries(Object.entries(req.headers).filter(([k, v]) => k !== 'cookie' && v !== undefined).map(([k, v]) => [k, Array.isArray(v) ? v.join(', ') : v!]));
  const work: Work = { kind: 'hook', title: hook.id, handler: hook.run, input: { hook: hook.id, method: req.method, query: { ...(req.query as Record<string, string>) }, headers, body: parse(raw, String(req.headers['content-type'] ?? '').toLowerCase()), raw } };
  if (!hook.answer) {
    await enqueue(sql, p, work);
    return { ok: true };
  }
  const r = await execute(app, p, work);
  await note(sql, p, { ...work, title: say(hook.name) }, r);
  if (r.error) throw new AppError(r.error.own ? 422 : 502, 'module', r.error.own ? r.error.text : tr('Модуль «{name}» не справился с запросом', { name: p.name }));
  return reply(res, r.value);
}

export default async function inbound(app: FastifyInstance): Promise<void> {
  await app.register(async (own) => {
    own.removeAllContentTypeParsers();
    own.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: LIMIT }, (_req, body, done) => done(null, body));
    own.route({ method: ['GET', 'POST', 'PUT'], url: '/modules/hook/:token/:id', config: { public: true }, preHandler: guard('module-hook', 600, 600), bodyLimit: LIMIT, exposeHeadRoute: false, handler: (req, res) => take(app, req, res) });
  });
  app.post('/modules/answer/:token', { config: { public: true }, preHandler: guard('module-answer', 240, 60) }, async (req) => {
    const b = (typeof req.body === 'object' && req.body !== null ? req.body : {}) as { output?: Json; error?: unknown };
    await answerStep(app.sql, (req.params as { token: string }).token, { output: b.output, ...(typeof b.error === 'string' && b.error ? { error: b.error } : {}) });
    return { ok: true };
  });
}
