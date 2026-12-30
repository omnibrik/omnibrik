// Одобрение времени, исправления и маршруты табеля. В зарплату попадает только то, что лежит в work_approvals.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { live, locale, phrase, tr } from '@crm/shared/i18n';
import { addDays, nextStep, startOf } from '@crm/shared/report';
import { isAdmin, leadMay } from '@crm/shared/rights';
import { clockText, decimalHours, trackedBy, type FixValue, type SheetReply } from '@crm/shared/worktime';
import { loadUser, me, type SessionUser } from '../../core/access.ts';
import { choiceOf, ruleHint } from '../../core/choices.ts';
import { bad, conflict, forbidden, missing } from '../../core/errors.ts';
import { audit, notify } from '../../core/events.ts';
import { read } from '../../core/read.ts';
import type { Db } from '../../db.ts';
import { needFresh } from '../auth/session.ts';
import { atomic } from '../engine/run.ts';
import { dateText, instant, loadWorkdays, zoned } from '../engine/time.ts';
import { day, sendSheets, type Column } from '../finance/common.ts';
import { manages, needTarget, ownHours, sheetOf, workOf } from './sheet.ts';
import { changedTime, holdTime, loadTime, toShift } from './time.ts';

const MINUTE = 60_000;
const uuid = z.guid('Не найдено');
const one = z.object({ id: uuid });
const range = z.object({ from: day, to: day });
const text = z.string().trim().min(1, 'Напишите причину').max(500, 'Не длиннее 500 символов');
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Укажите время');

// ——— Одобрение ———

export interface Approving {
  userId: string;
  day: string;
  /** Сколько минут руководитель видел на экране: другое число он не одобрял. */
  minutes: number;
}
const WHY = live({ today: 'День ещё не закончился', open: 'Смена не закончена', fix: 'Сначала решите исправление', changed: 'Время изменилось, проверьте его ещё раз', none: 'В этот день нечего одобрять' } as const);
export async function approve(tx: Db, u: SessionUser, items: Approving[], now = new Date()): Promise<{ done: number; skipped: { userId: string; day: string; why: string }[] }> {
  const today = zoned(now, (await loadWorkdays(tx)).timezone).date;
  const skipped: { userId: string; day: string; why: string }[] = [];
  let done = 0;
  // Замки берутся по порядку id, чтобы два руководителя не ждали друг друга по кругу.
  for (const [userId, list] of [...Map.groupBy(items, (x) => x.userId)].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const p = await needTarget(tx, u, userId, true);
    await holdTime(tx, userId);
    const rows = await tx`select s.day, s.minutes, s.approved, s.open, exists (select 1 from work_fixes f where f.user_id = s.user_id and f.day = s.day and f.status = 'waiting') as fix from work_sheet s where s.user_id = ${userId} and s.day = any(${list.map((x) => x.day)}::text[]::date[])`;
    const ready: Approving[] = [];
    for (const x of list) {
      const r = rows.find((y) => y.day === x.day);
      if (r?.approved != null) continue;
      const why = !r || !(r.minutes > 0 || r.open || r.fix) ? WHY.none : r.open ? WHY.open : x.day >= today ? WHY.today : r.fix ? WHY.fix : r.minutes !== x.minutes ? WHY.changed : null;
      if (why) skipped.push({ userId, day: x.day, why: tr(why) });
      else ready.push(x);
    }
    if (!ready.length) continue;
    await tx`insert into work_approvals ${tx(ready.map((x) => ({ user_id: userId, day: x.day, minutes: x.minutes, by_id: u.id })))} on conflict do nothing`;
    await audit(tx, { userId: u.id, action: 'approve', entity: 'time', entityId: userId, title: p.name, data: { days: Object.fromEntries(ready.map((x) => [x.day, x.minutes])) } });
    done += ready.length;
    await changedTime(tx, [userId, u.id]);
  }
  return { done, skipped };
}

// ——— Исправления ———

