// Ведомости зарплаты и аванса: сборка, утверждение, выплата. Правила одни для экрана и для шагов процессов.
// На месяц у каждой компании своя ведомость каждого вида.
import type { Json } from '@crm/shared/fields';
import { phrase, tr } from '@crm/shared/i18n';
import { convertMinor, formatMoney, isCurrency, mainCurrency } from '@crm/shared/money';
import { calcSlip, plainSlip, share, type Slip } from '@crm/shared/payroll';
import { can, companiesOf, type Access } from '@crm/shared/rights';
import { loadUser } from '../../core/access.ts';
import { choiceOf, loadChoices, ruleHint, ruleSays } from '../../core/choices.ts';
import { bad, conflict, forbidden, missing } from '../../core/errors.ts';
import { audit, notify } from '../../core/events.ts';
import { byAlphabet } from '../../core/lang.ts';
import { dayNow } from '../../core/day.ts';
import { addAccrual, hoursSource, postOperation, type NewAccrual } from '../../core/ledger.ts';
import { rateNow } from '../../core/rates.ts';
import type { Db } from '../../db.ts';
import { loadWorkdays, nextDate, weekday, zoned } from '../engine/time.ts';
import { debtsOf, dropReturns, recordReturns } from './advances.ts';
import { addMonths, changed, dayText, firstDay, holders, lastDay, monthName, needMain } from './common.ts';
import { payerOf, payerSql } from './companies.ts';
import { cardRates, type CardRate } from './card-rate.ts';
import { dropWithheld, postContributions, recordWithheld, rulesFor } from './deductions.ts';
import { loadTerms, stretches } from './pay-terms.ts';

export type Status = 'draft' | 'review' | 'approved' | 'paid';
/** salary: зарплата за месяц. advance: аванс за его первую половину. */
export type SheetKind = 'salary' | 'advance';
export type Kind = NewAccrual['kind'];
export interface Payroll {
  id: string;
  month: string;
  kind: SheetKind;
  companyId: string;
  status: Status;
  rev: number;
  builders: string[];
  rates: { main: string; at: string; prices: Record<string, number> } | null;
  warnings: string[];
  requestId: string | null;
  operationId: string | null;
  /** Расходы на взносы, проведённые вместе с выплатой. */
  contributionOps: string[];
  approvedBy: string | null;
  approvedAt: Date | null;
  paidAt: Date | null;
  createdAt: Date;
}
/** Строка расчёта: одно основание в одной валюте. */
export interface Line {
  kind: 'salary' | 'hours' | 'advance' | Kind;
  currency: string;
  amount: number;
  count: number;
  /** Курс к валюте выплаты; null: курса нет. */
  rate: number | null;
  /** Сумма в валюте выплаты. */
  paid: number | null;
  /** Для оплаты по часам: сколько часов и сколько стоит час. */
  hours?: number;
  price?: number;
}
/** Часы по одной ставке: за период, когда она действовала. */
export interface HoursPay {
  from: string;
  to: string;
  hours: number;
  price: number;
  currency: string;
  amount: number;
}
export interface Item {
  userId: string;
  teamId: string | null;
  baseFull: number;
  base: number;
  baseCurrency: string;
  days: number;
  daysTotal: number;
  currency: string;
  lines: Line[];
  /** Начислено, удержано, вычтено аванса, взносы. null: не хватает курса. */
  slip: Slip | null;
  /** К выплате, в валюте выплаты. */
  total: number | null;
  main: number | null;
  /** Сумму аванса исправил человек. */
  manual: boolean;
  /** Каких курсов не хватает. */
  gaps: string[];
}

const toPayroll = (p: any): Payroll => ({
  id: p.id, month: String(p.month).slice(0, 7), kind: p.kind, companyId: p.company_id, status: p.status, rev: p.rev, builders: p.builders, rates: p.rates, warnings: p.warnings, requestId: p.request_id, operationId: p.operation_id,
  contributionOps: p.contribution_ops, approvedBy: p.approved_by, approvedAt: p.approved_at, paidAt: p.paid_at, createdAt: p.created_at,
});
/** Без kind и companyId: зарплата основной компании. */
export async function findPayroll(db: Db, by: { id: string } | { month: string; kind?: SheetKind; companyId?: string }, lock = false): Promise<Payroll | null> {
  const [p] = await db`select * from payrolls where ${'id' in by ? db`id = ${by.id}` : db`month = ${firstDay(by.month)} and kind = ${by.kind ?? 'salary'} and company_id = ${by.companyId ?? db`main_company()`}`} ${lock ? db`for update` : db``}`;
  return p ? toPayroll(p) : null;
}
/**
 * Всё, что меняет ведомости, авансы и расчёты при увольнении, идёт по одному: иначе один и тот же аванс вычли бы дважды или выплатили после расчёта.
 * Этот замок берётся первым, раньше строк ведомостей, поэтому взаимной блокировки не бывает.
 */
export const payQueue = (tx: Db) => tx`select pg_advisory_xact_lock(715052)`;
export async function holdPayroll(tx: Db, id: string): Promise<Payroll> {
  await payQueue(tx);
  const p = await findPayroll(tx, { id }, true);
  if (!p) throw missing('Такой ведомости нет');
  return p;
}
export const isOpen = (p: Pick<Payroll, 'status'>) => p.status === 'draft' || p.status === 'review';
/** «Ведомость за ноябрь 2026» или «Аванс за ноябрь 2026». */
export const sheetName = (p: Pick<Payroll, 'kind' | 'month'>): string => (p.kind === 'advance' ? tr('Аванс за {month}', { month: monthName(p.month) }) : tr('Ведомость за {month}', { month: monthName(p.month) }));
const linkOf = (p: Payroll) => `/finance/payroll/${p.month}?company=${p.companyId}${p.kind === 'advance' ? '&kind=advance' : ''}`;
const needOpen = (p: Payroll) => {
  if (!isOpen(p)) throw conflict(p.status === 'paid' ? tr('{name}: уже выплачено, суммы не меняются', { name: sheetName(p) }) : tr('{name}: уже утверждено, суммы не меняются', { name: sheetName(p) }));
};
/** Суммы открытых ведомостей изменились: тот, кто смотрел на прежние, их уже не утвердит. Без списка людей: всех. */
export const touchOpen = (tx: Db, userIds?: string[]) => tx`update payrolls p set rev = rev + 1 where status in ('draft', 'review') and ${userIds ? tx`exists (select 1 from payroll_items i where i.payroll_id = p.id and i.user_id = any(${userIds}::uuid[]))` : tx`true`}`;

// ——— Сборка ———

