// Каталог процессов: процессы всех готовых шаблонов и общей библиотеки по одному. Человек отвечает, что из его системы имеется в виду,
// и получает черновик в конструкторе. Создаёт всё то же сравнение и применение, что и у документа настройки: одной операцией и с правами человека.
import type { FastifyInstance } from 'fastify';
import { akin, EVERYONE, FRESH, type CatalogAnswers, type CatalogAsk, type CatalogField, type CatalogItem, type CatalogMade, type CatalogNeed, type CatalogOpens, type CatalogOption, type CatalogPlan, type CatalogStart, type Opens } from '@crm/shared/config/catalog';
import { CONFIG_VERSION, HIDDEN, isObj, same, type ConfigDoc, type ConfigSource, type Obj, type Plan, type PlanOptions } from '@crm/shared/config/doc';
import { filterFields, isComputed, isGroup, type Condition, type FieldDef, type Filter, type Json } from '@crm/shared/fields';
import { inEvery, lang, mark, tr } from '@crm/shared/i18n';
import { mainCurrency } from '@crm/shared/money';
import type { ProcessDef } from '@crm/shared/process';
import { companyNames, type BaseGrant, type ProcessGrant } from '@crm/shared/rights';
import type { SlotRules } from '@crm/shared/slots';
import { trDeep } from '@crm/shared/translate';
import { allSteps, requestFields } from '@crm/shared/tree';
import type { SessionUser } from '../../core/access.ts';
import { getAction } from '../../core/actions.ts';
import { bad, missing } from '../../core/errors.ts';
import type { Db } from '../../db.ts';
import { mapDef, type DefWorld } from './def-map.ts';
import { allowed, applyConfig, openNames, planConfig, readContext, readDocs } from './engine.ts';
import { freeKey, freeName, readdress } from './fit.ts';
import { former, isAka, isOtherRole, isStranger, isTheirRole, items, low, matchOptions, pairFields, stepsOf, tongues, type Base, type Field, type Items, type Said } from './kin.ts';
import type { Names } from './names.ts';
import { RECIPES } from './recipes/index.ts';
import { getPart } from './registry.ts';
import { beginning, dutiesOf, story, type StoryWorld } from './story.ts';
import { SHARED } from './templates/common.ts';
import { BUILTIN } from './templates/index.ts';
import { look, plain, run, work, type Ask, type Shelf } from './templates/kit.ts';

/** Откуда взят процесс: разделы шаблона или книги и чьё каждое поле. */
interface Source {
  parts: Obj;
  bases: Record<string, Base>;
  owner: Map<string, string>;
  /** Как место названо на каждом языке. */
  said: Said;
}
interface Entry {
  item: CatalogItem;
  source: Source;
  proc: Obj & { name: string; about: string; icon: string; kind: string; def: ProcessDef };
  asks: Record<string, Ask>;
  hands: Record<string, string[]>;
  every: boolean;
  /** Что завести, чтобы процесс заработал. */
  first: string;
  /** Кнопку нажимает сама система. */
  self: boolean;
}

// ——— Полка ———

const split = (address: string): [string, string] => [address.slice(0, address.indexOf('.')), address.slice(address.indexOf('.') + 1)];
const thing = (parts: Obj, address: string): Obj | undefined => { const [part, key] = split(address); return Object.hasOwn(parts, part) && Object.hasOwn(items(parts, part), key) ? items(parts, part)[key] : undefined; };
/** Как объекты названы в рассказе о процессе: роль это тот, кто делает, поэтому она без кавычек. */
const called = (parts: Obj) => (address: string): string => {
  const name = String(thing(parts, address)?.name ?? '');
  return !name || address.startsWith('roles.') ? name : tr('«{name}»', { name });
};
const asField = (id: string, { base, ...f }: Field) => ({ ...f, id, ...(base ? { linkBaseId: base } : {}) }) as unknown as FieldDef;
const tale = (source: Source): StoryWorld => ({ name: called(source.parts), field: (key) => { const b = source.owner.get(key); return b ? asField(key, source.bases[b].fields[key]) : undefined; } });

function sourceOf(make: () => Obj): Source {
  const parts = trDeep(plain(make())) as Obj;
  const bases = items(parts, 'bases') as Record<string, Base>;
  return { parts, bases, said: tongues(() => trDeep(plain(make())) as Obj), owner: new Map(Object.entries(bases).flatMap(([key, b]) => Object.keys(b.fields).map((f) => [f, key] as const))) };
}
let kept: { of: string; list: Map<string, Entry> } | null = null;
/** Сначала библиотека, потом шаблоны. Один и тот же процесс стоит на полке один раз и помнит, в каких шаблонах он есть. */
export function shelf(): Map<string, Entry> {
  const of = `${lang()} ${mainCurrency()}`;
  if (kept?.of === of) return kept.list;
  const list = new Map<string, Entry>();
  const put = (make: () => Obj, from: { id: string; name: string; words: string } | null, words?: Record<string, string>) => {
    const source = sourceOf(make);
    const near = from ? inEvery(() => tr(from.words)).join(' ') : '';
    for (const [key, shelfed] of Object.entries(items(make(), 'processes'))) {
      const { group, gain, asks = {}, hands = {}, every = false, first, self } = shelfed as Shelf;
      if (!group) continue;
      const proc = items(source.parts, 'processes')[key] as Entry['proc'];
      const known = list.get(key) ?? [...list.values()].find((e) => same(e.proc.def, proc.def));
      if (known && same(known.proc.def, proc.def)) {
        if (from) Object.assign(known.item, { from: [...known.item.from, tr(from.name)], near: `${known.item.near ?? ''} ${near}`.trim() });
        continue;
      }
      const id = known ? `${from?.id ?? 'book'}_${key}`.replaceAll('-', '_') : key;
      const world = tale(source);
      list.set(id, {
        source, proc, asks: trDeep(asks), hands, every, first: first ? tr(first) : '', self: !!self,
        item: {
          id, group, name: proc.name, about: gain ? tr(gain) : proc.about, icon: proc.icon, start: self ? tr(self) : beginning(proc.def, world), steps: story(proc.def, world), from: from ? [tr(from.name)] : [],
          words: inEvery(() => `${tr(String(shelfed.name))} ${tr(words?.[key] ?? (shelfed as Shelf).words ?? '')}`).join(' '), ...(near ? { near } : {}),
        },
      });
    }
  };
  for (const b of RECIPES) put(b.parts, null, b.words);
  for (const b of BUILTIN) if (!b.hidden) put(b.parts, b);
  kept = { of, list };
  return list;
}
export const listCatalog = (): CatalogItem[] => [...shelf().values()].map((e) => e.item);
export function entryOf(id: string): Entry {
  const e = shelf().get(id);
  if (!e) throw missing('Такого процесса в каталоге нет');
  return e;
}

// ——— Числа, которые у каждого свои ———

