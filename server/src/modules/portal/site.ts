// Форма и чат на сайте компании. Страницы открываются только внутри разрешённых сайтов, а от роботов их защищают предел частоты и незаметная проверка.
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { mark, tr } from '@crm/shared/i18n';
import { siteAllowed, siteOrigin, type PortalSettings, type SiteForm, type SiteLook, type SiteReply } from '@crm/shared/portal';
import type { OuterRows } from '@crm/shared/runtime';
import type { FreeTimes } from '@crm/shared/slots';
import { config, root } from '../../config.ts';
import { ChannelError, receive, registerChannel } from '../../core/channels.ts';
import { AppError, bad, missing } from '../../core/errors.ts';
import { read } from '../../core/read.ts';
import { codeHash, newToken, pagePolicy, sameHash, tokenHash } from '../../core/security.ts';
import type { Db, Sql } from '../../db.ts';
import { needOwnPage } from '../auth/session.ts';
import { loadBrand } from '../brand.ts';
import { limit, linkTeam, needFileField, openLink, outerAnswer, startPage, startRows, startTimes, takeUpload, timesQuery } from '../engine/public.ts';
import { outerPick } from '../engine/outside.ts';
import { atomic } from '../engine/run.ts';
import { startRequest } from '../engine/start.ts';
import { giveFile } from './papers.ts';
import { loadPortal } from './settings.ts';
import { keepSealed, LIMITS, markRead, toMessages, type Line } from './talk.ts';

const FILES_DAY = 20;
/** Человек не успеет прочитать страницу и написать быстрее. */
const MIN_MS = 1500;
const MAX_MS = 6 * 3_600_000;

// ——— Незаметная проверка ———

/** Пропуск выдаётся вместе со страницей, подписан сервером и годится один раз. Чужих сервисов и картинок с буквами здесь нет. */
function newCheck(kind: string): string {
  const body = `${Date.now()}.${randomBytes(12).toString('base64url')}`;
  return `${body}.${codeHash(`site:${kind}`, body).toString('base64url')}`;
}
async function takeCheck(tx: Db, kind: string, raw: string): Promise<void> {
  const again = () => new AppError(409, 'check', 'Страница открыта слишком давно или форму отправили слишком быстро. Повторите');
  const [ts, nonce, sign] = raw.split('.');
  if (!ts || !nonce || !sign || !sameHash(Buffer.from(sign, 'base64url'), codeHash(`site:${kind}`, `${ts}.${nonce}`))) throw again();
  const age = Date.now() - Number(ts);
  if (!(age >= MIN_MS && age <= MAX_MS)) throw again();
  if (!(await tx`insert into site_checks (nonce) values (${nonce}) on conflict do nothing returning 1`).length) throw again();
}
const spam = { check: z.string().max(200).default(''), /** Поле, которого человек не видит. Заполняет его только робот. */ trap: z.string().max(1000).default('') };

// ——— Где открыто ———

const home = new URL(config.publicUrl).origin;
/** С какого сайта пришли. Главную защиту держит браузер (frame-ancestors), а это вторая: запрос мимо страницы тоже должен назвать разрешённый сайт. */
function needSite(req: FastifyRequest, s: PortalSettings): string {
  const site = siteOrigin(String(req.headers['x-site'] ?? ''));
  if (!site || !(site === home || siteAllowed(s.site.sites, site))) throw new AppError(403, 'site', 'На этом сайте форма и чат не разрешены');
  return site;
}
const headers = (reply: FastifyReply) => reply.header('cache-control', 'no-store').header('referrer-policy', 'no-referrer').header('x-robots-tag', 'noindex');