export interface Pay {
  baseFull: number;
  base: number;
  baseCurrency: string;
  days: number;
  daysTotal: number;
  hours: HoursPay[];
}
/** Расчёт при увольнении действует, пока не отменили его операцию. */
export const liveSettlement = (db: Db) => db`not exists (select 1 from operations o where o.id = d.operation_id and o.cancelled_at is not null)`;
/** Дробь часа умножаем на копейки без хвостов двоичной записи: 1,1 ч × 1,50 это 1,65. */
export const hoursCost = (hours: number, price: number): number => Math.round(Number((hours * price).toPrecision(15)));

export interface SalaryScope {
  /** Расчёт при увольнении: один человек за свои дни. */
  only?: { userId: string; from: string; to: string };
  /** Только те, кому в этом месяце платит эта компания. */
  companyId?: string;
  /** Не дальше этого дня: первая половина месяца для аванса. */
  until?: string;
}
/** Оклад и часы из карточек и схем оплаты с поправкой на приём, увольнение и смену схемы посреди месяца. */
export async function salaries(db: Db, month: string, main: string, { only, companyId, until }: SalaryScope = {}): Promise<{ pay: Map<string, Pay>; warnings: string[] }> {
  const w = await loadWorkdays(db);
  const [start, end] = [firstDay(month), lastDay(month)];
  const worked = (from: string, to: string) => {
    let n = 0;
    for (let d = from; d <= to; d = nextDate(d)) if (w.days.includes(weekday(d)) && !w.holidays.includes(d)) n++;
    return n;
  };
  const daysTotal = worked(start, end);
  const cards = await db`
    select r.id, r.data->>'st_name' as name, r.data->>'st_status' as status, r.data->>'st_user' as user_id, r.data->>'st_hired' as hired, r.data->>'st_left' as last_day,
      coalesce((r.data->>'st_rate')::numeric, 0) as rate, r.data->>'st_currency' as currency, u.row_id = r.id as own,
      (select h.at from row_history h where h.row_id = r.id and h.changes->'st_status'->>1 = 'dismissed' order by h.id desc limit 1) as left_at,
      s.settled_from, s.settled_to
    from rows r join bases b on b.id = r.base_id left join users u on u.id::text = r.data->>'st_user'
    left join lateral (select min(d.from_day) as settled_from, max(d.last_day) as settled_to from dismissals d where d.user_id = u.id and ${liveSettlement(db)} and coalesce(r.data->>'st_hired', '') <= d.last_day::text) s on true
    where b.key = 'staff' and r.deleted_at is null and coalesce(r.data->>'st_status', '') <> 'candidate' ${only ? db`and u.id = ${only.userId}` : db``}
      and (coalesce((r.data->>'st_rate')::numeric, 0) > 0 or exists (select 1 from pay_terms t where t.user_id = u.id) or exists (select 1 from row_history h where h.row_id = r.id and h.changes ? 'st_rate'))
      ${companyId ? db`and ${payerSql(db, db`u.id`, db`${start}::date`)} = ${companyId}` : db``}
    order by own desc nulls last, r.created_at desc`;
  const terms = await loadTerms(db, only?.userId);
  const rates = await cardRates(db, cards.map((c) => ({ id: c.id, rate: Number(c.rate), currency: c.currency })), w.timezone);
  const [dated] = await db`select 1 from fields where id = 'st_rate_from' and archived_at is null`;
  const pay = new Map<string, Pay>();
  const warnings: string[] = [];
  for (const c of cards) {
    let from = c.hired && c.hired > start ? c.hired : start;
    let to = end;
    if (only) {
      if (only.from > from) from = only.from;
      if (only.to < to) to = only.to;
    } else {
      // Более ранний месяц, который в расчёт не вошёл, ведомость посчитает как обычно.
      if (c.settled_to && c.settled_from <= end) {
        // С человеком уже рассчитались: сумму ведомость покажет отдельно, а дни не считает.
        if (c.settled_to < start && c.status !== 'dismissed') warnings.push(tr('{name}: расчёт при увольнении выплачен, но в карточке статус не «Уволен». Если человек вернулся, поставьте новую дату приёма', { name: c.name }));
        continue;
      }
      // День увольнения считается рабочим. Последний день из карточки точнее дня, когда поменяли статус.
      const named = c.last_day && c.last_day >= (c.hired ?? '') ? (c.last_day as string) : null;
      if (!named && c.status === 'dismissed' && !c.left_at) continue;
      const left = named ?? (c.status === 'dismissed' ? zoned(c.left_at, w.timezone).date : null);
      if (left && left < to) to = left;
    }
    if (until && until < to) to = until;
    if (from > to) continue;
    const steps = rates.get(c.id)!;
    // Ставки не было ни до этих дней, ни в них: повысили или вписали её уже потом.
    const known = steps.filter((s) => s.from <= to);
    if (!c.user_id && !known.some((s) => s.rate)) continue;
    if (!c.user_id) {
      warnings.push(tr('{name}: в карточке не указан вход в CRM, поэтому ставка не вошла', { name: c.name }));
      continue;
    }
    if (pay.has(c.user_id)) {
      warnings.push(tr('{name}: две карточки с одним входом, взята ставка только из одной', { name: c.name }));
      continue;
    }
    const last = known.findLast((s) => s.rate);
    const currency = last?.currency ?? main;
    let full = last?.rate ?? 0;
    if (full && !isCurrency(currency)) {
      warnings.push(tr('{name}: валюта ставки {currency} в архиве, поэтому ставка не вошла', { name: c.name, currency }));
      full = 0;
    }
    /** Ставка за дни с a по b, умноженная на число рабочих дней: каждый день по своей. */
    const used = new Set<CardRate>();
    const earned = (a: string, b: string): number => {
      let sum = 0;
      known.forEach((s, i) => {
        const [x, y] = [s.from > a ? s.from : a, known[i + 1] && known[i + 1].from <= b ? nextDate(known[i + 1].from, -1) : b];
        const n = x > y ? 0 : worked(x, y);
        if (!n) return;
        used.add(s);
        const rate = !s.rate || (s.currency ?? main) === currency ? 1 : rateNow(s.currency ?? main, currency);
        if (rate === null) warnings.push(tr('{name}: до {day} ставка была в {from}, а курса к {to} нет, поэтому эти дни не посчитаны. Добавьте курс и пересоберите ведомость', { name: c.name, day: dayText(known[i + 1]?.from ?? to), from: s.currency ?? main, to: currency }));
        else sum += n * (rate === 1 ? s.rate : convertMinor(s.rate, s.currency ?? main, currency, rate));
      });
      return sum;
    };
    let [days, whole, waiting, sum] = [0, false, 0, 0];
    const hours: HoursPay[] = [];
    for (const t of stretches(terms.get(c.user_id) ?? [], from, to)) {
      if (t.monthly) {
        days += worked(t.from, t.to);
        if (full) sum += earned(t.from, t.to);
        whole = true;
      }
      if (!t.hourly) continue;
      const source = hoursSource();
      if (!source) {
        warnings.push(tr('{name}: оплата по часам не посчитана, потому что учёт времени не подключён', { name: c.name }));
        continue;
      }
      const got = await source(db, c.user_id, t.from, t.to);
      waiting += got.waiting;
      if (got.hours > 0 && !t.price) warnings.push(tr('{name}: у уровня этого сотрудника нет ставки часа, поэтому {n} ч не оплачены. Задайте её в разделе «Мотивация» или назначьте свою', { name: c.name, n: got.hours }));
      if (got.hours > 0) hours.push({ from: t.from, to: t.to, hours: got.hours, price: t.price, currency: t.currency, amount: hoursCost(got.hours, t.price) });
    }
    if (waiting > 0) warnings.push(tr('{name}: {n} ч ещё не одобрено, они не оплачены. Одобрите их и пересоберите ведомость', { name: c.name, n: waiting }));
    const base = !full || !whole ? 0 : daysTotal ? Math.round(sum / daysTotal) : full;
    const text = (s: CardRate) => (s.rate ? formatMoney(s.rate, s.currency ?? main) : tr('без ставки'));
    const where = dated ? ` ${tr('Если день другой, напишите его в карточке: «Ставка действует с»')}` : '';
    const parts = [...used];
    if (parts.length > 1) warnings.push(`${tr('{name}: ставка сменилась, поэтому посчитано по дням: {list}.', { name: c.name, list: parts.map((s, i) => (i ? tr('с {day} {sum}', { day: dayText(s.from), sum: text(s) }) : text(s))).join(', ') })}${where}`);
    else if (whole && steps.length > known.length) warnings.push(`${tr('{name}: новая ставка действует с {day}, поэтому здесь посчитано по прежней, {sum}.', { name: c.name, day: dayText(steps[known.length].from), sum: last ? text(last) : text(steps[0]) })}${where}`);
    if (!base && !hours.length && !full) continue;
    pay.set(c.user_id, { baseFull: whole ? full : 0, base, baseCurrency: full ? currency : (hours[0]?.currency ?? main), days, daysTotal: whole && full ? daysTotal : 0, hours });
  }
  return { pay, warnings };
}

