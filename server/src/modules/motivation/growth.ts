// Повышения: кто выполнил условия, запуск процесса с предложением, решение и ежедневная проверка.
import { mark, phrase, tr } from '@crm/shared/i18n';
import type { RowData } from '@crm/shared/fields';
import { mainCurrency } from '@crm/shared/money';
import { isReady, METRICS, progressText, type GrowthPeriod, type Progress, type PromotionItem } from '@crm/shared/motivation';

import { isAdmin } from '@crm/shared/rights';
import { registerAction } from '../../core/actions.ts';
import { loadUser } from '../../core/access.ts';
import { choiceOf } from '../../core/choices.ts';
import { forbidden, missing } from '../../core/errors.ts';
import { emit, notify } from '../../core/events.ts';
import type { Db, Sql } from '../../db.ts';
import { lastDecision } from '../engine/decided.ts';
import { published, type Published } from '../engine/defs.ts';
import { editorsOf } from '../engine/people.ts';
import { atomic, isBroken, savepoint, type Run } from '../engine/run.ts';
import { startRequest } from '../engine/start.ts';
import { dateText, loadWorkdays, zoned } from '../engine/time.ts';
import { progressOf } from './facts.ts';
import { holdPerson, setGrade } from './grades.ts';
import { countRequest } from './pay.ts';
import { changed, promotionFields } from './rules.ts';

export interface PromotionRule {
  id: string;
  name: string;
  fromId: string;
  toId: string;
  match: 'all' | 'any';
  period: GrowthPeriod;
  items: PromotionItem[];
  processId: string | null;
  waitDays: number;
}
export const toRule = (r: any): PromotionRule => ({ id: r.id, name: r.name, fromId: r.from_id, toId: r.to_id, match: r.match, period: r.period, items: r.items, processId: r.process_id, waitDays: r.wait_days });

const factsText = (items: Progress[]): string => items.map((p) => tr('{name}: {text}', { name: tr(METRICS[p.metric].name), text: progressText(p, mainCurrency()) })).join('\n');

/** Команда, чей руководитель будет решать. Руководителя повышает не он сам, а тот, кто над ним. */
async function deciderTeam(tx: Db, userId: string, teamId: string | null): Promise<string | null> {
  const teams = new Map((await tx<{ id: string; lead_id: string | null; parent_id: string | null }[]>`select id, lead_id, parent_id from teams`).map((t) => [t.id, t]));
  const seen = new Set<string>();
  let self = false;
  for (let t = teamId ? teams.get(teamId) : undefined; t && !seen.has(t.id); t = t.parent_id ? teams.get(t.parent_id) : undefined) {
    seen.add(t.id);
    if (t.lead_id === userId) self = true;
    else if (t.lead_id) return self ? t.id : teamId;
  }
  return self ? null : teamId;
}

// ——— Предложение ———

async function propose(tx: Db, rule: PromotionRule, o: { userId: string; lineId: string; items: Progress[] }, p: Published): Promise<void> {
  const f = promotionFields(p.def)!;
  // Предложение уже завели руками.
  const [same] = await tx`select 1 from requests where process_id = ${p.id} and status in ('active', 'error') and data ->> ${f.user} = ${o.userId} limit 1`;
  if (same) return;
  const [person] = await tx<{ team_id: string | null }[]>`select team_id from users where id = ${o.userId}`;
  const [row] = await tx<{ id: string }[]>`insert into promotions ${tx({ user_id: o.userId, line_id: o.lineId, rule_id: rule.id, from_id: rule.fromId, to_id: rule.toId, facts: tx.json(o.items as never) })} on conflict do nothing returning id`;
  if (!row) return;
  const data: RowData = { [f.user]: o.userId, [f.to]: rule.toId, ...(f.from ? { [f.from]: rule.fromId } : {}), ...(f.facts ? { [f.facts]: factsText(o.items) } : {}) };
  let run: Run;
  try {
    const teamId = await deciderTeam(tx, o.userId, person.team_id);
    run = await savepoint(tx, (sp) => startRequest(sp, p, { data, strict: false, starterId: null, teamId, how: tr('Сотрудник выполнил условия следующего уровня') }));
  } catch (e) {
    if (isBroken(e)) throw e;
    await tx`update promotions set status = 'failed', reason = ${(e as Error).message.slice(0, 1000)}, closed_at = now(), again_at = now() + interval '1 day' where id = ${row.id}`;
    await notify(tx, await editorsOf(tx, p), phrase('Повышение не предложено, процесс «{name}» не запустился: {reason}', { name: p.name, reason: (e as Error).message }), `/processes/${p.id}`, 'error');
    return;
  }
  await tx`update promotions set request_id = ${run.id} where id = ${row.id}`;
  const [to] = await tx<{ name: string }[]>`select name from grades where id = ${rule.toId}`;
  await notify(tx, [o.userId], phrase('Вы выполнили условия уровня «{grade}». Предложение ушло на решение', { grade: to.name }), '/motivation', 'growth');
  await changed(tx);
}

