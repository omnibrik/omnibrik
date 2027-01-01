// Сравнение человеческим языком и заготовка для обычных разделов: «набор объектов, у каждого название и несколько свойств».
import { z } from 'zod';
import { isObj, refsIn, same, type Change, type Obj } from '@crm/shared/config/doc';
import { tr } from '@crm/shared/i18n';
import type { Cap } from '@crm/shared/rights';
import { AppError } from '../../core/errors.ts';
import type { Db } from '../../db.ts';
import { KEY, type ConfigObject } from './names.ts';
import type { ApplyContext, ConfigPart, ReadContext } from './registry.ts';

/** «Название. Видно в меню» → «название». */
export function labelOf(schema: z.ZodType | undefined, fallback: string): string {
  const text = tr(schema?.description ?? fallback).split(/[.:(]/)[0].trim();
  return /^([А-ЯЁ][а-яё]|[A-Z][a-z ])/.test(text) ? text[0].toLowerCase() + text.slice(1) : text;
}

export function show(value: unknown, name: (ref: string) => string): string {
  if (value === null || value === undefined || value === '') return tr('не задано');
  if (typeof value === 'boolean') return value ? tr('да') : tr('нет');
  if (Array.isArray(value)) return value.length ? value.map((v) => show(v, name)).join(', ') : tr('пусто');
  if (isObj(value)) return tr('настроено');
  const text = String(value);
  if (/^[a-zA-Z]+\.[a-z][a-z0-9_]*(\.fields\.[a-z][a-z0-9_]*)?$/.test(text)) return name(text);
  return text.length > 80 ? tr('«{text}…»', { text: text.slice(0, 80) }) : typeof value === 'string' ? tr('«{text}»', { text }) : text;
}

/** Ключи полей базы base становятся адресами: в сравнении вместо «cl_phone» видно название поля. */
export const withFields = <T extends { base: string | null }>(o: T, keys: (keyof T)[]): T => ({ ...o, ...Object.fromEntries(keys.map((k) => [k, o.base && o[k] ? `${o.base}.fields.${String(o[k])}` : o[k]])) });
/** Построчно, что поменялось в свойствах объекта. Подписи берутся из описаний схемы. */
export function describeProps(shape: Record<string, z.ZodType>, before: Obj, after: Obj, name: (ref: string) => string, skip: string[] = []): string[] {
  return Object.keys(shape).filter((k) => !skip.includes(k) && !same(before[k], after[k])).map((k) => {
    const label = labelOf(shape[k], k);
    const [a, b] = [before[k], after[k]];
    if (k === 'color' || k === 'icon') return tr('Меняется {label}', { label });
    if (isObj(a) || isObj(b) || (typeof b === 'string' && b.length > 80) || (Array.isArray(b) && b.some(isObj))) return tr('Меняется: {label}', { label });
    return `${label[0].toUpperCase()}${label.slice(1)}: ${show(a, name)} → ${show(b, name)}`;
  });
}

/** Общий ход сравнения набора объектов: добавленные, изменённые, исчезнувшие. */
export function diffItems<T extends Obj>(
  part: string, before: Record<string, T>, after: Record<string, T>,
  title: (item: T, key: string) => string, added: (item: T, key: string) => string[], changed: (a: T, b: T, key: string) => string[],
): Change[] {
  const out: Change[] = [];
  for (const [key, b] of Object.entries(after)) {
    const a = before[key];
    if (!a) out.push({ part, path: `${part}.${key}`, kind: 'add', title: title(b, key), lines: added(b, key) });
    else {
      const lines = same(a, b) ? [] : changed(a, b, key);
      if (lines.length) out.push({ part, path: `${part}.${key}`, kind: 'change', title: title(a, key), lines });
    }
  }
  for (const [key, a] of Object.entries(before)) if (!(key in after)) out.push({ part, path: `${part}.${key}`, kind: 'remove', title: title(a, key), lines: [] });
  return out;
}

/** Объекты, на которые ссылаются соседи по разделу, создаются раньше: сначала отдел, потом команда внутри него. */
export function byDependency(part: string, items: Record<string, unknown>, keys: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const visit = (key: string) => {
    if (seen.has(key)) return;
    seen.add(key);
    for (const ref of refsIn(items[key])) if (ref.startsWith(`${part}.`) && keys.includes(ref.slice(part.length + 1))) visit(ref.slice(part.length + 1));
    out.push(key);
  };
  keys.forEach(visit);
  return out;
}

export const items = <T extends z.ZodType>(item: T) =>
  z.record(z.string().regex(KEY, 'Ключ: латинские буквы, цифры и подчёркивание, начинается с буквы'), item);

/** Ключ уходит и в саму таблицу, если у неё есть колонка key: по ней систему находит код. */
export async function keepKey(tx: Db, table: string, key: string, id: string): Promise<void> {
  await tx`update ${tx(table)} set key = ${key} where id = ${id} and key is null and not exists (select 1 from ${tx(table)} x where x.key = ${key})`;
}

export interface Collection<T extends Obj & { name: string }> {
  key: string;
  title: string;
  about: string;
  /** Как называется один объект: «Команда». */
  one: string;
  item: z.ZodObject;
  cap: Cap | Cap[];
  needs?: string[];
  watch?: string[];
  whole?: string[];
  rights?: boolean;
  outside?: boolean;
  objects: (db: Db) => Promise<ConfigObject[]>;
  /** Свойства одного объекта по его id. */
  read: (ctx: ReadContext) => Promise<Map<string, T>>;
  /** Возвращает id. item уже проверен схемой. */
  create: (ctx: ApplyContext<Record<string, T>>, item: T) => Promise<string>;
  /** Приводит существующий объект к описанию. Для только что созданного не вызывается. */
  update: (ctx: ApplyContext<Record<string, T>>, id: string, item: T, key: string) => Promise<void>;
  /** Удаление документом. Без функции удалить нельзя. */
  archive?: (ctx: ApplyContext<Record<string, T>>, id: string, path: string) => Promise<void>;
  restore?: (ctx: ApplyContext<Record<string, T>>, id: string) => Promise<void>;
  /** Порядок объектов. Без функции он в документе не меняется. */
  order?: (ctx: ApplyContext<Record<string, T>>, ids: string[]) => Promise<void>;
  /** То, чему нужны уже готовые остальные части: правила брони у баз и опубликованные процессы. */
  finish?: ConfigPart<Record<string, T>>['finish'];
  irreversible?: ConfigPart['irreversible'];
  visible?: ConfigPart['visible'];
  /** Таблица с колонкой key. */
  keyTable?: string;
  tables: string[];
  /** Что написать про новый объект. */
  added?: (item: T, name: (ref: string) => string) => string[];
}

/** В разделе может быть сотня отчётов: без названия неясно, какой из них исправлять. Совпавшее название объясняет сам движок. */
export const named = (e: unknown, what: string, name: string): unknown =>
  e instanceof AppError && e.code !== 'duplicate' && !e.message.includes(name) ? new AppError(e.status, e.code, tr('{what}. {why}', { what, why: tr(e.message) }), e.fields) : e;

/** Раздел из простых объектов. Этого хватает для большинства модулей, см. parts/teams.ts. */
export function collection<T extends Obj & { name: string }>(o: Collection<T>): ConfigPart<Record<string, T>> {
  const title = (item: T) => tr('{one} «{name}»', { one: tr(o.one), name: item.name });
  return {
    key: o.key, title: o.title, about: o.about, needs: o.needs, cap: o.cap, tables: o.tables, watch: o.watch, whole: o.whole, rights: o.rights, outside: o.outside, irreversible: o.irreversible, ...(o.visible ? { visible: o.visible } : {}), ...(o.finish ? { finish: o.finish } : {}),
    schema: items(o.item) as unknown as z.ZodType<Record<string, T>>,
    removable: o.archive ? ['*'] : [],
    objects: o.objects,
    async read(ctx) {
      const found = await o.read(ctx);
      return Object.fromEntries(ctx.names.live(o.key).filter((x) => found.has(x.id)).map((x) => [x.key, found.get(x.id)!]));
    },
    diff({ before, after, name }) {
      const out = diffItems(o.key, before, after, title, (item) => o.added?.(item, name) ?? [], (a, b) => describeProps(o.item.shape as never, a, b, name));
      const [was, now] = [Object.keys(before).filter((k) => k in after), Object.keys(after).filter((k) => k in before)];
      if (o.order && was.join() !== now.join()) out.push({ part: o.key, path: o.key, kind: 'change', title: tr('{title}: порядок', { title: o.title }), lines: [now.map((k) => after[k].name).join(', ')] });
      return out;
    },
    async apply(ctx) {
      const put = async (key: string, item: T): Promise<void> => {
        const old = ctx.names.byKey(o.key, key);
        if (!old) {
          const id = await o.create(ctx, item);
          await ctx.names.add(o.key, key, id, item.name);
          if (o.keyTable) await keepKey(ctx.tx, o.keyTable, key, id);
          return;
        }
        if (old.archived) {
          if (!o.restore) throw new Error(`Раздел ${o.key} не умеет возвращать из архива`);
          await o.restore(ctx, old.id);
          await ctx.names.add(o.key, key, old.id, item.name);
        }
        await o.update(ctx, old.id, item, key);
      };
      for (const key of byDependency(o.key, ctx.after, ctx.changed)) {
        const item = ctx.after[key];
        if (!item || same(ctx.before[key], item)) continue;
        try {
          await put(key, item);
        } catch (e) {
          throw named(e, title(item), item.name);
        }
      }
      // Новые объекты маршруты добавляют в конец.
      const wanted = Object.keys(ctx.after);
      const now = [...Object.keys(ctx.before), ...wanted.filter((k) => !(k in ctx.before))].filter((k) => k in ctx.after);
      if (o.order && now.join() !== wanted.join()) await o.order(ctx, wanted.map((k) => ctx.id(`${o.key}.${k}`)));
    },
    remove: o.archive && (async (ctx, [key]) => o.archive!(ctx, ctx.id(`${o.key}.${key}`), `${o.key}.${key}`)),
  };
}