/** Начисление уже выплачено в расчёте при увольнении. */
export const settled = (db: Db) => db`exists (select 1 from dismissals d where d.id = a.dismissal_id and ${liveSettlement(db)})`;
/**
 * Какие свободные начисления берёт ведомость компании: своего месяца и опоздавшие из месяцев, чья ведомость уже утверждена.
 * Иначе комиссия, исправленная задним числом, не попала бы никуда.
 */
const free = (db: Db, month: string, companyId: string) => db`a.payroll_id is null and not ${settled(db)} and a.date <= ${lastDay(month)} and ${payerSql(db, db`a.user_id`, db`a.date`)} = ${companyId} and (a.date >= ${firstDay(month)}
  or exists (select 1 from payrolls x where x.month = date_trunc('month', a.date)::date and x.kind = 'salary' and x.company_id = ${companyId} and x.status in ('approved', 'paid')))`;
export async function freeCount(db: Db, month: string, companyId: string): Promise<number> {
  const [{ n }] = await db<{ n: number }[]>`select count(*) as n from accruals a where ${free(db, month, companyId)}`;
  return Number(n);
}

export async function fill(tx: Db, p: Payroll): Promise<void> {
  await payQueue(tx);
  const warnings = p.kind === 'advance' ? await fillAdvance(tx, p) : await fillSalary(tx, p);
  await tx`update payrolls set warnings = ${tx.json(warnings as Json[] as never)}, rev = rev + 1 where id = ${p.id}`;
}
/** Открытые ведомости с этого месяца считаются заново: человека рассчитали, вернули или его платит другая компания. */
export async function refill(tx: Db, from: string): Promise<void> {
  for (const { id } of await tx<{ id: string }[]>`select id from payrolls where status in ('draft', 'review') and month >= ${firstDay(from.slice(0, 7))} order by month, kind, company_id for update`) await fill(tx, (await findPayroll(tx, { id }))!);
}
const payouts = async (tx: Db) => new Map((await tx<{ user_id: string; currency: string }[]>`select user_id, currency from payout_currencies`).map((r) => [r.user_id, r.currency]));

async function fillSalary(tx: Db, p: Payroll): Promise<string[]> {
  const main = needMain();
  // Чужих отпускаем: с этого месяца человеку платит другая компания.
  await tx`update accruals a set payroll_id = null where a.payroll_id = ${p.id} and ${payerSql(tx, tx`a.user_id`, tx`a.date`)} <> ${p.companyId}`;
  await tx`update accruals a set payroll_id = ${p.id}, dismissal_id = null where ${free(tx, p.month, p.companyId)}`;
  const { pay, warnings } = await salaries(tx, p.month, main, { companyId: p.companyId });
  const withAccruals = (await tx<{ user_id: string }[]>`select distinct user_id from accruals where payroll_id = ${p.id}`).map((r) => r.user_id);
  const ids = [...new Set([...pay.keys(), ...withAccruals])];
  const chosen = await payouts(tx);
  const users = await tx<{ id: string; team_id: string | null }[]>`select id, team_id from users where id = any(${ids}::uuid[])`;
  await tx`delete from payroll_items where payroll_id = ${p.id}`;
  if (users.length) {
    await tx`insert into payroll_items ${tx(users.map((u) => {
      const s = pay.get(u.id) ?? { baseFull: 0, base: 0, baseCurrency: main, days: 0, daysTotal: 0, hours: [] };
      const own = chosen.get(u.id);
      return { payroll_id: p.id, user_id: u.id, team_id: u.team_id, base_full: s.baseFull, base: s.base, base_currency: s.baseCurrency, days: s.days, days_total: s.daysTotal, hours: tx.json(s.hours as never), currency: own && isCurrency(own) ? own : s.baseCurrency };
    }))}`;
  }
  for (const x of await tx<{ name: string; no: number }[]>`select distinct on (u.id) u.name, q.no from accruals a join dismissals d on d.user_id = a.user_id join requests q on q.id = d.request_id join users u on u.id = a.user_id
    where a.payroll_id = ${p.id} and ${liveSettlement(tx)} and not exists (select 1 from rows r join bases b on b.id = r.base_id where b.key = 'staff' and r.deleted_at is null and r.data->>'st_user' = u.id::text and r.data->>'st_hired' > d.last_day::text) order by u.id, d.last_day desc`)
    warnings.push(tr('{name}: расчёт при увольнении выплачен в заявке № {no}, но после него пришли начисления. Они в ведомости отдельной строкой, проверьте, нужно ли их платить', { name: x.name, no: String(x.no) }));
  warnings.push(...(await lateHours(tx, p)));
  const early = await tx<{ month: string; n: number }[]>`select to_char(a.date, 'YYYY-MM') as month, count(*) as n from accruals a where a.payroll_id is null and not ${settled(tx)} and a.date < ${firstDay(p.month)} and ${payerSql(tx, tx`a.user_id`, tx`a.date`)} = ${p.companyId} group by 1 order by 1`;
  for (const e of early) {
    const about = { month: monthName(e.month), n: e.n };
    warnings.push((await findPayroll(tx, { month: e.month, companyId: p.companyId })) ? tr('Начисления за {month} ({n}) не вошли ни в одну ведомость: за тот месяц она не утверждена', about) : tr('Начисления за {month} ({n}) не вошли ни в одну ведомость: за тот месяц она не собрана', about));
  }
  return warnings;
}

