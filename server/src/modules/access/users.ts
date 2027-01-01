import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { same } from '@crm/shared/config/doc';
import { tr } from '@crm/shared/i18n';
import { baseGrant, can, inScope, isAdmin, ledFor } from '@crm/shared/rights';
import { byAlphabet } from '../../core/lang.ts';
import { read } from '../../core/read.ts';
import { me, need, needBase, type SessionUser } from '../../core/access.ts';
import { choiceOf } from '../../core/choices.ts';
import { bad, conflict, missing } from '../../core/errors.ts';
import { audit } from '../../core/events.ts';
import { createRow, loadBase } from '../../core/rows.ts';
import { openSecret } from '../../core/security.ts';
import type { Db, Sql } from '../../db.ts';
import { blockMode, needBlock } from '../cabinet/rules.ts';
import { needFresh } from '../auth/session.ts';
import { atomic } from '../engine/run.ts';
import { loadWorkdays, zoned } from '../engine/time.ts';
import { aheadOf } from './ahead.ts';
import { awayToday, changeAway } from './away.ts';
import { Limits } from './limits.ts';
import { cardData, cardOf, changeUser, createUser, isPeer, lockUser, LOGIN, resetPassword, setStatus, type Status } from './staff.ts';
import { appoint, lockTeam } from './teams.ts';

const uuid = z.guid('Не найдено');
const one = z.object({ id: uuid });
const name = z.string().trim().min(1, 'Напишите имя').max(200, 'Слишком длинное имя');
const login = z.string().trim().toLowerCase().regex(LOGIN, 'Латинские буквы, цифры, точка, дефис или подчёркивание, от 2 символов');
const roleIds = z.array(uuid).min(1, 'Выберите хотя бы одну роль').max(30);
const teamId = z.guid('Выберите команду').nullable();
const day = z.iso.date('Укажите дату');
/** Отпуска после ближайшего. Прошедшие тоже здесь, их убирает тот, кто показывает. */
interface Later { from: string; until: string; substituteId: string | null }
const laterAway = (sql: Sql) => sql`coalesce((select jsonb_agg(jsonb_build_object('from', a.from_day, 'until', a.until_day, 'substituteId', a.substitute_id) order by a.from_day) from away_more a where a.user_id = u.id), '[]') as away_later`;

