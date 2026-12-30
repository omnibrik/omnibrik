// Управление копией. Эти адреса всегда отвечает рабочая система, даже когда человек смотрит в копию: право проверяется по его настоящему входу.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { CopyBase, CopyCompare, CopyInside, CopyState } from '@crm/shared/sandbox';
import { tr } from '@crm/shared/i18n';
import { PLACE_COOKIE } from '@crm/shared/sandbox';
import { need } from '../../core/access.ts';
import { coverRoutes } from '../../core/coverage.ts';
import { conflict } from '../../core/errors.ts';
import { everySecond } from '../../core/events.ts';
import { read } from '../../core/read.ts';
import type { Sql } from '../../db.ts';
import { applyDeploy, compareView, planDeploy } from './compare.ts';
import { make, makeIdle, remove, removeIdle, wakeUp } from './make.ts';
import { choices } from './pack.ts';
import { placeOptions } from './proxy.ts';
import { ask, close, isUp, open, rest } from './runner.ts';
import { loadCopy, stateOf } from './store.ts';

export const optionsSchema = z.object({
  rows: z.enum(['none', 'example', 'real']).default('example').describe('Строки баз. none: базы пустые; example: вымышленные; real: настоящие, но имена, телефоны, почта и тексты заменены, личные поля и секреты не копируются'),
  limit: z.number().int().min(1, 'Хотя бы одна').max(1000, 'Не больше 1000').default(20).describe('Сколько строк в каждой базе'),
  bases: z.array(z.guid()).max(500).optional().describe('Из каких баз брать настоящие строки, id. Без него: из всех, которые вам можно выгружать целиком'),
  open: z.array(z.string().max(60)).max(2000).optional().describe('id текстовых полей, которые остаются как есть, например названия услуг. Остальной текст заменяется'),
});
const take = z.record(z.string().max(120), z.enum(['all', 'safe']));
export const deploySchema = z.object({ take, publish: z.array(z.string().max(120)).max(500).default([]) });

coverRoutes(
  [{ op: 'sandbox.create' }, 'POST /copy'], [{ op: 'sandbox.remove' }, 'DELETE /copy'], [{ op: 'sandbox.doc' }, 'POST /copy/plan', 'POST /copy/apply'],
  [{ op: 'sandbox.time' }, 'POST /copy/time'], [{ op: 'sandbox.answer' }, 'POST /copy/sent/:id/answer', 'DELETE /copy/sent/:id/kept', 'PUT /copy/answers'], [{ op: 'sandbox.reply' }, 'POST /copy/sent/:id/reply'],
  [{ none: 'Меняет только вид страницы в браузере человека. Агент работает в копии отдельным подключением.' }, 'POST /copy/enter', 'POST /copy/leave'],
  [{ none: 'Очищает список показанного внутри копии, в работе компании ничего не меняет.' }, 'DELETE /copy/sent'],
);

export async function needCopy(sql: Sql): Promise<string> {
  const c = await loadCopy(sql);
  if (c?.status !== 'ready') throw conflict(c?.status === 'making' ? 'Пробная копия ещё создаётся, подождите минуту' : 'Пробной копии нет. Создайте её в «Настройках», «Пробная копия»');
  return c.db;
}

export default async function routes(app: FastifyInstance): Promise<void> {
  const { sql } = app;
  await open(sql);
  await wakeUp(sql);
  let next = 0;
  everySecond(async function copyRest() {
    if (Date.now() < next) return;
    next = Date.now() + 3_600_000;
    await removeIdle(sql);
  });
  // Простой смотрит каждый процесс, а не только дежурный: копию останавливает тот, кто её запустил.
  const timer = setInterval(() => void rest(sql).catch((e) => console.error(tr('Пробная копия:'), e)), 5000).unref();
  app.addHook('onClose', async () => {
    clearInterval(timer);
    await makeIdle();
    await close();
  });
  const may = (req: FastifyRequest) => need(req, 'sandbox');
  /** Просьба к копии от имени того, кто её проверяет. */
  const pass = async <T>(req: FastifyRequest, method: string, url: string, body?: unknown): Promise<T> => {
    may(req);
    return ask<T>(sql, await needCopy(sql), method, url, body);
  };

  app.get('/copy', async (req): Promise<CopyState> => {
    may(req);
    return stateOf(await loadCopy(sql), isUp());
  });
  app.get('/copy/choices', async (req): Promise<CopyBase[]> => choices(sql, may(req)));
  app.post('/copy', async (req): Promise<CopyState> => {
    await make(sql, may(req), read(optionsSchema, req.body));
    return stateOf(await loadCopy(sql), false);
  });
  app.delete('/copy', async (req, reply) => {
    await remove(sql, may(req));
    reply.clearCookie(PLACE_COOKIE, placeOptions);
    return { ok: true };
  });

  // ——— Войти и проверить ———

  /** Билет на вход. Сам вход совершает браузер в копии: рабочая система её сеансов не знает. */
  app.post('/copy/enter', async (req, reply) => {
    const u = may(req);
    const { userId } = read(z.object({ userId: z.guid().nullable().default(null) }), req.body);
    const r = await pass<{ ticket: string }>(req, 'POST', '/ticket', { userId, want: u.id });
    reply.setCookie(PLACE_COOKIE, 'copy', { ...placeOptions, maxAge: 30 * 86_400 });
    return r;
  });
  app.post('/copy/leave', async (_req, reply) => {
    reply.clearCookie(PLACE_COOKIE, placeOptions).clearCookie('crm_copy_session', { path: '/' });
    return { ok: true };
  });
  app.get('/copy/inside', async (req) => pass<CopyInside>(req, 'GET', '/inside'));
  app.post('/copy/time', async (req) => pass<{ shift: number }>(req, 'POST', '/time', req.body));
  app.get('/copy/sent', async (req) => pass(req, 'GET', `/sent?${new URLSearchParams(req.query as Record<string, string>).toString()}`));
  app.delete('/copy/sent', async (req) => pass(req, 'DELETE', '/sent'));
  const number = (req: FastifyRequest) => read(z.object({ id: z.coerce.number().int().positive() }), req.params).id;
  app.post('/copy/sent/:id/answer', async (req) => pass(req, 'POST', `/sent/${number(req)}/answer`, req.body));
  app.delete('/copy/sent/:id/kept', async (req) => pass(req, 'DELETE', `/sent/${number(req)}/kept`));
  app.post('/copy/sent/:id/reply', async (req) => pass(req, 'POST', `/sent/${number(req)}/reply`, req.body));
  app.put('/copy/answers', async (req) => pass(req, 'PUT', '/answers', req.body));

  // ——— Внедрить ———

  app.get('/copy/changes', async (req): Promise<CopyCompare> => compareView(sql, may(req), await needCopy(sql)));
  app.post('/copy/plan', async (req) => planDeploy(app, may(req), read(deploySchema, req.body)));
  app.post('/copy/apply', { config: { fresh: true } }, async (req) => applyDeploy(app, may(req), read(deploySchema.extend({ stamp: z.string().min(1).max(100) }), req.body)));
}