/** Аванс: процент от ставки, постоянная сумма или заработанное за первую половину. Больше, чем человек заработает за месяц, не дают. */
async function fillAdvance(tx: Db, p: Payroll): Promise<string[]> {
  const main = needMain();
  const rule = (await payRules(tx)).advance;
  const until = `${p.month}-${String(rule.day).padStart(2, '0')}`;
  // Кто не работал в первой половине, аванса не получает: зарабатывать он начал позже.
  const half = await salaries(tx, p.month, main, { companyId: p.companyId, until });
  const whole = await salaries(tx, p.month, main, { companyId: p.companyId });
  const chosen = await payouts(tx);
  const manual = new Map((await tx<{ user_id: string; manual: number }[]>`select user_id, manual from payroll_items where payroll_id = ${p.id} and manual is not null`).map((r) => [r.user_id, r.manual]));
  const warnings = [...half.warnings];
  await tx`delete from payroll_items where payroll_id = ${p.id}`;
  const rows = [];
  const teams = new Map((await tx<{ id: string; team_id: string | null }[]>`select id, team_id from users where id = any(${[...half.pay.keys()]}::uuid[])`).map((u) => [u.id, u.team_id]));
  for (const [userId, h] of half.pay) {
    const full = whole.pay.get(userId);
    const hours = h.hours.reduce((s, x) => s + (x.currency === h.baseCurrency ? x.amount : convertMinor(x.amount, x.currency, h.baseCurrency, rateNow(x.currency, h.baseCurrency) ?? 0)), 0);
    if (!full || (!h.days && !hours)) continue;
    let amount = h.base + hours;
    if (rule.mode === 'percent') amount = share(full.base, rule.percent);
    if (rule.mode === 'fixed') {
      const [from, rate] = [rule.currency ?? main, rateNow(rule.currency ?? main, h.baseCurrency)];
      if (rate === null) warnings.push(tr('Нет курса {from} к {to}, поэтому аванс этим сотрудникам не посчитан', { from, to: h.baseCurrency }));
      amount = Math.min(rate === null ? 0 : convertMinor(rule.amount, from, h.baseCurrency, rate), full.base + hours);
    }
    if (amount <= 0 && !manual.has(userId)) continue;
    const own = chosen.get(userId);
    const currency = own && isCurrency(own) ? own : h.baseCurrency;
    rows.push({ payroll_id: p.id, user_id: userId, team_id: teams.get(userId) ?? null, base_full: h.baseFull, base: amount, base_currency: h.baseCurrency, days: h.days, days_total: full.daysTotal, currency, manual: manual.get(userId) ?? null });
  }
  if (rows.length) await tx`insert into payroll_items ${tx(rows)}`;
  return [...new Set(warnings)];
}

/** Собирает ведомость или пересобирает, если она ещё не утверждена. */
export async function buildPayroll(tx: Db, month: string, userId: string | null, o: { requestId?: string | null; review?: boolean; existing?: 'refuse' | 'rebuild'; kind?: SheetKind; companyId?: string } = {}): Promise<Payroll> {
  needMain();
  await payQueue(tx);
  const kind = o.kind ?? 'salary';
  const companyId = o.companyId ?? (await tx<{ id: string }[]>`select main_company() as id`)[0].id;
  const name = sheetName({ kind, month });
  if (firstDay(month) > (await dayNow(tx))) throw bad(tr('{month} ещё не начался', { month: monthName(month) }));
  if (kind === 'advance') {
    if ((await payRules(tx)).advance.mode === 'off') throw conflict('Аванс не включён. Его правило выбирают в разделе «Финансы», «Настройки»');
    await needBeforeSalary(tx, month, companyId);
  }
  const [made] = await tx`insert into payrolls (month, kind, company_id, created_by, request_id) values (${firstDay(month)}, ${kind}, ${companyId}, ${userId}, ${o.requestId ?? null}) on conflict (month, kind, company_id) do nothing returning id`;
  const p = (await findPayroll(tx, { month, kind, companyId }, true))!;
  if (!made) {
    if (o.existing !== 'rebuild') throw conflict(tr('{name}: уже есть', { name }));
    needOpen(p);
  }
  if (userId) await tx`update payrolls set builders = array_append(builders, ${userId}::uuid) where id = ${p.id} and not ${userId}::uuid = any(builders)`;
  if (!made && o.requestId) await tx`update payrolls set request_id = coalesce(request_id, ${o.requestId}) where id = ${p.id}`;
  await fill(tx, p);
  if (o.review) await tx`update payrolls set status = 'review' where id = ${p.id}`;
  await audit(tx, { userId, action: made ? 'create' : 'rebuild', entity: 'payroll', entityId: p.id, title: name, data: o.requestId ? { requestId: o.requestId } : undefined });
  await changed(tx);
  return (await findPayroll(tx, { id: p.id }))!;
}
/** Ведомость p это аванс, который уже не заплатят: зарплата за тот же месяц утверждена без его вычета. */
export const lateAdvance = (db: Db) => db`(p.kind = 'advance' and p.status <> 'paid' and exists (select 1 from payrolls s where s.kind = 'salary' and s.month = p.month and s.company_id = p.company_id and s.status in ('approved', 'paid')))`;
/** Аванс вычитает только ведомость, утверждённая после него. Поэтому после неё аванс за тот же месяц не платят. */
async function needBeforeSalary(tx: Db, month: string, companyId: string): Promise<void> {
  const salary = await findPayroll(tx, { month, companyId });
  if (salary && !isOpen(salary)) throw conflict(tr('Ведомость за {month} уже утверждена, поэтому аванс за этот месяц не платят: вычесть его было бы не из чего', { month: monthName(month) }));
}
/** Компании, у которых в этом месяце есть кому платить. */
export async function companiesToPay(db: Db, month: string, only: string[] | null = null): Promise<string[]> {
  const main = needMain();
  const out: string[] = [];
  for (const { id } of await db<{ id: string }[]>`select id from companies where archived_at is null and ${only ? db`id = any(${only}::uuid[])` : db`true`} order by main desc, position, name`) {
    if ((await salaries(db, month, main, { companyId: id })).pay.size || (await freeCount(db, month, id)) || (await findPayroll(db, { month, companyId: id }))) out.push(id);
  }
  return out;
}

