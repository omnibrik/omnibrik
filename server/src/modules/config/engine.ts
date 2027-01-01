// Выгрузка, сравнение и применение документа настройки.
import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { CONFIG_VERSION, fits, isObj, merge, refsIn, same, type Change, type ConfigDoc, type ConfigSource, type Obj, type Plan, type PlanOptions, type Problem, type Warning } from '@crm/shared/config/doc';
import { lang, tr } from '@crm/shared/i18n';
import { can, CAPS } from '@crm/shared/rights';
import { loadUser, type SessionUser } from '../../core/access.ts';
import { AppError, bad, conflict, forbidden } from '../../core/errors.ts';
import { audit } from '../../core/events.ts';
import { runInside } from '../../core/inside.ts';
import { inputError, precise } from '../../core/operations.ts';
import { refreshMoney } from '../../core/rates.ts';
import type { Db, Sql } from '../../db.ts';
import { linkCopies, returnCopies } from '../bases/copies.ts';
import { samePeople } from './def-map.ts';
import { Names } from './names.ts';
import { configParts, getPart, type ApplyContext, type ConfigPart, type ReadContext } from './registry.ts';
import { byDependency } from './describe.ts';
import { addExamples, undoExamples } from './examples.ts';
import { readExamples, upgradeDoc } from './versions.ts';

export type Docs = Record<string, any>;

export const allowed = (user: SessionUser, part: ConfigPart): boolean => [part.cap].flat().some((c) => can(user.access, c));
const capNames = (part: ConfigPart) => [part.cap].flat().map((c) => tr('«{CAPS}»', { CAPS: CAPS[c] })).join(tr(' или '));

/** Без имени раздела в начале адреса. */
export const pathOf = (address: string): [string, string[]] => {
  const [part, ...path] = address.split('.');
  return [part, path];
};

/** Название по адресу, как его знает сама система: 'roles.lead', 'bases.staff.fields.phone'. */
export function nameIn(names: Names, ref: string): string {
  const [part, [key, group, inner]] = pathOf(ref);
  const own = names.byKey(part, key);
  const found = group && inner ? names.byKey(`${part}/${own?.id}/${group}`, inner) : own;
  return tr('«{name}»', { name: found?.name ?? inner ?? ref });
}
/** Как назвать место внутри объекта, которое остаётся: «Поле «Проект» базы «Оплаты»», а не его адрес. */
function titleIn(p: ConfigPart, path: string, name: (ref: string) => string): string {
  const [part, [key, group]] = pathOf(path);
  const at = { name: name(path), base: name(`${part}.${key}`) };
  if (part !== 'bases') return p.title;
  return group === 'fields' ? tr('Поле {name} базы {base}', at) : tr('Вид {name} базы {base}', at);
}

// ——— Чтение ———

export async function openNames(db: Db): Promise<Names> {
  const names = await Names.open(db);
  for (const p of configParts()) {
    if (p.objects) await names.load(p.key, await p.objects(db));
    await p.nested?.(db, names);
  }
  return names;
}
export const readContext = (db: Db, names: Names): ReadContext => ({
  db, names,
  ref: (part, id) => {
    const key = id ? names.key(part, id) : null;
    return key && !names.byKey(part, key)?.archived ? `${part}.${key}` : null;
  },
});

/** Состояние системы целиком, без учёта прав. Наружу отдаётся только через exportDoc. */
/** Документ прежней версии с обычными значениями там, где появились новые настройки. Что проверку не прошло, остаётся как было. */
export const complete = (docs: Docs): Docs => Object.fromEntries(Object.entries(docs).map(([key, doc]) => {
  const r = getPart(key)?.schema.safeParse(doc);
  return [key, r?.success ? r.data : doc];
})) as Docs;
export async function readDocs(db: Db, names: Names, only?: (key: string) => boolean): Promise<Docs> {
  const ctx = readContext(db, names);
  const docs: Docs = {};
  for (const p of configParts()) {
    if (only && !only(p.key)) continue;
    const raw = await p.read(ctx);
    // Объект, созданный старой версией, может не пройти нынешнюю проверку. Показать и сохранить его всё равно нужно.
    const r = p.schema.safeParse(raw);
    docs[p.key] = r.success ? r.data : raw;
  }
  return docs;
}

