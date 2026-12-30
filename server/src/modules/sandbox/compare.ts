// Внедрение: что поменяли в копии, что тем временем поменяли в рабочей системе и как перенести одно, не затерев другое.
import type { FastifyInstance } from 'fastify';
import { CONFIG_VERSION, isObj, merge, refsIn, revert, same, type Change, type ConfigDoc, type Obj, type Plan } from '@crm/shared/config/doc';
import { tr } from '@crm/shared/i18n';
import type { CopyChange, CopyCompare, LiveChange, Take } from '@crm/shared/sandbox';
import { isAdmin } from '@crm/shared/rights';
import type { SessionUser } from '../../core/access.ts';
import { choiceOf, ruleSays } from '../../core/choices.ts';
import { bad, conflict } from '../../core/errors.ts';
import type { Db, Sql } from '../../db.ts';
import { keepPeople, PERSON } from '../config/def-map.ts';
import { allowed, applyConfig, complete, openNames, pathOf, planConfig, readDocs, type Docs } from '../config/engine.ts';
import { configParts, type ConfigPart } from '../config/registry.ts';
import { sayPeople } from './pack.ts';
import { ask } from './runner.ts';
import { loadCopy, loadOrigins } from './store.ts';

const common = (a: Obj, b: Obj) => Object.keys(a).filter((k) => k in b);
const moved = (a: Obj, b: Obj) => common(a, b).join() !== common(b, a).join();

/**
 * Рабочая система на день создания, на которую наложено только то, что сделали в копии.
 * Сама копия для этого не годится: при создании в ней что-то могло лечь чуть иначе, и это показалось бы чужой правкой.
 */
export function carry(was: unknown, now: unknown, origin: unknown, whole: readonly string[], key = ''): unknown {
  if (isObj(was) && isObj(now) && isObj(origin) && !whole.includes(key)) {
    const next = new Map<string, unknown>();
    for (const k of Object.keys(now)) {
      if (!(k in was)) next.set(k, now[k]);
      else if (k in origin) next.set(k, carry(was[k], now[k], origin[k], whole, k));
    }
    for (const k of Object.keys(origin)) if (!next.has(k) && !(k in was)) next.set(k, origin[k]);
    const order = moved(was, now) ? [...next.keys()] : [...Object.keys(origin).filter((k) => next.has(k)), ...[...next.keys()].filter((k) => !(k in origin))];
    return Object.fromEntries(order.map((k) => [k, next.get(k)]));
  }
  return same(was, now) ? origin : now;
}

/** Убирает из правки места, которые в рабочей системе успели поменять. undefined: ничего не осталось. */
function without(patch: unknown, paths: string[][]): unknown {
  if (paths.some((p) => !p.length)) return undefined;
  if (!isObj(patch)) return patch;
  const out: Obj = {};
  for (const [k, v] of Object.entries(patch)) {
    const next = without(v, paths.filter((p) => p[0] === k).map((p) => p.slice(1)));
    if (next !== undefined) out[k] = next;
  }
  return Object.keys(out).length ? out : undefined;
}

interface Item {
  path: string;
  part: ConfigPart;
  /** null: раздел целиком или его порядок. */
  key: string | null;
  kind: CopyChange['kind'];
  all: { patch?: unknown; remove?: string[] };
  /** null: спорного нет; safe: что можно перенести, не трогая чужого. */
  clash: { safe: { patch?: unknown; remove?: string[] } | null } | null;
}

/** origin, target и live: рабочая система тогда, она же с правками из копии и она же сейчас. */
export function findItems(origin: Docs, target: Docs, live: Docs): Item[] {
  const out: Item[] = [];
  for (const part of configParts()) {
    const [a, b, c] = [origin[part.key], target[part.key], live[part.key]].map((x) => (isObj(x) ? x : {}));
    const rules = { whole: part.whole ?? [], removable: part.removable ?? [], single: part.single };
    const push = (key: string | null, kind: Item['kind'], all: Item['all'], clash: Item['clash']) => out.push({ path: key === null ? part.key : `${part.key}.${key}`, part, key, kind, all, clash });
    const change = (key: string | null, from: Obj, to: Obj, now: Obj, removable: string[]) => {
      const r = revert(to, from, now, { ...rules, removable });
      const at = (path: string[]) => [part.key, ...(key === null ? [] : [key]), ...path].join('.');
      const patch = r.patch === undefined || same(merge(now, r.patch, rules.whole), now) ? undefined : r.patch;
      const remove = r.remove.map(at);
      if (patch === undefined && !remove.length) return;
      const safe = r.touched.length ? without(patch, r.touched) : null;
      const left = safe === undefined || safe === null || same(merge(now, safe, rules.whole), now) ? undefined : safe;
      push(key, 'change', { patch, remove }, r.touched.length ? { safe: left !== undefined || remove.length ? { patch: left, remove } : null } : null);
    };
    if (part.single) {
      change(null, a, b, c, []);
      continue;
    }
    const inner = (part.removable ?? []).filter((x) => x.startsWith('*.')).map((x) => x.slice(2));
    for (const key of new Set([...Object.keys(b), ...Object.keys(a)])) {
      const [was, next, now] = [a[key], b[key], c[key]];
      if (same(was, next) && !(isObj(was) && isObj(next) && JSON.stringify(was) !== JSON.stringify(next))) continue;
      if (next === undefined) {
        if (now !== undefined && part.removable?.includes('*')) push(key, 'remove', { remove: [`${part.key}.${key}`] }, same(was, now) ? null : { safe: null });
      } else if (was === undefined) {
        if (!same(next, now)) push(key, 'add', { patch: next }, now === undefined ? null : { safe: null });
      } else if (now === undefined) push(key, 'add', { patch: next }, { safe: null });
      else change(key, was as Obj, next as Obj, now as Obj, inner);
    }
    if (moved(a, b)) {
      const keys = [...Object.keys(b).filter((k) => k in c), ...Object.keys(c).filter((k) => !(k in b))];
      if (keys.join() !== Object.keys(c).join()) push(null, 'change', { patch: Object.fromEntries(keys.map((k) => [k, {}])) }, moved(a, c) ? { safe: null } : null);
    }
  }
  return out;
}