/** Часы, одобренные или исправленные после утверждения прошлой ведомости, сами в новую не попадут: об этом говорит предупреждение. */
async function lateHours(tx: Db, p: Payroll): Promise<string[]> {
  const source = hoursSource();
  if (!source) return [];
  // Исправить можно и более старый месяц, если так решила компания. О нём напоминает только ведомость, следующая за исправлением.
  const back = Math.max(1, await choiceOf(tx, 'timeBack'));
  const before = firstDay(addMonths(p.month, -1));
  const sheets = await tx<{ id: string; month: string; since: Date | null }[]>`select p.id, p.month, case when p.month < ${before} then coalesce((select x.approved_at from payrolls x where x.month = ${before} and x.kind = 'salary' and x.company_id = p.company_id), p.approved_at) end as since
    from payrolls p where p.month between ${firstDay(addMonths(p.month, -back))} and ${before} and p.kind = 'salary' and p.company_id = ${p.companyId} and p.status in ('approved', 'paid')`;
  const out: { name: string; month: string; text: string }[] = [];
  for (const x of sheets) {
    const month = x.month.slice(0, 7);
    // Часов могло не быть вовсе, тогда их нет и в строке ведомости: сверяем с тем, что вышло бы сейчас.
    const { pay } = await salaries(tx, month, needMain(), { companyId: p.companyId });
    const paid = new Map((await tx<{ user_id: string; hours: HoursPay[] }[]>`select user_id, hours from payroll_items where payroll_id = ${x.id}`).map((i) => [i.user_id, i.hours]));
    const late = x.since && new Set((await tx<{ user_id: string }[]>`select distinct user_id from work_approvals where date_trunc('month', day) = ${x.month} and at > ${x.since}`).map((w) => w.user_id));
    const people = await tx<{ id: string; name: string }[]>`select id, name from users where id = any(${[...new Set([...pay.keys(), ...paid.keys()])]}::uuid[])`;
    for (const u of people) {
      if (late && !late.has(u.id)) continue;
      const was = paid.get(u.id) ?? [];
      const now = pay.get(u.id)?.hours;
      let n = 0;
      if (now) n = now.reduce((s, h) => s + h.hours, 0) - was.reduce((s, h) => s + h.hours, 0);
      else for (const h of was) n += (await source(tx, u.id, h.from, h.to)).hours - h.hours;
      const about = { name: u.name, month: monthName(x.month), n: Math.abs(n) };
      if (n > 0.004) out.push({ name: u.name, month: x.month, text: tr('{name}: за {month} одобрено ещё {n} ч после утверждения той ведомости. Доначислите их вручную', about) });
      if (n < -0.004) out.push({ name: u.name, month: x.month, text: tr('{name}: за {month} оплачено на {n} ч больше, чем одобрено сейчас: часы исправили после утверждения той ведомости', about) });
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name) || a.month.localeCompare(b.month)).map((x) => x.text);
}

// ——— Правила компании ———

export type FinalPay = 'separate' | 'payroll';
export interface AdvanceRule {
  /** off: авансов нет. percent: доля ставки. fixed: всем одна сумма. days: заработанное за первую половину. */
  mode: 'off' | 'percent' | 'fixed' | 'days';
  percent: number;
  amount: number;
  currency: string | null;
  /** По какой день считается первая половина. */
  day: number;
}
export interface PayRules {
  finalPay: FinalPay;
  advance: AdvanceRule;
}
export async function payRules(db: Db): Promise<PayRules> {
  const [r] = await db<{ value: Partial<PayRules> }[]>`select value from settings where key = 'payroll'`;
  return { finalPay: r?.value.finalPay === 'payroll' ? 'payroll' : 'separate', advance: { mode: 'off', percent: 40, amount: 0, currency: null, day: 15, ...r?.value.advance } };
}
export const finalPay = async (db: Db): Promise<FinalPay> => (await payRules(db)).finalPay;

/** Добавленное начисление сразу попадает в открытую ведомость своего месяца. */
export async function attach(tx: Db, p: Payroll, accrualId: string, userId: string): Promise<void> {
  needOpen(p);
  await tx`update accruals set payroll_id = ${p.id} where id = ${accrualId}`;
  const main = needMain();
  await tx`insert into payroll_items (payroll_id, user_id, team_id, base_currency, currency)
    select ${p.id}, u.id, u.team_id, ${main}, coalesce((select currency from payout_currencies where user_id = u.id), ${main}) from users u where u.id = ${userId} on conflict do nothing`;
  await tx`update payrolls set rev = rev + 1 where id = ${p.id}`;
}
/** Валюта выплаты, а у аванса ещё и сумма. manual null: снова по правилу. */
export async function setPayout(tx: Db, p: Payroll, userId: string, o: { currency?: string; manual?: number | null }): Promise<void> {
  needOpen(p);
  const [item] = await tx<{ currency: string }[]>`select currency from payroll_items where payroll_id = ${p.id} and user_id = ${userId} for update`;
  if (!item) throw missing('Этого сотрудника в ведомости нет');
  if (o.currency && o.currency !== item.currency) {
    await tx`update payroll_items set currency = ${o.currency}, manual = null where payroll_id = ${p.id} and user_id = ${userId}`;
    await tx`insert into payout_currencies (user_id, currency) values (${userId}, ${o.currency}) on conflict (user_id) do update set currency = excluded.currency`;
  }
  if (o.manual !== undefined) {
    if (p.kind !== 'advance') throw bad('Сумму зарплаты меняют начислением: премией, штрафом или доплатой');
    await tx`update payroll_items set manual = ${o.manual} where payroll_id = ${p.id} and user_id = ${userId}`;
  }
  await touchOpen(tx, [userId]);
}

// ——— Расчёт ———

