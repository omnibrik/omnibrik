// Боковое меню: что и в каком порядке видит человек. Меню только показывает: права на содержимое проверяются здесь для показа и ещё раз в самом разделе.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { later, mark, tr } from '@crm/shared/i18n';
import { BAR_MAX, BAR_USUAL, BUILT_IN, GROUPS, linkTarget, MINE, PAGES, type LinkKind, type MenuConfig, type MenuEntry, type MenuItem, type MenuLink, type MenuState } from '@crm/shared/menu';
import { baseGrant, buildsCalculators, calculatorVisible, can, isAdmin, leads, ledFor, processGrant, reportVisible, sectionVisible, type Access, type RoleAccess } from '@crm/shared/rights';
import { byAlphabet } from '../../core/lang.ts';
import { read } from '../../core/read.ts';
import { me, need, type SessionUser } from '../../core/access.ts';
import { choiceOf, onChoice } from '../../core/choices.ts';
import { coverRoutes } from '../../core/coverage.ts';
import { bad, missing } from '../../core/errors.ts';
import { audit, emit } from '../../core/events.ts';
import type { Db } from '../../db.ts';
import { listSources } from './sources.ts';
import { visitProcess, weightNow } from './visits.ts';

// ——— Настройка ———

const id = z.string().regex(/^[\w-]{1,40}$/).describe('Ключ пункта, неповторимый в меню');
const target = z.string().min(1).max(80);
const named = (error: string) => z.string().trim().min(1, error).max(60).describe('Название');
const common = {
  id, name: z.string().trim().max(60).default('').describe('Название. Пусто: своё название раздела, базы или отчёта'), icon: z.string().max(40).default('').describe('Значок. Пусто: свой значок объекта'),
  hiddenFor: z.array(z.string().max(80)).max(100).default([]).describe('Спрятать от ролей. У человека с несколькими ролями пункт спрятан, только если его прячут все его роли'),
};
/** Вести меню может только на обычные сайты: javascript: и data: выполнили бы чужой код. */
const url = z.string().trim().max(1000).refine((v) => { try { return ['http:', 'https:'].includes(new URL(v).protocol); } catch { return false; } }, 'Адрес должен начинаться с https://');
const link = z.discriminatedUnion('kind', [
  z.object({ ...common, kind: z.literal('page'), page: z.enum(PAGES.map((p) => p.id) as [string, ...string[]]).describe(later(() => tr('Встроенный раздел. {list}', { list: PAGES.map((p) => `${p.id}: ${tr(p.name)}`).join(', ') }))) }),
  z.object({ ...common, kind: z.literal('section'), sectionId: target.describe('Раздел') }),
  z.object({ ...common, kind: z.literal('base'), baseId: target.describe('База') }),
  z.object({ ...common, kind: z.literal('report'), reportId: target.describe('Отчёт') }),
  z.object({ ...common, kind: z.literal('calculator'), calculatorId: target.describe('Калькулятор') }),
  z.object({ ...common, kind: z.literal('process'), processId: target.describe('Процесс'), open: z.enum(['requests', 'start']).default('requests').describe('Что открыть. requests: список заявок, start: сразу форма запуска') }),
  z.object({ ...common, kind: z.literal('url'), name: named(mark('Назовите ссылку')), url: url.describe('Адрес сайта. https://…') }),
]);
const closed = z.boolean().default(false).describe('Свёрнута, пока человек сам её не раскроет');
const flat = z.boolean().optional().describe('true: если человеку виден только один пункт группы, он стоит в меню сам, без её названия');
const limit = z.number().int().min(1).max(20).optional().describe(later(() => tr('Сколько процессов показывать, обычно {n}. Остальные открываются пунктом «Все процессы»', { n: MINE.limit })));
const group = z.object({ ...common, kind: z.literal('group'), name: named(mark('Назовите группу')), closed, flat, items: z.array(link).max(60).default([]).describe('Пункты группы') });
const mine = z.object({
  ...common, name: common.name.describe('Название. Пусто: «Мои процессы»'), closed, limit,
  kind: z.literal(MINE.id).describe('Группа «Мои процессы». Заполняется сама: процессы, которые человеку можно запустить кнопкой, и те, за которые он отвечает. Новый процесс появляется в ней сразу после публикации. Если этого пункта в items нет, группа убрана у всех'),
});
export const itemsSchema = z.array(z.union([group, mine, link])).max(100, 'В меню слишком много пунктов')
  .refine((list) => list.filter((x) => x.kind === MINE.id).length < 2, 'Группа «Мои процессы» в меню может быть только одна');