/** Проверяет одного человека во всех его линейках. */
export async function checkPerson(tx: Db, userId: string): Promise<void> {
  await holdPerson(tx, userId);
  const list = await tx`select g.line_id, g.since, pr.* from current_grades g join promotion_rules pr on pr.from_id = g.grade_id and pr.active and pr.archived_at is null
    join grades t on t.id = pr.to_id and t.archived_at is null join users u on u.id = g.user_id and u.status = 'active' where g.user_id = ${userId}
      and not exists (select 1 from promotions x where x.user_id = g.user_id and x.line_id = g.line_id and (x.status = 'open' or (x.from_id = g.grade_id and x.again_at > now()))) order by g.line_id`;
  if (!list.length) return;
  const { timezone } = await loadWorkdays(tx);
  for (const x of list) {
    const rule = toRule(x);
    const items = (await progressOf(tx, [{ userId, since: x.since }], rule, timezone)).get(userId)!;
    if (!isReady(rule.match, items) || !rule.processId) continue;
    const p = await published(tx, rule.processId, true);
    if (p && promotionFields(p.def)) await propose(tx, rule, { userId, lineId: x.line_id, items }, p);
  }
}

/** Заявка на повышение закрыта. Одобренную уже отметило действие grade.set, остальные означают отказ. */
async function settlePromotion(tx: Db, e: { requestId: string; status: string }): Promise<void> {
  const [p] = await tx`select p.*, g.name as grade, r.result, pr.wait_days from promotions p join grades g on g.id = p.to_id join requests r on r.id = p.request_id join promotion_rules pr on pr.id = p.rule_id
    where p.request_id = ${e.requestId} and p.status = 'open' for update of p`;
  if (!p) return;
  const [no] = await tx<{ comment: string | null; done_by: string | null }[]>`select comment, done_by from tasks where request_id = ${e.requestId} and status = 'rejected' order by done_at desc, id desc limit 1`;
  const reason = no?.comment || (e.status === 'done' ? tr('Процесс закончился без нового уровня') : e.status === 'cancelled' ? tr('Заявку отменили') : (p.result ?? ''));
  const [{ again }] = await tx<{ again: Date }[]>`update promotions set status = 'declined', reason = ${reason}, decided_by = ${no?.done_by ?? null}, closed_at = now(), again_at = now() + make_interval(days => ${p.wait_days}) where id = ${p.id} returning again_at as again`;
  const { timezone } = await loadWorkdays(tx);
  const day = dateText(zoned(again, timezone).date);
  await notify(tx, [p.user_id], phrase('Уровень «{grade}» пока не одобрен: {reason}. Снова предложим не раньше {day}', { grade: p.grade, reason, day }), '/motivation', 'growth');
  await changed(tx);
}

/** Событие движка: заявка закрыта. */
export async function requestFinished(tx: Db, e: { requestId: string; status: string }): Promise<void> {
  await settlePromotion(tx, e);
  if (e.status !== 'done') return;
  for (const userId of await countRequest(tx, e.requestId)) await emit(tx, 'growth_check', { userId });
}

