// Расчёт при увольнении: сколько должны человеку и выплата, после которой ведомость эти дни и начисления больше не считает.
import { createHash } from 'node:crypto';
import { live, tr } from '@crm/shared/i18n';
import { convertMinor, formatMoney, mainCurrency } from '@crm/shared/money';
import { calcSlip, sumOf, type Debt, type Rule, type Slip } from '@crm/shared/payroll';
import { bad, conflict, missing } from '../../core/errors.ts';
import { audit } from '../../core/events.ts';
import { byAlphabet } from '../../core/lang.ts';
import { dayNow } from '../../core/day.ts';
import { postOperation } from '../../core/ledger.ts';
import { rateNow } from '../../core/rates.ts';
import type { Db } from '../../db.ts';
import { nextDate } from '../engine/time.ts';
import { debtsOf, recordReturns } from './advances.ts';
import { addMonths, changed, dayText, firstDay, inCompanies, lastDay, monthName, needMain } from './common.ts';
import { payerOf, payerSql } from './companies.ts';
import { postContributions, recordWithheld, rulesFor } from './deductions.ts';
import { accountFor, findPayroll, isOpen, lateAdvance, liveSettlement, payQueue, refill, salaries, salaryCategory, settled, type Kind } from './payroll.ts';

const TITLES: Record<Kind, string> = live({ base: 'Доплата к ставке', task: 'За задачи', percent: 'Комиссии', bonus: 'Премии', penalty: 'Штрафы' });

export interface Final {
  name: string;
  /** К выплате в основной валюте. Штрафы больше заработка дают ноль: взыскать их расчётом нельзя. */
  total: number;
  /** Начислено, удержано, вычтено аванса, взносы. */
  slip: Slip;
  /** Из чего сложилась сумма, по строке на основание. */
  text: string;
  /** Кто платит: компания человека в месяце последнего дня. */
  companyId: string;
  from: string;
  months: string[];
  /** Что именно посчитано: по нему выплата узнаёт, не изменилось ли что-то с тех пор. */
  basis: string;
}
/** Отпечаток удержаний и авансов. Без них пустой, как в расчётах, сделанных до их появления. */
const markOf = (rules: Rule[], debts: Debt[]) => (rules.length || debts.length ? createHash('sha256').update(JSON.stringify([rules, debts])).digest('hex').slice(0, 16) : '');

/**
 * Ставка за неоплаченные дни и все неоплаченные начисления за вычетом удержаний и аванса. Ничего не пишет, только придерживает сотрудника, чтобы начисление не пришло посреди расчёта.
 * upTo: последнее начисление, которое видел человек, более новые не считаются.
 */
