// Начисление комиссий. Одна заявка, одно правило и один человек дают не больше одной записи, сколько бы раз ни пришло событие.
import { formatMoney, mainCurrency } from '@crm/shared/money';
import { phrase, tr } from '@crm/shared/i18n';

import type { SessionUser } from '../../core/access.ts';
import { needCompany } from '../../core/access.ts';
import { choiceOf, ruleHint } from '../../core/choices.ts';
import { bad, conflict, missing } from '../../core/errors.ts';
import { audit, notify } from '../../core/events.ts';
import { addAccrual } from '../../core/ledger.ts';
import type { Db } from '../../db.ts';
import { changed as moneyChanged, holders } from '../finance/common.ts';
import { Counter, explain, fit, limitCurrencyOf, loadClosed, reasonOf, type Closed, type Share } from './count.ts';
import { saveSums } from './facts.ts';
import { changed, rulesFor, versionOf, type ActiveRule } from './rules.ts';

/** Предел за месяц считают по одному: две заявки, закрытые разом, иначе израсходовали бы его дважды. */
const holdLimit = (tx: Db, ruleId: string, userId: string, month: string) => tx`select pg_advisory_xact_lock(hashtextextended(${`commission:${ruleId}:${userId}:${month}`}, 0))`;

interface Within {
  amount: number;
  problem: string | null;
  limitAmount: number | null;
  limitCurrency: string | null;
}
type Rule = Pick<ActiveRule, 'id' | 'name' | 'def'>;
/** Сколько останется от комиссии с учётом месячного предела. Предел к этому времени уже под замком: holdLimit. */
async function withinLimit(tx: Db, c: Counter, rule: Rule, r: Closed, x: Share, rowId: string | null): Promise<Within> {
  const day = c.dayOf(r);
  let { amount, problem } = x;
  let [limitAmount, limitCurrency]: [number | null, string | null] = [null, null];
  if (!problem && amount > 0 && rule.def.limit !== null) {
    try {
      limitCurrency = limitCurrencyOf(rule.def);
      const inLimit = await c.inCurrency(r, amount, x.currency!, limitCurrency);
      if (inLimit === null) throw bad(tr('Нет курса {from} к {to}, поэтому месячный предел не посчитать', { from: x.currency!, to: limitCurrency ?? '' }));
      const spent = await tx<{ limit_currency: string; sum: number }[]>`select limit_currency, sum(limit_amount) as sum from commissions
        where rule_id = ${rule.id} and user_id = ${x.userId} and date_trunc('month', day) = date_trunc('month', ${day}::date) and reversed_at is null and limit_amount is not null and id is distinct from ${rowId} group by 1`;
      let used = 0;
      for (const s of spent) used += (await c.inCurrency(r, Number(s.sum), s.limit_currency, limitCurrency)) ?? 0;
      const fits = fit(rule.def, limitCurrency!, used, amount, inLimit);
      [amount, limitAmount] = [fits.amount, fits.spent];
    } catch (e) {
      problem = reasonOf(e);
    }
  }
  return { amount: problem ? 0 : amount, problem, limitAmount, limitCurrency };
}
/** Записывает посчитанное и проводит начисление. Запись уже создана и удерживает своё место. note: почему сумма меньше посчитанной. */
async function settle(tx: Db, c: Counter, rowId: string, rule: Rule, r: Closed, x: Share, o: { less?: (w: Within) => Promise<number>; note?: string } = {}): Promise<string | null> {
  const day = c.dayOf(r);
  const w = await withinLimit(tx, c, rule, r, x, rowId);
  const { problem, limitAmount, limitCurrency } = w;
  const amount = problem || !o.less ? w.amount : await o.less(w);
  const [grade] = x.gradeId ? await tx<{ name: string }[]>`select name from grades where id = ${x.gradeId}` : [];
  const how = explain({ how: rule.def.how, rate: x.rate, base: x.base, currency: x.currency, grade: grade?.name ?? null, fx: x.fx, people: x.people, amount, full: x.amount });
  const accrualId = amount > 0 ? await addAccrual(tx, { userId: x.userId, kind: 'percent', amount, currency: x.currency, date: day, requestId: r.id, comment: `${rule.name}: ${how}${amount < w.amount && o.note ? `. ${o.note}` : ''}`, createdBy: null }) : null;
  await tx`update commissions set ${tx({
    grade_id: x.gradeId, rate: x.rate, base_amount: x.base?.amount ?? null, base_currency: x.base?.currency ?? null, fx: x.fx, people: x.people, amount, currency: x.currency, full_amount: problem ? null : x.amount,
    main_amount: amount > 0 ? await c.inCurrency(r, amount, x.currency!, mainCurrency()) : 0, limit_amount: problem ? null : limitAmount, limit_currency: problem ? null : limitCurrency, problem, accrual_id: accrualId,
  })} where id = ${rowId}`;
  return problem;
}

