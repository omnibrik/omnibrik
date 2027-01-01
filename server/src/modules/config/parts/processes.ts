// Виды процессов и сами процессы.
import { z } from 'zod';
import { codeMark, codeSteps } from '@crm/shared/code';
import { HIDDEN, isObj, same, type Obj } from '@crm/shared/config/doc';
import { COLORS } from '@crm/shared/directory';
import type { FieldDef } from '@crm/shared/fields';
import { mark, tr } from '@crm/shared/i18n';
import { emptyDef, type ProcessDef } from '@crm/shared/process';
import { can, processGrant, type Cap } from '@crm/shared/rights';
import { allSteps } from '@crm/shared/tree';
import { getAction } from '../../../core/actions.ts';
import { AppError, bad, forbidden } from '../../../core/errors.ts';
import { inputError } from '../../../core/operations.ts';
import { toField } from '../../../core/rows.ts';
import type { Db } from '../../../db.ts';
import { def as defSchema } from '../../processes/schema.ts';
import { mapDef, restoreHidden, type DefWorld, type Side } from '../def-map.ts';
import { defLines, startText } from '../def-text.ts';
import { byDependency, collection, describeProps, diffItems, items, keepKey } from '../describe.ts';
import type { Names } from '../names.ts';
import { explain, PROCESS_ABOUT } from '../schema.ts';
import { getPart, registerConfigPart, type ApplyContext, type ReadContext } from '../registry.ts';

const kind = z.object({
  name: z.string().trim().min(1).max(120).describe('Название'),
  icon: z.string().max(40).default('workflow').describe('Значок. Имя из набора lucide'),
  color: z.enum(COLORS).default('slate').describe('Цвет'),
  about: z.string().trim().max(2000).default('').describe('Описание'),
});
registerConfigPart(
  collection<z.infer<typeof kind>>({
    tables: ['process_kinds'], key: 'kinds', title: mark('Виды процессов'), one: mark('Вид процессов'), cap: 'processes', watch: ['/kinds'], keyTable: 'process_kinds',
    about: mark('Процессы собраны по видам: «Продажи», «Кадры». Права обычно выдают сразу на вид.'),
    item: kind,
    objects: async (db) => (await db`select id, key, name, archived_at from process_kinds order by position, name`).map((k) => ({ id: k.id, key: k.key, name: k.name, archived: !!k.archived_at })),
    read: async ({ db }) => new Map((await db`select id, name, icon, color, about from process_kinds where archived_at is null`).map((k) => [k.id, { name: k.name, icon: k.icon, color: k.color, about: k.about }])),
    create: async (ctx, k) => (await ctx.call('POST', '/kinds', k)).id,
    update: (ctx, id, k) => ctx.call('PATCH', `/kinds/${id}`, k),
    archive: (ctx, id) => ctx.call('PATCH', `/kinds/${id}`, { archived: true }),
    restore: async (ctx, id) => {
      await ctx.call('PATCH', `/kinds/${id}`, { archived: false });
    },
    added: (k) => (k.about ? [k.about] : []),
  }),
);

// ——— Описание процесса ———

/** Проверка формы описания знает только id. На время проверки адрес превращается в похожую на id строку и обратно. */
const ADDRESS = /^([a-zA-Z]+)\.([a-z][a-z0-9_]*)$/;
const PACKED = /^([a-zA-Z]+)--([a-z][a-z0-9_]*)$/;
const swap = (v: unknown, fn: (s: string) => string): unknown =>
  typeof v === 'string' ? fn(v) : Array.isArray(v) ? v.map((x) => swap(x, fn)) : isObj(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, swap(x, fn)])) : v;
const pack = (v: unknown) => swap(v, (s) => (s === HIDDEN ? 'hidden--value' : s.replace(ADDRESS, '$1--$2')));
const unpack = (v: unknown) => swap(v, (s) => (s === 'hidden--value' ? HIDDEN : s.replace(PACKED, '$1.$2')));

