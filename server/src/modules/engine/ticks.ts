// Что происходит само раз в секунду: таймеры, просрочки, возврат строк, замена выбывших исполнителей.
import { phrase, recall, told, tr } from '@crm/shared/i18n';

import { emit, notify } from '../../core/events.ts';
import type { Db, Sql } from '../../db.ts';
import { awayTick } from '../access/away.ts';
import { consentLate } from '../papers/step.ts';
import { noReply, sentLate } from '../talk/step.ts';
import { noAnswer } from './answer.ts';
import { changeLate } from './change.ts';
import { dateTick } from './dates.ts';
import { closeIssued } from './issue.ts';
import { atomic, isBroken, Run } from './run.ts';
import { planMissing, runSchedule } from './start.ts';
import { linkKeeper, rescueTask } from './tasks.ts';
import { loadWorkdays, zoned } from './time.ts';

const BATCH = 200;

/** Каждое дело идёт своей транзакцией: сбой одного не задерживает остальные. */
async function each<T>(what: string, list: T[], work: (x: T) => Promise<void>, onFail?: (x: T) => Promise<unknown>): Promise<void> {
  for (const x of list) {
    try {
      await work(x);
    } catch (e) {
      console.error(`${what}:`, e);
      // Пропала связь с базой: само дело ни при чём, через секунду его попробуют снова.
      if (!isBroken(e)) await onFail?.(x);
    }
  }
}

async function fire(tx: Db, t: { id: number; request_id: string | null; kind: string }): Promise<void> {
  if (t.kind === 'schedule') return runSchedule(tx, t.id);
  if (!t.request_id) return;
  // Сначала замок на заявку, потом отметка таймера: человек и таймер не сдвинут её оба сразу.
  const run = await Run.load(tx, t.request_id);
  const [mine] = await tx`update timers set done_at = now() where id = ${t.id} and done_at is null and fire_at <= now() returning step_id, visit`;
  const token = mine && run.token(mine.step_id, mine.visit);
  if (!token || !run.open || token.wait !== t.kind) return;
  // Совсем короткая пауза не считается остановкой: иначе круг из таких пауз шёл бы вечно.
  if (t.kind !== 'time' || Date.now() - Date.parse(token.since) > 30_000) run.state.autos = 0;
  if (t.kind === 'time') {
    await run.log('wait', tr('Ожидание закончилось'), { stepId: token.step });
    await run.leave(token);
  } else if (t.kind === 'reply') await noReply(run, token);
  else if (t.kind === 'answer') await noAnswer(run, token);
  else if (t.kind === 'sent') await sentLate(run, token);
  else if (t.kind === 'consent') await consentLate(run, token);
  else if (t.kind === 'change') await changeLate(run, token);
  else delete token.wait;
  await run.go();
}

async function remindLate(tx: Db, id: string): Promise<void> {
  const [found] = await tx<{ request_id: string }[]>`select request_id from tasks where id = ${id}`;
  const run = await Run.load(tx, found.request_id);
  const [t] = await tx`update tasks set late_at = now() where id = ${id} and status = 'open' and late_at is null and due_at <= now() returning *`;
  if (!t || !run.open) return;
  const people = await run.people();
  const boss = people.chief(run.teamId);
  if (t.shift) await people.loadShift(tx);
  const pool = !t.assignee_id && t.role_id ? people.holders(t.role_id, t.team_id).filter((p) => !p.away && (!t.shift || people.onShift(p.id))).map((p) => p.id) : [];
  const doers: string[] = t.external ? [(await linkKeeper(run))!] : t.assignee_id ? [t.assignee_id] : pool;
  await run.log('late', tr('«{title}»: срок прошёл', { title: t.title }), { stepId: t.step_id });
  await run.tell(doers, tr('Срок прошёл: «{title}». {request}', { title: t.title, request: run.called }), t.external ? run.link : `/tasks/${t.id}`, 'late');
  if (t.late_mode !== 'remind' && boss && !doers.includes(boss)) {
    await run.tell([boss], tr('Просрочена задача «{title}». Исполнитель: {name}. {request}', { title: t.title, name: t.external ?? people.name(t.assignee_id) ?? phrase('ещё не назначен'), request: run.called }), undefined, 'late');
  }
  if (t.late_mode === 'return' && t.assignee_id) {
    const n = await closeIssued(tx, 'returned', tx`request_id = ${run.id} and user_id = ${t.assignee_id}`);
    if (n) await run.log('return', tr('Выданные строки вернулись в базу, потому что срок прошёл: {n} {n|строка|строки|строк}', { n }), { stepId: t.step_id });
  }
  run.touch(doers);
  await run.save();
}

