// Общее для проверок «каждый адрес» и «странные данные»: случайность с зерном, образцы по схеме, порча запроса и слежка за базой.
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import { root } from '../src/config.ts';
import type { Sql } from '../src/db.ts';
import type { TestApp } from './helpers.ts';
import { quiet, routes, shapes, type Shot } from './every-read.ts';

export const NOWHERE = '00000000-0000-4000-8000-000000000000';

// ——— Случайность ———

export interface Rand {
  (): number;
  int: (from: number, to: number) => number;
  of: <T>(list: readonly T[]) => T;
  is: (chance: number) => boolean;
}
/** Одно зерно, одни и те же запросы: упавшее повторяется командой CRM_SEED=<зерно>. */
export function random(seed: number): Rand {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return Object.assign(next, { int: (from: number, to: number) => from + Math.floor(next() * (to - from + 1)), of: <T>(list: readonly T[]) => list[Math.floor(next() * list.length)], is: (chance: number) => next() < chance });
}

// ——— Что записал запрос ———

/** Каждая запись в любую таблицу оставляет след. Отменённая транзакция уносит и его. */
export async function watchWrites(sql: Sql): Promise<() => Promise<string[]>> {
  await sql.unsafe(`create unlogged table every_writes (name text, op text);
    create function every_write() returns trigger language plpgsql as $f$ begin insert into every_writes values (tg_table_name, lower(tg_op)); return null; end $f$;
    do $f$ declare x record; begin
      for x in select c.oid::regclass as t from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relispartition and c.relname not in ('every_writes', 'migrations') loop
        execute format('create trigger every_write after insert or update or delete on %s for each row execute function every_write()', x.t);
      end loop; end $f$`);
  return async () => (await sql<{ name: string; op: string }[]>`with x as (delete from every_writes returning name, op) select distinct name, op from x order by 1, 2`).map((x) => `${x.op} ${x.name}`);
}

// ——— Настоящие объекты ———

const TABLE: Record<string, string> = {
  user: 'users', lead: 'users', member: 'users', person: 'users', doer: 'users', starter: 'users', owner: 'users', approver: 'users', 'motivation/people': 'users', 'time/people': 'users', 'telegram/people': 'users', 'finance/payrolls/people': 'users',
  base: 'bases', role: 'roles', team: 'teams', process: 'processes', row: 'rows', client: 'rows', target: 'rows', 'portal-clients': 'rows', into: 'rows', from: 'rows', file: 'files', photo: 'files', logo: 'files', cover: 'files', image: 'files', kind: 'process_kinds', kinds: 'process_kinds',
  comments: 'row_comments', 'config/templates': 'config_templates', inbox: 'dialogs', dialog: 'dialogs', 'inbox/request': 'requests', request: 'requests', 'inbox/messages': 'client_messages', 'inbox/replies': 'reply_templates', reply: 'reply_templates',
  'knowledge/articles': 'kb_articles', article: 'kb_articles', 'knowledge/sections': 'kb_sections', 'articles/versions': 'kb_versions', version: 'kb_versions', 'mail/boxes': 'mailboxes', mailbox: 'mailboxes', box: 'mailboxes', 'mail/letters': 'client_messages', modules: 'plugins',
  'talk/messages': 'talk_messages', message: 'talk_messages', 'talk/chats': 'chats', 'chats/open': 'chats', chat: 'chats', 'telegram/bots': 'telegram_bots', bot: 'telegram_bots', 'telegram/groups': 'telegram_groups', group: 'telegram_groups',
  'guard/limits': 'view_limits', 'guard/alerts': 'view_alerts', keys: 'api_keys', key: 'api_keys', 'motivation/grades': 'grades', grade: 'grades', 'motivation/lines': 'grade_lines', line: 'grade_lines', 'motivation/promotions': 'promotion_rules', 'motivation/rules': 'commission_rules', 'motivation/users': 'users',
  'shifts/kinds': 'shift_kinds', shiftkind: 'shift_kinds', 'shifts/needs': 'shift_needs', need: 'shift_needs', 'shifts/asks': 'shift_asks', 'shifts/edits': 'shift_edits', shift: 'shifts', 'time/fixes': 'work_fixes', fix: 'work_fixes', 'webhooks/deliveries': 'webhook_deliveries', consents: 'document_consents',
  'finance/pay-terms': 'pay_terms', 'finance/pay-schemes': 'pay_schemes', scheme: 'pay_schemes', 'finance/rate-sets': 'rate_sets', set: 'rate_sets', rateset: 'rate_sets', 'finance/rate-sources': 'rate_sources', source: 'rate_sources', 'finance/mine': 'payrolls', account: 'accounts', toaccount: 'accounts', payaccount: 'accounts', category: 'categories', project: 'projects', company: 'companies',
  'agents/asks': 'agent_asks', 'system/asks': 'system_asks', 'signin/ways': 'signin_ways', 'ways/app': 'signin_ways', device: 'signin_devices', 'password-slips': 'password_slips', 'watch/drafts': 'processes', 'watch/rules': 'processes', issued: 'issued_rows', report: 'reports', section: 'sections', calculator: 'calculators', paper: 'papers', connection: 'connections', document: 'documents', accrual: 'accruals', payroll: 'payrolls', news: 'news', view: 'views', field: 'fields', task: 'tasks',
  'papers/processes': 'processes', 'portal/processes': 'processes', 'portal/tasks': 'tasks', 'portal/requests': 'requests', 'portal/files': 'files', 'portal/bookings': 'slot_bookings', 'site/files': 'files',
};
/** Ссылки вместо номеров: их хранят открыто. */
const TOKEN: Record<string, string> = { start: 'process_links', 'site/forms': 'process_links', 'embed/form': 'process_links', hook: 'process_links', answer: 'answer_links' };

