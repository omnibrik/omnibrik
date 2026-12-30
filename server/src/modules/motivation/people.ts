// «Мой рост», команда и все сотрудники: уровни, показатели, комиссии, расстояние до повышения.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { tr } from '@crm/shared/i18n';
import { convertMinor, mainCurrency, toMajor } from '@crm/shared/money';
import { commissionPhrase, isReady, progressText, rateOf, readiness, type CommissionDef, type GradeInfo, type GradeStep, type Growth, type GrowthLine, type LevelReply, type PeopleReply, type PersonRow, type Progress, type RateInfo } from '@crm/shared/motivation';
import type { Executor, ProcessDef } from '@crm/shared/process';
import { can, isAdmin, leadMay, leadsFor, ledFor, processGrant } from '@crm/shared/rights';
import { allSteps } from '@crm/shared/tree';
import { doerStep } from '@crm/shared/values';
import { read } from '../../core/read.ts';
import { companySql, loadUser, me, need, type SessionUser } from '../../core/access.ts';
import { choiceOf } from '../../core/choices.ts';
import { forbidden, missing } from '../../core/errors.ts';
import { hoursSource } from '../../core/ledger.ts';
import { rateNow } from '../../core/rates.ts';
import type { Db, Fragment } from '../../db.ts';
import { instant, loadWorkdays, zoned } from '../engine/time.ts';
import { addMonths, firstDay, lastDay, month } from '../finance/common.ts';
import { salaries } from '../finance/payroll.ts';
import { Counter, loadClosed, type Closed } from './count.ts';
import { closedOf, progressOf, tasksOf } from './facts.ts';
import { toRule, type PromotionRule } from './growth.ts';
import { commissionRows, totalsOf } from './list.ts';
import { loadGrades, loadOptions, namesOf, one } from './rules.ts';

const gradeInfo = (g: any): GradeInfo => ({ id: g.id, name: g.name, color: g.color, about: g.about });

// ——— Уровни и расстояние до следующего ———

interface Standing {
  lineId: string;
  line: string;
  about: string;
  grade: GradeInfo;
  since: Date;
  rule: PromotionRule | null;
  next: GradeInfo | null;
  items: Progress[];
  open: { requestId: string | null; at: Date; toId: string } | null;
  refusal: { reason: string; at: Date; again: Date; toId: string } | null;
}
/** Где стоит каждый из этих людей во всех линейках. Показатели считаются одним запросом на условие, а не на человека. */
async function standings(db: Db, userIds: string[], tz: string): Promise<Map<string, Standing[]>> {
  const rows = await db`select c.user_id, c.since, l.id as line_id, l.name as line, l.about as line_about, g.id, g.name, g.color, g.about from current_grades c join grade_lines l on l.id = c.line_id join grades g on g.id = c.grade_id
    where c.user_id = any(${userIds}::uuid[]) order by l.position, l.created_at`;
  const rules = await db`select r.*, t.id as to_grade, t.name as to_name, t.color as to_color, t.about as to_about from promotion_rules r join grades t on t.id = r.to_id and t.archived_at is null where r.active and r.archived_at is null`;
  const waiting = await db`select user_id, line_id, from_id, to_id, status, reason, request_id, created_at, closed_at, again_at from promotions where user_id = any(${userIds}::uuid[]) and (status = 'open' or (status = 'declined' and again_at > now())) order by created_at`;
  const progress = new Map<string, Map<string, Progress[]>>();
  for (const r of rules) progress.set(r.id, await progressOf(db, rows.filter((x) => x.id === r.from_id).map((x) => ({ userId: x.user_id, since: x.since })), toRule(r), tz));
  const out = new Map(userIds.map((id) => [id, [] as Standing[]]));
  for (const x of rows) {
    const r = rules.find((y) => y.from_id === x.id);
    const own = waiting.filter((p) => p.user_id === x.user_id && p.line_id === x.line_id);
    const open = own.find((p) => p.status === 'open');
    const no = own.findLast((p) => p.status === 'declined' && p.from_id === x.id);
    out.get(x.user_id)!.push({
      lineId: x.line_id, line: x.line, about: x.line_about, grade: gradeInfo(x), since: x.since, rule: r ? toRule(r) : null, next: r ? { id: r.to_grade, name: r.to_name, color: r.to_color, about: r.to_about } : null,
      items: r ? progress.get(r.id)!.get(x.user_id)! : [], open: open ? { requestId: open.request_id, at: open.created_at, toId: open.to_id } : null, refusal: no ? { reason: no.reason, at: no.closed_at, again: no.again_at, toId: no.to_id } : null,
    });
  }
  return out;
}

