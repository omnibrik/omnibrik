// Права ролей на объекты. Одни и те же записи открывают конструктор ролей и настройки базы, процесса, раздела, отчёта.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { tr } from '@crm/shared/i18n';
import { baseGrant, buildsCalculators, can, CAP_IDS, companiesOf, inboxScope, isAdmin, LEAD_DEFAULT, LEAD_IDS, LEAD_NEEDS, LEAD_RIGHTS, MONEY_CAPS, NO_BASE, processGrant, VIEW_KINDS, widest, type Access, type BaseGrant, type Cap, type LeadGrant, type LeadRight, type Scope, type ViewKind, type ViewLimits } from '@crm/shared/rights';
import { read } from '../core/read.ts';
import { me, type SessionUser } from '../core/access.ts';
import { listActions } from '../core/actions.ts';
import { bad, forbidden, missing } from '../core/errors.ts';
import { audit, emit } from '../core/events.ts';
import type { Db } from '../db.ts';

const scope = z.enum(['none', 'own', 'team', 'all']);
const ids = z.array(z.string().max(60)).max(500);
const amount = z.number().int().min(1, 'Предел не меньше одного').max(1_000_000).nullish();
const span = z.object({ hour: amount, day: amount }).nullish();
const RIGHTS = {
  cap: z.literal(true),
  base: z.object({
    view: scope, create: z.boolean(), edit: scope, remove: scope, import: z.boolean(), export: z.boolean(), hidden: ids, readonly: ids,
    reveal: scope.optional(), limits: z.object({ list: span, card: span, reveal: span }).partial().optional(),
  }),
  kind: z.object({ start: z.boolean(), watch: scope, edit: z.boolean() }),
  process: z.object({ start: z.boolean(), watch: scope, edit: z.boolean() }),
  section: z.object({ view: z.boolean() }),
  report: z.object({ view: z.boolean() }),
  calculator: z.object({ view: z.boolean() }),
  inbox: z.object({ scope: z.enum(['own', 'team', 'all']) }),
  /** Финансы только этих компаний. Нет записи: всех. */
  companies: z.object({ only: z.array(z.guid()).max(500) }),
  /** Что роль даёт руководителю. Нет отметки: как обычно. */
  lead: z.strictObject(Object.fromEntries(LEAD_IDS.map((id) => [id, z.boolean().optional()]))),
};
const object = z.enum(['cap', 'base', 'kind', 'process', 'section', 'report', 'calculator', 'inbox', 'companies', 'lead']);

/** Права на объект меняет тот, кто управляет ролями, или тот, кто управляет самим объектом. */
async function mayManage(db: Db, u: SessionUser, kind: z.infer<typeof object>, objectId: string): Promise<boolean> {
  if (can(u.access, 'roles')) return true;
  const own: Partial<Record<typeof kind, Cap>> = { base: 'bases', kind: 'processes', process: 'processes', section: 'sections', report: 'reports' };
  if (own[kind] && can(u.access, own[kind]!)) return true;
  if (kind === 'calculator') return buildsCalculators(u.access);
  if (kind !== 'process') return false;
  const [p] = await db`select kind_id from processes where id = ${objectId}`;
  return !!p && processGrant(u.access, objectId, p.kind_id).edit;
}

/** Права роли на деньги и компании, в которых они действуют. null: во всех. */
async function companiesOfRole(db: Db, roleId: string): Promise<{ caps: Cap[]; only: string[] | null }> {
  const list = await db<{ object: string; object_id: string; rights: { only: string[] } }[]>`select object, object_id, rights from grants where role_id = ${roleId} and object in ('cap', 'companies')`;
  return { caps: MONEY_CAPS.filter((c) => list.some((g) => g.object === 'cap' && g.object_id === c)), only: list.find((g) => g.object === 'companies')?.rights.only ?? null };
}
const within = (part: string[] | null, whole: string[] | null) => !whole || (!!part && part.every((id) => whole.includes(id)));
const moneyWider = (u: SessionUser, cap: Cap, only: string[] | null) => can(u.access, cap) && !within(only, companiesOf(u.access, [cap]));

