// Создание и удаление копии: отдельная база рядом с рабочей и своя папка данных.
import { rm } from 'node:fs/promises';
import { phrase, tr } from '@crm/shared/i18n';
import type { CopyOptions } from '@crm/shared/sandbox';
import type { SessionUser } from '../../core/access.ts';
import { choiceOf } from '../../core/choices.ts';
import { hold, ifFree } from '../../core/bus.ts';
import { AppError, conflict } from '../../core/errors.ts';
import { audit, notify, push } from '../../core/events.ts';
import { connect, createLike, likeOf, type Sql } from '../../db.ts';
import type { Docs } from '../config/engine.ts';
import { pack } from './pack.ts';
import { ask, copyDir, copyUrl, forgive, stop } from './runner.ts';
import { loadCopy } from './store.ts';

/** Создаёт и удаляет копию всегда кто-то один из процессов сервера. */
const LOCK = 'copy-make';
let job: Promise<void> | null = null;
/** Ждёт начатое создание: нужно тестам и остановке сервера. */
export const makeIdle = async (): Promise<void> => void (await job);

/** Имя базы копии видно по имени рабочей: на одном сервере могут стоять системы разных компаний. */
async function nameOf(sql: Sql): Promise<string> {
  const [{ name }] = await sql<{ name: string }[]>`select current_database() as name`;
  return `${name.slice(0, 50)}_copy`;
}
/** Удаляет только то, что действительно копия: база с таким именем могла появиться и сама по себе. */
async function dropBase(sql: Sql, name: string): Promise<void> {
  const [found] = await sql`select 1 from pg_database where datname = ${name}`;
  if (!found) return;
  const own = connect(copyUrl(sql, name), 1);
  try {
    // Копия, создание которой оборвалось в самом начале, тоже пустая: в ней нет ни одной нашей таблицы.
    const [x] = await own<{ mine: boolean; empty: boolean }[]>`select to_regclass('copy.clock') is not null as mine, not exists (select 1 from information_schema.tables where table_schema = 'public') as empty`;
    if (!x.mine && !x.empty) throw conflict(tr('База «{name}» уже есть, и это не пробная копия. Переименуйте её, чтобы создать копию', { name }));
  } finally {
    await own.end({ timeout: 2 });
  }
  await sql`drop database if exists ${sql(name)} with (force)`;
}
async function clear(sql: Sql, name: string): Promise<void> {
  await stop(sql);
  forgive();
  await dropBase(sql, name);
  await rm(copyDir(), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

export async function make(sql: Sql, u: SessionUser, options: CopyOptions): Promise<void> {
  const mine = await hold(sql, LOCK);
  if (!mine) throw conflict('Копия уже создаётся');
  try {
    await begin(sql, u, options, () => mine.release());
  } catch (e) {
    await mine.release();
    throw e;
  }
}
async function begin(sql: Sql, u: SessionUser, options: CopyOptions, done: () => Promise<void>): Promise<void> {
  const db = await nameOf(sql);
  await sql.begin(async (tx) => {
    await tx`insert into sandbox_copy (status, db, stage, options, made_by) values ('making', ${db}, ${tr('Читаем настройку рабочей системы')}, ${tx.json(options as never)}, ${u.id})
      on conflict (one) do update set status = 'making', db = excluded.db, stage = excluded.stage, error = null, options = excluded.options, notes = '[]', live_doc = null, copy_doc = null, made_at = now(), used_at = now(), made_by = excluded.made_by`;
    await audit(tx, { userId: u.id, action: 'create', entity: 'sandbox', title: tr('Пробная копия'), data: { rows: options.rows, limit: options.limit } });
  });
  const stage = async (text: string) => {
    await sql`update sandbox_copy set stage = ${text}`;
    push([u.id], 'copy');
  };
  const work = async () => {
    await clear(sql, db);
    const { pack: load, live } = await pack(sql, u, options);
    await stage(tr('Создаём отдельную базу'));
    // Кодировка и порядок букв те же, что в рабочей базе.
    await createLike(sql, db, await likeOf(sql));
    await stage(tr('Переносим настройку, людей и строки'));
    const { doc, notes } = await ask<{ doc: Docs; notes: string[] }>(sql, db, 'POST', '/fill', load, 10 * 60_000);
    await sql`update sandbox_copy set status = 'ready', stage = '', notes = ${sql.json(notes)}, live_doc = ${JSON.stringify(live)}::text::json, copy_doc = ${JSON.stringify(doc)}::text::json, made_at = now()`;
  };
  job = work().catch(async (e) => {
    if (!(e instanceof AppError)) console.error(tr('Пробная копия:'), e);
    const text = e instanceof AppError ? e.message : tr('Копию создать не удалось. Рабочая система не задета, попробуйте ещё раз');
    await clear(sql, db).catch((x) => console.error(tr('Пробная копия, уборка:'), x));
    await sql`update sandbox_copy set status = 'broken', stage = '', error = ${text}`;
  }).finally(async () => {
    await done().catch(() => {});
    job = null;
    push([u.id], 'copy');
  });
}

/** Копия, в которую никто не заходит. Сколько её хранить, решает компания, обычно пока не удалят сами. */
export async function removeIdle(sql: Sql): Promise<void> {
  const days = await choiceOf(sql, 'copyDays');
  if (days === null || job) return;
  const [c] = await sql<{ made_by: string | null }[]>`select made_by from sandbox_copy where status <> 'making' and used_at < now() - make_interval(days => ${days})`;
  if (!c) return;
  await remove(sql, null);
  if (c.made_by) await notify(sql, [c.made_by], phrase('Пробную копию удалили: в неё не заходили {n} {n|день|дня|дней}', { n: days }), '/settings/sandbox');
}

export async function remove(sql: Sql, u: Pick<SessionUser, 'id'> | null): Promise<void> {
  const done = await ifFree(sql, LOCK, async () => {
    const copy = await loadCopy(sql);
    if (!copy) return true;
    await clear(sql, copy.db);
    await sql.begin(async (tx) => {
      await tx`delete from sandbox_copy`;
      await audit(tx, { userId: u?.id ?? null, action: 'delete', entity: 'sandbox', title: tr('Пробная копия') });
    });
    if (u) push([u.id], 'copy');
    return true;
  });
  if (!done) throw conflict('Копия ещё создаётся. Подождите минуту и удалите её');
}

/** Сервер остановили посреди создания: дальше само оно не пойдёт. */
export async function wakeUp(sql: Sql): Promise<void> {
  // Создавать её может соседний процесс: тогда она жива, и трогать её нельзя.
  await ifFree(sql, LOCK, () => sql`update sandbox_copy set status = 'broken', stage = '', error = ${tr('Создание прервалось: сервер перезапустили. Начните заново')} where status = 'making'`);
}