export interface FieldLike { id: string; type: string; options?: { id: string }[]; required?: boolean }
export interface World {
  seed: number;
  t: TestApp;
  r: Rand;
  ids: Map<string, string[]>;
  tokens: Map<string, string[]>;
  bases: Map<string, FieldLike[]>;
  refresh: (tables?: string[]) => Promise<void>;
}
export async function worldOf(t: TestApp, seed: number): Promise<World> {
  const r = random(seed);
  const { sql } = t;
  const tables = (await sql<{ name: string }[]>`select table_name as name from information_schema.columns where table_schema = 'public' and column_name = 'id' and table_name not in (select inhrelid::regclass::text from pg_inherits)`).map((x) => x.name);
  const w: World = {
    seed, t, r, ids: new Map(), tokens: new Map(), bases: new Map(),
    async refresh(only) {
      for (const name of only ? tables.filter((x) => only.includes(x)) : tables) w.ids.set(name, (await sql<{ id: string }[]>`select id::text as id from ${sql(name)} order by random() limit 60`).map((x) => x.id).sort());
      if (!only || only.includes('currencies')) w.ids.set('currencies', (await sql<{ id: string }[]>`select code as id from currencies order by 1`).map((x) => x.id));
      if (!only || only.includes('process_links')) w.tokens.set('process_links', (await sql<{ token: string }[]>`select token from process_links where token is not null`).map((x) => x.token));
      if (!only || only.includes('answer_links')) w.tokens.set('answer_links', (await sql<{ token: string }[]>`select token from answer_links`).map((x) => x.token));
      if (!only || only.includes('fields')) {
        w.bases.clear();
        for (const f of await sql<{ base: string; id: string; type: string; options: { id: string }[] | null }[]>`select base_id::text as base, id, type, config -> 'options' as options from fields where archived_at is null order by id`) w.bases.set(f.base, [...(w.bases.get(f.base) ?? []), { ...f, options: f.options ?? undefined }]);
      }
    },
  };
  await w.refresh();
  return w;
}
const one = (word: string) => word.replace(/ies$/, 'y').replace(/(ss|x|ch)es$/, '$1').replace(/s$/, '');
/** Таблица по имени поля или по адресу: baseId → bases, finance/pay-terms → pay_terms. */
export function tableOf(w: World, name: string): string | undefined {
  const key = name.replace(/_?Ids?$/i, '').toLowerCase();
  const hit = TABLE[name] ?? TABLE[key] ?? TABLE[one(key)];
  if (hit) return hit;
  const plain = (name.split('/').at(-1) ?? name).replace(/-/g, '_');
  return [plain, `${key}s`].find((x) => w.ids.has(x));
}
const idOf = (w: World, name: string): string => {
  const list = w.ids.get(tableOf(w, name) ?? '') ?? [];
  return list.length ? w.r.of(list) : NOWHERE;
};

