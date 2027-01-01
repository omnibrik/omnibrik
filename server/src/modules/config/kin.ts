// Узнавание своего: какая база, поле, вариант и роль компании это то же самое, что в готовом решении. Один и тот же взгляд
// у установки шаблона (fit.ts) и у каталога процессов (catalog.ts). Названию верят только целиком, а ключу роли только вместе со следами самого шаблона.
import { isObj, type Obj } from '@crm/shared/config/doc';
import { inEvery, tr } from '@crm/shared/i18n';
import type { ProcessDef } from '@crm/shared/process';
import { allSteps } from '@crm/shared/tree';
import { RECIPES } from './recipes/index.ts';
import { SHARED, WAS } from './templates/common.ts';
import { BUILTIN } from './templates/index.ts';

export type Items = Record<string, Obj>;
export interface Option {
  id: string;
  label: string;
}
export interface Field extends Obj {
  name: string;
  type: string;
  base?: string;
  expr?: string;
  resultType?: string;
  options?: Option[];
}
export interface Base extends Obj {
  name: string;
  about?: string;
  title: string | null;
  fields: Record<string, Field>;
  views?: Items;
}

export const low = (x: unknown): string => String(x ?? '').trim().toLowerCase().replaceAll('ё', 'е');
export const items = (parts: Obj, part: string): Items => (isObj(parts[part]) ? (parts[part] as Items) : {});
export const bare = (address: string) => address.slice(address.indexOf('.') + 1);
export const former = (key: string): string[] => WAS[key] ?? [];

// ——— Названия на всех языках ———

/** Как место названо на каждом языке: said('roles', 'owner', 'name'). Компания ведёт систему на своём языке, а ставит шаблон человек с другим. */
export type Said = (...path: string[]) => string[];
export function tongues(make: () => Obj): Said {
  const all = inEvery(() => JSON.stringify(make())).map((x) => JSON.parse(x) as Obj);
  const step = (v: unknown, k: string): unknown => (Array.isArray(v) ? v.find((x) => isObj(x) && x.id === k) : isObj(v) ? v[k] : undefined);
  return (...path) => all.map((d) => path.reduce<unknown>(step, d)).flatMap((x) => (typeof x === 'string' ? [low(x)] : []));
}

// ——— Следы готовых решений ———

/** Общие базы и «Сотрудники» есть у многих шаблонов и ничего не доказывают, поэтому в fields их полей нет. */
interface Trace {
  roles: Map<string, string[]>;
  was: string[];
  fields: Set<string>;
  steps: Set<string>;
}
export const stepsOf = (def: unknown): string[] => (isObj(def) && Array.isArray(def.steps) ? allSteps((def as unknown as ProcessDef).steps).map((s) => s.id) : []);
let kept: { traces: Trace[]; home: Map<string, string> } | null = null;
function known() {
  if (kept) return kept;
  const home = new Map<string, string>();
  const traces = [...BUILTIN.map((b) => ({ parts: b.parts() as Obj, was: b.was ?? [] })), ...RECIPES.map((r) => ({ parts: r.parts() as Obj, was: [] }))].map(({ parts, was }): Trace => {
    const bases = Object.entries(items(parts, 'bases') as Record<string, Base>);
    for (const [key, b] of bases) for (const f of Object.keys(b.fields)) home.set(f, key);
    return {
      was, roles: new Map(Object.entries(items(parts, 'roles')).map(([k, r]) => [k, inEvery(() => tr(String(r.name))).map(low)])),
      fields: new Set(bases.filter(([k]) => k !== 'staff' && !SHARED.includes(k)).flatMap(([, b]) => Object.keys(b.fields))),
      steps: new Set(Object.values(items(parts, 'processes')).flatMap((p) => stepsOf(p.def))),
    };
  });
  for (const [now, olds] of Object.entries(WAS)) for (const x of olds) if (home.has(now)) home.set(x, home.get(now)!);
  return (kept = { traces, home });
}
/** Поле из какого-нибудь готового решения: его автор знал, что в нём лежит. */
export const isKnownField = (key: string): boolean => known().home.has(key);
/** База другого шаблона: в ней лежат его поля. «Клиенты» P2P это не покупатели магазина, у них своя проверка. */
export const isStranger = (key: string, own: Base): boolean => Object.keys(own.fields).some((f) => ![undefined, key].includes(known().home.get(f)));
/** Роль с названием другой роли из шаблонов: «Управляющий складом» не «Управляющий», сколько бы слов ни совпало. */
export const isOtherRole = (key: string, name: string): boolean => known().traces.some((t) => [...t.roles].some(([k, names]) => k !== key && names.includes(low(name))));

