// Что замечает время: заявка стоит дольше обычного, срок прошёл, на шаге необычно много возвратов.
// Проверка смотрит только на то, что уже пора: сколько бы заявок ни было открыто, остальные она не читает.
import { limitOf, rulesOf, WATCH_SETTINGS, type StepWhy, type WatchRules } from '@crm/shared/watch';
import type { Sql } from '../../db.ts';
import { atomic } from '../engine/run.ts';
import { loadWorkdays } from '../engine/time.ts';
import { clockOf, median } from './clock.ts';
import { changedCases } from './follow.ts';
import { loadSettings } from './settings.ts';

const BATCH = 200;
const DAY = 86_400_000;
/** Прошлое шага это ещё четыре таких же срока до нынешнего. */
const PAST = 5;
/** Стоянки старше уже ничему не учат. */
const LEARN_DAYS = 90;

interface Stay {
  id: number;
  request_id: string;
}
/**
 * Поднимает случаи. Две проверки одновременно дадут один: стоянку отмечает первая, а вторая отмеченную уже не увидит.
 * Замки в том же порядке, что у движка: сначала заявка, потом её стоянка. Заявку, которую сейчас двигают, пропускаем до следующего раза.
 */
async function raise(sql: Sql, kind: 'slow' | 'late', list: Stay[]): Promise<void> {
  for (let i = 0; i < list.length; i += BATCH) {
    const part = list.slice(i, i + BATCH);
    await atomic(sql, async (tx) => {
      const free = await tx<{ id: string }[]>`select id from requests where id = any(${part.map((x) => x.request_id)}::uuid[]) and status in ('active', 'error') order by id for key share skip locked`;
      const own = tx`s.id = any(${part.map((x) => x.id)}::bigint[]) and s.request_id = any(${free.map((r) => r.id)}::uuid[]) and s.left_at is null`;
      const hit = kind === 'slow' ? await tx`update request_stays s set slow_at = now() where ${own} and s.slow_at is null returning s.id` : await tx`update request_stays s set late = true where ${own} and not s.late returning s.id`;
      if (!hit.length) return;
      // Если об этом месте уже писали по другой причине, повторять незачем.
      await tx`insert into watch_cases (process_id, request_id, token, step_id, kind, told_at)
        select s.process_id, s.request_id, s.token, s.step_id, ${kind}, (select max(c.told_at) from watch_cases c where c.request_id = s.request_id and c.token = s.token and isfinite(c.told_at))
        from request_stays s where s.id = any(${hit.map((x) => x.id)}::bigint[]) on conflict do nothing`;
      await changedCases(tx);
    });
  }
}

/** Разные шаги, на которых сейчас кто-то стоит. По указателю прыжками: записей читается столько, сколько шагов, а не сколько заявок. */
const places = (sql: Sql) => sql<{ process_id: string; step_id: string; usual: number | null; watch: Partial<WatchRules> | null }[]>`with recursive x as (
    (select process_id, step_id from request_stays where left_at is null and slow_at is null order by process_id, step_id limit 1)
    union all select n.process_id, n.step_id from x cross join lateral (select s.process_id, s.step_id from request_stays s where s.left_at is null and s.slow_at is null and (s.process_id, s.step_id) > (x.process_id, x.step_id) order by s.process_id, s.step_id limit 1) n)
  select x.process_id, x.step_id, w.usual, p.watch from x join processes p on p.id = x.process_id left join watch_steps w on w.process_id = x.process_id and w.step_id = x.step_id`;

/** Шаг ждёт, кто выйдет на смену: заявка не застряла, так задумано. Отсчёт начинается, когда исполнитель появился. */
const waitShift = (sql: Sql, now: Date) => sql`update request_stays set from_at = ${now} where id in (select s.id from request_stays s join (
    select t.request_id, t.step_id, t.visit from tasks t where t.status = 'open' and t.shift = 'wait'
    union all select x.request_id, x.step_id, x.visit from timers x where x.done_at is null and x.kind = 'shift') w on w.request_id = s.request_id and w.step_id = s.step_id and w.visit = s.visit
  where s.left_at is null and s.slow_at is null and s.from_at < ${now}::timestamptz - interval '5 minutes' order by s.id limit 5000 for update of s skip locked)`;

/** Строки прохода ждут вложенных заявок. Каждая из них застревает сама, основная её просто ждёт. */
const loopWaits = (sql: Sql) => sql`exists (select 1 from each_passes p join each_rows e on e.pass_id = p.id and e.status = 'child' where p.request_id = s.request_id and p.step_id = s.step_id and p.visit = s.visit)`;

