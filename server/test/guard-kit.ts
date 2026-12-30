// Общее для проверок защиты данных: обход всех маршрутов, поиск по дампу базы и роль с нужными правами.
import assert from 'node:assert/strict';
import { FULL_BASE, type BaseGrant } from '@crm/shared/rights';
import type { Client, TestApp } from './helpers.ts';

export const NO_ID = '00000000-0000-4000-8000-000000000000';
export const NOBODY: BaseGrant = { ...FULL_BASE, import: false, export: false, remove: 'none', reveal: 'none' };

/** Роль с правами на одну базу и на её процессы. */
export async function roleFor(t: TestApp, key: string, baseId: string, rights: Partial<BaseGrant>, more: { object: string; id: string; rights: unknown }[] = []): Promise<string> {
  const [r] = await t.sql<{ id: string }[]>`insert into roles (key, name) values (${key}, ${key}) returning id`;
  for (const g of [{ object: 'base', id: baseId, rights: { ...NOBODY, ...rights } }, ...more]) await t.sql`insert into grants (role_id, object, object_id, rights) values (${r.id}, ${g.object}, ${g.id}, ${t.sql.json(g.rights as never)})`;
  return r.id;
}

export function routes(t: TestApp): { method: string; url: string }[] {
  const out: { method: string; url: string }[] = [];
  const path: string[] = [];
  for (const line of t.app.printRoutes({ commonPrefix: false }).split('\n')) {
    const m = /^([│\s]*)[├└]── (.*?)(?: \(([A-Z, ]+)\))?$/.exec(line);
    if (!m) continue;
    const depth = m[1].length / 4;
    path.length = depth;
    path[depth] = m[2];
    const url = path.join('');
    for (const method of (m[3] ?? '').split(', ').filter((x) => x && x !== 'HEAD' && x !== 'OPTIONS')) if (url.startsWith('/api/')) out.push({ method, url: url.slice(4) });
  }
  return out;
}

export const leaks = (text: string, words: (string | RegExp)[]): string[] => words.filter((w) => (typeof w === 'string' ? text.includes(w) : w.test(text))).map(String);

/** Открывает каждый маршрут чтения с каждым известным номером и ищет в ответах то, чего там быть не должно. only: подставлять только эти номера, так быстрее. */
export async function crawl(t: TestApp, who: Client, words: (string | RegExp)[], only?: string[]): Promise<{ asked: number; opened: number; found: string[] }> {
  const ids = new Set<string>(only);
  if (!only) for (const { table_name } of await t.sql<{ table_name: string }[]>`select c.table_name from information_schema.columns c join information_schema.tables b using (table_schema, table_name)
      where c.table_schema = 'public' and b.table_type = 'BASE TABLE' and c.column_name = 'id' and c.data_type in ('uuid', 'bigint', 'integer')`) {
    for (const { id } of await t.sql<{ id: string }[]>`select id::text as id from ${t.sql(table_name)} order by id desc limit 5`) ids.add(id);
  }
  if (!only) for (const { id } of await t.sql<{ id: string }[]>`select r.id::text as id from rows r join bases b on b.id = r.base_id where b.key is null union all select f.id::text as id from fields f join bases b on b.id = f.base_id where b.key is null`) ids.add(id);
  const found: string[] = [];
  let [asked, opened] = [0, 0];
  const urls = routes(t).filter((x) => x.method === 'GET' && !x.url.includes('*') && x.url !== '/stream').flatMap((r) => (r.url.includes(':') ? [...ids].map((id) => r.url.replace(/:\w+/g, id)) : [r.url]));
  const next = urls.values();
  const lane = async () => {
    for (const url of next) {
      const x = await t.app.inject({ method: 'GET', url: `/api${url}`, headers: { cookie: who.cookie, 'x-crm': '1' } });
      asked++;
      if (x.statusCode < 300) opened++;
      const bad = leaks(x.body, words);
      if (bad.length) found.push(`GET ${url}: ${bad.join(', ')}`);
    }
  };
  await Promise.all(Array.from({ length: 8 }, lane));
  return { asked, opened, found };
}

/** Содержимое всех таблиц текстом. except: где это значение лежать обязано. */
export async function dump(t: TestApp, words: (string | RegExp)[], except: string[] = []): Promise<string[]> {
  const found: string[] = [];
  const tables = await t.sql<{ table_name: string }[]>`select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`;
  assert.ok(tables.length > 60);
  for (const { table_name } of tables) {
    if (except.includes(table_name)) continue;
    const list = await t.sql<{ v: string }[]>`select x::text as v from ${t.sql(table_name)} x`;
    const text = list.map((r) => r.v).join('\n');
    // bytea в тексте строки записан шестнадцатеричным видом: зашифрованное не должно совпасть и так.
    const bytes = words.filter((w): w is string => typeof w === 'string').filter((w) => text.includes(Buffer.from(w).toString('hex')));
    const bad = [...leaks(text, words), ...bytes];
    if (bad.length) found.push(`${table_name}: ${bad.join(', ')}`);
  }
  return found;
}

/** Ставит часовой пояс компании так, чтобы у неё сейчас был полдень или час ночи: ночные сигналы не зависят от времени запуска. */
export async function setDay(t: TestApp, night = false): Promise<void> {
  const shift = (night ? 1 : 12) - new Date().getUTCHours();
  const hours = shift > 12 ? shift - 24 : shift <= -12 ? shift + 24 : shift;
  // В названиях Etc/GMT знак обратный: Etc/GMT-5 это UTC+5.
  const timezone = hours === 0 ? 'Etc/GMT' : `Etc/GMT${hours > 0 ? '-' : '+'}${Math.abs(hours)}`;
  const [now] = await t.sql<{ value: object }[]>`select value from settings where key = 'workdays'`;
  await t.sql`insert into settings (key, value) values ('workdays', ${t.sql.json({ ...(now?.value ?? {}), timezone } as never)}) on conflict (key) do update set value = excluded.value`;
}
