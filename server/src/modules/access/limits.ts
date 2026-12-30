// Кому можно выдать роль: никто не выдаёт другому больше, чем может сам.
import { tr } from '@crm/shared/i18n';
import { baseGrant, calculatorVisible, can, companiesOf, inboxScope, isAdmin, LEAD_DEFAULT, LEAD_IDS, LEAD_NEEDS, MONEY_CAPS, processGrant, reportVisible, sectionVisible, type Access, type BaseGrant, type Cap, type LeadGrant, type ProcessGrant, type RoleAccess, type Scope, type ViewGrant } from '@crm/shared/rights';
import { forbidden, missing } from '../../core/errors.ts';
import type { Db } from '../../db.ts';

/** Тот, от чьего имени меняют людей: вошедший сотрудник или автор заявки. */
export interface Actor {
  id: string;
  access: Access;
}

const SCOPE: Scope[] = ['none', 'own', 'team', 'all'];
const within = (a: Scope, b: Scope) => SCOPE.indexOf(a) <= SCOPE.indexOf(b);

function baseWithin(role: BaseGrant, own: BaseGrant): boolean {
  const sees = role.view !== 'none' || role.create;
  const edits = role.edit !== 'none' || role.create;
  return (
    (['view', 'edit', 'remove', 'reveal'] as const).every((k) => within(role[k] ?? 'none', own[k] ?? 'none')) &&
    (['create', 'import', 'export'] as const).every((k) => !role[k] || own[k]) &&
    (!sees || own.hidden.every((id) => role.hidden.includes(id))) &&
    (!edits || own.readonly.every((id) => role.readonly.includes(id) || role.hidden.includes(id)))
  );
}
const processWithin = (role: ProcessGrant, own: ProcessGrant) => (!role.start || own.start) && (!role.edit || own.edit) && within(role.watch, own.watch);

/** Роль с любым из этих прав отметить «выдают при приёме» нельзя: через неё получили бы почти полный доступ. */
const TOO_MUCH: string[] = ['roles', 'settings', 'agents', 'code', 'payroll_approve'];

interface RoleInfo {
  id: string;
  name: string;
  admin: boolean;
  hireable: boolean;
  access: Access;
}

/** Отвечает, какие роли вошедший вправе выдать. Все права читаются один раз. */
export class Limits {
  private roles: Map<string, RoleInfo>;
  private objects: { bases: string[]; processes: { id: string | null; kindId: string | null }[]; sections: string[]; reports: string[]; calculators: string[] };
  private own: Access;

  private constructor(actor: Actor, roles: RoleInfo[], objects: Limits['objects']) {
    // Служебная запись ответственного за процесс (пустой roleId) это личное право, роль им не измеряется.
    this.own = { ...actor.access, roles: actor.access.roles.filter((r) => r.roleId) };
    this.roles = new Map(roles.map((r) => [r.id, r]));
    this.objects = objects;
  }

  static async load(db: Db, actor: Actor): Promise<Limits> {
    const roles = await db<{ id: string; name: string; is_admin: boolean; hireable: boolean }[]>`select id, name, is_admin, hireable from roles`;
    const grants = await db<{ role_id: string; object: string; object_id: string; rights: unknown }[]>`select role_id, object, object_id, rights from grants`;
    const [o] = await db<{ bases: string[]; kinds: string[]; sections: string[]; reports: string[]; calculators: string[] }[]>`select array(select id::text from bases) as bases, array(select id::text from process_kinds) as kinds,
      array(select id::text from sections) as sections, array(select id::text from reports) as reports, array(select id::text from calculators) as calculators`;
    const processes = await db<{ id: string; kind_id: string }[]>`select id, kind_id from processes`;
    const info = roles.map((r): RoleInfo => {
      const access: RoleAccess = { roleId: r.id, admin: r.is_admin, caps: [], bases: {}, kinds: {}, processes: {}, sections: {}, reports: {}, calculators: {} };
      for (const g of grants) {
        if (g.role_id !== r.id) continue;
        if (g.object === 'cap') access.caps.push(g.object_id as Cap);
        if (g.object === 'base') access.bases[g.object_id] = g.rights as BaseGrant;
        if (g.object === 'kind') access.kinds[g.object_id] = g.rights as ProcessGrant;
        if (g.object === 'process') access.processes[g.object_id] = g.rights as ProcessGrant;
        if (g.object === 'section') access.sections[g.object_id] = g.rights as ViewGrant;
        if (g.object === 'report') access.reports[g.object_id] = g.rights as ViewGrant;
        if (g.object === 'calculator') access.calculators![g.object_id] = g.rights as ViewGrant;
        if (g.object === 'inbox') access.inbox = (g.rights as { scope: Scope }).scope;
        if (g.object === 'lead') access.lead = g.rights as LeadGrant;
        if (g.object === 'companies') access.companies = (g.rights as { only: string[] }).only;
      }
      return { id: r.id, name: r.name, admin: r.is_admin, hireable: r.hireable, access: { userId: '', teamId: null, roles: [access] } };
    });
    // Последним в каждом списке идёт несуществующий объект: на нём сравниваются правила по умолчанию.
    return new Limits(actor, info, {
      bases: [...o.bases, '*'], sections: [...o.sections, '*'], reports: [...o.reports, '*'], calculators: [...o.calculators, '*'],
      processes: [...processes.map((p) => ({ id: p.id, kindId: p.kind_id })), ...o.kinds.map((k) => ({ id: null, kindId: k })), { id: null, kindId: null }],
    });
  }