const description = z.unknown().transform((v, ctx): ProcessDef => {
  const r = defSchema.safeParse(pack(v ?? emptyDef()), { error: inputError });
  if (r.success) return unpack(r.data) as ProcessDef;
  for (const i of r.error.issues.slice(0, 10)) ctx.addIssue({ code: 'custom', path: i.path, message: i.message });
  return z.NEVER;
});

const process = z.object({
  name: z.string().trim().min(1).max(120).describe('Название'),
  about: z.string().trim().max(2000).default('').describe('Описание'),
  icon: z.string().max(40).default('workflow').describe('Значок. Имя из набора lucide'),
  kind: z.string().describe('Вид. Адрес, например kinds.sales'),
  block: z.boolean().default(false).describe('Свой блок. Готовый кусок, который виден в списке шагов; после создания не меняется'),
  published: z.boolean().default(false).describe('Работает. true: описание ниже опубликовано; при применении процесс публикуется только с отдельного разрешения'),
  def: description.describe('Порядок работы. Запуск, форма и дерево шагов. Заменяется целиком. Вместо id пишутся адреса (roles.lead, bases.orders) и ключи полей баз, суммы в основных единицах'),
});
type ProcessDoc = z.infer<typeof process>;

/** Поля баз и счета той стороны, с которой переводим. */
export async function defWorld(db: Db, names: Names, side: Side, id: (ref: string) => string | null): Promise<DefWorld> {
  const fields = await db`select * from fields where archived_at is null order by position, created_at`;
  const accounts = new Map((await db<{ id: string; currency: string }[]>`select id, currency from accounts`).map((a) => [a.id, a.currency]));
  // На базу из корзины документ не ссылается: на её месте HIDDEN, и поля такой базы остаются как написаны. Незаполненное место назовёт проверка процесса.
  const baseId = (value: string) => (side === 'doc' || value === HIDDEN ? value : (id(value) ?? value));
  const key = (base: string, f: string) => names.key(`bases/${base}/fields`, f) ?? f;
  const cache = new Map<string, FieldDef[]>();
  return {
    side,
    object: (part, value) => (side === 'doc' ? id2ref(names, part, value) : id(value)),
    base(value) {
      const base = baseId(value);
      if (!cache.has(base)) {
        cache.set(base, fields.filter((f) => f.base_id === base).map(toField).map((f) => (side === 'doc' ? f : {
          ...f, id: key(base, f.id), ...(f.linkBaseId ? { linkBaseId: id2ref(names, 'bases', f.linkBaseId) ?? undefined } : {}), ...(f.currencyField ? { currencyField: key(base, f.currencyField) } : {}),
        })));
      }
      return cache.get(base);
    },
    field: (base, f) => (side === 'doc' ? key(base, f) : (names.byKey(`bases/${baseId(base)}/fields`, f)?.id ?? f)),
    action: getAction,
    accountCurrency: (value) => accounts.get(side === 'doc' || value === HIDDEN ? value : (id(value) ?? '')),
  };
}
const id2ref = (names: Names, part: string, id: string): string | null => {
  const known = names.key(part, id);
  return known && !names.byKey(part, known)?.archived ? `${part}.${known}` : null;
};

const codeOf = (def: ProcessDef | null | undefined) => new Map(codeSteps(def).map((s) => [s.id, codeMark(s)]));