async function historyOf(db: Db, userId: string): Promise<GradeStep[]> {
  const rows = await db`select x.id, l.name as line, x.since, x.how, x.reason, u.name as by_name, g.id as grade_id, g.name, g.color, g.about from user_grades x join grade_lines l on l.id = x.line_id left join grades g on g.id = x.grade_id left join users u on u.id = x.set_by where x.user_id = ${userId} order by x.since desc, x.id desc limit 100`;
  return rows.map((x) => ({ id: x.id, line: x.line, grade: x.grade_id ? { id: x.grade_id, name: x.name, color: x.color, about: x.about } : null, since: x.since.toISOString(), how: x.how, reason: x.reason, by: x.by_name }));
}

// ——— Ставки человека ———

/** Может ли человек получить комиссию по этому правилу: он запускает такой процесс, выполняет в нём шаг или руководит командой. */
function concerns(def: CommissionDef, p: { id: string; kindId: string; def: ProcessDef }, u: SessionUser): boolean {
  const starts = processGrant(u.access, p.id, p.kindId).start;
  const leader = !!u.access.ledIds?.length;
  if (def.who === 'starter') return starts;
  if (def.who === 'lead') return leader;
  const steps = allSteps(p.def.steps);
  const mine = (who: Executor | null | undefined, seen: string[] = []): boolean => {
    if (who?.kind === 'ref') {
      // «Тот, кто выполнил шаг…»: им может стать любой, кому достаётся тот шаг.
      const from = steps.find((s) => s.id === doerStep(who.ref));
      return (!!from && 'who' in from && !seen.includes(from.id) && mine(from.who, [...seen, from.id])) || mine(who.otherwise, seen);
    }
    return who?.kind === 'role' ? u.roleIds.includes(who.roleId) : who?.kind === 'user' ? who.userId === u.id : who?.kind === 'starter' ? starts : who?.kind === 'lead' ? leader : false;
  };
  return steps.some((s) => 'who' in s && (def.who === 'step' ? def.steps.includes(s.id) : s.kind !== 'approval' && s.kind !== 'notify') && mine(s.who));
}
/** Последние заявки человека: по ним прогноз видит, какая их часть подходит под правило. */
const RECENT = 30;
interface Sample {
  counter: Counter;
  list: Closed[];
  /** На какую сумму они были, в минимальных единицах основной валюты. */
  sum: number;
}
async function recentOf(db: Db, userId: string): Promise<Sample> {
  const ids = (await db<{ id: string }[]>`select r.id from requests r where r.status = 'done' and r.finished_at > now() - interval '90 days'
    and (r.starter_id = ${userId} or exists (select 1 from tasks t where t.request_id = r.id and t.done_by = ${userId} and t.kind = 'task' and t.status = 'done')) order by r.finished_at desc limit ${RECENT}`).map((r) => r.id);
  const [counter, list, [{ sum }]] = await Promise.all([Counter.open(db, true), loadClosed(db, db`r.id = any(${ids}::uuid[])`, RECENT), db<{ sum: string }[]>`select coalesce(sum(main_amount), 0) as sum from request_sums where request_id = any(${ids}::uuid[]) and main`]);
  await counter.prefetch(list);
  return { counter, list, sum: Number(sum) };
}
/** Сколько правило с такой ставкой дало бы человеку: тем же расчётом, что и при начислении. */
async function givesOf(s: Sample, userId: string, def: CommissionDef, rate: number, toMain: number | null): Promise<number | null> {
  const main = mainCurrency();
  if (!s.list.length || (def.how === 'percent' && !s.sum)) return def.how === 'percent' ? rate / 100 : def.how === 'fixed' && toMain !== null ? rate * toMain : null;
  let got = 0;
  for (const r of s.list) {
    const mine = (await s.counter.count({ ...def, rate, rates: {}, lineId: null, from: null, to: null }, r))?.find((x) => x.userId === userId);
    if (mine && !mine.problem && mine.amount > 0) got += (await s.counter.inCurrency(r, mine.amount, mine.currency!, main)) ?? 0;
  }
  return def.how === 'percent' ? got / s.sum : toMajor(got, main) / s.list.length;
}
/** То же, когда по каждой заявке платят только по одному правилу: сумму получает то, которое выбрали бы при начислении. */
async function givesOne(s: Sample, userId: string, list: { id: string; def: CommissionDef; rate: number }[], many: 'best' | 'first'): Promise<Map<string, number>> {
  const main = mainCurrency();
  const got = new Map(list.map((x) => [x.id, 0]));
  for (const r of s.list) {
    let pick: { id: string; worth: number } | null = null;
    for (const { id, def, rate } of list) {
      const mine = (await s.counter.count({ ...def, rate, rates: {}, lineId: null, from: null, to: null }, r))?.find((x) => x.userId === userId);
      if (!mine || mine.problem) continue;
      const worth = mine.amount > 0 ? ((await s.counter.inCurrency(r, mine.amount, mine.currency!, main)) ?? 0) : 0;
      if (!pick || (many === 'best' && worth > pick.worth)) pick = { id, worth };
    }
    if (pick) got.set(pick.id, got.get(pick.id)! + pick.worth);
  }
  return new Map(list.map(({ id, def }) => [id, def.how === 'percent' ? got.get(id)! / s.sum : toMajor(got.get(id)!, main) / s.list.length]));
}
async function ratesOf(db: Db, person: SessionUser, own: Standing[]): Promise<RateInfo[]> {
  const rules = await db<{ id: string; name: string; def: CommissionDef; had: boolean }[]>`select r.id, r.name, v.def, exists (select 1 from commissions c where c.rule_id = r.id and c.user_id = ${person.id}) as had from commission_rules r join commission_rule_versions v on v.rule_id = r.id and v.version = r.version
    where r.active and r.archived_at is null order by r.position, r.created_at`;
  if (!rules.length) return [];
  const [options, grades] = await Promise.all([loadOptions(db, false), loadGrades(db)]);
  const names = namesOf(options, grades);
  const processes = (await db`select p.id, p.kind_id, v.def from processes p join process_versions v on v.process_id = p.id and v.version = p.published where p.archived_at is null`).map((p) => ({ id: p.id as string, kindId: p.kind_id as string, def: p.def as ProcessDef }));
  const main = mainCurrency();
  const { timezone } = await loadWorkdays(db);
  const today = zoned(new Date(), timezone).date;
  const inMain = (currency: string | null): number | null => (!main || !currency ? null : currency === main ? 1 : rateNow(currency, main));
  const mine = rules.filter(({ def, had }) => !(def.to && def.to < today) && (had || processes.some((p) => (def.processes.includes(p.id) || def.kinds.includes(p.kindId)) && concerns(def, p, person))));
  if (!mine.length) return [];
  const sample = await recentOf(db, person.id);
  const out: RateInfo[] = [];
  const steps = new Map(mine.map(({ id, def }) => {
    const at = own.find((s) => s.lineId === def.lineId);
    const line = grades.grades.filter((g) => g.lineId === def.lineId);
    const place = line.findIndex((g) => g.id === at?.grade.id);
    return [id, { at, nextId: at ? (at.next?.id ?? line[place + 1]?.id) : undefined }];
  }));
  const many = await choiceOf(db, 'commissionMany');
  // Комиссия за команду начисляется другому человеку и с этими не спорит.
  const rivals = mine.filter(({ def }) => def.who !== 'lead');
  const one = many !== 'all' && rivals.length > 1 && sample.list.length > 0 && sample.sum > 0 ? many : null;
  const [oneNow, oneNext] = one ? [false, true].map((next) => givesOne(sample, person.id, rivals.map(({ id, def }) => { const x = steps.get(id)!; return { id, def, rate: rateOf(def, (next && x.nextId) || x.at?.grade.id) }; }), one)) : [];
  for (const { id, name, def } of mine) {
    const { at, nextId } = steps.get(id)!;
    const rate = rateOf(def, at?.grade.id);
    const currency = def.currency ?? (def.how === 'percent' ? null : main);
    const limitRate = def.limit === null ? null : inMain(def.limitCurrency ?? main);
    const next = nextId ? rateOf(def, nextId) : null;
    // Комиссия за команду от работы самого руководителя не зависит, по его заявкам её не предсказать.
    const gives = (x: number) => (def.who === 'lead' ? Promise.resolve(null) : givesOf(sample, person.id, def, x, inMain(currency ?? main)));
    const shared = one && def.who !== 'lead';
    const now = shared ? (await oneNow!).get(id)! : await gives(rate);
    out.push({
      ruleId: id, name, who: def.who, how: def.how, currency, rate, next, gives: now, nextGives: shared ? (await oneNext!).get(id)! : next === null || next === rate ? now : await gives(next), sample: sample.list.length, limit: limitRate ? def.limit! * limitRate : null,
      // Ставки других уровней сюда не попадают: человек видит свою и следующую.
      text: commissionPhrase({ ...def, rate, rates: {} }, names, main),
    });
  }
  return out;
}

