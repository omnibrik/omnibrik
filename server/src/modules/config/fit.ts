// Готовое решение ложится на работающую систему: узнаёт в ней свои базы, поля и роли, добавляет недостающее и ничего чужого не меняет.
// Узнаёт по адресу, потом по прежнему адресу, потом по уже работающему процессу, по названию и виду. Что компания настроила, переименовала или убрала, остаётся как есть.
import { calendarModes, type CalendarMode } from '@crm/shared/agenda';
import { isObj, same, type ConfigDoc, type Obj, type Warning } from '@crm/shared/config/doc';
import { tr } from '@crm/shared/i18n';
import type { ProcessDef } from '@crm/shared/process';
import type { SlotRules, StayRules } from '@crm/shared/slots';
import { startBaseId } from '@crm/shared/tree';
import { loadInbox } from '../../core/channels.ts';
import { toField } from '../../core/rows.ts';
import type { Db } from '../../db.ts';
import { blend, blends } from './beside.ts';
import { openNames, readDocs } from './engine.ts';
import { bare, former, isKnownField, isStranger, isTheirRole, items, learn, low, matchOptions, pairFields, stepsOf, tongues, turnOptions, type Base, type Field, type Items } from './kin.ts';
import type { Names } from './names.ts';
import { getPart } from './registry.ts';
import type { VisitPart } from './recipes/visits.ts';
import { SHARED, VISITS } from './templates/common.ts';

/** Права роли на объекты: внутри них адрес записан одним ключом. */
const GRANTS = ['bases', 'kinds', 'processes', 'sections', 'reports', 'calculators'];
/**
 * Меняет адреса и ключи полей во всём документе: 'bases.clients' → 'bases.klienty', 'cl_phone' → 'telefon'. Ключи полей у шаблонов
 * начинаются со своей приставки и нигде больше не встречаются (проверяет config-together.test.ts), поэтому хватает замены слова целиком.
 */
export function readdress<T>(value: T, swap: Map<string, string>): T {
  if (!swap.size) return value;
  const any = new RegExp(`(?<!\\w)(?:${[...swap.keys()].sort((a, b) => b.length - a.length).map((k) => k.replaceAll('.', '\\.')).join('|')})(?!\\w)`, 'g');
  const text = (s: string) => s.replace(any, (x) => swap.get(x)!);
  const walk = (v: unknown): unknown =>
    typeof v === 'string' ? text(v) : Array.isArray(v) ? v.map(walk) : isObj(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [text(k), walk(x)])) : v;
  return walk(value) as T;
}
/** То же для целого документа: в правах роли и объекты названы ключами без раздела. */
export function readdressParts(parts: Obj, swap: Map<string, string>): Obj {
  if (!swap.size) return parts;
  const key = (part: string, k: string) => bare(swap.get(`${part}.${k}`) ?? `${part}.${k}`);
  const own = (part: string, v: unknown) => (isObj(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [key(part, k), readdress(x, swap)])) : v);
  return Object.fromEntries(Object.entries(parts).map(([part, v]) => {
    if (part !== 'rights') return [part, getPart(part)?.single ? readdress(v, swap) : own(part, v)];
    return [part, Object.fromEntries(Object.entries(v as Items).map(([role, r]) => [key('roles', role), Object.fromEntries(Object.entries(r).map(([g, x]) => [g, GRANTS.includes(g) ? own(g, x) : readdress(x, swap)]))]))];
  }));
}

/** Название, которого ещё нет: «Заказы (Магазин)». */
export function freeName(name: string, taken: (x: string) => boolean, where: string, max = 80): string {
  if (!taken(name)) return name;
  const tail = tr(' ({where})', { where: where.split(':')[0].trim() });
  const long = `${name.slice(0, Math.max(1, max - tail.length))}${tail}`.slice(0, max);
  for (let n = 1, x = long; ; x = `${name.slice(0, max - 4)} ${++n}`) if (!taken(x)) return x;
}
export function freeKey(names: Names, part: string, key: string, ...other: string[]): string {
  for (const k of [key, ...other]) if (!names.byKey(part, k)) return k;
  for (let n = 2; ; n++) if (!names.byKey(part, `${key}_${n}`)) return `${key}_${n}`;
}

