// Экраны «Процессы» и «Заявки». Те же данные отдаёт и операция для ИИ-агента, поэтому человек и агент видят одно и то же.
import { whyText, WHY_IDS, type StuckItem, type StuckPage, type WatchProcess, type WatchProcesses, type WatchTask, type Why } from '@crm/shared/watch';
import { tr } from '@crm/shared/i18n';
import type { SessionUser } from '../../core/access.ts';
import { byAlphabet } from '../../core/lang.ts';
import type { Db, Fragment } from '../../db.ts';
import { mayAct } from '../engine/read.ts';
import { loadWorkdays } from '../engine/time.ts';
import { clockOf, median } from './clock.ts';
import { maySet, seenSql, seesAll, sightOf, type Sight } from './rules.ts';
import { loadSettings } from './settings.ts';
import { nameOfStep, stepProblems, type CaseRow } from './steps.ts';

const DAY = 86_400_000;
type Settings = Awaited<ReturnType<typeof loadSettings>>;

/** Кому открыта вкладка «Люди» и с какой стороны: руководителю его команды, наблюдателю люди его процессов. */
export function peopleOpen(u: SessionUser, sight: Sight, { people }: Settings): { led: boolean; own: boolean } {
  if (sight.everything) return { led: true, own: true };
  return { led: (people === 'both' || people === 'lead') && !!u.access.ledIds?.length, own: (people === 'both' || people === 'own') && sight.all.length > 0 };
}
/** Чужой черновик: виден ли он и можно ли его прочитать. Набранное до того, как чтение разрешили, остаётся закрытым. */
export const draftView = (s: Settings, at: Date | null): { draftAt: string | null; draftOpen: boolean } =>
  s.drafts === 'none' || !at ? { draftAt: null, draftOpen: false } : { draftAt: at.toISOString(), draftOpen: !!s.draftsSince && at >= s.draftsSince };

export async function watchProcesses(db: Db, u: SessionUser): Promise<WatchProcesses> {
  const sight = await sightOf(db, u);
  const seen = seenSql(db, u, sight);
  const clock = clockOf(await loadWorkdays(db));
  const settings = await loadSettings(db);
  const week = new Date(Date.now() - 7 * DAY);
  const [list, open, cases, returned] = [
    await db`select id, name, icon, kind_id, published, watch, archived_at is not null as archived from processes where not is_block and published is not null order by name ${byAlphabet(db)}`,
    await db<{ id: string; n: number }[]>`select r.process_id as id, count(*) as n from requests r where r.status in ('active', 'error') and ${seen} group by 1`,
    await db<{ id: string; step_id: string; stuck: number; late: number; failed: number; all: number; oldest: Date }[]>`select c.process_id as id, c.step_id, count(distinct c.request_id) filter (where c.kind in ('slow', 'blocked')) as stuck, count(distinct c.request_id) filter (where c.kind = 'late') as late,
        count(distinct c.request_id) filter (where c.kind = 'error') as failed, count(distinct c.request_id) as all, min(c.opened_at) as oldest
      from watch_cases c join requests r on r.id = c.request_id where c.closed_at is null and ${seen} group by 1, 2`,
    await db<{ id: string; n: number }[]>`select s.process_id as id, count(distinct s.request_id) as n from request_stays s join requests r on r.id = s.request_id where s.returned and s.left_at >= ${week} and ${seen} group by 1`,
  ];
  const touched = new Set([...open, ...cases, ...returned].map((x) => x.id));
  // Руководитель видит процесс, только когда в нём есть заявки его команды. По ключу видны лишь разрешённые процессы.
  const shown = list.filter((p) => (touched.has(p.id) || (!p.archived && (seesAll(sight, p.id) || sight.team.includes(p.id)))) && (!u.onlyProcesses || u.onlyProcesses.includes(p.id)));
  const ids = shown.map((p) => p.id as string);
  const piece = (recent: boolean) => db`(select s.came_at, s.left_at, ${recent}::boolean as recent from request_stays s join requests r on r.id = s.request_id where s.process_id = x.id and s.step_id is null
    and s.left_at ${recent ? db`>= ${week}` : db`< ${week} and s.left_at >= ${new Date(week.getTime() - 28 * DAY)}`} and ${seen} order by s.left_at desc limit 200)`;
  const past = ids.length ? await db<{ id: string; came_at: Date; left_at: Date; recent: boolean }[]>`select x.id, s.* from unnest(${ids}::uuid[]) as x(id) cross join lateral (${piece(true)} union all ${piece(false)}) s` : [];
  const problems = await stepProblems(db, sight, undefined, ids);

  const items: WatchProcess[] = [];
  for (const p of shown) {
    const own = cases.filter((c) => c.id === p.id);
    const sum = (what: 'late' | 'failed' | 'stuck') => own.reduce((s, c) => s + Number(c[what]), 0);
    const time = (recent: boolean) => {
      const done = past.filter((x) => x.id === p.id && x.recent === recent);
      return done.length < settings.usualFrom ? null : Math.round(median(done.map((x) => clock.minutes(x.came_at, x.left_at)))!);
    };
    const problem = problems.find((x) => x.processId === p.id);
    const [worst] = own.toSorted((a, b) => Number(b.all) - Number(a.all) || a.oldest.getTime() - b.oldest.getTime());
    const step = worst && !problem ? await nameOfStep(db, p.id, p.published, worst.step_id) : '';
    items.push({
      id: p.id, name: p.name, icon: p.icon, kindId: p.kind_id, open: Number(open.find((x) => x.id === p.id)?.n ?? 0), stuck: sum('stuck'), late: sum('late'), failed: sum('failed'), returned: Number(returned.find((x) => x.id === p.id)?.n ?? 0),
      time: { now: time(true), usual: time(false) },
      worst: problem ? { stepId: problem.stepId, step: problem.step, text: problem.text } : worst ? { stepId: worst.step_id, step, text: tr('Больше всего ждут на шаге «{step}»: {n} {n|заявка|заявки|заявок}', { step, n: Number(worst.all) }) } : null,
      own: p.watch, setup: maySet(u, { id: p.id, kindId: p.kind_id }),
    });
  }
  const rank = (p: WatchProcess) => p.stuck + p.late + p.failed;
  return { items: items.sort((a, b) => rank(b) - rank(a) || Number(!!b.worst) - Number(!!a.worst)), day: clock.day, common: settings.rules, floor: settings.floor === null ? clock.day : settings.floor * 60, people: Object.values(peopleOpen(u, sight, settings)).some(Boolean) };
}

