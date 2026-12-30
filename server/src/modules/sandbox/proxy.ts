// Кто сейчас смотрит в копию, тому рабочий сервер отвечает её словами. Стоит раньше всех маршрутов.
import http, { type IncomingMessage, type OutgoingHttpHeaders, type ServerResponse } from 'node:http';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { can } from '@crm/shared/rights';
import { tr } from '@crm/shared/i18n';
import { PLACE_COOKIE, PLACE_HEADER } from '@crm/shared/sandbox';
import { config } from '../../config.ts';
import { AppError } from '../../core/errors.ts';
import type { Sql } from '../../db.ts';
import { readSession } from '../auth/session.ts';
import { awake, INNER, isUp, lost, touch, whenUp } from './runner.ts';
import { loadCopy } from './store.ts';

/** Эти адреса всегда отвечает рабочий сервер: ими копию создают, открывают и внедряют. */
export const CONTROL = '/api/copy';
/** Имена кук копии начинаются так. Остальные, и прежде всего сеанс рабочей системы, в неё не попадают. */
const OWN = /^crm_copy_/;
const HOP = ['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade'];

export const placeOptions = { path: '/', httpOnly: false, sameSite: 'lax' as const, secure: config.secureCookies };
export const inCopy = (req: FastifyRequest): boolean => req.cookies[PLACE_COOKIE] === 'copy';

function headersFor(req: FastifyRequest, extra: Record<string, string>): OutgoingHttpHeaders {
  const out: OutgoingHttpHeaders = {};
  // Свои служебные заголовки сервер ставит сам: присланные снаружи под этими именами отбрасываются.
  for (const [k, v] of Object.entries(req.headers)) if (!HOP.includes(k) && !k.startsWith(INNER) && k !== 'cookie' && k !== 'x-forwarded-for') out[k] = v;
  const cookies = (req.headers.cookie ?? '').split(/;\s*/).filter((c) => OWN.test(c));
  if (cookies.length) out.cookie = cookies.join('; ');
  return { ...out, 'x-forwarded-for': req.ip, ...extra };
}

/** Отдаёт запрос копии как есть. body: уже прочитанное тело, если его успели разобрать. inner: за что рабочая система ручается своим словом. */
export async function forward(sql: Sql, db: string, req: FastifyRequest, reply: FastifyReply, o: { inner?: Record<string, string>; body?: Buffer } = {}): Promise<void> {
  const raw: IncomingMessage = req.raw;
  const live = raw.url?.split('?')[0] === '/api/stream';
  if (live && !isUp()) {
    // Забытая вкладка не должна будить копию. Соединение ждёт, пока копия понадобится кому-то ещё.
    const gone = new AbortController();
    raw.once('close', () => gone.abort());
    await whenUp(gone.signal);
    if (!isUp()) {
      reply.hijack();
      return void raw.destroy();
    }
  }
  const r = await awake(sql, db);
  reply.hijack();
  const out: ServerResponse = reply.raw;
  await new Promise<void>((done) => {
    const fail = () => {
      if (out.headersSent) out.destroy();
      else out.writeHead(503, { 'content-type': 'application/json; charset=utf-8' }).end(JSON.stringify({ error: { code: 'copy_down', message: tr('Пробная копия остановилась. Рабочая система не задета, повторите через несколько секунд') } }));
      done();
    };
    const headers = headersFor(req, o.inner ? { ...o.inner, [INNER]: r.secret } : {});
    if (o.body) headers['content-length'] = o.body.length;
    const up = http.request({ socketPath: r.pipe, method: raw.method, path: raw.url, headers }, (res) => {
      out.writeHead(res.statusCode ?? 502, Object.fromEntries(Object.entries(res.headers).filter(([k]) => !HOP.includes(k))));
      res.on('error', fail).on('end', done).pipe(out);
      res.on('close', () => {
        // Копия упала посреди ответа: обрыв должен быть виден браузеру.
        if (!res.complete) out.destroy();
        done();
      });
    });
    up.on('error', () => {
      void lost(sql, r).catch(() => {});
      fail();
    });
    out.on('close', () => up.destroy());
    if (o.body) up.end(o.body);
    else raw.pipe(up);
  });
  if (!live) touch();
}

const wrongTab = () => new AppError(409, 'place', tr('В другой вкладке вы перешли между рабочей системой и пробной копией. Страница обновится'));

/** Подключается сразу после разбора кук. */
export function throughCopy(app: FastifyInstance, sql: Sql): void {
  app.addHook('onRequest', async (req, reply) => {
    const at = req.routeOptions.url ?? '';
    if (!at.startsWith('/api/') || at === CONTROL || at.startsWith(`${CONTROL}/`)) return;
    const here = inCopy(req);
    const tab = req.headers[PLACE_HEADER];
    // Самое опасное: человек думает, что он в копии, а кнопка сработала бы в рабочей системе.
    if ((tab === '1' && !here) || (tab === '0' && here)) throw wrongTab();
    if (!here) return;
    const user = await readSession(sql, req);
    const copy = user && can(user.access, 'sandbox') ? await loadCopy(sql) : null;
    if (copy?.status !== 'ready') {
      reply.clearCookie(PLACE_COOKIE, placeOptions);
      throw new AppError(user ? 409 : 401, user ? 'place' : 'login', user ? tr('Пробной копии больше нет или она вам не открыта. Вы снова в рабочей системе') : 'Нужно войти');
    }
    await forward(sql, copy.db, req, reply);
    return reply;
  });
}
