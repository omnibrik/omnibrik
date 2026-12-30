// Права модуля: что он попросил человеческими словами, во что это превращается у его сотрудника-агента и в каждом вызове операции.
import { tr } from '@crm/shared/i18n';
import { LEVELS, reaches, type KeyRights, type Level } from '@crm/shared/operations';
import { say, widerHosts, widerRights, type HostView, type PluginFile, type PluginRight, type RightView, hostsOf } from '@crm/shared/plugin';
import { NO_BASE, type BaseGrant, type Cap, type ProcessGrant } from '@crm/shared/rights';
import { listScopes, type Caller } from '../../core/operations.ts';
import type { SessionUser } from '../../core/access.ts';
import type { Db } from '../../db.ts';
import { PERSONAL } from './schema.ts';
import { namedIds, type Approved, type Live } from './store.ts';

export const CHANNELS = 'channels';
const scopeOf = (id: string) => listScopes().find((s) => s.id === id);

/** «Базы, которые модуль создаёт сам: смотреть и менять». */
export function rightText(r: Pick<PluginRight, 'scope' | 'level' | 'of'>): string {
  if (r.scope === PERSONAL) return tr('Личные данные: видеть поля с отметкой «Личное»');
  const s = scopeOf(r.scope);
  const what = !s?.objects ? tr('{name}', { name: tr(s?.name ?? r.scope) })
    : r.of === 'own' ? tr('{name}: только то, что модуль создаёт сам', { name: tr(s.name) })
    : r.of === 'chosen' ? tr('{name}: только то, что вы выберете в настройках модуля', { name: tr(s.name) })
    : tr('{name}: все, какие есть и появятся', { name: tr(s.name) });
  return tr('{what}. {level}', { what, level: tr(LEVELS[r.level]) });
}
export const rightViews = (rights: PluginRight[], old: PluginRight[] | null): RightView[] => rights.map((r) => ({ text: rightText(r), why: say(r.why), fresh: !old || widerRights(old, [r]).length > 0 }));
export const hostViews = (f: PluginFile, old: string[] | null): HostView[] => hostsOf(f).map((h) => ({ host: h.host, why: say(h.why), fresh: !old || widerHosts(old, [h.host]).length > 0 }));

export const approvedOf = (f: PluginFile): Approved => ({ rights: f.rights, hosts: hostsOf(f).map((h) => h.host) });

const idsOf = (p: Pick<Live, 'objects' | 'settings' | 'file'>, r: PluginRight): string[] | '*' => {
  if (r.of === 'all') return '*';
  if (r.of === 'own') return p.objects.filter((o) => o.own && o.part === r.scope).map((o) => o.id);
  const kind = r.scope === 'bases' ? 'base' : 'process';
  return p.file.settings.filter((s) => s.kind === kind).flatMap((s) => (typeof p.settings[s.id] === 'string' ? [p.settings[s.id] as string] : []));
};

/** Какие базы или процессы из названных в файле модулю действительно открыты. named пусто: все открытые. null: любые, какие есть. */
export function reachOf(p: Pick<Live, 'objects' | 'settings' | 'file' | 'approved'>, scope: 'bases' | 'processes', named: string[]): string[] | null {
  const lists = p.approved.rights.filter((r) => r.scope === scope).map((r) => idsOf(p, r));
  const all = lists.includes('*');
  const open = [...new Set((lists.filter((x) => x !== '*') as string[][]).flat())];
  const own = namedIds(p, named);
  if (own) return all ? own : own.filter((id) => open.includes(id));
  return all ? null : open;
}

