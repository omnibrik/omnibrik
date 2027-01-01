// Документ настройки: вся настройка системы без данных людей. Объекты связаны адресами вида «роли.ключ»: roles.lead, bases.orders.fields.amount.
import { mark } from '../i18n.ts';
import type { Started } from '../process.ts';
import type { TemplateCard } from './catalog.ts';

export const CONFIG_VERSION = 1;

export interface ConfigDoc {
  /** Версия формата. Старые версии переводит upgradeDoc. */
  version: number;
  /** Название и описание: у шаблона и у файла, который передают другим. */
  name?: string;
  about?: string;
  /**
   * Разделы по ключам. Документ дополняет систему: чего в нём нет, то остаётся как было.
   * У объекта тоже можно указать только то, что меняется.
   */
  parts: Record<string, unknown>;
  /** Что удалить: адреса объектов. Отсутствие объекта в parts ничего не удаляет. */
  remove?: string[];
  /** Примеры строк: { ключ базы: [{ ключ поля: значение }] }. Появляются, только если человек оставил галочку, и только в базе, где строк ещё нет. */
  examples?: Record<string, Record<string, unknown>[]>;
}

export type Obj = Record<string, unknown>;

/**
 * Значение, которое нельзя выносить наружу: сотрудник, строка базы, ключ доступа в заголовке запроса.
 * При применении оно остаётся таким, какое уже есть в системе.
 */
export const HIDDEN = '•••';

/** Откуда пришло изменение: руками в интерфейсе, из файла, из шаблона, от ИИ-агента, от программы по ключу или откатом. */
export type ConfigSource = 'hand' | 'file' | 'template' | 'agent' | 'undo' | 'copy' | 'api';
export const SOURCES: Record<ConfigSource, string> = { hand: mark('Вручную'), file: mark('Файл настройки'), template: mark('Шаблон'), agent: mark('ИИ-агент'), undo: mark('Откат'), copy: mark('Пробная копия'), api: mark('Программа') };

export type ChangeKind = 'add' | 'change' | 'remove';
export interface Change {
  part: string;
  /** Адрес объекта. У разделов без отдельных объектов равен ключу раздела. */
  path: string;
  kind: ChangeKind;
  /** «Роль „Руководитель“». */
  title: string;
  /** Что именно изменится, по строке на изменение. */
  lines: string[];
}
/** loss: пропадут значения; rights: кто-то сможет больше; code: в процессе есть код; publish: процесс сразу заработает; note: полезно знать. */
export type WarningKind = 'loss' | 'rights' | 'code' | 'publish' | 'note';
export interface Warning {
  kind: WarningKind;
  text: string;
  path?: string;
}
/** Примеры одной базы: их названия человек видит до установки. */
export interface ExampleList {
  /** Адрес базы. */
  base: string;
  name: string;
  rows: string[];
}
export interface Problem {
  text: string;
  path?: string;
}
export interface Plan {
  /** Отпечаток: применить можно только то, что показано. Меняется, если за это время поменяли систему. */
  stamp: string;
  changes: Change[];
  warnings: Warning[];
  /** Пока они есть, применить нельзя. */
  problems: Problem[];
  /** Какие примеры строк можно добавить вместе с документом. Нет: примеров нет, или строки в этих базах уже есть. */
  examples?: ExampleList[];
}

export interface PlanOptions {
  /** true: опубликовать все процессы, которые в документе отмечены работающими; список адресов: только эти. Без него процессы остаются черновиками. */
  publish?: boolean | string[];
  /** Добавить примеры строк из документа. Без него план только перечисляет их. */
  examples?: boolean;
  /** Чего делать нельзя, даже если право есть: так ключ ИИ-агента ограничен сильнее своего владельца. */
  deny?: ('rights' | 'code' | 'loss' | 'remove')[];
}

/** Раздел для списков в интерфейсе и для ИИ-агента. */
export interface PartInfo {
  key: string;
  title: string;
  about: string;
  /** Раздел без отдельных объектов: название системы, рабочее время. */
  single: boolean;
  /** Хватает ли прав, чтобы видеть и менять этот раздел. */
  allowed: boolean;
  items: { key: string; name: string }[];
}

export interface HistoryItem {
  id: number;
  at: string;
  userId: string | null;
  source: ConfigSource;
  /** Название шаблона, файла или ключа агента. */
  label: string;
  changes: Change[];
  /** Часть изменений скрыта: у смотрящего нет прав на эти разделы. */
  partial: boolean;
  undoneBy: number | null;
  undoOf: number | null;
}

export interface TemplateInfo {
  id: string;
  name: string;
  about: string;
  /** Готовый шаблон из поставки: его нельзя удалить. */
  builtin: boolean;
  icon: string;
  createdAt: string | null;
  /** Что внутри: раздел, названия объектов и их описания в том же порядке. starts: кто запускает каждый процесс. */
  contents: { part: string; title: string; names: string[]; abouts?: string[]; starts?: Started[] }[];
  /** Внутри есть ещё разделы или объекты, которые этому человеку не открыты. */
  partial: boolean;
  /** Группа, слова поиска и честная строка. null: шаблон сохранили в этой системе. */
  card: TemplateCard | null;
}