// ——— Один человек ———

/** full: ставки, часы и то, как посчитано. Без него видны только показатели и суммы комиссий. */
export async function growthOf(db: Db, viewer: SessionUser, userId: string, period: string | undefined, o: { full: boolean; hours: boolean; money: Fragment }): Promise<Growth> {
  const [u] = await db<{ id: string; name: string }[]>`select id, name from users where id = ${userId} and kind = 'person'`;
  if (!u) throw missing(tr('Такого сотрудника нет'));
  const { timezone } = await loadWorkdays(db);
  const today = zoned(new Date(), timezone).date;
  const when = period ?? today.slice(0, 7);
  const main = mainCurrency();
  const list = (await standings(db, [userId], timezone)).get(userId)!;
  const levels = await db`select id, line_id, name, color, about from grades where line_id = any(${list.map((x) => x.lineId)}::uuid[]) and archived_at is null order by position, created_at`;
  const mine = db`c.user_id = ${userId} and date_trunc('month', c.day) = ${firstDay(when)}::date and ${o.money}`;
  const [commissions, sums, history, pace] = await Promise.all([
    commissionRows(db, viewer, mine, { how: o.full, limit: 500 }), totalsOf(db, mine), historyOf(db, userId),
    closedOf(db, [{ userId, from: new Date(Date.now() - 30 * 86_400_000) }], { as: 'any', processes: [], kinds: [], of: [] }),
  ]);
  const person = o.full ? await loadUser(db, userId) : null;
  return {
    user: u, main, month: when, today,
    lines: list.map((x): GrowthLine => ({
      id: x.lineId, name: x.line, about: x.about, grade: x.grade, since: x.since.toISOString(), levels: levels.filter((g) => g.line_id === x.lineId).map(gradeInfo),
      next: x.rule && x.next && { grade: x.next, match: x.rule.match, period: x.rule.period, items: x.items.map((p) => ({ ...p, text: progressText(p, main) })), ready: isReady(x.rule.match, x.items) },
      proposal: x.open && { to: levels.find((g) => g.id === x.open!.toId)?.name ?? '', at: x.open.at.toISOString() },
      refusal: x.refusal && { to: levels.find((g) => g.id === x.refusal!.toId)?.name ?? '', reason: x.refusal.reason, at: x.refusal.at.toISOString(), again: x.refusal.again.toISOString() },
    })),
    rates: o.full ? (person ? await ratesOf(db, person, list) : []) : null,
    pace: { count: pace.get(userId)?.count ?? 0, sum: toMajor(pace.get(userId)?.sum ?? 0, main) },
    commissions, totals: sums.totals, total: sums.unrated ? null : sums.main, hours: o.hours ? await hoursOf(db, userId, when, today) : null, history,
  };
}
/** Заработано по часам с начала месяца. Тот же расчёт, что и в ведомости. */
async function hoursOf(db: Db, userId: string, when: string, today: string): Promise<Growth['hours']> {
  const source = hoursSource();
  const main = mainCurrency();
  const [from, to] = [firstDay(when), lastDay(when) < today ? lastDay(when) : today];
  if (!source || !main || from > to) return null;
  const items = (await salaries(db, when, main, { only: { userId, from, to } })).pay.get(userId)?.hours ?? [];
  if (!items.length) return null;
  const { waiting } = await source(db, userId, from, to);
  const parts = items.map((x) => { const rate = x.currency === main ? 1 : rateNow(x.currency, main); return rate === null ? null : convertMinor(x.amount, x.currency, main, rate); });
  return { hours: items.reduce((s, x) => s + x.hours, 0), waiting, items, main: parts.includes(null) ? null : parts.reduce<number>((s, x) => s + x!, 0) };
}