export async function countFinal(tx: Db, o: { userId: string; lastDay: string; upTo?: string | null }): Promise<Final> {
  const main = needMain();
  const [u] = await tx<{ name: string }[]>`select name from users where id = ${o.userId} for update`;
  if (!u) throw missing('Такого сотрудника нет');
  // Опечатка в годе: иначе расчёт перебирал бы месяц за месяцем до 9999 года.
  const today = await dayNow(tx);
  if (o.lastDay > nextDate(today, 366)) throw bad(tr('{name}: последний день больше чем через год, {day}. Проверьте дату', { name: u.name, day: dayText(o.lastDay) }));
  const [card] = await tx<{ hired: string | null }[]>`select r.data->>'st_hired' as hired from rows r join bases b on b.id = r.base_id where b.key = 'staff' and r.deleted_at is null and r.data->>'st_user' = ${o.userId} order by r.created_at desc limit 1`;
  if (card?.hired && card.hired > o.lastDay) throw bad(tr('{name}: последний день раньше даты приёма. Проверьте даты', { name: u.name }));
  const [was] = await tx<{ last_day: string; no: number }[]>`select d.last_day, q.no from dismissals d join requests q on q.id = d.request_id where d.user_id = ${o.userId} and ${liveSettlement(tx)} order by d.last_day desc limit 1`;
  if (was && was.last_day >= o.lastDay) throw conflict(tr('{name}: расчёт по {day} уже выплачен в заявке № {no}', { name: u.name, day: dayText(was.last_day), no: String(was.no) }));

  // Неоплаченные месяцы: все после последней утверждённой ведомости той компании, что платила человеку. Если ведомостей в системе ещё не было, судить о прошлых месяцах не по чему.
  const month = o.lastDay.slice(0, 7);
  const own = tx`p.kind = 'salary' and p.month < ${firstDay(month)} and p.company_id = ${payerSql(tx, tx`${o.userId}::uuid`, tx`p.month`)}`;
  const [paidTo] = await tx<{ month: string }[]>`select p.month from payrolls p where p.status in ('approved', 'paid') and ${own} order by p.month desc limit 1`;
  const [open] = paidTo ? [] : await tx<{ month: string }[]>`select p.month from payrolls p where ${own} order by p.month limit 1`;
  let first = paidTo ? addMonths(paidTo.month.slice(0, 7), 1) : (open?.month.slice(0, 7) ?? month);
  if (first < addMonths(month, -11)) first = addMonths(month, -11);
  const from = [firstDay(first), card?.hired ?? '', was ? nextDate(was.last_day) : ''].sort().at(-1)!;

  const lines: string[] = [];
  const notes: string[] = [];
  const noRate = (currency: string) => bad(tr('Нет курса {from} к {to}, поэтому расчёт не посчитать. Добавьте курс в разделе «Финансы», «Курсы» и повторите', { from: currency, to: main }));
  let [accrued, salary] = [0, 0];
  const add = (name: string, amount: number, currency: string): number => {
    const rate = rateNow(currency, main);
    if (rate === null) throw noRate(currency);
    const value = convertMinor(amount, currency, main, rate);
    accrued += value;
    lines.push(currency === main ? `${name}: ${formatMoney(amount, main)}` : `${name}: ${formatMoney(amount, currency)} = ${formatMoney(value, main)}`);
    return value;
  };
  const months: string[] = [];
  for (let m = from.slice(0, 7); m <= month; m = addMonths(m, 1)) {
    const p = await findPayroll(tx, { month: m, companyId: await payerOf(tx, o.userId, m) });
    if (p && !isOpen(p)) {
      const [paid] = await tx`select 1 from payroll_items where payroll_id = ${p.id} and user_id = ${o.userId} and (base > 0 or hours <> '[]')`;
      if (paid) {
        notes.push(tr('{month}: ставка уже вошла в утверждённую ведомость', { month: monthName(m) }));
        continue;
      }
    }
    months.push(m);
    const { pay, warnings } = await salaries(tx, m, main, { only: { userId: o.userId, from, to: o.lastDay } });
    notes.push(...warnings);
    const s = pay.get(o.userId);
    if (s?.base) salary += add(tr('Ставка за {month}, {days} из {total} {total|рабочего дня|рабочих дней|рабочих дней}', { month: monthName(m), days: s.days, total: s.daysTotal }), s.base, s.baseCurrency);
    for (const h of s?.hours ?? []) salary += add(tr('Часы за {month}, {n} ч по {price}', { month: monthName(m), n: h.hours, price: formatMoney(h.price, h.currency) }), h.amount, h.currency);
  }
  if (!paidTo && !open && (!card?.hired || card.hired < firstDay(month))) notes.push(tr('За прошлые месяцы ведомостей в системе нет. Если они не выплачены, прибавьте их сами'));
  if (o.lastDay > today) notes.push(tr('Последний день ещё не наступил: часы и начисления посчитаны на сегодня'));

  const list = await tx<{ id: string; kind: Kind; amount: number; currency: string | null }[]>`select a.id, a.kind, a.amount, a.currency from accruals a where ${unpaid(tx, o.userId)} ${o.upTo ? tx`and a.id <= ${o.upTo}` : tx``} order by a.id`;
  for (const g of Map.groupBy([...list], (a) => `${a.kind}:${a.currency ?? main}`).values()) add(tr('{name}, {n} {n|начисление|начисления|начислений}', { name: tr(TITLES[g[0].kind]), n: g.length }), g.reduce((s, a) => s + a.amount, 0), g[0].currency ?? main);

  const companyId = await payerOf(tx, o.userId, o.lastDay);
  const rules = (await rulesFor(tx, { month, companyId, userIds: [o.userId] })).get(o.userId) ?? [];
  const debts = (await debtsOf(tx, [o.userId])).get(o.userId) ?? [];
  const slip = calcSlip({ accrued, salary, currency: main, rules, debts, rate: rateNow });
  if (slip.missing.length) throw noRate(slip.missing[0].split(' ')[0]);
  if (!lines.length) lines.push(tr('Неоплаченных дней и начислений нет'));
  for (const x of slip.withheld) lines.push(tr('Удержано, {name}: {sum}', { name: x.name, sum: formatMoney(-x.amount, main) }));
  if (slip.advances.length) lines.push(tr('Выплаченный раньше аванс: {sum}', { sum: formatMoney(-sumOf(slip.advances), main) }));
  // Аванс, которого не хватило вычесть: вернуть его расчётом нельзя, поэтому решает человек.
  for (const d of debts) {
    const left = slip.advances.find((x) => x.id === d.id)?.left ?? d.left;
    if (left > 0) notes.push(tr('Аванс от {day} не возвращён, осталось {sum}', { day: dayText(d.date), sum: formatMoney(left, d.currency) }));
  }
  const waiting = await waitingAdvance(tx, o.userId);
  if (waiting) notes.push(tr('Аванс за {month} утверждён, но ещё не выплачен. Выплатите его до расчёта', { month: monthName(waiting) }));
  if (accrued < 0) notes.push(tr('Штрафы больше заработка на {sum}, поэтому к выплате ноль', { sum: formatMoney(-accrued, main) }));
  const total = Math.max(0, slip.total);
  return {
    name: u.name, total, slip, companyId, from, months, basis: [months.join(','), list.length, list.at(-1)?.id ?? '', markOf(rules, debts)].join('|'),
    text: [...lines, tr('Итого: {sum}', { sum: formatMoney(total, main) }), ...notes].join('\n'),
  };
}
/** Утверждённую ведомость назад не вернуть: если рассчитать человека раньше неё, этот аванс уже не из чего вычесть. Аванс, который опоздал и выплачен не будет, не мешает. */
async function waitingAdvance(tx: Db, userId: string): Promise<string | null> {
  const [p] = await tx<{ month: string }[]>`select p.month from payrolls p join payroll_items i on i.payroll_id = p.id where p.kind = 'advance' and p.status = 'approved' and i.user_id = ${userId} and i.total > 0 and not ${lateAdvance(tx)} order by p.month limit 1`;
  return p?.month ?? null;
}
/** Начисления, которые ещё можно выплатить расчётом: свободные и лежащие в ведомости, которую не утвердили. */
const unpaid = (db: Db, userId: string) => db`a.user_id = ${userId} and not ${settled(db)} and (a.payroll_id is null or exists (select 1 from payrolls p where p.id = a.payroll_id and p.status in ('draft', 'review')))`;