export async function checkCases(sql: Sql, now = new Date()): Promise<void> {
  await waitShift(sql, now);
  const clock = clockOf(await loadWorkdays(sql));
  const settings = await loadSettings(sql);
  const list = (await places(sql)).map((p) => {
    const rules = rulesOf(p.watch, settings.rules);
    // Обычное время ещё неизвестно, а у задачи есть свой срок: до него тревожиться рано.
    return { ...p, cut: clock.before(now, limitOf(rules, p.usual, clock.day, settings)).toISOString(), guess: rules.hours === null && p.usual === null };
  });
  if (list.length) {
    const due = await sql<Stay[]>`select s.id, s.request_id from unnest(${list.map((p) => p.process_id)}::uuid[], ${list.map((p) => p.step_id)}::text[], ${list.map((p) => p.cut)}::text[], ${list.map((p) => p.guess)}::boolean[]) as x(process_id, step_id, cut, guess)
      cross join lateral (select s.id, s.request_id from request_stays s where s.process_id = x.process_id and s.step_id = x.step_id and s.left_at is null and s.slow_at is null and s.from_at < x.cut::timestamptz
        and not (x.guess and exists (select 1 from tasks t where t.request_id = s.request_id and t.step_id = s.step_id and t.visit = s.visit and t.status = 'open' and t.due_at > ${now}))
        and not (s.wait = 'each' and ${loopWaits(sql)}) order by s.from_at limit 1000) s`;
    await raise(sql, 'slow', due);
  }
  const late = await sql<Stay[]>`select distinct s.id, s.request_id from tasks t join request_stays s on s.request_id = t.request_id and s.step_id = t.step_id and s.visit = t.visit and s.left_at is null and not s.late
    where t.status = 'open' and t.due_at < ${now} limit 1000`;
  await raise(sql, 'late', late);
}

// ——— Сам шаг ———

/** Доля, ниже которой она почти наверняка не бывает: у трёх плохих из десяти разброс большой, у тридцати из ста маленький. */
function surely(bad: number, all: number): number {
  const z = 1.64;
  const p = bad / all;
  return (p + (z * z) / (2 * all) - z * Math.sqrt((p * (1 - p) + (z * z) / (4 * all)) / all)) / (1 + (z * z) / all);
}
/** usual: обычная доля этого шага. Пока сравнить не с чем, обычной считаем половину той доли, с которой тревожимся. Мало заявок: вывода нет, какой бы большой доля ни была. */
export function unusual(bad: number, all: number, usual: number | null, s = WATCH_SETTINGS.steps): boolean {
  if (all < s.from) return false;
  const share = bad / all;
  const base = usual ?? s.share / 200;
  return share >= s.share / 100 && share >= base * s.times && surely(bad, all) > base;
}

const KINDS: [StepWhy, 'returned' | 'failed' | 'late'][] = [['step_returns', 'returned'], ['step_errors', 'failed'], ['step_late', 'late']];