// ——— Список людей ———

export async function peopleRows(db: Db, where: Fragment, when: string, tz: string, money: Fragment): Promise<PersonRow[]> {
  const users = await db<{ id: string; name: string; team_id: string | null }[]>`select u.id, u.name, u.team_id from users u where u.status = 'active' and u.kind = 'person' and ${where} order by u.name`;
  const ids = users.map((u) => u.id);
  if (!ids.length) return [];
  const [from, until] = [when, addMonths(when, 1)].map((m) => instant(firstDay(m), '00:00', tz));
  const subjects = ids.map((userId) => ({ userId, from }));
  const any = { processes: [], kinds: [] };
  const [stand, closed, tasks, sums] = await Promise.all([
    standings(db, ids, tz), closedOf(db, subjects, { ...any, as: 'doer', of: [] }, until), tasksOf(db, subjects, any, until),
    db`select c.user_id, coalesce(sum(c.main_amount), 0) as main, count(*) filter (where c.main_amount is null and c.amount > 0) as unrated from commissions c where c.user_id = any(${ids}::uuid[]) and date_trunc('month', c.day) = ${firstDay(when)}::date and c.reversed_at is null and ${money} group by 1`,
  ]);
  const paid = new Map(sums.map((s) => [s.user_id, s]));
  return users.map((u): PersonRow => ({
    id: u.id, name: u.name, teamId: u.team_id, closed: closed.get(u.id)?.count ?? 0, late: tasks.get(u.id)?.late ?? null, returned: tasks.get(u.id)?.returned ?? null, commission: Number(paid.get(u.id)?.main ?? 0), unrated: Number(paid.get(u.id)?.unrated ?? 0),
    lines: stand.get(u.id)!.map((x) => ({
      id: x.lineId, name: x.line, grade: x.grade, since: x.since.toISOString(), next: x.next?.name ?? null, items: x.items, match: x.rule?.match ?? 'all', ready: !!x.rule && isReady(x.rule.match, x.items), readiness: x.rule ? readiness(x.rule.match, x.items) : 0,
      request: x.open?.requestId ?? null, refusedUntil: x.refusal?.again.toISOString() ?? null,
    })),
  }));
}

