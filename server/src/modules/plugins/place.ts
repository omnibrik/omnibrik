// Как настройка из файла модуля встаёт в эту систему: чужое не задевается, а правки людей обновление не затирает.
import { isObj, merge, refsIn, same, type Obj } from '@crm/shared/config/doc';
import { tr, type Lang } from '@crm/shared/i18n';
import type { Kept, PluginFile } from '@crm/shared/plugin';
import { labelOf } from '../config/describe.ts';
import type { Docs } from '../config/engine.ts';
import type { Names } from '../config/names.ts';
import { getPart } from '../config/registry.ts';
import { ownPart, PARTS, RIGHT_GROUPS } from './parts.ts';

export interface Known {
  part: string;
  local: string;
  id: string;
  own: boolean;
  /** Каким объект был сразу после прошлой установки, в ключах этой системы. */
  base: Obj | null;
  /** На каком языке он поставлен. null: поставлен раньше, чем это стали запоминать. */
  lang: Lang | null;
}
export interface Placed {
  parts: Docs;
  remove: string[];
  /** Адрес в файле → адрес здесь. */
  map: Map<string, string>;
  publish: string[];
  kept: Kept[];
  problems: string[];
  notes: string[];
  /** Что останется в системе без модуля: он больше не считает это своим. */
  left: string[];
  /** Значения, которые модуль хотел поставить на место правок людей: следующее обновление снова увидит, что правил человек. */
  wanted: Map<string, [path: string[], value: unknown][]>;
}

/** Адрес объекта (bases.goods) или его поля (bases.goods.left) в ключах этой системы. */
const moved = (v: string, map: Map<string, string>): string => {
  const at = /^([a-zA-Z]+\.[a-z][a-z0-9_]*)\.[a-z][a-z0-9_]*$/.exec(v)?.[1];
  return map.get(v) ?? (at && map.has(at) ? map.get(at)! + v.slice(at.length) : v);
};
const swap = (v: unknown, map: Map<string, string>): unknown =>
  typeof v === 'string' ? moved(v, map) : Array.isArray(v) ? v.map((x) => swap(x, map)) : isObj(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [map.get(k) ?? k, swap(x, map)])) : v;

/** Секреты настроек модуля лежат среди секретов системы под его именем: шаги процессов найдут их там. */
export const secretName = (code: string, id: string): string => `${code}.${id}`;
type Holder = { secret?: unknown; sign?: { secret?: unknown } | null };
/** Все места процессов, где назван секрет. */
export function secretsIn(value: unknown, change?: (name: string) => string): string[] {
  const out: string[] = [];
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (!isObj(v)) return;
    const x = v as Holder;
    if (v.kind === 'http' && typeof x.secret === 'string' && x.secret) {
      out.push(x.secret);
      if (change) x.secret = change(x.secret);
    }
    if (v.kind === 'answer' && isObj(x.sign) && typeof x.sign.secret === 'string' && x.sign.secret) {
      out.push(x.sign.secret);
      if (change) x.sign.secret = change(x.sign.secret);
    }
    Object.values(v).forEach(walk);
  };
  walk(value);
  return out;
}

/** Приводит объект к полному виду раздела: у необязательных свойств появляются обычные значения. */
function full(part: string, key: string, item: unknown): Obj {
  const r = getPart(part)!.schema.safeParse({ [key]: item });
  return (r.success ? (r.data as Record<string, Obj>)[key] : item) as Obj;
}


function setAt(v: Obj, [k, ...rest]: string[], value: unknown): void {
  if (!rest.length) v[k] = value;
  else {
    if (!isObj(v[k])) v[k] = {};
    setAt(v[k] as Obj, rest, value);
  }
}