/** Настоящий адрес вместо шаблона: /api/bases/:id → номер одной из баз. */
export function fill(w: World, url: string): string {
  const parts = url.replace(/^\/api\//, '').split('/');
  const fixed = (i: number) => parts.slice(0, i).filter((x) => !x.startsWith(':'));
  const values = parts.map((p, i) => {
    if (!p.startsWith(':')) return p;
    const name = p.slice(1).split('|')[0];
    const before = fixed(i);
    const near = before.slice(-2).join('/');
    if (name === 'token') return w.r.of(w.tokens.get(TOKEN[near] ?? TOKEN[before.at(-1) ?? ''] ?? '') ?? ['x']) ?? 'x';
    if (name === 'month' || near === 'finance/months') return '2026-12';
    if (name === 'code') return w.r.of(w.ids.get('currencies')!);
    if (name === 'version') return '1';
    if (name === 'size') return '192';
    if (name === 'kind') return w.r.of(['email', 'phone']);
    if (name === 'userId') return idOf(w, 'user');
    if (name === 'versionId') return idOf(w, 'articles/versions');
    if (name === 'metric') return w.r.of(['tasks', 'late', 'requests', 'money']);
    if (name === 'block') return 'b1';
    const table = tableOf(w, near) ?? tableOf(w, before.at(-1) ?? '');
    const list = (table && w.ids.get(table)) || [];
    return list.length ? w.r.of(list) : NOWHERE;
  });
  return `${url.startsWith('/api/') ? '/api/' : '/'}${values.map((x, i) => (parts[i].startsWith(':') ? encodeURIComponent(x) : x)).join('/')}`.replace('//', '/');
}

// ——— Образец по схеме ———

type Js = Record<string, any>;
const cache = new WeakMap<z.ZodType, Js | null>();
export function jsonOf(schema: z.ZodType): Js | null {
  let js = cache.get(schema);
  if (js === undefined) {
    try {
      js = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any', cycles: 'ref', reused: 'inline' }) as Js;
    } catch {
      js = null;
    }
    cache.set(schema, js);
  }
  return js;
}
const WORDS = ['Проверка', 'Анна', 'срочно', 'ab', 'x1', '1', 'Отдел продаж', 'code', 'main'];
const DAYS = ['2026-12-01', '2026-12-29', '2027-01-15', '2027-03-31'];
const TEXTS: [RegExp, string[]][] = [
  [/email|mail|address/i, ['person@example.invalid']], [/phone/i, ['+12025550123']], [/url|href|link$/i, ['https://example.invalid/x']], [/currency|^(code|base|quote|to|from|codes)$/i, ['EUR', 'USD']],
  [/month/i, ['2026-12', '2026-11']], [/(day|date|since|until|at)$/i, DAYS], [/time|hour/i, ['09:00', '18:30']], [/color/i, ['blue', 'green']], [/icon/i, ['users', 'globe']], [/zone/i, ['Europe/London']], [/lang/i, ['ru', 'en']], [/host/i, ['mail.example.invalid']],
];
const FORMS = ['2026-12-29', '2026-12', '09:00', 'EUR', '2026-12-29T10:00:00Z', 'ab', 'a1', 'A', '1', '0000', '123456', 'text', '#112233', 'f_name', '/tasks', 'a.b', '+12025550123', 'https://example.invalid', 'x'.repeat(12), 'x'.repeat(32), '0'.repeat(64)];
function words(w: World, js: Js, name: string): string {
  const { r } = w;
  if (js.format === 'uuid' || js.format === 'guid') return idOf(w, name);
  if (js.format === 'date') return r.of(DAYS);
  if (js.format === 'date-time') return `${r.of(DAYS)}T10:00:00Z`;
  if (js.format === 'time') return '10:00';
  if (js.format === 'uri') return 'https://example.invalid/x';
  if (js.format === 'email') return 'person@example.invalid';
  if (js.pattern) {
    const re = new RegExp(js.pattern, 'u');
    const fit = FORMS.filter((x) => re.test(x));
    if (fit.length) return r.of(fit);
  }
  if (/Ids?$/.test(name) || (/^(id|ids|order|with|field|row|user|base|process|file|to|from)$/.test(name) && r.is(0.7))) {
    const id = idOf(w, name);
    if (id !== NOWHERE) return id;
  }
  const text = r.of(TEXTS.find(([re]) => re.test(name))?.[1] ?? WORDS);
  const sized = text.length < (js.minLength ?? 0) ? text.padEnd(js.minLength, 'x') : text;
  return sized.slice(0, js.maxLength ?? 1000);
}
/** Значение поля базы или формы, которое должно подойти. */
export function valueFor(w: World, f: FieldLike): unknown {
  const { r } = w;
  switch (f.type) {
    case 'number': return r.of([1, 12.5, 100]);
    case 'money': return r.of([10, 99.99, 1500]);
    case 'date': return r.of(DAYS);
    case 'datetime': return `${r.of(DAYS)}T10:00:00.000Z`;
    case 'list': return f.options?.length ? r.of(f.options).id : null;
    case 'multi': return f.options?.length ? [r.of(f.options).id] : [];
    case 'bool': return r.is(0.5);
    case 'phone': return `+1202555${r.int(1000, 9999)}`;
    case 'email': return `p${r.int(1, 999)}@example.invalid`;
    case 'url': return 'https://example.invalid/x';
    case 'user': return idOf(w, 'user');
    case 'team': return idOf(w, 'team');
    case 'currency': return r.of(['EUR', 'USD']);
    case 'link': case 'file': return null;
    default: return `${r.of(WORDS)} ${r.int(1, 99999)}`;
  }
}
export interface Near { fields?: FieldLike[] }
export function sample(w: World, js: Js, name = '', near: Near = {}, root: Js = js, depth = 0): unknown {
  const { r } = w;
  if (js.$ref) return depth > 8 ? undefined : sample(w, js.$ref === '#' ? root : (root.$defs?.[js.$ref.split('/').at(-1)] ?? {}), name, near, root, depth + 1);
  if ('const' in js) return js.const;
  if (js.enum) return r.of(js.enum);
  const any = js.anyOf ?? js.oneOf;
  if (any) {
    const simple = depth > 6 ? any.filter((x: Js) => x.type !== 'object' && x.type !== 'array') : any;
    return sample(w, r.of(simple.length ? simple : any), name, near, root, depth + 1);
  }
  if (js.allOf) return Object.assign({}, ...js.allOf.map((x: Js) => sample(w, x, name, near, root, depth + 1)));
  const type = Array.isArray(js.type) ? r.of(js.type as string[]) : js.type;
  if (type === 'null') return null;
  if (type === 'boolean') return r.is(0.5);
  if (type === 'integer' || type === 'number') {
    const [from, to] = [Math.max(js.minimum ?? js.exclusiveMinimum ?? 0, -1000), Math.min(js.maximum ?? js.exclusiveMaximum ?? 60, 100_000)];
    return Math.min(to, r.of([from, Math.min(from + 1, to), Math.floor((from + to) / 2), r.int(Math.ceil(from), Math.max(Math.ceil(from), Math.min(to, from + 30)))]));
  }
  if (type === 'string') return words(w, js, name);
  if (type === 'array') {
    if (js.prefixItems) return js.prefixItems.map((x: Js) => sample(w, x, name, near, root, depth + 1));
    const n = depth > 6 ? (js.minItems ?? 0) : r.int(js.minItems ?? 0, Math.min(js.maxItems ?? 3, (js.minItems ?? 0) + 2));
    return Array.from({ length: n }, () => sample(w, js.items ?? {}, name, near, root, depth + 1));
  }
  if (type === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, x] of Object.entries((js.properties ?? {}) as Record<string, Js>)) {
      if (!js.required?.includes(key) && !r.is(depth > 5 ? 0.1 : 0.6)) continue;
      const v = sample(w, x, key, near, root, depth + 1);
      if (v !== undefined) out[key] = v;
    }
    if (typeof js.additionalProperties === 'object' && !js.properties) {
      if (/^(data|values|answers|fields|set|row)$/.test(name) && near.fields?.length) for (const f of near.fields) if (f.required || r.is(0.6)) out[f.id] = valueFor(w, f);
      if (!Object.keys(out).length) for (let i = r.int(0, 2); i > 0; i--) out[js.propertyNames ? String(sample(w, { type: 'string', ...js.propertyNames }, name, near, root, depth + 1)) : r.of(WORDS)] = sample(w, js.additionalProperties, name, near, root, depth + 1);
    }
    return out;
  }
  return r.of(['Проверка', 1, true, null, { a: 1 }, ['a']]);
}
/** Тело или параметры, которые адрес, скорее всего, поймёт. */
export function sampleFor(w: World, route: string, part: 'body' | 'query', near: Near = {}): Record<string, unknown> | undefined {
  const list = (shapes.get(route)?.[part] ?? []).map(jsonOf).filter((x) => x !== null);
  if (!list.length) return undefined;
  const parts = list.map((js) => sample(w, js, '', near));
  return Object.assign({}, ...parts.filter((x) => typeof x === 'object' && x !== null && !Array.isArray(x)));
}