export const homesSchema = z.array(z.object({ roleId: target.describe('Роль'), sectionId: target.describe('Раздел') })).max(100);
const configSchema = z.object({ items: itemsSchema, homes: homesSchema.default([]) });

const BAR = 'phone_bar';
export const barSchema = z.array(z.string().regex(/^(search|notices|(page|section|base|report|calculator|process):[\w.-]{1,80})$/, 'Пункт полосы пишется так: search, notices, page:tasks или section:<id>')).max(BAR_MAX, 'Внизу помещается четыре пункта и «Меню»')
  .refine((list) => new Set(list).size === list.length, 'Пункты полосы не должны повторяться');
export async function loadBar(db: Db): Promise<string[] | null> {
  const [r] = await db<{ value: string[] | null }[]>`select value from settings where key = ${BAR}`;
  return r?.value ?? null;
}
const KEY = 'menu';
const LINKS = (items: MenuItem[]): MenuLink[] => items.flatMap((x) => (x.kind === 'group' ? x.items : x.kind === MINE.id ? [] : [x]));
const empty = { name: '', icon: '', hiddenFor: [] };
const builtIn = (key: string, id = key): MenuItem => (key === MINE.id ? { ...empty, id, kind: MINE.id, closed: false } : { ...empty, id, kind: 'page', page: key });
/** Своё меню. То, что появилось в системе позже, стоит в конце: и у людей, и в редакторе, и в документе настройки. */
export async function loadMenu(db: Db): Promise<MenuConfig | null> {
  const [r] = await db<{ value: Partial<MenuConfig> | null }[]>`select value from settings where key = ${KEY}`;
  if (!r?.value?.items) return null;
  const { items, known = [], homes = [] } = r.value;
  const has = (key: string) => known.includes(key) || (key === MINE.id ? items.some((x) => x.kind === key) : LINKS(items).some((x) => x.kind === 'page' && x.page === key));
  return { items: [...items, ...BUILT_IN.filter((key) => !has(key)).map((key) => builtIn(key, `new-${key}`))], known: BUILT_IN, homes };
}
/** Обычное меню: то, с чем работают каждый день, «Мои процессы» после «Процессов», свои разделы, группы и в конце настройки. */
const standard = (sections: { id: string }[]): MenuItem[] => [
  ...PAGES.filter((p) => p.id !== 'settings' && !GROUPS.some((g) => g.pages.includes(p.id))).flatMap((p) => (p.id === 'processes' ? [builtIn(p.id), builtIn(MINE.id)] : [builtIn(p.id)])),
  ...sections.map((s): MenuLink => ({ ...empty, id: `s-${s.id}`, kind: 'section', sectionId: s.id })),
  ...GROUPS.map((g): MenuItem => ({ ...empty, id: g.id, kind: 'group', name: tr(g.name), closed: g.closed, flat: true, items: g.pages.map((key) => builtIn(key) as MenuLink) })),
  builtIn('settings'),
];

/** Пункты обычного меню: с них начинается своё, даже когда меняют только главную. */
export const usualMenu = async (db: Db): Promise<MenuItem[]> => standard(await sectionsOf(db));

