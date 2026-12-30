// Подключённые сервисы (серверы MCP): схема инструмента превращается в понятные поля формы, а заполненная форма обратно в аргументы.
import { isObj, type Obj } from './config/doc.ts';
import { parseNumber, type Json } from './fields.ts';
import { tr } from './i18n.ts';

/** Разрешённый инструмент: таким его видят конструктор и проверка процесса. */
export interface ToolInfo {
  name: string;
  title: string;
  about: string;
  /** JSON Schema аргументов и, если сервис её прислал, ответа. */
  input: Obj;
  output: Obj | null;
  /** Меняет данные в сервисе. Так считается всегда, пока сам сервис не сказал, что инструмент только читает. */
  changes: boolean;
  /** Разрешён документом настройки, но сервис после переноса ещё не проверяли: какие у инструмента поля, неизвестно. */
  unseen?: boolean;
}
export interface ServiceInfo {
  id: string;
  name: string;
  tools: ToolInfo[];
}

/** GET /api/connections */
export interface ConnectionView {
  id: string;
  name: string;
  about: string;
  url: string;
  auth: 'none' | 'key' | 'oauth';
  /** Заголовок, в котором уходит ключ. */
  header: string;
  hasKey: boolean;
  /** Программа, заранее зарегистрированная в сервисе: нужна, если он не умеет регистрировать сам. */
  clientId: string;
  /** new: ещё не проверяли, login: нужно войти, ok: работает, error: не отвечает. */
  status: 'new' | 'login' | 'ok' | 'error';
  error: string | null;
  checkedAt: string | null;
  tools: ToolView[];
  usedIn: string[];
}
export interface ToolView {
  name: string;
  title: string;
  about: string;
  changes: boolean;
  /** Сервис предупреждает, что инструмент удаляет или заменяет данные. */
  destroys: boolean;
  allowed: boolean;
  /** Появился после прошлого решения администратора. */
  fresh: boolean;
  /** Сервис его больше не предлагает. */
  gone: boolean;
  /** Что поменялось с тех пор, как администратор его разрешил. */
  news: string[];
  fields: { name: string; hint: string; required: boolean }[];
}

export type ToolKind = 'text' | 'number' | 'integer' | 'bool' | 'enum' | 'list' | 'json';
export interface ToolField {
  /** Путь через точку, по нему шаг хранит значение. */
  path: string;
  keys: string[];
  name: string;
  hint: string;
  kind: ToolKind;
  /** Для enum: допустимые значения. */
  options?: Json[];
  /** Для list: что внутри списка. */
  items?: ToolKind;
  /** Обязательно вместе со всеми объектами, внутри которых лежит. */
  required: boolean;
  /** Обязательно, если заполнено что-то рядом. */
  needed: boolean;
}

const MAX_DEPTH = 3;
const MAX_FIELDS = 100;

