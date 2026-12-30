import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import { tr, trIn } from '@crm/shared/i18n';
import { can } from '@crm/shared/rights';
import { config, root } from './config.ts';
import { loadUser } from './core/access.ts';
import { crashedAt } from './core/crashes.ts';
import { AppError, forbidden } from './core/errors.ts';
import { ambient, keepInside, openInside } from './core/inside.ts';
import { companyLang, keepLang, openLang, refreshLang, userLang } from './core/lang.ts';
import { refreshMoney } from './core/rates.ts';
import { describe, read, tooNested } from './core/read.ts';
import { pagePolicy } from './core/security.ts';
import type { Sql } from './db.ts';
import { watchByHand } from './modules/config/history.ts';
import { agentRoot } from './modules/agent/index.ts';
import { modules } from './modules/index.ts';
import { admit, needFresh } from './modules/auth/session.ts';
import { portalRoot } from './modules/portal/site.ts';
import { throughCopy } from './modules/sandbox/proxy.ts';

declare module 'fastify' {
  interface FastifyInstance {
    sql: Sql;
  }
}

// Старый адрес этих функций: новые файлы берут их из core/read.ts, чтобы модули не замыкались на app.ts.
export { describe, read };

export async function buildApp(sql: Sql, options: { log?: boolean } = {}): Promise<FastifyInstance> {
  // Обычные 10 секунд на раздел роняли запуск на занятом компьютере: разделы читают базу и собирают схемы.
  const app = Fastify({ logger: options.log ? { level: 'warn' } : false, bodyLimit: 4 * 1024 * 1024, trustProxy: config.trustProxy, pluginTimeout: 120_000 });
  await refreshMoney(sql);
  await refreshLang(sql);
  // Внутри применения настройки маршруты работают в его транзакции: core/inside.ts.
  app.decorate('sql', ambient(sql));
  app.decorateRequest('user', null);
  app.decorateRequest('session', null);
  app.decorateRequest('speech', null);
  await app.register(cookie);
  // Раньше всего остального: кто смотрит в пробную копию, тому рабочая система отвечает её словами.
  if (!config.sandbox) throughCopy(app, sql);
  await app.register(multipart, { limits: { fileSize: 25 * 1024 * 1024, files: 10 } });

  app.setErrorHandler((e, req, reply) => {
    const known = describe(e);
    const say = (text: string) => trIn(req.speech?.lang ?? companyLang(), text);
    if (!known) {
      // Адрес пишется без значений: в нём бывают ссылки, которые сами по себе открывают доступ.
      const at = `${req.method} ${req.routeOptions.url ?? tr('неизвестный адрес')}`;
      crashedAt(e, at, req.user?.id);
      console.error(`${req.user ? tr('{at}, сотрудник {login}', { at, login: req.user.login }) : at}:`, e);
      // Администратору сразу видно, где причина: самому ему до журнала сервера не добраться.
      const seen = req.user && can(req.user.access, 'settings');
      return reply.status(500).send({ error: { code: 'crash', message: say(seen ? tr('Что-то сломалось на сервере. Причина записана в «Настройках», «Сервер и хранение»') : tr('Что-то сломалось на сервере. Попробуйте ещё раз')) } });
    }
    const fields = known.fields && Object.fromEntries(Object.entries(known.fields).map(([id, text]) => [id, say(text)]));
    return reply.status(known.status).send({ error: { code: known.code, message: say(known.message), fields } });
  });

  // В поставке заголовок ставит и Caddy, но Docker и свой прокси бывают без него.
  app.addHook('onRequest', (_req, reply, done) => { reply.header('x-content-type-options', 'nosniff'); done(); });
  app.addHook('onRequest', (req, _reply, done) => openLang(req, done));
  app.addHook('preValidation', (req, _reply, done) => keepLang(req, done));
  app.addHook('preValidation', (req, _reply, done) => keepInside(req, done));
  app.addHook('preValidation', (req, _reply, done) => done(tooNested(req.body) ? new AppError(400, 'bad', 'Неверный запрос') : undefined));
  app.addHook('onRequest', async (req: FastifyRequest) => {
    // Решает найденный маршрут, а не присланная строка: /%61pi/… и http://host/api/… ведут туда же, куда /api/….
    const at = req.routeOptions.url ?? '';
    if (!at.startsWith('/api/') || req.routeOptions.config.public) return;
    // Чужой сайт не может добавить этот заголовок, поэтому не отправит запрос от имени сотрудника.
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.headers['x-crm'] !== '1') throw forbidden('Запрос отклонён');
    const within = openInside(req);
    req.user = within ? (within.user ?? (await loadUser(within.tx ?? sql, within.userId))) : await admit(sql, req);
    if (!req.user) throw new AppError(401, 'login', 'Нужно войти');
    if (within?.stale && req.routeOptions.config.fresh) needFresh(req);
    userLang(req, req.user.lang);
    if (req.user.mustChangePassword && !['/api/me', '/api/me/password', '/api/logout', '/api/signin/prove'].includes(at)) {
      throw new AppError(403, 'change_password', 'Сначала смените временный пароль');
    }
  });

  await app.register(
    async (api) => {
      watchByHand(api);
      for (const m of modules) await api.register(m);
      api.all('/*', { config: { public: true } }, async () => {
        throw new AppError(404, 'missing', 'Такого адреса нет');
      });
    },
    { prefix: '/api' },
  );

  await agentRoot(app);
  await portalRoot(app);

  const dist = resolve(root, 'web/dist');
  if (existsSync(resolve(dist, 'index.html'))) {
    // Внутри чужого сайта открываются только форма и чат, и только на разрешённых адресах: modules/portal/site.ts.
    // Рядом с файлами лежат сжатые копии (web/packed.ts): телефон загружает втрое меньше.
    await app.register(fastifyStatic, {
      root: dist, wildcard: false, preCompressed: true,
      setHeaders: (reply, path) => {
        // Странице «Разрешить доступ» запрет строже уже поставлен в modules/agent.
        if (/\.html(\.br|\.gz)?$/.test(path)) reply.getHeader('content-security-policy') ?? reply.header('content-security-policy', pagePolicy("'self'"));
        // Имя такого файла меняется вместе с содержимым, переспрашивать о нём незачем.
        else if (/[\\/]assets[\\/]/.test(path)) reply.header('cache-control', 'public, max-age=31536000, immutable');
      },
    });
    // Файла прошлой версии больше нет: вместо страницы отвечаем «не найдено», и вкладка поймёт, что её пора обновить.
    app.get('/assets/*', (_req, reply) => reply.status(404).type('text/plain').send('Not found'));
    app.get('/*', (_req, reply) => reply.sendFile('index.html'));
  }
  return app;
}