/** Разделы, пустые до первой записи, и кто может её сделать. Остальным такой раздел в меню только мешает. */
const IDLE: Record<string, (a: Access) => boolean> = {
  motivation: (a) => can(a, 'motivation'),
  knowledge: (a) => can(a, 'knowledge'),
  shifts: (a) => can(a, 'schedule') || ledFor(a, 'schedule').length > 0,
};
async function idlePages(db: Db): Promise<string[]> {
  if (await choiceOf(db, 'menuEmpty')) return [];
  const [used] = await db<Record<string, boolean>[]>`select exists (select from commission_rules) or exists (select from grade_lines) or exists (select from commissions) as motivation,
    exists (select from kb_sections) as knowledge, exists (select from shifts) or exists (select from shift_drafts) as shifts`;
  return Object.keys(IDLE).filter((page) => !used[page]);
}
onChoice('menuEmpty', (tx) => emit(tx, 'push', { userIds: 'all', topic: 'sections' }));

// ——— Мои процессы ———

type Version = { id: string; published: number };
/** teams: каким командам процесс открыт. null: всем. */
type Start = { button: boolean; teams: string[] | null };
/** Как начинается опубликованная версия. Она не меняется никогда, поэтому ответ остаётся в памяти: описания процессов большие, а меню нужно на каждой странице. */
const memory = new Map<string, Start>();
async function startsOf(db: Db, list: Version[]): Promise<(p: Version) => Start | undefined> {
  const key = (p: Version) => `${p.id}:${p.published}`;
  const unknown = list.filter((p) => !memory.has(key(p)));
  if (unknown.length) {
    if (memory.size > 5000) memory.clear();
    const found = await db<(Version & Start)[]>`select process_id as id, version as published, def -> 'start' ->> 'kind' = 'button' as button, def -> 'teams' as teams from process_versions
      where (process_id, version) in (select * from unnest(${unknown.map((p) => p.id)}::uuid[], ${unknown.map((p) => p.published)}::int[]))`;
    for (const { button, teams, ...v } of found) memory.set(key(v), { button, teams });
  }
  return (p) => memory.get(key(p));
}

/** Сколько мест достаётся новым, даже если человек давно пользуется другими: не больше трёх и не больше половины. */
const freshOf = (limit: number) => Math.min(3, Math.ceil(limit / 2));
type Mine = Named & Version & { kind_id: string; fresh: boolean };
/** more: показаны не все. */
async function myProcesses(db: Db, u: SessionUser, limit: number): Promise<{ list: MenuEntry[]; more: boolean }> {
  // Новый: опубликован не мной и после моего прихода, а я его ещё не открывал. Новому сотруднику всё подряд не отмечаем.
  const all = await db<Mine[]>`select p.id, p.name, p.icon, p.kind_id, p.published,
      process_visits.user_id is null and coalesce(v.published_by <> ${u.id} and v.published_at > (select created_at from users where id = ${u.id}), false) as fresh
    from processes p left join process_visits on process_visits.process_id = p.id and process_visits.user_id = ${u.id} left join process_versions v on v.process_id = p.id and v.version = 1
    where p.archived_at is null and not p.is_block and p.published is not null
    order by coalesce(${weightNow(db)}, 0) desc, fresh desc, p.name ${byAlphabet(db)}`;
  // Права ответственного лежат отдельной ролью без номера: core/access.ts.
  const own = u.access.roles.find((r) => !r.roleId)?.processes ?? {};
  const startOf = await startsOf(db, all);
  const starts = (p: Mine) => {
    const [g, s] = [processGrant(u.access, p.id, p.kind_id), startOf(p)];
    // Как при самом запуске: чужую команду выбирает тот, у кого своей нет, её руководитель и тот, кто видит все заявки.
    return g.start && !!s?.button && (!s.teams || !u.teamId || isAdmin(u.access) || g.watch === 'all' || s.teams.some((t) => t === u.teamId || leads(u.access, t)));
  };
  const open = all.filter((p) => p.id in own || starts(p));
  const fresh = open.filter((p) => p.fresh).slice(0, freshOf(limit));
  const rest = open.filter((p) => !fresh.includes(p)).slice(0, limit - fresh.length);
  const list = open.filter((p) => fresh.includes(p) || rest.includes(p));
  return { list: list.map((p) => ({ id: p.id, name: p.name, icon: p.icon, path: `/requests?process=${p.id}`, ...(starts(p) ? { start: p.id } : {}), ...(p.fresh ? { fresh: true } : {}) })), more: open.length > list.length };
}
const allProcesses = (): MenuEntry => ({ id: 'all-processes', name: tr('Все процессы'), icon: 'workflow', path: '/processes' });