/** То же, но только разделы и объекты, которые человек вправе видеть. */
async function visibleDocs(db: Db, names: Names, user: SessionUser): Promise<Docs> {
  const ctx = readContext(db, names);
  const docs = await readDocs(db, names, (key) => allowed(user, getPart(key)!));
  for (const key of Object.keys(docs)) {
    const seen = await getPart(key)!.visible?.(ctx, user);
    if (seen) docs[key] = Object.fromEntries(Object.entries(docs[key]).filter(([k]) => seen.includes(k)));
  }
  return docs;
}

/** pick: разделы и адреса объектов. Вместе с ними берётся всё, от чего они зависят. */
export async function exportDoc(sql: Sql, user: SessionUser, o: { pick?: string[]; name?: string; about?: string } = {}): Promise<ConfigDoc> {
  return (await sql.begin(async (tx) => {
    const docs = await visibleDocs(tx, await openNames(tx), user);
    for (const p of configParts()) for (const k of docs[p.key] ? (p.local ?? []) : []) delete docs[p.key][k];
    const head = { version: CONFIG_VERSION, ...(o.name ? { name: o.name } : {}), ...(o.about ? { about: o.about } : {}) };
    if (!o.pick) return { ...head, parts: docs };
    const take = new Map<string, Set<string>>();
    const queue: string[] = [];
    const add = (part: string, key: string) => {
      if (!isObj(docs[part]?.[key]) || take.get(part)?.has(key)) return;
      if (!take.has(part)) take.set(part, new Set());
      take.get(part)!.add(key);
      queue.push(...refsIn(docs[part][key]), ...(getPart(part)!.links?.(key, docs[part][key]) ?? []));
    };
    const parts: Docs = {};
    for (const address of o.pick) {
      const [part, [key]] = pathOf(address);
      if (!docs[part]) throw bad(tr('Раздела «{part}» нет или он вам не открыт', { part }));
      if (getPart(part)!.single) parts[part] = docs[part];
      else if (key) add(part, key);
      else Object.keys(docs[part]).forEach((k) => add(part, k));
    }
    for (let ref = queue.pop(); ref; ref = queue.pop()) {
      const [part, [key]] = pathOf(ref);
      add(part, key);
    }
    for (const p of configParts()) {
      const keys = take.get(p.key);
      if (keys) parts[p.key] = Object.fromEntries(Object.entries(docs[p.key]).filter(([k]) => keys.has(k)));
    }
    return { ...head, parts };
  })) as ConfigDoc;
}

// ——— Сравнение и применение ———

/** Свойства, которых эта версия системы не знает: документ мог прийти из более новой. */
function unknownKeys(input: unknown, known: unknown, path: string, out: string[]): void {
  if (Array.isArray(input) && Array.isArray(known)) return input.forEach((x, i) => unknownKeys(x, known[i], path, out));
  if (!isObj(input) || !isObj(known)) return;
  for (const [k, v] of Object.entries(input)) {
    if (!(k in known)) out.push(`${path}.${k}`);
    else unknownKeys(v, known[k], `${path}.${k}`, out);
  }
}

const inOrder = (v: unknown): unknown => (Array.isArray(v) ? v.map(inOrder) : isObj(v) ? Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => [k, inOrder(x)]) : v);
const hash = (v: unknown) => createHash('sha256').update(JSON.stringify(inOrder(v))).digest('base64url');

/** Изменение с адресом самого раздела касается порядка, поэтому затрагивает все его объекты. */
export function touchedKeys(p: ConfigPart, changes: Change[], before: Obj, after: Obj): string[] {
  if (p.single) return [p.key];
  if (changes.some((c) => c.path === p.key)) return [...new Set([...Object.keys(before), ...Object.keys(after)])];
  return [...new Set(changes.map((c) => pathOf(c.path)[1][0]))];
}

/** Отменяет транзакцию, но возвращает посчитанное. */
class Rollback extends Error {
  result: Result;
  constructor(result: Result) {
    super('rollback');
    this.result = result;
  }
}
type After = (db: Db) => Promise<void>;
/** Убирает из target всё, что в patch названо null. */
const without = (target: unknown, patch: unknown): unknown =>
  isObj(target) && isObj(patch) ? Object.fromEntries(Object.entries(target).filter(([k]) => patch[k] !== null).map(([k, v]) => [k, without(v, patch[k])])) : target;

