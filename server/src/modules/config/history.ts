// История настройки: кто, когда и чем поменял систему, и как вернуть.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { CONFIG_VERSION, revert, same, type Change, type ConfigDoc, type ConfigSource, type HistoryItem, type Obj, type Warning } from '@crm/shared/config/doc';
import { lang, quoted, tr } from '@crm/shared/i18n';
import { isAdmin } from '@crm/shared/rights';
import type { SessionUser } from '../../core/access.ts';
import { tooOftenHere } from '../../core/bus.ts';
import { changesSetup } from '../../core/coverage.ts';
import { AppError, conflict, forbidden, missing } from '../../core/errors.ts';
import { inside } from '../../core/inside.ts';
import { setupLog } from '../../core/operations.ts';
import type { Db } from '../../db.ts';
import { copiedBases, linkCopies } from '../bases/copies.ts';
import { samePeople } from './def-map.ts';
import { allowed, openNames, pathOf, readContext, readDocs, touchedKeys, type Docs } from './engine.ts';
import type { Names } from './names.ts';
import { configParts, getPart, type ConfigPart } from './registry.ts';
import { upgradeDoc } from './versions.ts';

/** Правки одного объекта подряд складываются в одну запись: конструктор сохраняет черновик каждые несколько секунд. */
const SERIES_MINUTES = 15;

const partsOf = (req: FastifyRequest): ConfigPart[] => {
  if (req.method === 'GET' || req.method === 'HEAD' || !req.user) return [];
  const url = (req.routeOptions.url ?? '').replace(/^\/api/, '');
  if (!changesSetup(`${req.method} ${url}`)) return [];
  return configParts().filter((p) => p.watch?.some((w) => url === w || url.startsWith(`${w}/`)));
};

/** Состояние разделов и то, как называются объекты, на которые они ссылаются. */
async function snapshot(db: Db, parts: ConfigPart[]): Promise<{ docs: Docs; names: Names; name: (ref: string) => string }> {
  const names = await openNames(db);
  const docs = await readDocs(db, names, (key) => parts.some((p) => p.key === key));
  return { docs, names, name: (ref) => tr('«{name}»', { name: names.byKey(pathOf(ref)[0], pathOf(ref)[1][0])?.name ?? ref }) };
}
const only = (p: ConfigPart, doc: Obj, keys: string[]) => (p.single ? doc : Object.fromEntries(Object.entries(doc).filter(([k]) => keys.includes(k))));
const keysOf = (docs: Docs) => Object.entries(docs).flatMap(([part, items]) => (getPart(part)?.single ? [part] : Object.keys(items as Obj).map((k) => `${part}.${k}`))).sort().join();
const json = (db: Db, v: unknown) => db`${JSON.stringify(v)}::text::json`;

function compare(parts: ConfigPart[], before: Docs, after: Docs, name: (ref: string) => string): { changes: Change[]; before: Docs; after: Docs } {
  const out = { changes: [] as Change[], before: {} as Docs, after: {} as Docs };
  for (const p of parts) {
    const changes = p.diff({ before: before[p.key], after: after[p.key], name, publish: () => true });
    if (!changes.length) continue;
    const keys = touchedKeys(p, changes, before[p.key], after[p.key]);
    out.changes.push(...changes);
    out.before[p.key] = only(p, before[p.key], keys);
    out.after[p.key] = only(p, after[p.key], keys);
  }
  return out;
}

/** Базы из этой записи: к ней привязываются копии прежних значений. */
const basesIn = (names: Names, d: { before: Docs; after: Docs }): string[] => Object.keys({ ...d.before.bases, ...d.after.bases }).flatMap((key) => names.byKey('bases', key)?.id ?? []);
const insert = async (db: Db, o: { userId: string; source: ConfigSource; label: string }, d: ReturnType<typeof compare>): Promise<number> =>
  (await db<{ id: number }[]>`insert into config_history (user_id, source, label, changes, before, after, format, lang)
    values (${o.userId}, ${o.source}, ${o.label}, ${json(db, d.changes)}, ${json(db, d.before)}, ${json(db, d.after)}, ${CONFIG_VERSION}, ${lang()}) returning id`)[0].id;