// ——— Меню человека ———

type Named = { id: string; name: string; icon: string };
const sectionsOf = (db: Db) => db<Named[]>`select id, name, icon from sections where archived_at is null order by position, name`;
/** Готовое меню. config: черновик из конструктора вместо сохранённого. */
export async function resolveMenu(db: Db, u: SessionUser, config?: MenuConfig | null): Promise<{ menu: MenuEntry[]; bar: MenuEntry[]; home: string | null; sections: Named[] }> {
  const saved = config === undefined ? await loadMenu(db) : config;
  const bar: string[] = (await loadBar(db)) ?? [...BAR_USUAL];
  const live = await sectionsOf(db);
  const sections = live.filter((s) => sectionVisible(u.access, s.id));
  const items = saved?.items ?? standard(sections);
  const has = (k: LinkKind) => LINKS(items).some((x) => x.kind === k) || bar.some((x) => x.startsWith(`${k}:`));
  const byId = <T extends { id: string }>(list: Iterable<T>) => new Map([...list].map((x) => [x.id, x]));
  const shown = (x: { hiddenFor: string[] }) => !u.roleIds.length || !u.roleIds.every((r) => x.hiddenFor.includes(r));
  const own = items.find((x) => x.kind === MINE.id && shown(x));
  const [bases, reports, calculators, processes, sources, mine, idle] = await Promise.all([
    has('base') ? db<Named[]>`select id, name, icon from bases where archived_at is null` : [],
    has('report') ? db<(Named & { config: { source: string; of: string | null } })[]>`select id, name, '' as icon, config from reports where archived_at is null` : [],
    has('calculator') ? db<Named[]>`select id, name, icon from calculators where archived_at is null` : [],
    has('process') ? db<(Named & { kind_id: string; published: number })[]>`select id, name, icon, kind_id, published from processes where archived_at is null and not is_block and published is not null` : [],
    has('report') ? listSources(db, u) : [],
    own?.kind === MINE.id ? myProcesses(db, u, own.limit ?? MINE.limit) : { list: [], more: false },
    idlePages(db),
  ]);
  const startOf = await startsOf(db, processes);
  const known = { section: byId(sections), base: byId(bases), report: byId(reports), calculator: byId(calculators), process: byId(processes) };

  const entry = (x: MenuLink): MenuEntry | null => {
    const make = (o: { name: string; icon: string }, more: Partial<MenuEntry>): MenuEntry => ({ id: x.id, name: x.name || o.name, icon: x.icon || o.icon, ...more });
    if (x.kind === 'url') return make({ name: x.name, icon: 'link' }, { external: x.url });
    if (x.kind === 'page') {
      const p = PAGES.find((y) => y.id === x.page);
      return p?.show(u.access) && (!idle.includes(p.id) || IDLE[p.id](u.access)) ? make({ name: tr(p.name), icon: p.icon }, { path: p.path }) : null;
    }
    const o = known[x.kind].get(linkTarget(x));
    if (!o) return null;
    if (x.kind === 'section') return make(o, { path: `/s/${o.id}` });
    if (x.kind === 'base') return baseGrant(u.access, o.id).view === 'none' ? null : make(o, { path: `/bases/${o.id}` });
    if (x.kind === 'calculator') return calculatorVisible(u.access, o.id) || buildsCalculators(u.access) ? make(o, { path: `/calculators/${o.id}` }) : null;
    if (x.kind === 'report') {
      const { source, of } = (o as (typeof reports)[number]).config;
      const open = (reportVisible(u.access, o.id) || can(u.access, 'reports')) && sources.some((s) => s.source === source && s.of === (of ?? null));
      return open ? make({ name: o.name, icon: 'chart-column' }, { path: `/reports/${o.id}` }) : null;
    }
    const p = o as (typeof processes)[number];
    const g = processGrant(u.access, p.id, p.kind_id);
    if (x.open === 'requests') return g.watch !== 'none' || g.start || g.edit ? make(p, { path: `/requests?process=${p.id}` }) : null;
    return g.start && startOf(p)?.button ? make(p, { start: p.id }) : null;
  };
  const menu: MenuEntry[] = [];
  for (const x of items) {
    if (!shown(x)) continue;
    if (x.kind === MINE.id) {
      if (mine.list.length) menu.push({ id: x.id, name: x.name || tr(MINE.name), icon: x.icon || MINE.icon, items: mine.list, closed: x.closed, mine: { add: can(u.access, 'processes') } });
    } else if (x.kind === 'group') {
      const list = x.items.filter(shown).flatMap((y) => entry(y) ?? []);
      if (x.flat && list.length === 1) menu.push(list[0]);
      else if (list.length) menu.push({ id: x.id, name: x.name, icon: x.icon, items: list, closed: x.closed });
    } else {
      const e = entry(x);
      if (e) menu.push(e);
    }
  }
  // «Все процессы» это та же страница, что и «Процессы»: рядом с ними нужны, только если показано не всё.
  const filled = menu.find((e) => e.mine);
  if (filled && (mine.more || !menu.some((e) => (e.items ?? [e]).some((y) => y.path === '/processes')))) filled.items!.push(allProcesses());
  // Без «Настроек» администратор не смог бы вернуть меню обратно.
  if (isAdmin(u.access) && !menu.flatMap((e) => e.items ?? [e]).some((e) => e.path === '/settings')) menu.push({ id: 'keep-settings', name: tr('Настройки'), icon: 'settings', path: '/settings' });
  const home = saved?.homes.find((h) => u.roleIds.includes(h.roleId) && known.section.has(h.sectionId))?.sectionId ?? null;
  const flat = menu.flatMap((e) => e.items ?? [e]);
  const place = (x: string): MenuEntry | null => {
    if (x === 'search') return { id: x, name: tr('Поиск'), icon: 'search' };
    if (x === 'notices') return { id: x, name: tr('Уведомления'), icon: 'bell' };
    const [kind, target] = [x.slice(0, x.indexOf(':')) as LinkKind, x.slice(x.indexOf(':') + 1)];
    const e = entry({ ...empty, id: x, kind, [kind === 'page' ? 'page' : `${kind}Id`]: target, ...(kind === 'process' ? { open: 'requests' } : {}) } as unknown as MenuLink);
    // Название и значок, которые пункту дали в меню, работают и здесь.
    const own = e && flat.find((y) => y.path === e.path && !e.start);
    return e && { ...e, name: own?.name ?? e.name, icon: own?.icon ?? e.icon };
  };
  return { menu, bar: bar.flatMap((x) => place(x) ?? []), home, sections };
}