/** Личные поля: модуль просил, администратор согласился, и правила компании это не запрещают. */
export const seesPersonal = (p: Pick<Live, 'approved' | 'rules'>): boolean => p.rules.personal === 'asked' && p.approved.rights.some((r) => r.scope === PERSONAL);
/** Права в том виде, в котором их знает договор операций: одобренное при установке с поправкой на правила о личном и скрытом. */
export function keyRights(p: Pick<Live, 'objects' | 'settings' | 'file' | 'approved' | 'rules'>): KeyRights {
  const scopes: KeyRights['scopes'] = {};
  const put = (scope: string, id: string, level: Level) => {
    const list = (scopes[scope] ??= {});
    if (!reaches(list[id] ?? 'none', level)) list[id] = level;
  };
  // Операции channels.* нужны только самому каналу. Этого раздела нет в списке разрешений, поэтому ни обычному ключу, ни агенту их не видно.
  if (p.file.channels.length) put(CHANNELS, '*', 'write');
  for (const r of p.approved.rights) {
    if (r.scope === PERSONAL) continue;
    const ids = idsOf(p, r);
    if (ids === '*') put(r.scope, '*', r.level);
    else for (const id of ids) put(r.scope, id, r.level);
  }
  // Правило для всех не должно сузиться из-за более слабого права на отдельный объект.
  for (const list of Object.values(scopes)) for (const [id, level] of Object.entries(list)) if (id !== '*' && list['*'] && reaches(list['*'], level)) delete list[id];
  return { scopes, extras: [...(seesPersonal(p) ? (['personal'] as const) : []), ...(p.rules.covered === 'open' ? (['secrets'] as const) : [])] };
}

interface Grant {
  object: string;
  id: string;
  rights: unknown;
}
const baseOf = (l: Level, rules: Live['rules']): BaseGrant => ({
  ...NO_BASE, view: 'all', create: reaches(l, 'write'), edit: reaches(l, 'write') ? 'all' : 'none', remove: reaches(l, 'remove') ? 'all' : 'none', hidden: rules.hide, ...(rules.covered === 'open' ? { reveal: 'all' } : {}),
});
const processOf = (l: Level): ProcessGrant => ({ start: reaches(l, 'write'), watch: 'all', edit: false });

/** Роль агента: ровно эти права и ни одного больше. */
export function grantsOf(p: Pick<Live, 'objects' | 'settings' | 'file' | 'approved' | 'rules'>): Grant[] {
  const { scopes, extras } = keyRights(p);
  const out: Grant[] = [];
  const caps = new Set<Cap>(extras.includes('personal') ? ['personal'] : []);
  for (const [scope, list] of Object.entries(scopes)) {
    for (const [id, level] of Object.entries(list)) {
      if (scope === 'bases') out.push({ object: 'base', id, rights: baseOf(level, p.rules) });
      else if (scope === 'processes') out.push({ object: id === '*' ? 'kind' : 'process', id, rights: processOf(level) });
      else if (scope === 'reports') out.push({ object: 'report', id, rights: { view: true } });
      else if (scope === 'inbox') out.push({ object: 'inbox', id: '*', rights: { scope: 'all' } });
      for (const [step, own] of Object.entries(scopeOf(scope)?.caps ?? {})) if (reaches(level, step as Level)) for (const c of own ?? []) caps.add(c);
    }
  }
  return [...out, ...[...caps].map((c) => ({ object: 'cap', id: c, rights: true }))];
}
export async function syncRights(tx: Db, p: Pick<Live, 'objects' | 'settings' | 'file' | 'approved' | 'rules' | 'roleId' | 'userId'>): Promise<void> {
  const list = grantsOf(p);
  await tx`delete from grants where role_id = ${p.roleId}`;
  if (list.length) await tx`insert into grants ${tx(list.map((g) => ({ role_id: p.roleId!, object: g.object, object_id: g.id, rights: tx.json(g.rights as never) })))}`;
  // Ключи внешней программы модуля ограничены тем же самым.
  await tx`update api_keys set rights = ${tx.json(keyRights(p) as never)}, rate = ${p.rules.limits.rate} where user_id = ${p.userId} and source = 'plugin' and revoked_at is null`;
}

export const viaOf = (p: Pick<Live, 'id' | 'name'>): Caller['via'] => ({ kind: 'plugin', id: p.id, name: p.name });
/** Права, с которыми страница модуля смотрит на систему: и модулю можно, и смотрящему. */
export const asViewer = (p: Live, viewer: SessionUser): Caller => ({ user: viewer, rights: keyRights(p), via: viaOf(p) });