async function record(db: Db, userId: string, parts: ConfigPart[], was: Docs, since: Date): Promise<void> {
  const { docs, names, name } = await snapshot(db, parts);
  const d = compare(parts, was, docs, name);
  if (!d.changes.length) return;
  const [last] = await db`select id, user_id, source, before, after, undone_by, format, started_at > now() - make_interval(mins => ${SERIES_MINUTES * 4}) and at > now() - make_interval(mins => ${SERIES_MINUTES}) as fresh
    from config_history order by id desc limit 1 for update`;
  const joins = last?.fresh && last.source === 'hand' && last.format === CONFIG_VERSION && !last.undone_by && last.user_id === userId && keysOf(last.after) === keysOf(d.after) && keysOf(last.before) === keysOf(d.before) && same(last.after, d.before);
  if (!joins) {
    await linkCopies(db, await insert(db, { userId, source: 'hand', label: '' }, d), basesIn(names, d), since);
    return;
  }
  const total = compare(parts, { ...docs, ...last.before }, { ...docs, ...d.after }, name);
  // Поменял и вернул обратно: записывать нечего.
  if (!total.changes.length) await db`delete from config_history where id = ${last.id}`;
  else {
    await db`update config_history set at = now(), changes = ${json(db, total.changes)}, after = ${json(db, d.after)}, lang = ${lang()} where id = ${last.id}`;
    await linkCopies(db, last.id, basesIn(names, d), since);
  }
}

/** Программа меняет устройство операцией: одна операция, одна запись от имени подключения. Подключение и человек за ним не смешиваются. */
setupLog.open = (run, caller) => {
  const was: Docs = {};
  return {
    async see(parts) {
      const fresh = parts.filter((key) => !(key in was)).map((key) => getPart(key)!);
      if (fresh.length) Object.assign(was, (await run((tx) => snapshot(tx, fresh))).docs);
    },
    save: async () => (Object.keys(was).length ? run(async (tx) => {
      const parts = configParts().filter((p) => p.key in was);
      const { docs, names, name } = await snapshot(tx, parts);
      const d = compare(parts, was, docs, name);
      if (!d.changes.length) return null;
      const id = await insert(tx, { userId: caller.user.id, source: caller.via.kind === 'agent' ? 'agent' : 'api', label: caller.via.name }, d);
      await linkCopies(tx, id, basesIn(names, d));
      return id;
    }) : null),
  };
};

/** Сколько отказов в минуту терпим: снимок делают до изменения, а право проверяет сам маршрут, поэтому каждый отказ стоит серверу целого снимка. */
const REFUSALS = 20;
/** Следит за обычными маршрутами. Подключается до остальных модулей. */
export function watchByHand(api: FastifyInstance): void {
  const states = new WeakMap<FastifyRequest, { parts: ConfigPart[]; docs: Docs; since: Date }>();
  /** Кому пока не отвечаем и до какого времени. */
  const shut = new Map<string, number>();
  api.addHook('preHandler', async (req) => {
    const own = inside();
    if (own && !own.setup) return;
    const parts = partsOf(req);
    if (!parts.length) return;
    if (own) return own.setup!.see(parts.map((p) => p.key));
    if ((shut.get(req.user!.id) ?? 0) > Date.now()) throw new AppError(429, 'limit', 'Менять настройку вам нельзя. Если это ошибка, напишите администратору');
    states.set(req, await api.sql.begin(async (tx) => ({ parts, docs: (await snapshot(tx, parts)).docs, since: (await tx<{ now: Date }[]>`select now()`)[0].now })) as { parts: ConfigPart[]; docs: Docs; since: Date });
  });
  api.addHook('onSend', async (req, reply, payload) => {
    const state = states.get(req);
    if (state && reply.statusCode === 403 && !state.parts.some((p) => allowed(req.user!, p)) && tooOftenHere(`setup:${req.user!.id}`, REFUSALS)) shut.set(req.user!.id, Date.now() + 60_000);
    if (state && reply.statusCode < 400) {
      // Изменение уже сделано: сбой истории не должен выглядеть как его отказ.
      await api.sql.begin((tx) => record(tx, req.user!.id, state.parts, state.docs, state.since)).catch((e) => console.error(tr('История настройки:'), e));
    }
    return payload;
  });
}

