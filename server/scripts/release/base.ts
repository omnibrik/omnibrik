// База целиком в одном файле, без программ PostgreSQL: текст миграций, по которым она построена, и содержимое таблиц.
// Нужна для снимков прошлых выпусков (server/test/fixtures) и для проверок. Рабочие копии делает pg_dump: deploy/lib/linux.ts.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { gunzipSync, gzipSync } from 'node:zlib';
import type { Db, Sql } from '../../src/db.ts';

export interface BaseFile {
  /** Когда снят: при восстановлении все времена можно сдвинуть к сегодняшнему дню. */
  at: string;
  migrations: { name: string; sql: string }[];
  tables: { name: string; columns: string[]; rows: string }[];
  sequences: { name: string; value: string }[];
}
const quoted = (x: string) => `"${x.replaceAll('"', '""')}"`;
const tablesOf = (db: Db) => db<{ name: string; columns: string[] }[]>`select c.relname as name, array(select a.attname::text from pg_attribute a where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped and a.attgenerated = '' order by a.attnum) as columns
  from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' order by 1`;

/** snapshot: снимок, который держит другая транзакция (pg_export_snapshot). */
export async function readBase(sql: Sql, dir: string, snapshot?: string): Promise<BaseFile> {
  return (await sql.begin('isolation level repeatable read read only', async (tx) => {
    if (snapshot) await tx.unsafe(`set transaction snapshot '${snapshot.replaceAll("'", '')}'`);
    const [{ at }] = await tx<{ at: Date }[]>`select now() as at`;
    const done = await tx<{ name: string }[]>`select name from migrations order by at, name`;
    const tables: BaseFile['tables'] = [];
    for (const t of await tablesOf(tx)) {
      const parts: Buffer[] = [];
      for await (const x of await tx.unsafe(`copy (select ${t.columns.map(quoted).join(', ')} from ${quoted(t.name)} order by 1) to stdout`).readable()) parts.push(Buffer.from(x as Buffer));
      tables.push({ name: t.name, columns: t.columns, rows: Buffer.concat(parts).toString('utf8') });
    }
    const sequences = (await tx<{ name: string; value: string }[]>`select sequencename::text as name, last_value::text as value from pg_sequences where schemaname = 'public' and last_value is not null order by 1`).map((s) => ({ name: s.name, value: s.value }));
    const names = done.map((m) => m.name).sort((a, b) => parseInt(a, 10) - parseInt(b, 10) || (a < b ? -1 : 1));
    return { at: at.toISOString(), migrations: names.map((name) => ({ name, sql: readFileSync(resolve(dir, name), 'utf8') })), tables, sequences };
  })) as BaseFile;
}

/** Строит пустую базу заново. later: на сколько миллисекунд сдвинуть все времена, чтобы сроки и таймеры стояли так же, как в миг снимка. */
export async function writeBase(sql: Sql, base: BaseFile, later = 0): Promise<void> {
  await sql.begin(async (tx) => {
    await tx`create table if not exists migrations (name text primary key, at timestamptz not null default now())`;
    for (const m of base.migrations) await tx.unsafe(m.sql);
    // Проверки связей и триггеры молчат: таблицы заполняются по алфавиту, а сводные значения в снимке уже посчитаны.
    await tx`set local session_replication_role = replica`;
    await tx.unsafe(`truncate ${base.tables.map((t) => quoted(t.name)).join(', ')}`);
    for (const t of base.tables) {
      if (!t.rows) continue;
      await pipeline(Readable.from([Buffer.from(t.rows)]), await tx.unsafe(`copy ${quoted(t.name)} (${t.columns.map(quoted).join(', ')}) from stdin`).writable());
    }
    for (const s of base.sequences) await tx`select setval(${`public.${quoted(s.name)}`}::regclass, ${s.value}::bigint)`;
    if (!later) return;
    const times = await tx<{ table: string; columns: string[] }[]>`select c.relname as table, array_agg(a.attname::text) as columns from pg_class c join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped and a.attgenerated = ''
      where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and a.atttypid = 'timestamptz'::regtype and c.relname <> 'migrations' group by 1`;
    for (const t of times) await tx.unsafe(`update ${quoted(t.table)} set ${t.columns.map((c) => `${quoted(c)} = case when isfinite(${quoted(c)}) then ${quoted(c)} + interval '${Math.round(later)} milliseconds' else ${quoted(c)} end`).join(', ')}`);
  });
}
export const packBase = (b: BaseFile): Buffer => gzipSync(JSON.stringify(b), { level: 9 });
export const unpackBase = (x: Buffer): BaseFile => JSON.parse(gunzipSync(x).toString('utf8')) as BaseFile;