/** Кому решать: ближайший руководитель над человеком, а если его нет, администраторы. */
async function decidersOf(tx: Db, userId: string, teamId: string | null): Promise<string[]> {
  const today = zoned(new Date(), (await loadWorkdays(tx)).timezone).date;
  const chiefs = teamId ? await tx<{ id: string; away: boolean }[]>`with recursive up as (select id, parent_id, lead_id, 0 as n from teams where id = ${teamId} union select t.id, t.parent_id, t.lead_id, up.n + 1 from teams t join up on t.id = up.parent_id where up.n < 20)
    select u.id, coalesce(u.away_from <= ${today}::date and coalesce(u.away_until, 'infinity') >= ${today}::date, false) as away from up join users u on u.id = up.lead_id and u.status = 'active' and u.id <> ${userId} order by up.n` : [];
  // Все руководители в отпуске: просьба дождётся ближайшего, но узнают о ней и администраторы, иначе её неделями никто не увидит.
  const out: string[] = [];
  for (const c of [...chiefs.filter((x) => !x.away), ...chiefs.filter((x) => x.away)]) {
    // Руководителю, чья роль не даёт одобрять часы, просьба не нужна: её решит следующий над ним.
    const chief = await loadUser(tx, c.id);
    if (!chief || !leadMay(chief.access, 'hours')) continue;
    out.push(c.id);
    if (!c.away) return out;
    break;
  }
  const admins = (await tx<{ id: string }[]>`select distinct u.id from users u join user_roles ur on ur.user_id = u.id join roles r on r.id = ur.role_id and r.is_admin where u.status = 'active' and u.kind = 'person'`).map((x) => x.id);
  return [...new Set([...out, ...admins.filter((id) => id !== userId || !out.length)])];
}

const fixBody = z.object({
  userId: uuid.optional(), day, shiftId: uuid.nullish(), from: clock.optional(), to: clock.optional(), rest: z.number().int().min(0, 'Не меньше нуля').max(1440).default(0),
  minutes: z.number().int('Целое число минут').min(0, 'Не меньше нуля').max(1440, 'В сутках 1440 минут').optional(), reason: text,
});
export type FixBody = z.output<typeof fixBody>;

/** Одни и те же часы в двух сменах оплатили бы дважды. */
async function needGap(tx: Db, userId: string, shiftId: string | null, start: Date, end: Date): Promise<void> {
  const [clash] = await tx`select 1 from work_shifts where user_id = ${userId} and id is distinct from ${shiftId} and started_at < ${end} and coalesce(ended_at, 'infinity') > ${start} limit 1`;
  if (clash) throw bad(tr('Это время пересекается с другой сменой'), { from: tr('Проверьте время') });
}
/** Записывает новое время: в смену, если она есть или была, и сразу в одобренное, потому что решение уже принято. */
async function applyFix(tx: Db, f: { user_id: string; day: string; shift_id: string | null; after: FixValue }, by: string, now: Date): Promise<void> {
  const { timezone } = await loadWorkdays(tx);
  if (f.after.from && f.after.to) {
    const start = instant(f.day, f.after.from, timezone);
    const end = instant(f.after.to <= f.after.from ? addDays(f.day, 1) : f.day, f.after.to, timezone);
    // Пока просьба ждала, рядом могла появиться другая смена.
    await needGap(tx, f.user_id, f.shift_id, start, end);
    const values = { started_at: start, ended_at: end, rest: f.after.rest ?? 0, breaks: tx.json([]), forgotten: false };
    if (f.shift_id) await tx`update work_shifts set ${tx(values)} where id = ${f.shift_id}`;
    else await tx`insert into work_shifts ${tx({ ...values, user_id: f.user_id, day: f.day })}`;
  }
  // Сегодняшний день ещё может дополниться новой сменой, его одобрят вместе с остальными.
  if (f.day >= zoned(now, timezone).date) return;
  const [s] = f.after.from ? await tx<{ minutes: number }[]>`select minutes from work_sheet where user_id = ${f.user_id} and day = ${f.day}` : [];
  await tx`insert into work_approvals (user_id, day, minutes, by_id) values (${f.user_id}, ${f.day}, ${s?.minutes ?? f.after.minutes}, ${by}) on conflict (user_id, day) do update set minutes = excluded.minutes, by_id = excluded.by_id, at = now()`;
}