export interface Result {
  plan: Plan;
  before: Docs;
  after: Docs;
  /** Строки, которые добавлены и убраны вместе с настройкой: по ним работает откат. */
  rows: { added: string[]; gone: string[] };
}
export interface RunOptions extends PlanOptions {
  /** Откат: что вернуть не вышло, становится предупреждением, а остальное возвращается. */
  soft?: boolean;
  /** Предупреждения, найденные до сравнения. */
  notes?: Warning[];
  /** Откат: какие примеры строк убрать, а какие вернуть. */
  rows?: { drop: string[]; back: string[] };
  /** Нужно только само сравнение: систему после пробной записи второй раз не читаем. before и after тогда пустые. */
  only?: boolean;
  /** Применяет человек, который давно не подтверждал вход: важные маршруты попросят подтвердить. */
  stale?: boolean;
}

const textOf = (e: AppError) => {
  const details = Object.values(e.fields ?? {}).filter((t) => t && !e.message.includes(t));
  return details.length ? `${e.message}: ${[...new Set(details)].join('; ')}` : e.message;
};
const clash = (e: unknown) => ['40001', '40P01'].includes((e as { code?: string }).code ?? '');

/** Откат рассчитывал, что уйдёт и это, а оно держится за чужое. */
class Stuck extends Error {}
type Savepoint = Db & { savepoint: <T>(f: (sp: Db) => Promise<T>) => Promise<T> };
/**
 * Откат убирает всё, что принёс документ, разом: поля и базы шаблона ссылаются друг на друга, и по одному их не убрать.
 * Если что-то уйти не смогло, остальное уже не должно на это рассчитывать: всё повторяется с начала, а это остаётся.
 */