/** Человек с одной этой ролью: чтобы показать меню её глазами. id ничей: свои привычки и отметки «новый» сюда не попадают. */
const NOBODY = '00000000-0000-0000-0000-000000000000';
async function onlyRole(db: Db, u: SessionUser, roleId: string): Promise<SessionUser> {
  const [r] = await db<{ is_admin: boolean }[]>`select is_admin from roles where id = ${roleId}`;
  if (!r) throw missing('Такой роли нет');
  const role: RoleAccess = { roleId, admin: r.is_admin, caps: [], bases: {}, kinds: {}, processes: {}, sections: {}, reports: {}, calculators: {} };
  const groups: Record<string, Record<string, unknown>> = { base: role.bases, kind: role.kinds, process: role.processes, section: role.sections, report: role.reports, calculator: role.calculators! };
  for (const g of await db`select object, object_id, rights from grants where role_id = ${roleId}`) {
    if (g.object === 'cap') role.caps.push(g.object_id);
    else if (g.object === 'inbox') role.inbox = g.rights.scope;
    else if (groups[g.object]) groups[g.object][g.object_id] = g.rights;
  }
  return { ...u, id: NOBODY, teamId: null, roleIds: [roleId], access: { userId: NOBODY, teamId: null, roles: [role] } };
}

