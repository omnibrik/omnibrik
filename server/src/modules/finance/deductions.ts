// Правила удержаний с сотрудника и взносов компании. Готовых ставок в системе нет: их задаёт компания, а проверяет её бухгалтер.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { read } from '../../core/read.ts';
import { parseNumber } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import type { Rule, Slip, Withheld } from '@crm/shared/payroll';
import { can, companiesOf } from '@crm/shared/rights';
import { need, needCompany, type SessionUser } from '../../core/access.ts';
import { dayNow } from '../../core/day.ts';
import { bad, conflict, forbidden, missing } from '../../core/errors.ts';
import { audit } from '../../core/events.ts';
import { postOperation } from '../../core/ledger.ts';
import type { Db } from '../../db.ts';
import { amountText, changed, code, firstDay, idParam, minor, month, needEvery, needMain, title } from './common.ts';
import { payerOf } from './companies.ts';
import { payQueue, salaryCategory, touchOpen } from './payroll.ts';

const live = (db: Db) => db`(w.payroll_id is not null or not exists (select 1 from dismissals d join operations o on o.id = d.operation_id where d.id = w.dismissal_id and o.cancelled_at is not null))`;

/** Какие правила действуют на каждого из людей в этом месяце, по порядку. */
export async function rulesFor(db: Db, o: { month: string; companyId: string; userIds: string[] }): Promise<Map<string, Rule[]>> {
  const day = firstDay(o.month);
  const list = await db`select * from deductions where archived_at is null and (company_id is null or company_id = ${o.companyId}) and (from_month is null or from_month <= ${day}) and (to_month is null or to_month >= ${day}) order by position, created_at, id`;
  const out = new Map<string, Rule[]>(o.userIds.map((id) => [id, []]));
  if (!list.length || !o.userIds.length) return out;
  const [roles, taken] = await Promise.all([
    db<{ user_id: string; role_id: string }[]>`select user_id, role_id from user_roles where user_id = any(${o.userIds}::uuid[])`,
    db<{ user_id: string; deduction_id: string; sum: number }[]>`select user_id, deduction_id, sum(amount) as sum from withholdings w where user_id = any(${o.userIds}::uuid[]) and ${live(db)} group by 1, 2`,
  ]);
  for (const [userId, rules] of out) {
    for (const d of list) {
      if (d.scope === 'user' && d.user_id !== userId) continue;
      if (d.scope === 'role' && !roles.some((r) => r.user_id === userId && r.role_id === d.role_id)) continue;
      rules.push({
        id: d.id, name: d.name, kind: d.kind, percent: d.percent, amount: d.amount, currency: d.currency, base: d.base, monthLimit: d.month_limit, totalLimit: d.total_limit,
        taken: Number(taken.find((t) => t.user_id === userId && t.deduction_id === d.id)?.sum ?? 0),
      });
    }
  }
  return out;
}
/** Запоминает удержанное и взносы: по этим записям правило узнаёт, что предел исчерпан. */
export async function recordWithheld(tx: Db, userId: string, slip: Slip, by: { payrollId: string } | { dismissalId: string }): Promise<void> {
  const rows = [...slip.withheld, ...slip.contributions].map((x) => ({ deduction_id: x.id, user_id: userId, payroll_id: 'payrollId' in by ? by.payrollId : null, dismissal_id: 'dismissalId' in by ? by.dismissalId : null, amount: x.own, currency: x.ownCurrency }));
  if (rows.length) await tx`insert into withholdings ${tx(rows)}`;
}
/** Ведомость вернули на доработку: удержания посчитаются заново. */
export const dropWithheld = async (tx: Db, payrollId: string): Promise<void> => void (await tx`delete from withholdings where payroll_id = ${payrollId}`);
/** Взносы компании: по расходу на каждую статью. toMain переводит сумму в основную валюту. */
export async function postContributions(tx: Db, list: { slip: Slip; toMain: (x: Withheld) => number }[], o: { accountId: string; date?: string; requestId: string | null; userId: string | null; comment: string }): Promise<string[]> {
  const sums = new Map<string, number>();
  for (const { slip, toMain } of list) for (const x of slip.contributions) sums.set(x.id, (sums.get(x.id) ?? 0) + toMain(x));
  if (!sums.size) return [];
  const rules = await tx<{ id: string; name: string; category_id: string | null }[]>`select id, name, category_id from deductions where id = any(${[...sums.keys()]}::uuid[]) order by position, id`;
  const salary = await salaryCategory(tx);
  const groups = Map.groupBy([...rules], (r) => r.category_id ?? salary);
  const out: string[] = [];
  for (const [categoryId, part] of groups) {
    const amount = part.reduce((s, r) => s + sums.get(r.id)!, 0);
    if (amount > 0) out.push(await postOperation(tx, { kind: 'expense', date: o.date, accountId: o.accountId, amount, currency: needMain(), categoryId, requestId: o.requestId, comment: `${o.comment}: ${part.map((r) => r.name).join(', ')}`, userId: o.userId }));
  }
  return out;
}