interface Visitor {
  id: string;
  site: string;
}
/** Прежний посетитель. Кто давно не писал и не заходил, начинает заново: чужой за этим же компьютером старую переписку не прочитает. */
async function visitorOf(db: Db, req: FastifyRequest, s: PortalSettings): Promise<Visitor | null> {
  const token = req.headers['x-visitor'];
  if (typeof token !== 'string' || token.length < 20 || token.length > 100) return null;
  const [v] = await db<Visitor[]>`update site_visitors set seen_at = now() where token_hash = ${tokenHash(token)} and seen_at > now() - make_interval(days => ${s.site.days}) returning id, site`;
  return v ?? null;
}
const who = { name: z.string().trim().max(100).default(''), contact: z.string().trim().max(200).default('') };
/** Контакт посетитель называет сам, и никто его не подтвердил. Поэтому это просто сообщение: к строке клиента диалог по нему сам не привяжется. */
async function tell(tx: Db, dialogId: string | null, v: Visitor, from: string, b: { name: string; contact: string }): Promise<void> {
  const r = await receive(tx, { channel: 'site', address: v.id, name: b.name, text: tr('Мой контакт: {contact}', { contact: [b.name, b.contact].filter(Boolean).join(', ') }), externalId: randomUUID(), auto: true, meta: { site: from } });
  if (b.name) await tx`update dialogs set name = ${tr('{name}, {site}', { name: b.name, site: hostOf(from) }).slice(0, 200)} where id = ${dialogId ?? r.dialogId} and row_id is null`;
}
const hostOf = (site: string) => site.replace(/^https?:\/\//, '');
const linkOf = (v: Visitor) => `site:${v.id}`;

async function thread(sql: Sql, s: PortalSettings, v: Visitor, away: boolean): Promise<SiteReply['messages']> {
  const list = (await sql<Line[]>`select m.id, m.incoming, k.address, m.user_id, m.text, m.at, m.external_id, m.status, x.value as sealed from client_messages m join contacts k on k.id = m.contact_id left join portal_sealed x on x.message_id = m.id
    where k.channel = 'site' and k.address = ${v.id} and m.kind = 'text' and m.removed_at is null and (m.incoming or m.status in ('sent', 'delivered', 'read')) order by m.at desc, m.id desc limit 100`).toReversed();
  if (!away) await sql.begin((tx) => markRead(tx, 'site', list));
  return toMessages(sql, s, list, { mine: (m) => m.incoming, who: () => '', open: true });
}

export default async function site(app: FastifyInstance) {
  const { sql } = app;
  registerChannel({
    id: 'site', name: mark('Сайт'), icon: 'globe', address: 'id', limits: LIMITS, page: '/settings/portal', acts: { edit: 0, remove: 0 }, act: async () => {},
    state: async (db) => ((await loadPortal(db)).site.chat ? { tone: 'ok', text: tr('Чат включён') } : { tone: 'off', text: tr('Чат выключен') }),
    async send(m) {
      const [v] = await sql`select 1 from site_visitors where id::text = ${m.address}`;
      if (!v) throw new ChannelError(tr('Посетитель давно не заходил, и ответ прочитать негде'), { fatal: true });
      await keepSealed(sql, m);
      return { externalId: `s-${m.id}` };
    },
  });

  const open = (perMinute: number, kind: string) => ({
    config: { public: true },
    preHandler: async (req: FastifyRequest, reply: FastifyReply) => {
      headers(reply);
      limit(`site-${kind}:${req.ip}`, perMinute);
      await needOwnPage(req);
    },
  });
  /** Выключенный чат не отвечает ничем, кроме «такого адреса нет». */
  const chat = async (req: FastifyRequest): Promise<{ s: PortalSettings; site: string }> => {
    const s = await loadPortal(sql);
    if (!s.site.chat) throw missing('Такого адреса нет');
    return { s, site: needSite(req, s) };
  };
  const form = async (req: FastifyRequest) => {
    const s = await loadPortal(sql);
    const { token } = read(z.object({ token: z.string().regex(/^[\w-]{20,100}$/, 'Такой формы нет') }), req.params);
    const p = await openLink(sql, token, 'link');
    if (!s.site.forms.includes(p.id)) throw missing('Эта форма больше не работает');
    return { s, p, token, site: needSite(req, s) };
  };

  // ——— Чат ———

  app.get('/site/look', open(60, 'look'), async (req): Promise<SiteLook> => {
    const { s } = await chat(req);
    return { title: s.site.title || (await loadBrand(sql)).name, hello: s.site.hello, contact: s.site.contact, files: s.site.files, check: newCheck('chat') };
  });
  app.get('/site/messages', open(120, 'read'), async (req): Promise<SiteReply> => {
    const { s } = await chat(req);
    const v = await visitorOf(sql, req, s);
    return { messages: v ? await thread(sql, s, v, req.headers['x-away'] === '1') : [] };
  });
  app.post('/site/messages', open(20, 'say'), async (req): Promise<SiteReply> => {
    const { s, site: from } = await chat(req);
    const b = read(z.object({ ...spam, ...who, text: z.string().trim().max(LIMITS.text, 'Слишком длинное сообщение').default(''), files: z.array(z.guid()).max(LIMITS.files, 'Не больше пяти файлов').default([]) }), req.body);
    if (!b.text && !b.files.length) throw bad('Напишите сообщение');
    // Роботу незачем знать, что его заметили.
    if (b.trap) return { messages: [] };
    let token: string | undefined;
    const known = await visitorOf(sql, req, s);
    if (!known && s.site.contact === 'before' && b.contact.length < 3) throw bad('Напишите телефон или почту, чтобы мы могли ответить', { contact: 'Напишите телефон или почту' });
    if (b.files.length && !s.site.files) throw bad('Файлы здесь не прикладывают');
    const v = await atomic(sql, async (tx) => {
      let who = known;
      if (!who) {
        await takeCheck(tx, 'chat', b.check);
        const [{ n }] = await tx<{ n: number }[]>`select count(*)::int as n from site_visitors where ip = ${req.ip} and created_at > now() - interval '1 hour'`;
        if (n >= s.site.visitors) throw new AppError(429, 'wait', 'Слишком много новых обращений. Попробуйте позже');
        token = newToken();
        [who] = await tx<Visitor[]>`insert into site_visitors (token_hash, site, ip) values (${tokenHash(token)}, ${from}, ${req.ip}) returning id, site`;
      } else {
        const [{ n }] = await tx<{ n: number }[]>`select count(*)::int as n from client_messages m join contacts k on k.id = m.contact_id where k.channel = 'site' and k.address = ${who.id} and m.incoming and m.at > now() - interval '1 day'`;
        if (n >= s.site.messages) throw new AppError(429, 'wait', 'Сообщений за день слишком много. Напишите завтра');
      }
      const files = b.files.length ? await tx`select 1 from link_files where file_id = any(${b.files}::uuid[]) and token = ${linkOf(who!)}` : [];
      if (files.length < new Set(b.files).size) throw bad('Этот файл вам недоступен, загрузите его заново');
      const r = await receive(tx, { channel: 'site', address: who!.id, name: known ? '' : tr('Посетитель {site}', { site: hostOf(from) }), text: b.text, files: b.files, externalId: randomUUID(), meta: { site: from } });
      if (!known && b.contact) await tell(tx, r.dialogId, who!, from, b);
      return who!;
    });
    return { ...(token ? { visitor: token } : {}), messages: await thread(sql, s, v, true) };
  });
  app.post('/site/contact', open(5, 'contact'), async (req): Promise<SiteReply> => {
    const { s, site: from } = await chat(req);
    const b = read(z.object({ ...who, contact: z.string().trim().min(3, 'Напишите телефон или почту').max(200) }), req.body);
    if (s.site.contact === 'off') throw missing('Контакт здесь не спрашивают');
    const v = await visitorOf(sql, req, s);
    if (!v) throw bad('Сначала напишите сообщение');
    await atomic(sql, (tx) => tell(tx, null, v, from, b));
    return { messages: await thread(sql, s, v, true) };
  });
  app.post('/site/files', open(10, 'file'), async (req) => {
    const { s } = await chat(req);
    if (!s.site.files) throw missing('Файлы здесь не прикладывают');
    const v = await visitorOf(sql, req, s);
    if (!v) throw bad('Сначала напишите сообщение, потом приложите файл');
    const [{ n }] = await sql<{ n: number }[]>`select count(*)::int as n from link_files l join files f on f.id = l.file_id where l.token = ${linkOf(v)} and f.created_at > now() - interval '1 day'`;
    if (n >= FILES_DAY) throw new AppError(429, 'wait', 'Файлов за день слишком много');
    return takeUpload(sql, req, linkOf(v));
  });
  app.get('/site/files/:id', open(60, 'get'), async (req, reply) => {
    const { s } = await chat(req);
    const { id } = read(z.object({ id: z.guid('Не найдено') }), req.params);
    const v = await visitorOf(sql, req, s);
    const [mine] = v ? await sql`select 1 from client_files x join client_messages m on m.id = x.message_id join contacts k on k.id = m.contact_id where x.file_id = ${id} and k.channel = 'site' and k.address = ${v.id} and m.removed_at is null and (m.incoming or m.status in ('sent', 'delivered', 'read'))` : [];
    if (!mine) throw missing('Файла нет или он вам недоступен');
    return giveFile(sql, reply, id);
  });

  // ——— Форма ———

  app.get('/site/forms/:token', open(60, 'form'), async (req): Promise<SiteForm> => {
    const { p } = await form(req);
    return { page: await startPage(sql, p), check: newCheck(p.id) };
  });
  app.get('/site/forms/:token/slots', open(60, 'form-slots'), async (req): Promise<FreeTimes> => startTimes(sql, (await form(req)).p, read(timesQuery, req.query)));
  app.post('/site/forms/:token/pick', open(60, 'form-pick'), async (req): Promise<OuterRows> => startRows(sql, (await form(req)).p, read(outerPick, req.body)));
  app.post('/site/forms/:token/files', open(10, 'form-file'), async (req) => {
    const { p, token } = await form(req);
    needFileField(p.def.form);
    return takeUpload(sql, req, token, true);
  });
  app.post('/site/forms/:token', open(10, 'form-send'), async (req) => {
    const { p, token, site: from } = await form(req);
    const b = read(outerAnswer.extend(spam), req.body);
    if (b.trap) return { ok: true };
    const { said } = await atomic(sql, async (tx) => {
      await takeCheck(tx, p.id, b.check);
      return startRequest(tx, p, { data: b.data, strict: true, doer: { link: token }, starterId: null, teamId: linkTeam(p), how: tr('Заявка создана из формы на сайте {site}', { site: hostOf(from) }) });
    });
    return { ok: true, ...(said ? { said } : {}) };
  });
}

// ——— Страницы для вставки ———

let html: string | null = null;
const pageHtml = (): string => {
  const file = resolve(root, 'web/dist/index.html');
  return (html ??= existsSync(file) ? readFileSync(file, 'utf8') : '<!doctype html><meta charset="utf-8"><title>CRM</title>');
};
/** Только эти две страницы можно открыть внутри чужого сайта, и только разрешённого. Остальные закрыты в app.ts. */
export async function portalRoot(app: FastifyInstance): Promise<void> {
  const give = (reply: FastifyReply, s: PortalSettings) =>
    reply.header('content-security-policy', pagePolicy(`'self' ${s.site.sites.join(' ')}`.trim())).header('cache-control', 'no-cache').header('x-robots-tag', 'noindex').type('text/html; charset=utf-8').send(pageHtml());
  const none = (reply: FastifyReply) => reply.status(404).header('content-security-policy', "frame-ancestors 'none'").type('text/plain; charset=utf-8').send(tr('Такой страницы нет'));
  app.get('/embed/chat', async (_req, reply) => {
    const s = await loadPortal(app.sql);
    return s.site.chat ? give(reply, s) : none(reply);
  });
  app.get('/embed/form/:token', async (req, reply) => {
    const s = await loadPortal(app.sql);
    const { token } = req.params as { token: string };
    const p = s.site.forms.length ? await openLink(app.sql, token, 'link').catch(() => null) : null;
    return p && s.site.forms.includes(p.id) ? give(reply, s) : none(reply);
  });
}

/** Раз в час убирает то, что уже ничего не открывает. */
let cleaned = 0;
export async function portalTick(sql: Sql): Promise<void> {
  if (Date.now() - cleaned < 3_600_000) return;
  cleaned = Date.now();
  await sql`delete from site_checks where at < now() - interval '1 day'`;
  await sql`delete from portal_flows where created_at < now() - interval '1 day'`;
  await sql`delete from portal_sessions where expires_at < now()`;
}
