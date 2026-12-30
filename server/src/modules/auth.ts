// Вход, текущий сотрудник, справочники, уведомления и живые обновления. Способы входа и сеансы лежат в папке auth, файлы миграций: 12x.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { COLORS, type Directory, type Me } from '@crm/shared/directory';
import type { ProcessDef } from '@crm/shared/process';
import { packCurrencies } from '@crm/shared/money';
import { baseGrant, can, companyNames, processGrant } from '@crm/shared/rights';
import { type Lang, LANGS, type Phrase, told, tr } from '@crm/shared/i18n';
import { isSkin, SKIN_IDS, skinFor, type OwnLook } from '@crm/shared/skins';
import { startBaseId } from '@crm/shared/tree';
import { read } from '../core/read.ts';
import { me, type SessionUser } from '../core/access.ts';
import { codesIdle } from '../core/codes.ts';
import { companyFields } from '../core/companies.ts';
import { bad } from '../core/errors.ts';
import { audit, emit, everySecond, openTab } from '../core/events.ts';
import { byAlphabet, companyLang, companyZone } from '../core/lang.ts';
import { rateBook } from '../core/rates.ts';
import { toField } from '../core/rows.ts';
import { checkPassword, hashPassword, passwordProblem } from '../core/security.ts';
import type { Db, Sql } from '../db.ts';
import { attempt } from './auth/attempts.ts';
import './auth/config-part.ts';
import flow from './auth/flow.ts';
import { aliveSessions, dropSessions, giveSession, needFresh, raiseSession } from './auth/session.ts';
import settings, { loadSettings, secondSince } from './auth/settings.ts';
import ways, { usableWays } from './auth/ways.ts';
import { loadStored, lookOf } from './brand.ts';
import { blockMode, needBlock } from './cabinet/rules.ts';
import { veiled } from '@crm/shared/choose';
import { forReader } from './engine/sight.ts';
import { resolveMenu } from './views/menu.ts';

export { dropSessions, needFresh, readSession } from './auth/session.ts';

let cleaned = 0;
async function signinTick(sql: Sql): Promise<void> {
  if (Date.now() - cleaned < 600_000) return;
  cleaned = Date.now();
  await sql`delete from signin_flows where expires_at < now()`;
  await sql`delete from signin_codes where expires_at < now()`;
  await sql`delete from sessions where expires_at < now()`;
  await sql`delete from signin_ways where confirmed_at is null and created_at < now() - interval '1 hour'`;
  await sql`delete from signin_devices d where seen_at < now() - interval '400 days' and not exists (select 1 from sessions s where s.device_id = d.id)`;
  await sql`delete from login_attempts where not ok and at < now() - interval '1 day'`;
}

/** Что из выбранного человеком действует сейчас. Остальное лежит в базе и вернётся, когда администратор снова разрешит. */
async function ownLook(db: Db, u: SessionUser, saved: Partial<Record<keyof OwnLook, unknown>> | null): Promise<OwnLook> {
  if (!saved || (await blockMode(db, u, 'look')) === 'hidden') return { skin: null, color: null };
  const { skin, color } = saved;
  return { skin: isSkin(skin) && skinFor(lookOf(await loadStored(db)), skin) === skin ? skin : null, color: COLORS.find((x) => x === color) ?? null };
}