export interface StuckQuery {
  process?: string;
  why?: Why;
  team?: string;
  user?: string;
  limit: number;
  offset: number;
}
const f = (x: unknown) => x as Fragment;

/** Застрявшие заявки. Одна строка на место: в параллельных ветках заявка может застрять в двух, и действия у них разные. */
export async function stuckList(db: Db, u: SessionUser, q: StuckQuery): Promise<StuckPage> {
  const seen = seenSql(db, u, await sightOf(db, u));
  const clock = clockOf(await loadWorkdays(db));
  const settings = await loadSettings(db);
  const where = f(db`c.closed_at is null and ${seen} ${q.process ? db`and c.process_id = ${q.process}` : db``} ${q.team ? db`and r.team_id = ${q.team}` : db``}
    ${q.user ? db`and exists (select 1 from request_stays s join tasks t on t.request_id = s.request_id and t.step_id = s.step_id and t.visit = s.visit and t.status = 'open' where s.request_id = c.request_id and s.token = c.token and t.assignee_id = ${q.user})` : db``}`);
  const found = await db<{ kind: Why; n: number }[]>`select c.kind, count(distinct (c.request_id, c.token)) as n from watch_cases c join requests r on r.id = c.request_id where ${where} group by 1`;
  const counts = Object.fromEntries(WHY_IDS.map((k) => [k, Number(found.find((x) => x.kind === k)?.n ?? 0)])) as Record<Why, number>;
  const [{ total }] = await db<{ total: number }[]>`select count(distinct (c.request_id, c.token)) as total from watch_cases c join requests r on r.id = c.request_id where ${where} ${q.why ? db`and c.kind = ${q.why}` : db``}`;
  const rank = db`array_position(${WHY_IDS as string[]}::text[], c.kind)`;
  const rows = await db`select c.request_id, c.token, min(${rank}) as rank, jsonb_agg(jsonb_build_object('kind', c.kind, 'step_id', c.step_id, 'data', c.data) order by ${rank}) as cases,
      r.no, r.title, r.version, r.team_id, r.status, r.process_id, p.kind_id, l.lead_id, s.step_id, s.visit, s.came_at, w.usual
    from watch_cases c join requests r on r.id = c.request_id join processes p on p.id = r.process_id left join teams l on l.id = r.team_id
      left join request_stays s on s.request_id = c.request_id and s.token = c.token left join watch_steps w on w.process_id = s.process_id and w.step_id = s.step_id
    where ${where} group by c.request_id, c.token, r.id, p.id, l.id, s.id, w.process_id, w.step_id ${q.why ? db`having bool_or(c.kind = ${q.why})` : db``} order by rank, s.came_at, r.no limit ${q.limit} offset ${q.offset}`;
  const tasks = await openTasks(db, rows.map((r) => r.request_id));
  const now = new Date();
  const items: StuckItem[] = [];
  for (const r of rows) {
    const here = tasks.filter((t) => t.request_id === r.request_id && t.step_id === r.step_id && t.visit === r.visit);
    const reasons: string[] = [];
    const minutes = clock.minutes(r.came_at, now);
    const due = here.map((t) => t.due_at).filter((x) => x !== null).sort((a, b) => a.getTime() - b.getTime())[0];
    for (const c of r.cases as Pick<CaseRow, 'kind' | 'step_id' | 'data'>[]) {
      const step = here[0]?.title ?? (await nameOfStep(db, r.process_id, r.version, c.step_id));
      reasons.push(whyText({ kind: c.kind, step, data: c.data }, c.kind === 'late' ? (due ? clock.minutes(due, now) : 0) : minutes, r.usual, clock.day));
    }
    const at = { processId: r.process_id as string, kindId: r.kind_id as string, leadId: r.lead_id as string | null, teamId: r.team_id as string | null };
    const inside = here.some((t) => !t.external);
    items.push({
      key: `${r.request_id}:${r.token}`, requestId: r.request_id, no: r.no, title: r.title, processId: r.process_id, teamId: r.team_id, stepId: r.step_id, step: here[0]?.title ?? (await nameOfStep(db, r.process_id, r.version, r.step_id)),
      why: WHY_IDS[r.rank - 1], text: reasons[0], more: reasons.slice(1), since: r.came_at.toISOString(), minutes: Math.round(minutes), usual: r.usual, tasks: here.map((t) => toTask(t, settings)),
      can: { remind: inside && mayAct(u, 'remind', at), pass: inside && mayAct(u, 'pass', at), retry: r.status === 'error' && (r.cases as CaseRow[]).some((c) => c.kind === 'error') && mayAct(u, 'retry', at) },
    });
  }
  return { total: Number(total), items, counts, day: clock.day, remind: settings.remind };
}