/** Ключ, который freeKey выдал, когда свой был занят: owner_2. По нему свой объект узнают в следующий раз. */
const isNext = (key: string, first: string): boolean => key.startsWith(`${first}_`) && /^\d+$/.test(key.slice(first.length + 1));

/** Разделы, где два одинаковых названия система не примет. where: внутри чего оно не повторяется. */
const NAMED: Record<string, (x: Obj) => unknown> = {
  categories: (x) => x.kind, accounts: (x) => x.company ?? null, kinds: () => 0, teams: () => 0, gradeLines: () => 0, grades: (x) => x.line, commissionRules: () => 0,
};

export interface FitOptions {
  /** Прежние адреса этого шаблона: их проверяют раньше остальных. */
  was?: string[];
  /** Название шаблона: им уточняют занятые названия. */
  title: string;
  /** Доля шаблона в общих процессах записи. */
  visits?: VisitPart;
}
/** Документ, который остаётся применить: только то, чего в системе ещё нет. make собирает шаблон на языке, на котором его спросили. notes: о чём сказать до установки. */
export async function fit<D extends ConfigDoc>(db: Db, make: () => D, o: FitOptions): Promise<{ doc: D; notes: Warning[] }> {
  const notes: Warning[] = [];
  const given = make();
  const said = tongues(() => make().parts as Obj);
  const names = await openNames(db);
  const parts = given.parts as Obj;
  const now = (await readDocs(db, names, (key) => ['bases', 'roles', 'processes', 'rights'].includes(key) || (key in NAMED && key in parts))) as Record<string, Items>;
  const swap = new Map<string, string>();
  const live = (part: string, key: string) => !!names.byKey(part, key) && !names.byKey(part, key)!.archived;
  const own = (part: string, key: string) => former(`${part}.${key}`).filter((x) => o.was?.includes(x)).map(bare);
  const others = (part: string, key: string) => former(`${part}.${key}`).filter((x) => !o.was?.includes(x)).map(bare);
  const move = (part: string, from: string, to: string) => { if (from !== to) swap.set(`${part}.${from}`, `${part}.${to}`); };
  /** Под каким ключом встанет новый объект, если свой уже занят чужим. */
  const vacant = (part: string, key: string, ...other: string[]) => (live(part, key) ? freeKey(names, part, key, ...other) : key);
  /** Что от раздела остаётся: новые объекты под своими ключами. */
  const left: Record<string, Items> = {};
  const keep = (part: string, key: string, x: Obj) => { (left[part] ??= {})[key] = x; };

  // ——— Чему учат процессы, которые уже работают ———
  const flows = now.processes;
  const flowsOf = (first: string, p: Obj) => {
    const mine = new Set(stepsOf(p.def));
    const ours = (k: string) => stepsOf(flows[k].def).some((x) => mine.has(x));
    return Object.keys(flows).filter((k) => ((k === first || isNext(k, first)) && ours(k)) || (k === first && low(flows[k].name) === low(p.name)));
  };
  const lessons = new Map<string, string>();
  for (const [first, p] of Object.entries(items(parts, 'processes'))) for (const k of flowsOf(first, p)) learn(p.def, flows[k].def, (a, b) => { if (!lessons.has(a)) lessons.set(a, b); });

  // ——— Роли ———
  const boss = Object.entries(now.roles).find(([, r]) => r.admin)?.[0];
  const isTaken = (part: string) => (name: string) => [...Object.values(now[part]), ...Object.values(left[part] ?? {})].some((x) => low(x.name) === low(name));
  /** Роль решения → роль системы, которую оно берёт. */
  const roles = new Map<string, string>();
  /** Роли, которым шаблон открыл бы «Входящие», а человек об этом не просил: он только поставил их в процесс. */
  const quiet = new Set<string>();
  /** Роль, которую человек сам поставил на это место в процессе. Новых общих прав она от этого не получает: о них его не спрашивали. */
  const chosen = (key: string): string | undefined => {
    const at = bare(lessons.get(`roles.${key}`) ?? '.');
    const [wants, has] = [items(parts, 'rights')[key], now.rights[at]].map((x) => ({ caps: (x?.caps ?? []) as string[], inbox: x?.inbox ?? 'none' }));
    if (!(at in now.roles) || at === boss || !wants.caps.every((c) => has.caps.includes(c))) return undefined;
    if (!['none', has.inbox].includes(wants.inbox)) quiet.add(at);
    return at;
  };
  const called = (key: string) => said('roles', key, 'name');
  // Полный доступ по одному совпавшему названию не достаётся никому: роль администратора могли назвать и «Управляющий».
  const byName = (key: string) => Object.keys(now.roles).find((k) => k !== boss && called(key).includes(low(now.roles[k].name)));
  const asked = items(parts, 'roles');
  // Одна роль системы не может стать двумя ролями шаблона: права второй затёрли бы права первой. Поэтому сначала верные совпадения у всех, потом остальные.
  const ways: ((key: string) => string | undefined)[] = [
    (key) => [...own('roles', key), key, ...others('roles', key), ...Object.keys(now.roles).filter((k) => isNext(k, key))].find((k) => k !== boss && isTheirRole(k, key, called(key), now)),
    (key) => { const at = chosen(key); return at && !Object.keys(asked).some((k) => k !== key && byName(k) === at) ? at : undefined; },
    byName,
  ];
  for (const way of ways) for (const key of Object.keys(asked)) {
    const at = roles.has(key) ? undefined : way(key);
    if (at && ![...roles.values()].includes(at)) roles.set(key, at);
  }
  for (const [key, r] of Object.entries(asked)) {
    if (!roles.has(key)) keep('roles', vacant('roles', key), { ...r, name: freeName(String(r.name), isTaken('roles'), o.title, 60) });
    move('roles', key, roles.get(key) ?? vacant('roles', key));
  }

  // ——— Статьи, счета, виды процессов и прочее с неповторимыми названиями ———
  for (const [part, where] of Object.entries(NAMED)) {
    if (!(part in parts)) continue;
    for (const [key, x] of Object.entries(items(parts, part))) {
      const place = readdress(x, swap);
      // Статья с этим ключом может оказаться среди расходов, а шаблону нужен доход.
      const mine = live(part, key) && (part !== 'categories' || same(where(now[part][key]), where(place)));
      const at = mine ? key : Object.entries(now[part]).find(([, y]) => said(part, key, 'name').includes(low(y.name)) && same(where(y), where(place)))?.[0];
      if (!at) keep(part, vacant(part, key), x);
      move(part, key, at ?? vacant(part, key));
    }
  }

  // ——— Базы ———
  const bases = now.bases as Record<string, Base>;
  const mine = items(parts, 'bases') as Record<string, Base>;
  const kin = (key: string, b: Base, at: string) => Object.keys(b.fields).some((f) => f in bases[at].fields || former(f).some((w) => w in bases[at].fields)) || (SHARED.includes(key) && said('bases', key, 'name').includes(low(bases[at].name)));
  const at = new Map<string, string>();
  const busy = new Set<string>();
  const take = (key: string, to: string | undefined) => { if (to && !busy.has(to)) { at.set(key, to); busy.add(to); move('bases', key, to); } };
  for (const [key, b] of Object.entries(mine)) {
    const taught = bare(lessons.get(`bases.${key}`) ?? '.');
    // Ключ мог достаться чужой базе ещё при первой установке. Свою тогда узнают по полям: их ключи больше нигде не встречаются.
    const mark = Object.keys(b.fields);
    const known = [
      ...own('bases', key), ...(live('bases', key) && (key === 'staff' || kin(key, b, key)) ? [key] : []), ...(key === 'staff' || taught === 'staff' ? [] : [taught]), ...others('bases', key),
      ...(key === 'staff' ? [] : Object.keys(bases).filter((k) => !(k in mine) && mark.some((f) => f in bases[k].fields))),
    ].find((k) => live('bases', k) && k in bases && !busy.has(k));
    take(key, known ?? (SHARED.includes(key) ? Object.entries(bases).find(([k, x]) => k !== 'staff' && !busy.has(k) && said('bases', key, 'name').includes(low(x.name)) && !isStranger(key, x) && (x.title === null || ['text', 'long'].includes(x.fields[x.title]?.type)))?.[0] : undefined));
  }

  /**
   * Под этим ключом база лежит в корзине: её оставил откат этого же или другого шаблона. Своя вернётся оттуда вместе со строками.
   * strange: она чужая и останется в корзине. names: названия, которые займут в ней поля, неизвестные шаблону. Из пустой базы такие поля уйдут.
   */
  const binned = async (key: string, b: Base): Promise<{ strange: boolean; names: string[] } | null> => {
    const old = names.byKey('bases', key);
    if (!old?.archived) return null;
    const scope = `bases/${old.id}/fields`;
    const has = (f: string) => [f, ...former(f)].some((k) => !!names.byKey(scope, k));
    if (!Object.keys(b.fields).some(has) && !(SHARED.includes(key) && said('bases', key, 'name').includes(low(old.name)))) return { strange: true, names: [] };
    const list = await db<{ id: string; name: string }[]>`select id, name from fields where base_id = ${old.id} and archived_at is null and exists (select 1 from rows where base_id = ${old.id})`;
    return { strange: false, names: list.filter((f) => !(names.key(scope, f.id)! in b.fields)).map((f) => low(f.name)) };
  };

  // ——— Поля ———
  /** База решения → её поля и чем они стали в базе компании. */
  const met = new Map<string, Map<string, string>>();
  const options = new Map<string, Map<string, string>>();
  /** Базы, которых до этой установки не было: ни один прежний процесс на них не работает. */
  const born = new Set<string>();
  /** Ставят второй раз: права и варианты, которые компания с тех пор убрала, не возвращаются. */
  const again = Object.keys(mine).every((k) => at.has(k)) && Object.keys(items(parts, 'processes')).every((k) => live('processes', k));
  for (const [key, b] of Object.entries(mine)) {
    const to = at.get(key);
    if (!to) {
      const bin = await binned(key, b);
      const free = bin?.strange ? freeKey(names, 'bases', key, ...own('bases', key)) : vacant('bases', key, ...own('bases', key));
      move('bases', key, free);
      const fields = bin?.names.length && !bin.strange ? Object.fromEntries(Object.entries(b.fields).map(([f, x]) => [f, { ...x, name: freeName(x.name, (n) => bin.names.includes(low(n)), o.title) }])) : b.fields;
      keep('bases', free, { ...b, fields, name: freeName(b.name, isTaken('bases'), o.title) });
      if (!names.byKey('bases', free)) born.add(key);
      continue;
    }
    const base = bases[to];
    const scope = `bases/${names.byKey('bases', to)!.id}/fields`;
    const gone = new Set<string>();
    const pairs = new Map<string, string>();
    // Своё поле остаётся своим, даже если компания сменила ему вид.
    for (const f of Object.keys(b.fields)) { const k = [f, ...former(f), ...Object.keys(base.fields).filter((x) => isNext(x, f) && !(x in b.fields))].find((x) => x in base.fields && !gone.has(x)); if (k) { pairs.set(f, k); gone.add(k); } }
    const text = (t: string) => (t === 'long' ? 'text' : t);
    const suits = (f: string, y: Field) => { const x = b.fields[f]; return text(y.type) === text(x.type) && (x.type !== 'link' || y.base === readdress(x.base, swap)) && (x.type !== 'formula' || (y.resultType ?? 'number') === (x.resultType ?? 'number')); };
    const rest = Object.keys(b.fields).filter((f) => !pairs.has(f)).map((f) => ({ key: f, type: b.fields[f].type, names: said('bases', key, 'fields', f, 'name'), title: f === b.title, taught: lessons.get(f) }));
    const found = pairFields(rest, base, suits, gone);
    const fields: Record<string, Obj> = {};
    for (const [f, k] of found) {
      pairs.set(f, k);
      const x = b.fields[f];
      if (!x.options) continue;
      const m = matchOptions(x.options, base.fields[k], (id) => said('bases', key, 'fields', f, 'options', id, 'label'));
      options.set(f, m.pairs);
      if (m.add.length) fields[k] = { options: [...(base.fields[k].options ?? []), ...m.add] };
    }
    // Своё поле, но вариантов прибавилось: их ставят новые процессы. Повторная установка вариантов, которые компания убрала, не возвращает.
    if (!again) for (const [f, k] of pairs) {
      const have = base.fields[k].options ?? [];
      const lack = found.has(f) ? [] : (b.fields[f].options ?? []).filter((o) => !have.some((y) => y.id === o.id));
      if (!lack.length || base.fields[k].type !== b.fields[f].type) continue;
      const m = matchOptions(lack, base.fields[k], (id) => said('bases', key, 'fields', f, 'options', id, 'label'));
      options.set(f, m.pairs);
      if (m.add.length) fields[k] = { options: [...have, ...m.add] };
    }
    const busyName = (n: string) => [...Object.values(base.fields), ...Object.values(fields)].some((y) => low(y.name) === low(n));
    for (const { key: f } of rest) {
      if (found.has(f)) continue;
      const x = b.fields[f];
      // Убранное поле лежит в корзине вместе со значениями: процессам решения оно нужно, поэтому возвращается оттуда, каким было.
      const old = [f, ...former(f)].find((k) => names.byKey(scope, k)?.archived);
      const [bin] = old ? (await db`select * from fields where id = ${names.byKey(scope, old)!.id}`).map(toField) : [];
      const back = bin?.type === x.type && !busyName(bin.name);
      const k = back ? old! : names.byKey(scope, f) ? freeKey(names, scope, f) : f;
      pairs.set(f, k);
      fields[k] = back ? { ...x, name: bin.name, ...(x.options ? { options: [...(bin.options ?? []), ...x.options.filter((n) => !bin.options?.some((y) => y.id === n.id))] } : {}) } : { ...x, name: freeName(x.name, busyName, o.title) };
    }
    for (const [f, k] of pairs) if (f !== k) swap.set(f, k);
    met.set(key, pairs);
    const views = Object.fromEntries(Object.entries(b.views ?? {}).filter(([k]) => !base.views?.[k] && !Object.values(base.views ?? {}).some((y) => said('bases', key, 'views', k, 'name').includes(low(y.name)))));
    const next = { ...(Object.keys(fields).length ? { fields } : {}), ...(Object.keys(views).length ? { views } : {}) };
    if (Object.keys(next).length) keep('bases', to, next);
  }
  /** Кусок шаблона, записанный так, как это называется в системе. */
  const local = (x: Obj) => readdressParts(turnOptions(x, options), swap);

  // ——— Процессы ———
  /** Процессы, которые уже работают, но не так, как в этом шаблоне. */
  const theirs: string[] = [];
  /** Процессы записи, которые теперь работают на два бизнеса, и кто в них принимает. */
  const joint: string[] = [];
  const hosts = new Set<string>();
  /** Что процесс делает в точности то, что записано в шаблоне: руками его не меняли. */
  const isIt = (key: string, p: Obj): boolean => { const ready = getPart('processes')!.schema.safeParse(local({ processes: { [key]: p } }).processes); return ready.success && same(ready.data[key].def, flows[key].def); };
  /** Запись ведёт другой шаблон, и процесс никто не трогал: он собирается заново, уже на двоих. own: доля этого шаблона в нём есть. */
  const shared = (first: string, key: string): { own: true } | { own: false; def: unknown; who: string[] } | undefined => {
    if (!o.visits || !first.startsWith('visit_')) return undefined;
    const here = (p: VisitPart) => live('roles', p.who) && Object.keys(p.bases).every((k) => live('bases', k));
    for (const was of blends(here)) {
      if (!isIt(key, was.flow(first))) continue;
      const next = blend([...was.parts, o.visits]);
      if (!next || isIt(key, next.flow(first))) return next && { own: true };
      return { own: false, def: next.flow(first).def, who: next.parts.map((x) => `roles.${x.who}`) };
    }
    return undefined;
  };
  for (const [first, p] of Object.entries(items(parts, 'processes'))) {
    const refs = [...new Set([...JSON.stringify(p.def).matchAll(/"[^"]*?\bbases\.([a-z][a-z0-9_]*)/g)].map((m) => m[1]))];
    const from = startBaseId(p.def as unknown as ProcessDef);
    // Свой процесс есть, но база, с которой он начинается, только появится: он работает на другой или остался без неё. Новую без процесса никто бы не обслуживал.
    const idle = (from ? [bare(from)] : refs).some((k) => born.has(k));
    const there = flowsOf(first, p);
    const wants = refs.map((k) => `bases.${at.get(k) ?? k}`);
    const key = idle ? undefined : (there.find((k) => { const text = JSON.stringify(flows[k].def); return wants.every((w) => text.includes(w)); }) ?? there[0]);
    if (key) {
      move('processes', first, key);
      // Процесс не меняли: если он ещё черновик, его по-прежнему можно включить вместе с остальными.
      const both = isIt(key, p) ? { own: true as const } : shared(first, key);
      if (both?.own) keep('processes', key, { published: p.published });
      else if (both) {
        keep('processes', key, { def: both.def, published: p.published });
        joint.push(flows[key].name as string);
        for (const x of both.who) hosts.add(x);
      } else if (p.published && !(await db`select 1 from processes where id = ${names.byKey('processes', key)!.id} and published is not null`).length) {
        notes.push({ kind: 'note', path: `processes.${key}`, text: tr('Процесс «{name}» у вас уже есть, но это черновик, и он отличается от шаблона. Он останется черновиком: проверьте его и опубликуйте сами', { name: String(p.name) }) });
      } else theirs.push(flows[key].name as string);
      continue;
    }
    // Под этим ключом в системе может жить чужой процесс.
    const free = vacant('processes', first);
    const name = there.length ? freeName(String(p.name), isTaken('processes'), o.title, 120) : String(p.name);
    if (there.length) notes.push({ kind: 'note', path: `processes.${free}`, text: tr('Процесс «{name}» у вас уже есть, но он работает не с базой «{base}». Для неё появится ещё один: «{other}»', { name: String(p.name), base: mine[from ? bare(from) : refs.find((k) => born.has(k))!].name, other: name }) });
    move('processes', first, free);
    keep('processes', free, { ...p, name });
  }

  // ——— Остальное: что уже есть, не трогаем ———
  for (const [part, v] of Object.entries(parts)) {
    if (part in left || ['roles', 'bases', 'processes', 'rights', 'inbox'].includes(part) || part in NAMED) continue;
    left[part] = getPart(part)?.objects && isObj(v) ? Object.fromEntries(Object.entries(v as Items).filter(([k]) => !live(part, k))) : (v as Items);
  }
  const out = local(Object.fromEntries(Object.keys(parts).filter((p) => p in left).map((p) => [p, left[p]])));

  // ——— Права ———
  const fresh = (part: string, k: string) => !live(part, k);
  // «Записи» у двух шаблонов одни. Салон поставили первым, теперь ставят клинику: к врачам тоже должно быть можно записаться, а «Кто делает» должно работать.
  const newRole = (address: string) => !live('roles', bare(address));
  const first = !again || Object.keys(asked).some((k) => newRole(swap.get(`roles.${k}`) ?? `roles.${k}`));
  if (first) for (const [key, b] of Object.entries(mine)) for (const [f, x] of Object.entries(b.fields)) {
    const slot = x.slot as SlotRules | undefined;
    const k = met.get(key)?.get(f);
    const old = k === undefined ? undefined : (bases[at.get(key)!].fields[k]?.slot as SlotRules | undefined);
    if (!slot || !old || old.same) continue;
    // Процессы записи собраны на двоих: принимают теперь люди обоих шаблонов.
    if (hosts.size && `bases.${key}` === VISITS) {
      const roles = [...new Set([...(old.roles ?? []), ...hosts].map((r) => swap.get(r) ?? r))];
      const who = [...new Set([...(old.serviceWho ?? []), ...(slot.serviceWho ?? []).map((w) => swap.get(w) ?? w)])];
      const next = { ...(old.by ? {} : { by: swap.get('vi_master') ?? 'vi_master' }), ...(!old.by || old.roles?.length ? { roles } : {}), ...(who.length ? { serviceWho: who } : {}) };
      if (Object.entries(next).some(([name, v]) => !same(v, old[name as keyof SlotRules]))) {
        const fields = (((out.bases ??= {}) as Items)[at.get(key)!] ??= {}).fields ??= {};
        (fields as Items)[k!] = { ...(fields as Items)[k!], slot: next };
      }
      if (!old.by) notes.push({ kind: 'note', path: `bases.${at.get(key)}.fields.${k}`, text: tr('Время в базе «{base}» было одно на всех, а теперь у каждого, кто принимает, своя очередь. В будущих записях укажите, к кому они: без этого их время покажется свободным', { base: bases[at.get(key)!].name }) });
      continue;
    }
    if (!slot.by) continue;
    if (!old.by) {
      notes.push({ kind: 'note', path: `bases.${at.get(key)}.fields.${k}`, text: tr('Время в базе «{base}» у вас одно на всех: двое в один час не запишутся, даже к разным людям. Чтобы у каждого была своя очередь, откройте поле «{field}» и выберите, к кому запись', { base: bases[at.get(key)!].name, field: bases[at.get(key)!].fields[k!].name }) });
      continue;
    }
    const more = (list: 'roles' | 'serviceWho') => { const add = (slot[list] ?? []).map((r) => swap.get(r) ?? r).filter((r) => !old[list]?.includes(r) && (!again || (list === 'roles' && newRole(r)))); return add.length && (list === 'serviceWho' || old.roles?.length) ? { [list]: [...(old[list] ?? []), ...add] } : {}; };
    const next = { ...more('roles'), ...more('serviceWho') };
    if (!Object.keys(next).length) continue;
    const parts = (out.bases ??= {}) as Items;
    const now = (parts[at.get(key)!] ??= {});
    const fields = (now.fields ??= {}) as Items;
    fields[k!] = { ...fields[k!], slot: next };
  }
  if (joint.length) notes.push({ kind: 'note', path: 'processes', text: tr('Процессы записи теперь будут работать на оба бизнеса, и у каждого останутся свои вопросы и шаги: {list}', { list: joint.map((name) => tr('«{name}»', { name })).join(', ') }) });
  if (first && theirs.length) notes.push({ kind: 'note', path: 'processes', text: tr('Эти процессы у вас уже есть, и работают они не совсем так, как в шаблоне. Они останутся как есть: {list}', { list: theirs.map((name) => tr('«{name}»', { name })).join(', ') }) });
  /**
   * Роль, от которой шаблон что-то скрывает, в чужой базе не видит и того, о чём он не знал: второго телефона, паспорта, долга.
   * Открыть лишнее поле администратор может сам, а увиденное уже не вернуть.
   */
  const covered = (bases: Items): Items => Object.fromEntries(Object.entries(bases).map(([key, g]) => {
    const to = at.get(key);
    const hidden = (g.hidden ?? []) as string[];
    if (!to || !hidden.length) return [key, g];
    const open = new Set([...met.get(key)!].filter(([f]) => !hidden.includes(f)).map(([, k]) => k));
    const extra = Object.entries(now.bases[to].fields as Base['fields']).filter(([k, f]) => k !== now.bases[to].title && !open.has(k) && (!isKnownField(k) || f.type === 'phone' || f.type === 'email')).map(([k]) => k);
    return [key, { ...g, hidden: [...new Set([...hidden.map((f) => met.get(key)!.get(f) ?? f), ...extra])] }];
  }));
  const rights = readdressParts({ rights: Object.fromEntries(Object.entries(items(parts, 'rights')).map(([role, r]) => [role, isObj(r.bases) ? { ...r, bases: covered(r.bases as Items) } : r])) }, swap).rights as Items;
  const taken = new Set(roles.values());
  /** Базу роли открыл на просмотр только каталог процессов: вместе со своим процессом и никаких других прав у неё нет. Человек этого не настраивал, поэтому действует то, что задумано в шаблоне. */
  const onlyLooks = (was: Obj) => {
    const flows = Object.values((was.processes ?? {}) as Items);
    const plain = flows.length > 0 && flows.every((g) => g.start && g.watch === 'own' && !g.edit) && !Object.keys((was.kinds ?? {}) as Obj).length && !((was.caps ?? []) as string[]).length;
    // hidden: что и так прячет шаблон. Спрятали больше? Значит, роль настраивал человек.
    return (g: Obj | undefined, hidden: unknown = []) => plain && !!g && g.view === 'all' && !g.create && g.edit === 'none' && g.remove === 'none' && ((g.hidden ?? []) as string[]).every((f) => (hidden as string[]).includes(f));
  };
  out.rights = Object.fromEntries(Object.entries(rights).flatMap(([role, r]) => {
    if (!taken.has(role) && !live('roles', role)) return [[role, r]];
    const was = now.rights[role] ?? {};
    const next: Obj = {};
    const looks = onlyLooks(was);
    for (const g of GRANTS) {
      const mine = (was[g] ?? {}) as Items;
      const add = Object.entries((r[g] ?? {}) as Items).filter(([k, v]) => (!mine[k] || (!again && g === 'bases' && looks(mine[k], v.hidden ?? []) && !looks(v))) && (!again || (k !== '*' && fresh(g, k))));
      // Базу роль уже видит, и права у неё прежние. Но поле, которое появится только сейчас, открывать ей нечаянно нельзя: шаблон его от неё прячет.
      if (g === 'bases') {
        for (const [k, v] of Object.entries((r[g] ?? {}) as Items)) {
          if (!mine[k] || add.some(([x]) => x === k)) continue;
          const there = (now.bases[k]?.fields ?? {}) as Obj;
          // Поле из корзины в правах ещё названо, а в базе его нет: новые права с ним не сохранились бы.
          const shut = ((mine[k].hidden ?? []) as string[]).filter((f) => there[f]);
          const unseen = ((v.hidden ?? []) as string[]).filter((f) => !there[f] && !shut.includes(f));
          if (unseen.length) add.push([k, { ...mine[k], hidden: [...shut, ...unseen] }]);
        }
      }
      if (add.length) next[g] = Object.fromEntries(add);
    }
    const caps = [...new Set([...((was.caps ?? []) as string[]), ...((r.caps ?? []) as string[])])];
    if (!again && caps.length > ((was.caps ?? []) as string[]).length) next.caps = caps;
    if (!again && r.inbox && r.inbox !== 'none' && (was.inbox ?? 'none') === 'none') {
      if (quiet.has(role)) notes.push({ kind: 'note', path: `rights.${role}`, text: tr('Роль «{name}» получит задачи из шаблона, но переписка с клиентами ей не откроется: об этом решаете вы. Открыть «Входящие» можно в правах роли', { name: String(now.roles[role].name) }) });
      else next.inbox = r.inbox;
    }
    return Object.keys(next).length ? [[role, next]] : [];
  }));
  if (!Object.keys(out.rights as Obj).length) delete out.rights;

  // «Входящие» компания уже настроила: на базу решения они не переключаются.
  if (parts.inbox && !(await loadInbox(db)).baseId) out.inbox = readdress(parts.inbox, swap);
  // Дата брони у компании могла быть обычной, а процесс запускаться иначе. Календарь тогда открывается месяцем, а свободное место формой строки.
  const suits = (baseId: string, field: unknown, mode: unknown): boolean => {
    const all = { ...(now.bases[baseId]?.fields as Items | undefined), ...(items((out.bases ?? {}) as Items, baseId).fields as Items | undefined) };
    const f = { ...(now.bases[baseId]?.fields as Items | undefined)?.[String(field)], ...all[String(field)] } as Field;
    const stay = f.stay as StayRules | undefined;
    return calendarModes(f.type, !!stay && stay.until in all).includes(mode as CalendarMode);
  };
  for (const x of Object.values((out.sections ?? {}) as Items)) for (const block of (x.blocks ?? []) as Obj[]) {
    if (block.view !== 'calendar') continue;
    if (block.calendar && !suits(bare(String(block.baseId)), block.field, block.calendar)) delete block.calendar;
    const key = block.processId ? bare(String(block.processId)) : '';
    // От процесса, который у компании уже есть, в решении остаётся только новое: порядок работы тогда берётся свой.
    const def = (items((out.processes ?? {}) as Items, key).def ?? flows[key]?.def) as unknown as ProcessDef | undefined;
    if (def && def.start.kind !== 'button') delete block.processId;
  }
  for (const [key, x] of Object.entries((out.bases ?? {}) as Items)) for (const view of Object.values((x.views ?? {}) as Items)) {
    const config = view.config as Obj | undefined;
    if (config?.calendar && !suits(key, config.dateField, config.calendar)) delete config.calendar;
  }
  // Пустые разделы в сравнении только мешают.
  for (const part of Object.keys(out)) if (isObj(out[part]) && !Object.keys(out[part] as Obj).length && !getPart(part)?.single) delete out[part];
  // Примеры ложатся в ту базу, которую узнали, под её ключами полей и вариантов.
  const turned = (f: string, v: unknown): unknown => (Array.isArray(v) ? v.map((x) => turned(f, x)) : typeof v === 'string' ? (options.get(f)?.get(v) ?? v) : v);
  const examples = given.examples && Object.fromEntries(Object.entries(given.examples).map(([key, rows]) => [bare(swap.get(`bases.${key}`) ?? `bases.${key}`), rows.map((row) => Object.fromEntries(Object.entries(row).map(([f, v]) => [swap.get(f) ?? f, turned(f, v)])))]));
  return { doc: { ...given, parts: out, ...(examples ? { examples } : {}) }, notes };
}