// ——— Порча ———

const nested = (n: number) => JSON.parse('['.repeat(n) + ']'.repeat(n));
/** Странные значения. Имя попадает в отчёт. */
export const ODD: [name: string, make: (w: World, old: unknown) => unknown][] = [
  ['null', () => null], ['пусто', () => ''], ['пробелы', () => '   \t\n '], ['100 000 знаков', () => 'я'.repeat(100_000)], ['эмодзи', () => '👩‍👩‍👧‍👦🏳️‍🌈'], ['справа налево', () => '‮مرحبا‏ שלום'], ['нулевой байт', () => 'a\u0000b'], ['половина знака', () => 'a\ud83d'],
  ['script', () => '<script>alert(1)</script>'], ['кавычки', () => `'";--%_\\{{data.x}}\${x}`], ['разметка', () => '{{x'], ['минус', (_w, old) => (typeof old === 'number' && old > 0 ? -old : -1)], ['ноль', () => 0], ['дробь', () => 0.1], ['1e308', () => 1e308], ['большое целое', () => 9007199254740993], ['2^31', () => 2147483648], ['NaN', () => 'NaN'], ['Infinity', () => '1e999'],
  ['0001 год', () => '0001-01-01'], ['9999 год', () => '9999-12-31'], ['месяц 9999', () => '9999-12'], ['29 февраля', () => '2027-02-29'], ['високосный', () => '2028-02-29'], ['время 9999', () => '9999-12-31T23:59:59Z'], ['время 24:00', () => '24:00'], ['год -1', () => '-000001-01-01T00:00:00Z'],
  ['нет такого номера', () => NOWHERE], ['чужой номер', (w) => w.r.of([...w.ids.values()].filter((x) => x.length).map((x) => w.r.of(x)))], ['пустой список', () => []], ['список вместо значения', (_w, old) => [old, old]], ['пустой объект', () => ({})], ['объект вместо значения', (_w, old) => ({ a: old })], ['другой тип', (_w, old) => (typeof old === 'string' ? 1 : 'слово')],
  ['да', () => true], ['нет', () => false], ['1000 уровней', () => nested(1000)], ['150 уровней', () => nested(150)], ['1000 значений', (_w, old) => Array.from({ length: 1000 }, () => old)], ['__proto__', () => JSON.parse('{"__proto__":{"a":1},"constructor":1}')],
];
type Path = (string | number)[];
/** Все места, которые можно испортить. */
function places(x: unknown, at: Path = [], out: Path[] = []): Path[] {
  if (out.length > 400) return out;
  if (at.length) out.push(at);
  if (Array.isArray(x)) x.slice(0, 4).forEach((v, i) => places(v, [...at, i], out));
  else if (typeof x === 'object' && x !== null) for (const [k, v] of Object.entries(x)) places(v, [...at, k], out);
  return out;
}
export function spoil(w: World, body: unknown): { body: unknown; how: string } {
  const { r } = w;
  const list = places(body);
  if (!list.length || r.is(0.03)) {
    const [name, make] = r.of(ODD);
    return { body: make(w, body), how: `всё тело: ${name}` };
  }
  const copy = structuredClone(body) as any;
  // Чаще портится то, что ближе к началу: до глубины сервер доходит не всегда.
  const at = r.of(r.is(0.5) ? list.filter((p) => p.length <= 2) : list);
  let to = copy;
  for (const k of at.slice(0, -1)) to = to[k];
  const last = at.at(-1)!;
  const where = at.join('.');
  if (r.is(0.08) && !Array.isArray(to)) {
    delete to[last];
    return { body: copy, how: `${where}: нет поля` };
  }
  if (r.is(0.05) && !Array.isArray(to)) {
    to.zz_extra = to[last];
    return { body: copy, how: `${where}: рядом лишнее поле` };
  }
  const [name, make] = r.of(ODD);
  Object.defineProperty(to, last, { value: make(w, to[last]), enumerable: true, configurable: true, writable: true });
  return { body: copy, how: `${where}: ${name}` };
}
const ODD_PARTS = ['x', '%00', '%20', '0', '-1', '1e308', '%F0%9F%98%80', 'null', NOWHERE, `${NOWHERE}x`, "'%22%25_", '%D7%A9%D7%9C%D7%95%D7%9D', '9'.repeat(30), 'x'.repeat(90), '2027-02', '9999-12', '0001-01', '2026-13'];
export function spoilUrl(w: World, route: string, url: string): { url: string; how: string } {
  const { r } = w;
  const [path, query = ''] = url.split('?');
  const parts = path.split('/');
  const params = route.split(' ')[1].split('/').flatMap((p, i) => (p.startsWith(':') ? [i] : []));
  if (params.length && (!query || r.is(0.5))) {
    const i = r.of(params);
    const odd = r.is(0.25) ? r.of([...w.ids.values()].filter((x) => x.length).map((x) => r.of(x))) : r.of(ODD_PARTS);
    parts[i] = odd;
    return { url: `${parts.join('/')}${query ? `?${query}` : ''}`, how: `адрес: ${decodeURIComponent(odd).slice(0, 40)}` };
  }
  const q = new URLSearchParams(query);
  const key = r.of([...q.keys(), 'limit', 'offset', 'q']);
  const [name, make] = r.of(ODD.filter(([n]) => !/уровней|1000|100 000/.test(n)));
  const v = make(w, q.get(key));
  if (r.is(0.15)) q.append(key, 'x');
  q.set(key, typeof v === 'string' ? v.toWellFormed() : JSON.stringify(v) ?? '');
  return { url: `${path}?${q}`, how: `условие ${key}: ${name}` };
}