/** Раз в час: сколько шаг занимает обычно и не стал ли он хуже. Обычное время это середина последних 200 прохождений, поэтому работа не растёт вместе с историей. */
export async function countSteps(sql: Sql, now = new Date()): Promise<void> {
  const clock = clockOf(await loadWorkdays(sql));
  const { usualFrom, steps: judge } = await loadSettings(sql);
  const passed = await sql<{ process_id: string; step_id: string; came_at: Date; left_at: Date }[]>`with recursive x as (
      (select process_id, step_id from request_stays where left_at is not null and step_id is not null order by process_id, step_id limit 1)
      union all select n.process_id, n.step_id from x cross join lateral (select s.process_id, s.step_id from request_stays s where s.left_at is not null and s.step_id is not null and (s.process_id, s.step_id) > (x.process_id, x.step_id) order by s.process_id, s.step_id limit 1) n),
    fresh as (select x.* from x join processes p on p.id = x.process_id left join watch_steps w on w.process_id = x.process_id and w.step_id = x.step_id
      where w.counted_at is null or exists (select 1 from request_stays s where s.process_id = x.process_id and s.step_id = x.step_id and s.left_at > w.counted_at))
    select f.process_id, f.step_id, s.came_at, s.left_at from fresh f cross join lateral (select came_at, left_at from request_stays s where s.process_id = f.process_id and s.step_id = f.step_id and s.left_at is not null order by s.left_at desc limit 200) s`;
  const steps = [...Map.groupBy([...passed], (s) => `${s.process_id}:${s.step_id}`).values()].map((list) => ({
    process_id: list[0].process_id, step_id: list[0].step_id, usual: list.length < usualFrom ? null : Math.round(median(list.map((s) => clock.minutes(s.came_at, s.left_at)))!), counted_at: now,
  }));
  for (let i = 0; i < steps.length; i += BATCH) await sql`insert into watch_steps ${sql(steps.slice(i, i + BATCH))} on conflict (process_id, step_id) do update set usual = excluded.usual, counted_at = excluded.counted_at`;

  // Одна заявка могла пройти шаг несколько раз: считаем заявки, а не проходы.
  const [week, month] = [new Date(now.getTime() - judge.days * DAY), new Date(now.getTime() - judge.days * PAST * DAY)];
  const count = (recent: boolean, bad?: 'returned' | 'failed' | 'late') => sql`count(distinct s.request_id) filter (where s.recent = ${recent} ${bad ? sql`and s.${sql(bad)}` : sql``})`;
  const shares = await sql`select s.process_id, s.step_id, ${count(true)} as all, ${count(true, 'returned')} as returned, ${count(true, 'failed')} as failed, ${count(true, 'late')} as late,
      ${count(false)} as was, ${count(false, 'returned')} as was_returned, ${count(false, 'failed')} as was_failed, ${count(false, 'late')} as was_late
    from (select process_id, step_id, request_id, returned, failed, late, left_at >= ${week} as recent from request_stays where step_id is not null and left_at >= ${month}
      union all select process_id, step_id, request_id, returned, failed, late, true from request_stays where left_at is null and (failed or late)) s join processes p on p.id = s.process_id group by 1, 2`;
  const bad = shares.flatMap((s) => KINDS.flatMap(([kind, what]) => {
    const usual = s.was >= judge.from ? s[`was_${what}`] / s.was : null;
    return unusual(s[what], s.all, usual, judge) ? [{ process_id: s.process_id as string, step_id: s.step_id as string, kind, data: { all: Number(s.all), bad: Number(s[what]), usual: usual === null ? null : Math.round(usual * 100), days: judge.days } }] : [];
  }));
  await atomic(sql, async (tx) => {
    const old = await tx<{ id: string; process_id: string; step_id: string; kind: StepWhy }[]>`select id, process_id, step_id, kind from watch_cases where request_id is null and closed_at is null order by id for update`;
    const same = (a: { process_id: string; step_id: string; kind: string }, b: { process_id: string; step_id: string; kind: string }) => a.process_id === b.process_id && a.step_id === b.step_id && a.kind === b.kind;
    const over = old.filter((c) => !bad.some((b) => same(b, c)));
    if (over.length) await tx`update watch_cases set closed_at = ${now} where id = any(${over.map((c) => c.id)}::uuid[])`;
    for (const b of bad) {
      const known = old.find((c) => same(b, c));
      if (known) await tx`update watch_cases set data = ${tx.json(b.data)} where id = ${known.id}`;
      // Доля колеблется около порога: о том же шаге пишем один раз за срок, по которому о нём судим.
      else await tx`insert into watch_cases (process_id, step_id, kind, data, told_at) values (${b.process_id}, ${b.step_id}, ${b.kind}, ${tx.json(b.data)},
        (select max(c.told_at) from watch_cases c where c.process_id = ${b.process_id} and c.request_id is null and c.step_id = ${b.step_id} and c.kind = ${b.kind} and c.told_at > ${week})) on conflict do nothing`;
    }
    if (over.length || bad.length) await changedCases(tx);
  });
}

/** Старое уходит порциями, чтобы не держать базу. */
export async function sweepStays(sql: Sql): Promise<void> {
  const { keep, steps } = await loadSettings(sql);
  const days = Math.max(LEARN_DAYS, steps.days * PAST + 5);
  for (let n = 5000; n === 5000; ) n = (await sql`delete from request_stays where id in (select id from request_stays where left_at < now() - make_interval(days => ${days}) order by left_at limit 5000)`).count;
  if (keep) for (let n = 5000; n === 5000; ) n = (await sql`delete from watch_cases where id in (select id from watch_cases where closed_at < now() - make_interval(months => ${keep}) order by closed_at limit 5000)`).count;
}