const percentText = z.union([z.string().max(20), z.number()]).transform((v, ctx) => {
  const n = typeof v === 'number' ? v : parseNumber(v);
  if (n !== null && n > 0 && n <= 100 && Number(n.toFixed(4)) === n) return n;
  ctx.addIssue({ code: 'custom', message: 'Процент больше 0 и не больше 100, до четырёх знаков после запятой' });
  return z.NEVER;
});
const body = z.object({
  name: title(80), kind: z.enum(['withhold', 'contribution']), percent: percentText.nullable(), amount: amountText.nullable(), currency: code.nullable(), base: z.enum(['accrued', 'salary', 'rest']),
  monthLimit: amountText.nullable(), totalLimit: amountText.nullable(), scope: z.enum(['all', 'role', 'user']), roleId: z.guid().nullable(), userId: z.guid().nullable(), companyId: z.guid().nullable(), categoryId: z.guid().nullable(),
  from: month.nullable(), to: month.nullable(),
});
type Body = z.infer<typeof body>;
const BLANK: Omit<Body, 'name'> = { kind: 'withhold', percent: null, amount: null, currency: null, base: 'accrued', monthLimit: null, totalLimit: null, scope: 'all', roleId: null, userId: null, companyId: null, categoryId: null, from: null, to: null };
const empty = (v: string | number | null) => v === null || v === '';