interface TaskRow {
  id: string;
  request_id: string;
  step_id: string;
  visit: number;
  title: string;
  assignee_id: string | null;
  external: string | null;
  due_at: Date | null;
  reminded_at: Date | null;
  blocked_pass: boolean;
  draft_at: Date | null;
}
/** Из черновика берётся только время правки. Сам он отдаётся отдельно и лишь там, где администратор это разрешил: см. draft.ts. */
export const draftAt = (db: Db): Fragment => f(db`(select max(d.updated_at) from drafts d where d.task_id = t.id and d.user_id = t.assignee_id and (d.data <> '{}' or d.comment <> ''))`);
const openTasks = (db: Db, requests: string[]) => db<TaskRow[]>`select t.id, t.request_id, t.step_id, t.visit, t.title, t.assignee_id, t.external, t.due_at, t.reminded_at, t.blocked_pass, ${draftAt(db)} as draft_at
  from tasks t where t.request_id = any(${requests}::uuid[]) and t.status = 'open' order by t.created_at, t.id`;
const toTask = (t: TaskRow, s: Settings): WatchTask => ({
  id: t.id, title: t.title, userId: t.assignee_id, external: t.external, dueAt: t.due_at?.toISOString() ?? null, ...draftView(s, t.draft_at), remindedAt: t.reminded_at?.toISOString() ?? null, pass: t.blocked_pass,
});

/** Сколько заявок сейчас открыто: чтобы агент сказал «застряло 3 из 40». */
export async function openCount(db: Db, u: SessionUser, processId?: string): Promise<number> {
  const seen = seenSql(db, u, await sightOf(db, u));
  const [{ n }] = await db<{ n: number }[]>`select count(*) as n from requests r where r.status in ('active', 'error') and ${seen} ${processId ? db`and r.process_id = ${processId}` : db``}`;
  return Number(n);
}
/** У кого сколько застрявших задач, больше всего сверху. */
export async function stuckHolders(db: Db, u: SessionUser, processId?: string): Promise<{ name: string; n: number }[]> {
  const seen = seenSql(db, u, await sightOf(db, u));
  return db<{ name: string; n: number }[]>`select x.name, count(distinct t.id) as n from watch_cases c join requests r on r.id = c.request_id join request_stays s on s.request_id = c.request_id and s.token = c.token
      join tasks t on t.request_id = s.request_id and t.step_id = s.step_id and t.visit = s.visit and t.status = 'open' join users x on x.id = t.assignee_id
    where c.closed_at is null and ${seen} ${processId ? db`and c.process_id = ${processId}` : db``} group by x.id order by 2 desc, 1 limit 20`;
}