/** Где стоит число: сначала start, шаг или поле формы, дальше путь внутри него. */
function spot(def: ProcessDef, at: string): { box: Record<string, number | string>; key: string } {
  const [head, ...path] = at.split('.');
  let box: unknown = head === 'start' ? def.start : (allSteps(def.steps).find((s) => s.id === head) ?? requestFields(def).find((f) => f.id === head));
  for (const k of path.slice(0, -1)) box = (box as Obj | undefined)?.[k];
  const key = path.at(-1)!;
  if (!['number', 'string'].includes(typeof (box as Obj | undefined)?.[key])) throw new Error(`Каталог: в процессе нет места ${at}`);
  return { box: box as Record<string, number | string>, key };
}
const LIMIT = { number: 3650, money: 999_999_999, time: 0 };
/** Процесс с ответами человека вместо обычных чисел. */
function numbered({ proc, asks }: Entry, given: NonNullable<CatalogAnswers['numbers']>): { def: ProcessDef; asks: CatalogAsk[] } {
  for (const key of Object.keys(given)) if (!Object.hasOwn(asks, key)) throw bad(tr('Процессу «{name}» не нужно «{ref}»', { name: proc.name, ref: key }));
  const def = structuredClone(proc.def);
  const list = Object.entries(asks).map(([key, { name, hint = '', at, kind = 'number', min = 0, max = LIMIT[kind] }]): CatalogAsk => {
    const places = [at].flat().map((x) => spot(def, x));
    const value = given[key] ?? places[0].box[places[0].key];
    if (kind === 'time') { if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(value))) throw bad(tr('«{name}»: напишите время, например 09:30', { name })); }
    else if (typeof value !== 'number' || !(value >= min && value <= max) || (kind === 'number' && !Number.isInteger(value))) throw bad(kind === 'money' ? tr('«{name}»: напишите сумму от {min} до {max}', { name, min, max }) : tr('«{name}»: напишите целое число от {min} до {max}', { name, min, max }));
    for (const x of places) x.box[x.key] = value;
    return { key, name, hint, kind, value, min, max };
  });
  return { def, asks: list };
}

// ——— Что нужно процессу и что из этого у компании уже есть ———

/** Порядок вопросов и их названия. Остальное (наборы курсов, калькуляторы) спрашивается следом под именем раздела. */
const ONE: Record<string, string> = {
  bases: mark('База'), roles: mark('Роль'), categories: mark('Статья'), accounts: mark('Счёт'), papers: mark('Шаблон документа'), mailboxes: mark('Почтовый ящик'), processes: mark('Процесс'), kinds: mark('Вид процессов'),
};
const ORDER = Object.keys(ONE);

interface Here {
  names: Names;
  docs: Record<string, Items>;
  /** Право менять раздел у этого человека есть. */
  may: (part: string) => boolean;
  /** Что из раздела человек видит в конструкторе. */
  open: (part: string) => string[];
  /** Роли, в которых кто-то есть. */
  staffed: Set<string>;
}
async function survey(db: Db, user: SessionUser, parts: Obj): Promise<Here> {
  const names = await openNames(db);
  const docs = (await readDocs(db, names, (key) => key in parts || ['bases', 'roles', 'rights', 'processes', 'kinds'].includes(key))) as Record<string, Items>;
  const only = companyNames(user.access);
  const accounts = only ? new Set((await db<{ id: string }[]>`select id from accounts where company_id = any(${only}::uuid[])`).map((a) => names.key('accounts', a.id))) : null;
  const flows = new Set(await getPart('processes')!.visible!(readContext(db, names), user));
  const busy = await db<{ id: string }[]>`select distinct x.role_id as id from user_roles x join users u on u.id = x.user_id where u.status = 'active'`;
  return {
    names, docs, staffed: new Set(busy.flatMap((r) => names.key('roles', r.id) ?? [])),
    may: (part) => !!getPart(part) && allowed(user, getPart(part)!),
    open: (part) => Object.keys(docs[part] ?? {}).filter((k) => (part === 'accounts' ? !accounts || accounts.has(k) : part === 'processes' ? flows.has(k) : true)),
  };
}

interface Need extends CatalogNeed {
  key: string;
}
interface Choice {
  needs: Need[];
  /** Адрес в шаблоне → ключ своего, FRESH или пусто. */
  use: Map<string, string>;
  /** Поле в шаблоне → ключ своего, FRESH или пусто. */
  fields: Map<string, string>;
  /** Поле в шаблоне → его варианты в своём списке. */
  options: Map<string, Map<string, string>>;
  /** Поле в шаблоне → варианты, которых в своём списке нет. */
  added: Map<string, { id: string; label: string }[]>;
  /** То же, когда менять базу человеку нельзя: в черновике останется вариант, которого нет, и проверка его назовёт. */
  lacking: Map<string, { id: string; label: string }[]>;
}

const TOKEN = /[a-zA-Z][a-zA-Z0-9_]*(?:\.[a-z][a-z0-9_]*)?/g;
/** Адреса и поля, которые названы в куске документа. */
function namedIn(source: Source, v: unknown): { refs: string[]; fields: string[] } {
  const text = JSON.stringify(v ?? null);
  const refs = [...text.matchAll(/(?<![\w.])([a-zA-Z]+)\.([a-z][a-z0-9_]*)/g)].map((m) => m[0]).filter((a) => thing(source.parts, a));
  const fields = [...text.matchAll(TOKEN)].flatMap((m) => m[0].split('.')).filter((f) => source.owner.has(f));
  return { refs: [...new Set(refs)], fields: [...new Set(fields)] };
}
/** Годится ли своё поле вместо поля шаблона. linked: своя база, куда должна вести связь. */
function suits(f: Field, mine: Field, linked: string | null): boolean {
  if (f.type === 'formula' || mine.type === 'formula') return f.type === mine.type && (f.resultType ?? 'number') === (mine.resultType ?? 'number');
  if (f.type === 'link') return mine.type === 'link' && linked !== null && mine.base === linked;
  if (f.type === 'text' || f.type === 'long') return mine.type === 'text' || mine.type === 'long';
  if (f.type === 'phone' || f.type === 'email' || f.type === 'url') return mine.type === f.type || mine.type === 'text';
  return mine.type === f.type;
}

/**
 * Похожее своё. Пусто: такого нет, и лучше спросить. Узнаётся по следам шаблона или по названию; одних полей мало: имя, телефон и почта есть
 * и у поставщиков, поэтому на такую базу каталог только показывает (maybe).
 */