async function apply(ctx: ApplyContext<Record<string, ProcessDoc>>): Promise<void> {
  const list = ctx.changed.filter((k) => ctx.after[k] && !same(withoutState(ctx.before[k]), withoutState(ctx.after[k])));
  for (const key of list) {
    const p = ctx.after[key];
    const known = ctx.names.byKey('processes', key);
    if (known?.archived) {
      await ctx.call('POST', `/processes/${known.id}/restore`, { kindId: ctx.id(p.kind) });
      await ctx.names.add('processes', key, known.id, p.name);
    }
    if (known) {
      const old = ctx.before[key];
      if (old && old.block !== p.block) throw bad(tr('Процесс «{name}»: сделать процесс блоком или наоборот нельзя, создайте новый', { name: p.name }));
      await ctx.call('PATCH', `/processes/${known.id}`, { name: p.name, about: p.about, icon: p.icon, kindId: ctx.id(p.kind) });
      continue;
    }
    const { id } = await ctx.call('POST', '/processes', { kindId: ctx.id(p.kind), name: p.name, about: p.about, icon: p.icon, isBlock: p.block });
    await ctx.names.add('processes', key, id, p.name);
    await keepKey(ctx.tx, 'processes', key, id);
  }
  // Описания пишутся, когда созданы все процессы: они могут запускать друг друга.
  const world = await defWorld(ctx.tx, ctx.names, 'system', ctx.id);
  for (const key of list) {
    const p = ctx.after[key];
    if (same(ctx.before[key]?.def, p.def)) continue;
    const id = ctx.id(`processes.${key}`);
    const [row] = await ctx.tx<{ draft: ProcessDef; draft_rev: number }[]>`select draft, draft_rev from processes where id = ${id}`;
    const { def, lost } = restoreHidden(mapDef(p.def, world), row.draft);
    if (lost) ctx.warn('note', tr('Процесс «{name}»: {lost} {lost|место нужно|места нужно|мест нужно} заполнить заново. Сотрудники, строки баз и ключи доступа в документ не входят', { name: p.name, lost }), `processes.${key}`);
    const [was, now] = [codeOf(row.draft), codeOf(def)];
    if ([...now].some(([step, text]) => was.get(step) !== text)) {
      // Раздел процессов может быть открыт и без права на код.
      if (!can((await ctx.user()).access, 'code' as Cap)) throw forbidden(tr('Процесс «{name}»: чтобы добавить или изменить код, нужно право «Добавлять код в процессы»', { name: p.name }));
      ctx.warn('code', tr('Процесс «{name}»: в нём есть новый или изменённый код. Он работает в изолированной среде, но прочитайте его перед публикацией', { name: p.name }), `processes.${key}`);
    }
    await ctx.call('PUT', `/processes/${id}/draft`, { rev: row.draft_rev, def });
  }
}
const withoutState = (p: ProcessDoc | undefined) => p && { ...p, published: true };

/** Публикация в самом конце: права автора на новые базы уже выданы. */
async function finish(ctx: ApplyContext<Record<string, ProcessDoc>>): Promise<void> {
  const waiting = ctx.changed.filter((k) => ctx.after[k]?.published);
  const needs = Object.fromEntries(waiting.map((k) => [k, Object.fromEntries(allSteps(ctx.after[k].def.steps).flatMap((s) => (s.kind === 'subprocess' && s.processId ? [[s.id, s.processId]] : [])))]));
  for (const key of byDependency('processes', needs, waiting)) {
    const p = ctx.after[key];
    const path = `processes.${key}`;
    const id = ctx.id(path);
    const [row] = await ctx.tx<{ draft_rev: number; works: boolean }[]>`select p.draft_rev, v.def is not null and v.def = p.draft and v.name = p.name as works
      from processes p left join process_versions v on v.process_id = p.id and v.version = p.published where p.id = ${id}`;
    if (row.works) continue;
    if (!ctx.publish(path)) {
      ctx.warn('note', tr('Процесс «{name}» останется черновиком, пока его не опубликуют', { name: p.name }), path);
      continue;
    }
    try {
      await ctx.call('POST', `/processes/${id}/publish`, { rev: row.draft_rev });
      ctx.warn('publish', tr('Процесс «{name}» сразу начнёт работать. Запуск: {start}', { name: p.name, start: startText(p.def.start, ctx.name) }), path);
    } catch (e) {
      if (!(e instanceof AppError)) throw e;
      const why = Object.values(e.fields ?? {}).join('; ').replaceAll('\n', '; ');
      ctx.warn('note', tr('Процесс «{name}» останется черновиком. {why}', { name: p.name, why: why || e.message }), path);
    }
  }
}