const SPANS = (Object.keys(VIEW_KINDS) as ViewKind[]).flatMap((k) => (['hour', 'day'] as const).map((s) => [k, s] as const));
const spans = (l: ViewLimits | undefined) => SPANS.map(([k, s]) => l?.[k]?.[s] ?? '').join();
/** Стало ли по итогу всех ролей можно больше, чем было. */
const looser = (was: ViewLimits | undefined, now: ViewLimits | undefined) => SPANS.some(([k, s]) => was?.[k]?.[s] != null && (now?.[k]?.[s] ?? Infinity) > was[k]![s]!);

export default async function grants(app: FastifyInstance) {
  const { sql } = app;

  /** ?roleId=… все права роли или ?object=base&objectId=… права всех ролей на объект. */
  app.get('/grants', async (req) => {
    const u = me(req);
    const q = read(z.object({ roleId: z.string().optional(), object: object.optional(), objectId: z.string().optional() }), req.query);
    if (q.object && q.objectId) {
      if (!(await mayManage(sql, u, q.object, q.objectId))) throw forbidden();
      const list = await sql`select role_id, object, object_id, rights from grants where object = ${q.object} and object_id in (${q.objectId}, '*')`;
      return list.map((g) => ({ roleId: g.role_id, object: g.object, objectId: g.object_id, rights: g.rights }));
    }
    if (!q.roleId) throw bad('Укажите роль или объект');
    if (!can(u.access, 'roles')) throw forbidden();
    const list = await sql`select role_id, object, object_id, rights from grants where role_id = ${q.roleId}`;
    return list.map((g) => ({ roleId: g.role_id, object: g.object, objectId: g.object_id, rights: g.rights }));
  });

  /** rights: null убирает запись, и снова действует правило по умолчанию. */
  app.put('/grants', { config: { fresh: true } }, async (req) => {
    const u = me(req);
    const b = read(z.object({ roleId: z.string(), object, objectId: z.string().min(1).max(60), rights: z.unknown() }), req.body);
    if (!(await mayManage(sql, u, b.object, b.objectId))) throw forbidden();
    if (b.object === 'cap' && !CAP_IDS.includes(b.objectId as Cap)) throw bad('Такого права нет');
    // Нельзя выдать другим то, чего нет у самого: иначе право «Роли» давало бы полный доступ.
    if (b.object === 'cap' && b.rights && !can(u.access, b.objectId as Cap)) throw forbidden('Нельзя выдать право, которого нет у вас');
    // Право на деньги действует в тех компаниях, которые открыты самой роли. Через роль без ограничений открылись бы и чужие.
    if (b.object === 'cap' && b.rights && MONEY_CAPS.includes(b.objectId as Cap) && moneyWider(u, b.objectId as Cap, (await companiesOfRole(sql, b.roleId)).only)) {
      throw forbidden('Этой роли открыты финансы компаний, которые не открыты вам. Сначала ограничьте её своими компаниями');
    }
    const rights = b.rights === null || b.rights === undefined ? null : RIGHTS[b.object].parse(b.rights);
    if (b.object === 'base') {
      // Право открывать скрытое не выдают шире своего. Без этого тот, кто управляет базами, открыл бы секреты себе.
      // Сравнивается то, что действует: без отдельного правила базы работает общее '*'.
      const had = Object.fromEntries((await sql<{ object_id: string; rights: BaseGrant }[]>`select object_id, rights from grants where role_id = ${b.roleId} and object = 'base'`).map((g) => [g.object_id, g.rights]));
      const { [b.objectId]: _old, ...rest } = had;
      const next: Record<string, BaseGrant> = rights === null ? rest : { ...rest, [b.objectId]: rights as BaseGrant };
      const touched = b.objectId === '*' ? ['*', ...(await sql<{ id: string }[]>`select id from bases`).map((x) => x.id).filter((id) => !had[id])] : [b.objectId];
      const later: Access = { ...u.access, roles: u.access.roles.map((r) => (r.roleId === b.roleId ? { ...r, bases: next } : r)) };
      const mine = !isAdmin(u.access) && u.roleIds.includes(b.roleId);
      for (const id of touched) {
        const [before, after] = [had, next].map((x) => x[id] ?? x['*'] ?? NO_BASE);
        const [was, wanted, own] = [before.reveal ?? 'none', after.reveal ?? 'none', baseGrant(u.access, id).reveal ?? 'none'];
        if (widest(was, wanted) !== was && widest(own, wanted) !== own) throw forbidden('Нельзя открыть скрытое шире, чем оно открыто вам');
        if (mine && (spans(before.limits) !== spans(after.limits) || looser(baseGrant(u.access, id).limits, baseGrant(later, id).limits))) throw forbidden('Пределы просмотров своей роли меняет администратор');
      }
    }
    if (b.object === 'inbox') {
      if (b.objectId !== '*') throw bad('Право на «Входящие» одно на роль: объект указывают звёздочкой');
      const own = inboxScope(u.access);
      if (rights && widest(own, (rights as { scope: Scope }).scope) !== own) throw forbidden('Нельзя открыть чужую переписку шире, чем она открыта вам');
    }
    if (b.object === 'lead') {
      if (b.objectId !== '*') throw bad('Права руководителя одни на роль: объект указывают звёздочкой');
      const [old] = await sql<{ rights: LeadGrant }[]>`select rights from grants where role_id = ${b.roleId} and object = 'lead'`;
      const on = (g: LeadGrant | null | undefined, id: LeadRight) => g?.[id] ?? LEAD_DEFAULT[id];
      const more = LEAD_IDS.find((id) => on(rights as LeadGrant | null, id) && !on(old?.rights, id) && !LEAD_NEEDS[id].some((c) => can(u.access, c)));
      if (more) throw forbidden(tr('Нельзя открыть руководителям то, что не открыто вам: «{name}»', { name: LEAD_RIGHTS[more] }));
    }
    if (b.object === 'companies') {
      if (b.objectId !== '*') throw bad('Доступ к компаниям один на роль: объект указывают звёздочкой');
      const own = companiesOf(u.access, MONEY_CAPS);
      const only = (rights as { only: string[] } | null)?.only;
      if (own && (!only || only.some((id) => !own.includes(id)))) throw forbidden('Нельзя открыть финансы компаний, которые не открыты вам');
      const role = await companiesOfRole(sql, b.roleId);
      if (role.caps.some((c) => moneyWider(u, c, only ?? null) && !within(only ?? null, role.only))) throw forbidden('Нельзя открыть финансы компаний, которые не открыты вам');
      if (only?.length && (await sql`select 1 from companies where id = any(${only}::uuid[])`).length !== new Set(only).size) throw missing('Такой компании нет');
    }
    await sql.begin(async (tx) => {
      const [role] = await tx`select name, is_admin from roles where id = ${b.roleId} for update`;
      if (!role) throw missing('Такой роли нет');
      if (role.is_admin) throw bad('У администратора всегда полный доступ, его права не меняются');
      const [before] = await tx`select rights from grants where role_id = ${b.roleId} and object = ${b.object} and object_id = ${b.objectId}`;
      if (rights === null) await tx`delete from grants where role_id = ${b.roleId} and object = ${b.object} and object_id = ${b.objectId}`;
      else {
        await tx`insert into grants (role_id, object, object_id, rights) values (${b.roleId}, ${b.object}, ${b.objectId}, ${tx.json(rights as never)})
          on conflict (role_id, object, object_id) do update set rights = excluded.rights`;
      }
      await audit(tx, { userId: u.id, action: 'change_rights', entity: 'role', entityId: b.roleId, title: role.name, data: { object: b.object, objectId: b.objectId, before: before?.rights ?? null, after: rights } });
      await emit(tx, 'push', { userIds: 'all', topic: 'processes' });
    });
    return { ok: true };
  });

  app.get('/actions', async (req) => {
    me(req);
    return listActions();
  });
}