export type SetupStep = 'brand' | 'currency' | 'template' | 'people';
export interface Setup {
  /** Мастер ещё не закрывали: его показывают при входе администратора. */
  fresh: boolean;
  done: SetupStep[];
  skipped: SetupStep[];
}

export const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Сравнение без учёта порядка ключей: порядок объектов сравнивают отдельно, см. orderOf. */
export function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => same(x, b[i]));
  if (!isObj(a) || !isObj(b)) return false;
  const keys = Object.keys(a).filter((k) => a[k] !== undefined);
  return keys.length === Object.keys(b).filter((k) => b[k] !== undefined).length && keys.every((k) => k in b && same(a[k], b[k]));
}

/** Порядок общих ключей. null, если patch называет не все: тогда он порядок не задаёт. */
export function orderOf(current: Obj, patch: Obj): string[] | null {
  const wanted = Object.keys(patch);
  return Object.keys(current).every((k) => k in patch) ? wanted : null;
}

/** Накладывает patch на текущее. whole: свойства, которые заменяются целиком, например описание процесса. */
export function merge(current: unknown, patch: unknown, whole: readonly string[] = []): unknown {
  if (patch === undefined) return current;
  if (!isObj(patch) || !isObj(current)) return patch;
  const keys = orderOf(current, patch) ?? [...new Set([...Object.keys(current), ...Object.keys(patch)])];
  return Object.fromEntries(keys.map((k) => [k, whole.includes(k) && patch[k] !== undefined ? patch[k] : merge(current[k], patch[k], whole)]));
}

/** Подходит ли адрес внутри раздела под образец: «*», «*.fields.*». */
export const fits = (path: string[], pattern: string): boolean => {
  const parts = pattern.split('.');
  return parts.length === path.length && parts.every((p, i) => p === '*' || p === path[i]);
};

/**
 * Обратное изменение: возвращает только то, что поменялось от before к after, остальное не трогает.
 * touched: места, которые с тех пор снова поменяли, судя по current.
 */
export function revert(before: unknown, after: unknown, current: unknown, o: { whole: readonly string[]; removable: readonly string[]; single?: boolean }): { patch: unknown; remove: string[][]; touched: string[][] } {
  const remove: string[][] = [];
  const touched: string[][] = [];
  const walk = (b: unknown, a: unknown, c: unknown, path: string[]): unknown => {
    if (same(b, a) && !(isObj(b) && isObj(a) && Object.keys(b).join() !== Object.keys(a).join())) return undefined;
    if (isObj(b) && isObj(a) && !o.whole.includes(path.at(-1) ?? '')) {
      const out: Obj = {};
      const now = isObj(c) ? c : {};
      for (const k of Object.keys(b)) {
        const next = walk(b[k], a[k], now[k], [...path, k]);
        if (next !== undefined) out[k] = next;
      }
      for (const k of Object.keys(a)) {
        if (k in b) continue;
        const here = [...path, k];
        if (!(k in now)) continue;
        if (o.removable.some((p) => fits(here, p))) remove.push(here);
        // Права исчезают вместе с ролью, отдельно их удалять не нужно.
        else if (o.single || here.length > 1) out[k] = null;
      }
      // Порядок поменяли: называем все объекты в прежнем порядке, пустая правка сам объект не трогает.
      const common = Object.keys(b).filter((k) => k in a);
      if (common.join() !== Object.keys(a).filter((k) => k in b).join() && common.every((k) => isObj(b[k]))) {
        const rest = Object.keys(now).filter((k) => !(k in b));
        return Object.fromEntries([...Object.keys(b), ...rest].filter((k) => k in now || k in out).map((k) => [k, out[k] ?? {}]));
      }
      return Object.keys(out).length ? out : undefined;
    }
    if (a !== undefined && !same(a, c)) touched.push(path);
    return b;
  };
  return { patch: walk(before, after, current, []), remove, touched };
}

/** Адреса внутри значения: по ним находится то, без чего выбранное не будет работать. */
export function refsIn(value: unknown, out = new Set<string>()): Set<string> {
  if (typeof value === 'string') {
    if (/^[a-zA-Z]+\.[a-z][a-z0-9_]*$/.test(value)) out.add(value);
  } else if (Array.isArray(value)) value.forEach((x) => refsIn(x, out));
  else if (isObj(value)) {
    for (const [k, v] of Object.entries(value)) {
      refsIn(k, out);
      if (k === 'currency' && typeof v === 'string') out.add(`currencies.${v}`);
      refsIn(v, out);
    }
  }
  return out;
}
