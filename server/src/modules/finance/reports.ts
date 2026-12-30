// Бюджет, движение денег, курсовая разница и сводка раздела.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { byAlphabet } from '../../core/lang.ts';
import { read } from '../../core/read.ts';
import { live, tr } from '@crm/shared/i18n';
import { mainCurrency } from '@crm/shared/money';
import { can, companiesOf } from '@crm/shared/rights';
import { need, needCompany, type SessionUser } from '../../core/access.ts';
import { choiceOf } from '../../core/choices.ts';
import { bad, conflict, missing } from '../../core/errors.ts';
import { audit } from '../../core/events.ts';
import { dayNow } from '../../core/day.ts';
import type { Db } from '../../db.ts';
import { loadAccounts } from './books.ts';
import { lateAdvance } from './payroll.ts';
import { addMonths, amountText, changed, companyFilter, firstDay, inCompanies, lastDay, LOOK, minor, MONEY, month, monthName, narrow, needMain, needMoney, PAY, pickCompanies, seesPay, sendSheets, type Column } from './common.ts';

/** companies: по каким компаниям считать, null: по всем. План нескольких компаний складывается. */
async function budget(db: Db, m: string, companies: string[] | null) {
  const list = await db`
    select c.id, c.name, c.kind, c.parent_id, c.archived_at, b.amount as plan, coalesce(f.fact, 0) as fact, coalesce(f.missing, 0) as missing
    from categories c left join (select category_id, sum(amount) as amount from budgets where month = ${firstDay(m)} and ${inCompanies(db, companies, db`company_id`)} group by 1) b on b.category_id = c.id
    left join (select o.category_id, sum(o.main_amount) as fact, count(*) filter (where o.main_amount is null) as missing from operations o join accounts a on a.id = o.account_id
      where o.cancelled_at is null and o.date between ${firstDay(m)} and ${lastDay(m)} and ${inCompanies(db, companies, db`a.company_id`)} group by 1) f on f.category_id = c.id
    where c.archived_at is null or b.amount is not null or f.category_id is not null
    order by c.kind desc, c.name ${byAlphabet(db)}`;
  return { month: m, currency: mainCurrency(), items: list.map((c) => ({ id: c.id as string, name: c.name as string, kind: c.kind as 'income' | 'expense', parentId: c.parent_id as string | null, archived: !!c.archived_at, plan: c.plan === null ? null : Number(c.plan), fact: Number(c.fact), missing: Number(c.missing) })) };
}