  private role(id: string): RoleInfo {
    const role = this.roles.get(id);
    if (!role) throw missing('Такой роли нет');
    return role;
  }
  name = (roleId: string): string => this.role(roleId).name;
  /** Можно ли вообще отметить роль для приёма. */
  markable(roleId: string): boolean {
    const role = this.role(roleId);
    return !role.admin && !role.access.roles[0].caps.some((c) => TOO_MUCH.includes(c));
  }
  /** Отметка действует, пока у роли не появилось прав, с которыми её ставить нельзя. */
  hireable = (roleId: string): boolean => this.role(roleId).hireable && this.markable(roleId);

  /** Почему эту роль нельзя выдать; null, если можно. */
  why(roleId: string): string | null {
    if (this.fits(roleId) || this.hireable(roleId)) return null;
    const role = this.role(roleId);
    return role.admin ? tr('Роль администратора может выдать только администратор') : tr('Роль «{name}» шире ваших прав, её может выдать администратор', { name: role.name });
  }
  /** Все ли права роли есть у того, кто её выдаёт. */
  fits(roleId: string): boolean {
    const role = this.role(roleId);
    const { own } = this;
    if (isAdmin(own)) return true;
    if (role.admin) return false;
    const [{ caps, lead }] = role.access.roles;
    if (caps.some((c) => !can(own, c)) || !within(inboxScope(role.access), inboxScope(own))) return false;
    // Деньги компаний, которых сам не видит, не откроет и тот, кто управляет ролями.
    const wider = (cap: Cap) => {
      const [theirs, mine] = [companiesOf(role.access, [cap]), companiesOf(own, [cap])];
      return !!mine && (!theirs || theirs.some((id) => !mine.includes(id)));
    };
    if (MONEY_CAPS.some((c) => caps.includes(c) && wider(c))) return false;
    // Ставки и оклады своей команды: такую роль выдаёт тот, кто видит их сам.
    if (LEAD_IDS.some((id) => lead?.[id] && !LEAD_DEFAULT[id] && !own.roles.some((r) => r.lead?.[id]) && !LEAD_NEEDS[id].some((c) => can(own, c)))) return false;
    const { bases, processes, sections, reports, calculators } = this.objects;
    // Скрытое это отдельная тайна: управление ролями его не открывает.
    if (bases.some((id) => !within(baseGrant(role.access, id).reveal ?? 'none', baseGrant(own, id).reveal ?? 'none'))) return false;
    // Кто управляет ролями, и так может открыть любой роли любую базу и процесс.
    if (can(own, 'roles')) return true;
    return (
      bases.every((id) => baseWithin(baseGrant(role.access, id), baseGrant(own, id))) &&
      processes.every((p) => processWithin(processGrant(role.access, p.id ?? '', p.kindId), processGrant(own, p.id ?? '', p.kindId))) &&
      sections.every((id) => !sectionVisible(role.access, id) || sectionVisible(own, id)) &&
      reports.every((id) => !reportVisible(role.access, id) || reportVisible(own, id)) &&
      calculators.every((id) => !calculatorVisible(role.access, id) || calculatorVisible(own, id))
    );
  }
  need(roleIds: string[]): void {
    for (const id of roleIds) {
      const why = this.why(id);
      if (why) throw forbidden(why);
    }
  }
}