/** Своё время человек только просит исправить, руководитель меняет чужое сразу. Прежнее значение остаётся в исправлении. */
export async function proposeFix(tx: Db, u: SessionUser, b: FixBody, now = new Date()): Promise<{ id: string; waiting: boolean }> {
  const userId = b.userId ?? u.id;
  const mine = userId === u.id;
  const p = await needTarget(tx, u, userId, !mine);
  // По правилу компании руководитель может исправить и своё время сразу.
  const own = mine && !((await ownHours(tx)) && !isAdmin(u.access) && manages(u, p, true));
  await holdTime(tx, userId);
  const { timezone } = await loadWorkdays(tx);
  const today = zoned(now, timezone).date;
  if (b.day > today) throw bad(tr('Этот день ещё не наступил'), { day: tr('Не позже сегодня') });
  // Сколько месяцев открыто, решает компания. За столько же назад смотрит и предупреждение ведомости о новых часах: finance/payroll.ts, lateHours.
  const back = await choiceOf(tx, 'timeBack');
  const oldest = nextStep(startOf(today, 'month'), 'month', -back);
  if (b.day < oldest) throw bad((back === 0 ? tr('Исправить можно время только за этот месяц') : back === 1 ? tr('Исправить можно время за этот и прошлый месяц') : tr('Исправить можно время за этот и {n} {n|прошлый месяц|прошлых месяца|прошлых месяцев}', { n: back })) + ruleHint(u.access, 'timeBack'), { day: tr('Не раньше {date}', { date: dateText(oldest) }) });
  const [s] = await tx`select minutes, approved, by_shift from work_sheet where user_id = ${userId} and day = ${b.day}`;
  const tracked = trackedBy(await loadTime(tx), p.roleIds);
  if (!s && !tracked.activity && !tracked.shifts) throw conflict(tr('Учёт времени за этим человеком не ведётся'));
  const byShift = s ? s.by_shift || (tracked.shifts && !s.minutes) : tracked.shifts;
  const was: number = s?.approved ?? s?.minutes ?? 0;

  let before: FixValue = { minutes: was };
  let after: FixValue;
  if (byShift) {
    if (!b.from || !b.to) throw bad(tr('Укажите начало и конец смены'), { ...(b.from ? {} : { from: tr('Укажите время') }), ...(b.to ? {} : { to: tr('Укажите время') }) });
    const [start, end] = [instant(b.day, b.from, timezone), instant(b.to <= b.from ? addDays(b.day, 1) : b.day, b.to, timezone)];
    if (end > now) throw bad(tr('Смена заканчивается в будущем'), { to: tr('Не позже, чем сейчас') });
    const length = Math.floor((end.getTime() - start.getTime()) / MINUTE);
    if (b.rest >= length) throw bad(tr('Перерыв длиннее самой смены'), { rest: tr('Меньше смены') });
    const [old] = b.shiftId ? await tx`select * from work_shifts where id = ${b.shiftId} and user_id = ${userId} and day = ${b.day}` : [];
    if (b.shiftId && !old) throw missing(tr('Такой смены нет'));
    if (old && !old.ended_at) throw conflict(tr('Смена ещё идёт. Сначала закончите её'));
    await needGap(tx, userId, b.shiftId ?? null, start, end);
    const local = (at: Date) => { const { minutes } = zoned(at, timezone); return clockText(Math.floor(minutes)).padStart(5, '0'); };
    const view = old && toShift(old);
    if (view) before = { minutes: was, from: local(old.started_at), to: local(old.ended_at), rest: old.rest };
    // Остальные смены этого дня остаются как были.
    after = { minutes: Math.max(0, (s?.minutes ?? 0) - (view?.minutes ?? 0)) + length - b.rest, from: b.from, to: b.to, rest: b.rest };
  } else {
    if (b.minutes === undefined) throw bad(tr('Укажите, сколько отработано'), { minutes: tr('Часы и минуты') });
    if (b.day >= today) throw bad(tr('День ещё не закончился: исправьте его завтра'), { day: tr('Раньше сегодняшнего') });
    after = { minutes: b.minutes };
  }
  if (after.minutes === before.minutes && after.from === before.from && after.to === before.to && after.rest === before.rest) throw bad(tr('Время не изменилось'));

  const [open] = await tx`select id from work_fixes where user_id = ${userId} and day = ${b.day} and status = 'waiting' for update`;
  if (open && !own) throw conflict(tr('Сотрудник уже попросил исправить этот день. Сначала решите его просьбу'));
  if (open) await tx`update work_fixes set status = 'cancelled', decided_at = now() where id = ${open.id}`;
  const [f] = await tx`insert into work_fixes ${tx({
    user_id: userId, day: b.day, shift_id: byShift ? (b.shiftId ?? null) : null, before: tx.json(before as never), after: tx.json(after as never), reason: b.reason, author_id: u.id,
    ...(own ? {} : { status: 'approved', decided_by: u.id, decided_at: now }),
  })} returning *`;
  const date = dateText(b.day);
  if (own) await notify(tx, await decidersOf(tx, userId, p.teamId), phrase('{name} просит исправить время за {day}: было {was}, станет {now}', { name: p.name, day: date, was: clockText(was), now: clockText(after.minutes) }), '/me/team', 'time');
  else {
    await applyFix(tx, f as never, u.id, now);
    await notify(tx, [userId], phrase('{name} исправляет ваше время за {day}: было {was}, стало {now}. Причина: {reason}', { name: u.name, day: date, was: clockText(was), now: clockText(after.minutes), reason: b.reason }), `/me/work?day=${b.day}`, 'time');
  }
  await audit(tx, { userId: u.id, action: own ? 'ask_fix' : 'fix', entity: 'time', entityId: userId, title: p.name, data: { day: b.day, before, after, reason: b.reason } });
  await changedTime(tx, 'all');
  return { id: f.id, waiting: own };
}

