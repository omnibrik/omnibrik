import type { FastifyRequest } from 'fastify';
import { isLang, type Lang } from '@crm/shared/i18n';
import { baseGrant, can, companiesOf, inboxScope, inScope, processGrant, reachOf, type Access, type BaseGrant, type Cap, type LeadGrant, type ProcessGrant, type RoleAccess, type Scope, type ViewGrant } from '@crm/shared/rights';
import type { KeyRights } from '@crm/shared/operations';
import type { Acts } from '@crm/shared/watch';
import type { Db, Fragment } from '../db.ts';
import { AppError, forbidden } from './errors.ts';

export interface SessionUser {
  id: string;
  login: string;
  name: string;
  teamId: string | null;
  roleIds: string[];
  mustChangePassword: boolean;
  /** null: язык компании. */
  lang: Lang | null;
  access: Access;
  /** Работа по ключу: что ему разрешено. Раздел, который решает доступ сам, а не общими правами, сверяется с этим. */
  key?: KeyRights;
  /** Работа по ключу: заявки только этих процессов, даже если у сотрудника есть задачи в других. Нет поля: без ограничения. */
  onlyProcesses?: string[];
}

declare module 'fastify' {
  interface FastifyRequest {
    user: SessionUser | null;
  }
  interface FastifyContextConfig {
    /** Маршрут доступен без входа. */
    public?: boolean;
  }
}

/** Права читаются на каждый запрос, поэтому изменение роли действует сразу. */
export async function loadAccess(db: Db, userId: string, teamId: string | null): Promise<Access> {
  const rows = await db<{ role_id: string; is_admin: boolean; watermark: boolean; object: string | null; object_id: string; rights: unknown }[]>`
    select r.id as role_id, r.is_admin, r.watermark, g.object, g.object_id, g.rights
    from user_roles ur join roles r on r.id = ur.role_id left join grants g on g.role_id = r.id
    where ur.user_id = ${userId}`;
  const roles = new Map<string, RoleAccess>();
  for (const x of rows) {
    let role = roles.get(x.role_id);
    if (!role) {
      role = { roleId: x.role_id, admin: x.is_admin, caps: [], bases: {}, kinds: {}, processes: {}, sections: {}, reports: {}, calculators: {}, ...(x.watermark ? { watermark: true } : {}) };
      roles.set(x.role_id, role);
    }
    if (x.object === 'cap') role.caps.push(x.object_id as Cap);
    if (x.object === 'base') role.bases[x.object_id] = x.rights as BaseGrant;
    if (x.object === 'kind') role.kinds[x.object_id] = x.rights as ProcessGrant;
    if (x.object === 'process') role.processes[x.object_id] = x.rights as ProcessGrant;
    if (x.object === 'section') role.sections[x.object_id] = x.rights as ViewGrant;
    if (x.object === 'report') role.reports[x.object_id] = x.rights as ViewGrant;
    if (x.object === 'calculator') role.calculators![x.object_id] = x.rights as ViewGrant;
    if (x.object === 'inbox') role.inbox = (x.rights as { scope: Scope }).scope;
    if (x.object === 'companies') role.companies = (x.rights as { only: string[] }).only;
    if (x.object === 'lead') role.lead = x.rights as LeadGrant;
  }
  // Ответственный за процесс видит все его заявки, даже если роль этого не даёт. Менять процесс это право не позволяет.
  const own = await db<{ id: string }[]>`select id from processes where ${userId} = any(coalesce(owner_ids, array[created_by])) and archived_at is null`;
  if (own.length) {
    const watch: ProcessGrant = { start: true, watch: 'all', edit: false };
    roles.set('', { roleId: '', admin: false, caps: [], bases: {}, kinds: {}, processes: Object.fromEntries(own.map((p) => [p.id, watch])), sections: {}, reports: {} });
  }
  // union, а не union all: даже случайный круг в структуре не зациклит запрос.
  const [org] = await db<{ led: string[]; up: string[]; acts: Acts | null }[]>`with recursive
    under as (select id from teams where lead_id = ${userId} and archived_at is null union select t.id from teams t join under on t.parent_id = under.id where t.archived_at is null),
    above as (select id, parent_id from teams where id = ${teamId} union select t.id, t.parent_id from teams t join above on t.id = above.parent_id)
    select array(select id from under) as led, array(select id from above) as up, (select value -> 'acts' from settings where key = 'watch') as acts`;
  return { userId, teamId, teamIds: [...new Set([...(teamId ? [teamId] : []), ...org.led])], ledIds: org.led, upIds: org.up, ownIds: own.map((p) => p.id), ...(org.acts ? { acts: org.acts } : {}), roles: [...roles.values()] };
}

