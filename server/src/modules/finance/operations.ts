// Операции: список с фильтрами и итогами, запись, перевод, отмена, выгрузка.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { read } from '../../core/read.ts';
import { tr } from '@crm/shared/i18n';
import { mainCurrency, formatMoney } from '@crm/shared/money';
import { companiesOf } from '@crm/shared/rights';
import { need, needBase, needCompany } from '../../core/access.ts';
import { dayNow } from '../../core/day.ts';
import { bad, missing } from '../../core/errors.ts';
import { audit } from '../../core/events.ts';
import { cancelOperation, postOperation } from '../../core/ledger.ts';
import type { Db, Fragment, Sql } from '../../db.ts';
import { rowTitle, toField } from '../../core/rows.ts';
import { amountText, changed, code, day, idParam, inCompanies, minor, MONEY, needMoney, pickCompanies, sendSheets, type Column } from './common.ts';
import { advanceUndone } from './advances.ts';
import { settlementRefill, settlementUndone } from './dismissal.ts';
import { ensurePast } from './past.ts';
import { payQueue, payrollUnpaid } from './payroll.ts';

const id = z.guid();
const flag = z.enum(['1', '0']).transform((v) => v === '1');
const filters = z.object({
  from: day.optional(), to: day.optional(), accountId: id.optional(), categoryId: z.union([id, z.literal('none')]).optional(), teamId: z.union([id, z.literal('none')]).optional(),
  projectId: z.union([id, z.literal('none')]).optional(), partnerRowId: id.optional(), kind: z.enum(['income', 'expense', 'transfer']).optional(),
  min: z.coerce.number().optional(), max: z.coerce.number().optional(), text: z.string().trim().max(200).optional(),
  /** 0 прячет отменённые. */
  cancelled: flag.default(true), unrated: flag.default(false),
  company: id.optional(),
});
/** companies: чьи операции показать, null: всех. Перевод виден обеим сторонам. */
type Filters = z.infer<typeof filters> & { companies: string[] | null };

function where(db: Db, f: Filters): Fragment {
  const ref = (column: string, v: string | undefined) => (!v ? db`` : v === 'none' ? db`and o.${db(column)} is null` : db`and o.${db(column)} = ${v}`);
  // Статья верхнего уровня включает вложенные.
  const category = !f.categoryId ? db`` : f.categoryId === 'none' ? db`and o.category_id is null and o.kind <> 'transfer'` : db`and o.category_id in (select id from categories where ${f.categoryId} in (id, parent_id))`;
  const like = f.text ? `%${f.text.replace(/[\\%_]/g, '\\$&')}%` : '';
  return db`true
    ${f.from ? db`and o.date >= ${f.from}` : db``} ${f.to ? db`and o.date <= ${f.to}` : db``} ${f.kind ? db`and o.kind = ${f.kind}` : db``}
    ${f.accountId ? db`and ${f.accountId} in (o.account_id, o.to_account_id)` : db``} ${category} ${ref('team_id', f.teamId)} ${ref('project_id', f.projectId)}
    ${f.partnerRowId ? db`and o.partner_row_id = ${f.partnerRowId}` : db``}
    ${f.min !== undefined ? db`and o.amount >= ${f.min}::numeric * power(10::numeric, cu.digits)` : db``} ${f.max !== undefined ? db`and o.amount <= ${f.max}::numeric * power(10::numeric, cu.digits)` : db``}
    ${like ? db`and (o.comment ilike ${like} or o.cancel_reason ilike ${like} or o.no::text = ${f.text!.replace(/^№\s*/, '')} or (pr.data - array(select x.id from fields x where x.base_id = pr.base_id and (x.type = 'secret' or x.config ? 'mask')))::text ilike ${like})` : db``}
    ${f.cancelled ? db`` : db`and o.cancelled_at is null`} ${f.unrated ? db`and o.main_amount is null and o.cancelled_at is null` : db``}
    and (${inCompanies(db, f.companies, db`a.company_id`)} or ${inCompanies(db, f.companies, db`b.company_id`)})`;
}
const from = (db: Db) => db`operations o join accounts a on a.id = o.account_id join currencies cu on cu.code = a.currency left join accounts b on b.id = o.to_account_id
  left join categories c on c.id = o.category_id left join teams t on t.id = o.team_id left join projects p on p.id = o.project_id left join rows pr on pr.id = o.partner_row_id
  left join requests rq on rq.id = o.request_id left join users u on u.id = o.created_by left join users cx on cx.id = o.cancelled_by`;

