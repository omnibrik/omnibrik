// Адреса /api/modules: установка, настройка, журнал, кнопки и страницы.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Json, RowData } from '@crm/shared/fields';
import { mark, tr } from '@crm/shared/i18n';
import type { Preview } from '@crm/shared/plugin';
import { me, type SessionUser } from '../../core/access.ts';
import { coverRoutes } from '../../core/coverage.ts';
import { AppError, bad, conflict, missing } from '../../core/errors.ts';
import { audit } from '../../core/events.ts';
import { lang } from '@crm/shared/i18n';
import { read } from '../../core/read.ts';
import { needUrl } from '../connections/net.ts';
import { limit } from '../engine/public.ts';
import { downloadModule, listCatalog } from './catalog.ts';
import { install, needKeeper, remove, removePlan, turn } from './install.ts';
import { loadRules, ownSchema, rulesSchema } from './rules.ts';
import { saveAsModule, saveBody } from './save.ts';
import { checkPlugin, giveKey, needSetup, saveRules, saveSettings, settingsBody, signSecret } from './setup.ts';
import { askBody, askFrom, CRM_PAGE_JS, listSpots, needOn, openBlocks, openFrame, PAGE_POLICY, pageHtml, pressButton, subjectBody } from './spots.ts';
import { needPlugin, plugin, unset } from './store.ts';
import { listPlugins, listRuns, pluginCard } from './views.ts';

const HUMAN = mark('Ключ и секрет подписи для программы разработчика показываются один раз тому, кто их выпускает.');
const SCREEN = mark('Страница модуля рисуется на экране человека. Агент делает то же операциями и кнопками модуля');
coverRoutes(
  [{ op: 'modules.check' }, 'POST /modules/preview'], [{ op: ['modules.install', 'modules.update'] }, 'POST /modules', 'POST /modules/:id/revert'], [{ op: 'modules.switch' }, 'POST /modules/:id/switch'], [{ op: 'modules.remove' }, 'DELETE /modules/:id'],
  [{ op: ['modules.settings', 'modules.open', 'modules.secret'] }, 'PUT /modules/:id/settings'], [{ op: 'modules.test' }, 'POST /modules/:id/check'], [{ op: 'modules.retry' }, 'POST /modules/:id/runs/:run/retry'], [{ op: 'modules.save' }, 'POST /modules/save'], [{ part: 'modules' }, 'PUT /modules/rules', 'PUT /modules/rules/:id'],
  [{ op: 'modules.press' }, 'POST /modules/:id/buttons/:button'], [{ human: HUMAN }, 'POST /modules/:id/key', 'POST /modules/:id/sign-secret'],
  [{ none: SCREEN }, 'POST /modules/:id/panels/:panel', 'POST /modules/:id/panels/:panel/frame', 'POST /modules/ask'], [{ none: 'Сюда пишут чужие сервисы по секретному адресу модуля' }, 'POST /modules/hook/:token/:id', 'PUT /modules/hook/:token/:id', 'POST /modules/answer/:token'],
);

const one = z.object({ id: z.string().max(60) });
/** Файл прислали, назвали адрес, взяли обновление, которое ждёт согласия, или прошлую версию. */
const source = z.object({ file: z.union([z.string().max(2_000_000), z.record(z.string(), z.unknown())]).optional(), url: z.string().trim().max(1000).optional(), pending: z.string().max(60).optional(), past: z.object({ id: z.string().max(60), version: z.string().max(30) }).optional() });
export type Source = z.infer<typeof source>;
const take = z.array(z.string().max(300)).max(500).default([]);

async function fileFrom(app: FastifyInstance, b: Source & { again?: boolean }): Promise<{ raw: unknown; source: string; again?: boolean }> {
  if ([b.file, b.url, b.pending, b.past].filter((x) => x !== undefined).length !== 1) throw bad(tr('Укажите что-то одно: file или url'));
  if (b.url !== undefined) return { raw: await downloadModule(b.url), source: needUrl(b.url).href, again: b.again };
  if (b.file !== undefined) return { raw: b.file, source: '', again: b.again };
  if (b.past) {
    const p = needPlugin(b.past.id);
    const [v] = await app.sql<{ file: unknown; source: string }[]>`select file, source from plugin_versions where plugin_id = ${p.id} and version = ${b.past.version} order by id desc limit 1`;
    if (!v) throw missing('Такой версии не было');
    if (b.past.version === p.version) throw conflict(tr('Эта версия уже стоит'));
    return { raw: v.file, source: v.source, again: true };
  }
  const [p] = await app.sql<{ pending: unknown; source: string }[]>`select pending, source from plugins where code = ${b.pending!} and pending is not null`;
  if (!p) throw missing('Обновления, которое ждёт согласия, больше нет');
  // Ждать согласия может и прошлая версия: когда-то ей разрешали больше, чем просит нынешняя.
  return { raw: p.pending, source: p.source, again: true };
}
export async function previewFrom(app: FastifyInstance, u: SessionUser, b: Source & { take?: string[]; again?: boolean }): Promise<Preview> {
  needKeeper(u);
  return (await install(app, u, { ...(await fileFrom(app, b)), take: b.take }, true)).preview;
}