export default async function auth(app: FastifyInstance) {
  const { sql } = app;
  everySecond(signinTick);
  app.addHook('onClose', codesIdle);
  for (const part of [flow, ways, settings]) await app.register(part);

  app.get('/me', async (req): Promise<Me> => {
    const u = me(req);
    const signin = await loadSettings(sql);
    const since = secondSince(signin, u.roleIds);
    const [{ unread, photo_id, look }] = await sql<{ unread: number; photo_id: string | null; look: OwnLook | null }[]>`select (select count(*) from notifications where user_id = u.id and read_at is null) as unread, u.photo_id, u.look from users u where u.id = ${u.id}`;
    return {
      id: u.id, login: u.login, name: u.name, teamId: u.teamId, mustChangePassword: u.mustChangePassword, lang: u.lang ?? companyLang(), access: u.access, unread, photo: photo_id, look: await ownLook(sql, u, look),
      idleMinutes: signin.idleMinutes, secondSince: since && !(await usableWays(sql, u.id, signin)).length ? since : null,
      ...(await resolveMenu(sql, u)),
    };
  });

  /** null: как у компании. */
  app.put('/me/lang', async (req) => {
    const { lang } = read(z.object({ lang: z.enum(Object.keys(LANGS) as [Lang, ...Lang[]]).nullable() }), req.body);
    const u = me(req);
    await needBlock(sql, u, 'lang');
    await sql`update users set lang = ${lang}, updated_at = now() where id = ${u.id}`;
    return { ok: true };
  });

  /** Меняется только присланное. null: как у компании. */
  app.put('/me/look', async (req) => {
    const b = read(z.object({ skin: z.enum(SKIN_IDS).nullable().optional(), color: z.enum(COLORS).nullable().optional() }), req.body);
    const u = me(req);
    await needBlock(sql, u, 'look');
    if (b.skin && skinFor(lookOf(await loadStored(sql)), b.skin) !== b.skin) throw bad('Эту тему администратор не разрешил', { skin: 'Выберите другую тему' });
    await sql.begin(async (tx) => {
      await tx`update users set look = nullif(jsonb_strip_nulls(coalesce(look, '{}') || ${tx.json(b)}), '{}'), updated_at = now() where id = ${u.id}`;
      // Другие вкладки и устройства этого человека перечитают /me.
      await emit(tx, 'push', { userIds: [u.id], topic: 'notifications' });
    });
    return { ok: true };
  });

  app.post('/me/password', async (req, reply) => {
    const u = me(req);
    if (!u.mustChangePassword) needFresh(req);
    const { current, next } = read(z.object({ current: z.string().max(200).optional(), next: z.string().max(200) }), req.body);
    const [{ password_hash }] = await sql<{ password_hash: string }[]>`select password_hash from users where id = ${u.id}`;
    // Временный пароль человек ввёл минуту назад, при входе. Второй раз он нужен, только если вкладку с тех пор оставили открытой.
    if (current === undefined && !(u.mustChangePassword && req.session!.fresh)) throw bad('После входа прошло время. Введите временный пароль ещё раз', { current: 'Введите временный пароль' });
    if (current !== undefined) {
      const clear = await attempt(sql, 'prove', u.login, req);
      if (!(await checkPassword(current, password_hash))) throw bad('Текущий пароль неверный', { current: 'Неверный пароль' });
      await clear();
    }
    const problem = passwordProblem(next, u.login) ?? ((await checkPassword(next, password_hash)) ? tr('Новый пароль совпадает с текущим') : null);
    if (problem) throw bad(problem, { next: problem });
    const hash = await hashPassword(next);
    const token = await sql.begin(async (tx) => {
      await tx`update users set password_hash = ${hash}, must_change_password = false, updated_at = now() where id = ${u.id}`;
      await dropSessions(tx, u.id, req.session!.id);
      await audit(tx, { userId: u.id, action: 'change_password', entity: 'user', entityId: u.id, title: u.name });
      // До смены временного пароля сеансу почти ничего не открыто: с новыми правами у него и новый номер.
      return u.mustChangePassword ? raiseSession(tx, req.session!.id, { proved: true }) : null;
    });
    if (token) giveSession(reply, token);
    return { ok: true };
  });

  app.get('/directory', async (req): Promise<Directory> => {
    const { access } = me(req);
    const editor = can(access, 'processes') || access.roles.some((r) => Object.values({ ...r.kinds, ...r.processes }).some((g) => g.edit));
    const allBases = editor || can(access, 'bases') || can(access, 'roles');
    const money = editor || can(access, 'finance_view') || can(access, 'finance_operate') || can(access, 'finance_settings');
    const only = companyNames(access);
    const reach = only ? sql`c.id = any(${only}::uuid[])` : sql`true`;
    const [currency, roles, teams, users, bases, fields, kinds, processes, categories, accounts, projects, secrets, companies, our, grades, groups] = await Promise.all([
      sql`select value from settings where key = 'currency'`,
      sql`select id, key, name, color from roles order by position, name`,
      sql`select id, name, lead_id, parent_id from teams where archived_at is null order by name ${byAlphabet(sql)}`,
      sql`select u.id, u.name, u.kind, u.team_id, u.photo_id, u.status, coalesce(array_agg(ur.role_id) filter (where ur.role_id is not null), '{}') as roles
          from users u left join user_roles ur on ur.user_id = u.id group by u.id order by u.name`,
      sql`select * from bases where archived_at is null order by position, name`,
      sql`select * from fields where archived_at is null order by position, created_at`,
      sql`select id, key, name, icon, color from process_kinds where archived_at is null order by position, name`,
      sql`select p.id, p.key, p.kind_id, p.name, p.icon, p.is_block, p.published, v.def from processes p
          left join process_versions v on v.process_id = p.id and v.version = p.published where p.archived_at is null order by p.name`,
      sql`select id, key, name, kind from categories where archived_at is null order by kind, name`,
      sql`select a.id, a.name, a.currency, a.company_id from accounts a join companies c on c.id = a.company_id where a.archived_at is null and ${reach} order by a.name`,
      sql`select id, name from projects where archived_at is null order by name`,
      sql`select name from secrets order by name`,
      sql`select c.id, c.name, c.main from companies c where c.archived_at is null and ${reach} order by c.main desc, c.position, c.name`,
      companyFields(sql),
      sql`select g.id, g.name, g.color, g.line_id, l.name as line from grades g join grade_lines l on l.id = g.line_id where g.archived_at is null and l.archived_at is null order by l.position, l.created_at, g.position, g.created_at`,
      editor || can(access, 'telegram') ? sql`select g.id, g.name from telegram_groups g join telegram_bots b on b.id = g.bot_id and b.archived_at is null where g.archived_at is null order by g.name ${byAlphabet(sql)}` : [],
    ]);
    return {
      currency: (currency[0]?.value as string | null) ?? null,
      timezone: companyZone(),
      ...packCurrencies(),
      rateSets: rateBook().sets,
      roles: roles.map((r) => ({ id: r.id, key: r.key, name: r.name, color: r.color })),
      teams: teams.map((t) => ({ id: t.id, name: t.name, leadId: t.lead_id, parentId: t.parent_id })),
      users: users.map((u) => ({ id: u.id, name: u.name, teamId: u.team_id, roleIds: u.roles, active: u.status === 'active', ...(u.kind === 'agent' ? { agent: true } : {}), ...(u.photo_id ? { photo: u.photo_id } : {}) })),
      bases: bases
        .map((b) => {
          const grant = baseGrant(access, b.id);
          const closed = new Set(allBases ? [] : grant.hidden);
          const list = fields.filter((f) => f.base_id === b.id && !closed.has(f.id) && (allBases || !f.personal || can(access, 'personal')));
          return { id: b.id, key: b.key, name: b.name, icon: b.icon, titleField: b.title_field, fields: allBases ? list.map(toField) : veiled(list.map(toField)), grant };
        })
        .filter((b) => allBases || b.grant.view !== 'none' || b.grant.create),
      kinds: kinds.map((k) => ({ id: k.id, key: k.key, name: k.name, icon: k.icon, color: k.color })),
      processes: processes
        .map((p) => ({
          id: p.id, key: p.key, kindId: p.kind_id, name: p.name, icon: p.icon, isBlock: p.is_block, published: p.published !== null,
          form: p.def ? veiled(forReader(me(req), { id: p.id, kindId: p.kind_id }, p.def as ProcessDef).form) : [], startKind: (p.def as ProcessDef | null)?.start.kind ?? 'button', startBaseId: p.def ? startBaseId(p.def as ProcessDef) : null,
          grant: processGrant(access, p.id, p.kind_id),
        }))
        .filter((p) => editor || p.grant.start || p.grant.edit || p.grant.watch !== 'none'),
      categories: money ? categories.map((c) => ({ id: c.id, key: c.key, name: c.name, kind: c.kind })) : [],
      accounts: money ? accounts.map((a) => ({ id: a.id, name: a.name, currency: a.currency, companyId: a.company_id })) : [],
      companies: companies.map((c) => ({ id: c.id, name: c.name, main: c.main })),
      companyFields: editor ? our : [],
      projects: projects.map((p) => ({ id: p.id, name: p.name })),
      grades: grades.map((g) => ({ id: g.id, name: g.name, color: g.color, lineId: g.line_id, line: g.line })),
      telegramGroups: groups.map((g) => ({ id: g.id, name: g.name })),
      secrets: editor ? secrets.map((s) => s.name) : [],
    };
  });

  /** Действующие курсы. Меняет их модуль finance. */
  app.get('/rates', async (req) => {
    me(req);
    return rateBook();
  });

  app.get('/notifications', async (req) => {
    const u = me(req);
    const list = await sql`select id, text, phrase, link, created_at, read_at from notifications where user_id = ${u.id} order by created_at desc limit 60`;
    return list.map((n) => ({ id: n.id, text: told((n.phrase as Phrase | null) ?? (n.text as string)), link: n.link, createdAt: n.created_at, read: n.read_at !== null }));
  });
  app.post('/notifications/read', async (req) => {
    await sql`update notifications set read_at = now() where user_id = ${me(req).id} and read_at is null`;
    return { ok: true };
  });

  const alive = aliveSessions(sql);
  app.get('/stream', (req, reply) => {
    const u = me(req);
    reply.hijack();
    openTab(u.id, reply.raw, req.session ? { id: req.session.id, alive } : undefined);
  });
}
