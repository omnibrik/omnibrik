// Отчёты, разделы и меню в документе настройки. Вместо id в нём адреса и ключи полей, людей в нём нет.
import { z } from 'zod';
import { HIDDEN, same } from '@crm/shared/config/doc';
import { isDyn, isGroup, type Filter, type Json } from '@crm/shared/fields';
import { mark, tr } from '@crm/shared/i18n';
import { MINE, type MenuConfig, type MenuItem, type MenuLink } from '@crm/shared/menu';
import type { ReportConfig, Schedule, SourceField } from '@crm/shared/report';
import { BLOCKS_MAX, blocksOf, type Block } from '@crm/shared/section';
import { startBaseId } from '@crm/shared/tree';
import type { SessionUser } from '../../core/access.ts';
import type { Db } from '../../db.ts';
import { typed, type Side } from '../config/def-map.ts';
import { collection, named } from '../config/describe.ts';
import type { Names } from '../config/names.ts';
import { registerConfigPart, type ApplyContext, type ReadContext } from '../config/registry.ts';
import { blockSchema } from './blocks.ts';
import { barSchema, homesSchema, itemsSchema, loadBar, loadMenu, usualMenu } from './menu.ts';
import { configSchema, scheduleSchema } from './schema.ts';
import { getSource, workingDef } from './sources.ts';

/** Поля источника читаются целиком, без чьих-то прав: документ составляет сама система. */
const SYSTEM: SessionUser = { id: '00000000-0000-0000-0000-000000000000', login: '', name: '', teamId: null, roleIds: [], mustChangePassword: false, lang: null, access: { userId: '', teamId: null, roles: [{ roleId: '', admin: true, caps: [], bases: {}, kinds: {}, processes: {}, sections: {}, reports: {} }] } };

interface World {
  db: Db;
  names: Names;
  side: Side;
  /** id ↔ адрес. null: такого объекта нет. */
  object: (part: string, value: string) => string | null;
}
const toDoc = (ctx: ReadContext): World => ({ db: ctx.db, names: ctx.names, side: 'doc', object: ctx.ref });
const toSystem = (ctx: ApplyContext<any>): World => ({ db: ctx.tx, names: ctx.names, side: 'system', object: (_, ref) => ctx.id(ref) });
const OF: Record<string, string> = { base: 'bases', requests: 'processes' };

/** Как поля источника зовутся на другой стороне. of: id в этой системе. */
async function fieldsOf(w: World, source: string, of: string | null): Promise<{ turn: (id: string) => string; field: (id: string) => SourceField | undefined }> {
  const base = source === 'base' ? of : source === 'requests' && of ? await workingDef(w.db, of).then((p) => p && startBaseId(p.def)) : null;
  const prefix = source === 'base' ? '' : 'row.';
  const swap = (id: string, fn: (own: string) => string | undefined | null) => (base && id.startsWith(prefix) && !id.startsWith('@') ? prefix + (fn(id.slice(prefix.length)) ?? id.slice(prefix.length)) : id);
  const scope = `bases/${base}/fields`;
  const toId = (id: string) => swap(id, (own) => w.names.byKey(scope, own)?.id);
  // Источника может не быть вовсе: его давал удалённый модуль. Из-за одного отчёта не должна пропасть вся выгрузка.
  const list = await (async () => (await getSource(source).open(w.db, SYSTEM, of)).info.fields)().catch(() => [] as SourceField[]);
  return { turn: w.side === 'doc' ? (id) => swap(id, (own) => w.names.key(scope, own)) : toId, field: (id) => { const own = w.side === 'doc' ? id : toId(id); return list.find((x) => x.id === own); } };
}
type Fields = Awaited<ReturnType<typeof fieldsOf>>;
function mapFilter(f: Filter, w: World, x: Fields): Filter {
  return {
    ...f,
    items: f.items.map((c) => {
      if (isGroup(c)) return mapFilter(c, w, x);
      const field = x.field(c.field);
      const value = c.value === undefined || isDyn(c.value) || !field ? c.value : field.id === 'step' && !field.pick ? mapStep(c.value as Json, w) : typed(field, c.value as Json, w.side, w.object);
      return { ...c, field: x.turn(c.field), ...(value === undefined ? {} : { value }) };
    }),
  };
}
/** Шаг в отчёте по задачам записан как «процесс:шаг». */
const mapStep = (v: Json, w: World): Json => (Array.isArray(v) ? v.map((s) => mapStep(s, w)) : typeof v === 'string' && v.includes(':') ? `${w.object('processes', v.split(':')[0]) ?? HIDDEN}:${v.split(':')[1]}` : v);

