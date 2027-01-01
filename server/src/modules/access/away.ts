// Отпуск и отсутствие. Дни одного сотрудника это отрезки, которые не пересекаются: ближайший лежит в учётной записи, остальные в away_more.
// Одна и та же функция работает и для формы отпуска, и для шага процесса, поэтому права, проверки и уведомления у них общие.
import { phrase, tr } from '@crm/shared/i18n';
import { can, leadsFor } from '@crm/shared/rights';
import { addDays } from '@crm/shared/report';
import { bad, conflict, forbidden } from '../../core/errors.ts';
import { audit, notify } from '../../core/events.ts';
import type { Db, Sql } from '../../db.ts';
import { atomic } from '../engine/run.ts';
import { dateText, loadWorkdays, zoned } from '../engine/time.ts';
import type { Actor } from './limits.ts';
import { lockUser, needTarget, type By } from './staff.ts';

export interface Stretch {
  from: string;
  until: string;
  /** Кто заменяет. */
  second: string | null;
}
/** replace: вместо ближайшего отпуска; add: ещё одни дни; cancel: в эти дни человек всё-таки работает. */
export type AwayHow = 'replace' | 'add' | 'cancel';
export interface AwayChange {
  how: AwayHow;
  /** null: ближайший отпуск отменяется (replace) или все сразу (cancel). */
  from: string | null;
  until: string | null;
  /** undefined: остаётся прежний заместитель. */
  second?: string | null;
}

export const awayToday = async (db: Db): Promise<string> => zoned(new Date(), (await loadWorkdays(db)).timezone).date;
/** Отпуска, которые ещё не кончились, по порядку. */
async function stretches(db: Db, id: string, today: string): Promise<Stretch[]> {
  return await db<Stretch[]>`select x."from", x.until, x.second from (
      select away_from as "from", coalesce(away_until, '9999-12-31') as until, substitute_id as second from users where id = ${id} and away_from is not null
      union all select from_day, until_day, substitute_id from away_more where user_id = ${id}) x where x.until >= ${today} order by x."from"`.then((l) => l.map((x) => ({ ...x })));
}
/** Дни без этих: от отпуска остаётся то, что до них, и то, что после. */
const without = (list: Stretch[], from: string, until: string): Stretch[] => list.flatMap((x) => (x.until < from || x.from > until ? [x] : [
  ...(x.from < from ? [{ ...x, until: addDays(from, -1) }] : []), ...(x.until > until ? [{ ...x, from: addDays(until, 1) }] : []),
]));
/** По порядку, а соседние дни с тем же заместителем одним отпуском. */
const joined = (list: Stretch[]): Stretch[] => list.toSorted((a, b) => (a.from < b.from ? -1 : 1)).reduce<Stretch[]>((out, x) => {
  const last = out.at(-1);
  if (last && last.second === x.second && x.from <= addDays(last.until, 1)) last.until = x.until > last.until ? x.until : last.until;
  else out.push({ ...x });
  return out;
}, []);

/** Ближайший в учётную запись, остальные в список. Прошедшие остаются: по ним табель знает, почему в те дни никто не работал. */
async function store(tx: Db, id: string, list: Stretch[], today: string, second?: string | null): Promise<void> {
  const [now, ...more] = list;
  // Прошедший отпуск мог уже лежать здесь короче: его продлили, когда он шёл.
  await tx`insert into away_more (user_id, from_day, until_day, substitute_id) select id, away_from, away_until, substitute_id from users where id = ${id} and away_until < ${today}
    on conflict (user_id, from_day) do update set until_day = greatest(away_more.until_day, excluded.until_day), substitute_id = excluded.substitute_id`;
  await tx`delete from away_more where user_id = ${id} and until_day >= ${today}`;
  if (more.length) await tx`insert into away_more ${tx(more.map((x) => ({ user_id: id, from_day: x.from, until_day: x.until, substitute_id: x.second })))}`;
  await tx`update users set away_from = ${now?.from ?? null}, away_until = ${now?.until ?? null}, substitute_id = ${now ? now.second : second === undefined ? tx`substitute_id` : second}, updated_at = now() where id = ${id}`;
}
const spans = (list: { from: string; until: string }[]): string => list.map((x) => tr('с {date} по {date2}', { date: dateText(x.from), date2: dateText(x.until) })).join(', ');
/** Одни и те же дни, кто бы ни заменял. */
const days = (list: Stretch[]): Stretch[] => joined(list.map((x) => ({ ...x, second: null })));

