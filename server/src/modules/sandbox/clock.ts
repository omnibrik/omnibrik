// Часы пробной копии. Их можно перевести вперёд, и тогда наступят сроки, напоминания и расписания.
// Время берут из двух мест, поэтому и переводится оно в двух: функция now() базы и Date в самом сервере. Данные при этом не меняются.
import { shiftDate } from '@crm/shared/sandbox';
import { bad } from '../../core/errors.ts';
import type { Db, Sql } from '../../db.ts';

let ahead = 0;
/** На сколько миллисекунд часы копии впереди настоящих. */
export const shiftNow = (): number => ahead;


/** До первой миграции: значения по умолчанию вроде default now() запомнят уже эти функции. */
export async function openClock(sql: Sql): Promise<void> {
  await sql.unsafe(`
    create schema if not exists copy;
    create table if not exists copy.clock (one boolean primary key default true, shift interval not null default '0');
    insert into copy.clock default values on conflict do nothing;
    create or replace function copy.now() returns timestamptz language sql stable parallel safe as 'select pg_catalog.now() + shift from copy.clock';
    create or replace function copy.clock_timestamp() returns timestamptz language sql volatile as 'select pg_catalog.clock_timestamp() + shift from copy.clock';
  `);
  const [c] = await sql<{ ms: number }[]>`select (extract(epoch from shift) * 1000)::float8 as ms from copy.clock`;
  ahead = Number(c.ms);
  shiftDate(shiftNow);
}

const MOST = 366 * 24;
/** Переводит часы вперёд. Назад нельзя: события уже произошли. */
export async function moveClock(sql: Sql, hours: number): Promise<number> {
  const next = ahead + hours * 3_600_000;
  if (next > MOST * 3_600_000) throw bad('Копия уже ушла вперёд больше чем на год. Начните её заново');
  await sql.begin(async (tx: Db) => {
    const by = `${hours} hours`;
    await tx`update copy.clock set shift = make_interval(secs => ${next / 1000})`;
    // Вход в копию от перевода часов не заканчивается, а курсы, которые здесь негде обновить, не устаревают.
    await tx`update sessions set created_at = created_at + ${by}::interval, seen_at = seen_at + ${by}::interval, expires_at = expires_at + ${by}::interval, second_at = second_at + ${by}::interval, proved_at = proved_at + ${by}::interval`;
    await tx`update rates r set checked_at = coalesce(checked_at, at) + ${by}::interval where at = (select max(at) from rates x where x.set_id = r.set_id and x.code = r.code)`;
  });
  ahead = next;
  return next;
}