const BY = live({ category: 'Статья', team: 'Команда', project: 'Проект' } as const);
async function cashflow(db: Db, from: string, to: string, by: keyof typeof BY, companies: string[] | null) {
  const months: string[] = [];
  for (let m = from; m <= to; m = addMonths(m, 1)) months.push(m);
  if (!months.length) throw bad('Начало периода позже конца');
  if (months.length > 36) throw bad('Выберите период не длиннее трёх лет');
  const [start, end] = [firstDay(from), lastDay(to)];
  const group = db(`${by}_id`);
  const mine = inCompanies(db, companies, db`a.company_id`);
  const [cells, flows, before, between] = await Promise.all([
    db`select to_char(o.date, 'YYYY-MM') as month, o.kind, o.${group} as id, coalesce(sum(o.main_amount), 0) as main, count(*) filter (where o.main_amount is null) as missing
      from operations o join accounts a on a.id = o.account_id where o.cancelled_at is null and o.kind <> 'transfer' and o.date between ${start} and ${end} and ${mine} group by 1, 2, 3`,
    db`with moves as (
        select o.date, a.currency, o.kind, o.amount from operations o join accounts a on a.id = o.account_id where o.cancelled_at is null and ${mine}
        union all select o.date, a.currency, 'arrival', o.to_amount from operations o join accounts a on a.id = o.to_account_id where o.cancelled_at is null and ${mine})
      select to_char(date, 'YYYY-MM') as month, currency, kind, sum(amount) as amount from moves where date between ${start} and ${end} group by 1, 2, 3`,
    loadAccounts(db, { before: start, companies }),
    // Переводы своим же компаниям за пределами отчёта: для него это ни доход, ни расход, но деньги пришли или ушли.
    companies ? db`select to_char(o.date, 'YYYY-MM') as month, (${mine}) as out, coalesce(sum(o.main_amount), 0) as main, count(*) filter (where o.main_amount is null) as missing
      from operations o join accounts a on a.id = o.account_id join accounts b on b.id = o.to_account_id
      where o.cancelled_at is null and o.date between ${start} and ${end} and (${mine}) <> (${inCompanies(db, companies, db`b.company_id`)}) group by 1, 2` : [],
  ]);
  const table = { category: 'categories', team: 'teams', project: 'projects' }[by];
  const names = new Map((await db`select id, name from ${db(table)}`).map((r) => [r.id as string, r.name as string]));
  const rows = new Map<string, { id: string | null; name: string; kind: 'income' | 'expense'; values: number[]; total: number; missing: number }>();
  const income = months.map(() => 0);
  const expense = months.map(() => 0);
  for (const c of cells) {
    const key = `${c.kind}:${c.id}`;
    const row = rows.get(key) ?? { id: c.id, name: c.id ? (names.get(c.id) ?? tr('Удалено')) : { category: tr('Без статьи'), team: tr('Без команды'), project: tr('Без проекта') }[by], kind: c.kind, values: months.map(() => 0), total: 0, missing: 0 };
    const i = months.indexOf(c.month);
    row.values[i] += Number(c.main);
    row.total += Number(c.main);
    row.missing += Number(c.missing);
    (c.kind === 'income' ? income : expense)[i] += Number(c.main);
    rows.set(key, row);
  }
  const codes = [...new Set([...before.map((a) => a.currency), ...flows.map((f) => f.currency as string)])].sort();
  const currencies = codes.map((currency) => {
    const opening = before.filter((a) => a.currency === currency).reduce((s, a) => s + a.balance, 0);
    const pick = (kind: string) => months.map((m) => flows.filter((f) => f.currency === currency && f.kind === kind && f.month === m).reduce((s, f) => s + Number(f.amount), 0));
    const [inc, exp, out, arrival] = ['income', 'expense', 'transfer', 'arrival'].map(pick);
    let at = opening;
    const closing = months.map((_, i) => (at += inc[i] - exp[i] - out[i] + arrival[i]));
    return { currency, opening, income: inc, expense: exp, transfers: months.map((_, i) => arrival[i] - out[i]), closing };
  }).filter((c) => c.opening || c.closing.some(Boolean) || c.income.some(Boolean) || c.expense.some(Boolean));
  const own = (out: boolean) => months.map((m) => Number(between.find((x) => x.month === m && x.out === out)?.main ?? 0));
  const list = [...rows.values()].sort((a, b) => (a.kind === b.kind ? b.total - a.total : a.kind === 'income' ? -1 : 1));
  return { months, by, currency: mainCurrency(), rows: list, income, expense, net: months.map((_, i) => income[i] - expense[i]), missing: list.reduce((s, r) => s + r.missing, 0) + between.reduce((s, r) => s + Number(r.missing), 0), currencies, between: between.length ? { arrived: own(false), sent: own(true) } : null };
}

