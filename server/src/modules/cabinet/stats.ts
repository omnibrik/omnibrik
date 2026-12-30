// Статистика человека и команды. Определения показателей чужие и намеренно: задачи считает движок отчётов, заявки, просрочки и возвраты «Мотивация».
// Поэтому число здесь всегда то же, что в отчёте «Работа сотрудников» и в разделе «Мотивация».
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { tr } from '@crm/shared/i18n';
import { addDays, emptyReport, PERIODS, previousRange, rangeOf, type PeriodKind, type Range, type ReportConfig } from '@crm/shared/report';
import { calc, count, is, only } from '@crm/shared/report-samples';
import { STAT_IDS, TEAM_FROM, type StatId, type StatsReply, type StatValues, type TeamStats } from '@crm/shared/worktime';
import { me, type SessionUser } from '../../core/access.ts';
import { bad } from '../../core/errors.ts';
import { byAlphabet } from '../../core/lang.ts';
import { read } from '../../core/read.ts';
import type { Db } from '../../db.ts';
import { instant, loadWorkdays, zoned } from '../engine/time.ts';
import { day } from '../finance/common.ts';
import { closedOf, tasksOf } from '../motivation/facts.ts';
import { reading, runReport } from '../views/run.ts';
import { inTeam, needRange, needTarget, reachSql } from './sheet.ts';
import { loadTime } from './time.ts';

/** Числа о человеке не зависят от того, кто смотрит. Кому их показать, решено до расчёта, поэтому сам отчёт считается без ограничений. */
const SYSTEM = { id: '00000000-0000-0000-0000-000000000000', login: '', name: '', teamId: null, roleIds: [], mustChangePassword: false, lang: null, access: { userId: '', teamId: null, roles: [{ roleId: '', admin: true, caps: [], bases: {}, kinds: {}, processes: {}, sections: {}, reports: {} }] } } satisfies SessionUser;

const none = (): StatValues => Object.fromEntries(STAT_IDS.map((id) => [id, null])) as StatValues;
/** Показатели каждого из этих людей за дни с from по to включительно. */
export async function statsOf(db: Db, userIds: string[], range: Range): Promise<Map<string, StatValues>> {
  const out = new Map(userIds.map((id) => [id, none()]));
  if (!userIds.length) return out;
  const { timezone } = await loadWorkdays(db);
  const [from, until] = [instant(range.from, '00:00', timezone), instant(addDays(range.to, 1), '00:00', timezone)];
  const everything = { processes: [], kinds: [] };
  const subjects = userIds.map((userId) => ({ userId, from }));
  const config: ReportConfig = {
    ...emptyReport('tasks'), period: { field: 'done', kind: 'custom', ...range }, groups: [{ field: 'doer' }], limit: userIds.length + 1,
    filter: only(is('doer', 'in', userIds), is('status', 'in', ['done', 'rejected'])), measures: [count('n', 'n'), calc('hours', 'hours', 'avg', 'hours')],
  };
  const [tasks, closed, shares, time] = [
    await runReport(db, SYSTEM, config), await closedOf(db, subjects, { ...everything, as: 'doer', of: [] }, until), await tasksOf(db, subjects, everything, until),
    await db`select user_id, sum(coalesce(approved, minutes)) as minutes, sum(active) as active from work_sheet where user_id = any(${userIds}::uuid[]) and day between ${range.from}::date and ${range.to}::date group by 1`,
  ];
  for (const [id, v] of out) {
    const own = tasks.rows.find((r) => r.key === id);
    const t = time.find((x) => x.user_id === id);
    Object.assign(v, {
      minutes: Number(t?.minutes ?? 0), active: Number(t?.active ?? 0), tasks: own?.cells[0][0]?.v ?? 0, hours: own?.cells[1][0]?.v ?? null, requests: closed.get(id)?.count ?? 0,
      late: shares.get(id)?.late ?? null, returned: shares.get(id)?.returned ?? null,
    } satisfies StatValues);
  }
  return out;
}
/** Среднее по людям. Тот, у кого показателя нет, в нём не участвует. */
function average(list: StatValues[]): StatValues {
  const of = (id: StatId) => { const known = list.map((x) => x[id]).filter((x) => x !== null); return known.length ? known.reduce((a, b) => a + b, 0) / known.length : null; };
  return Object.fromEntries(STAT_IDS.map((id) => [id, of(id)])) as StatValues;
}

const query = z.object({ kind: z.enum(Object.keys(PERIODS) as [PeriodKind, ...PeriodKind[]]).default('month'), from: day.optional(), to: day.optional() });
async function periods(db: Db, q: z.output<typeof query>): Promise<{ range: Range; prevRange: Range }> {
  const today = zoned(new Date(), (await loadWorkdays(db)).timezone).date;
  const range = rangeOf(q, today);
  if (!range) throw bad(tr('Выберите период'));
  return { range: needRange(range, 366), prevRange: previousRange(q, range, 'prev', today) };
}
const isTimed = async (db: Db) => { const s = await loadTime(db); return s.activity || s.shifts; };

export default async function stats(app: FastifyInstance) {
  const { sql } = app;

  app.get('/time/people/:id/stats', async (req): Promise<StatsReply> => {
    const u = me(req);
    const { id: asked } = read(z.object({ id: z.union([z.literal('me'), z.guid('Не найдено')]) }), req.params);
    const id = asked === 'me' ? u.id : asked;
    const p = await needTarget(sql, u, id);
    const { range, prevRange } = await periods(sql, read(query, req.query));
    return reading(sql, async (tx) => {
      const mates = p.teamId ? (await tx<{ id: string }[]>`select id from users where team_id = ${p.teamId} and status = 'active' and kind = 'person'`).map((x) => x.id) : [];
      // Среднее из двух-трёх человек выдало бы чужие цифры, поэтому такую команду не показываем.
      const fits = mates.includes(id) && mates.length >= TEAM_FROM;
      const now = await statsOf(tx, fits ? mates : [id], range);
      return { range, prevRange, now: now.get(id)!, prev: (await statsOf(tx, [id], prevRange)).get(id)!, team: fits ? average([...now.values()]) : null, timed: await isTimed(tx) };
    });
  });

  app.get('/time/stats', async (req): Promise<TeamStats> => {
    const u = me(req);
    const q = read(query.extend({ team: z.guid('Не найдено').optional() }), req.query);
    const { range, prevRange } = await periods(sql, q);
    const reach = { where: reachSql(sql, u) };
    return reading(sql, async (tx) => {
      const people = await tx<{ id: string; name: string; team_id: string | null }[]>`select u.id, u.name, u.team_id from users u where u.status = 'active' and u.kind = 'person' and ${reach.where} and ${inTeam(tx, q.team)} order by u.name ${byAlphabet(tx)}`;
      const ids = people.map((p) => p.id);
      const [now, prev] = [await statsOf(tx, ids, range), await statsOf(tx, ids, prevRange)];
      return { range, prevRange, timed: await isTimed(tx), people: people.map((p) => ({ id: p.id, name: p.name, teamId: p.team_id, now: now.get(p.id)!, prev: prev.get(p.id)! })) };
    });
  });
}