/** null: базы или процесса, по которым построен отчёт, больше нет. */
async function mapReport(c: ReportConfig, w: World): Promise<ReportConfig | null> {
  const other = c.of && OF[c.source] ? w.object(OF[c.source], c.of) : c.of;
  if (c.of && !other) return null;
  const x = await fieldsOf(w, c.source, w.side === 'doc' ? c.of : other);
  const turn = (id: string | null) => (id === null ? null : x.turn(id));
  return {
    ...c, of: other, filter: mapFilter(c.filter, w, x), period: { ...c.period, field: turn(c.period.field) }, groups: c.groups.map((g) => ({ ...g, field: x.turn(g.field) })),
    measures: c.measures.map((m) => ({ ...m, field: turn(m.field), ...(m.filter ? { filter: mapFilter(m.filter, w, x) } : {}) })), rateSetId: c.rateSetId && w.object('rateSets', c.rateSetId),
    funnel: c.funnel && { ...c.funnel, field: x.turn(c.funnel.field) },
    // Личные цели остаются в системе: людей в документе нет.
    goal: c.goal && { ...c.goal, plan: c.goal.plan.flatMap((p) => { const key = p.key === '*' ? '*' : w.object('teams', p.key); return key ? [{ ...p, key }] : []; }) },
  };
}
const LINKS: Record<string, string> = { baseId: 'bases', processId: 'processes', reportId: 'reports', calculatorId: 'calculators' };
async function mapBlock(b: Block, w: World): Promise<Block> {
  const out = { ...b } as Record<string, unknown>;
  for (const [prop, part] of Object.entries(LINKS)) if (typeof out[prop] === 'string') out[prop] = w.object(part, out[prop] as string);
  if (Array.isArray(out.processIds)) out.processIds = (out.processIds as string[]).flatMap((id) => w.object('processes', id) ?? []);
  if ((b.kind === 'base' || b.kind === 'form') && b.baseId) {
    const x = await fieldsOf(w, 'base', (w.side === 'doc' ? b.baseId : out.baseId) as string | null);
    if (b.kind === 'form') out.fields = b.fields.map(x.turn);
    else Object.assign(out, { filter: mapFilter(b.filter, w, x), field: b.field && x.turn(b.field), columns: b.columns.map(x.turn) });
  }
  if (b.kind === 'report') out.config = b.config && (await mapReport(b.config, w));
  return out as unknown as Block;
}

// ——— Возврат скрытого: условий по людям ———

/** Условие по сотруднику остаётся прежним, а в новой системе пропадает: там этих людей нет. */
export function keepPeople(next: Filter, old: Filter | null | undefined, lost: () => void): Filter {
  return {
    ...next,
    items: next.items.flatMap((x): Filter['items'] => {
      const was = old?.items.find((y) => (isGroup(x) ? isGroup(y) : !isGroup(y) && y.id === x.id && y.field === x.field));
      if (isGroup(x)) return [keepPeople(x, was as Filter | undefined, lost)];
      if (!JSON.stringify(x.value ?? null).includes(HIDDEN)) return [x];
      if (was && !isGroup(was)) return [{ ...x, value: was.value }];
      lost();
      return [];
    }),
  };
}
function restore(next: ReportConfig, old: ReportConfig | null | undefined, lost: () => void): ReportConfig {
  const near = old?.source === next.source && old.of === next.of ? old : null;
  return {
    ...next, filter: keepPeople(next.filter, near?.filter, lost), measures: next.measures.map((m) => (m.filter ? { ...m, filter: keepPeople(m.filter, near?.measures.find((x) => x.id === m.id)?.filter, lost) } : m)),
    goal: next.goal && { ...next.goal, plan: [...next.goal.plan, ...(near?.goal?.plan.filter((p) => p.key !== '*' && !next.goal!.plan.some((x) => x.key === p.key)) ?? [])] },
  };
}

// ——— Отчёты ———

const report = z.object({
  name: z.string().trim().min(1).max(120).describe('Название'), about: z.string().trim().max(2000).default('').describe('Описание'),
  config: configSchema.describe('Что считать и как показать. Вместо id базы и процесса адреса, вместо id полей их ключи; поля заявки пишутся data.<ключ>, поля строки запуска row.<ключ>'),
  schedule: scheduleSchema.nullable().default(null).describe('Рассылка. null: не присылать'),
});
type ReportDoc = z.infer<typeof report>;
const personal = (name: string) => tr('«{name}»: условие по сотруднику пропадёт, люди в документ не входят', { name });