/** Люди ведомости с расчётом. У утверждённой берутся записанные суммы, у открытой считаются по курсу сейчас. */
export async function loadItems(db: Db, p: Payroll): Promise<Item[]> {
  const main = mainCurrency();
  const open = isOpen(p);
  const salary = p.kind === 'salary';
  const [items, sums] = await Promise.all([
    db`select i.* from payroll_items i join users u on u.id = i.user_id where i.payroll_id = ${p.id} order by u.name ${byAlphabet(db)}`,
    open && salary ? db`select user_id, kind, coalesce(currency, ${main}) as currency, sum(amount) as amount, count(*) as n from accruals where payroll_id = ${p.id} group by 1, 2, 3 order by 3` : [],
  ]);
  const ids = items.map((i) => i.user_id as string);
  const [rules, debts] = open && salary ? await Promise.all([rulesFor(db, { month: p.month, companyId: p.companyId, userIds: ids }), debtsOf(db, ids, p.month)]) : [null, null];
  const ORDER: Line['kind'][] = ['salary', 'hours', 'advance', 'base', 'task', 'percent', 'bonus', 'penalty'];
  return items.map((i): Item => {
    const base = { userId: i.user_id, teamId: i.team_id, baseFull: i.base_full, base: i.base, baseCurrency: i.base_currency, days: i.days, daysTotal: i.days_total, currency: i.currency, manual: i.manual !== null };
    if (i.lines) return { ...base, lines: i.lines, slip: i.slip ?? plainSlip(i.total), total: i.total, main: i.main_total, gaps: [] };
    const line = (kind: Line['kind'], currency: string, amount: number, count: number): Line => {
      const rate = rateNow(currency, i.currency);
      return { kind, currency, amount, count, rate, paid: rate === null ? null : convertMinor(amount, currency, i.currency, rate) };
    };
    const lines = !salary ? [i.manual === null ? line('advance', i.base_currency, i.base, 1) : line('advance', i.currency, i.manual, 1)] : [
      ...(i.base > 0 ? [line('salary', i.base_currency, i.base, 1)] : []),
      ...(i.hours as HoursPay[]).map((h) => ({ ...line('hours', h.currency, h.amount, 1), hours: h.hours, price: h.price })),
      ...sums.filter((s) => s.user_id === i.user_id).map((s) => line(s.kind, s.currency, Number(s.amount), Number(s.n))),
    ].sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));
    const gaps = lines.filter((l) => l.paid === null).map((l) => tr('{currency} к {currency2}', { currency: l.currency, currency2: i.currency }));
    const sum = (list: Line[]) => list.reduce((s, l) => s + (l.paid ?? 0), 0);
    const slip = gaps.length ? null : !salary ? plainSlip(sum(lines)) : calcSlip({ accrued: sum(lines), salary: sum(lines.filter((l) => l.kind === 'salary' || l.kind === 'hours')), currency: i.currency, rules: rules!.get(i.user_id) ?? [], debts: debts!.get(i.user_id) ?? [], rate: rateNow });
    gaps.push(...(slip?.missing ?? []));
    const rate = main && rateNow(i.currency, main);
    if (main && rate === null) gaps.push(tr('{currency} к {main}', { currency: i.currency, main }));
    const total = !slip || slip.missing.length ? null : slip.total;
    return { ...base, lines, slip: total === null ? null : slip, total, main: total === null || !main || !rate ? null : convertMinor(total, i.currency, main, rate), gaps: [...new Set(gaps)] };
  });
}
export const sumMain = (items: Item[]): number | null => (items.some((i) => i.main === null) ? null : items.reduce((s, i) => s + i.main!, 0));
/** Каких курсов не хватает: понятный текст вместо пустой суммы. */
export const missingRates = (items: Item[]): string[] => [...new Set(items.flatMap((i) => i.gaps))];

// ——— Переходы ———

export async function toReview(tx: Db, p: Payroll, userId: string): Promise<void> {
  if (p.status !== 'draft') throw conflict('На проверку отправляют только черновик ведомости');
  await tx`update payrolls set status = 'review', rev = rev + 1 where id = ${p.id}`;
  await audit(tx, { userId, action: 'review', entity: 'payroll', entityId: p.id, title: sheetName(p) });
  const self = await choiceOf(tx, 'payrollSelf');
  const people = (await holders(tx, 'payroll_approve', p.companyId)).filter((id) => id !== userId && (self || !p.builders.includes(id)));
  await notify(tx, people, p.kind === 'advance' ? phrase('Аванс за {month} ждёт утверждения', { month: monthName(p.month) }) : phrase('Ведомость за {month} ждёт утверждения', { month: monthName(p.month) }), linkOf(p), 'approval');
  if (p.kind === 'salary') {
    const leads = (await tx<{ id: string }[]>`select distinct t.lead_id as id from payroll_items i join teams t on t.id = i.team_id where i.payroll_id = ${p.id} and t.lead_id is not null and t.archived_at is null`).map((r) => r.id);
    await notify(tx, leads.filter((id) => !people.includes(id) && id !== userId), phrase('Проверьте премии и штрафы команды за {month}', { month: monthName(p.month) }), linkOf(p));
  }
  await changed(tx);
}
/** Может ли человек вернуть уже утверждённую ведомость. Решает компания: «Можно ли вернуть утверждённую ведомость?». */
export async function mayReturn(db: Db, a: Access, companyId: string): Promise<boolean> {
  const who = await choiceOf(db, 'payrollReturn');
  const has = (cap: 'payroll_approve' | 'payroll_prepare') => { const open = companiesOf(a, [cap]); return can(a, cap) && (!open || open.includes(companyId)); };
  return who !== 'no' && (has('payroll_approve') || (who === 'both' && has('payroll_prepare')));
}
/** Снимает всё, что записало утверждение: вычтенные авансы, удержания, перенесённый остаток, суммы и курсы. */
async function undoApproval(tx: Db, p: Payroll, userId: string): Promise<void> {
  if (p.status === 'paid') throw conflict('Эта ведомость уже выплачена. Сначала отмените операцию выплаты');
  const u = await loadUser(tx, userId);
  if (!u || !(await mayReturn(tx, u.access, p.companyId))) throw u ? ruleSays(u.access, 'payrollReturn', 'Утверждённую ведомость вам не вернуть') : forbidden();
  const moved = await tx<{ id: string; user_id: string; payroll_id: string | null; month: string | null; status: Status | null; settled: boolean }[]>`select a.id, a.user_id, a.payroll_id, to_char(p.month, 'YYYY-MM') as month, p.status, ${settled(tx)} as settled
    from accruals a left join payrolls p on p.id = a.payroll_id where a.from_payroll = ${p.id} for update of a`;
  const used = moved.find((x) => x.settled || (x.status && !isOpen({ status: x.status })));
  if (used) throw conflict(used.settled ? 'Остаток из этой ведомости уже вычли в расчёте при увольнении. Сначала отмените тот расчёт' : tr('Остаток из этой ведомости уже вычли в ведомости за {month}. Сначала верните её', { month: monthName(used.month!) }));
  await tx`delete from accruals where id = any(${moved.map((x) => x.id)}::uuid[])`;
  await dropEmpty(tx, moved);
  await dropReturns(tx, p.id);
  await dropWithheld(tx, p.id);
  const people = await tx<{ user_id: string }[]>`update payroll_items set lines = null, slip = null, total = null, main_total = null where payroll_id = ${p.id} returning user_id`;
  await tx`update payrolls set approved_by = null, approved_at = null, rates = null where id = ${p.id}`;
  // Долги людей снова прежние, значит, и в соседних открытых ведомостях другие суммы.
  await touchOpen(tx, people.map((x) => x.user_id));
}
/** Без ставки и начислений человеку в открытой ведомости делать нечего. */
export async function dropEmpty(tx: Db, list: { payroll_id: string | null; user_id: string }[]): Promise<void> {
  for (const x of list) if (x.payroll_id) await tx`delete from payroll_items i where i.payroll_id = ${x.payroll_id} and i.user_id = ${x.user_id} and i.base = 0 and i.hours = '[]' and not exists (select 1 from accruals a where a.payroll_id = i.payroll_id and a.user_id = i.user_id)`;
}
export async function toDraft(tx: Db, p: Payroll, userId: string, comment: string): Promise<void> {
  if (p.status === 'draft') throw conflict('Эта ведомость и так на доработке');
  if (p.status !== 'review') await undoApproval(tx, p, userId);
  await tx`update payrolls set status = 'draft', rev = rev + 1 where id = ${p.id}`;
  await audit(tx, { userId, action: 'send_back', entity: 'payroll', entityId: p.id, title: sheetName(p), data: { comment, ...(p.status === 'approved' ? { approved: true } : {}) } });
  await notify(tx, p.builders.filter((id) => id !== userId), phrase('Ведомость за {month} вернули на доработку: {comment}', { month: monthName(p.month), comment }), linkOf(p), 'returned');
  await changed(tx);
}