async function execute(app: FastifyInstance, tx: Db, userId: string, input: unknown, o: RunOptions, onEnd: After[]): Promise<Result> {
  const keep = new Map<string, string>();
  if (!o.soft) return once(app, tx, userId, input, o, onEnd, keep);
  for (;;) {
    try {
      return await (tx as Savepoint).savepoint((sp) => once(app, sp, userId, input, o, onEnd, keep));
    } catch (e) {
      if (!(e instanceof Stuck)) throw e;
    }
  }
}
/** keep: адреса, которые убрать не вышло, и что об этом сказать. Пополняется. */
async function once(app: FastifyInstance, tx: Db, userId: string, input: unknown, o: RunOptions, onEnd: After[], keep: Map<string, string>): Promise<Result> {
  const doc = upgradeDoc(input);
  const changes: Change[] = [];
  const warnings: Warning[] = [...(o.notes ?? [])];
  const problems: Problem[] = [];
  const user = await loadUser(tx, userId);
  if (!user) throw forbidden();
  // Сравнение тоже выполняет всю запись и отменяет её: только так видны все отказы, которые даст применение.
  // Память сервера обновляется событием чуть позже записи, а от основной валюты зависит точность сумм в процессах.
  await refreshMoney(tx);
  const names = await openNames(tx);
  const before = await readDocs(tx, names);
  const after: Docs = { ...before };
  const list = configParts();
  const touched = new Map<string, string[]>();
  const removals: [ConfigPart, string[]][] = [];

  for (const key of Object.keys(doc.parts)) if (!getPart(key)) warnings.push({ kind: 'note', path: key, text: tr('Раздел «{key}» этой версии системы не знаком, он пропущен', { key }) });
  for (const p of list) {
    const patch = doc.parts[p.key];
    if (patch === undefined) continue;
    if (!allowed(user, p)) {
      problems.push({ path: p.key, text: tr('Раздел «{title}»: нужно право {n}', { title: p.title, n: capNames(p) }) });
      continue;
    }
    let target = merge(before[p.key], patch, p.whole);
    let parsed = p.schema.safeParse(target, { error: inputError });
    // Откат пишет null там, где свойства раньше не было. Не каждое свойство умеет быть пустым: такое просто убираем.
    if (!parsed.success && o.soft) parsed = p.schema.safeParse((target = without(target, patch)), { error: inputError });
    if (!parsed.success) {
      for (const i of precise(parsed.error.issues).slice(0, 20)) problems.push({ path: [p.key, ...i.path].join('.'), text: `${p.title}, ${i.path.join('.') || tr('весь раздел')}: ${tr(i.message)}` });
      continue;
    }
    const strange: string[] = [];
    unknownKeys(target, parsed.data, p.key, strange);
    for (const path of strange) warnings.push({ kind: 'note', path, text: tr('Свойство «{path}» этой версии системы не знакомо, оно пропущено', { path }) });
    after[p.key] = parsed.data;
  }
  for (const address of new Set(doc.remove ?? [])) {
    if (keep.has(address)) {
      warnings.push({ kind: 'note', path: address, text: keep.get(address)! });
      continue;
    }
    const [key, path] = pathOf(address);
    const p = getPart(key);
    if (!p) warnings.push({ kind: 'note', path: address, text: tr('Удалить «{address}» нельзя: такого раздела в системе нет', { address }) });
    else if (!allowed(user, p)) problems.push({ path: address, text: tr('Раздел «{title}»: нужно право {n}', { title: p.title, n: capNames(p) }) });
    else if (!p.remove || !p.removable?.some((x) => fits(path, x))) problems.push({ path: address, text: tr('Удалить «{address}» документом нельзя', { address }) });
    else {
      const parent = path.slice(0, -1).reduce<any>((v, k) => v?.[k], after[key]);
      if (!isObj(parent) || !(path.at(-1)! in parent)) {
        warnings.push({ kind: 'note', path: address, text: tr('«{address}»: удалять нечего', { address }) });
        continue;
      }
      // Копируем только путь до удаляемого: остальное состояние ещё нужно для сравнения.
      const drop = (v: Obj, [k, ...rest]: string[]): Obj => {
        const { [k]: own, ...others } = v;
        return rest.length ? Object.fromEntries(Object.entries(v).map(([n, x]) => [n, n === k ? drop(own as Obj, rest) : x])) : others;
      };
      after[key] = drop(after[key], path);
      removals.push([p, path]);
    }
  }

  const leaving = new Set(removals.filter(([p]) => p.key === 'bases').map(([, path]) => path.join('.')));
  const gone = new Set([...leaving].flatMap((x) => { const [base, group, key] = x.split('.'); const id = names.byKey('bases', base)?.id; return !group ? (id ?? []) : group === 'fields' ? (names.byKey(`bases/${id}/fields`, key)?.id ?? []) : []; }));
  const nameOf = (ref: string): string => {
    const [part, path] = pathOf(ref);
    const field = after.bases?.[path[0]]?.fields?.[path[2]] ?? before.bases?.[path[0]]?.fields?.[path[2]];
    if (part === 'bases' && path[1] === 'fields' && field) return tr('«{name}»', { name: field.name });
    if (path.length > 1) return nameIn(names, ref);
    const item = after[part]?.[path[0]] ?? before[part]?.[path[0]];
    return item?.name ? tr('«{name}»', { name: item.name }) : tr('«{name}»', { name: names.byKey(part, path[0])?.name ?? ref });
  };
  const publish = (path: string) => (Array.isArray(o.publish) ? o.publish.includes(path) : !!o.publish);
  for (const p of list) {
    if (after[p.key] === before[p.key]) continue;
    const own = p.diff({ before: before[p.key], after: after[p.key], name: nameOf, publish });
    if (!own.length) {
      after[p.key] = before[p.key];
      continue;
    }
    changes.push(...own);
    touched.set(p.key, touchedKeys(p, own, before[p.key], after[p.key]));
    if (p.rights && o.deny?.includes('rights')) problems.push({ path: p.key, text: tr('Раздел «{title}» этому ключу менять не разрешено', { title: p.title }) });
  }
  if (removals.length && o.deny?.includes('remove')) problems.push({ text: tr('Удалять может только человек') });

  // Права на отдельные объекты: чужой процесс нельзя ни увидеть, ни поменять, даже если раздел открыт.
  const reading = readContext(tx, names);
  for (const [key, keys] of touched) {
    const seen = await getPart(key)!.visible?.(reading, user);
    for (const k of seen ? keys.filter((x) => x in before[key] && !seen.includes(x)) : []) {
      const path = `${key}.${k}`;
      problems.push({ path, text: tr('{title}: менять это вам нельзя', { title: path }) });
      // «Было и станет» рассказало бы о чужом объекте то, чего человеку не показывают.
      for (const list of [changes, warnings]) for (let i = list.length - 1; i >= 0; i--) if (list[i].path === path || list[i].path?.startsWith(`${path}.`)) list.splice(i, 1);
    }
  }

  const context = (p: ConfigPart, db: Db): ApplyContext => ({
    tx: db, names: names.on(db), before: before[p.key], after: after[p.key], changed: touched.get(p.key) ?? [], name: nameOf,
    id: ((ref: string | null | undefined) => {
      if (ref === null || ref === undefined) return null;
      const [part, path] = pathOf(ref);
      const known = names.byKey(part, path[0]);
      if (!known || known.archived) throw bad(getPart(part) ? tr('Нет объекта «{ref}» в разделе «{title}»', { ref, title: getPart(part)!.title }) : tr('Непонятная ссылка «{ref}»', { ref }));
      return known.id;
    }) as ApplyContext['id'],
    leaving,
    async call(method, url, body) {
      const r = await runInside({ tx: db, userId, stale: o.stale, leaving: gone }, () => app.inject({ method, url: `/api${url}`, headers: { 'x-crm': '1', 'x-lang': lang() }, ...(body === undefined ? {} : { payload: body as object }) }));
      const reply = r.headers['content-type']?.toString().includes('json') ? r.json() : null;
      if (r.statusCode < 400) return reply;
      const e = reply?.error;
      if (e?.code === 'clash') throw Object.assign(new Error('clash'), { code: '40001' });
      throw new AppError(r.statusCode, e?.code ?? 'bad', e?.message ?? 'Не получилось', e?.fields);
    },
    user: async () => (await loadUser(db, userId))!,
    warn: (kind, text, path) => {
      if (!warnings.some((w) => w.kind === kind && w.text === text)) warnings.push({ kind, text, ...(path ? { path } : {}) });
    },
    publish,
    onEnd: (fn) => void onEnd.push(fn),
  });
  /** «Такое название уже есть» без подсказки, у кого оно, не исправить: документ пишут по ключам, а совпало название. */
  const twin = (p: ConfigPart): string | null => {
    const items = Object.entries((p.single ? {} : after[p.key]) as Record<string, { name?: unknown }>);
    const low = (x: { name?: unknown }) => String(x?.name ?? '').trim().toLowerCase();
    for (const c of changes.filter((x) => x.part === p.key && x.kind !== 'remove')) {
      const key = pathOf(c.path)[1][0];
      const own = items.find(([k]) => k === key)?.[1];
      const other = own?.name ? items.find(([k, x]) => k !== key && low(x) === low(own)) : undefined;
      if (own && other) return tr('название «{name}» уже занято, его ключ {ref}. Чтобы дополнить тот объект, пишите под его ключом, а для нового выберите другое название', { name: String(own.name), ref: `${p.key}.${other[0]}` });
    }
    return null;
  };
  const failed = new Set<string>();
  const step = async (p: ConfigPart, fn: (ctx: ApplyContext) => Promise<void>, path?: string) => {
    if (failed.has(p.key) || p.needs?.some((k) => failed.has(k))) return;
    try {
      await (tx as Savepoint).savepoint((sp) => fn(context(p, sp)));
    } catch (e) {
      if (clash(e) || (e as { code?: string }).code === 'prove') throw e;
      const { code = '' } = e as { code?: string };
      const taken = code === 'duplicate' || code === '23505' ? twin(p) : null;
      const known = taken ?? (e instanceof AppError ? textOf(e) : ({ 23505: tr('такое название или значение уже есть'), 23503: tr('это используется в другом месте') } as Record<string, string>)[code]);
      if (!known) throw e;
      // Откат не обещает того, чего не сделает.
      if (path && o.soft) keep.set(path, tr('{path}: останется как сейчас. {known}', { path: changes.find((c) => c.path === path && c.kind === 'remove')?.title ?? titleIn(p, path, nameOf), known }));
      else {
        problems.push({ path: path ?? p.key, text: `${p.title}: ${known}` });
        failed.add(p.key);
      }
    }
  };
  const examples = readExamples(doc.examples);
  let offered: Plan['examples'];
  const rows: Result['rows'] = { added: [], gone: [] };
  if (!problems.length) {
    const active = list.filter((p) => touched.has(p.key));
    for (const p of active) await step(p, (ctx) => p.apply(ctx));
    for (const p of active) if (p.finish) await step(p, (ctx) => p.finish!(ctx));
    if (!problems.length && (examples || o.rows)) {
      // Базы и права к этому времени уже новые: строки появляются под теми правами, которые человек получит.
      const [now, me] = [await openNames(tx), (await loadUser(tx, userId))!];
      const warn: ApplyContext['warn'] = (kind, text, path) => void warnings.push({ kind, text, ...(path ? { path } : {}) });
      try {
        if (examples) {
          const made = await addExamples(tx, me, now, examples, !!o.examples, warn);
          if (made.list.length) offered = made.list;
          rows.added.push(...made.ids);
          changes.push(...made.changes);
        }
        if (o.rows) {
          const undone = await undoExamples(tx, me, now, o.rows, removals.flatMap(([p, path]) => (p.key === 'bases' && path.length === 1 ? path : [])), warn);
          rows.added.push(...undone.back);
          rows.gone.push(...undone.gone);
          changes.push(...undone.changes);
        }
      } catch (e) {
        if (!(e instanceof AppError)) throw e;
        problems.push({ path: 'examples', text: textOf(e) });
      }
    }
    // Сначала исчезает то, что ссылается, потом то, на что ссылались.
    const order = new Map(list.map((p, i) => [p.key, { i, keys: p.single ? [] : byDependency(p.key, before[p.key], Object.keys(before[p.key])) }]));
    const rank = ([p, [key]]: [ConfigPart, string[]]) => order.get(p.key)!.i * 1e6 + order.get(p.key)!.keys.indexOf(key);
    const was = keep.size;
    for (const [p, path] of removals.sort((a, b) => rank(b) - rank(a))) await step(p, (ctx) => p.remove!(ctx, path), [p.key, ...path].join('.'));
    if (keep.size > was) throw new Stuck();
  }
  if (o.deny?.includes('code') && warnings.some((w) => w.kind === 'code')) problems.push({ text: tr('Добавлять и менять код этому ключу не разрешено') });
  if (o.deny?.includes('loss') && warnings.some((w) => w.kind === 'loss')) problems.push({ text: tr('При этом пропадут значения. Такое изменение делает только человек') });

  const cut = (docs: Docs, chosen = touched): Docs => Object.fromEntries([...chosen].map(([key, keys]) => [key, getPart(key)!.single ? docs[key] : Object.fromEntries(Object.entries(docs[key] as Obj).filter(([k]) => keys.includes(k)))]));
  // Для истории важно, что стало на самом деле: вместе с ролью, например, исчезают и её права.
  const now = o.only || problems.length || !changes.length ? before : await readDocs(tx, await openNames(tx));
  const real = new Map<string, string[]>();
  for (const p of list) {
    if (p.single) {
      if (!same(before[p.key], now[p.key])) real.set(p.key, [p.key]);
      continue;
    }
    const keys = new Set([...Object.keys(before[p.key]), ...Object.keys(now[p.key])]);
    const differ = [...keys].filter((k) => !same(before[p.key][k], now[p.key][k]));
    const moved = changes.some((c) => c.path === p.key);
    if (differ.length || moved) real.set(p.key, moved ? [...keys] : differ);
  }
  const stamp = hash({ userId, parts: doc.parts, remove: doc.remove ?? [], publish: o.publish ?? false, deny: o.deny ?? [], before: cut(before), changes, warnings });
  return { plan: { stamp, changes, warnings, problems, ...(offered ? { examples: offered } : {}) }, before: cut(before, real), after: cut(now, real), rows };
}