export default async function users(app: FastifyInstance) {
  const { sql } = app;

  app.get('/users', async (req) => {
    const u = need(req, 'users', 'teams', 'roles');
    const manages = can(u.access, 'users');
    const today = await awayToday(sql);
    const [staff] = await sql<{ id: string }[]>`select id from bases where key = 'staff'`;
    const cards = staff && baseGrant(u.access, staff.id).view !== 'none'
      ? await sql<{ id: string; owner_id: string | null; team_id: string | null; user_id: string }[]>`select id, owner_id, team_id, data ->> 'st_user' as user_id from rows where base_id = ${staff.id} and deleted_at is null and data ? 'st_user' order by created_at`
      : [];
    const scope = staff ? baseGrant(u.access, staff.id).view : 'none';
    const cardOfUser = new Map(cards.filter((c) => inScope(u.access, scope, c.owner_id, c.team_id)).map((c) => [c.user_id, c.id]));
    const list = await sql`select u.id, u.login, u.name, u.kind, u.status, u.team_id, u.must_change_password, u.away_from, u.away_until, u.substitute_id, u.created_at,
        (select max(at) from login_attempts a where a.login = u.login and a.ok) as seen_at,
        coalesce(array_agg(r.id order by r.position) filter (where r.id is not null), '{}') as roles, coalesce(bool_or(r.is_admin), false) as admin, ${laterAway(sql)}
      from users u left join user_roles ur on ur.user_id = u.id left join roles r on r.id = ur.role_id group by u.id order by u.name ${byAlphabet(sql)}`;
    const limits = await Limits.load(sql, u);
    const fits = (roles: string[]) => roles.every((r) => limits.fits(r));
    // Равные права зависят от набора ролей, поэтому проверяется по одному человеку на набор.
    const peers = new Set<string>();
    if (manages && !isAdmin(u.access) && !(await choiceOf(sql, 'peers')))
      for (const [key, [x]] of Map.groupBy(list.filter((x) => x.id !== u.id), (x) => [...x.roles].sort().join())) if (await isPeer(sql, u, { id: x.id, teamId: x.team_id })) peers.add(key);
    return {
      staffBaseId: staff && scope !== 'none' ? staff.id : null,
      mayCreateCard: !!staff && baseGrant(u.access, staff.id).create,
      roles: Object.fromEntries((await sql<{ id: string }[]>`select id from roles`).map((r) => [r.id, limits.why(r.id)])),
      users: list.map((x) => {
        const mine = manages && (!x.admin || isAdmin(u.access)) && (x.id === u.id || !peers.has([...x.roles].sort().join()));
        return {
          id: x.id, name: x.name, agent: x.kind === 'agent', status: x.status, teamId: x.team_id, roleIds: x.roles, admin: x.admin, awayFrom: x.away_from, awayUntil: x.away_until, substituteId: x.substitute_id, awayLater: x.away_later.filter((a: Later) => a.until >= today),
          login: manages ? x.login : null, seenAt: manages ? x.seen_at : null, newcomer: x.must_change_password, createdAt: x.created_at, cardId: cardOfUser.get(x.id) ?? null,
          mayChange: mine, mayReset: mine && x.kind === 'person' && x.id !== u.id && fits(x.roles), mayGrant: mine && (isAdmin(u.access) || (x.id !== u.id && fits(x.roles))),
        };
      }),
    };
  });

  /** Карточка сотрудника. null: базы «Сотрудники» нет или добавлять в неё этому человеку нельзя. */
  const newCard = async (tx: Db, u: SessionUser, id: string): Promise<{ id: string; baseId: string } | null> => {
    const [staff] = await tx<{ id: string }[]>`select id from bases where key = 'staff' and archived_at is null`;
    if (!staff || !baseGrant(u.access, staff.id).create) return null;
    const user = await lockUser(tx, id);
    const old = await cardOf(tx, id);
    if (old) return { id: old.id, baseId: old.baseId };
    const row = await createRow(tx, staff.id, { st_name: user.name, st_user: id, ...(await cardData(tx, staff.id, { status: user.status === 'dismissed' ? 'dismissed' : 'works', teamId: user.teamId })) }, { userId: u.id }, { teamId: user.teamId });
    return { id: row.id, baseId: staff.id };
  };
  app.post('/users', { config: { fresh: true } }, async (req) => {
    const u = need(req, 'users');
    const b = read(z.object({ name, login: z.union([z.literal('').transform(() => null), login]).nullish(), roleIds, teamId: teamId.default(null), /** Сразу назначить руководителем этой команды. */ lead: z.boolean().default(false), /** Сразу завести карточку в базе «Сотрудники»: по ней работают кадры и запись к мастеру. */ card: z.boolean().default(false) }), req.body);
    const leads = b.lead ? b.teamId : null;
    if (leads) need(req, 'teams');
    return atomic(sql, async (tx) => {
      const made = await createUser(tx, u, b);
      if (leads) {
        const t = await lockTeam(tx, leads);
        await appoint(tx, u, t, made.id);
        await audit(tx, { userId: u.id, action: 'change', entity: 'team', entityId: t.id, title: t.name, data: { before: { leadId: t.lead_id }, after: { leadId: made.id } } });
      }
      if (b.card) await newCard(tx, u, made.id);
      return made;
    });
  });
  app.patch('/users/:id', async (req) => {
    const u = need(req, 'users');
    const { id } = read(one, req.params);
    const b = read(z.object({ name: name.optional(), login: login.optional(), roleIds: roleIds.optional(), teamId: teamId.optional() }), req.body);
    const [now] = await sql<{ login: string; roles: string[] }[]>`select login, array(select role_id from user_roles where user_id = users.id) as roles from users where id = ${id}`;
    // Новые роли и вход под другим именем открывают доступ, остальное в карточке нет.
    if (now && ((b.login !== undefined && b.login !== now.login) || (b.roleIds && !same([...b.roleIds].sort(), now.roles.sort())))) needFresh(req);
    await atomic(sql, (tx) => changeUser(tx, u, id, b));
    return { ok: true };
  });
  app.post('/users/:id/password', { config: { fresh: true } }, async (req) => {
    const u = need(req, 'users');
    const { id } = read(one, req.params);
    return atomic(sql, (tx) => resetPassword(tx, u, id));
  });

  const statuses: [string, Status, string][] = [
    ['block', 'blocked', tr('Вход этому сотруднику уже закрыт')],
    ['dismiss', 'dismissed', tr('Этот сотрудник уже уволен')],
    ['return', 'active', tr('Этот сотрудник и так работает')],
  ];
  for (const [path, status, already] of statuses) {
    app.post(`/users/:id/${path}`, { config: { fresh: status === 'active' } }, async (req) => {
      const u = need(req, 'users');
      const { id } = read(one, req.params);
      if (!(await atomic(sql, (tx) => setStatus(tx, u, id, status)))) throw conflict(already);
      return { ok: true };
    });
  }
  /** Что останется после сотрудника: показывают перед блокировкой и увольнением. */
  app.get('/users/:id/work', async (req) => {
    need(req, 'users');
    const { id } = read(one, req.params);
    if (!(await sql`select 1 from users where id = ${id}`).length) throw missing('Такого сотрудника нет');
    const [w] = await sql`select (select count(*) from tasks t join requests r on r.id = t.request_id and r.status in ('active', 'error') where t.assignee_id = ${id} and t.status = 'open') as tasks,
      (select count(*) from issued_rows where user_id = ${id} and status = 'active') as rows,
      array(select name from teams where lead_id = ${id} and archived_at is null order by name) as leads,
      (select count(*) from dialogs where assignee_id = ${id} and status = 'open') as dialogs,
      (select count(*) from shifts where user_id = ${id} and day >= ${zoned(new Date(), (await loadWorkdays(sql)).timezone).date}::date) as shifts,
      array(select p.name from processes p where p.archived_at is null and ${id} = any(coalesce(p.owner_ids, array[p.created_by])) and not exists (select 1 from users x where x.id = any(coalesce(p.owner_ids, array[p.created_by])) and x.id <> ${id} and x.status = 'active') order by p.name) as owns`;
    return { tasks: w.tasks, rows: w.rows, leads: w.leads, dialogs: w.dialogs, shifts: w.shifts, owns: w.owns, ahead: (await aheadOf(sql, id)).map(({ baseId, name, n }) => ({ baseId, name, n })) };
  });
  /** Карточка в базе «Сотрудники» для того, у кого её ещё нет. */
  app.post('/users/:id/card', async (req) => {
    const u = need(req, 'users');
    const { id } = read(one, req.params);
    return atomic(sql, async (tx) => {
      const base = await loadBase(tx, 'staff');
      needBase(u, base.id, 'create');
      return (await newCard(tx, u, id))!;
    });
  });

  // ——— Временный пароль из заявки: показывается один раз ———

  const slipOf = (db: Db, id: string, viewerId: string) => db`select s.sealed, u.id, u.name, u.login from password_slips s join users u on u.id = s.user_id
    where s.id = ${id} and s.viewer_id = ${viewerId} and s.expires_at > now() and u.must_change_password and u.status = 'active' for update of s`;
  const gone = () => missing('Пароль уже показывали, или прошло больше недели. Если он не сохранился, сбросьте его на карточке сотрудника');
  app.get('/password-slips/:id', async (req) => {
    const u = need(req, 'users');
    const [s] = await slipOf(sql, read(one, req.params).id, u.id);
    if (!s) throw gone();
    return { name: s.name, login: s.login };
  });
  app.post('/password-slips/:id/open', async (req) => {
    const u = need(req, 'users');
    const { id } = read(one, req.params);
    return sql.begin(async (tx) => {
      const [s] = await slipOf(tx, id, u.id);
      if (!s) throw gone();
      await tx`delete from password_slips where id = ${id}`;
      await audit(tx, { userId: u.id, action: 'view_password', entity: 'user', entityId: s.id, title: s.name });
      return { name: s.name, login: s.login, password: openSecret(s.sealed) };
    });
  });

  // ——— Отпуск ———

  /** Свой отпуск и отпуска команд, где сотрудник руководитель. */
  app.get('/away', async (req) => {
    const u = me(req);
    const list = await sql`select u.id, u.name, u.away_from, u.away_until, u.substitute_id, u.team_id, exists (select 1 from user_roles ur join roles r on r.id = ur.role_id where ur.user_id = u.id and r.is_admin) as admin, ${laterAway(sql)}
      from users u where u.status = 'active' and (u.id = ${u.id} or u.team_id = any(${ledFor(u.access, 'away')}::uuid[])) order by u.name ${byAlphabet(sql)}`;
    const today = await awayToday(sql);
    const show = (x: (typeof list)[number]) => ({ id: x.id, name: x.name, awayFrom: x.away_from, awayUntil: x.away_until, substituteId: x.substitute_id, awayLater: x.away_later.filter((a: Later) => a.until >= today) });
    const seen = (await blockMode(sql, u, 'away')) !== 'hidden';
    return { mine: seen ? show(list.find((x) => x.id === u.id)!) : null, team: list.filter((x) => x.id !== u.id && (!x.admin || isAdmin(u.access))).map(show) };
  });
  /** how: replace меняет ближайший отпуск (from: null отменяет его), add добавляет ещё одни дни, cancel убирает эти дни. */
  app.put('/users/:id/away', async (req) => {
    const u = me(req);
    const { id } = read(one, req.params);
    const b = read(z.object({ how: z.enum(['replace', 'add', 'cancel']).default('replace'), from: day.nullable(), until: day.nullable(), substituteId: z.guid('Выберите сотрудника').nullable().default(null) }), req.body);
    if (b.from && !b.until) throw bad('Укажите последний день отпуска', { until: 'Укажите дату' });
    if (b.how !== 'replace' && !b.from) throw bad('Укажите первый день отпуска', { from: 'Укажите дату' });
    if (id === u.id && !can(u.access, 'users')) await needBlock(sql, u, 'away');
    await atomic(sql, (tx) => changeAway(tx, u, id, { how: b.how, from: b.from, until: b.until, second: b.how === 'cancel' ? undefined : b.substituteId }));
    return { ok: true };
  });
}