/** Фиксирует суммы, курсы, удержания и вычтенный аванс. После этого новые курсы и начисления на ведомость не влияют. */
export async function approvePayroll(tx: Db, p: Payroll, approverId: string): Promise<void> {
  const approver = await loadUser(tx, approverId);
  if (!approver || !can(approver.access, 'payroll_approve')) throw forbidden(approver ? tr('Ведомость утверждает сотрудник с правом «Утверждать выплату зарплат», а у {name} его нет', { name: approver.name }) : tr('Ведомость утверждает сотрудник с правом «Утверждать выплату зарплат»'));
  const open = companiesOf(approver.access, ['payroll_approve']);
  if (open && !open.includes(p.companyId)) throw forbidden('Финансы этой компании вам не открыты');
  const { payrollSelf, payMinus } = await loadChoices(tx);
  if (p.builders.includes(approverId) && !payrollSelf) throw ruleSays(approver.access, 'payrollSelf', 'Ведомость утверждает не тот, кто её собирал');
  if (p.status === 'draft') throw conflict('Сначала отправьте ведомость на проверку');
  needOpen(p);
  if (p.kind === 'advance') await needBeforeSalary(tx, p.month, p.companyId);
  const items = await loadItems(tx, p);
  if (!items.length) throw bad('В ведомости никого нет');
  const gaps = missingRates(items);
  if (gaps.length) throw bad(tr('Нет курса {list}. Добавьте его в разделе «Финансы», «Курсы»', { list: gaps.join(', ') }));
  const minus = items.filter((i) => i.total! < 0);
  if (minus.length && payMinus === 'stop') {
    const names = await tx<{ name: string }[]>`select name from users where id = any(${minus.map((i) => i.userId)}::uuid[])`;
    throw bad(tr('Штрафы больше заработка: {list}. Поправьте начисления', { list: names.map((n) => n.name).join(', ') }) + ruleHint(approver.access, 'payMinus'));
  }
  for (const i of minus) {
    i.slip = { ...i.slip!, over: { amount: -i.total!, next: payMinus === 'next' }, total: 0 };
    if (payMinus === 'next') await carryOver(tx, p, i, approverId);
    [i.total, i.main] = [0, 0];
  }
  const main = needMain();
  const codes = [...new Set(items.flatMap((i) => [i.currency, ...i.lines.map((l) => l.currency), ...[...i.slip!.withheld, ...i.slip!.advances, ...i.slip!.contributions].map((x) => x.ownCurrency)]))].filter((c) => c !== main);
  const rates = { main, at: new Date().toISOString(), prices: Object.fromEntries(codes.map((c) => [c, rateNow(c, main)])) };
  for (const i of items) {
    await tx`update payroll_items set lines = ${tx.json(i.lines as never)}, slip = ${tx.json(i.slip as never)}, total = ${i.total}, main_total = ${i.main} where payroll_id = ${p.id} and user_id = ${i.userId}`;
    await recordReturns(tx, i.slip!.advances, { payrollId: p.id });
    await recordWithheld(tx, i.userId, i.slip!, { payrollId: p.id });
  }
  await tx`update payrolls set status = 'approved', rev = rev + 1, approved_by = ${approverId}, approved_at = now(), rates = ${tx.json(rates as never)} where id = ${p.id}`;
  // В соседней открытой ведомости стало меньше долга, значит, другая сумма.
  await touchOpen(tx, items.filter((i) => i.slip!.advances.length || i.slip!.withheld.length).map((i) => i.userId));
  await audit(tx, { userId: approverId, action: 'approve', entity: 'payroll', entityId: p.id, title: sheetName(p), data: { total: sumMain(items), rates } });
  // Если дальше ведомость ведёт процесс, о выплате он напомнит своей задачей.
  if (!p.requestId) await notify(tx, (await holders(tx, 'finance_operate', p.companyId)).filter((id) => id !== approverId), p.kind === 'advance' ? phrase('Аванс за {month} утверждён, можно выплачивать', { month: monthName(p.month) }) : phrase('Ведомость за {month} утверждена, можно выплачивать', { month: monthName(p.month) }), linkOf(p), 'task');
  await changed(tx);
}

/** Остаток, который не поместился в зарплату, становится штрафом следующего месяца. */
async function carryOver(tx: Db, p: Payroll, i: Item, by: string): Promise<void> {
  const month = addMonths(p.month, 1);
  const id = await addAccrual(tx, { userId: i.userId, kind: 'penalty', amount: i.total!, currency: i.currency, date: firstDay(month), comment: tr('Остаток с {month}: штрафы были больше заработка', { month: monthName(p.month) }), createdBy: by, fromPayroll: p.id });
  const next = await findPayroll(tx, { month, companyId: await payerOf(tx, i.userId, month) }, true);
  if (next && isOpen(next)) await attach(tx, next, id, i.userId);
}