// ——— Выстрел ———

export interface Answer { status: number; text: string; ms: number; code?: string; message?: string }
export const LONG = 5_000;
/** null: за десять секунд сервер не ответил. */
export async function fire(t: TestApp, s: Shot, ip = '203.0.113.7'): Promise<Answer | null> {
  const from = performance.now();
  let timer: NodeJS.Timeout;
  const payload = s.body === undefined ? undefined : JSON.stringify(s.body);
  const work = quiet.run(true, async () => t.app.inject({ method: s.method as 'GET', url: s.url, remoteAddress: ip, headers: { ...s.headers, ...(payload === undefined ? {} : { 'content-type': 'application/json' }) }, ...(payload === undefined ? {} : { payload }) }));
  const r = await Promise.race([work, new Promise<null>((stop) => (timer = setTimeout(() => stop(null), LONG * 2)))]).finally(() => clearTimeout(timer));
  if (!r) return null;
  const out: Answer = { status: r.statusCode, text: r.body, ms: performance.now() - from };
  if (r.statusCode >= 400) try {
    const e = r.json().error;
    [out.code, out.message] = [e?.code, e?.message];
  } catch { /* ответ не JSON: об этом скажет проверка */ }
  return out;
}

// ——— Тир: выстрел и приговор ———

/** Счётчики и отметки, которые обязаны остаться и после отказа: иначе подбор пароля или скрытых номеров никто бы не заметил. config_keys: постоянные имена, их выдаёт и простое чтение настройки. */
const KEPT = /^\w+ (hits|login_attempts|audit_log|sessions|view_counts|view_log|view_seen|view_lists|view_alerts|request_log|config_keys|signin_flows|signin_codes|portal_flows|portal_sessions|agent_links|api_keys|operation_replies|site_visitors)$/;
/** То, что пишет фоновая работа. */
const CLOCKWORK = /^\w+ (notifications|outbox|requests|request_stays|timers|tasks|watch_cases|telegram_jobs|jobs)$/;
/** Эти таблицы растут от каждого действия, а номера из них в адресах не стоят. */
const LOGS = new Set(['audit_log', 'outbox', 'notifications', 'sessions', 'row_history', 'request_log', 'hits', 'timers', 'config_history', 'webhook_events']);
/** Размер базы на Windows считается секундами: там медленно перечислять файлы. */
const SLOW = process.platform === 'win32' ? /health\/state/ : /^$/;
const RUSSIAN = /[а-яё]/i;
/** Названия, которые люди написали по-русски, в чужом языке остаются как есть: они всегда в кавычках. */
const EN = JSON.parse(readFileSync(resolve(root, 'shared/src/lang/en.json'), 'utf8')) as Record<string, string>;
/** Готовые названия и описания новой системы: в английской они сразу английские, а в этой их написали по-русски. */
const SEEDS = [['server/src/seed', /./], ['server/src/modules/views', /./], ['shared/src', /samples/], ['server/src/modules/config/templates', /\.\w+$/]].flatMap(([d, only]) => readdirSync(resolve(root, d as string)).filter((x) => (only as RegExp).test(x)).map((x) => readFileSync(resolve(root, d as string, x), 'utf8'))).join('\n');
/** Фразы самой системы, которые попросили по-английски, а получили по-русски. Слова, набранные людьми, сюда не попадают: их нет в словаре. */
/** Русский текст, который ввела сама проверка: например, примеры операций. */
export const typed = new Set<string>();
export function untranslated(x: unknown, out: string[] = []): string[] {
  if (typeof x === 'string') {
    if (RUSSIAN.test(x) && x.split(' ').length > 3 && EN[x] !== undefined && EN[x] !== x && !SEEDS.includes(x) && !typed.has(x)) out.push(x);
  } else if (typeof x === 'object' && x !== null) for (const v of Object.values(x)) untranslated(v, out);
  return out;
}
/** Без того, что человек ввёл сам: слов в кавычках и слов из наших же образцов. */
const unquoted = (text: string) => [...WORDS, 'Администратор', 'Проверяющий', 'Судья', 'Запасной'].filter((x) => RUSSIAN.test(x)).reduce((s, x) => s.replaceAll(x, ''), text.replace(/«[^»]*»|“[^”]*”|"[^"]*"|'[^']*'|Сотрудник \d+/g, ''));

export interface Range {
  shoot: (s: Shot, how: string) => Promise<Answer | null>;
  /** Один и тот же запрос дважды в один миг. */
  twice: (s: Shot) => Promise<void>;
  fault: (key: string, detail: string) => void;
  writes: () => Promise<string[]>;
  /** Фоновая работа после всего принятого. */
  settle: () => Promise<void>;
  shots: () => number;
  /** Всё найденное с прошлого раза. Пусто: чисто. */
  report: () => string;
  stop: () => void;
}
export async function rangeOf(w: World): Promise<Range> {
  const { t } = w;
  const writes = await watchWrites(t.sql);
  const found = new Map<string, { n: number; first: string }>();
  const loud = console.error;
  let crash = '';
  let shots = 0;
  console.error = (...args: unknown[]) => void (crash += `${args.map((x) => (x instanceof Error ? (x.stack ?? x.message) : String(x))).join(' ')}\n`);
  const fault = (key: string, detail: string) => {
    const x = found.get(key);
    if (x) x.n++;
    else found.set(key, { n: 1, first: detail });
  };
  const why = () => /(?:PostgresError|[A-Z]\w*Error)[^\n]*/.exec(crash)?.[0] ?? '';
  const broken = (a: Answer) => a.status >= 500 && (!a.code || a.code === 'crash');
  const told = (s: Shot, how: string) => `${s.method} ${s.url.slice(0, 300)} ${JSON.stringify(s.body)?.slice(0, 900) ?? ''}\n    ${how}`;
  return {
    fault, writes, shots: () => shots,
    async shoot(given, how) {
      const english = w.r.is(0.3);
      const s = english ? { ...given, headers: { ...given.headers, 'x-lang': 'en' } } : given;
      crash = '';
      shots++;
      const a = await fire(t, s);
      if (!a) {
        fault(`${s.route}: нет ответа 10 секунд`, told(s, how));
        return null;
      }
      if (a.ms > LONG && !SLOW.test(s.route)) fault(`${s.route}: ответ ${Math.round(a.ms / 1000)} с`, told(s, how));
      if (broken(a)) fault(`${s.route}: ${a.status} ${why()}`, `${told(s, how)}\n    ${crash.slice(0, 900)}`);
      if (english && a.text.startsWith('{') && !/^(GET \/api\/config|POST \/api\/config\/export)/.test(s.route)) for (const x of untranslated(JSON.parse(a.text)).slice(0, 3)) fault(`${s.route}: по-русски вместо английского: ${x.slice(0, 80)}`, told(s, how));
      const wrote = await writes();
      if (a.status >= 400) {
        let left = wrote.filter((x) => !KEPT.test(x));
        // Таймеры и сторож заявок пишут, когда хотят, и могут попасть на чужой отказ. Тот же запрос ещё раз показывает, кто писал.
        if (left.length && left.every((x) => CLOCKWORK.test(x))) {
          await fire(t, s);
          left = (await writes()).filter((x) => !KEPT.test(x));
        }
        if (left.length) fault(`${s.route}: ответ ${a.status}, а в базе осталось: ${left.join(', ')}`, `${told(s, how)}\n    ${a.message}`);
        // Программам /mcp и OAuth отвечают по своему стандарту.
        if (!broken(a) && s.route.includes('/api/') && !s.route.includes('/oauth/')) {
          const text = typeof a.message === 'string' ? a.message : '';
          if (!text || (!english && !s.headers['x-lang'] && !RUSSIAN.test(text) && !/[a-z]{3}/i.test(text))) fault(`${s.route}: ${a.status} без понятной причины`, `${told(s, how)}\n    ${a.text.slice(0, 300)}`);
          else if (english && RUSSIAN.test(unquoted(text))) fault(`${s.route}: причина не переведена: ${unquoted(text).slice(0, 80)}`, `${told(s, how)}\n    ${text.slice(0, 300)}`);
          if (/\b(undefined|null|NaN|\[object Object\]|[A-Z]\w*Error|Error:|column|relation|syntax error at|invalid input)\b/.test(unquoted(text))) fault(`${s.route}: причина техническими словами: ${text.slice(0, 80)}`, `${told(s, how)}\n    ${text.slice(0, 300)}`);
        }
      } else if (wrote.length) {
        const tables = [...new Set(wrote.map((x) => x.split(' ')[1]))].filter((x) => !LOGS.has(x));
        if (tables.length) await w.refresh(tables);
      }
      return a;
    },
    async twice(s) {
      crash = '';
      shots += 2;
      for (const a of await Promise.all([fire(t, s), fire(t, s)])) if (!a || broken(a)) fault(`${s.route}: два одинаковых запроса сразу: ${a?.status ?? 'нет ответа'} ${why()}`, `${told(s, 'дважды одновременно')}\n    ${crash.slice(0, 900)}`);
      await writes();
    },
    async settle() {
      crash = '';
      try {
        await t.settle();
      } catch (e) {
        // Проверка могла поднять и закрыть второй сервер в этом же процессе: проверки по времени остались за ним.
        if ((e as { code?: string }).code !== 'CONNECTION_ENDED') fault(`фоновая работа: ${(e as Error).message}`, (e as Error).stack ?? '');
      }
      for (const x of await t.sql<{ kind: string; error: string; payload: unknown }[]>`select kind, error, payload from outbox where error is not null and error like '%rror%'`) fault(`событие ${x.kind}: ${x.error.split('\n')[0]}`, `${JSON.stringify(x.payload).slice(0, 300)}\n    ${x.error.slice(0, 1200)}`);
      await writes();
    },
    report() {
      const text = found.size ? `Найдено ${found.size}, зерно ${w.seed}\n\n${[...found].map(([k, x]) => `■ ${k} (${x.n})\n    ${x.first}`).join('\n\n')}` : '';
      found.clear();
      return text;
    },
    stop: () => void (console.error = loud),
  };
}
/** Страницы без номера в адресе: меню, списки, настройки. Одна принятая странность не должна закрыть их всем. */
export async function openPages(t: TestApp, only: (route: string) => boolean): Promise<string[]> {
  const out: string[] = [];
  for (const route of [...routes.keys()].filter((r) => r.startsWith('GET /api/') && !r.includes(':') && !HANDS_OFF.some((x) => x.test(r)) && only(r))) {
    const a = await fire(t, { route, method: 'GET', url: route.slice(4), headers: { cookie: await judge(t), 'x-crm': '1' } });
    if (a?.status === 200) out.push(route);
  }
  return out;
}
let judged: { t: TestApp; cookie: string } | null = null;
/** Свой администратор: от его имени ничего не портят. */
async function judge(t: TestApp): Promise<string> {
  if (judged?.t !== t || (await t.app.inject({ url: '/api/me', headers: { cookie: judged.cookie } })).statusCode !== 200) judged = { t, cookie: (await t.user({ roles: ['admin'], name: 'Судья' })).cookie };
  return judged.cookie;
}
/** Человек, от имени которого стреляем. Запрос может закрыть ему вход: тогда на его место встаёт новый. */
export interface Shooter { id: string; cookie: string; check: () => Promise<void> }
export async function shooter(t: TestApp, range: Range, roles: string[]): Promise<Shooter> {
  let who = await t.user({ roles });
  await range.writes();
  return {
    get id() { return who.id; },
    get cookie() { return who.cookie; },
    async check() {
      const alive = (await who.get('/directory')).status === 200 && (!roles.includes('admin') || (await who.get('/roles')).status === 200);
      if (!alive) {
        await t.sql`delete from settings where key = 'signin'`;
        await t.sql`delete from hits`;
        who = await t.user({ roles });
      }
      await t.sql`update sessions set proved_at = now()`;
      await range.writes();
    },
  };
}
/** Адреса, которые не портим: они держат соединение, управляют самим сервером или отдают готовые файлы сайта. */
export const HANDS_OFF = [/^GET \/api\/stream$/, /^\w+ \/api\/copy(\/|$)/, /\*/, /^GET \/(assets\/.*|embed\/.*|)$/, /^GET \/[^/]+\.\w+$/];
/** Испорченный двойник настоящего запроса. */
export function twist(w: World, s: Shot): { shot: Shot; how: string } {
  if (s.method === 'GET' || s.body === undefined || w.r.is(0.15)) {
    const x = spoilUrl(w, s.route, s.url);
    return { shot: { ...s, url: x.url }, how: x.how };
  }
  const x = spoil(w, s.body);
  return { shot: { ...s, body: x.body }, how: x.how };
}