/** Человеческое имя места внутри объекта: «Поле „Цена“, обязательное». */
function label(part: string, item: Obj | undefined, path: string[]): string {
  const [head, key, ...rest] = path;
  const group = isObj(item?.[head]) ? (item[head] as Obj) : null;
  const inner = key && isObj(group?.[key]) ? (group[key] as Obj) : null;
  if (inner && typeof inner.name === 'string') return tr('{what} «{name}»', { what: head === 'fields' ? tr('Поле') : head === 'views' ? tr('Вид⟨показа⟩') : head, name: inner.name }) + (rest.length ? `: ${rest.join('.')}` : '');
  const shape = (getPart(part)!.schema as unknown as { valueType?: { shape?: Record<string, never> } }).valueType?.shape;
  const text = labelOf(shape?.[head], head);
  return text ? text[0].toUpperCase() + text.slice(1) : head;
}

/**
 * Накладывает на нынешнее только то, что автор модуля поменял между версиями. Где человек поправил сам, там остаётся его значение.
 * take: места, где человек согласился взять версию модуля.
 */
function weave(o: { old: unknown; next: unknown; base: unknown; now: unknown; whole: readonly string[]; path: string[]; take: (path: string[]) => boolean; kept: (path: string[], next: unknown) => void; left: (path: string[]) => void }): unknown {
  const { old, next, base, now, path } = o;
  if (same(old, next)) return undefined;
  if (isObj(old) && isObj(next) && isObj(now) && !o.whole.includes(path.at(-1) ?? '')) {
    const out: Obj = {};
    for (const k of new Set([...Object.keys(old), ...Object.keys(next)])) {
      const here = [...path, k];
      if (!(k in next)) {
        // Поле или вид, который модулю больше не нужен: вместе с ним пропали бы значения, поэтому он остаётся.
        if (isObj(old[k])) o.left(here);
        continue;
      }
      const value = weave({ ...o, old: old[k], next: next[k], base: isObj(base) ? base[k] : undefined, now: now[k], path: here });
      if (value !== undefined) out[k] = value;
    }
    return Object.keys(out).length ? out : undefined;
  }
  if (same(now, next)) return undefined;
  if (now !== undefined && base !== undefined && !same(now, base) && !o.take(path)) {
    o.kept(path, next);
    return undefined;
  }
  return next;
}

const address = /^[a-zA-Z]+\.[a-z][a-z0-9_]*$/;