/** Проверяет, что путь применения целиком лежит в одной транзакции, и держит других применяющих в очереди. */
async function transaction(app: FastifyInstance, raw: Sql, fn: (tx: Db, onEnd: After[]) => Promise<Result>): Promise<Result> {
  // Взаимная блокировка с чужим изменением. Попытка с начала безопасна: отпечаток плана проверится заново.
  for (let left = 3; ; left--) {
    try {
      return await attempt(app, raw, fn);
    } catch (e) {
      if (!clash(e)) throw e;
      if (!left) throw conflict('Пока шло применение, систему всё время кто-то менял. Ничего не изменилось, повторите чуть позже');
      await new Promise((done) => setTimeout(done, 50 + Math.random() * 150));
    }
  }
}
async function attempt(app: FastifyInstance, raw: Sql, fn: (tx: Db, onEnd: After[]) => Promise<Result>): Promise<Result> {
  const onEnd: After[] = [];
  try {
    return (await raw.begin(async (tx) => {
      // Прочитанное не поменяется до конца: правки настройки руками ждут, а работа со строками, заявками и деньгами идёт.
      const tables = [...new Set(['config_keys', ...configParts().flatMap((p) => p.tables ?? [])])].sort();
      await tx`lock table ${tx(tables)} in share row exclusive mode`;
      return fn(tx, onEnd);
    })) as Result;
  } catch (e) {
    if (e instanceof Rollback) return e.result;
    throw e;
  } finally {
    for (const end of onEnd) await end(raw).catch((e) => app.log.error(e));
  }
}

