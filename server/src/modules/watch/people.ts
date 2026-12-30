// Кто над чем работает. Руководителю: его команды. Тому, кто следит за процессом: люди, которые в нём работают, и только их задачи в нём.
import { tr } from '@crm/shared/i18n';
import { isAdmin } from '@crm/shared/rights';
import { trackedBy } from '@crm/shared/worktime';
import type { PersonTask, WatchPeople, WatchPerson } from '@crm/shared/watch';
import type { SessionUser } from '../../core/access.ts';
import { byAlphabet } from '../../core/lang.ts';
import { forbidden } from '../../core/errors.ts';
import type { Db } from '../../db.ts';
import type { Row } from 'postgres';
import { factsOf, sees } from '../cabinet/sheet.ts';
import { loadTime } from '../cabinet/time.ts';
import { mayAct } from '../engine/read.ts';
import { instant, loadWorkdays, nextDate, zoned } from '../engine/time.ts';
import { seenSql, sightOf } from './rules.ts';
import { loadSettings } from './settings.ts';
import { draftAt, draftView, peopleOpen } from './view.ts';

/** Больше задач одного человека на экране не разобрать, а ответ они раздували бы. */
const SHOW = 30;

const at = (t: Row) => ({ processId: t.process_id as string, kindId: t.kind_id as string, leadId: t.lead_id as string | null, teamId: t.team_id as string | null });
const newest = (list: (Date | null | undefined)[]): string | null => {
  const times = list.filter((x): x is Date => !!x).map((x) => x.getTime());
  return times.length ? new Date(Math.max(...times)).toISOString() : null;
};

