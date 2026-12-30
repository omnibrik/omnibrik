// Поломки самой программы. Всё, что она пишет в журнал сервера как ошибку, видит и администратор: до журнала без консоли не добраться.
import type { Sql } from '../db.ts';
import { ownVersion } from '../modules/system/version.ts';
import { AppError } from './errors.ts';

/** Разных поломок больше этого не хранится: на такой системе их перечень уже не поможет. */
const MOST = 500;

const places = new WeakMap<object, { place: string; userId: string | null }>();
/** Где и у кого сломалось. Звать перед записью в журнал: из строки журнала это пришлось бы разбирать. */
export function crashedAt(e: unknown, place: string, userId: string | null = null): void {
  if (typeof e === 'object' && e) places.set(e, { place, userId });
}

/** Номера у каждого случая свои, без них одинаковые поломки складываются вместе. */
const common = (text: string) => text.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '…').replace(/\d{5,}/g, '…');
/** После этих слов база называет свои части, а не то, что ввёл человек: без них причину не понять. */
const NAMES = /\b(relation|column|table|constraint|type|role|database|time zone|function|index|schema|trigger|sequence|extension|collation|parameter|operator|language) $/i;
/** Причина без чужих данных: в остальных кавычках база и разбор JSON повторяют присланное. */
export function reasonOf(e: Error): string {
  const { code } = e as { code?: unknown };
  // «fetch failed» без своей причины ничего не говорит.
  const said = e.cause instanceof Error && e.cause.message ? `${e.message}: ${e.cause.message}` : e.message;
  // Присланное целиком: в нём самом бывают кавычки, поэтому берётся всё до последней.
  const own = said.replace(/".*"(?=\.* is not valid JSON)/s, '"…"').replace(/: ".*"$/s, ': "…"');
  const text = common(own).replace(/"[^"]*"/g, (x: string, at: number, all: string) => (x.length < 90 && NAMES.test(all.slice(0, at)) ? x : '"…"')).replace(/\s+/g, ' ').trim();
  return `${e.name && e.name !== 'Error' ? `${e.name}: ` : ''}${text}`.slice(0, 600) + (typeof code === 'string' && code ? ` [${code}]` : '');
}
/** Первое своё место в следе ошибки: server/src/modules/connections/ai.ts:56. */
export function sourceOf(e: Error): string {
  for (const line of (e.stack ?? '').replaceAll('\\', '/').split('\n').slice(1)) {
    const at = /\b((?:server|shared|deploy)\/(?:src|lib)\/[^\s():]+:\d+)/.exec(line)?.[1];
    if (at && !line.includes('/node_modules/')) return at;
  }
  return '';
}

async function keep(sql: Sql, title: string, e: Error): Promise<void> {
  const { place, userId } = places.get(e) ?? { place: common(title).replace(/[:\s]+$/, ''), userId: null };
  await sql`insert into crashes (place, reason, source, version, user_id)
    select ${place.slice(0, 200)}, ${reasonOf(e)}, ${sourceOf(e)}, ${ownVersion().version}, (select id from users where id = ${userId})
    where (select count(*) from crashes) < ${MOST} or exists (select 1 from crashes where place = ${place.slice(0, 200)} and reason = ${reasonOf(e)})
    on conflict on constraint crashes_same do update set times = crashes.times + 1, last_at = now(), user_id = excluded.user_id`;
}

/** Включает только работающий сервер, serve.ts. Возвращает выключатель. Сломалась сама база: останется журнал. */
export function keepCrashes(sql: Sql): () => void {
  const write = console.error;
  console.error = (...x: unknown[]) => {
    write(...x);
    const e = x.find((v) => v instanceof Error);
    // Ошибку с понятным текстом человек уже увидел сам.
    if (e && !(e instanceof AppError)) void keep(sql, typeof x[0] === 'string' ? x[0] : '', e).catch(() => {});
  };
  return () => { console.error = write; };
}