export default async function people(app: FastifyInstance) {
  const { sql } = app;
  const query = z.object({ month: month.optional() });

  app.get('/motivation/me', async (req): Promise<Growth> => {
    const u = me(req);
    return growthOf(sql, u, u.id, read(query, req.query).month, { full: true, hours: true, money: sql`true` });
  });

  /** Команда: руководителю его команды. Все: по праву «Мотивация». */
  app.get('/motivation/people', async (req): Promise<PeopleReply> => {
    const q = read(query.extend({ scope: z.enum(['team', 'all']).default('team') }), req.query);
    const u = q.scope === 'all' ? need(req, 'motivation') : me(req);
    const led = ledFor(u.access, 'growth');
    if (q.scope === 'team' && !led.length) throw forbidden(u.access.ledIds?.length ? tr('Ваша роль не открывает уровни и показатели команды') : tr('Команду видит её руководитель'));
    const { timezone } = await loadWorkdays(sql);
    const when = q.month ?? zoned(new Date(), timezone).date.slice(0, 7);
    const all = q.scope === 'all';
    const people = await peopleRows(sql, all ? sql`true` : sql`u.team_id = any(${led}::uuid[]) and u.id <> ${u.id}`, when, timezone, all ? companySql(sql, u.access, ['motivation'], sql`c.company_id`) : sql`true`);
    return { month: when, main: mainCurrency(), people: all || leadMay(u.access, 'accruals') ? people : people.map((p) => ({ ...p, commission: null, unrated: 0 })) };
  });

  /** Чужой рост: по праву «Мотивация» целиком, руководителю человека то, что даёт его роль. */
  app.get('/motivation/people/:id', async (req): Promise<Growth> => {
    const u = me(req);
    const { id } = read(one, req.params);
    const { month: when } = read(query, req.query);
    if (id === u.id) return growthOf(sql, u, id, when, { full: true, hours: true, money: sql`true` });
    const manages = can(u.access, 'motivation');
    const [person] = await sql<{ team_id: string | null }[]>`select team_id from users where id = ${id}`;
    const leader = leadsFor(u.access, person?.team_id, 'growth');
    // Одинаковый ответ и для чужого, и для несуществующего человека.
    if (!manages && !leader) throw forbidden();
    const [sums, rates, pay] = (['accruals', 'rates', 'pay'] as const).map((r) => leadsFor(u.access, person?.team_id, r));
    const growth = await growthOf(sql, u, id, when, { full: manages || rates, hours: pay, money: sums ? sql`true` : manages ? companySql(sql, u.access, ['motivation'], sql`c.company_id`) : sql`false` });
    return manages || sums ? growth : { ...growth, moneyHidden: true };
  });

  /** Уровень на карточке сотрудника. */
  app.get('/motivation/users/:id/level', async (req): Promise<LevelReply> => {
    const u = me(req);
    const { id } = read(one, req.params);
    const manage = can(u.access, 'motivation');
    const [person] = await sql<{ team_id: string | null }[]>`select team_id from users where id = ${id} and kind = 'person'`;
    if (id !== u.id && !manage && !can(u.access, 'users') && !leadsFor(u.access, person?.team_id, 'growth')) throw forbidden();
    if (!person) {
      // У ИИ-агента уровня нет, но карточка у него есть.
      if (!(await sql`select 1 from users where id = ${id}`).length) throw missing('Такого сотрудника нет');
      return { lines: [], history: [], manage: false };
    }
    const { timezone } = await loadWorkdays(sql);
    const list = (await standings(sql, [id], timezone)).get(id)!;
    return { lines: list.map((x) => ({ id: x.lineId, name: x.line, grade: x.grade, since: x.since.toISOString() })), history: await historyOf(sql, id), manage: manage && (id !== u.id || isAdmin(u.access)) };
  });
}
