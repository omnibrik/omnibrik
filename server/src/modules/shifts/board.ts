// Доска графика: одна и та же для руководителя и для сотрудника, но черновик, предупреждения и нехватку людей видит только тот, кто его ведёт.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { tr } from '@crm/shared/i18n';
import { addDays, daysBetween } from '@crm/shared/report';
import { can, leadsFor, reachOf } from '@crm/shared/rights';
import { gapsOf, problemsOf, weekdayOf, type NowSight, type OnShiftNow, type PlacedNeed, type ShiftBoard, type ShiftNeed } from '@crm/shared/shifts';
import { me, type SessionUser } from '../../core/access.ts';
import { byAlphabet } from '../../core/lang.ts';
import { bad } from '../../core/errors.ts';
import { read } from '../../core/read.ts';
import type { Db } from '../../db.ts';
import { sees } from '../cabinet/sheet.ts';
import { instant, loadWorkdays, nextDate, zoned, type Workdays } from '../engine/time.ts';
import { day } from '../finance/common.ts';
import { loadRules, onShift } from './duty.ts';
import { copyBody, copyWeek, dropDrafts, editBody, editShifts, mine, pending, undoEdit } from './edit.ts';
import { clockAt, factsFor } from './facts.ts';
import { publish, publishBody } from './publish.ts';
import { askBody, askShift, asksOf, decideAsk, myShifts, takeShift, wish, wishBody } from './self.ts';
import { loadSetup, peopleOf, placedOf, planned, planner, plansTeam, teamTree, workersOf } from './store.ts';

/** Месяц вместе с соседними неделями помещается, а больше на экране не читают. */
const MOST = 62;
const uuid = z.guid('Не найдено');
const span = z.object({ from: day, to: day });
const query = span.extend({ team: uuid.optional() });
function fits(b: { from: string; to: string }): void {
  if (b.from > b.to) throw bad(tr('Начало периода позже конца'), { from: tr('Раньше конца') });
  if (daysBetween(b.from, b.to) > MOST) throw bad(tr('Слишком длинный период: не больше {n} {n|дня|дней|дней}', { n: MOST }));
}

function needsOn(needs: ShiftNeed[], from: string, to: string, w: Workdays): PlacedNeed[] {
  const out: PlacedNeed[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) for (const need of needs) {
    if (!need.days.includes(weekdayOf(d))) continue;
    out.push({ need, day: d, start: instant(d, need.from, w.timezone).getTime(), end: instant(need.to <= need.from ? nextDate(d) : d, need.to, w.timezone).getTime() });
  }
  return out;
}

export async function boardOf(db: Db, u: SessionUser, range: { from: string; to: string }, teamId: string | null, now = new Date()): Promise<ShiftBoard> {
  fits(range);
  const w = await loadWorkdays(db);
  const [setup, manage] = [await loadSetup(db), planner(u)];
  // Соседние дни нужны, чтобы увидеть короткий отдых и ночную смену на краю периода.
  const wide = { from: addDays(range.from, -2), to: addDays(range.to, 2) };
  const people = await peopleOf(db, u, wide, null);
  const byId = new Map(people.map((p) => [p.id, p]));
  const own = mine(u, byId);
  const tree = teamId ? await teamTree(db, teamId) : null;
  const lead = teamId ? (await db<{ lead_id: string | null }[]>`select lead_id from teams where id = ${teamId}`)[0]?.lead_id : null;
  const shown = people.filter((p) => !tree || p.id === lead || tree.has(p.teamId ?? ''));
  const ids = new Set(shown.map((p) => p.id));
  const reach = reachOf(u.access);
  const all = (await planned(db, w.timezone, wide.from, wide.to, manage ? own : () => false)).filter((s) => (s.userId ? byId.has(s.userId) : plansTeam(u, s.teamId) || !s.teamId || reach.includes(s.teamId) || setup.rules.see === 'all'));
  const inside = (s: { day: string }) => s.day >= range.from && s.day <= range.to;
  const shifts = all.filter((s) => inside(s) && (s.userId ? ids.has(s.userId) : !tree || tree.has(s.teamId ?? ''))).map((s) => (own(s) || s.userId === u.id || !s.userId ? s : { ...s, note: '' }));
  const live = all.filter((s) => s.draft !== 'gone');
  const workers = await workersOf(db, people);
  // Нехватку честно считает только тот, кому видны все люди, которых она касается.
  const needs = setup.needs.filter((n) => plansTeam(u, n.teamId));
  const placed = live.map(placedOf);
  const gaps = needs.length ? gapsOf(placed, workers, needsOn(needs.filter((n) => !tree || !n.teamId || tree.has(n.teamId)), range.from, range.to, w)) : [];
  const off: string[] = [];
  for (let d = range.from; d <= range.to; d = addDays(d, 1)) if (!w.days.includes(weekdayOf(d)) || w.holidays.includes(d)) off.push(d);
  return {
    range: { from: range.from, to: range.to }, today: zoned(now, w.timezone).date, now: now.toISOString(), timezone: w.timezone, off, people: shown.filter((p) => p.active || shifts.some((s) => s.userId === p.id)), shifts, kinds: setup.kinds, needs, rules: setup.rules,
    problems: manage ? problemsOf(placed.filter((s) => s.userId && ids.has(s.userId) && byId.get(s.userId)!.manage), workers, setup.rules).filter(inside) : [],
    gaps: gaps.map((g) => ({ needId: g.needId, day: g.day, from: clockAt(g.start, w.timezone), to: clockAt(g.end, w.timezone), have: g.have })),
    facts: await factsFor(db, u, shown, range, setup.rules, now), drafts: manage ? (await pending(db, u, range, teamId)).length : 0, manage, asks: manage ? await asksOf(db, u, true, now) : [],
  };
}