/** Статья зарплаты. В системе, которую начали с пустого места, её ещё нет: берём созданную вручную с тем же названием или заводим. */
export async function salaryCategory(tx: Db): Promise<string> {
  await tx`select pg_advisory_xact_lock(715051)`;
  const [c] = await tx<{ id: string; key: string | null }[]>`select id, key from categories where key = 'salary' or (kind = 'expense' and lower(name) in ('зарплата', lower(${tr('Зарплата')})) and archived_at is null and key is null) order by key nulls last limit 1`;
  if (c?.key) return c.id;
  const [r] = c ? await tx<{ id: string }[]>`update categories set key = 'salary' where id = ${c.id} returning id` : await tx<{ id: string }[]>`insert into categories (key, name, kind) values ('salary', ${tr('Зарплата')}, 'expense') returning id`;
  await changed(tx, true);
  return r.id;
}
/** Компания платит только со своих счетов. Указан чужой: берём её счёт для зарплаты из справочника компаний. */
export async function accountFor(tx: Db, companyId: string, accountId: string): Promise<string> {
  const [a] = await tx<{ company_id: string }[]>`select company_id from accounts where id = ${accountId}`;
  if (!a) throw missing('Такого счёта нет');
  if (a.company_id === companyId) return accountId;
  const [c] = await tx<{ name: string; pay_account_id: string | null }[]>`select name, pay_account_id from companies where id = ${companyId}`;
  if (!c?.pay_account_id) throw conflict(tr('Сотруднику платит компания «{name}», а счёт принадлежит другой. Выберите её счёт или укажите счёт для зарплаты: «Финансы», «Настройки», «Наши компании»', { name: c?.name ?? '' }));
  return c.pay_account_id;
}

/** Проводит один расход на всю ведомость и по расходу на взносы. Строка ведомости заблокирована, поэтому второй раз не пройдёт. */
export async function payPayroll(tx: Db, p: Payroll, o: { accountId: string; date?: string; userId: string | null; requestId?: string | null }): Promise<string | null> {
  if (p.status === 'paid') throw conflict('Эта ведомость уже выплачена');
  if (p.status !== 'approved') throw conflict('Сначала ведомость нужно утвердить');
  const [account] = await tx<{ company_id: string }[]>`select company_id from accounts where id = ${o.accountId}`;
  if (!account) throw missing('Такого счёта нет');
  if (account.company_id !== p.companyId) throw conflict('Зарплату платят со счёта той компании, чья это ведомость');
  if (p.kind === 'advance') await needBeforeSalary(tx, p.month, p.companyId);
  const items = await loadItems(tx, p);
  const date = o.date ?? (await dayNow(tx));
  const main = p.rates!.main;
  // Когда всем платят в одной валюте, расход записывается ровно в ней, без лишнего пересчёта.
  const single = new Set(items.filter((i) => i.total).map((i) => i.currency));
  const [currency, amount] = single.size === 1 ? [[...single][0], items.reduce((s, i) => s + i.total!, 0)] : [main, sumMain(items)!];
  // Всё заработанное могло уйти на вычет аванса: тогда платить нечего, но месяц закрыт.
  const covered = amount === 0 && items.some((i) => i.slip!.advances.length || i.slip!.withheld.length || i.slip!.over);
  if (amount <= 0 && !covered) throw bad('Выплачивать нечего: сумма ведомости нулевая');
  const requestId = o.requestId ?? p.requestId;
  const operationId = amount
    ? await postOperation(tx, { kind: 'expense', date, accountId: o.accountId, amount, currency, categoryId: await salaryCategory(tx), requestId, comment: p.kind === 'advance' ? tr('Аванс за {month}', { month: monthName(p.month) }) : tr('Зарплата за {month}', { month: monthName(p.month) }), userId: o.userId })
    : null;
  const price = (code: string) => (code === main ? 1 : p.rates!.prices[code]);
  const contributions = await postContributions(tx, items.map((i) => ({ slip: i.slip!, toMain: (x) => (i.currency === main ? x.amount : convertMinor(x.amount, i.currency, main, price(i.currency))) })), { accountId: o.accountId, date, requestId, userId: o.userId, comment: tr('Взносы за {month}', { month: monthName(p.month) }) });
  await tx`update payrolls set status = 'paid', rev = rev + 1, paid_at = now(), operation_id = ${operationId}, contribution_ops = ${contributions}::uuid[] where id = ${p.id}`;
  if (p.kind === 'advance') {
    const paid = items.filter((i) => i.total);
    await tx`insert into advances ${tx(paid.map((i) => ({ user_id: i.userId, company_id: p.companyId, amount: i.total!, currency: i.currency, date, month: firstDay(p.month), payroll_id: p.id, operation_id: operationId!, created_by: o.userId })))}`;
    await touchOpen(tx, paid.map((i) => i.userId));
  }
  await audit(tx, { userId: o.userId, action: 'pay', entity: 'payroll', entityId: p.id, title: sheetName(p), data: { operationId, contributions, amount: formatMoney(amount, currency) } });
  for (const i of items) if (i.total) await notify(tx, [i.userId], p.kind === 'advance' ? phrase('Аванс за {month} выплачен: {sum}', { month: monthName(p.month), sum: formatMoney(i.total, i.currency) }) : phrase('Зарплата за {month} выплачена: {sum}', { month: monthName(p.month), sum: formatMoney(i.total, i.currency) }), '/finance/mine');
  await changed(tx);
  return operationId;
}
/** Расход отменили: ведомость снова утверждена и ждёт выплаты. Отдаёт остальные расходы этой же выплаты: их нужно отменить вместе. */
export async function payrollUnpaid(tx: Db, operationId: string, userId: string, reason: string): Promise<string[]> {
  const [row] = await tx`select * from payrolls where status = 'paid' and (operation_id = ${operationId} or ${operationId}::uuid = any(contribution_ops)) for update`;
  if (!row) return [];
  const p = toPayroll(row);
  await tx`update payrolls set status = 'approved', rev = rev + 1, paid_at = null, operation_id = null, contribution_ops = '{}' where id = ${p.id}`;
  await audit(tx, { userId, action: 'unpay', entity: 'payroll', entityId: p.id, title: sheetName(p), data: { reason } });
  return [p.operationId, ...p.contributionOps].filter((id): id is string => !!id && id !== operationId);
}
export const previousMonth = async (db: Db): Promise<string> => addMonths((await dayNow(db)).slice(0, 7), -1);