/** Возвращает строки и пишет об этом в историю каждой заявки. */
async function returnRows(tx: Db, ids: number[], reason: string, tell: boolean): Promise<void> {
  const why = recall(reason);
  const list = await tx<{ id: number; request_id: string; user_id: string | null; no: number; title: string }[]>`
    select i.id, i.request_id, i.user_id, r.no, r.title from issued_rows i join requests r on r.id = i.request_id where i.id = any(${ids}::bigint[]) and i.status = 'active' order by i.id for update of i skip locked`;
  if (!list.length) return;
  await closeIssued(tx, 'returned', tx`id = any(${list.map((x) => x.id)}::bigint[])`);
  for (const group of Map.groupBy(list, (x) => `${x.request_id}:${x.user_id}`).values()) {
    const [x] = group;
    const text = phrase('{why}: {n} {n|строка|строки|строк}', { why, n: group.length });
    await tx`insert into request_log (request_id, kind, text, phrase) values (${x.request_id}, 'return', ${told(text)}, ${tx.json(text as never)})`;
    if (tell && x.user_id) await notify(tx, [x.user_id], phrase('{text}. Заявка № {no} «{title}»', { text, no: x.no, title: x.title }), `/requests/${x.request_id}`, 'rows');
    await emit(tx, 'push', { userIds: 'all', topic: `request:${x.request_id}` });
  }
}

const planned = new WeakMap<Sql, number>();
/** Задачи, которые только что некому было передать. Через минуту система попробует снова, а пока они не занимают место в порции. */
const tried = new Map<string, number>();
export async function engineTick(sql: Sql): Promise<void> {
  const due = await sql<{ id: number; request_id: string | null; kind: string }[]>`select id, request_id, kind from timers where done_at is null and fire_at <= now() and kind not in ('http', 'code', 'tool', 'ai', 'module') order by fire_at, id limit ${BATCH}`;
  await each(tr('Таймер'), [...due], (t) => atomic(sql, (tx) => fire(tx, t)), (t) => sql`update timers set fire_at = now() + interval '1 minute' where id = ${t.id} and done_at is null`);

  const late = await sql<{ id: string }[]>`select t.id from tasks t where t.status = 'open' and t.late_at is null and t.due_at <= now() order by t.due_at limit ${BATCH}`;
  await each(tr('Просрочка'), [...late], (t) => atomic(sql, (tx) => remindLate(tx, t.id)), (t) => sql`update tasks set late_at = now() where id = ${t.id}`);

  const back = await sql<{ id: number }[]>`select id from issued_rows where status = 'active' and return_at <= now() order by return_at limit ${BATCH}`;
  if (back.length) await each(tr('Возврат строк'), [back.map((x) => x.id)], (ids) => atomic(sql, (tx) => returnRows(tx, ids, tr('Строки вернулись в базу, потому что вышло время'), true)));

  // Уволенный, заблокированный или отпускник не должен держать задачу, а пустая роль общую очередь.
  const today = zoned(new Date(), (await loadWorkdays(sql)).timezone).date;
  for (const [id, at] of tried) if (at < Date.now() - 60_000) tried.delete(id);
  const lost = await sql<{ id: string }[]>`with recursive inside as (select id as top, id from teams union select i.top, t.id from teams t join inside i on t.parent_id = i.id)
    select t.id from tasks t join requests r on r.id = t.request_id and r.status in ('active', 'error') left join users u on u.id = t.assignee_id
    where t.status = 'open' and t.external is null and t.id <> all(${[...tried.keys()]}::uuid[]) and (
      (t.assignee_id is not null and (u.status <> 'active' or (u.away_from <= ${today} and coalesce(u.away_until, 'infinity') >= ${today})))
      or (t.assignee_id is null and not exists (select 1 from user_roles ur join users x on x.id = ur.user_id where ur.role_id = t.role_id and x.status = 'active' and (t.team_id is null or x.team_id in (select id from inside where top = t.team_id))
        and not coalesce(x.away_from <= ${today} and coalesce(x.away_until, 'infinity') >= ${today}, false))))
    order by t.created_at limit ${BATCH}`;
  // Отложить можно только то, что передать правда некому. Оборвалась связь или нового исполнителя тут же уволили: ждать минуту незачем, иначе задача висит на том, кого нет.
  const later = (t: { id: string }) => void tried.set(t.id, Date.now());
  await each(tr('Замена исполнителя'), [...lost], async (t) => { if (!(await atomic(sql, (tx) => rescueTask(tx, t.id)))) later(t); }, async (t) => later(t));

  // Строки выбывшего сотрудника возвращаются, если в заявке нет задачи, вместе с которой они перейдут к новому.
  const orphans = await sql<{ id: number }[]>`select i.id from issued_rows i join users u on u.id = i.user_id where i.status = 'active' and u.status <> 'active'
    and not exists (select 1 from tasks t where t.request_id = i.request_id and t.status = 'open' and t.external is null and (t.assignee_id = i.user_id or t.assignee_id is null)) limit ${BATCH}`;
  if (orphans.length) await each(tr('Строки выбывших'), [orphans.map((x) => x.id)], (ids) => atomic(sql, (tx) => returnRows(tx, ids, tr('Строки вернулись в базу, потому что сотрудник больше не работает'), false)));

  if ((planned.get(sql) ?? 0) < Date.now() - 30_000) {
    planned.set(sql, Date.now());
    await awayTick(sql);
    await planMissing(sql);
    // Дат больше, чем поместилось в одну порцию: продолжаем в следующую секунду, не дожидаясь полуминуты.
    if (await dateTick(sql)) planned.set(sql, 0);
  }
}
