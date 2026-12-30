// Корзина хранит удалённое, пока не выйдет срок из настроек, потом уборка стирает его совсем.
import { setTimeout as sleep } from 'node:timers/promises';
import { emit } from '../../core/events.ts';
import { companyToday } from '../../core/lang.ts';
import { refreshDay } from '../../core/rows.ts';
import type { Db, Sql } from '../../db.ts';
import { ROLLUP_BATCH } from '../../core/rollup.ts';
import { loadRules } from '../health/rules.ts';
import { forgetCopies } from './copies.ts';
import { removeLostFiles } from './files.ts';
import { refill } from './gathered.ts';
import { removeOldImports } from './import.ts';

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

/** Стирает строки насовсем вместе с историей, обсуждением и ссылками. Можно ли, решает вызывающий. */
export async function eraseRows(tx: Db, ids: string[]): Promise<void> {
  // Файлы стёртых строк становятся ничьими, их проверит и удалит уборка файлов.
  await tx`update files set used_at = null where id in (
    select m[1]::uuid from row_history h, regexp_matches(h.changes::text, ${UUID}, 'g') m where h.row_id = any(${ids}::uuid[])
    union select m[1]::uuid from rows r, regexp_matches(r.data::text, ${UUID}, 'g') m where r.id = any(${ids}::uuid[]))`;
  await tx`delete from rows where id = any(${ids}::uuid[])`;
  await tx`delete from request_rows where row_id = any(${ids}::uuid[])`;
  await forgetCopies(tx, ids);
}

export async function emptyTrash(sql: Sql): Promise<void> {
  const { trash } = (await loadRules(sql)).keep;
  // Строка остаётся, пока на неё опираются деньги или незаконченная заявка.
  for (let n = 500; n === 500; ) {
    n = (await sql.begin(async (tx) => {
      const ids = (await tx<{ id: string }[]>`
        select r.id from rows r join bases b on b.id = r.base_id
        where (r.deleted_at < now() - make_interval(days => ${trash}) or b.archived_at < now() - make_interval(days => ${trash}))
          and not exists (select 1 from operations o where o.partner_row_id = r.id)
          and not exists (select 1 from requests q where q.row_id = r.id and q.status in ('active', 'error'))
          and not exists (select 1 from request_rows l join requests q on q.id = l.request_id where l.row_id = r.id and q.status in ('active', 'error'))
        limit 500 for update of r skip locked`).map((r) => r.id);
      if (ids.length) await eraseRows(tx, ids);
      return ids.length;
    })) as number;
  }
  await sql`delete from bases b where b.archived_at < now() - make_interval(days => ${trash}) and not exists (select 1 from rows r where r.base_id = b.id)`;

  const old = await sql<{ id: string; base_id: string }[]>`select id, base_id from fields where archived_at < now() - make_interval(days => ${trash}) limit 20`;
  for (const f of old) {
    await sql.begin(async (tx) => {
      await tx`select 1 from bases where id = ${f.base_id} for update`;
      const [gone] = await tx`delete from fields where id = ${f.id} and archived_at is not null returning id`;
      if (!gone) return;
      await tx`update rows set data = data - ${f.id} where base_id = ${f.base_id} and data ? ${f.id}`;
      await tx`delete from sealed_values where field_id = ${f.id} and row_id is not null`;
      await tx`delete from agent_copies where field_id = ${f.id}`;
      await tx`update row_history h set changes = changes - ${f.id} from rows r where r.id = h.row_id and r.base_id = ${f.base_id} and h.changes ? ${f.id}`;
    });
  }
}

/** «Сегодня» в формулах меняется само, а за курсом формула следит, если об этом попросили. Такие формулы раз в сутки пересчитываются. */
export async function refreshFormulas(sql: Sql): Promise<void> {
  const list = await sql<{ base_id: string }[]>`select distinct base_id from fields f join bases b on b.id = f.base_id and b.archived_at is null
    where f.archived_at is null and f.type = 'formula' and (f.config ->> 'expr' ~* '(сегодня|today)\\s*\\(' or f.config @> '{"daily": true}')`; // без перевода: слова формул
  for (const { base_id } of list) {
    let changed = 0;
    let busy: number[] = [];
    // Каждая порция своей транзакцией: пока считаются сто тысяч строк, люди работают в этой же базе.
    const part = async (from: number | number[]) => {
      const done = await sql.begin((tx) => refreshDay(tx, base_id, from));
      changed += done.changed;
      busy.push(...done.busy);
      return done.last;
    };
    for (let last: number | null = 0; last !== null; ) last = await part(last);
    // Строку в этот миг правили. Подождём недолго: сама правка считает формулы заново, но строку могли держать и ради другого.
    for (let i = 0; busy.length && i < 10; i++) {
      await sleep(300);
      const again = busy;
      busy = [];
      for (let k = 0; k < again.length; k += ROLLUP_BATCH) await part(again.slice(k, k + ROLLUP_BATCH));
    }
    if (changed) await emit(sql, 'push', { userIds: 'all', topic: `rows:${base_id}` });
  }
  // Итог в чужой валюте и порог в условии итога считались по курсу того дня, а курс с тех пор другой.
  for (const f of await sql<{ id: string; base_id: string }[]>`select f.id, f.base_id from fields f join bases b on b.id = f.base_id and b.archived_at is null left join fields o on o.id = f.config ->> 'of'
    where f.archived_at is null and f.type = 'rollup' and (f.config ->> 'resultType' = 'money' and (o.config ? 'currencyField' or coalesce(o.config ->> 'currency', '') <> coalesce(f.config ->> 'currency', ''))
      or exists (select 1 from fields w where w.config ? 'currencyField' and f.config ->> 'where' like '%"' || w.id || '"%'))`) {
    await sql.begin((tx) => refill(tx, f.base_id, new Set([f.id])));
  }
}

let next = 0;
let day = '';
let again = 0;
/** Уборка раз в час, а формулы с «сегодня» сразу, как у компании началась новая дата. Не вышло: ещё раз через час. */
export async function cleanBases(sql: Sql): Promise<void> {
  const today = companyToday();
  if (day !== today && Date.now() >= again) {
    again = Date.now() + 3_600_000;
    await refreshFormulas(sql);
    [day, again] = [today, 0];
  }
  if (Date.now() < next) return;
  next = Date.now() + 3_600_000;
  await removeOldImports(sql);
  await emptyTrash(sql);
  await removeLostFiles(sql);
}