const naming = (...docs: Docs[]) => (ref: string): string => {
  const [part, [key]] = pathOf(ref);
  const item = docs.map((d) => d[part]?.[key]).find((x) => x !== undefined) as { name?: string } | undefined;
  return ref.search(PERSON) >= 0 ? ref : tr('«{name}»', { name: item?.name ?? ref });
};
/** Что изменится, теми же словами, что и в «Переносе и истории». */
function linesOf(part: ConfigPart, before: Obj, after: Obj, name: (ref: string) => string): Change[] {
  return part.diff({ before, after, name, publish: () => true } as never);
}

export interface Compared {
  items: Item[];
  live: Docs;
  origin: Docs;
  copy: Docs;
  madeAt: Date;
}
export async function compared(sql: Sql, db: string): Promise<Compared> {
  const kept = await loadOrigins(sql);
  // Снимки могла сделать прежняя версия. Без новых настроек в них казалось бы, что эти настройки поменяли в копии.
  const origins = { live: complete(kept.live), copy: complete(kept.copy), madeAt: kept.madeAt };
  const copy = await ask<Docs>(sql, db, 'GET', '/doc');
  const live = (await sql.begin((tx) => keepPeople(async () => readDocs(tx, await openNames(tx))))) as Docs;
  const target: Docs = {};
  for (const p of configParts()) target[p.key] = carry(origins.copy[p.key], copy[p.key], origins.live[p.key], p.whole ?? []);
  return { items: findItems(origins.live, target, live), live, origin: origins.live, copy: target, madeAt: origins.madeAt };
}

/** Кто и когда последним менял объект в рабочей системе после создания копии. */
async function editors(db: Db, since: Date): Promise<(path: string) => { by: string | null; at: string | null }> {
  const list = await db<{ at: Date; name: string | null; changes: Change[] }[]>`select h.at, u.name, h.changes from config_history h left join users u on u.id = h.user_id where h.at >= ${since} order by h.id desc limit 2000`;
  return (path) => {
    const h = list.find((x) => x.changes.some((c) => c.path === path || c.path.startsWith(`${path}.`)));
    return { by: h?.name ?? null, at: h?.at.toISOString() ?? null };
  };
}

export async function compareView(sql: Sql, u: SessionUser, db: string): Promise<CopyCompare> {
  const x = await compared(sql, db);
  const who = await editors(sql, x.madeAt);
  const name = naming(x.live, x.copy, x.origin);
  // Копия, на которую наложены правки рабочей системы: разница с самой копией и есть то, чего в ней нет. Уже внедрённое сюда не попадает.
  const ahead: Docs = {};
  for (const p of configParts()) ahead[p.key] = carry(x.origin[p.key], x.live[p.key], x.copy[p.key], p.whole ?? []) as Docs[string];
  const others = (p: ConfigPart) => linesOf(p, (x.copy[p.key] ?? {}) as Obj, (ahead[p.key] ?? {}) as Obj, name);
  const mine = x.items.filter((i) => allowed(u, i.part));
  const fresh = new Set(mine.filter((i) => i.kind === 'add').map((i) => i.path));
  const changes: CopyChange[] = [];
  for (const i of mine) {
    const now = (x.live[i.part.key] ?? {}) as Obj;
    // Копия: ниже из неё вырезается удалённое, а соседние объекты в ней общие с живым документом.
    const after = structuredClone(i.kind === 'remove' ? Object.fromEntries(Object.entries(now).filter(([k]) => k !== i.key)) : (merge(now, i.key === null ? i.all.patch : { [i.key]: i.all.patch }, i.part.whole) as Obj));
    for (const address of i.kind === 'remove' ? [] : (i.all.remove ?? [])) {
      const path = pathOf(address)[1];
      const parent = path.slice(0, -1).reduce<any>((v, k) => v?.[k], after);
      if (isObj(parent)) delete parent[path.at(-1)!];
    }
    const found = linesOf(i.part, now, after, name).filter((c) => c.path === i.path || i.part.single);
    const live = i.clash ? others(i.part).filter((c) => c.path === i.path || i.part.single) : [];
    const item = i.key === null ? null : (x.copy[i.part.key]?.[i.key] as Obj | undefined);
    changes.push({
      path: i.path, part: i.part.title, title: found[0]?.title ?? `${i.part.title}${item?.name ? tr(' «{name}»', { name: String(item.name) }) : ''}`, kind: i.kind, lines: await sayPeople(sql, found.flatMap((c) => c.lines)),
      clash: i.clash && { lines: await sayPeople(sql, live.flatMap((c) => c.lines)), ...who(i.path), partly: !!i.clash.safe },
      needs: item ? [...refsIn(i.all.patch), ...(i.part.links?.(i.key!, item) ?? [])].map((r) => r.split('.').slice(0, 2).join('.')).filter((r, n, all) => fresh.has(r) && r !== i.path && all.indexOf(r) === n) : [],
      publish: i.part.key === 'processes' && item?.published === true,
    });
  }
  const live: LiveChange[] = [];
  for (const p of configParts()) {
    if (!allowed(u, p)) continue;
    for (const c of others(p)) live.push({ path: c.path, title: c.title, kind: c.kind, lines: await sayPeople(sql, c.lines), ...who(c.path) });
  }
  return { changes, live, ...((await mayMove(sql, u)) ? {} : { adminOnly: true }) };
}