export default async function reports(app: FastifyInstance) {
  const { sql } = app;

  // ——— Бюджет ———

  app.get('/finance/budget', async (req) => {
    const u = needMoney(req);
    const q = read(companyFilter.extend({ month }), req.query);
    return budget(sql, q.month, pickCompanies(u, MONEY, q.company));
  });
  /** План всегда чей-то: пока компания одна, это она, а из нескольких её нужно выбрать. */
  const planOwner = async (tx: Db, u: SessionUser, companyId?: string): Promise<string> => {
    if (companyId) {
      needCompany(u, companyId, 'finance_settings');
      return companyId;
    }
    const list = await tx<{ id: string }[]>`select id from companies where archived_at is null and ${inCompanies(tx, companiesOf(u.access, ['finance_settings']), tx`id`)} limit 2`;
    if (list.length !== 1) throw bad('Выберите компанию, чей это план', { company: 'Выберите компанию' });
    return list[0].id;
  };
  app.put('/finance/budget', async (req) => {
    const u = need(req, 'finance_settings');
    const b = read(companyFilter.extend({ month, categoryId: z.guid(), amount: amountText.nullable() }), req.body);
    const amount = b.amount === null || b.amount === '' ? null : minor(b.amount, needMain(), 'amount', { zero: true });
    await sql.begin(async (tx) => {
      const owner = await planOwner(tx, u, b.company);
      const [c] = await tx`select name from categories where id = ${b.categoryId} for share`;
      if (!c) throw missing('Такой статьи нет');
      const [old] = await tx`select amount from budgets where month = ${firstDay(b.month)} and category_id = ${b.categoryId} and company_id = ${owner} for update`;
      if (amount === null) await tx`delete from budgets where month = ${firstDay(b.month)} and category_id = ${b.categoryId} and company_id = ${owner}`;
      else await tx`insert into budgets (month, category_id, company_id, amount) values (${firstDay(b.month)}, ${b.categoryId}, ${owner}, ${amount}) on conflict (month, category_id, company_id) do update set amount = excluded.amount`;
      await audit(tx, { userId: u.id, action: 'change', entity: 'budget', entityId: b.categoryId, title: tr('Бюджет: {name}, {month}', { name: c.name, month: monthName(b.month) }), data: { before: old?.amount ?? null, after: amount, companyId: owner } });
      await changed(tx);
    });
    return { ok: true };
  });
  /** Берёт план прошлого месяца. Уже заполненные статьи не трогает. */
  app.post('/finance/budget/copy', async (req) => {
    const u = need(req, 'finance_settings');
    const b = read(companyFilter.extend({ month }), req.body);
    const from = addMonths(b.month, -1);
    const mine = inCompanies(sql, pickCompanies(u, ['finance_settings'], b.company), sql`b.company_id`);
    return sql.begin(async (tx) => {
      const [any] = await tx`select 1 from budgets b where b.month = ${firstDay(from)} and ${mine} limit 1`;
      if (!any) throw conflict(tr('За {month} плана нет, копировать нечего', { month: monthName(from) }));
      const done = await tx`insert into budgets (month, category_id, company_id, amount) select ${firstDay(b.month)}, b.category_id, b.company_id, b.amount from budgets b join categories c on c.id = b.category_id
        where b.month = ${firstDay(from)} and c.archived_at is null and ${mine} on conflict do nothing returning category_id`;
      await audit(tx, { userId: u.id, action: 'change', entity: 'budget', title: tr('Бюджет на {month} скопирован', { month: monthName(b.month) }), data: { from, copied: done.length } });
      await changed(tx);
      return { copied: done.length };
    });
  });

  // ——— Движение денег ———

  const range = companyFilter.extend({ from: month, to: month, by: z.enum(['category', 'team', 'project']).default('category') });
  app.get('/finance/cashflow', async (req) => {
    const u = needMoney(req);
    const q = read(range, req.query);
    return cashflow(sql, q.from, q.to, q.by, pickCompanies(u, MONEY, q.company));
  });
  app.get('/finance/cashflow/export', async (req, reply) => {
    const u = needMoney(req);
    const q = read(range, req.query);
    const r = await cashflow(sql, q.from, q.to, q.by, pickCompanies(u, MONEY, q.company));
    await audit(sql, { userId: u.id, action: 'export', entity: 'report', title: tr('Движение денег'), data: q });
    type Line = { name: string; kind: string; values: number[]; total: number | null };
    const sum = (v: number[]) => v.reduce((a, b) => a + b, 0);
    const lines: Line[] = [
      ...r.rows.map((x) => ({ name: x.name, kind: x.kind === 'income' ? tr('Доход') : tr('Расход'), values: x.values, total: x.total })),
      { name: tr('Всего доходов'), kind: '', values: r.income, total: sum(r.income) }, { name: tr('Всего расходов'), kind: '', values: r.expense, total: sum(r.expense) }, { name: tr('Разница'), kind: '', values: r.net, total: sum(r.net) },
      ...(r.between ? [{ name: tr('Пришло от своих компаний'), kind: '', values: r.between.arrived, total: sum(r.between.arrived) }, { name: tr('Ушло своим компаниям'), kind: '', values: r.between.sent, total: sum(r.between.sent) }] : []),
    ];
    const cols = <T extends { values: number[] }>(money: (x: T) => string | null): Column<T>[] => r.months.map((m, i) => ({ name: monthName(m), width: 17, money, get: (x) => x.values[i] }));
    const note = r.missing ? tr('. Не вошло операций без курса: {missing}', { missing: r.missing }) : '';
    const flat = r.currencies.flatMap((c) => [
      { currency: c.currency, name: tr('Остаток на начало'), values: r.months.map((_, i) => (i ? c.closing[i - 1] : c.opening)) }, { currency: c.currency, name: tr('Доходы'), values: c.income }, { currency: c.currency, name: tr('Расходы'), values: c.expense },
      { currency: c.currency, name: tr('Переводы между счетами'), values: c.transfers }, { currency: c.currency, name: tr('Остаток на конец'), values: c.closing },
    ]);
    return sendSheets(reply, tr('Движение денег {from} {to}', { from: q.from, to: q.to }), [
      { name: r.currency ? tr('Итог в {currency}', { currency: r.currency }) : tr('Итог в основной валюте'), columns: [{ name: `${BY[q.by]}${note}`, width: 34, get: (x: Line) => x.name }, { name: tr('Вид'), width: 10, get: (x: Line) => x.kind }, ...cols<Line>(() => r.currency), { name: tr('Всего'), money: () => r.currency, get: (x: Line) => x.total }], rows: lines },
      { name: tr('По валютам'), columns: [{ name: tr('Валюта'), width: 10, get: (x: any) => x.currency }, { name: tr('Показатель'), width: 26, get: (x: any) => x.name }, ...cols<any>((x) => x.currency)], rows: flat },
    ]);
  });

  // ——— Сводка ———

  app.get('/finance/overview', async (req) => {
    const u = need(req, ...LOOK);
    const { company } = read(companyFilter, req.query);
    if (company) needCompany(u, company, ...LOOK);
    const money = MONEY.some((c) => can(u.access, c));
    const mine = narrow(companiesOf(u.access, money ? MONEY : LOOK), company);
    const m = (await dayNow(sql)).slice(0, 7);
    const ops0 = sql`select o.* from operations o join accounts a on a.id = o.account_id where o.cancelled_at is null and ${inCompanies(sql, mine, sql`a.company_id`)}`;
    const [accounts, plan, [ops], payrolls, [rates]] = await Promise.all([
      loadAccounts(sql, { companies: mine }),
      money ? budget(sql, m, mine) : null,
      sql`with mine as (${ops0}) select exists (select 1 from operations o join accounts a on a.id = o.account_id where ${inCompanies(sql, mine, sql`a.company_id`)}) as any, (select count(*) from mine where main_amount is null) as unrated,
        (select coalesce(sum(main_amount), 0) from mine where kind = 'income' and date between ${firstDay(m)} and ${lastDay(m)}) as income,
        (select coalesce(sum(main_amount), 0) from mine where kind = 'expense' and date between ${firstDay(m)} and ${lastDay(m)}) as expense,
        (select count(*) from mine where main_amount is null and kind <> 'transfer' and date between ${firstDay(m)} and ${lastDay(m)}) as missing`,
      sql`select p.id, to_char(p.month, 'YYYY-MM') as month, p.status, p.builders, p.kind, p.company_id from payrolls p where p.status <> 'paid' and not ${lateAdvance(sql)} and ${inCompanies(sql, narrow(companiesOf(u.access, PAY), company), sql`p.company_id`)} order by p.month, p.kind, p.company_id`,
      sql`select (select count(*) from rate_doubts) as doubts, (select count(*) from rate_sets where archived_at is null and error is not null) as errors`,
    ]);
    const self = await choiceOf(sql, 'payrollSelf');
    const live = accounts.filter((a) => !a.archived || a.balance !== 0);
    const pay = seesPay(u) || can(u.access, 'finance_operate');
    return {
      main: mainCurrency(), month: m,
      /** С чего начать: пока нет валюты или первой операции. */
      setup: { currency: !mainCurrency(), account: !accounts.some((a) => !a.archived), started: ops.any, mayChange: can(u.access, 'finance_settings') },
      accounts: money ? live : null,
      total: money ? { main: live.reduce((s, a) => s + (a.main ?? 0), 0), missing: live.filter((a) => a.main === null && a.balance !== 0).length } : null,
      flow: money ? { income: Number(ops.income), expense: Number(ops.expense), missing: Number(ops.missing) } : null,
      budget: plan?.items.filter((c) => c.plan !== null) ?? null,
      waiting: {
        payrolls: pay ? payrolls.map((p) => ({ id: p.id, month: p.month, kind: p.kind, companyId: p.company_id, status: p.status, mine: (p.status === 'review' && can(u.access, 'payroll_approve') && (self || !p.builders.includes(u.id))) || (p.status === 'approved' && can(u.access, 'finance_operate')) || (p.status === 'draft' && can(u.access, 'payroll_prepare')) })) : [],
        doubts: Number(rates.doubts), rateErrors: Number(rates.errors), unrated: money ? Number(ops.unrated) : 0,
      },
    };
  });
}