registerConfigPart(
  collection<ReportDoc>({
    tables: ['reports'], key: 'reports', title: mark('Отчёты'), one: mark('Отчёт'), cap: 'reports', watch: ['/reports'], needs: ['teams', 'rateSets', 'categories', 'accounts', 'projects', 'companies', 'bases', 'kinds', 'processes', 'roles'],
    about: mark('Числа, таблицы, графики, воронки, сравнение людей и команд с целями. Каждый видит в отчёте только открытые ему данные. Кому открыт сам отчёт, описывает раздел rights.'),
    item: report,
    objects: async (db) => (await db`select id, name, archived_at from reports order by created_at, id`).map((r) => ({ id: r.id, name: r.name, archived: !!r.archived_at })),
    async read(ctx) {
      const out = new Map<string, ReportDoc>();
      for (const r of await ctx.db<{ id: string; name: string; about: string; config: ReportConfig; schedule: Schedule | null }[]>`select id, name, about, config, schedule from reports where archived_at is null`) {
        const config = await mapReport(r.config, toDoc(ctx));
        const roleIds = r.schedule?.roleIds.flatMap((id) => ctx.ref('roles', id) ?? []) ?? [];
        if (config) out.set(r.id, { name: r.name, about: r.about, config: config as ReportDoc['config'], schedule: r.schedule && roleIds.length ? { ...r.schedule, roleIds } : null });
      }
      return out;
    },
    async create(ctx, r) {
      const config = restore((await mapReport(r.config as ReportConfig, toSystem(ctx)))!, null, () => ctx.warn('note', tr('Отчёт {text}', { text: personal(r.name) })));
      const { id } = await ctx.call('POST', '/reports', { name: r.name, about: r.about, config });
      if (r.schedule) await setSchedule(ctx, id, r.schedule);
      return id;
    },
    async update(ctx, id, r, key) {
      const old = ctx.before[key];
      if (!old || !same([old.name, old.about, old.config], [r.name, r.about, r.config])) {
        const [now] = await ctx.tx<{ config: ReportConfig }[]>`select config from reports where id = ${id}`;
        const config = restore((await mapReport(r.config as ReportConfig, toSystem(ctx)))!, now?.config, () => ctx.warn('note', tr('Отчёт {text}', { text: personal(r.name) }), `reports.${key}`));
        await ctx.call('PATCH', `/reports/${id}`, { name: r.name, about: r.about, config });
      }
      if (!old || !same(old.schedule, r.schedule)) await setSchedule(ctx, id, r.schedule);
    },
    archive: async (ctx, id) => void (await ctx.call('DELETE', `/reports/${id}`)),
    restore: async (ctx, id) => void (await ctx.call('POST', `/reports/${id}/restore`)),
    added: (r) => (r.about ? [r.about] : []),
  }),
);
const setSchedule = (ctx: ApplyContext<any>, id: string, s: ReportDoc['schedule']) => ctx.call('PUT', `/reports/${id}/schedule`, { schedule: s && { ...s, roleIds: s.roleIds.map((r) => ctx.id(r)) } });

// ——— Разделы ———