/**
 * Как ещё называют ту же роль. Сама такая не подставляется: «Директор» бывает и наёмным, а вместе с местом он получил бы чужие права. О ней спрашивают.
 */
// без перевода: здесь слова сразу на двух языках
const AKA = new Map(`
  owner: директор, руководитель, владелец, собственник, хозяин, начальник, заведующий, управляющая, owner, director, head, boss, chief
  desk: ресепшн, ресепшион, рецепция, регистратура, регистратор, администратор, reception, receptionist, front desk
  packer: кладовщик, комплектовщик, сборщик заказов, заведующий складом, warehouse, storekeeper, packer
  manager: продавец, менеджер по продажам, отдел продаж, продажи, sales, salesperson, sales manager
  accountant: бухгалтерия, финансист, кассир, bookkeeper, finance, cashier
  master: специалист, исполнитель, specialist, technician
  coach: инструктор, преподаватель, instructor
  teacher: учитель, педагог, репетитор, тренер, tutor
  doctor: доктор, специалист, physician
  maker: исполнитель, сотрудник, specialist
  helper: ассистент, секретарь, assistant, secretary
  receiver: приёмка, мастер-приёмщик, администратор, service advisor
  keeper: кладовщик, склад, warehouse
  cleaner: уборка, клининг, housekeeping
  dispatcher: логист, оператор, operator
`.trim().split('\n').map((x): [string, string[]] => { const [key, list] = x.trim().split(': '); return [key, low(list).split(', ')]; }));
export const isAka = (key: string, name: string): boolean => !!AKA.get(key)?.includes(low(name));

/**
 * Роль own действительно та, которую шаблоны зовут key: так же названа или уже работает в базах и процессах такого шаблона.
 * Одного ключа мало: «Owner» и «Head» компания могла завести сама и для другого, а вместе с ключом роль получила бы финансы.
 */
export function isTheirRole(own: string, key: string, names: string[], now: Record<string, Items>): boolean {
  if (!now.roles[own]) return false;
  if (names.includes(low(now.roles[own].name))) return true;
  const old = former(`roles.${key}`).includes(`roles.${own}`);
  const from = known().traces.filter((t) => (old ? t.was.includes(`roles.${own}`) : t.roles.get(key)?.some((n) => names.includes(n))));
  const made = (p: Obj | undefined) => stepsOf(p?.def).some((s) => from.some((t) => t.steps.has(s)));
  const rights = (now.rights?.[own] ?? {}) as { bases?: Obj; processes?: Obj };
  return Object.keys(rights.bases ?? {}).some((b) => Object.keys((now.bases[b] as Base | undefined)?.fields ?? {}).some((f) => from.some((t) => t.fields.has(f))))
    || Object.keys(rights.processes ?? {}).some((p) => made(now.processes[p]))
    || Object.values(now.processes).some((p) => JSON.stringify(p.def).includes(`"roles.${own}"`) && made(p));
}

/**
 * Процесс с теми же шагами в системе уже есть, например его взяли из каталога. Место за местом видно, что у компании стоит вместо базы, поля и роли
 * шаблона: 'bases.orders' → 'bases.zakazy', 'so_sum' → 'summa'. Это ответы самого человека, они надёжнее любых совпадений.
 */