export default async function routes(app: FastifyInstance): Promise<void> {
  const { sql } = app;
  const named = (req: FastifyRequest) => needPlugin(read(one, req.params).id);

  // ——— Что стоит ———

  app.get('/modules', async (req) => {
    needSetup(me(req));
    return { items: await listPlugins(sql), rules: await loadRules(sql) };
  });
  app.get('/modules/:id', async (req) => {
    needSetup(me(req));
    return pluginCard(sql, named(req));
  });
  app.get('/modules/:id/runs', async (req) => {
    needSetup(me(req));
    const q = read(z.object({ failed: z.string().optional(), before: z.guid().optional() }), req.query);
    return listRuns(sql, named(req), { failed: !!q.failed, before: q.before, limit: 50 });
  });
  app.post('/modules/:id/runs/:run/retry', async (req) => {
    const u = needSetup(me(req));
    const p = needOn(read(one, req.params).id);
    const { run } = read(z.object({ run: z.guid('Не найдено') }), req.params);
    const [r] = await sql`update plugin_runs set state = 'waiting', attempts = 0, next_at = now(), error = null where id = ${run} and plugin_id = ${p.id} and state = 'failed' and kind in ('event', 'schedule', 'hook', 'later') returning title`;
    if (!r) throw bad('Повторить можно только событие, расписание или входящий запрос, который закончился ошибкой');
    await audit(sql, { userId: u.id, action: 'retry', entity: 'plugin', entityId: p.id, title: p.name });
    return { ok: true };
  });

  // ——— Поставить, обновить, убрать ———

  app.post('/modules/preview', async (req) => previewFrom(app, me(req), read(source.extend({ take, again: z.boolean().default(false) }), req.body)));
  app.post('/modules', { config: { fresh: true } }, async (req) => {
    const u = me(req);
    needKeeper(u);
    const b = read(source.extend({ take, consent: z.boolean().default(false), stamp: z.string().max(100).optional(), again: z.boolean().default(false) }), req.body);
    const r = await install(app, u, { ...(await fileFrom(app, b)), take: b.take, consent: b.consent, stamp: b.stamp }, false);
    const p = plugin(r.preview.id);
    return { id: r.preview.id, version: r.preview.version, waiting: r.waiting, unset: p ? unset(p) : [] };
  });
  /** Прошлая версия ставится тем же путём, что и новая: с показом прав и без потери правок. */
  app.post('/modules/:id/revert', { config: { fresh: true } }, async (req) => {
    const u = me(req);
    needKeeper(u);
    const p = named(req);
    const b = read(z.object({ version: z.string().max(30), consent: z.boolean().default(false), stamp: z.string().max(100).optional(), dry: z.boolean().default(false), take }), req.body);
    return install(app, u, { ...(await fileFrom(app, { past: { id: p.code, version: b.version } })), consent: b.consent, stamp: b.stamp, take: b.take }, b.dry);
  });
  app.post('/modules/:id/switch', { config: { fresh: true } }, async (req) => {
    await turn(app, me(req), read(one, req.params).id, read(z.object({ on: z.boolean() }), req.body).on);
    return { ok: true };
  });
  app.get('/modules/:id/removal', async (req) => {
    needSetup(me(req));
    return removePlan(sql, named(req));
  });
  app.delete('/modules/:id', { config: { fresh: true } }, async (req) => {
    await remove(app, me(req), read(one, req.params).id, read(z.object({ bases: z.array(z.string().max(120)).max(50).default([]) }), req.body).bases);
    return { ok: true };
  });

  // ——— Настроить ———

  app.put('/modules/:id/settings', { config: { fresh: true } }, async (req) => {
    const u = me(req);
    const p = named(req);
    await saveSettings(app, u, p.code, read(settingsBody, req.body));
    return { unset: unset(needPlugin(p.code)), ok: true };
  });
  app.post('/modules/:id/check', async (req) => checkPlugin(app, me(req), needOn(read(one, req.params).id)));
  app.post('/modules/:id/key', { config: { fresh: true } }, async (req) => giveKey(app, me(req), needOn(read(one, req.params).id)));
  app.post('/modules/:id/sign-secret', { config: { fresh: true } }, async (req) => signSecret(app, me(req), named(req), read(z.object({ again: z.boolean().default(false) }), req.body).again));

  // ——— Правила, каталог и своё ———

  /** Присылают только то, что меняют. */
  const given = (body: unknown) => {
    const all = read(rulesSchema, body);
    return Object.fromEntries(Object.entries(all).filter(([k]) => body && Object.hasOwn(body, k))) as Partial<typeof all>;
  };
  app.put('/modules/rules', { config: { fresh: true } }, async (req) => {
    const b = given(req.body);
    await saveRules(app, me(req), () => b);
    return { ok: true };
  });
  app.put('/modules/rules/:id', { config: { fresh: true } }, async (req) => {
    const p = named(req);
    const own = read(ownSchema, req.body);
    await saveRules(app, me(req), (now) => ({ own: { ...now.own, [p.code]: own } }));
    return { ok: true };
  });
  app.get('/modules/catalog', async (req) => {
    needKeeper(me(req));
    return { items: await listCatalog(sql) };
  });
  app.post('/modules/save', async (req) => saveAsModule(app, me(req), read(saveBody, req.body)));

  // ——— Кнопки и страницы ———

  app.get('/modules/spots', async (req) => listSpots(sql, me(req)));
  app.post('/modules/:id/buttons/:button', async (req) => {
    const { id, button } = read(one.extend({ button: z.string().max(40) }), req.params);
    const b = read(z.object({ subject: subjectBody, values: z.record(z.string().max(60), z.json()).default({}) }), req.body);
    return pressButton(app, me(req), needOn(id), button, b.subject, b.values as RowData);
  });
  const panel = one.extend({ panel: z.string().max(40) });
  app.post('/modules/:id/panels/:panel', async (req) => {
    const q = read(panel, req.params);
    const b = read(z.object({ subject: subjectBody, run: z.string().max(60).optional(), data: z.json().default(null) }), req.body);
    return openBlocks(app, me(req), needOn(q.id), q.panel, b.subject, b.run === undefined ? null : { fn: b.run, data: b.data as Json });
  });
  app.post('/modules/:id/panels/:panel/frame', async (req) => {
    const q = read(panel, req.params);
    return openFrame(app, me(req), needOn(q.id), q.panel, read(z.object({ subject: subjectBody }), req.body).subject, { lang: lang(), host: req.host });
  });

  // Дальше адреса без входа. Человека и объект называет билет: он подписан, живёт пять минут и не даёт больше, чем есть у самого человека и у модуля.
  const often = (kind: string, max: number) => async (req: FastifyRequest) => limit(`${kind}:ip:${req.ip}`, max);
  // Билет длиннее, чем бывает часть пути, поэтому он после знака вопроса. В журналы он не попадает, а через пять минут бесполезен.
  app.get('/modules/page', { config: { public: true }, preHandler: often('module-page', 240) }, async (req, reply) => {
    const q = read(z.object({ ticket: z.string().max(4000), theme: z.enum(['light', 'dark']).default('light') }), req.query);
    const html = await pageHtml(sql, q.ticket, q.theme);
    return reply.header('cache-control', 'no-store').header('referrer-policy', 'no-referrer').header('content-security-policy', PAGE_POLICY).header('x-content-type-options', 'nosniff').header('x-dns-prefetch-control', 'off').type('text/html; charset=utf-8').send(html);
  });
  app.get('/modules/crm-page.js', { config: { public: true } }, async (_req, reply) => reply.header('access-control-allow-origin', '*').header('cache-control', 'public, max-age=300').header('x-content-type-options', 'nosniff').type('text/javascript; charset=utf-8').send(CRM_PAGE_JS));
  app.post('/modules/ask', { config: { public: true }, bodyLimit: 1024 * 1024, preHandler: often('module-ask', 1200) }, async (req) => {
    const r = askBody.safeParse(req.body);
    if (!r.success) throw new AppError(400, 'bad', tr('Пришлите ticket и одно из двух: call или run'));
    return askFrom(app, r.data);
  });
}