/** Кому видно, что этот человек на смене. */
export const seesNow = (u: SessionUser, p: { id: string; teamId: string | null }, now: NowSight): boolean =>
  now === 'all' || u.id === p.id || can(u.access, 'schedule') || leadsFor(u.access, p.teamId, 'schedule') || (now === 'team' && !!p.teamId && reachOf(u.access).includes(p.teamId));
export async function onShiftNow(db: Db, u: SessionUser, now = new Date()): Promise<OnShiftNow> {
  const { timezone } = await loadWorkdays(db);
  const { now: sight } = await loadRules(db);
  const { on } = await onShift(db, now);
  const list = await db<{ id: string; name: string; photo_id: string | null; team_id: string | null }[]>`select id, name, photo_id, team_id from users where id = any(${[...on.keys()]}::uuid[]) and kind = 'person' order by name ${byAlphabet(db)}`;
  return {
    timezone,
    people: list.filter((p) => seesNow(u, { id: p.id, teamId: p.team_id }, sight)).map((p) => {
      const o = on.get(p.id)!;
      // Во сколько человек пришёл и что он на перерыве, это уже учёт времени.
      const time = sees(u, { id: p.id, name: p.name, teamId: p.team_id });
      return { id: p.id, name: p.name, photo: p.photo_id, teamId: p.team_id, roleIds: o.roleIds, since: time ? o.since.toISOString() : null, until: o.until?.toISOString() ?? null, resting: time && o.resting };
    }),
  };
}

export default async function board(app: FastifyInstance) {
  const { sql } = app;
  app.get('/shifts', async (req): Promise<ShiftBoard> => {
    const q = read(query, req.query);
    return boardOf(sql, me(req), q, q.team ?? null);
  });
  app.get('/shifts/now', async (req) => onShiftNow(sql, me(req)));
  app.get('/shifts/mine', async (req) => {
    const q = read(span, req.query);
    fits(q);
    return myShifts(sql, me(req), q);
  });

  app.post('/shifts/edit', async (req) => {
    const u = me(req);
    const b = read(editBody, req.body);
    return sql.begin((tx) => editShifts(tx, u, b));
  });
  app.post('/shifts/edits/:id/undo', async (req) => {
    const u = me(req);
    return sql.begin((tx) => undoEdit(tx, u, read(uuid, (req.params as { id: string }).id)));
  });
  app.post('/shifts/copy', async (req) => {
    const u = me(req);
    const b = read(copyBody, req.body);
    return sql.begin((tx) => copyWeek(tx, u, b));
  });
  app.post('/shifts/publish', async (req) => {
    const u = me(req);
    const b = read(publishBody, req.body);
    fits(b);
    return sql.begin((tx) => publish(tx, u, b));
  });
  app.post('/shifts/discard', async (req) => {
    const u = me(req);
    const b = read(publishBody, req.body);
    fits(b);
    return sql.begin((tx) => dropDrafts(tx, u, b, b.teamId ?? null));
  });

  app.post('/shifts/wishes', async (req) => {
    const u = me(req);
    const b = read(wishBody, req.body);
    await sql.begin((tx) => wish(tx, u, b));
    return { ok: true };
  });
  app.post('/shifts/:id/take', async (req) => {
    const u = me(req);
    return sql.begin((tx) => takeShift(tx, u, read(uuid, (req.params as { id: string }).id)));
  });
  app.post('/shifts/:id/ask', async (req) => {
    const u = me(req);
    const b = read(askBody, req.body);
    return sql.begin((tx) => askShift(tx, u, read(uuid, (req.params as { id: string }).id), b));
  });
  for (const act of ['agree', 'approve', 'decline', 'cancel'] as const) {
    app.post(`/shifts/asks/:id/${act}`, async (req) => {
      const u = me(req);
      const { answer } = read(z.object({ answer: z.string().trim().max(300, 'Не длиннее 300 символов').default('') }), req.body);
      await sql.begin((tx) => decideAsk(tx, u, read(uuid, (req.params as { id: string }).id), act, answer));
      return { ok: true };
    });
  }
}