interface Found {
  rule: ActiveRule;
  x: Share;
}
/**
 * Подошло несколько правил: по каким платить, решает компания. В «где выходит больше» непосчитанное остаётся в списке ошибок,
 * и когда его посчитают заново, доплатят только разницу.
 */
async function choose(tx: Db, c: Counter, found: Found[], r: Closed): Promise<Found[]> {
  const many = await choiceOf(tx, 'commissionMany');
  if (many === 'all') return found;
  const keep = new Set<Found>();
  for (const list of Map.groupBy(found, (f) => f.x.userId).values()) {
    if (list.length === 1 || many === 'first') {
      keep.add(list.reduce((a, b) => (b.rule.place < a.rule.place ? b : a)));
      continue;
    }
    let best: { f: Found; worth: number } | null = null;
    for (const f of list.toSorted((a, b) => a.rule.place - b.rule.place)) {
      const w = await withinLimit(tx, c, f.rule, r, f.x, null);
      const worth = w.problem ? null : w.amount && f.x.currency ? await c.inCurrency(r, w.amount, f.x.currency, mainCurrency()) : 0;
      if (worth === null) {
        f.x.problem ??= w.problem ?? tr('Нет курса {from} к {to}, поэтому правила не сравнить', { from: f.x.currency ?? '', to: mainCurrency() ?? '' });
        keep.add(f);
      } else if (!best || worth > best.worth) best = { f, worth };
    }
    if (best) keep.add(best.f);
  }
  return found.filter((f) => keep.has(f));
}
async function pay(tx: Db, c: Counter, rules: ActiveRule[], r: Closed): Promise<void> {
  const found: Found[] = [];
  for (const rule of rules) for (const x of ((await c.count(rule.def, r)) ?? []).toSorted((a, b) => (a.userId < b.userId ? -1 : 1))) found.push({ rule, x });
  if (!found.length) return;
  const day = c.dayOf(r);
  const companyId = await c.companyOf(r);
  // Порядок замков у всех заявок один: сначала правила, внутри правила люди.
  for (const { rule, x } of found) await holdLimit(tx, rule.id, x.userId, day.slice(0, 7));
  const troubles = new Map<ActiveRule, string>();
  for (const { rule, x } of await choose(tx, c, found, r)) {
    const [row] = await tx<{ id: string }[]>`insert into commissions ${tx({ request_id: r.id, rule_id: rule.id, version: rule.version, user_id: x.userId, at: r.finishedAt, day, company_id: companyId })} on conflict do nothing returning id`;
    if (!row) continue;
    const problem = await settle(tx, c, row.id, rule, r, x);
    if (problem && !troubles.has(rule)) troubles.set(rule, problem);
  }
  for (const [rule, problem] of troubles) await warn(tx, rule, r, problem);
}
/** О поломанном правиле пишем раз в день, а не на каждую заявку. */
async function warn(tx: Db, rule: ActiveRule, r: Closed, problem: string): Promise<void> {
  const [before] = await tx`select 1 from commissions where rule_id = ${rule.id} and problem is not null and request_id <> ${r.id} and created_at > now() - interval '1 day' limit 1`;
  if (!before) await notify(tx, await holders(tx, 'motivation'), phrase('Комиссия по правилу «{rule}» не посчитана, заявка № {no}: {problem}', { rule: rule.name, no: String(r.no), problem }), '/motivation/accrued?problem=1', 'error');
}

/** Учитывает закрытую заявку один раз: суммы для показателей и комиссии. Возвращает её участников, чтобы проверить им повышение. */
export async function countRequest(tx: Db, requestId: string): Promise<string[]> {
  const [r] = await loadClosed(tx, tx`r.id = ${requestId}`);
  if (!r) return [];
  const [mine] = await tx`insert into counted_requests (request_id) values (${requestId}) on conflict do nothing returning 1`;
  if (!mine) return [];
  const c = await Counter.open(tx);
  await saveSums(tx, c, r);
  const rules = await rulesFor(tx, r);
  await pay(tx, c, rules, r);
  if (rules.length) {
    await moneyChanged(tx);
    await changed(tx);
  }
  return c.crew(r);
}

const held = async (tx: Db, u: SessionUser, id: string) => {
  const [row] = await tx`select c.*, r.no, u.name as user_name, x.name as rule from commissions c join requests r on r.id = c.request_id join users u on u.id = c.user_id join commission_rules x on x.id = c.rule_id where c.id = ${id} for update of c`;
  if (!row) throw missing(tr('Такой комиссии нет'));
  needCompany(u, row.company_id, 'motivation');
  return row;
};