registerConfigPart<Record<string, ProcessDoc>>({
  tables: ['processes', 'process_versions'], key: 'processes', title: mark('Процессы'), cap: 'processes', needs: ['kinds', 'bases', 'roles', 'teams', 'categories', 'accounts', 'rateSets', 'calculators', 'grades', 'connections', 'ai', 'mailboxes', 'articles', 'papers', 'telegramGroups'], watch: ['/processes', '/motivation/process'], whole: ['def'], removable: ['*'],
  about: mark('Процессы и свои блоки. Применение меняет черновик, публикация разрешается отдельно. Люди, строки баз и ключи доступа внутри шагов заменены на •••: при применении на это место вернётся то, что уже есть в системе.'),
  schema: items(process) as unknown as z.ZodType<Record<string, ProcessDoc>>,
  objects: async (db) => (await db`select id, key, name, archived_at from processes order by created_at, name`).map((p) => ({ id: p.id, key: p.key, name: p.name, archived: !!p.archived_at })),
  async read(ctx: ReadContext) {
    const list = await ctx.db`select p.id, p.kind_id, p.name, p.about, p.icon, p.is_block, p.draft, v.def is not null and v.def = p.draft and v.name = p.name as works
      from processes p left join process_versions v on v.process_id = p.id and v.version = p.published where p.archived_at is null order by p.created_at, p.name`;
    const world = await defWorld(ctx.db, ctx.names, 'doc', (id) => id);
    return Object.fromEntries(list.map((p) => [ctx.names.key('processes', p.id)!, {
      name: p.name, about: p.about, icon: p.icon, kind: ctx.ref('kinds', p.kind_id) ?? '', block: p.is_block, published: p.works, def: mapDef(p.draft, world),
    }]));
  },
  /** Чужой процесс в документ не попадает: в его шагах могут быть адреса и настройки, которых человеку не показывают. */
  async visible(ctx, user) {
    const list = await ctx.db<{ id: string; kind_id: string; created_by: string | null }[]>`select id, kind_id, created_by from processes where archived_at is null`;
    return list.filter((p) => processGrant(user.access, p.id, p.kind_id).edit || p.created_by === user.id).map((p) => ctx.names.key('processes', p.id)!);
  },
  diff: ({ before, after, name, publish }) => diffItems<ProcessDoc & Obj>('processes', before, after, (p) => (p.block ? tr('Блок «{name}»', { name: p.name }) : tr('Процесс «{name}»', { name: p.name })),
    (p) => [tr('Вид: {kind}', { kind: name(p.kind) }), tr('Запуск: {start}', { start: startText(p.def.start, name) }), tr('В нём {n} {n|шаг|шага|шагов}', { n: allSteps(p.def.steps).length })],
    (a, b, key) => [
      ...describeProps(process.shape, a, b, name, ['def', 'published']), ...defLines(a.def, b.def, name),
      // Снять публикацию нельзя, поэтому обратного изменения здесь нет.
      ...(b.published && !a.published && same(a.def, b.def) && publish(`processes.${key}`) ? [tr('Публикуется черновик')] : []),
    ]),
  irreversible: (a, b) => (b?.published && a && !a.published && same(a.def, b.def) ? tr('Процесс «{name}»: снять публикацию нельзя. Если он не нужен, уберите его в архив', { name: b.name }) : null),
  apply, finish,
  async remove(ctx, [key]) {
    const id = ctx.id(`processes.${key}`);
    const [{ n }] = await ctx.tx<{ n: number }[]>`select count(*) as n from requests where process_id = ${id} and status in ('active', 'error')`;
    if (n) ctx.warn('note', tr('Процесс «{name}» уйдёт в архив. Начатых заявок: {n}, они закончатся как обычно', { name: ctx.before[key].name, n }), `processes.${key}`);
    await ctx.call('POST', `/processes/${id}/archive`);
  },
});

explain(process.shape.def, defSchema, PROCESS_ABOUT);

/** Для подсказки в интерфейсе: сколько процессов документ хочет опубликовать. */
export const wantsPublish = (parts: Record<string, unknown>): boolean =>
  !!getPart('processes') && isObj(parts.processes) && Object.values(parts.processes).some((p) => isObj(p) && p.published === true);