/**
 * Проводит расход и закрывает дни и начисления. amount решил человек, система его не поправляет.
 * basis из расчёта: начисления, пришедшие после него, остаются неоплаченными, а изменившиеся данные останавливают выплату.
 */
export async function payFinal(tx: Db, o: { userId: string; lastDay: string; amount: number; accountId: string; requestId: string; by: string | null; basis?: string | null }): Promise<string | null> {
  const main = needMain();
  if (!Number.isSafeInteger(o.amount) || o.amount < 0) throw bad('Сумма расчёта не может быть меньше нуля');
  await payQueue(tx);
  const [months, n, id, mark] = o.basis ? o.basis.split('|') : [];
  const upTo = o.basis ? id || '00000000-0000-0000-0000-000000000000' : null;
  const f = await countFinal(tx, { ...o, upTo });
  if (o.basis && f.basis !== [months, n, id, mark ?? ''].join('|'))
    throw conflict(tr('{name}: после расчёта утвердили ведомость, выплатили аванс или изменили начисления и удержания, поэтому сумма может быть неверной. Отмените заявку и проведите увольнение ещё раз', { name: f.name }));
  const waiting = await waitingAdvance(tx, o.userId);
  if (waiting) throw conflict(tr('{name}: аванс за {month} утверждён, но ещё не выплачен. Выплатите его, иначе вычесть его будет не из чего', { name: f.name, month: monthName(waiting) }));
  const accountId = await accountFor(tx, f.companyId, o.accountId);
  const comment = tr('Расчёт при увольнении: {name}, по {day}', { name: f.name, day: dayText(o.lastDay) });
  const paid = o.amount ? await postOperation(tx, { kind: 'expense', accountId, amount: o.amount, currency: main, categoryId: await salaryCategory(tx), requestId: o.requestId, comment, userId: o.by }) : null;
  const contributions = await postContributions(tx, [{ slip: f.slip, toMain: (x) => x.amount }], { accountId, requestId: o.requestId, userId: o.by, comment: tr('Взносы, {what}', { what: comment }) });
  // Расчёт отменяют через его операцию. Когда выплачены одни взносы, это первая из них.
  const operationId = paid ?? contributions[0] ?? null;
  const [d] = await tx<{ id: string }[]>`insert into dismissals ${tx({ user_id: o.userId, request_id: o.requestId, from_day: f.from, last_day: o.lastDay, amount: o.amount, currency: main, operation_id: operationId, contribution_ops: contributions, company_id: f.companyId, slip: tx.json(f.slip as never) })} returning id`;
  await recordReturns(tx, f.slip.advances, { dismissalId: d.id });
  await recordWithheld(tx, o.userId, f.slip, { dismissalId: d.id });
  await tx`update accruals a set dismissal_id = ${d.id}, payroll_id = null where ${unpaid(tx, o.userId)} ${upTo ? tx`and a.id <= ${upTo}` : tx``}`;
  await refill(tx, f.from);
  await audit(tx, { userId: o.by, action: 'settle', entity: 'payroll', entityId: o.userId, title: tr('Расчёт при увольнении: {name}', { name: f.name }), data: { requestId: o.requestId, lastDay: o.lastDay, amount: o.amount, counted: f.total, operationId, contributions } });
  await changed(tx);
  return paid;
}
const byOperation = (db: Db, operationId: string) => db`(d.operation_id = ${operationId} or ${operationId}::uuid = any(d.contribution_ops))`;
/** Операцию расчёта отменяют. Отдаёт остальные операции этого же расчёта: их нужно отменить вместе. */
export async function settlementUndone(tx: Db, operationId: string, userId: string, reason: string): Promise<string[]> {
  const [d] = await tx<{ user_id: string; name: string; operation_id: string; contribution_ops: string[] }[]>`select d.user_id, u.name, d.operation_id, d.contribution_ops from dismissals d join users u on u.id = d.user_id where ${byOperation(tx, operationId)}`;
  if (!d) return [];
  await audit(tx, { userId, action: 'unpay', entity: 'payroll', entityId: d.user_id, title: tr('Расчёт при увольнении: {name}', { name: d.name }), data: { reason } });
  return [d.operation_id, ...d.contribution_ops].filter((id) => id !== operationId);
}
/** Операции расчёта уже отменены: дни, начисления и аванс снова не закрыты, открытые ведомости считаются заново. */
export async function settlementRefill(tx: Db, operationId: string): Promise<void> {
  const [d] = await tx<{ from_day: string }[]>`select d.from_day from dismissals d where ${byOperation(tx, operationId)}`;
  if (d) await refill(tx, d.from_day);
}

export interface Settlement {
  userId: string;
  teamId: string | null;
  lastDay: string;
  amount: number;
  currency: string;
  main: number | null;
  companyId: string;
  request: { id: string; no: number };
}
/** Кого ведомость этого месяца не считает, потому что с ним уже рассчитались. */
export async function settlementsOf(db: Db, month: string, companies: string[] | null): Promise<Settlement[]> {
  const main = mainCurrency();
  const list = await db`select d.*, u.team_id, q.no from dismissals d join users u on u.id = d.user_id join requests q on q.id = d.request_id
    where d.from_day <= ${lastDay(month)} and d.last_day >= ${firstDay(month)} and ${liveSettlement(db)} and ${inCompanies(db, companies, db`d.company_id`)} order by u.name ${byAlphabet(db)}`;
  return list.map((d) => {
    const rate = main && rateNow(d.currency, main);
    return { userId: d.user_id, teamId: d.team_id, lastDay: d.last_day, amount: d.amount, currency: d.currency, main: main && rate ? convertMinor(d.amount, d.currency, main, rate) : null, companyId: d.company_id, request: { id: d.request_id, no: Number(d.no) } };
  });
}