/** Ошибку исправляет обратное начисление: прежнее остаётся на месте вместе с причиной отмены. */
export async function reverseCommission(tx: Db, u: SessionUser, id: string, reason: string): Promise<void> {
  const row = await held(tx, u, id);
  if (row.reversed_at) throw conflict(tr('Эта комиссия уже отменена'));
  if (!row.accrual_id) throw conflict(tr('По этой записи ничего не начислено, отменять нечего'));
  if (!(await choiceOf(tx, 'commissionPaid')) && (await tx`select 1 from accruals a left join payrolls p on p.id = a.payroll_id left join dismissals d on d.id = a.dismissal_id where a.id = ${row.accrual_id} and (p.status = 'paid' or d.id is not null)`).length)
    throw conflict(tr('Эту комиссию уже выплатили, а выплаченное по правилам компании не отменяют') + ruleHint(u.access, 'commissionPaid'));

  // Дата прежняя: пока ведомость того месяца не утверждена, обе суммы встанут в неё рядом, а потом разница уйдёт в следующую.
  const reversal = await addAccrual(tx, { userId: row.user_id, kind: 'percent', amount: -row.amount, currency: row.currency, date: row.day, requestId: row.request_id, comment: tr('Отмена комиссии «{rule}»: {reason}', { rule: row.rule, reason }), createdBy: u.id });
  await tx`update commissions set reversed_at = now(), reversed_by = ${u.id}, reverse_reason = ${reason}, reversal_id = ${reversal} where id = ${id}`;
  await audit(tx, { userId: u.id, action: 'cancel', entity: 'commission', entityId: id, title: tr('{user_name}, № {no}', { user_name: row.user_name, no: row.no }), data: { reason, amount: formatMoney(row.amount, row.currency) } });
  await notify(tx, [row.user_id], phrase('Комиссия {sum} за заявку № {no} отменена: {reason}', { sum: formatMoney(row.amount, row.currency), no: String(row.no), reason }), '/motivation', 'growth');
  await moneyChanged(tx);
  await changed(tx);
}

/** Считает заново то, что не посчиталось: курс добавили или поле заполнили. */
export async function retryCommission(tx: Db, u: SessionUser, id: string): Promise<{ problem: string | null }> {
  const row = await held(tx, u, id);
  if (!row.problem) throw conflict(tr('Эта комиссия уже посчитана'));
  const [r] = await loadClosed(tx, tx`r.id = ${row.request_id}`);
  const c = await Counter.open(tx, true);
  const def = await versionOf(tx, row.rule_id, row.version);
  const share = (await c.count(def, r))?.find((x) => x.userId === row.user_id);
  if (!share) {
    // Поправили так, что правило к заявке больше не относится: начислять нечего, и беспокоить этой записью тоже.
    await tx`update commissions set problem = null, amount = 0, full_amount = 0, main_amount = 0 where id = ${id}`;
    await changed(tx);
    return { problem: null };
  }
  await holdLimit(tx, row.rule_id, row.user_id, String(row.day).slice(0, 7));
  // Платят только по лучшему правилу, а по другому уже начислили: доплачиваем разницу.
  const less = async (w: Within): Promise<number> => {
    const [{ sum }] = await tx<{ sum: number }[]>`select coalesce(sum(main_amount), 0) as sum from commissions where request_id = ${r.id} and user_id = ${row.user_id} and id <> ${id} and reversed_at is null and problem is null`;
    const [worth, paid] = [w.amount && share.currency ? await c.inCurrency(r, w.amount, share.currency, mainCurrency()) : 0, Number(sum)];
    return !paid || worth === null ? w.amount : worth <= paid ? 0 : Math.floor((w.amount * (worth - paid)) / worth);
  };
  const best = (await choiceOf(tx, 'commissionMany')) === 'best';
  if (best && !share.problem && share.amount && (await c.inCurrency(r, share.amount, share.currency!, mainCurrency())) === null) share.problem = tr('Нет курса {from} к {to}, поэтому правила не сравнить', { from: share.currency!, to: mainCurrency() ?? '' });
  const problem = await settle(tx, c, id, { id: row.rule_id, name: row.rule, def }, r, share, best ? { less, note: tr('За вычетом комиссии по другому правилу') } : {});
  await audit(tx, { userId: u.id, action: 'change', entity: 'commission', entityId: id, title: tr('{user_name}, № {no}', { user_name: row.user_name, no: row.no }), data: { retry: true, problem } });
  await moneyChanged(tx);
  await changed(tx);
  return { problem };
}