/** Сотрудник указывает свой отпуск сам. Чужой: руководитель его команды или отдел кадров. */
export function mayMark(actor: Actor, u: { id: string; teamId: string | null }): boolean {
  return actor.id === u.id || leadsFor(actor.access, u.teamId, 'away') || can(actor.access, 'users');
}
/** Возвращает false, если менять нечего: эти дни уже прошли или и так отмечены. */
export async function changeAway(tx: Db, actor: Actor, id: string, o: AwayChange, by: By = null): Promise<boolean> {
  const u = await lockUser(tx, id);
  if (actor.id !== id) {
    if (!mayMark(actor, u)) throw forbidden('Отпуск указывает сам сотрудник, руководитель его команды или отдел кадров');
    needTarget(actor, u);
  }
  if (by && u.status === 'dismissed') throw conflict('Этот сотрудник больше не работает');
  if (o.from && (!o.until || o.until < o.from)) throw bad('Отпуск заканчивается раньше, чем начинается', { until: 'Раньше первого дня' });
  if (o.second === id) throw bad('Заместителем должен быть другой человек', { substituteId: 'Выберите другого' });
  const [second] = o.second ? await tx<{ name: string }[]>`select name from users where id = ${o.second} and status = 'active'` : [];
  if (o.second && !second) throw bad('Этот сотрудник не работает', { substituteId: 'Выберите другого' });
  const today = await awayToday(tx);
  const was = await stretches(tx, id, today);
  const keep = o.second === undefined ? u.substituteId : o.second;
  // Прошедшие дни отмечать поздно: задачи этого времени давно розданы.
  if (o.from && o.until! < today) {
    if (o.how === 'replace') throw bad('Этот отпуск уже прошёл', { until: 'Дата в прошлом' });
    return false;
  }
  const fresh = o.from && o.how !== 'cancel' ? { from: o.from, until: o.until!, second: keep } : null;
  const rest = o.how === 'replace' ? was.slice(1) : o.how === 'cancel' && !o.from ? [] : was;
  const next = joined([...(o.from ? without(rest, o.from, o.until!) : rest), ...(fresh ? [fresh] : [])]);
  await store(tx, id, next, today, o.how === 'cancel' ? undefined : o.second);
  const same = JSON.stringify(was) === JSON.stringify(next);
  if (same && (o.second === undefined || o.second === u.substituteId)) return false;
  await tell(tx, actor, u, was, next, fresh, second?.name ?? null);
  await audit(tx, { userId: actor.id, action: 'away', entity: 'user', entityId: id, title: u.name, data: { how: o.how, from: o.from, until: o.from && o.until, substituteId: keep, ...by } });
  return !same;
}

/** Кто узнаёт: сам сотрудник, если отметил не он, и каждый заместитель, у которого поменялись дни. Дважды об одном и том же не пишем. */
async function tell(tx: Db, actor: Actor, u: { id: string; name: string }, was: Stretch[], next: Stretch[], fresh: Stretch | null, second: string | null): Promise<void> {
  const text = (list: Stretch[]) => JSON.stringify(list.map((x) => [x.from, x.until]));
  if (actor.id !== u.id) {
    const moved = text(days(was)) !== text(days(next));
    if (moved && !next.length) await notify(tx, [u.id], phrase('Ваш отпуск отменён'), '/me/away');
    else if (moved && fresh) await notify(tx, [u.id], phrase('Вам указан отпуск {dates}', { dates: spans([fresh]) }), '/me/away');
    else if (moved) await notify(tx, [u.id], phrase('Ваш отпуск изменился. Теперь {dates}', { dates: spans(next) }), '/me/away');
    else if (JSON.stringify(was) !== JSON.stringify(next)) await notify(tx, [u.id], second ? phrase('На время отпуска вас заменяет {name}', { name: second }) : phrase('На время вашего отпуска заместителя больше нет'), '/me/away');
  }
  const of = (list: Stretch[], id: string) => list.filter((x) => x.second === id);
  for (const id of new Set([...was, ...next].flatMap((x) => x.second ?? []))) {
    const [a, b] = [of(was, id), of(next, id)];
    if (id === actor.id || text(a) === text(b)) continue;
    // Прежний заместитель иначе и дальше ждал бы чужих задач.
    if (!b.length) await notify(tx, [id], a.some((x) => next.some((y) => y.from <= x.until && y.until >= x.from)) ? phrase('{name} на время отпуска выбирает другого заместителя. Новые задачи к вам не перейдут, а начатые остаются у вас', { name: u.name }) : phrase('Отпуск отменён: {name}. Новые задачи к вам не перейдут, а начатые остаются у вас', { name: u.name }));
    else await notify(tx, [id], phrase('{name} в отпуске {dates}. На это время новые задачи и задачи без ответа перейдут к вам', { name: u.name, dates: spans(b) }));
  }
}

/** Отпуск кончился, а впереди ещё один: он становится ближайшим. */
export async function awayTick(sql: Sql): Promise<void> {
  const today = await awayToday(sql);
  const list = await sql<{ id: string }[]>`select u.id from users u where (u.away_from is null or u.away_until < ${today}) and exists (select 1 from away_more a where a.user_id = u.id and a.until_day >= ${today}) limit 100`;
  // Один негодный отпуск не должен останавливать проверку дат, которая идёт следом.
  for (const { id } of list) await atomic(sql, async (tx) => { await lockUser(tx, id); await store(tx, id, await stretches(tx, id, today), today); }).catch((e) => console.error(tr('Следующий отпуск, сотрудник {id}:', { id }), e));
}