function likely(here: Here, source: Source, part: string, key: string, wanted: Set<string>, busy: Set<string>): { value: string; maybe?: string } {
  const x = items(source.parts, part)[key];
  const mine = here.docs[part] ?? {};
  const list = here.open(part).filter((k) => !busy.has(k));
  const name = (k: string) => low(mine[k].name);
  const names = source.said(part, key, 'name');
  const old = former(`${part}.${key}`).map((a) => split(a)[1]);
  const only = (found: string[]) => (found.length === 1 ? found[0] : undefined);
  if (part === 'bases') {
    const b = source.bases[key];
    const own = (k: string) => mine[k] as unknown as Base;
    const known = [key, ...old].find((k) => list.includes(k) && (key === 'staff' || Object.keys(b.fields).some((f) => [f, ...former(f)].some((w) => w in own(k).fields))));
    // Ключ мог быть занят, когда базу создавали: тогда её выдают поля.
    const mark = known ?? (key === 'staff' ? undefined : list.find((k) => k !== 'staff' && Object.keys(b.fields).some((f) => f in own(k).fields)));
    if (mark || key === 'staff') return { value: mark ?? '' };
    // База с полями другого шаблона это его база. Одинаковое название спорит с этим, но не у общих баз: «Клиенты» P2P не покупатели.
    const same = (k: string) => names.includes(name(k));
    const near = list.filter((k) => k !== 'staff');
    const free = near.filter((k) => !isStranger(key, own(k)) || (same(k) && !SHARED.includes(key)));
    // Одно нужное поле ни о чём не говорит: название есть у любой строки. Тогда базу сравнивают целиком.
    const asked = [...wanted].filter((f) => f in b.fields);
    const whole = asked.length < 2;
    const looks = whole ? Object.keys(b.fields) : asked;
    const met = (k: string, looked = looks) => {
      const title = own(k).fields[own(k).title ?? '']?.type;
      return looked.filter((f) => (f === b.title && title === 'text') || Object.values(own(k).fields).some((y) => y.type === b.fields[f].type && (y.type === 'phone' || y.type === 'email' || source.said('bases', key, 'fields', f, 'name').some((n) => akin(y.name, n))))).length;
    };
    const enough = (k: string) => met(k) * 2 >= looks.length || (whole && met(k) >= 3);
    // «Наши клиенты» это «Клиенты», а «Оплаты» не «Счета для оплаты»: своё название может быть длиннее, но не короче. Похожих две: пусть выберет человек.
    const value = free.find(same) ?? only(free.filter((k) => names.some((n) => akin(n, name(k)) && name(k).length > n.length) && enough(k)));
    if (value) return { value };
    // Похожая база одна и та же у любого процесса, сколько бы полей он ни назвал.
    const close = near.find(same) ?? free.filter((k) => (looks.length > 1 && met(k) * 4 >= looks.length * 3) || met(k, Object.keys(b.fields)) >= 3).sort((p, q) => met(q) - met(p))[0];
    return { value: '', ...(close ? { maybe: String(mine[close].name) } : {}) };
  }
  if (part === 'roles') {
    const free = list.filter((k) => !mine[k].admin);
    const real = [key, ...old, ...free.filter((k) => /_\d+$/.test(k) && k.startsWith(`${key}_`))].find((k) => free.includes(k) && isTheirRole(k, key, names, here.docs));
    const value = real ?? free.find((k) => names.includes(name(k))) ?? only(free.filter((k) => !isOtherRole(key, name(k)) && names.some((n) => akin(name(k), n))));
    const close = value ? undefined : free.find((k) => isAka(key, name(k)));
    return { value: value ?? '', ...(close ? { maybe: String(mine[close].name) } : {}) };
  }
  const fit = list.filter((k) => part !== 'categories' || mine[k].kind === x.kind);
  // «Прочие расходы» по одному слову не похожи ни на что: статьи и остальное узнаются только по целому названию. Счёт бывает один, тогда выбирать не из чего.
  return { value: fit.find((k) => k === key) ?? fit.find((k) => names.includes(name(k))) ?? (part === 'accounts' ? only(fit) : undefined) ?? '' };
}

