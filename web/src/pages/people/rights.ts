// Права роли словами и для предпросмотра. Считает те же функции, что и сервер.
import { baseGrant, calculatorVisible, can, CAPS, inboxScope, isAdmin, LEAD_IDS, LEAD_SHORT, leadMay, processGrant, reportVisible, sectionVisible, type Access, type BaseGrant, type Cap, type LeadGrant, type LeadRight, type ProcessGrant, type RoleAccess, type Scope, type ViewGrant } from '@crm/shared/rights';
import { listAnd, mark, quoted, tr } from '@crm/shared/i18n';
import type { GrantRow, Objects, RoleCard } from './data';

export function accessOf(role: Pick<RoleCard, 'id' | 'admin' | 'grants'>): Access {
  const out: RoleAccess = { roleId: role.id, admin: role.admin, caps: [], bases: {}, kinds: {}, processes: {}, sections: {}, reports: {}, calculators: {} };
  for (const g of role.grants) {
    if (g.object === 'cap') out.caps.push(g.objectId as Cap);
    if (g.object === 'base') out.bases[g.objectId] = g.rights as BaseGrant;
    if (g.object === 'kind') out.kinds[g.objectId] = g.rights as ProcessGrant;
    if (g.object === 'process') out.processes[g.objectId] = g.rights as ProcessGrant;
    if (g.object === 'section') out.sections[g.objectId] = g.rights as ViewGrant;
    if (g.object === 'report') out.reports[g.objectId] = g.rights as ViewGrant;
    if (g.object === 'calculator') out.calculators![g.objectId] = g.rights as ViewGrant;
    if (g.object === 'inbox') out.inbox = (g.rights as { scope: Scope }).scope;
    if (g.object === 'companies') out.companies = (g.rights as { only: string[] }).only;
    if (g.object === 'lead') out.lead = g.rights as LeadGrant;
  }
  return { userId: '', teamId: null, roles: [out] };
}

/** Право из новой части системы, которого здесь ещё нет, попадёт в «Остальное». */
const GROUPS: [string, Cap[]][] = [
  [tr('Люди'), ['users', 'teams', 'roles', 'personal', 'motivation', 'time', 'schedule']],
  [tr('Общение и знания'), ['news', 'knowledge']],
  [tr('Деньги'), ['finance_view', 'finance_operate', 'finance_settings', 'finance_close', 'payroll_prepare', 'payroll_approve']],
  [tr('Устройство системы'), ['bases', 'processes', 'code', 'sections', 'reports', 'agents', 'telegram', 'settings', 'sandbox', 'audit']],
];
export function capGroups(): [string, Cap[]][] {
  const rest = (Object.keys(CAPS) as Cap[]).filter((c) => !GROUPS.some(([, list]) => list.includes(c)));
  return rest.length ? [...GROUPS, [tr('Остальное'), rest]] : GROUPS;
}

const RANK: Scope[] = ['none', 'own', 'team', 'all'];
const over = (a: Scope, b: Scope) => RANK.indexOf(a) > RANK.indexOf(b);
/** Менять и удалять можно только то, что видно, поэтому права тянут друг друга. */
export function withBase(g: BaseGrant, patch: Partial<BaseGrant>): BaseGrant {
  const next = { ...g, ...patch };
  if (patch.view) for (const k of ['edit', 'remove', 'reveal'] as const) if (over(next[k] ?? 'none', patch.view)) next[k] = patch.view;
  for (const k of ['edit', 'remove'] as const) if (patch[k] && over(patch[k]!, next.view)) next.view = patch[k]!;
  if (patch.export && next.view === 'none') next.view = 'own';
  if (patch.view === 'none') next.export = false;
  return next;
}

export const findGrant = (grants: GrantRow[], object: GrantRow['object'], objectId: string) => grants.find((g) => g.object === object && g.objectId === objectId);

const names = (list: { name: string }[]) => list.map((x) => quoted(x.name)).join(', ');
const WHOSE: Record<Exclude<Scope, 'none'>, string> = { all: tr('все строки'), team: tr('строки своей команды'), own: tr('свои строки') };
const WATCH: Record<Exclude<Scope, 'none'>, string> = { all: tr('всеми заявками'), team: tr('заявками своей команды'), own: tr('своими заявками') };
const SCOPES = ['all', 'team', 'own'] as const;