coverRoutes([{ part: 'menu' }, 'PUT /menu/bar']);
coverRoutes([{ none: 'Личное удобство на экране: какой процесс человек открывал. На работу компании не влияет' }, 'POST /data/menu/visit']);

export default async function menu(app: FastifyInstance) {
  const { sql } = app;
  const save = async (u: SessionUser, next: { items: MenuItem[]; homes: MenuConfig['homes'] } | null): Promise<void> => {
    await sql.begin(async (tx) => {
      const before = await loadMenu(tx);
      if (next) {
        const all = next.items.flatMap((x): MenuItem[] => (x.kind === 'group' ? [x, ...x.items] : [x]));
        if (new Set(all.map((x) => x.id)).size !== all.length) throw bad('Два пункта меню получили один ключ. Обновите страницу и повторите');
        const value = { ...next, known: BUILT_IN };
        await tx`insert into settings (key, value) values (${KEY}, ${tx.json(value as never)}) on conflict (key) do update set value = excluded.value`;
      } else await tx`delete from settings where key = ${KEY}`;
      await audit(tx, { userId: u.id, action: 'change', entity: 'menu', title: tr('Боковое меню'), data: { before, after: next } });
      await emit(tx, 'push', { userIds: 'all', topic: 'sections' });
    });
  };
  const options = async (u: SessionUser): Promise<MenuState['options']> => {
    const { access } = u;
    const [sections, bases, reports, calculators, processes, sources] = [
      await sectionsOf(sql), await sql<Named[]>`select id, name, icon from bases where archived_at is null order by position, name`,
      await sql<(Named & { config: { source: string; of: string | null } })[]>`select id, name, 'chart-column' as icon, config from reports where archived_at is null order by lower(name)`,
      await sql<Named[]>`select id, name, icon from calculators where archived_at is null order by position, created_at`,
      await sql<(Named & { kind_id: string; published: number })[]>`select id, name, icon, kind_id, published from processes where archived_at is null and not is_block and published is not null order by name`, await listSources(sql, u),
    ];
    const pick = (kind: LinkKind, list: Named[], ok: (x: any) => boolean) => list.filter(ok).map(({ id: key, name, icon }) => ({ kind, id: key, name, icon }));
    const startOf = await startsOf(sql, processes);
    const starts = new Map(processes.map((p) => [p.id, !!startOf(p)?.button]));
    return [
      ...PAGES.map((p) => ({ kind: 'page' as const, id: p.id, name: tr(p.name), icon: p.icon })), ...pick('section', sections, () => true), ...pick('base', bases, (b) => baseGrant(access, b.id).view !== 'none'),
      ...pick('report', reports, (r) => (reportVisible(access, r.id) || can(access, 'reports')) && sources.some((s) => s.source === r.config.source && s.of === (r.config.of ?? null))),
      ...pick('calculator', calculators, (c) => calculatorVisible(access, c.id) || buildsCalculators(access)),
      ...pick('process', processes, (p) => { const g = processGrant(access, p.id, p.kind_id); return g.watch !== 'none' || g.start || g.edit; }).map((p) => ({ ...p, start: starts.get(p.id) })),
    ];
  };

  app.get('/menu', async (req): Promise<MenuState> => {
    const u = need(req, 'sections');
    const saved = await loadMenu(sql);
    if (saved?.homes.length) {
      // Роль удалили, а раздел убрали в архив: такая замена главной уже ничего не меняет, зато не дала бы сохранить всё меню.
      const live = new Set([...(await sectionsOf(sql)).map((s) => s.id), ...(await sql`select id from roles`).map((r) => r.id as string)]);
      saved.homes = saved.homes.filter((h) => live.has(h.roleId) && live.has(h.sectionId));
    }
    return { config: saved ?? { items: standard(await sectionsOf(sql)), known: BUILT_IN, homes: [] }, standard: !saved, bar: await loadBar(sql), idle: await idlePages(sql), options: await options(u) };
  });
  app.put('/menu', async (req) => {
    const u = need(req, 'sections');
    const b = read(configSchema, req.body);
    const live = new Set((await sectionsOf(sql)).map((s) => s.id));
    const roles = new Set((await sql`select id from roles`).map((r) => r.id as string));
    if (b.homes.some((h) => !roles.has(h.roleId) || !live.has(h.sectionId))) throw bad('Проверьте, чем заменена главная: роли или раздела больше нет');
    await save(u, b as { items: MenuItem[]; homes: MenuConfig['homes'] });
    return { ok: true };
  });
  /** Полоса внизу на телефоне. Хранится отдельно: из-за неё обычное меню не становится своим и дальше пополняется само. */
  app.put('/menu/bar', async (req) => {
    const u = need(req, 'sections');
    const { bar } = read(z.object({ bar: barSchema.nullable() }), req.body);
    if (bar) {
      const known = new Set((await options(u)).map((o) => `${o.kind}:${o.id}`));
      const before = await loadBar(sql);
      const lost = bar.find((x) => x.includes(':') && !known.has(x) && !before?.includes(x));
      if (lost) throw bad('Такого раздела нет или он вам не открыт. Выберите другой');
    }
    await sql.begin(async (tx) => {
      const before = await loadBar(tx);
      if (bar) await tx`insert into settings (key, value) values (${BAR}, ${tx.json(bar)}) on conflict (key) do update set value = excluded.value`;
      else await tx`delete from settings where key = ${BAR}`;
      await audit(tx, { userId: u.id, action: 'change', entity: 'menu', title: tr('Полоса внизу на телефоне'), data: { before, after: bar } });
      await emit(tx, 'push', { userIds: 'all', topic: 'sections' });
    });
    return { ok: true };
  });
  /** Вернуть обычное меню. */
  app.delete('/menu', async (req) => {
    await save(need(req, 'sections'), null);
    return { ok: true };
  });
  /** Только что созданное добавляют одним нажатием: в конец, но перед настройками. */
  app.post('/menu/add', async (req) => {
    const u = need(req, 'sections');
    const b = read(z.object({ kind: z.enum(['section', 'base', 'report', 'calculator', 'process']), id: z.guid() }), req.body);
    if (!(await options(u)).some((o) => o.kind === b.kind && o.id === b.id)) throw missing('Такого пункта нет или он вам не открыт');
    const saved = await loadMenu(sql);
    const items = saved?.items ?? standard(await sectionsOf(sql));
    if (LINKS(items).some((x) => x.kind === b.kind && linkTarget(x) === b.id)) return { ok: true, already: true };
    const item = { ...empty, id: `${b.kind[0]}-${b.id}`.slice(0, 40), kind: b.kind, [`${b.kind}Id`]: b.id, ...(b.kind === 'process' ? { open: 'requests' } : {}) } as unknown as MenuLink;
    const last = items.at(-1);
    const at = last?.kind === 'page' && last.page === 'settings' ? items.length - 1 : items.length;
    await save(u, { items: items.toSpliced(at, 0, item), homes: saved?.homes ?? [] });
    return { ok: true, already: false };
  });
  /** Глазами роли. Без config: сохранённое меню. */
  app.post('/data/menu', async (req): Promise<{ menu: MenuEntry[]; home: string | null }> => {
    const u = need(req, 'sections', 'roles');
    const b = read(z.object({ roleId: z.guid(), config: configSchema.optional() }), req.body);
    const { menu: list, home } = await resolveMenu(sql, await onlyRole(sql, u, b.roleId), b.config ? ({ ...b.config, known: BUILT_IN } as MenuConfig) : undefined);
    return { menu: list, home };
  });
  /** Человек открыл заявки процесса: точка «новый» гаснет, а процесс поднимается в «Моих процессах». */
  app.post('/data/menu/visit', async (req) => {
    const u = me(req);
    const { processId } = read(z.object({ processId: z.guid() }), req.body);
    const [p] = await sql<{ kind_id: string }[]>`select kind_id from processes where id = ${processId} and archived_at is null`;
    const g = p && processGrant(u.access, processId, p.kind_id);
    if (!g || !(g.start || g.edit || g.watch !== 'none')) throw missing('Такого процесса нет или он вам не открыт');
    await visitProcess(sql, u.id, processId);
    return { ok: true };
  });
}