/** Вопросы, похожее своё и ответы человека вместе. Ответ открывает новые вопросы: новая база потянет за собой свои связи. */
function choose(e: Entry, here: Here, a: CatalogAnswers, offer: boolean): Choice {
  const { source, proc } = e;
  const begin = namedIn(source, { def: proc.def, kind: proc.kind });
  const refs = new Set(begin.refs);
  const wanted = new Set(begin.fields);
  const uses = JSON.stringify(proc.def);
  const used = (id: string) => uses.includes(`"${id}"`);
  const use = new Map<string, string>();
  const fields = new Map<string, string>();
  const options: Choice['options'] = new Map();
  const added: Choice['added'] = new Map();
  const lacking: Choice['lacking'] = new Map();
  const maybe = new Map<string, string>();
  /** Ответ это ключ своего объекта, его название, «+» или пусто. */
  const answer = (given: string, list: CatalogOption[], what: string): string => {
    const v = given.trim();
    const hit = v === '' || v === FRESH ? v : (list.find((o) => o.value === v || o.value === split(v)[1]) ?? list.find((o) => low(o.label) === low(v)))?.value;
    if (hit === undefined) throw bad(tr('«{what}»: варианта «{given}» нет. Можно выбрать: {list}', { what, given: v, list: list.map((o) => o.label).join(', ') || tr('пока нечего') }));
    return hit;
  };
  for (const ref of Object.keys(a.use ?? {})) if (!thing(source.parts, ref)) throw bad(tr('Процессу «{name}» не нужно «{ref}»', { name: proc.name, ref }));
  for (const ref of Object.keys(a.open ?? {})) if (!thing(source.parts, ref) || !ref.startsWith('roles.')) throw bad(tr('Процессу «{name}» не нужно «{ref}»', { name: proc.name, ref }));
  for (const f of Object.keys(a.fields ?? {})) if (!source.owner.has(f)) throw bad(tr('Процессу «{name}» не нужно «{ref}»', { name: proc.name, ref: f }));
  const listOf = (part: string, key: string): CatalogOption[] => {
    const x = items(source.parts, part)[key];
    return here.open(part).filter((k) => part !== 'categories' || here.docs[part][k].kind === x.kind).map((k) => ({ value: k, label: String(here.docs[part][k].name ?? k) }));
  };
  const rank = (ref: string) => { const i = ORDER.indexOf(split(ref)[0]); return i < 0 ? ORDER.length : i; };

  // ——— Объекты ———
  for (let grown = true; grown;) {
    grown = false;
    for (const f of [...wanted]) {
      const base = source.owner.get(f)!;
      const x = source.bases[base].fields[f];
      for (const r of [`bases.${base}`, ...(x.type === 'link' && x.base ? [x.base] : [])]) if (!refs.has(r) && thing(source.parts, r)) { refs.add(r); grown = true; }
    }
    use.clear();
    const busy = new Map<string, Set<string>>();
    for (const [ref, v] of Object.entries(a.use ?? {})) if (v && v !== FRESH) { const [part] = split(ref); if (!busy.has(part)) busy.set(part, new Set()); busy.get(part)!.add(v); }
    for (const ref of [...refs].sort((x, y) => rank(x) - rank(y))) {
      const [part, key] = split(ref);
      const given = a.use?.[ref];
      if (!busy.has(part)) busy.set(part, new Set());
      const found = given === undefined ? likely(here, source, part, key, wanted, busy.get(part)!) : null;
      const v = found ? found.value || (here.may(part) ? FRESH : '') : answer(given!, listOf(part, key), String(thing(source.parts, ref)!.name));
      if (found?.maybe) maybe.set(ref, found.maybe);
      else maybe.delete(ref);
      if (part === 'kinds' && !v) throw bad('Выберите вид процессов: без него процесс не создать');
      use.set(ref, v);
      if (v !== FRESH && v) busy.get(part)!.add(v);
      // Новое приносит с собой то, на что само опирается. Поля новой базы лягут целиком, но их связи вопросов не добавляют.
      if (v === FRESH && part !== 'bases' && part !== 'roles') {
        const more = namedIn(source, thing(source.parts, ref));
        for (const r of more.refs) if (!refs.has(r)) { refs.add(r); grown = true; }
        for (const f of more.fields) if (!wanted.has(f)) { wanted.add(f); grown = true; }
      }
    }

    // ——— Поля ———
    fields.clear();
    for (const [ref, v] of use) {
      const [part, key] = split(ref);
      if (part !== 'bases') continue;
      const b = source.bases[key];
      const asked = Object.keys(b.fields).filter((f) => wanted.has(f));
      const own = v && v !== FRESH ? (here.docs.bases[v] as unknown as Base) : null;
      const gone = new Set<string>();
      for (const f of asked) {
        const given = a.fields?.[f];
        if (own && given !== undefined) { const hit = answer(given, Object.entries(own.fields).filter(([, y]) => suits(b.fields[f], y, mineOf(use, b.fields[f].base))).map(([k, y]) => ({ value: k, label: y.name })), b.fields[f].name); fields.set(f, hit); gone.add(hit); }
      }
      const rest = asked.filter((f) => !fields.has(f));
      const pairs = own ? pairFields(rest.map((f) => ({ key: f, type: b.fields[f].type, names: source.said('bases', key, 'fields', f, 'name'), title: f === b.title })), own, (f, y) => suits(b.fields[f], y, mineOf(use, b.fields[f].base)), gone) : null;
      for (const f of rest) fields.set(f, pairs ? (pairs.get(f) ?? (here.may('bases') ? FRESH : '')) : v === FRESH ? FRESH : '');
      // Правила новой базы смотрят в соседние: сколько длится услуга, кто её делает, какой товар ещё продаётся. У своей базы таких полей может не быть.
      if (v === FRESH) for (const x of Object.values(b.fields)) for (const f of outer(source, key, x)) {
        const other = `bases.${source.owner.get(f)!}`;
        if (wanted.has(f) || (!refs.has(other) && !likely(here, source, 'bases', split(other)[1], new Set(), new Set()).value)) continue;
        wanted.add(f);
        grown = true;
      }
      // Новое поле может опираться на соседние: формула на свои числа, показ по условию на своё «да».
      for (const f of asked) {
        if (fields.get(f) !== FRESH) continue;
        for (const x of namedIn(source, { ...b.fields[f], base: undefined }).fields) if (!wanted.has(x)) { wanted.add(x); grown = true; }
        // К кому можно записаться, решают роли: без них свободного времени не будет ни у кого.
        for (const r of namedIn(source, (b.fields[f] as { slot?: unknown }).slot).refs) if (r.startsWith('roles.') && !refs.has(r)) { refs.add(r); grown = true; }
      }
    }
  }

  // ——— Списки ———
  for (const [f, k] of fields) {
    const b = source.bases[source.owner.get(f)!];
    const to = use.get(`bases.${source.owner.get(f)!}`);
    if (!b.fields[f].options || !k || k === FRESH || !to || to === FRESH) continue;
    const m = matchOptions(b.fields[f].options!.filter((o) => used(o.id)), (here.docs.bases[to] as unknown as Base).fields[k], (id) => source.said('bases', source.owner.get(f)!, 'fields', f, 'options', id, 'label'));
    options.set(f, m.pairs);
    if (m.add.length) (here.may('bases') ? added : lacking).set(f, m.add);
  }

  const world = tale(source);
  const needs = [...use].map(([ref, value]): Need => {
    const [part, key] = split(ref);
    const x = thing(source.parts, ref)!;
    const b = part === 'bases' ? source.bases[key] : null;
    const own = b && value && value !== FRESH ? (here.docs.bases[value] as unknown as Base) : null;
    return {
      ref, key, part, title: ONE[part] ? tr(ONE[part]) : getPart(part)!.title, name: String(x.name ?? key), about: String(x.about ?? ''), why: part === 'roles' ? dutiesOf(proc.def, ref, world) : [], value, options: listOf(part, key), may: here.may(part), must: part === 'kinds', ...(maybe.has(ref) ? { maybe: maybe.get(ref) } : {}),
      ...(b ? {
        whole: Object.values(b.fields).map((f) => f.name),
        fields: own ? Object.keys(b.fields).filter((f) => fields.has(f)).map((f): CatalogField => ({
          key: f, name: b.fields[f].name, type: b.fields[f].type, value: fields.get(f)!, added: (added.get(f) ?? []).map((o) => o.label),
          options: Object.entries(own.fields).filter(([, y]) => suits(b.fields[f], y, mineOf(use, b.fields[f].base))).map(([k, y]) => ({ value: k, label: y.name })),
        })) : [],
      } : {}),
    };
  });
  for (const n of needs) { const opens = n.part === 'roles' ? lacks(e, here, needs, n, a.open?.[n.ref], offer) : null; if (opens) n.opens = opens; }
  return { needs, use, fields, options, added, lacking };
}
/** Поля соседних баз, которые названы в правилах поля: запись на время, бронь и условие на строки для выбора. */
const outer = (source: Source, base: string, x: Field): string[] => namedIn(source, { slot: x.slot, stay: x.stay, where: x.type === 'link' ? x.where : undefined }).fields.filter((f) => source.owner.get(f) !== base);
type Granted = Record<string, { view?: string; edit?: string; start?: boolean; watch?: string }> | undefined;
/** Чего своя роль в этом процессе не увидит. Новая роль получает всё нужное сразу, администратору открывать нечего. asked: ответ человека, offer: предложить открыть процесс, если он ещё не ответил. */
function lacks(e: Entry, here: Here, needs: Need[], n: Need, asked: Opens[] | undefined, offer: boolean): CatalogOpens | null {
  if (!n.value || n.value === FRESH || here.docs.roles[n.value].admin) return null;
  const has = here.docs.rights?.[n.value] ?? {};
  const flow = flowOf(here, n.value, needs);
  const process = !flow || (!flow.start && (flow.watch ?? 'none') === 'none');
  const closed = needs.filter((b) => {
    if (b.part !== 'bases' || !b.value || (process && b.value === FRESH)) return false;
    const g = (has.bases as Granted)?.[b.value === FRESH ? '*' : b.value] ?? (has.bases as Granted)?.['*'];
    return (g?.view ?? 'none') === 'none' || (!!e.hands[n.key]?.includes(b.key) && g!.edit !== 'all');
  });
  if (!process && !closed.length) return null;
  const may = here.may('rights');
  const now = may ? (asked ?? (offer ? ['process' as const] : [])).filter((x) => (x === 'process' ? process : closed.length > 0)) : [];
  return { may, process, bases: closed.map((b) => (b.value === FRESH ? b.name : String(here.docs.bases[b.value].name))), now };
}
/** Что роль может с процессами этого вида и без каталога. */
function flowOf(here: Here, role: string, needs: Need[]) {
  const kinds = here.docs.rights?.[role]?.kinds as Granted;
  const kind = needs.find((x) => x.part === 'kinds')?.value;
  return (kind && kind !== FRESH ? kinds?.[kind] : undefined) ?? kinds?.['*'];
}
/** Право на новый процесс поверх того, что роль уже может: смотреть она меньше не станет. */
const opened = (was: NonNullable<Granted>[string] | undefined): ProcessGrant => ({ ...run('own'), ...(was?.watch && was.watch !== 'none' ? { watch: was.watch as ProcessGrant['watch'] } : {}), ...((was as { edit?: boolean } | undefined)?.edit ? { edit: true } : {}) });
/** Кому процесс откроют кнопкой, а кто запустит его и так. */
function starters(e: Entry, here: Here, needs: Need[], given: string[] | undefined, offer: boolean): CatalogStart | null {
  if (e.proc.def.start.kind !== 'button' || e.self) return null;
  const may = here.may('rights');
  const part = needs.filter((n) => n.part === 'roles');
  const all = Object.keys(here.docs.roles).filter((k) => !here.docs.roles[k].admin);
  const can = new Set(all.filter((k) => flowOf(here, k, needs)?.start || part.some((n) => n.value === k && n.opens?.now.includes('process'))));
  const find = (v: string) => all.find((k) => k === v || `roles.${k}` === v) ?? all.find((k) => low(here.docs.roles[k].name) === low(v));
  const named = given?.map((v) => { const k = v === EVERYONE ? v : find(v); if (!k) throw bad(tr('Роли «{name}» нет', { name: v })); return k; }) ?? (offer && e.every ? [EVERYONE] : []);
  return {
    may, every: e.every, ready: [...part.filter((n) => n.value === FRESH).map((n) => n.name), ...[...can].map((k) => String(here.docs.roles[k].name))],
    options: all.filter((k) => !can.has(k)).map((k) => ({ value: k, label: String(here.docs.roles[k].name) })), value: may ? [...new Set(named)].filter((k) => !can.has(k)) : [],
  };
}
/** Адрес своей базы, которую выбрали вместо базы шаблона. */
const mineOf = (use: Map<string, string>, ref: string | undefined): string | null => { const v = ref ? use.get(ref) : undefined; return v && v !== FRESH ? `bases.${v}` : null; };