/** Работающий сотрудник с правами: для действий не из браузера, например из Телеграма или по ключу ИИ-агента. */
export async function loadUser(db: Db, userId: string): Promise<SessionUser | null> {
  const [u] = await db`select id, login, name, team_id, must_change_password, lang from users where id = ${userId} and status = 'active'`;
  if (!u) return null;
  const access = await loadAccess(db, u.id, u.team_id);
  return {
    id: u.id, login: u.login, name: u.name, teamId: u.team_id, mustChangePassword: u.must_change_password, lang: isLang(u.lang) ? u.lang : null,
    roleIds: access.roles.map((r) => r.roleId).filter(Boolean), access,
  };
}

/** Текущий сотрудник. Для маршрутов без входа не вызывать. */
export function me(req: FastifyRequest): SessionUser {
  if (!req.user) throw new AppError(401, 'login', 'Нужно войти');
  return req.user;
}

export function need(req: FastifyRequest, ...caps: Cap[]): SessionUser {
  const user = me(req);
  if (!caps.some((c) => can(user.access, c))) throw forbidden();
  return user;
}

/** Право на раздел «Входящие». Какие диалоги открыты, решает его область: dialogsSql в modules/talk/dialogs.ts. */
export function needInbox(req: FastifyRequest): SessionUser {
  const user = me(req);
  if (inboxScope(user.access) === 'none') throw forbidden();
  return user;
}

/**
 * Условие для SQL: деньги каких наших компаний открыты по этим общим правам. column: колонка с id компании.
 * Кто показывает операции, счета, ведомости или бюджет, обязан добавить это условие. Операция принадлежит компании своего счёта.
 */
export function companySql(db: Db, access: Access, caps: Cap[], column: Fragment): Fragment {
  const only = companiesOf(access, caps);
  return only ? db`${column} = any(${only}::uuid[])` : db`true`;
}
/** Одинаковый ответ и для чужой, и для несуществующей компании. */
export function needCompany(user: SessionUser, companyId: string, ...caps: Cap[]): void {
  const only = companiesOf(user.access, caps);
  if (only && !only.includes(companyId)) throw forbidden('Финансы этой компании вам не открыты');
}

type Owned = { ownerId: string | null; teamId: string | null };

/** Проверяет право на строку базы или на базу целиком (без row). Возвращает права, чтобы скрыть лишние поля. */
export function needBase(user: SessionUser, baseId: string, action: 'view' | 'create' | 'edit' | 'remove' | 'import' | 'export', row?: Owned): BaseGrant {
  const g = baseGrant(user.access, baseId);
  const right = g[action] as Scope | boolean;
  const ok = typeof right === 'boolean' ? right : row ? inScope(user.access, right, row.ownerId, row.teamId) : right !== 'none';
  if (!ok) throw forbidden();
  return g;
}

export function needProcess(user: SessionUser, process: { id: string; kindId: string | null }, action: 'start' | 'edit' | 'watch'): ProcessGrant {
  const g = processGrant(user.access, process.id, process.kindId);
  if (action === 'watch' ? g.watch === 'none' : !g[action]) throw forbidden();
  return g;
}

/** Условие для SQL: какие строки видны при такой области. alias: псевдоним таблицы с owner_id и team_id. */
export function scopeSql(db: Db, access: Access, scope: Scope, alias = 'r') {
  const t = db(alias);
  if (scope === 'all') return db`true`;
  if (scope === 'none') return db`false`;
  const reach = reachOf(access);
  if (scope === 'team' && reach.length) return db`(${t}.owner_id = ${access.userId} or ${t}.team_id = any(${reach}::uuid[]))`;
  return db`${t}.owner_id = ${access.userId}`;
}