export async function watchPeople(db: Db, u: SessionUser): Promise<WatchPeople> {
  const settings = await loadSettings(db);
  const { shows, remind } = settings;
  const sight = await sightOf(db, u);
  const open = peopleOpen(u, sight, settings);
  if (!open.led && !open.own) throw forbidden(tr('Вкладку «Люди» администратор вам не открыл'));
  const seen = seenSql(db, u, sight);
  const w = await loadWorkdays(db);
  const today = zoned(new Date(), w.timezone).date;
  const [from, week] = [instant(today, '00:00', w.timezone), instant(nextDate(today, -6), '00:00', w.timezone)];
  // По ключу с отдельными процессами чужая занятость не видна даже числом.
  const led = db`(${isAdmin(u.access) && !u.onlyProcesses}::boolean or (${open.led && !u.onlyProcesses}::boolean and x.team_id = any(${u.access.ledIds ?? []}::uuid[])))`;
  const all = db`r.process_id = any(${!open.own ? [] : u.onlyProcesses ? sight.all.filter((id) => u.onlyProcesses!.includes(id)) : sight.all}::uuid[])`;
  const people = await db<{ id: string; name: string; team_id: string | null; away: boolean; roles: string[]; led: boolean }[]>`select x.id, x.name, x.team_id, coalesce(x.away_from <= ${today} and coalesce(x.away_until, 'infinity') >= ${today}, false) as away,
      array(select role_id from user_roles where user_id = x.id) as roles, ${led} as led
    from users x where x.status = 'active' and ((x.kind = 'person' and ${led})
      or x.id in (select t.assignee_id from tasks t join requests r on r.id = t.request_id where t.status = 'open' and t.assignee_id is not null and r.status in ('active', 'error') and ${all}
        union select t.done_by from tasks t join requests r on r.id = t.request_id where t.done_at >= ${week} and t.done_by is not null and ${all}))
    order by x.name ${byAlphabet(db)}`;
  const ids = people.map((p) => p.id);
  if (!ids.length) return { people: [], shows, remind };

  const [tasks, done, facts, shifts, tracking] = [
    await db`select * from (select t.id, t.title, t.assignee_id, t.created_at, t.taken_at, t.due_at, t.blocked_at, t.blocked_note, t.blocked_pass, t.reminded_at, r.id as request_id, r.no, r.title as request_title, r.process_id, r.team_id, p.kind_id, l.lead_id, ${seen} as seen,
        row_number() over w as n, count(*) over (partition by t.assignee_id, ${seen}) as all, ${draftAt(db)} as draft_at, i.done, i.total, i.at as rows_at,
        (select max(at) from request_log where request_id = r.id and user_id = t.assignee_id) as acted_at
      from tasks t join requests r on r.id = t.request_id join processes p on p.id = r.process_id left join teams l on l.id = r.team_id
        left join lateral (select count(*) filter (where status = 'done') as done, count(*) filter (where status <> 'returned') as total, max(closed_at) filter (where status = 'done') as at from issued_rows where request_id = r.id and user_id = t.assignee_id) i on true
      where t.status = 'open' and t.assignee_id = any(${ids}::uuid[]) and r.status in ('active', 'error') 
      window w as (partition by t.assignee_id, ${seen} order by t.due_at nulls last, t.created_at)) q where n <= ${SHOW} order by assignee_id, n`,
    // У своей команды считается всё сделанное, у остальных только в процессах, за которыми человек следит.
    await db<{ id: string; today: number; week: number; last: Date | null }[]>`select x.id, d.today, d.week, d.last from unnest(${ids}::uuid[], ${people.map((p) => p.led)}::boolean[]) as x(id, led) cross join lateral (
        select count(*) filter (where t.done_at >= ${from}) as today, count(*) as week, max(t.done_at) as last from tasks t join requests r on r.id = t.request_id
        where t.done_by = x.id and t.done_at >= ${week} and t.status in ('done', 'rejected') and (x.led or ${seen})) d`,
    await factsOf(db, people.filter((p) => sees(u, { id: p.id, name: p.name, teamId: p.team_id })).map((p) => p.id), { from: today, to: today }, w),
    await db<{ user_id: string; breaks: { to: string | null }[] }[]>`select user_id, breaks from work_shifts where ended_at is null and user_id = any(${ids}::uuid[])`,
    await loadTime(db),
  ];

  return {
    shows, remind,
    people: people.map((p): WatchPerson => {
      const own = tasks.filter((t) => t.assignee_id === p.id);
      const mine = own.filter((t) => t.seen);
      const count = done.find((d) => d.id === p.id);
      const tracked = trackedBy(tracking, p.roles);
      const f = facts.find((x) => x.userId === p.id);
      const shift = shifts.find((s) => s.user_id === p.id);
      const counted = p.led ? own : mine;
      return {
        id: p.id, name: p.name, teamId: p.team_id, away: p.away, today: shows.done ? Number(count?.today ?? 0) : null, week: shows.done ? Number(count?.week ?? 0) : null,
        // taken_at сюда не годится: его ставит и само назначение, а человек при этом ничего не делал.
        lastAt: !shows.last ? null : newest([count?.last, ...counted.flatMap((t) => [t.acted_at, t.draft_at, t.rows_at])]),
        time: (tracked.activity || tracked.shifts) && sees(u, { id: p.id, name: p.name, teamId: p.team_id })
          ? { seenAt: tracked.activity && f?.startsAt && f.last !== null ? new Date(f.startsAt.getTime() + (f.last + 1) * 60_000).toISOString() : null, shift: tracked.shifts && shift ? (shift.breaks.some((b) => !b.to) ? 'pause' : 'work') : null }
          : null,
        tasks: mine.map((t): PersonTask => ({
          id: t.id, title: t.title, requestId: t.request_id, no: t.no, requestTitle: t.request_title, processId: t.process_id, since: (t.taken_at ?? t.created_at).toISOString(), dueAt: t.due_at?.toISOString() ?? null, late: !!t.due_at && t.due_at.getTime() < Date.now(),
          blocked: t.blocked_at ? { note: t.blocked_note ?? '', pass: t.blocked_pass } : null, ...draftView(settings, t.draft_at), rowsDone: Number(t.done ?? 0), rowsTotal: Number(t.total ?? 0), remindedAt: t.reminded_at?.toISOString() ?? null,
          can: { remind: mayAct(u, 'remind', at(t)), pass: mayAct(u, 'pass', at(t)) },
        })),
        open: Number(mine[0]?.all ?? 0), hidden: p.led ? Number(own.find((t) => !t.seen)?.all ?? 0) : 0,
      };
    }),
  };
}