const section = z.object({
  name: z.string().trim().min(1).max(60).describe('Название'), icon: z.string().max(40).default('layout-dashboard').describe('Значок. Имя из набора lucide'),
  blocks: z.array(z.lazy(blockSchema)).max(BLOCKS_MAX).default([]).describe('Блоки страницы. По порядку, сетка в три колонки; список заменяется целиком. Вместо id пишутся адреса: bases.orders, reports.voronka'),
});
type SectionDoc = z.infer<typeof section>;
registerConfigPart(
  collection<SectionDoc>({
    tables: ['sections'], key: 'sections', title: mark('Разделы меню'), one: mark('Раздел'), cap: 'sections', watch: ['/sections'], whole: ['blocks'], needs: ['reports', 'calculators', 'bases', 'processes'],
    about: mark('Свои страницы из блоков: таблицы баз, числа, графики, цели, задачи, формы, кнопки запуска. Блок без прав на его данные человек не видит. Кому раздел открыт, описывает раздел rights.'),
    item: section,
    objects: async (db) => (await db`select id, name, archived_at from sections order by position, name`).map((s) => ({ id: s.id, name: s.name, archived: !!s.archived_at })),
    async read(ctx) {
      const out = new Map<string, SectionDoc>();
      for (const s of await ctx.db`select id, name, icon, layout from sections where archived_at is null`) {
        const blocks: Block[] = [];
        for (const b of blocksOf(s.layout)) blocks.push(await mapBlock(b, toDoc(ctx)));
        out.set(s.id, { name: s.name, icon: s.icon, blocks });
      }
      return out;
    },
    create: async (ctx, s) => (await ctx.call('POST', '/sections', { name: s.name, icon: s.icon, blocks: early(await systemBlocks(ctx, s, [])) })).id,
    async update(ctx, id, s, key) {
      const [now] = await ctx.tx`select layout from sections where id = ${id}`;
      await ctx.call('PATCH', `/sections/${id}`, { name: s.name, icon: s.icon, blocks: early(await systemBlocks(ctx, s, blocksOf(now?.layout), key)) });
    },
    // Вид календаря зависит от правил брони, а свободное место от запуска процесса: то и другое появляется после разделов.
    async finish(ctx) {
      for (const key of ctx.changed) {
        const s = ctx.after[key];
        if (!s?.blocks.some((b) => b.kind === 'base' && (b.calendar || b.processId))) continue;
        const id = ctx.id(`sections.${key}`);
        const [now] = await ctx.tx`select layout from sections where id = ${id}`;
        const was = blocksOf(now?.layout);
        const full = new Map((await Promise.all(s.blocks.map((b) => mapBlock(b, toSystem(ctx))))).map((b) => [b.id, b]));
        const blocks = was.map((b) => {
          const x = full.get(b.id);
          return b.kind === 'base' && x?.kind === 'base' ? { ...b, ...(x.calendar ? { calendar: x.calendar } : {}), ...(x.processId ? { processId: x.processId } : {}) } : b;
        });
        try {
          await ctx.call('PATCH', `/sections/${id}`, { blocks });
        } catch (e) {
          throw named(e, tr('{one} «{name}»', { one: tr('Раздел'), name: s.name }), s.name);
        }
      }
    },
    archive: async (ctx, id) => void (await ctx.call('DELETE', `/sections/${id}`)),
    restore: async (ctx, id) => void (await ctx.call('POST', `/sections/${id}/restore`)),
    order: async (ctx, ids) => void (await ctx.call('PUT', '/sections/order', { ids })),
  }),
);
const early = (blocks: Block[]): Block[] => blocks.map((b) => {
  if (b.kind !== 'base' || !(b.calendar || b.processId)) return b;
  const { calendar: _, processId: __, ...rest } = b;
  return rest;
});
async function systemBlocks(ctx: ApplyContext<Record<string, SectionDoc>>, s: SectionDoc, old: Block[], key?: string): Promise<Block[]> {
  const lost = () => ctx.warn('note', tr('Раздел {text}', { text: personal(s.name) }), ...(key ? [`sections.${key}`] : []));
  const out: Block[] = [];
  for (const doc of s.blocks) {
    const b = await mapBlock(doc, toSystem(ctx));
    const was = old.find((x) => x.id === b.id);
    if (b.kind === 'base') out.push({ ...b, filter: keepPeople(b.filter, was?.kind === 'base' && was.baseId === b.baseId ? was.filter : null, lost) });
    else if (b.kind === 'report' && b.config) out.push({ ...b, config: restore(b.config, was?.kind === 'report' ? was.config : null, lost) });
    else out.push(b);
  }
  return out;
}

// ——— Меню ———