export type Verdict = 'approve' | 'decline' | 'cancel';
export async function decideFix(tx: Db, u: SessionUser, id: string, act: Verdict, answer: string | null, now = new Date()): Promise<void> {
  const [seen] = await tx`select user_id from work_fixes where id = ${id}`;
  // Чужое исправление неотличимо от несуществующего.
  if (!seen) throw isAdmin(u.access) ? missing(tr('Такой просьбы нет')) : forbidden(tr('Время этого человека вам не открыто'));
  const p = await needTarget(tx, u, seen.user_id, act !== 'cancel');
  if (act === 'cancel' && u.id !== p.id) throw forbidden(tr('Отозвать просьбу может только тот, кто её отправил'));
  await holdTime(tx, p.id);
  const [f] = await tx`select * from work_fixes where id = ${id} for update`;
  if (f.status !== 'waiting') throw conflict(tr('Это исправление уже решено'));
  if (act === 'approve') await applyFix(tx, f as never, u.id, now);
  await tx`update work_fixes set status = ${{ approve: 'approved', decline: 'declined', cancel: 'cancelled' }[act]}, decided_by = ${u.id}, decided_at = ${now}, answer = ${answer} where id = ${id}`;
  if (act !== 'cancel') {
    const day = dateText(f.day);
    await notify(tx, [p.id], act === 'approve' ? phrase('Исправление времени за {day} подтверждено: {now}', { day, now: clockText(f.after.minutes) }) : phrase('Исправление времени за {day} отклонено: {answer}', { day, answer: answer ?? '' }), `/me/work?day=${f.day}`, 'time');
    await audit(tx, { userId: u.id, action: act === 'approve' ? 'approve_fix' : 'decline_fix', entity: 'time', entityId: p.id, title: p.name, data: { day: f.day, before: f.before, after: f.after, ...(answer ? { answer } : {}) } });
  }
  await changedTime(tx, 'all');
}

// ——— Excel ———