export default async function deductions(app: FastifyInstance) {
  const { sql } = app;

  /** Правила меняет тот, кто настраивает финансы. Правило для одного человека, например долг, ведёт тот, кто готовит зарплату. */
  const mayWrite = async (tx: Db, u: SessionUser, r: { scope: string; companyId: string | null; userId: string | null }) => {
    const cap = r.scope === 'user' ? 'payroll_prepare' : 'finance_settings';
    if (!can(u.access, cap)) throw forbidden(r.scope === 'user' ? 'Удержание с одного человека заводит сотрудник с правом «Готовить зарплатную ведомость»' : 'Общие удержания меняет сотрудник с правом «Менять счета, статьи и бюджет»');
    if (r.companyId) needCompany(u, r.companyId, cap);
    else if (r.scope === 'user') needCompany(u, await payerOf(tx, r.userId!, await dayNow(tx)), cap);
    else needEvery(u, cap);
  };
  const columns = async (tx: Db, b: Body) => {
    if (empty(b.percent) === empty(b.amount)) throw bad('Укажите процент или сумму', { percent: 'Заполните что-то одно' });
    if (b.kind === 'contribution' && b.base === 'rest') throw bad('Взнос считают с начисленного или со ставки', { base: 'Выберите другое' });
    if (b.from && b.to && b.from > b.to) throw bad('Срок кончается раньше, чем начинается', { to: 'Не раньше начала' });
    if (b.scope === 'role' && !(b.roleId && (await tx`select 1 from roles where id = ${b.roleId}`).length)) throw bad('Выберите роль', { roleId: 'С кого удерживать' });
    if (b.scope === 'user' && !(b.userId && (await tx`select 1 from users where id = ${b.userId}`).length)) throw bad('Выберите сотрудника', { userId: 'С кого удерживать' });
    if (b.companyId && !(await tx`select 1 from companies where id = ${b.companyId}`).length) throw missing('Такой компании нет');
    if (b.categoryId && !(await tx`select 1 from categories where id = ${b.categoryId} and kind = 'expense' and archived_at is null`).length) throw bad('Выберите статью расходов', { categoryId: 'Статья расходов не из архива' });
    const money = [b.amount, b.monthLimit, b.totalLimit].some((v) => !empty(v));
    const currency = money ? (b.currency ?? needMain()) : null;
    const sum = (v: string | number | null, field: string) => (empty(v) ? null : minor(v!, currency, field));
    return {
      name: b.name, kind: b.kind, percent: empty(b.percent) ? null : b.percent, amount: sum(b.amount, 'amount'), currency, base: b.base, month_limit: sum(b.monthLimit, 'monthLimit'), total_limit: sum(b.totalLimit, 'totalLimit'),
      scope: b.scope, role_id: b.scope === 'role' ? b.roleId : null, user_id: b.scope === 'user' ? b.userId : null, company_id: b.companyId, category_id: b.kind === 'contribution' ? b.categoryId : null,
      from_month: b.from && firstDay(b.from), to_month: b.to && firstDay(b.to),
    };
  };

  app.get('/finance/deductions', async (req) => {
    const u = need(req, 'finance_settings', 'payroll_prepare', 'payroll_approve');
    const only = companiesOf(u.access, ['finance_settings', 'payroll_prepare', 'payroll_approve']);
    // Личные удержания видит тот, кто видит зарплату.
    const pay = can(u.access, 'payroll_prepare') || can(u.access, 'payroll_approve');
    const list = await sql`select d.*, x.name as person, r.name as role, case when d.user_id is null then null else coalesce((select pc.company_id from pay_companies pc where pc.user_id = d.user_id and pc.from_month <= ${await dayNow(sql)} order by pc.from_month desc limit 1), main_company()) end as payer,
        coalesce((select sum(w.amount) from withholdings w where w.deduction_id = d.id and d.scope = 'user' and ${live(sql)}), 0) as taken
      from deductions d left join users x on x.id = d.user_id left join roles r on r.id = d.role_id order by d.archived_at nulls first, d.position, d.created_at, d.id`;
    return list.filter((d) => (d.scope !== 'user' || pay) && (!only || (!d.company_id || only.includes(d.company_id)) && (!d.payer || only.includes(d.payer)))).map((d) => ({
      id: d.id, name: d.name, kind: d.kind, percent: d.percent, amount: d.amount, currency: d.currency, base: d.base, monthLimit: d.month_limit, totalLimit: d.total_limit, scope: d.scope, roleId: d.role_id, role: d.role, userId: d.user_id, person: d.person,
      companyId: d.company_id, categoryId: d.category_id, from: d.from_month && String(d.from_month).slice(0, 7), to: d.to_month && String(d.to_month).slice(0, 7), taken: Number(d.taken), archived: !!d.archived_at,
    }));
  });
  app.post('/finance/deductions', async (req) => {
    const u = need(req, 'finance_settings', 'payroll_prepare');
    const b = { ...BLANK, ...read(body.partial().required({ name: true }), req.body) };
    return sql.begin(async (tx) => {
      await payQueue(tx);
      const next = await columns(tx, b);
      await mayWrite(tx, u, b);
      const [r] = await tx<{ id: string }[]>`insert into deductions ${tx({ ...next, position: Number((await tx`select coalesce(max(position), 0) + 1 as n from deductions`)[0].n) })} returning id`;
      await touchOpen(tx);
      await audit(tx, { userId: u.id, action: 'create', entity: 'deduction', entityId: r.id, title: b.name, data: next });
      await changed(tx);
      return { id: r.id };
    });
  });
  app.patch('/finance/deductions/:id', async (req) => {
    const u = need(req, 'finance_settings', 'payroll_prepare');
    const { id } = read(idParam, req.params);
    const b = read(body.partial(), req.body);
    await sql.begin(async (tx) => {
      await payQueue(tx);
      const [old] = await tx`select * from deductions where id = ${id} and archived_at is null for update`;
      if (!old) throw missing('Такого удержания нет');
      await mayWrite(tx, u, { scope: old.scope, companyId: old.company_id, userId: old.user_id });
      // Суммы хранятся в копейках, поэтому нетронутые берём прямо из базы, а не через разбор текста.
      const was: Body = { name: old.name, kind: old.kind, percent: old.percent, amount: null, currency: old.currency, base: old.base, monthLimit: null, totalLimit: null, scope: old.scope, roleId: old.role_id, userId: old.user_id, companyId: old.company_id, categoryId: old.category_id, from: old.from_month && String(old.from_month).slice(0, 7), to: old.to_month && String(old.to_month).slice(0, 7) };
      const next: Body = { ...was, ...b };
      if (b.amount !== undefined && !empty(b.amount) && b.percent === undefined) next.percent = null;
      const keepAmount = b.amount === undefined && old.amount !== null && empty(next.percent);
      const moved = b.currency !== undefined && b.currency !== old.currency;
      if (moved && [[b.amount, old.amount], [b.monthLimit, old.month_limit], [b.totalLimit, old.total_limit]].some(([v, w]) => v === undefined && w !== null)) throw bad('Вместе с валютой укажите суммы заново', { currency: 'Суммы были в другой валюте' });
      const cols = await columns(tx, keepAmount ? { ...next, amount: 1 } : next);
      if (keepAmount) cols.amount = old.amount;
      if (b.monthLimit === undefined) cols.month_limit = old.month_limit;
      if (b.totalLimit === undefined) cols.total_limit = old.total_limit;
      if (cols.amount !== null || cols.month_limit !== null || cols.total_limit !== null) cols.currency = next.currency ?? needMain();
      await mayWrite(tx, u, next);
      // Уже удержанное посчитано в прежней валюте: предел в другой с ним не сравнить.
      if (cols.currency !== old.currency && (await tx`select 1 from withholdings where deduction_id = ${id} limit 1`).length) throw conflict('По этому правилу уже удерживали, поэтому валюта не меняется. Создайте новое, а это уберите в архив');
      await tx`update deductions set ${tx(cols)} where id = ${id}`;
      await touchOpen(tx);
      await audit(tx, { userId: u.id, action: 'change', entity: 'deduction', entityId: id, title: cols.name, data: { before: old, after: cols } });
      await changed(tx);
    });
    return { ok: true };
  });
  for (const act of ['archive', 'restore'] as const) {
    app.post(`/finance/deductions/:id/${act}`, async (req) => {
      const u = need(req, 'finance_settings', 'payroll_prepare');
      const { id } = read(idParam, req.params);
      await sql.begin(async (tx) => {
        await payQueue(tx);
        const [d] = await tx`select name, scope, company_id, user_id from deductions where id = ${id} for update`;
        if (!d) throw missing('Такого удержания нет');
        await mayWrite(tx, u, { scope: d.scope, companyId: d.company_id, userId: d.user_id });
        await tx`update deductions set archived_at = ${act === 'archive' ? tx`now()` : null} where id = ${id}`;
        await touchOpen(tx);
        await audit(tx, { userId: u.id, action: act, entity: 'deduction', entityId: id, title: d.name });
        await changed(tx);
      });
      return { ok: true };
    });
  }
  /** Порядок удержаний: от него зависит, сколько останется на следующие. */
  app.put('/finance/deductions/order', async (req) => {
    const u = need(req, 'finance_settings');
    needEvery(u, 'finance_settings');
    const { ids } = read(z.object({ ids: z.array(z.guid()).max(500) }), req.body);
    await sql.begin(async (tx) => {
      await payQueue(tx);
      const all = (await tx<{ id: string }[]>`select id from deductions order by position, created_at, id for update`).map((d) => d.id);
      const order = [...ids.filter((id) => all.includes(id)), ...all.filter((id) => !ids.includes(id))];
      await tx`update deductions d set position = x.i from unnest(${order}::uuid[]) with ordinality x(id, i) where x.id = d.id`;
      await touchOpen(tx);
      await audit(tx, { userId: u.id, action: 'change', entity: 'deduction', title: tr('Порядок удержаний'), data: { ids: order } });
      await changed(tx);
    });
    return { ok: true };
  });
}