// ——— Документ ———

interface Built {
  doc: ConfigDoc;
  key: string;
  name: string;
  blanks: string[];
  notes: string[];
}
function build(e: Entry, here: Here, c: Choice, a: CatalogAnswers, start: CatalogStart | null): Built {
  const { source, proc } = e;
  const { names, docs } = here;
  const parts: Record<string, Items> = {};
  const put = (part: string, key: string, x: Obj) => { (parts[part] ??= {})[key] = x; };
  const blanks: string[] = [];
  const taken = (part: string, where?: (x: Obj) => boolean) => (name: string) => [...Object.values(docs[part] ?? {}), ...Object.values(parts[part] ?? {})].some((x) => low(x.name) === low(name) && (!where || where(x)));
  const wanted = a.name?.trim() || proc.name;
  const name = a.name?.trim() ? wanted : freeName(proc.name, taken('processes'), tr('из каталога'), 120);

  /** Поля, которые нужны самому процессу. Остальные спрашивают ради правил новой базы: без них она просто проще. */
  const uses = new Set(namedIn(source, proc.def).fields);
  /** Адрес или поле шаблона → своё. */
  const swap = new Map<string, string>();
  const lost: string[] = [];
  for (const n of c.needs) {
    if (!n.value) { lost.push(n.ref); blanks.push(tr('{title} «{name}»', { title: n.title, name: n.name })); continue; }
    const to = n.value === FRESH ? freeKey(names, n.part, n.key) : n.value;
    if (to !== n.key) swap.set(n.ref, `${n.part}.${to}`);
  }
  for (const [f, k] of c.fields) {
    const base = source.owner.get(f)!;
    if (k && k !== FRESH) { if (k !== f) swap.set(f, k); }
    else if (!k && c.use.get(`bases.${base}`)) {
      // Поле с таким же ключом в базе может быть, а человек сказал оставить пустым. Ключ, которого нет, проверка назовёт сама.
      const own = (docs.bases[c.use.get(`bases.${base}`)!] as unknown as Base).fields;
      let none = `${f}_none`;
      while (none in own) none += '_';
      swap.set(f, none);
      if (uses.has(f)) blanks.push(tr('Поле «{field}» базы «{base}»', { field: source.bases[base].fields[f].name, base: source.bases[base].name }));
    }
  }
  for (const [f, list] of c.lacking) for (const o of list) blanks.push(tr('Вариант «{option}» в поле «{field}»', { option: o.label, field: source.bases[source.owner.get(f)!].fields[f].name }));
  /** На месте того, что оставили пустым, стоит HIDDEN: в черновике это место не заполнено, и «Проверить» приведёт к нему. */
  const empty = (v: unknown): unknown => {
    if (!lost.length) return v;
    if (typeof v === 'string') return lost.some((r) => v === r || v === `role:${r}` || v.startsWith(`${r}.`)) ? HIDDEN : v;
    // Роль без ответа уходит и из правила «кому видно»: там она записана строкой { who: 'role:roles.doctor' }.
    if (Array.isArray(v)) return v.map(empty).filter((x) => x !== HIDDEN && !(isObj(x) && x.who === HIDDEN));
    if (!isObj(v)) return v;
    return Object.fromEntries(Object.entries(v).flatMap(([k, x]) => { const y = empty(x); return k === 'same' && y === HIDDEN ? [] : [[k, y]]; }));
  };
  const mine = <T>(v: T): T => readdress(empty(v) as T, swap);

  // ——— Базы ———
  const linkTo = (f: Field): string | null => {
    if (!f.base) return null;
    const v = c.use.get(f.base);
    if (v !== undefined) return v || null;
    const [, key] = split(f.base);
    return likely(here, source, 'bases', key, new Set(), new Set()).value || null;
  };
  const notes: string[] = [];
  /** Есть ли поле соседней базы там, куда смотрит правило. */
  const there = (f: string): boolean => {
    const at = source.owner.get(f)!;
    const to = linkTo({ base: `bases.${at}` } as Field);
    return to === FRESH || (!!to && (c.fields.has(f) ? !!c.fields.get(f) : f in (docs.bases[to] as unknown as Base).fields));
  };
  /** Правила поля без того, на что смотреть не на что. О каждом таком месте человек узнаёт до создания. */
  const eased = (base: string, f: Field): Field => {
    const lost = new Set(outer(source, base, f).filter((x) => !there(x)));
    if (!lost.size) return f;
    for (const x of lost) notes.push(tr('Правила поля «{field}» в базе «{base}» будут проще: в базе «{other}» нет поля «{name}»', { field: f.name, base: source.bases[base].name, other: source.bases[source.owner.get(x)!].name, name: source.bases[source.owner.get(x)!].fields[x].name }));
    const cut = (w: Filter | undefined): Filter | undefined => {
      const items = w?.items.flatMap((x): (Condition | Filter)[] => (isGroup(x) ? [cut(x) ?? []].flat() : outer(source, base, { type: 'link', where: { items: [x] } } as unknown as Field).some((y) => lost.has(y)) ? [] : [x]));
      return items?.length ? { ...w!, items } : undefined;
    };
    const { slot, stay, where, ...rest } = f as Field & { slot?: SlotRules; stay?: { where?: Filter }; where?: Filter };
    const who = slot?.serviceWho?.filter((x) => !lost.has(x));
    return {
      ...rest, ...(slot ? { slot: { ...slot, serviceMinutes: lost.has(slot.serviceMinutes ?? '') ? undefined : slot.serviceMinutes, serviceWho: who?.length ? who : undefined, where: cut(slot.where) } } : {}),
      ...(stay ? { stay: { ...stay, where: cut(stay.where) } } : {}), ...(f.type === 'link' ? { where: cut(where) } : where ? { where } : {}),
    } as Field;
  };
  /** Поле новой или дополненной базы. null: без базы, которой нет, ему нечего показать. */
  const fresh = (base: string, from: Field): Field | null => {
    const f = eased(base, from);
    const { people, ...rest } = f as Field & { people?: unknown; slot?: { roles?: string[] } };
    if (rest.slot?.roles) rest.slot = { ...rest.slot, roles: rest.slot.roles.filter((r) => c.use.get(r)) };
    if (f.type === 'link') {
      const to = linkTo(f);
      if (!to) return null;
      return { ...mine(rest as Field), base: to === FRESH ? (swap.get(f.base!) ?? f.base!) : `bases.${to}` };
    }
    const roles = namedIn(source, people).refs;
    return { ...mine(rest as Field), ...(people && roles.every((r) => c.use.get(r)) ? { people: mine(people) } : {}) } as Field;
  };
  for (const n of c.needs.filter((x) => x.part === 'bases' && x.value)) {
    const b = source.bases[n.key];
    const key = n.value === FRESH ? split(swap.get(n.ref) ?? n.ref)[1] : n.value;
    const own = n.value === FRESH ? null : (docs.bases[n.value] as unknown as Base);
    const add: Record<string, Field> = {};
    for (const [f, x] of Object.entries(b.fields)) {
      if (own ? c.fields.get(f) !== FRESH : false) continue;
      const ready = fresh(n.key, x);
      if (ready) add[f] = own ? { ...ready, name: freeName(x.name, (t) => [...Object.values(own.fields), ...Object.values(add)].some((y) => low(y.name) === low(t)), proc.name) } : ready;
    }
    // Без убранного поля не живут формула, показ по условию и вид, которые на него опираются.
    const has = (v: unknown) => namedIn(source, v).fields.every((f) => source.owner.get(f) !== n.key || f in add || (own && c.fields.get(f)));
    // Число и значение из связанной базы считать не из чего, если там такого поля нет.
    const seen = (x: Field) => !['lookup', 'rollup'].includes(x.type) || namedIn(source, { ...x, base: undefined }).fields.every((f) => {
      const at = source.owner.get(f)!;
      if (at === n.key) return true;
      const to = linkTo({ base: `bases.${at}` } as Field);
      return to === FRESH || (!!to && (!!c.fields.get(f) || f in (docs.bases[to] as unknown as Base).fields));
    });
    for (let again = true; again;) {
      again = false;
      for (const [f, x] of Object.entries(b.fields)) if (f in add && !(has({ ...x, base: undefined }) && seen(x))) { delete add[f]; again = true; }
    }
    const patch: Obj = { ...(Object.keys(add).length ? { fields: add } : {}) };
    for (const [f, list] of c.added) if (own && source.owner.get(f) === n.key) patch.fields = { ...(patch.fields as object), [c.fields.get(f)!]: { options: [...own.fields[c.fields.get(f)!].options!, ...list] } };
    if (!own) {
      const views = Object.fromEntries(Object.entries(b.views ?? {}).filter(([, v]) => has(v)));
      put('bases', key, { ...b, views, ...patch, name: freeName(b.name, taken('bases'), proc.name) });
      n.whole = Object.values(add).map((f) => f.name);
    } else if (Object.keys(patch).length) put('bases', key, patch);
  }

  // ——— Остальное новое ———
  const key = freeKey(names, 'processes', e.item.id);
  const at = (n: Need) => split(swap.get(n.ref) ?? n.ref)[1];
  /** Что шаблон прячет от роли в этой базе, ей не открывается и здесь: прораб не увидит, сколько платит заказчик. */
  const shut = (role: string, b: Need): string[] => {
    const own = b.value === FRESH ? null : (docs.bases[b.value] as unknown as Base);
    const there: Record<string, unknown> = { ...own?.fields, ...(parts.bases?.[own ? b.value : at(b)]?.fields as Record<string, Field> | undefined) };
    const rights = source.parts.rights as Record<string, { bases?: Record<string, { hidden?: string[] }> }> | undefined;
    return (rights?.[role]?.bases?.[b.key]?.hidden ?? []).map((f) => { const to = own ? c.fields.get(f) : f; return !to || to === FRESH ? f : to; }).filter((f) => f in there && f !== own?.title);
  };
  const basesOf = (n: Need, which: (b: Need) => boolean) => Object.fromEntries(c.needs.filter((y) => y.part === 'bases' && y.value && which(y)).map((y) => [y.value === FRESH ? at(y) : y.value, { ...(e.hands[n.key]?.includes(y.key) ? work : look), hidden: shut(n.key, y) }]));
  for (const n of c.needs.filter((x) => x.value === FRESH && x.part !== 'bases')) {
    const x = thing(source.parts, n.ref)!;
    const inside = n.part === 'categories' ? (y: Obj) => y.kind === x.kind : undefined;
    put(n.part, at(n), { ...mine(x), ...(x.name ? { name: freeName(String(x.name), taken(n.part, inside), proc.name, n.part === 'roles' ? 60 : 80) } : {}), ...(n.part === 'processes' ? { published: false } : {}) });
    // Новая роль получает ровно то, без чего не сделать своих задач: этот процесс и его базы.
    if (n.part === 'roles') put('rights', at(n), { processes: { [key]: run('own') }, bases: basesOf(n, () => true) });
  }
  // Своей роли открывается то, что человек разрешил. Две роли шаблона могут оказаться одной своей.
  for (const n of c.needs) {
    if (!n.opens?.now.length) continue;
    const [flow, more] = [n.opens.now.includes('process'), n.opens.now.includes('bases')];
    const was = parts.rights?.[n.value] ?? {};
    const closed = new Set(n.opens.bases);
    const had = (was.bases ?? {}) as Record<string, BaseGrant>;
    const gets = basesOf(n, (y) => (y.value === FRESH && flow) || (more && closed.has(y.value === FRESH ? y.name : String(docs.bases[y.value].name))));
    // Одна своя роль на двух местах видит и правит то же, что обе: спрятано только то, что спрятано от каждой.
    const bases = { ...had, ...Object.fromEntries(Object.entries(gets).map(([k, g]) => [k, had[k] ? { ...(had[k].edit === 'all' ? had[k] : g), hidden: g.hidden.filter((f) => had[k].hidden.includes(f)) } : g])) };
    put('rights', n.value, { ...was, ...(flow ? { processes: { [key]: opened(flowOf(here, n.value, c.needs)) } } : {}), ...(Object.keys(bases).length ? { bases } : {}) });
  }
  for (const role of start?.value.includes(EVERYONE) ? start.options.map((o) => o.value) : (start?.value ?? [])) put('rights', role, { ...parts.rights?.[role], processes: { [key]: opened(flowOf(here, role, c.needs)) } });

  // ——— Сам процесс ———
  const world: DefWorld = {
    side: 'system', object: (_, v) => v, field: (_, id) => id, action: () => undefined, accountCurrency: () => undefined,
    base: (ref) => Object.entries(source.bases[split(ref)[1]]?.fields ?? {}).map(([id, f]) => asField(id, f)),
    option: (f, v) => { const m = c.options.get(f.id); const one = (x: Json): Json => (typeof x === 'string' ? (m?.get(x) ?? x) : x); return !m ? v : Array.isArray(v) ? v.map(one) : one(v); },
  };
  // Туда и обратно: варианты списков меняются по дороге, а суммы возвращаются в основные единицы.
  const def = c.options.size ? mapDef(mapDef(proc.def, world), { ...world, side: 'doc', option: undefined }) : proc.def;
  const { published: _, ...head } = proc;
  put('processes', key, { ...head, name, kind: mine(proc.kind), published: false, def: mine(def) });
  return { doc: { version: CONFIG_VERSION, name, parts }, key, name, blanks, notes: [...notes, ...cautions(e, here, c)] };
}
/** Кто останется без процесса. offer: окно само показывает это рядом с галочками, а программе об этом говорят словами. */
function shutOut(e: Entry, here: Here, c: Choice, start: CatalogStart | null, a: CatalogAnswers, offer: boolean): string[] {
  const out: string[] = [];
  if (!offer) for (const n of c.needs) if (n.opens?.process && !n.opens.now.includes('process') && !start?.value.some((k) => k === EVERYONE || k === n.value)) {
    out.push(n.opens.may ? tr('Роль «{role}» этот процесс не увидит: права на него ей не открыты. Открыть сразу: open {open}. Потом: в правах роли', { role: String(here.docs.roles[n.value].name), open: `{ "${n.ref}": ["process"] }` }) : tr('Роль «{role}» этот процесс не увидит: права на него ей не открыты. Открыть его может тот, кто меняет права ролей', { role: String(here.docs.roles[n.value].name) }));
  }
  if (!start || start.value.length) return out;
  const how = start.may ? (offer ? tr('Выберите, кто его запускает') : tr('Назовите роли в start или напишите там "*": это все, какие есть')) : tr('Открыть его ролям может тот, кто меняет их права');
  if (!start.ready.length) out.push(tr('Запускать этот процесс сможет только администратор: ни одной роли он не открыт. {how}', { how }));
  else if (e.every && start.options.length && !a.start) out.push(tr('Процесс задуман для каждого сотрудника, а запускать его смогут только: {list}. {how}', { list: start.ready.join(', '), how }));
  return out;
}
/** Что останется сделать, чтобы процесс заработал: этого не видно ни в шагах, ни в проверке черновика. */
async function afterwards(db: Db, e: Entry, here: Here, c: Choice, built: Built): Promise<string[]> {
  const out: string[] = [];
  const { def } = e.proc;
  if (e.first) out.push(e.first);
  const parts = built.doc.parts as Record<string, Items>;
  const q = (name: unknown) => tr('«{name}»', { name: String(name) });
  const empty = c.needs.filter((n) => n.part === 'roles' && n.value && (n.value === FRESH || (!here.docs.roles[n.value].admin && !here.staffed.has(n.value))));
  const names = [...new Set(empty.map((n) => (n.value === FRESH ? n.name : String(here.docs.roles[n.value].name))))];
  if (names.length) out.push(tr('Назначьте людей {n|на роль|на роли|на роли} {list}: пока там никого нет, этим заниматься некому', { n: names.length, list: names.map(q).join(', ') }));
  const rules = (w: Filter | undefined): Condition[] => (w?.items ?? []).flatMap((x) => (isGroup(x) ? rules(x) : [x]));
  for (const f of requestFields(def)) {
    const n = f.type === 'link' ? c.needs.find((x) => x.ref === f.linkBaseId && x.value) : undefined;
    if (!n) continue;
    // Строки уже есть, а поле, по которому их отбирают, только появится: пустым оно не подойдёт, и выбрать их не дадут.
    const blank = n.value === FRESH ? [] : [...new Set(rules(f.where).filter((x) => c.fields.get(x.field) === FRESH && !['ne', 'empty'].includes(x.op)).map((x) => x.field))];
    if (blank.length && (await db`select 1 from rows where base_id = ${here.names.byKey('bases', n.value)!.id} and deleted_at is null limit 1`).length) {
      const text = tr('В базе «{base}» заполните у нынешних строк {n|поле|поля|поля} {list}: пока там пусто, выбрать их нельзя', { base: String(here.docs.bases[n.value].name), n: blank.length, list: blank.map((x) => q(e.source.bases[n.key].fields[x].name)).join(', ') });
      if (!out.includes(text)) out.push(text);
      continue;
    }
    // Клиенту по ссылке выбирать нечего, пока в базе нет ни одной подходящей строки.
    if (def.start.kind !== 'link' || !def.form.includes(f)) continue;
    const marks = (f.where?.items ?? []).flatMap((x) => (!isGroup(x) && x.op === 'eq' && x.value === true ? [x.field] : []));
    const own = n.value === FRESH ? null : (here.docs.bases[n.value] as unknown as Base);
    const id = own && here.names.byKey('bases', n.value)!.id;
    const ids = marks.map((x) => c.fields.get(x)).map((k) => (k && k !== FRESH ? here.names.byKey(`bases/${id}/fields`, k)?.id : null));
    if (id && ids.every(Boolean) && (await db`select 1 from rows where base_id = ${id} and deleted_at is null and data @> ${db.json(Object.fromEntries(ids.map((x) => [x!, true])))} limit 1`).length) continue;
    const base = own ? own.name : n.name;
    const mark = marks.length ? e.source.bases[n.key].fields[marks[0]] : undefined;
    out.push(mark ? tr('Добавьте строки в базу «{base}» и отметьте в них «{field}»: без этого клиенту нечего выбрать', { base, field: own && c.fields.get(marks[0]) !== FRESH ? (own.fields[c.fields.get(marks[0])!]?.name ?? mark.name) : mark.name }) : tr('Добавьте строки в базу «{base}»: без них клиенту нечего выбрать', { base }));
  }
  for (const n of c.needs) if (n.part === 'processes' && n.value && (n.value === FRESH || !here.docs.processes[n.value].published)) {
    out.push(tr('Опубликуйте и процесс «{name}»: этот его запускает, и без него он не опубликуется', { name: n.value === FRESH ? String(parts.processes[split(n.ref)[1]]?.name ?? n.name) : String(here.docs.processes[n.value].name) }));
  }
  for (const s of allSteps(def.steps)) { const wants = s.kind === 'action' ? getAction(s.action)?.wants : undefined; if (wants && !out.includes(wants)) out.push(wants); }
  return out;
}
/** Такой же процесс в системе уже есть: его взяли раньше или он появился вместе с тем, который его запускает. */
function twinOf(e: Entry, here: Here): CatalogPlan['twin'] {
  const steps = new Set(stepsOf(e.proc.def));
  const key = here.open('processes').find((k) => { const own = stepsOf(here.docs.processes[k].def); return own.length > 0 && own.filter((s) => steps.has(s)).length * 2 > steps.size; });
  return key ? { id: here.names.byKey('processes', key)!.id, name: String(here.docs.processes[key].name), published: !!here.docs.processes[key].published } : undefined;
}
/** Чего процесс не знает о выбранной базе. Он пройдёт проверку, а остановится потом, на живой заявке, поэтому об этом говорят заранее. */
function cautions({ proc, hands, source }: Entry, here: Here, c: Choice): string[] {
  const out = new Set<string>();
  // Роль компании права сама не получает: о том, чего ей не хватит, говорят словами.
  for (const [r, bases] of Object.entries(hands)) for (const b of bases) {
    const own = c.use.get(`roles.${r}`);
    const to = c.use.get(`bases.${b}`);
    if (c.needs.find((n) => n.ref === `roles.${r}`)?.opens?.now.includes('bases')) continue;
    const g = own && own !== FRESH && to ? (here.docs.rights?.[own]?.bases as Record<string, { edit?: string }> | undefined) : undefined;
    if (own && own !== FRESH && to && !here.docs.roles[own].admin && (g?.[to]?.edit ?? 'none') !== 'all') out.add(tr('Роли «{role}» откройте правку базы «{base}»: в этом процессе она вписывает туда сама', { role: String(here.docs.roles[own].name), base: source.bases[b].name }));
  }
  const steps = allSteps(proc.def.steps);
  for (const s of steps) {
    if (s.kind !== 'record' || s.op !== 'create' || !s.baseId) continue;
    const key = c.use.get(s.baseId);
    if (!key || key === FRESH) continue;
    const base = here.docs.bases[key] as unknown as Base;
    const filled = new Map(s.set.map((x) => [c.fields.get(x.fieldId), x.fieldId]));
    /** Поля, по которым процесс сам ищет строку, прежде чем завести новую: повтора он не создаст. */
    const looked = new Set(steps.flatMap((x) => ((x.kind === 'record' && x.op === 'find') || x.kind === 'total') && x.baseId === s.baseId ? filterFields(x.filter as Filter) : []));
    for (const [k, f] of Object.entries(base.fields)) {
      if (isComputed(asField(k, f))) continue;
      if (f.required && !f.initial && !f.showWhen && !filled.has(k)) out.add(tr('В базе «{base}» обязательно поле «{field}», а процесс его не заполняет: новая строка не сохранится. Сделайте поле необязательным или впишите в черновике, что туда записать', { base: base.name, field: f.name }));
      if (f.unique && filled.has(k) && !looked.has(filled.get(k)!)) out.add(tr('В базе «{base}» поле «{field}» без повторов. Когда такое значение уже есть, заявка остановится с ошибкой', { base: base.name, field: f.name }));
    }
    for (const k of here.open('processes')) {
      const p = here.docs.processes[k] as Obj & { name: string; published: boolean; def: ProcessDef };
      if (p.published && p.def.start.kind === 'row' && p.def.start.on === 'create' && p.def.start.baseId === `bases.${key}`) out.add(tr('Новая строка в базе «{base}» запускает ещё и процесс «{process}»', { base: base.name, process: p.name }));
    }
  }
  return [...out];
}

