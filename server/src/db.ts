import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import postgres from 'postgres';
import { fromBase, toBase } from '@crm/shared/upgrade/formats';
import { config, databaseUrl, root } from './config.ts';
import { bad } from './core/errors.ts';

/**
 * Нулевой знак и половину эмодзи база не хранит и отвергает весь запрос. Их приносят вставка из чужих программ, письма и сообщения, а человек их не видит,
 * поэтому здесь они просто пропадают, а остальной текст сохраняется.
 */
const asText = postgres('postgres://localhost/any', { max: 1 }).options.serializers[25];
/** Для тех, кто передаёт документы пачкой, как текст: unnest(…::text[]) и потом ::jsonb. */
export const asJson = (x: unknown): string => {
  const text = JSON.stringify(toBase(x));
  return /\\u(0000|d[89a-f])/.test(text) ? text.replace(/\\(?:u0000|ud[89a-f][0-9a-f]{2}|.)/g, (m) => (m === '\\u0000' ? '' : m.startsWith('\\ud') && m.length === 6 ? '\ufffd' : m)) : text;
};
const types = {
  // 2950: номер (uuid). Без нулевого знака он просто не находится, а с ним падал бы весь запрос.
  text: { to: 25, from: [2950], serialize: (x: unknown) => (typeof x === 'string' ? (x.includes('\0') ? x.replaceAll('\0', '') : x) : asText(x)), parse: (x: string) => x },
  // bigint и numeric приходят числами: все наши суммы и счётчики меньше 2^53.
  bigint: { to: 20, from: [20], serialize: String, parse: Number },
  numeric: { to: 1700, from: [1700], serialize: String, parse: Number },
  // Дата без времени остаётся строкой 'ГГГГ-ММ-ДД', чтобы её не сдвигал часовой пояс.
  date: { to: 1082, from: [1082], serialize: (x: string) => x, parse: (x: string) => x },
  // Документ, сохранённый прошлой версией CRM, становится нынешним прямо здесь: shared/src/upgrade/formats.ts.
  json: { to: 114, from: [114, 3802], serialize: asJson, parse: (x: string) => fromBase(JSON.parse(x)) },
};
type Types = { bigint: number; numeric: number; date: string };

export type Sql = postgres.Sql<Types>;
/** Соединение или транзакция: функции ядра работают с обоими. */
export type Db = postgres.ISql<Types>;
export type Fragment = postgres.PendingQuery<postgres.Row[]>;

/**
 * Запросы у нас короткие, и их много. Помощники и JIT ускоряют только тяжёлый запрос, а запускаются дольше, чем работает обычный: помощники остаются для тех,
 * что читают сотни мегабайт, JIT выключен. random_page_cost: данные лежат на SSD, где читать вразброс почти так же быстро, как подряд.
 */
const PLANNER = { jit: 'off', parallel_setup_cost: '50000', random_page_cost: '1.1' };
/**
 * Запрос с условиями, которые набрал человек: план строится заново под сами значения. Обычный запрос после нескольких повторов получает один план
 * на все случаи, а под «статус = новый» подходят три строки, под «статус = закрыт» сто тысяч. Делать так со всеми запросами нельзя: запись замедлилась бы вдвое.
 */
export function afresh<Q extends object>(query: Q): Q {
  (query as unknown as { options: { prepare?: boolean } }).options.prepare = false;
  return query;
}
export const connect = (url = databaseUrl(), max = config.pool): Sql =>
  // В пробной копии время можно ускорить: её функция now() лежит в схеме copy и находится раньше системной (modules/sandbox/clock.ts).
  postgres(url, { max, types, onnotice: () => {}, connection: { application_name: 'crm', ...PLANNER, ...(config.sandbox ? { search_path: 'public, copy, pg_catalog' } : {}) } }) as unknown as Sql;

/** Файлы миграций по порядку номеров: 1000 идёт после 991. */
export const migrationFiles = (dir = resolve(root, 'server/migrations')): string[] =>
  readdirSync(dir).filter((f) => f.endsWith('.sql')).sort((a, b) => parseInt(a, 10) - parseInt(b, 10) || (a < b ? -1 : 1));
/** Применяет новые файлы из server/migrations по порядку. Всё в одной транзакции: ошибка в любом из них возвращает базу как была. */
export async function migrate(sql: Sql, dir = resolve(root, 'server/migrations')): Promise<string[]> {
  const files = migrationFiles(dir);
  return sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(715001)`;
    await tx`create table if not exists migrations (name text primary key, at timestamptz not null default now())`;
    const done = new Set((await tx<{ name: string }[]>`select name from migrations`).map((r) => r.name));
    const fresh = files.filter((f) => !done.has(f));
    for (const name of fresh) {
      await tx.unsafe(readFileSync(resolve(dir, name), 'utf8'));
      await tx`insert into migrations (name) values (${name})`;
    }
    return fresh;
  }) as Promise<string[]>;
}

/** Кодировка и порядок букв базы. */
export interface BaseLike {
  provider: string;
  locale: string | null;
  collate: string;
  ctype: string;
}
export async function likeOf(sql: Db, name?: string): Promise<BaseLike | null> {
  const [l] = await sql<BaseLike[]>`select datlocprovider::text as provider, coalesce(to_jsonb(d) ->> 'datlocale', to_jsonb(d) ->> 'daticulocale') as locale, datcollate as collate, datctype as ctype from pg_database d where datname = ${name ?? sql`current_database()`}`;
  return l ?? null;
}
const quoted = (x: string) => `"${x.replaceAll('"', '""')}"`;
const literal = (x: string) => `'${x.replaceAll("'", "''")}'`;
/** Новая база с теми же правилами, что у образца, а не с теми, с которыми поставили PostgreSQL. */
export async function createLike(sql: Sql, name: string, l: BaseLike | null): Promise<void> {
  const own = l?.locale && l.provider === 'i' ? ` locale_provider icu icu_locale ${literal(l.locale)}` : l?.locale && l.provider === 'b' ? ` locale_provider builtin builtin_locale ${literal(l.locale)}` : '';
  try {
    await sql.unsafe(`create database ${quoted(name)} template template0${l ? ` encoding 'UTF8' lc_collate ${literal(l.collate)} lc_ctype ${literal(l.ctype)}${own}` : ''}`);
  } catch (e) {
    if ((e as { code?: string }).code !== '42501') throw e;
    throw bad('У пользователя базы данных нет права создавать базы. Выполните на сервере от имени администратора PostgreSQL: alter role … createdb');
  }
}

/** Для разработки: создаёт локальную базу с именем из CRM_DB, если её ещё нет. */
export async function ensureLocalDatabase(name = process.env.CRM_DB ?? 'crm'): Promise<void> {
  if (process.env.DATABASE_URL) return;
  if (!/^[a-z][a-z0-9_]*$/.test(name)) throw new Error('Имя базы: латинские буквы, цифры и подчёркивание');
  const sql = connect(databaseUrl('postgres'), 1);
  const [found] = await sql`select 1 from pg_database where datname = ${name}`;
  // Процессов бывает несколько, и создать базу берётся каждый. Кто опоздал, тому она уже готова.
  if (!found) await sql.unsafe(`create database ${name}`).catch((e: { code?: string }) => {
    if (e.code !== '42P04' && e.code !== '23505') throw e;
  });
  await sql.end();
}