const menu = z.object({
  standard: z.boolean().default(true).describe('Обычное меню. true: встроенный порядок, свои разделы попадают в него сами; false: порядок из items'),
  items: itemsSchema.default([]).describe('Пункты меню. По порядку: встроенные разделы page, свои разделы section, базы, отчёты, калькуляторы, процессы, ссылки url, группы group и группа my_processes, которая сама заполняется процессами человека. Меню только показывает и прячет, права выдаёт раздел rights'),
  homes: homesSchema.default([]).describe('Замена главной. Раздел, который роль видит вместо главной; действует первая подходящая строка'),
  bar: barSchema.nullable().default(null).describe('Полоса внизу на телефоне, до четырёх пунктов по порядку, пятым всегда стоит «Меню». search: поиск, notices: уведомления, остальное в виде «вид:раздел»: page:tasks, section:sections.orders, base:bases.clients. null: обычная, то есть page:home, page:tasks, search, notices'),
});
type MenuDoc = z.infer<typeof menu>;
const LINK_PART: Record<string, [string, string]> = { section: ['sectionId', 'sections'], base: ['baseId', 'bases'], report: ['reportId', 'reports'], calculator: ['calculatorId', 'calculators'], process: ['processId', 'processes'] };
function mapItems(items: MenuItem[], object: World['object']): MenuItem[] {
  const one = <T extends MenuItem>(x: T): T | null => {
    const hiddenFor = x.hiddenFor.flatMap((r) => object('roles', r) ?? []);
    const link = LINK_PART[x.kind];
    if (!link) return { ...x, hiddenFor };
    const target = object(link[1], (x as unknown as Record<string, string>)[link[0]]);
    return target ? { ...x, hiddenFor, [link[0]]: target } : null;
  };
  return items.flatMap((x) => {
    const top = one(x);
    if (!top) return [];
    return [top.kind === 'group' ? { ...top, items: top.items.flatMap((y: MenuLink) => one(y) ?? []) } : top];
  });
}
/** «section:<id>» и обратно: внутри документа вместо id стоит ключ. */
const mapBar = (list: string[] | null, object: World['object']): string[] | null => list && list.flatMap((x) => {
  const at = x.indexOf(':');
  const part = at > 0 && LINK_PART[x.slice(0, at)]?.[1];
  const target = part && object(part, x.slice(at + 1));
  return part ? (target ? [`${x.slice(0, at)}:${target}`] : []) : [x];
});
const mapHomes = (list: MenuConfig['homes'], object: World['object']): MenuConfig['homes'] => list.flatMap((h) => { const [roleId, sectionId] = [object('roles', h.roleId), object('sections', h.sectionId)]; return roleId && sectionId ? [{ roleId, sectionId }] : []; });

registerConfigPart<MenuDoc>({
  tables: ['settings'], key: 'menu', title: mark('Боковое меню'), single: true, cap: 'sections', watch: ['/menu'], needs: ['sections', 'reports', 'bases', 'calculators', 'processes', 'roles'],
  about: mark('Порядок и группы бокового меню, что от каких ролей спрятано и чем заменена главная.'),
  schema: menu as unknown as z.ZodType<MenuDoc>,
  async read(ctx) {
    const saved = await loadMenu(ctx.db);
    const bar = mapBar(await loadBar(ctx.db), ctx.ref);
    return (saved ? { standard: false, items: mapItems(saved.items, ctx.ref), homes: mapHomes(saved.homes, ctx.ref), bar } : { standard: true, items: [], homes: [], bar }) as MenuDoc;
  },
  diff({ before, after }) {
    if (same(before, after)) return [];
    if (same({ ...before, bar: null }, { ...after, bar: null })) return [{ part: 'menu', path: 'menu', kind: 'change', title: tr('Боковое меню'), lines: [tr('Меняется полоса внизу на телефоне')] }];
    const names = (m: MenuDoc) => (m.items as MenuItem[]).flatMap((x) => (x.kind === 'group' ? [`${x.name}: ${x.items.length}`] : [x.name || (x.kind === MINE.id ? tr(MINE.name) : x.kind)]));
    const lines = after.standard ? (before.standard ? [] : [tr('Вернётся обычное меню')]) : [before.standard ? tr('Вместо обычного меню появится своё') : tr('Меняются пункты или их порядок'), names(after).join(', ')];
    if (!same(before.homes, after.homes)) lines.push(tr('Меняется, чем заменена главная'));
    if (!same(before.bar, after.bar)) lines.push(tr('Меняется полоса внизу на телефоне'));
    return [{ part: 'menu', path: 'menu', kind: 'change', title: tr('Боковое меню'), lines: lines.filter(Boolean) }];
  },
  async apply(ctx) {
    const { standard, items, homes, bar } = ctx.after;
    if (!same(ctx.before.bar, bar)) await ctx.call('PUT', '/menu/bar', { bar: mapBar(bar, (_, ref) => ctx.id(ref)) });
    // Главную меняют и при обычном порядке: тогда его пункты записываются вместе с ней, иначе замена молча пропала бы.
    if (standard && !homes.length) await ctx.call('DELETE', '/menu');
    else await ctx.call('PUT', '/menu', { items: standard ? await usualMenu(ctx.tx) : mapItems(items as MenuItem[], (_, ref) => ctx.id(ref)), homes: mapHomes(homes, (_, ref) => ctx.id(ref)) });
  },
});
