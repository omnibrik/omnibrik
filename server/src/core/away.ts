// Когда сотрудника нет: ближайший отпуск лежит в самой учётной записи, прошедшие и следующие в away_more.
import type { Db, Fragment } from '../db.ts';

/** Все остальные дни отсутствия к строке users u: колонка away_more, [[с, по], …]. */
export const moreAway = (db: Db): Fragment =>
  db`coalesce((select jsonb_agg(jsonb_build_array(a.from_day, a.until_day) order by a.from_day) from away_more a where a.user_id = u.id), '[]') as away_more` as unknown as Fragment;

export interface AwayRow {
  away_from: string | null;
  away_until: string | null;
  away_more: [string, string][];
}
export interface AwayDays {
  from: string;
  until: string | null;
  more?: { from: string; until: string }[];
}
/** Ближайший отпуск и остальные рядом с ним. null: ни одного нет. */
export function awayOf(r: AwayRow): AwayDays | null {
  const list = [...(r.away_from ? [{ from: r.away_from, until: r.away_until }] : []), ...r.away_more.map(([from, until]) => ({ from, until }))];
  return list.length ? { ...list[0], ...(list.length > 1 ? { more: list.slice(1) as AwayDays['more'] } : {}) } : null;
}