// ——— По времени ———

/** Дни на уровне и скользящие периоды меняются сами, поэтому раз в день проверяются все. true: сегодня это сделали мы. */
export async function checkEveryone(sql: Sql): Promise<boolean> {
  return (await sql.begin(async (tx) => {
    const { timezone } = await loadWorkdays(tx);
    const today = zoned(new Date(), timezone).date;
    const [mine] = await tx`insert into growth_days (day) values (${today}) on conflict do nothing returning 1`;
    if (!mine) return false;
    await tx`delete from growth_days where day < ${today}::date - 30`;
    for (const { user_id } of await tx<{ user_id: string }[]>`select distinct g.user_id from current_grades g join promotion_rules pr on pr.from_id = g.grade_id and pr.active and pr.archived_at is null join users u on u.id = g.user_id and u.status = 'active'`)
      await emit(tx, 'growth_check', { userId: user_id });
    return true;
  })) as boolean;
}
/** Заявки, закрытые до появления раздела, и те, чьё событие потерялось. true: их ещё много. */
export async function countOld(sql: Sql, skip = new Set<string>(), size = 50): Promise<boolean> {
  const list = await sql<{ id: string }[]>`select r.id from requests r where r.status = 'done' and r.finished_at < now() - interval '10 minutes' and not exists (select 1 from counted_requests c where c.request_id = r.id) and r.id <> all(${[...skip]}::uuid[]) order by r.finished_at desc limit ${size}`;
  for (const { id } of list) {
    try {
      await atomic(sql, (tx) => countRequest(tx, id));
    } catch (e) {
      skip.add(id);
      console.error(tr('Комиссии заявки {id}:', { id }), e);
    }
  }
  return list.length === size;
}
const plans = new WeakMap<Sql, { check: number; old: number; skip: Set<string> }>();
export async function growthTick(sql: Sql): Promise<void> {
  let plan = plans.get(sql);
  if (!plan) plans.set(sql, (plan = { check: 0, old: 0, skip: new Set() }));
  const now = Date.now();
  if (plan.check <= now) {
    await checkEveryone(sql);
    plan.check = now + 60_000;
  }
  if (plan.old <= now) plan.old = (await countOld(sql, plan.skip)) ? 0 : now + 3_600_000;
}

// ——— Системное действие ———

registerAction({
  id: 'grade.set', name: mark('Назначить уровень'), cap: 'motivation',
  about: mark('Записывает сотруднику новый уровень в разделе «Мотивация»: с этого момента действуют ставки этого уровня. Сотрудник получает уведомление. Одобрившим считается тот, кто принял решение на предыдущем подтверждении: свой уровень одобрить нельзя'),
  inputs: [
    { id: 'userId', name: mark('Сотрудник'), type: 'user', required: true }, { id: 'gradeId', name: mark('Уровень'), type: 'text', required: true, pick: 'grade' },
    { id: 'reason', name: mark('Почему'), type: 'long', hint: mark('Останется в истории уровней') },
  ],
  outputs: [{ id: 'changed', name: mark('уровень изменился'), type: 'bool' }],
  async run(tx, inputs, ctx) {
    const [userId, gradeId] = [String(inputs.userId), String(inputs.gradeId)];
    const [grade] = await tx<{ line_id: string }[]>`select line_id from grades where id = ${gradeId} and archived_at is null`;
    if (!grade) throw missing(tr('Такого уровня больше нет'));
    const last = await lastDecision(tx, ctx.requestId);
    const by = last ? last.by : ctx.starterId;
    if (by === userId && !(await choiceOf(tx, 'gradeSelf'))) {
      const self = await loadUser(tx, userId);
      if (!self || !isAdmin(self.access)) throw forbidden(tr('Свой уровень человек одобрить не может. Передайте решение другому и повторите'));
    }
    return { changed: await setGrade(tx, { userId, lineId: grade.line_id, gradeId, how: 'process', reason: String(inputs.reason ?? '').slice(0, 1000), by, requestId: ctx.requestId }) };
  },
});