/** Вопросы и документ, который остаётся применить. offer: человек сидит перед окном и видит галочку «Открыть этот процесс роли», поэтому она стоит сразу. Программе и агенту права раздают только по слову. */
export async function readyFor(db: Db, user: SessionUser, id: string, a: CatalogAnswers, offer = false): Promise<Omit<CatalogPlan, 'plan'> & Built> {
  const from = entryOf(id);
  const { def, asks } = numbered(from, a.numbers ?? {});
  // Со своими числами и рассказ другой: «за 5 дней», а не «за 3».
  const world = tale(from.source);
  const entry: Entry = !Object.keys(a.numbers ?? {}).length ? from : { ...from, proc: { ...from.proc, def }, item: { ...from.item, start: from.self ? from.item.start : beginning(def, world), steps: story(def, world) } };
  const here = await survey(db, user, entry.source.parts);
  const c = choose(entry, here, a, offer);
  const start = starters(entry, here, c.needs, a.start, offer);
  const built = build(entry, here, c, a, start);
  const twin = twinOf(entry, here);
  const notes = [...(twin && !offer ? [twin.published ? tr('Такой процесс у вас уже есть и работает: «{name}». Здесь появится ещё один', { name: twin.name }) : tr('Такой процесс у вас уже есть, это черновик: «{name}». Здесь появится ещё один', { name: twin.name })] : []), ...shutOut(entry, here, c, start, a, offer), ...built.notes];
  return { item: entry.item, needs: c.needs.map(({ key: _, ...n }) => n), asks, start, ...(twin ? { twin } : {}), ...built, notes, todo: await afterwards(db, entry, here, c, built) };
}
/** «Нужно заполнить заново» здесь лишнее: пустые места человек выбрал сам, и они перечислены отдельно. */
const calm = (plan: Plan, key: string): Plan => ({ ...plan, warnings: plan.warnings.filter((w) => !(w.kind === 'note' && w.path === `processes.${key}`)) });