function sheets(r: SheetReply, teams: Map<string, string>) {
  const hours = (n: number) => (n ? decimalHours(n) : null);
  const days = Array.from({ length: (Date.parse(r.range.to) - Date.parse(r.range.from)) / 86_400_000 + 1 }, (_, i) => addDays(r.range.from, i));
  const head = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString(locale(), { day: '2-digit', month: '2-digit', weekday: 'short', timeZone: 'UTC' });
  type Person = SheetReply['people'][number];
  const table: Column<Person>[] = [
    { name: tr('Сотрудник'), width: 28, get: (p) => p.name }, { name: tr('Команда'), width: 20, get: (p) => teams.get(p.teamId ?? '') },
    ...days.map((d): Column<Person> => ({ name: head(d), width: 9, get: (p) => hours(p.days.find((x) => x.day === d)?.minutes ?? 0) })),
    { name: tr('Всего часов'), width: 13, get: (p) => decimalHours(p.totals.minutes) }, { name: tr('Одобрено'), width: 13, get: (p) => decimalHours(p.totals.approved) }, { name: tr('Ждёт одобрения'), width: 16, get: (p) => decimalHours(p.totals.waiting) },
    { name: tr('Активно в системе'), width: 18, get: (p) => decimalHours(p.totals.active) }, { name: tr('Вне рабочего времени'), width: 21, get: (p) => decimalHours(p.totals.outside) },
  ];
  const STATE = { approved: tr('Одобрено'), waiting: tr('Ждёт одобрения'), open: tr('Смена не закончена'), today: tr('День не закончен'), empty: '' };
  type Line = { p: Person; d: Person['days'][number] };
  const list: Column<Line>[] = [
    { name: tr('Дата'), width: 12, date: true, get: (x) => x.d.day }, { name: tr('Сотрудник'), width: 28, get: (x) => x.p.name }, { name: tr('Команда'), width: 20, get: (x) => teams.get(x.p.teamId ?? '') },
    { name: tr('Часов'), width: 9, get: (x) => decimalHours(x.d.minutes) }, { name: tr('Состояние'), width: 20, get: (x) => STATE[x.d.state] }, { name: tr('Активно в системе'), width: 18, get: (x) => decimalHours(x.d.active) },
    ...(r.planned ? [{ name: tr('По плану'), width: 12, get: (x: Line) => (x.d.plan ? decimalHours(x.d.plan.minutes) : null) }] : []),
    { name: tr('Пометка'), width: 34, get: (x) => [x.d.forgotten && tr('смену закрыла система'), x.d.fix && tr('ждёт исправления'), x.d.away && tr('отпуск')].filter(Boolean).join(', ') || null },
  ];
  return [{ name: tr('Табель'), columns: table, rows: r.people }, { name: tr('По дням'), columns: list, rows: r.people.flatMap((p) => p.days.map((d) => ({ p, d }))) }];
}

// ——— Маршруты ———

export default async function approvals(app: FastifyInstance) {
  const { sql } = app;
  const who = (req: Parameters<typeof me>[0]) => { const { id } = read(z.object({ id: z.union([z.literal('me'), uuid]) }), req.params); return id === 'me' ? me(req).id : id; };

  app.get('/time/people/:id', async (req) => workOf(sql, me(req), who(req), read(range, req.query)));
  const team = range.extend({ team: uuid.optional() });
  app.get('/time/sheet', async (req) => { const q = read(team, req.query); return sheetOf(sql, me(req), { from: q.from, to: q.to }, q.team); });
  app.get('/time/sheet/export', async (req, reply) => {
    const u = me(req);
    const q = read(team, req.query);
    const r = await sheetOf(sql, u, { from: q.from, to: q.to }, q.team);
    const teams = new Map((await sql<{ id: string; name: string }[]>`select id, name from teams`).map((t) => [t.id, t.name]));
    await audit(sql, { userId: u.id, action: 'export', entity: 'time', title: tr('Табель с {from} по {to}', { from: dateText(q.from), to: dateText(q.to) }), data: { people: r.people.length } });
    return sendSheets(reply, tr('Табель {from} {to}', { from: q.from, to: q.to }), sheets(r, teams));
  });
  app.post('/time/approve', { config: { fresh: true } }, async (req) => {
    const u = me(req);
    const { items } = read(z.object({ items: z.array(z.object({ userId: uuid, day, minutes: z.number().int().min(0).max(1500) })).min(1).max(5000) }), req.body);
    return atomic(sql, (tx) => approve(tx, u, items));
  });

  app.post('/time/fixes', async (req) => {
    const u = me(req);
    const b = read(fixBody, req.body);
    // Чужое время меняется сразу и попадает в зарплату, а своё человек только просит исправить.
    if (b.userId && b.userId !== u.id) needFresh(req);
    return atomic(sql, (tx) => proposeFix(tx, u, b));
  });
  for (const act of ['approve', 'decline', 'cancel'] as const)
    app.post(`/time/fixes/:id/${act}`, { config: { fresh: act === 'approve' } }, async (req) => {
      const u = me(req);
      const { id } = read(one, req.params);
      const answer = act === 'decline' ? read(z.object({ answer: text }), req.body).answer : null;
      await atomic(sql, (tx) => decideFix(tx, u, id, act, answer));
      return { ok: true };
    });
}