export function learn(mine: unknown, live: unknown, put: (theirs: string, own: string) => void): void {
  if (typeof mine === 'string' && typeof live === 'string') {
    const [a, b] = [mine, live].map((s) => s.match(/[\w.]*\w/g) ?? []);
    if (a.length !== b.length) return;
    a.forEach((x, i) => {
      const [p, q] = [x.split('.'), b[i].split('.')];
      if (p.length !== q.length) return;
      if (['bases', 'roles'].includes(p[0]) && p[0] === q[0]) put(`${p[0]}.${p[1]}`, `${q[0]}.${q[1]}`);
      p.forEach((y, n) => put(y, q[n]));
    });
  } else if (Array.isArray(mine) && Array.isArray(live)) {
    mine.forEach((x, i) => {
      const y = (isObj(x) && x.id !== undefined ? live.find((v) => isObj(v) && v.id === x.id) : undefined) ?? (mine.length === live.length ? live[i] : undefined);
      if (y !== undefined) learn(x, y, put);
    });
  } else if (isObj(mine) && isObj(live)) for (const k of Object.keys(mine)) learn(mine[k], live[k], put);
}

// ——— Поля и варианты ———

export interface Asked {
  key: string;
  type: string;
  names: string[];
  /** Поле, которым названа строка. */
  title: boolean;
  /** Поле компании, которое стоит на этом месте в уже работающем процессе. */
  taught?: string;
}
/**
 * Свои поля вместо полей шаблона. Сначала у всех полей самый верный признак, потом следующий, чтобы одно не заняло чужого.
 * Телефон и почту узнают и по виду: второй «Телефон» рядом с «Мобильным» человек вёл бы дважды. suits: годится ли поле по виду. taken: занятые, пополняется.
 */
export function pairFields(asked: Asked[], own: Base, suits: (key: string, mine: Field) => boolean, taken: Set<string>): Map<string, string> {
  const out = new Map<string, string>();
  const ways: ((a: Asked, k: string, f: Field) => boolean)[] = [
    (a, k) => k === a.key, (a, k) => former(a.key).includes(k), (a, k) => k === a.taught, (a, _, f) => a.names.includes(low(f.name)), (a, k) => a.title && k === own.title,
    (a, _, f) => (a.type === 'phone' || a.type === 'email') && f.type === a.type,
  ];
  for (const way of ways) for (const a of asked) {
    const hit = out.has(a.key) ? undefined : Object.entries(own.fields).find(([k, f]) => !taken.has(k) && suits(a.key, f) && way(a, k, f))?.[0];
    if (hit === undefined) continue;
    out.set(a.key, hit);
    taken.add(hit);
  }
  return out;
}
/** Вариант списка узнают по подписи, потом по ключу. add: чего в своём списке нет, уже со свободным ключом. */
export function matchOptions(list: Option[], mine: Field, labels: (id: string) => string[]): { pairs: Map<string, string>; add: Option[] } {
  const now = mine.options ?? [];
  const pairs = new Map<string, string>();
  const add: Option[] = [];
  for (const o of list) {
    const x = now.find((y) => labels(o.id).includes(low(y.label)));
    if (x) pairs.set(o.id, x.id);
  }
  const busy = new Set(pairs.values());
  for (const o of list) {
    if (pairs.has(o.id)) continue;
    const x = now.find((y) => y.id === o.id && !busy.has(y.id));
    let { id } = o;
    if (!x) {
      for (let n = 2; now.some((y) => y.id === id); n++) id = `${o.id}_${n}`;
      add.push({ ...o, id });
    }
    pairs.set(o.id, id);
  }
  return { pairs, add };
}
/** Ключи вариантов меняются там, где названо их поле: в условиях, записи значений, воронке и начальном значении. */
export function turnOptions<T>(value: T, by: Map<string, Map<string, string>>): T {
  if (!by.size) return value;
  const swap = (v: unknown, m: Map<string, string>): unknown => (typeof v === 'string' ? (m.get(v) ?? v) : Array.isArray(v) ? v.map((x) => swap(x, m)) : isObj(v) && 'value' in v ? { ...v, value: swap(v.value, m) } : v);
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (!isObj(v)) return v;
    const at = v.fieldId ?? v.field;
    const m = typeof at === 'string' ? by.get(at.slice(at.lastIndexOf('.') + 1)) : undefined;
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, m && (k === 'value' || k === 'stages') ? swap(x, m) : walk(x)]));
  };
  return walk(value) as T;
}