/** Раскрывает ссылки, «или пусто» и обёртки из одного варианта. */
function plain(raw: unknown, root: Obj, depth = 0): Obj {
  const s = isObj(raw) ? raw : {};
  if (depth > 8) return {};
  if (typeof s.$ref === 'string') {
    let at: unknown = root;
    for (const key of s.$ref.replace(/^#\/?/, '').split('/').filter(Boolean)) at = isObj(at) ? at[key.replaceAll('~1', '/').replaceAll('~0', '~')] : undefined;
    return { ...plain(at, root, depth + 1), ...(s.description ? { description: s.description } : {}) };
  }
  const list = (Array.isArray(s.anyOf) ? s.anyOf : Array.isArray(s.oneOf) ? s.oneOf : []).map((x) => plain(x, root, depth + 1)).filter((x) => x.type !== 'null');
  const about = { ...(s.title ? { title: s.title } : {}), ...(s.description ? { description: s.description } : {}) };
  if (list.length === 1) return { ...list[0], ...about };
  if (list.length > 1) {
    const values = list.flatMap((x) => ('const' in x ? [x.const] : Array.isArray(x.enum) ? x.enum : [undefined]));
    return values.includes(undefined) ? about : { ...about, enum: values as Json[] };
  }
  if (Array.isArray(s.allOf)) return Object.assign({}, ...s.allOf.map((x) => plain(x, root, depth + 1)), s, { allOf: undefined });
  if (Array.isArray(s.type)) {
    const types = s.type.filter((t) => t !== 'null');
    return { ...s, type: types.length === 1 ? types[0] : undefined };
  }
  return s;
}
function kindOf(s: Obj): ToolKind {
  if (Array.isArray(s.enum) || 'const' in s) return 'enum';
  switch (s.type) {
    case 'string': return 'text';
    case 'number': return 'number';
    case 'integer': return 'integer';
    case 'boolean': return 'bool';
    default: return 'json';
  }
}
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** Поля формы из схемы. Вложенные объекты раскладываются, а то, что формой не показать, пишут как JSON. */
export function toolFields(schema: Obj | null | undefined): ToolField[] {
  const root = isObj(schema) ? schema : {};
  const out: ToolField[] = [];
  const walk = (s: Obj, keys: string[], must: boolean, title: string) => {
    const required = Array.isArray(s.required) ? s.required : [];
    for (const [key, raw] of Object.entries(isObj(s.properties) ? s.properties : {})) {
      if (out.length >= MAX_FIELDS) return;
      const p = plain(raw, root);
      const own = required.includes(key);
      const at = [...keys, key];
      const label = text(p.title, 100) || key;
      const name = title ? `${title}: ${label}` : label;
      if (isObj(p.properties) && Object.keys(p.properties).length && at.length < MAX_DEPTH) {
        walk(p, at, must && own, name);
        continue;
      }
      const inner = p.type === 'array' ? kindOf(plain(p.items, root)) : 'json';
      const kind = p.type === 'array' && inner !== 'json' ? 'list' : kindOf(p);
      out.push({
        path: at.join('.'), keys: at, name, hint: text(p.description, 600), kind, required: must && own, needed: own,
        ...(kind === 'enum' ? { options: ('const' in p ? [p.const] : (p.enum as unknown[])).filter((x) => x !== null).slice(0, 300) as Json[] } : {}),
        ...(kind === 'list' ? { items: inner } : {}),
      });
    }
  };
  walk(plain(root, root), [], true, '');
  return out;
}

// без перевода: так отвечают чужие сервисы
const YES = ['да', 'true', '1', 'yes'];
// без перевода: так отвечают чужие сервисы
const NO = ['нет', 'false', '0', 'no'];
/** Значение заявки в том виде, которого ждёт сервис. undefined: такого значения быть не может. */
function fit(kind: ToolKind, v: Json, options?: Json[]): Json | undefined {
  switch (kind) {
    case 'text': return typeof v === 'object' ? (Array.isArray(v) && v.every((x) => typeof x !== 'object') ? v.join(', ') : JSON.stringify(v)) : String(v);
    case 'number':
    case 'integer': {
      const n = typeof v === 'number' ? v : typeof v === 'string' ? parseNumber(v) : null;
      return n === null || (kind === 'integer' && !Number.isInteger(n)) ? undefined : n;
    }
    case 'bool': {
      if (typeof v === 'boolean') return v;
      const s = String(v).trim().toLowerCase();
      return YES.includes(s) ? true : NO.includes(s) ? false : undefined;
    }
    case 'enum': return options?.find((x) => x === v) ?? options?.find((x) => String(x).toLowerCase() === String(v).trim().toLowerCase());
    default: return v;
  }
}

/** Собирает аргументы вызова. Ошибки по пути поля: до сервиса такой вызов не доходит. */
export function toolArgs(fields: ToolField[], given: Map<string, Json | undefined>): { args: Obj; errors: Record<string, string> } {
  const args: Obj = {};
  const errors: Record<string, string> = {};
  const parent = (keys: string[], make: boolean): Obj | undefined => {
    let at: Obj | undefined = args;
    for (const k of keys.slice(0, -1)) {
      if (!at) return undefined;
      if (!Object.hasOwn(at, k)) {
        if (!make) return undefined;
        // Имя вроде __proto__ приходит от чужого сервиса: обычное присваивание поменяло бы сам объект.
        Object.defineProperty(at, k, { value: {}, enumerable: true, writable: true, configurable: true });
      }
      at = at[k] as Obj;
    }
    return at;
  };
  for (const f of fields) {
    const raw = given.get(f.path);
    if (raw === undefined || raw === null || raw === '' || (Array.isArray(raw) && !raw.length)) continue;
    let value: Json | undefined;
    if (f.kind === 'json') {
      try {
        value = typeof raw === 'string' ? (JSON.parse(raw) as Json) : raw;
      } catch {
        errors[f.path] = tr('«{name}»: здесь нужен JSON, а он записан с ошибкой', { name: f.name });
        continue;
      }
    } else if (f.kind === 'list') {
      const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/[\n;,]/).map((x) => x.trim()).filter(Boolean) : [raw];
      const ready = list.map((x) => fit(f.items ?? 'text', x));
      value = ready.includes(undefined) ? undefined : (ready as Json[]);
    } else value = fit(f.kind, raw, f.options);
    if (value === undefined) {
      const need = { text: tr('текст'), number: tr('число'), integer: tr('целое число'), bool: tr('«да» или «нет»'), enum: (f.options ?? []).slice(0, 10).map(String).join(', '), list: tr('список'), json: 'JSON' }[f.kind];
      errors[f.path] = tr('«{name}»: сервис такое значение не примет. Подходит: {need}', { name: f.name, need });
      continue;
    }
    Object.defineProperty(parent(f.keys, true)!, f.keys.at(-1)!, { value, enumerable: true, writable: true, configurable: true });
  }
  for (const f of fields) {
    if (errors[f.path] || !(f.required || f.needed)) continue;
    const at = parent(f.keys, false);
    if (f.required ? !at || !Object.hasOwn(at, f.keys.at(-1)!) : at && at !== args && !Object.hasOwn(at, f.keys.at(-1)!)) errors[f.path] = tr('Не заполнено: {name}', { name: f.name });
  }
  return { args, errors };
}

/** Что можно взять из ответа: пути из схемы ответа. */
export const answerPaths = (tool: Pick<ToolInfo, 'output'> | undefined): { path: string; name: string; kind: ToolKind }[] =>
  tool?.output ? toolFields(tool.output).map(({ path, name, kind }) => ({ path, name, kind })) : [];