export async function planConfig(app: FastifyInstance, user: SessionUser, doc: unknown, o: RunOptions = {}): Promise<Result> {
  return transaction(app, app.sql, async (tx, onEnd) => {
    throw new Rollback(await samePeople(doc, () => execute(app, tx, user.id, doc, o, onEnd)));
  });
}

export interface ApplyOptions extends RunOptions {
  /** Отпечаток из плана, который человек видел. */
  stamp: string;
  source: ConfigSource;
  /** Имя шаблона, файла или ключа агента. */
  label?: string;
  undoOf?: number;
}
/** Всё или ничего. Возвращает номер записи в истории; null, если менять было нечего. */
/** copies: прежние значения каких полей сохранены для отката, returned: сколько значений вернул этот откат. */
export async function applyConfig(app: FastifyInstance, user: SessionUser, doc: unknown, o: ApplyOptions): Promise<Result & { historyId: number | null; copies: number; returned: number }> {
  let historyId: number | null = null;
  let [copies, returned] = [0, 0];
  const result = await transaction(app, app.sql, async (tx, onEnd) => {
    const r = await samePeople(doc, () => execute(app, tx, user.id, doc, o, onEnd));
    if (r.plan.stamp !== o.stamp) throw conflict('План устарел: систему успели поменять, или документ другой. Сравните заново');
    if (r.plan.problems.length) throw new AppError(422, 'problems', r.plan.problems[0].text);
    if (!r.plan.changes.length) return r;
    const [h] = await tx<{ id: number }[]>`insert into config_history (user_id, source, label, changes, before, after, undo_of, format, examples, examples_gone, lang)
      values (${user.id}, ${o.source}, ${o.label ?? ''}, ${JSON.stringify(r.plan.changes)}::text::json, ${JSON.stringify(r.before)}::text::json, ${JSON.stringify(r.after)}::text::json, ${o.undoOf ?? null}, ${CONFIG_VERSION}, ${r.rows.added}, ${r.rows.gone}, ${lang()}) returning id`;
    historyId = h.id;
    const names = await openNames(tx);
    copies = await linkCopies(tx, h.id, Object.keys({ ...r.before.bases, ...r.after.bases }).flatMap((key) => names.byKey('bases', key)?.id ?? []));
    if (o.undoOf) {
      returned = await returnCopies(tx, o.undoOf);
      await tx`update config_history set undone_by = ${h.id} where id = ${o.undoOf}`;
    }
    await audit(tx, { userId: user.id, action: 'apply', entity: 'config', entityId: String(h.id), title: o.label || tr('Настройка системы'), data: { source: o.source, changes: r.plan.changes.length } });
    return r;
  });
  return { ...result, historyId, copies, returned };
}