// ——— Просмотр и откат ———

interface Told { id: number; changes: Change[]; lang: string }
/** Изменения словами читающего. Записанное на другом языке сравнивается заново: прежнее и новое состояние лежат рядом с готовым текстом. */
export async function tellChanges<T extends Told>(db: Db, list: T[]): Promise<T[]> {
  const others = list.filter((h) => h.changes?.length && h.lang !== lang());
  if (!others.length) return list;
  const { name } = await snapshot(db, []);
  const docs = new Map((await db`select id, before, after, format from config_history where id = any(${others.map((h) => h.id)}::bigint[])`).map((h) => [h.id as number, h]));
  const again = (h: T): Change[] => {
    const d = docs.get(h.id)!;
    const [before, after] = [d.before, d.after].map((parts) => upgradeDoc({ version: d.format, parts }).parts as Docs);
    const fresh = configParts().filter((p) => p.key in before || p.key in after).flatMap((p) => p.diff({ before: before[p.key] ?? {}, after: after[p.key] ?? {}, name, publish: () => true }));
    return h.changes.map((c) => ({ ...c, ...(fresh.find((f) => f.part === c.part && f.path === c.path) ?? {}), kind: c.kind }));
  };
  return list.map((h) => {
    if (!docs.has(h.id)) return h;
    // Старую запись нового раздела может быть не с чем сравнить: тогда остаётся готовый текст.
    try { return { ...h, changes: again(h) }; } catch { return h; }
  });
}
/** Чужой процесс и счёт чужой компании не видны в документе, значит, не видны и здесь. Свои правки человек видит всегда. */
async function closedTo(db: Db, user: SessionUser): Promise<(c: Change) => boolean> {
  if (isAdmin(user.access)) return () => false;
  const names = await openNames(db);
  const seen = new Map<string, Set<string>>();
  for (const p of configParts()) if (!p.single && p.visible && allowed(user, p)) seen.set(p.key, new Set(await p.visible(readContext(db, names), user)));
  return (c) => { const key = pathOf(c.path)[1][0]; return !!key && seen.get(c.part)?.has(key) === false; };
}
const present = (user: SessionUser, h: any, closed: (c: Change) => boolean): HistoryItem => {
  const changes = (h.changes as Change[]).filter((c) => getPart(c.part) && allowed(user, getPart(c.part)!) && (h.user_id === user.id || !closed(c)));
  return {
    id: h.id, at: h.at.toISOString(), userId: h.user_id, source: h.source, label: h.label, changes, partial: changes.length < h.changes.length, undoneBy: h.undone_by, undoOf: h.undo_of,
  };
};

/** before: id последней показанной записи. */
export async function listHistory(db: Db, user: SessionUser, o: { before?: number; limit: number }): Promise<{ items: HistoryItem[]; more: boolean }> {
  const list = await db`select id, at, user_id, source, label, changes, undone_by, undo_of, lang from config_history where ${o.before ? db`id < ${o.before}` : db`true`} order by id desc limit ${o.limit + 1}`;
  const closed = await closedTo(db, user);
  return { items: (await tellChanges(db, list.slice(0, o.limit) as unknown as Told[])).map((h) => present(user, h, closed)).filter((h) => h.changes.length), more: list.length > o.limit };
}