export async function planCatalog(app: FastifyInstance, user: SessionUser, id: string, a: CatalogAnswers, { offer, ...o }: PlanOptions & { offer?: boolean } = {}): Promise<CatalogPlan & { doc: ConfigDoc }> {
  const x = await readyFor(app.sql, user, id, a, offer);
  const { plan } = await planConfig(app, user, x.doc, { ...o, publish: false, only: true });
  const { key, ...card } = x;
  return { ...card, plan: calm(plan, key) };
}
/** Всё или ничего. Процесс остаётся черновиком и ничего не делает, пока его не опубликуют. */
export async function createFromCatalog(app: FastifyInstance, user: SessionUser, id: string, a: CatalogAnswers, { offer, ...o }: PlanOptions & { stamp: string; source: ConfigSource; label?: string; stale?: boolean; offer?: boolean }): Promise<CatalogMade> {
  const x = await readyFor(app.sql, user, id, a, offer);
  const r = await applyConfig(app, user, x.doc, { ...o, publish: false, label: o.label ?? tr('Каталог: {name}', { name: x.name }) });
  const [made] = await app.sql<{ id: string }[]>`select object_id as id from config_keys where scope = 'processes' and key = ${x.key}`;
  return { id: made.id, key: x.key, name: x.name, blanks: x.blanks, todo: x.todo, historyId: r.historyId };
}