export function place(names: Names, docs: Docs, p: { code: string; file: PluginFile; old: PluginFile | null; known: Known[]; take: string[]; mayAll: (part: string) => boolean }): Placed {
  const out: Placed = { parts: {}, remove: [], map: new Map(), publish: [], kept: [], problems: [], notes: [], left: [], wanted: new Map() };
  const config = p.file.config as Record<string, Record<string, Obj>>;
  const known = (part: string, local: string) => p.known.find((k) => k.part === part && k.local === local);
  /** Объект модуля здесь: ключ и убран ли он в архив. */
  const here = (k: Known | undefined) => {
    const key = k && names.key(k.part, k.id);
    const found = key ? names.byKey(k.part, key) : null;
    return key && found ? { key, archived: !!found.archived } : null;
  };

  // Сначала имена: одни объекты ссылаются на другие.
  for (const [part, list] of Object.entries(config)) {
    const how = PARTS[part].how;
    if (how === 'rights') continue;
    const live = names.live(part);
    for (const [local, item] of Object.entries(list)) {
      const mine = here(known(part, local));
      if (mine) {
        out.map.set(`${part}.${local}`, `${part}.${mine.key}`);
        continue;
      }
      if (how === 'shared') {
        const name = String(item.name ?? '').trim().toLowerCase();
        const twin = part === 'roles' && item.admin === true ? live.find((x) => docs.roles?.[x.key]?.admin) : (live.find((x) => x.key === local) ?? live.find((x) => x.name.trim().toLowerCase() === name));
        out.map.set(`${part}.${local}`, `${part}.${twin?.key ?? local}`);
        continue;
      }
      let key = local;
      const taken = new Set([...out.map.values()]);
      for (let n = 2; names.byKey(part, key) || taken.has(`${part}.${key}`); n++) key = `${local.slice(0, 55)}_${n}`;
      out.map.set(`${part}.${local}`, `${part}.${key}`);
    }
  }
  const keyOf = (part: string, local: string) => out.map.get(`${part}.${local}`)!.slice(part.length + 1);
  const put = (part: string, key: string, item: unknown) => void ((out.parts[part] ??= {})[key] = item);
  const settings = new Map(p.file.settings.map((s) => [s.id, s]));
  const turn = (item: unknown): Obj => {
    const copy = swap(structuredClone(item), out.map) as Obj;
    secretsIn(copy, (name) => {
      if (settings.get(name)?.kind !== 'secret') out.problems.push(tr('Процесс берёт секрет «{name}», которого нет среди настроек модуля', { name }));
      return secretName(p.code, name);
    });
    return copy;
  };
  const oldMap = new Map(out.map);
  if (p.old) for (const [part, list] of Object.entries(p.old.config as Record<string, Obj>)) for (const local of Object.keys(list)) {
    const mine = here(known(part, local));
    if (mine) oldMap.set(`${part}.${local}`, `${part}.${mine.key}`);
  }
  const turnOld = (item: unknown): Obj => {
    const copy = swap(structuredClone(item), oldMap) as Obj;
    secretsIn(copy, (name) => secretName(p.code, name));
    return copy;
  };

  const fresh = new Set<string>();
  for (const [part, list] of Object.entries(config)) {
    const how = PARTS[part].how;
    if (how === 'rights') continue;
    const whole = getPart(part)!.whole ?? [];
    for (const [local, raw] of Object.entries(list)) {
      const key = keyOf(part, local);
      const path = `${part}.${key}`;
      const title = tr('{what} «{name}»', { what: tr(PARTS[part].one), name: String((raw as Obj).name ?? local) });
      if (how === 'shared') {
        // Убранное в архив возвращается: на него ссылаются процессы и базы модуля.
        const twin = names.byKey(part, key);
        if (twin && !twin.archived) out.notes.push(tr('{title}: такая уже есть, модуль пользуется ею', { title }));
        else {
          // Роль из модуля приходит без единого права: что ей можно, решает администратор.
          const item = part === 'roles' ? { name: raw.name, color: raw.color, about: raw.about } : raw;
          put(part, key, turn(Object.fromEntries(Object.entries(item).filter(([, v]) => v !== undefined))));
        }
        continue;
      }
      const next = turn(raw);
      const basesOfFields = [...JSON.stringify(next).matchAll(/"(bases\.[a-z][a-z0-9_]*)\.[a-z][a-z0-9_]*"/g)].map((m) => m[1]);
      for (const ref of new Set([...refsIn(next), ...basesOfFields])) needRef(ref, title);
      if (part === 'sections') for (const b of Array.isArray(next.blocks) ? (next.blocks as Obj[]) : []) if (b?.kind === 'module' && b.module !== p.code && !p.file.needs.includes(String(b.module))) out.problems.push(tr('{title}: блок модуля «{name}», которого нет в needs', { title, name: String(b.module) }));
      const k = known(part, local);
      const now = docs[part]?.[key] as Obj | undefined;
      const oldRaw = (p.old?.config as Record<string, Obj> | undefined)?.[part]?.[local];
      if (k && here(k)?.archived && p.old) {
        // Модуль работал, а человек убрал этот объект: обновление его не возвращает.
        out.kept.push({ path, title, lines: [tr('Вы убрали это в архив, поэтому обновление его не вернёт')] });
        continue;
      }
      if (part === 'processes' && next.published === true) out.publish.push(path);
      if (!k || !now) {
        fresh.add(path);
        put(part, key, next);
        continue;
      }
      if (!p.old || oldRaw === undefined) {
        // Модуль ставят снова: база с данными осталась от прошлого раза, её дополняем, а не переписываем.
        const extra = merge(next, now, whole);
        if (!same(extra, now)) put(part, key, extra);
        continue;
      }
      const lines: string[] = [];
      const want: [string[], unknown][] = [];
      const patch = weave({
        old: full(part, key, turnOld(oldRaw)), next: full(part, key, next), base: k.base ?? undefined, now, whole, path: [], take: (at) => p.take.some((t) => t === path || t === `${path}.${at.join('.')}`),
        kept: (at, value) => {
          want.push([at, value]);
          lines.push(label(part, now, at));
        },
        left: (at) => void out.notes.push(tr('{title}: «{name}» модулю больше не нужно, оно осталось вместе с данными', { title, name: label(part, now, at) })),
      });
      if (lines.length) {
        out.kept.push({ path, title, lines: [...new Set(lines)] });
        out.wanted.set(path, want);
        out.publish = out.publish.filter((x) => x !== path);
      }
      if (patch !== undefined) put(part, key, patch);
      else out.publish = out.publish.filter((x) => x !== path);
    }
  }

  // Права ролей действуют только на новое: на прежнее их уже раздал администратор.
  for (const [local, raw] of Object.entries(config.rights ?? {})) {
    const role = out.map.get(`roles.${local}`) ?? (names.byKey('roles', local) ? `roles.${local}` : null);
    if (!role) {
      out.problems.push(tr('Права роли «{name}»: самой роли в модуле нет', { name: local }));
      continue;
    }
    if (docs.roles?.[role.slice(6)]?.admin) continue;
    for (const [group, list] of Object.entries(raw)) {
      const empty = list === null || list === 'none' || (Array.isArray(list) && !list.length) || (isObj(list) && !Object.keys(list).length);
      if (empty) continue;
      if (!RIGHT_GROUPS.includes(group) || !isObj(list)) {
        out.problems.push(tr('Права роли «{name}»: модуль открывает только свои объекты, а здесь «{group}»', { name: local, group }));
        continue;
      }
      for (const [obj, value] of Object.entries(list)) {
        const target = Object.hasOwn(config[group] ?? {}, obj) ? out.map.get(`${group}.${obj}`) : undefined;
        if (!target) out.problems.push(tr('Права роли «{name}»: «{path}» это не объект модуля', { name: local, path: `${group}.${obj}` }));
        else if (fresh.has(target)) {
          const all = (out.parts.rights ??= {}) as Record<string, Record<string, Obj>>;
          ((all[role.slice(6)] ??= {})[group] ??= {})[target.slice(group.length + 1)] = value;
        }
      }
    }
  }

  // Чего в новой версии больше нет.
  if (p.old) for (const k of p.known.filter((x) => x.own && !Object.hasOwn(config[x.part] ?? {}, x.local))) {
    const mine = here(k);
    const now = mine && !mine.archived ? (docs[k.part]?.[mine.key] as Obj | undefined) : undefined;
    out.left.push(`${k.part}.${k.local}`);
    if (!mine || !now) continue;
    const path = `${k.part}.${mine.key}`;
    const title = tr('{what} «{name}»', { what: tr(PARTS[k.part].one), name: String(now.name ?? k.local) });
    if (k.part === 'bases') out.notes.push(tr('{title}: модулю больше не нужна, она осталась вместе с данными', { title }));
    else if (!same(now, k.base) && !p.take.includes(path)) out.kept.push({ path, title, lines: [tr('В новой версии этого нет, но вы это меняли, поэтому оно осталось')] });
    else out.remove.push(path);
  }
  return out;

  function needRef(ref: string, title: string): void {
    if (!address.test(ref)) return;
    const part = ref.split('.')[0];
    if (!getPart(part) || [...out.map.values()].includes(ref)) return;
    if (part === 'currencies') return;
    if (PARTS[part]?.how === 'shared') {
      if (!names.byKey(part, ref.slice(part.length + 1))) out.problems.push(tr('{title}: ссылается на «{ref}», которого нет ни в модуле, ни в системе', { title, ref }));
      return;
    }
    if (ownPart(part) && p.mayAll(part) && names.byKey(part, ref.slice(part.length + 1))) return;
    out.problems.push(tr('{title}: ссылается на «{ref}», а это не объект модуля и доступа к нему он не просил', { title, ref }));
  }
}

/** Что запомнить об объекте после установки: на месте правок человека стоит то, что хотел модуль. */
export function remembered(now: Obj | undefined, wanted: [string[], unknown][] | undefined): Obj | null {
  if (!now) return null;
  const copy = structuredClone(now);
  for (const [path, value] of wanted ?? []) setAt(copy, path, value);
  return copy;
}