/** Документ, который возвращает только изменённое этой записью. Более поздние правки других свойств остаются. */
export async function undoDoc(db: Db, user: SessionUser, id: number): Promise<{ doc: ConfigDoc; notes: Warning[]; label: string; rows?: { drop: string[]; back: string[] } }> {
  const [h] = await db`select * from config_history where id = ${id}`;
  if (!h) throw missing('Такой записи в истории нет');
  if (h.undone_by) throw conflict('Это изменение уже вернули');
  if (present(user, h, await closedTo(db, user)).partial) throw forbidden('В этом изменении есть разделы, на которые у вас нет прав');
  const docs = (parts: Docs): Docs => upgradeDoc({ version: h.format, parts }).parts as Docs;
  const [before, after] = [docs(h.before), docs(h.after)];
  const names = await openNames(db);
  const current = await samePeople([before, after], () => readDocs(db, names, (key) => key in after || key in before));
  const doc: ConfigDoc = { version: CONFIG_VERSION, parts: {}, remove: [] };
  const notes: Warning[] = [];
  for (const p of configParts()) {
    if (!(p.key in after) && !(p.key in before)) continue;
    const now = current[p.key];
    const r = revert(before[p.key] ?? {}, after[p.key] ?? {}, now, { whole: p.whole ?? [], removable: p.removable ?? [], single: p.single });
    if (r.patch !== undefined) doc.parts[p.key] = r.patch;
    doc.remove!.push(...r.remove.map((path) => [p.key, ...path].join('.')));
    for (const path of new Set(r.touched.map((t) => t.slice(0, p.single ? 0 : 1).join('.')))) {
      const name = (now[path] ?? after[p.key]?.[path])?.name;
      notes.push({ kind: 'note', path: path ? `${p.key}.${path}` : p.key, text: tr('{what}: после этого изменения были новые правки в том же месте, они тоже заменятся прежним значением', { what: name ? `${p.title}, ${quoted(name)}` : p.title }) });
    }
    // Объекта из корзины или архива в документе нет: молчать о том, что в нём останется, нельзя.
    if (!p.single) for (const key of Object.keys(after[p.key] ?? {})) {
      const [was, set] = [before[p.key]?.[key], after[p.key][key]];
      if (key in now || !was || same(was, set) || !names.byKey(p.key, key)?.archived) continue;
      notes.push({ kind: 'note', path: `${p.key}.${key}`, text: tr('{what}: сейчас в корзине или в архиве, поэтому там всё останется как есть. Чтобы вернуть и это, сначала верните его оттуда', { what: set.name ? `${p.title}, ${quoted(set.name)}` : p.title }) });
    }
  }
  const kept = (await copiedBases(db, id)).flatMap((base) => names.key('bases', base) ?? []);
  for (const p of configParts()) {
    if (!p.irreversible) continue;
    if (p.single) {
      const text = p.key in after ? p.irreversible(before[p.key], after[p.key]) : null;
      if (text) notes.push({ kind: 'note', path: p.key, text });
      continue;
    }
    for (const key of new Set([...Object.keys(before[p.key] ?? {}), ...Object.keys(after[p.key] ?? {})])) {
      const text = p.irreversible(before[p.key]?.[key], after[p.key]?.[key], p.key === 'bases' && kept.includes(key));
      if (text) notes.push({ kind: 'note', path: `${p.key}.${key}`, text });
    }
  }
  const rows = { drop: h.examples as string[], back: h.examples_gone as string[] };
  const [touch] = await db`select 1 from rows r join bases b on b.id = r.base_id and b.archived_at is null where (r.id = any(${rows.drop}::uuid[]) and r.deleted_at is null) or (r.id = any(${rows.back}::uuid[]) and r.deleted_at is not null) limit 1`;
  if (!Object.keys(doc.parts).length && !doc.remove!.length && !touch) throw conflict('Возвращать нечего: система уже такая, какой была до этого изменения');
  return { doc, notes, label: tr('Откат изменения № {id}', { id }), ...(rows.drop.length || rows.back.length ? { rows } : {}) };
}