async function partnerTitles(db: Db) {
  const [base] = await db`select id, title_field from bases where key = 'partners'`;
  const fields = base ? (await db`select * from fields where base_id = ${base.id} order by position`).map(toField) : [];
  return (r: any): string | null => (r.partner_row_id ? rowTitle({ titleField: base?.title_field ?? null, fields }, { no: r.partner_no, data: r.partner_data ?? {} }) : null);
}
/** open: компании, открытые этому человеку. Вторую сторону перевода чужой компании он не видит: ни счёта, ни её суммы. */
async function load(db: Db, f: Filters, open: string[] | null, page?: { limit: number; offset: number }) {
  const name = await partnerTitles(db);
  const list = await db`select o.*, a.name as account, a.currency, a.company_id, b.name as to_account, b.currency as to_currency, b.company_id as to_company_id, c.name as category, t.name as team, p.name as project, pr.no as partner_no, pr.data as partner_data,
      rq.no as request_no, u.name as author, cx.name as canceller, exists (select 1 from closed_months m where m.month = date_trunc('month', o.date)::date) as closed
    from ${from(db)} where ${where(db, f)} order by o.date desc, o.no desc ${page ? db`limit ${page.limit} offset ${page.offset}` : db`limit 100000`}`;
  for (const o of list) {
    if (!open) break;
    if (!open.includes(o.company_id)) Object.assign(o, { account_id: null, account: tr('Счёт другой компании'), company_id: null, amount: o.to_amount, currency: o.to_currency, orig_amount: null, orig_currency: null, rate: null });
    if (o.to_company_id && !open.includes(o.to_company_id)) Object.assign(o, { to_account_id: null, to_account: tr('Счёт другой компании'), to_company_id: null, to_amount: null, to_currency: null });
  }
  return list.map((o) => ({
    companyId: o.company_id as string | null, toCompanyId: o.to_company_id as string | null,
    id: o.id as string, no: Number(o.no), kind: o.kind as 'income' | 'expense' | 'transfer', date: o.date as string, accountId: o.account_id as string | null, account: o.account as string, currency: o.currency as string, amount: o.amount as number,
    toAccountId: o.to_account_id as string | null, toAccount: o.to_account as string | null, toCurrency: o.to_currency as string | null, toAmount: o.to_amount as number | null,
    origAmount: o.orig_amount as number | null, origCurrency: o.orig_currency as string | null, rate: o.rate as number | null, mainAmount: o.main_amount as number | null,
    categoryId: o.category_id as string | null, category: o.category as string | null, teamId: o.team_id as string | null, team: o.team as string | null, projectId: o.project_id as string | null, project: o.project as string | null,
    partnerRowId: o.partner_row_id as string | null, partner: name(o), requestId: o.request_id as string | null, requestNo: o.request_no === null ? null : Number(o.request_no),
    comment: o.comment as string, author: o.author as string | null, createdAt: o.created_at as Date, cancelledAt: o.cancelled_at as Date | null, cancelledBy: o.canceller as string | null, cancelReason: o.cancel_reason as string | null, closed: o.closed as boolean,
  }));
}
export type OperationView = Awaited<ReturnType<typeof load>>[number];