/** Документ из выбранного. Спорное берётся, только если человек сказал это прямо. */
export async function docFrom(sql: Sql, db: string, take: Record<string, Take>): Promise<ConfigDoc> {
  const { items } = await compared(sql, db);
  const parts: Docs = {};
  const remove: string[] = [];
  for (const [path, how] of Object.entries(take)) {
    const i = items.find((x) => x.path === path);
    if (!i) throw conflict(tr('«{path}» в копии больше не отличается от рабочей системы. Сравните заново', { path }));
    if (i.clash && how === 'safe' && !i.clash.safe) throw bad(tr('«{path}»: в рабочей системе поменяли то же самое место, перенести остальное отдельно нельзя', { path }));
    const { patch, remove: gone } = i.clash && how === 'safe' ? i.clash.safe! : i.all;
    remove.push(...(gone ?? []));
    if (patch === undefined) continue;
    // Порядок раздела и сами объекты приходят отдельными строками, а в документе это одно место.
    if (i.key === null) parts[i.part.key] = i.part.single ? patch : { ...(patch as Obj), ...parts[i.part.key] };
    else parts[i.part.key] = { ...parts[i.part.key], [i.key]: patch };
  }
  // Учебных сотрудников копии в рабочей системе нет: поставить их в процесс нельзя.
  const used = [...new Set([...JSON.stringify(parts).matchAll(PERSON)].map((m) => m.slice(1, 6).join('-')))];
  const known = new Set((await sql<{ id: string }[]>`select id from users where id = any(${used}::uuid[])`).map((x) => x.id));
  if (used.some((id) => !known.has(id))) throw bad('В выбранном процессе стоит учебный сотрудник, который есть только в копии. Выберите в копии роль или настоящего сотрудника');
  return { version: CONFIG_VERSION, parts, remove };
}

export interface Deploy {
  take: Record<string, Take>;
  /** Какие процессы сразу опубликовать: их адреса. */
  publish: string[];
}
async function ready(sql: Sql): Promise<string> {
  const copy = await loadCopy(sql);
  if (copy?.status !== 'ready') throw conflict('Пробной копии нет. Создайте её в «Настройках», «Пробная копия»');
  return copy.db;
}
/** Кто переносит изменения из копии в работу, решает компания. */
export const mayMove = async (db: Db, u: SessionUser): Promise<boolean> => isAdmin(u.access) || (await choiceOf(db, 'copyApply')) === 'all';
export async function needMove(db: Db, u: SessionUser): Promise<void> {
  if (!(await mayMove(db, u))) throw ruleSays(u.access, 'copyApply', 'Изменения из копии переносит администратор. Покажите ему копию');
}
export async function planDeploy(app: FastifyInstance, u: SessionUser, o: Deploy): Promise<Plan> {
  const doc = await docFrom(app.sql, await ready(app.sql), o.take);
  const { plan } = await planConfig(app, u, doc, { publish: o.publish });
  return { ...plan, changes: await Promise.all(plan.changes.map(async (c) => ({ ...c, lines: await sayPeople(app.sql, c.lines) }))) };
}
export async function applyDeploy(app: FastifyInstance, u: SessionUser, o: Deploy & { stamp: string }): Promise<{ historyId: number | null }> {
  await needMove(app.sql, u);
  const doc = await docFrom(app.sql, await ready(app.sql), o.take);
  const { historyId } = await applyConfig(app, u, doc, { publish: o.publish, stamp: o.stamp, source: 'copy', label: tr('Пробная копия') });
  return { historyId };
}
