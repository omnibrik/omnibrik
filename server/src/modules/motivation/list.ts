// Начисленные комиссии строками: общий список, «Мой рост» и карточка человека показывают одно и то же.
import type { CommissionRow } from '@crm/shared/motivation';
import type { SessionUser } from '../../core/access.ts';
import type { Db, Fragment } from '../../db.ts';
import { seesSql } from '../engine/read.ts';
import { explain } from './count.ts';

/** how: показывать ли, по какой ставке посчитано. Номер заявки виден всегда, а название только тому, кому открыта сама заявка. */
export async function commissionRows(db: Db, viewer: SessionUser, where: Fragment, o: { how: boolean; limit: number; offset?: number }): Promise<CommissionRow[]> {
  const sees = await seesSql(db, viewer);
  const rows = await db`select c.*, r.no, case when ${sees.where} then r.title end as title, p.name as process, x.name as rule, v.def ->> 'how' as calc, u.name as user_name, g.name as grade, b.name as reversed_name
    from commissions c join requests r on r.id = c.request_id join processes p on p.id = r.process_id join commission_rules x on x.id = c.rule_id
    join commission_rule_versions v on v.rule_id = c.rule_id and v.version = c.version join users u on u.id = c.user_id left join grades g on g.id = c.grade_id left join users b on b.id = c.reversed_by
    where ${where} order by c.day desc, c.at desc, c.id desc limit ${o.limit} offset ${o.offset ?? 0}`;
  return rows.map((c) => ({
    id: c.id, requestId: c.request_id, no: c.no, title: c.title, process: c.process, rule: c.rule, ruleId: c.rule_id, user: { id: c.user_id, name: c.user_name }, at: c.at.toISOString(), day: c.day, grade: c.grade,
    how: !o.how || c.problem || c.rate === null ? null : explain({ how: c.calc, rate: Number(c.rate), base: c.base_currency ? { amount: Number(c.base_amount), currency: c.base_currency } : null, currency: c.currency, grade: c.grade, fx: c.fx === null ? null : Number(c.fx), people: c.people, amount: Number(c.amount), full: c.full_amount === null ? null : Number(c.full_amount) }),
    amount: Number(c.amount), currency: c.currency, full: c.full_amount === null ? null : Number(c.full_amount), main: c.main_amount === null ? null : Number(c.main_amount), problem: c.problem,
    reversed: c.reversed_at ? { reason: c.reverse_reason, at: c.reversed_at.toISOString(), by: c.reversed_name } : null,
  }));
}
/** Суммы по валютам, без отменённых. */
export async function totalsOf(db: Db, where: Fragment): Promise<{ totals: { currency: string; amount: number }[]; main: number; unrated: number }> {
  const rows = await db`select c.currency, sum(c.amount) as amount, coalesce(sum(c.main_amount), 0) as main, count(*) filter (where c.main_amount is null) as unrated from commissions c where ${where} and c.reversed_at is null and c.amount > 0 group by 1 order by 1`;
  return { totals: rows.map((r) => ({ currency: r.currency, amount: Number(r.amount) })), main: rows.reduce((s, r) => s + Number(r.main), 0), unrated: rows.reduce((s, r) => s + Number(r.unrated), 0) };
}