export default async function operations(app: FastifyInstance) {
  const { sql } = app;

  app.get('/finance/operations', async (req) => {
    const u = needMoney(req);
    const params = read(filters.extend({ limit: z.coerce.number().int().min(1).max(200).default(50), offset: z.coerce.number().int().min(0).default(0) }), req.query);
    const q = { ...params, companies: pickCompanies(u, MONEY, params.company) };
    const [items, sums] = await Promise.all([
      load(sql, q, companiesOf(u.access, MONEY), q),
      sql`select a.currency, count(*) as n, count(*) filter (where o.cancelled_at is null) as live, count(*) filter (where o.cancelled_at is null and o.main_amount is null and o.kind <> 'transfer') as missing,
          coalesce(sum(o.amount) filter (where o.kind = 'income' and o.cancelled_at is null), 0) as income, coalesce(sum(o.amount) filter (where o.kind = 'expense' and o.cancelled_at is null), 0) as expense,
          coalesce(sum(o.main_amount) filter (where o.kind = 'income' and o.cancelled_at is null), 0) as main_income, coalesce(sum(o.main_amount) filter (where o.kind = 'expense' and o.cancelled_at is null), 0) as main_expense
        from ${from(sql)} where ${where(sql, q)} group by a.currency order by a.currency`,
    ]);
    const add = (k: string) => sums.reduce((s, r) => s + Number(r[k]), 0);
    return {
      items, total: add('n'), main: mainCurrency(),
      totals: { income: add('main_income'), expense: add('main_expense'), missing: add('missing'), live: add('live'), byCurrency: sums.filter((r) => Number(r.income) || Number(r.expense)).map((r) => ({ currency: r.currency, income: Number(r.income), expense: Number(r.expense) })) },
    };
  });

  app.post('/finance/operations', async (req) => {
    const u = need(req, 'finance_operate');
    const b = read(
      z.object({
        kind: z.enum(['income', 'expense', 'transfer']), date: day, accountId: id, toAccountId: id.nullish(), amount: amountText, currency: code.nullish(), toAmount: amountText.nullish(), rateSetId: id.nullish(),
        categoryId: id.nullish(), teamId: id.nullish(), projectId: id.nullish(), partnerRowId: id.nullish(), comment: z.string().trim().max(1000, 'Слишком длинный комментарий').default(''),
      }).superRefine((v, ctx) => {
        const miss = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
        if (v.kind === 'transfer' && !v.toAccountId) miss('toAccountId', tr('Выберите, на какой счёт'));
        if (v.kind === 'transfer' && v.toAccountId === v.accountId) miss('toAccountId', tr('Выберите другой счёт'));
        if (v.kind !== 'transfer' && !v.categoryId) miss('categoryId', tr('Выберите статью'));
        if (v.date > new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)) miss('date', tr('Дата ещё не наступила'));
      }),
      req.body,
    );
    const transfer = b.kind === 'transfer';
    if (b.date < (await dayNow(sql))) {
      const own = await sql<{ currency: string }[]>`select currency from accounts where id = any(${[b.accountId, ...(transfer ? [b.toAccountId!] : [])]}::uuid[])`;
      await ensurePast(sql as Sql, [...own.map((a) => a.currency), ...(b.currency ? [b.currency] : [])], b.date);
    }
    return sql.begin(async (tx) => {
      const accounts = await tx<{ id: string; currency: string; company_id: string }[]>`select id, currency, company_id from accounts where id = any(${[b.accountId, ...(transfer ? [b.toAccountId!] : [])]}::uuid[])`;
      for (const a of accounts) needCompany(u, a.company_id, 'finance_operate');
      const currencyOf = (accountId: string) => {
        const a = accounts.find((x) => x.id === accountId);
        if (!a) throw missing('Такого счёта нет');
        return a.currency;
      };
      const live = async (table: 'categories' | 'teams' | 'projects', value: string | null | undefined, text: string) => {
        if (value && !(await tx`select 1 from ${tx(table)} where id = ${value} and archived_at is null`).length) throw bad(text);
      };
      await live('categories', b.categoryId, 'Эта статья в архиве');
      await live('teams', b.teamId, 'Эта команда в архиве');
      await live('projects', b.projectId, 'Этот проект в архиве');
      if (b.partnerRowId) {
        const [p] = await tx`select r.base_id, r.owner_id, r.team_id from rows r join bases x on x.id = r.base_id where r.id = ${b.partnerRowId} and x.key = 'partners' and r.deleted_at is null`;
        if (!p) throw missing('Такого контрагента нет');
        needBase(u, p.base_id, 'view', { ownerId: p.owner_id, teamId: p.team_id });
      }
      const to = transfer && b.toAmount !== null && b.toAmount !== undefined && b.toAmount !== '' ? minor(b.toAmount, currencyOf(b.toAccountId!), 'toAmount') : null;
      const currency = b.currency || currencyOf(b.accountId);
      const amount = minor(b.amount, currency);
      if (transfer && currency === currencyOf(b.accountId) && currencyOf(b.toAccountId!) === currency && to !== null && to !== amount) throw bad('Счета в одной валюте, поэтому суммы должны совпадать. Комиссию запишите отдельным расходом', { toAmount: 'Должно совпадать' });
      const opId = await postOperation(tx, {
        kind: b.kind, date: b.date, accountId: b.accountId, toAccountId: transfer ? b.toAccountId : null, amount, currency, toAmount: to, rateSetId: b.rateSetId,
        categoryId: transfer ? null : b.categoryId, teamId: b.teamId, projectId: b.projectId, partnerRowId: b.partnerRowId, comment: b.comment, userId: u.id,
      });
      const [o] = await tx`select no, amount, main_amount from operations where id = ${opId}`;
      await audit(tx, { userId: u.id, action: 'create', entity: 'operation', entityId: opId, title: tr('Операция № {no}', { no: o.no }), data: { kind: b.kind, date: b.date, amount: formatMoney(amount, currency) } });
      await changed(tx);
      return { id: opId, no: Number(o.no), amount: o.amount, unrated: o.main_amount === null };
    });
  });

  app.post('/finance/operations/:id/cancel', async (req) => {
    const u = need(req, 'finance_operate');
    const { id: opId } = read(idParam, req.params);
    const b = read(z.object({ reason: z.string().trim().min(1, 'Напишите причину').max(500, 'Слишком длинная причина') }), req.body);
    await sql.begin(async (tx) => {
      await payQueue(tx);
      for (const a of await tx<{ company_id: string }[]>`select a.company_id from operations o join accounts a on a.id in (o.account_id, o.to_account_id) where o.id = ${opId}`) needCompany(u, a.company_id, 'finance_operate');
      // Отменили выплату зарплаты: ведомость снова ждёт оплаты. Её блокируем первой, как и при выплате. Взносы, проведённые вместе с ней, отменяются тоже.
      const together = [...(await payrollUnpaid(tx, opId, u.id, b.reason)), ...(await settlementUndone(tx, opId, u.id, b.reason))];
      await advanceUndone(tx, opId);
      for (const other of new Set([opId, ...together])) await cancelOperation(tx, other, u.id, b.reason);
      await settlementRefill(tx, opId);
      const [o] = await tx`select no from operations where id = ${opId}`;
      await audit(tx, { userId: u.id, action: 'cancel', entity: 'operation', entityId: opId, title: tr('Операция № {no}', { no: o.no }), data: { reason: b.reason } });
      await changed(tx);
    });
    return { ok: true };
  });

  app.get('/finance/operations/export', async (req, reply) => {
    const u = needMoney(req);
    const params = read(filters, req.query);
    const list = await load(sql, { ...params, companies: pickCompanies(u, MONEY, params.company) }, companiesOf(u.access, MONEY));
    const companies = new Map((await sql`select id, name from companies`).map((c) => [c.id as string, c.name as string]));
    await audit(sql, { userId: u.id, action: 'export', entity: 'operation', title: tr('Операции'), data: { rows: list.length } });
    const main = mainCurrency();
    const KIND = { income: tr('Доход'), expense: tr('Расход'), transfer: tr('Перевод') };
    const sign = (o: OperationView) => (o.kind === 'income' ? 1 : -1);
    const columns: Column<OperationView>[] = [
      { name: tr('№'), width: 8, get: (o) => o.no }, { name: tr('Дата'), width: 12, date: true, get: (o) => o.date }, { name: tr('Вид'), width: 11, get: (o) => KIND[o.kind] },
      ...(companies.size > 1 ? [{ name: tr('Компания'), get: (o: OperationView) => companies.get(o.companyId ?? o.toCompanyId ?? '') }] : []), { name: tr('Счёт'), get: (o) => o.account },
      { name: tr('Сумма'), money: (o) => o.currency, get: (o) => sign(o) * o.amount }, { name: tr('Валюта'), width: 9, get: (o) => o.currency },
      { name: tr('На счёт'), get: (o) => o.toAccount }, { name: tr('Пришло'), money: (o) => o.toCurrency, get: (o) => o.toAmount },
      { name: main ? tr('В {currency}', { currency: main }) : tr('В основной валюте'), money: () => main, get: (o) => (o.mainAmount === null || o.kind === 'transfer' ? null : sign(o) * o.mainAmount) },
      { name: tr('Исходная сумма'), money: (o) => o.origCurrency, get: (o) => o.origAmount }, { name: tr('Курс'), width: 12, get: (o) => o.rate },
      { name: tr('Статья'), get: (o) => o.category }, { name: tr('Команда'), get: (o) => o.team }, { name: tr('Проект'), get: (o) => o.project }, { name: tr('Контрагент'), get: (o) => o.partner },
      { name: tr('Комментарий'), width: 40, get: (o) => o.comment }, { name: tr('Заявка'), width: 9, get: (o) => o.requestNo }, { name: tr('Кто внёс'), get: (o) => o.author }, { name: tr('Отменена'), width: 34, get: (o) => (o.cancelledAt ? `${o.cancelledBy ?? ''}: ${o.cancelReason ?? ''}` : null) },
    ];
    return sendSheets(reply, tr('Операции {toISOString}', { toISOString: new Date().toISOString().slice(0, 10) }), [{ name: tr('Операции'), columns, rows: list }]);
  });
}