/** Короткий пересказ: что сможет человек с одной этой ролью. */
export function summary(role: RoleCard, o: Objects): { can: string[]; cannot: string[] } {
  const a = accessOf(role);
  if (isAdmin(a)) return { can: [tr('Полный доступ ко всему, включая новые базы и процессы.')], cannot: [] };
  const yes: string[] = [tr('Выполняет назначенные задачи и работает со строками, которые ему выдали.')];
  const no: string[] = [];
  const where = (list: { id: string; name: string }[]) => (list.length === o.bases.length && list.length > 1 ? tr('во всех базах') : list.length > 1 ? tr('в базах {list}', { list: names(list) }) : tr('в базе {list}', { list: names(list) }));
  const bases = o.bases.map((b) => ({ ...b, g: baseGrant(a, b.id) }));
  for (const [key, verb] of [['view', mark('Видит {what}.')], ['edit', mark('Меняет {what}.')], ['remove', mark('Удаляет {what}.')]] as const) {
    const parts = SCOPES.map((s) => [s, bases.filter((b) => b.g[key] === s)] as const).filter(([, list]) => list.length);
    if (parts.length) yes.push(tr(verb, { what: parts.map(([s, list]) => `${WHOSE[s]} ${where(list)}`).join('; ') }));
  }
  for (const [key, verb] of [['create', mark('Добавляет строки {where}.')], ['import', mark('Загружает файлы {where}.')], ['export', mark('Выгружает строки {where}.')]] as const) {
    const list = bases.filter((b) => b.g[key]);
    if (list.length) yes.push(tr(verb, { where: where(list) }));
  }

  const opens = bases.filter((b) => (b.g.reveal ?? 'none') !== 'none');
  if (opens.length) yes.push(tr('Открывает скрытые значения {where}, каждое открытие попадает в журнал.', { where: where(opens) }));
  const bound = bases.filter((b) => Object.values(b.g.limits ?? {}).some((l) => l?.hour || l?.day));
  if (bound.length) no.push(tr('Просмотр {where} ограничен пределом.', { where: where(bound) }));

  const kinds = o.kinds.map((k) => ({ ...k, g: processGrant(a, '', k.id) }));
  const special = o.processes.filter((p) => a.roles[0].processes[p.id]).map((p) => ({ ...p, g: processGrant(a, p.id, p.kindId) }));
  const kindText = (list: { name: string }[]) => (list.length === kinds.length && list.length > 1 ? tr('процессы всех видов') : list.length > 1 ? tr('процессы видов {list}', { list: names(list) }) : tr('процессы вида {list}', { list: names(list) }));
  const some = (list: { name: string }[]) => (list.length > 1 ? tr('процессы {list}', { list: names(list) }) : tr('процесс {list}', { list: names(list) }));
  for (const [key, verb] of [['start', mark('Запускает {what}.')], ['edit', mark('Меняет {what}.')]] as const) {
    const list = kinds.filter((k) => k.g[key]);
    // Отдельные процессы упоминаются, только если отличаются от своего вида.
    const extra = special.filter((p) => p.g[key] && !processGrant(a, '', p.kindId)[key]);
    const less = special.filter((p) => !p.g[key] && processGrant(a, '', p.kindId)[key]);
    if (list.length || extra.length) yes.push(tr(verb, { what: [list.length && kindText(list), extra.length && (list.length ? tr('а ещё {what}', { what: some(extra) }) : some(extra)), less.length && tr('кроме {list}', { list: names(less) })].filter(Boolean).join(', ') }));
  }
  const watches = SCOPES.flatMap((s) => {
    const list = kinds.filter((k) => k.g.watch === s);
    const extra = special.filter((p) => p.g.watch === s && processGrant(a, '', p.kindId).watch !== s);
    return list.length || extra.length ? [`${WATCH[s]} (${[list.length && kindText(list), extra.length && some(extra)].filter(Boolean).join(', ')})`] : [];
  });
  if (watches.length) yes.push(tr('Следит за {list}.', { list: listAnd(watches) }));
  const inbox = inboxScope(a);
  if (inbox !== 'none') yes.push({ own: tr('Отвечает клиентам во «Входящих»: свои диалоги и те, которые никто не взял.'), team: tr('Отвечает клиентам во «Входящих»: диалоги своей команды.'), all: tr('Отвечает клиентам во «Входящих»: все диалоги.') }[inbox]);
  const sections = o.sections.filter((s) => sectionVisible(a, s.id));
  if (sections.length) yes.push(tr('Открывает разделы {sections}.', { sections: names(sections) }));
  const reports = o.reports.filter((r) => reportVisible(a, r.id));
  if (reports.length) yes.push(tr('Открывает отчёты {reports}.', { reports: names(reports) }));
  const calculators = (o.calculators ?? []).filter((c) => calculatorVisible(a, c.id));
  if (calculators.length) yes.push(tr('Открывает калькуляторы {calculators}.', { calculators: names(calculators) }));
  const caps = (Object.keys(CAPS) as Cap[]).filter((c) => can(a, c));
  if (caps.length) yes.push(tr('Общие права: {list}.', { list: caps.map((c) => tr(CAPS[c])).map((name) => name.charAt(0).toLowerCase() + name.slice(1)).join(', ') }));

  // Пока отметок нет, у всех ролей здесь одно и то же: рассказывать об этом в каждой незачем.
  if (a.roles[0].lead) {
    const says = (list: LeadRight[]) => list.map((id) => LEAD_SHORT[id]).join(', ');
    const [on, off] = [LEAD_IDS.filter((id) => leadMay(a, id)), LEAD_IDS.filter((id) => !leadMay(a, id))];
    if (on.length) yes.push(tr('Если руководит командой, ему открыто: {list}.', { list: says(on) }));
    if (off.length) no.push(tr('Руководителю команды закрыто: {list}.', { list: says(off) }));
  }

  const seen = bases.filter((b) => b.g.view !== 'none' || b.g.create);
  if (!seen.length) no.push(tr('Не открывает ни одну базу целиком.'));
  if (!can(a, 'personal') && seen.some((b) => b.fields.some((f) => f.personal))) no.push(tr('Не видит личные данные.'));
  for (const b of seen) {
    const hidden = b.fields.filter((f) => b.g.hidden.includes(f.id));
    if (hidden.length) no.push(hidden.length > 1 ? tr('В базе «{name}» не видит поля {list}.', { name: b.name, list: names(hidden) }) : tr('В базе «{name}» не видит поле {list}.', { name: b.name, list: names(hidden) }));
  }
  if (![...kinds, ...special].some((k) => k.g.start)) no.push(tr('Не запускает процессы.'));
  return { can: yes, cannot: no };
}
