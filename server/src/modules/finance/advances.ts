// Выплаченные авансы: сколько человек ещё должен вернуть и что из этого вычтут ведомости.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { read } from '../../core/read.ts';
import { phrase, tr } from '@crm/shared/i18n';
import { formatMoney, mainCurrency } from '@crm/shared/money';
import type { AdvanceCut, Debt } from '@crm/shared/payroll';
import { companiesOf } from '@crm/shared/rights';
import { need, needCompany } from '../../core/access.ts';
import { choiceOf, ruleSays } from '../../core/choices.ts';
import { bad, conflict, missing } from '../../core/errors.ts';
import { audit, notify } from '../../core/events.ts';
import { dayNow } from '../../core/day.ts';
import { postOperation } from '../../core/ledger.ts';
import type { Db } from '../../db.ts';
import { payerOf } from './companies.ts';
import { changed, dayText, firstDay, idParam, inCompanies, monthName } from './common.ts';
import { accountFor, payQueue, salaryCategory, touchOpen } from './payroll.ts';

/** Возврат действует, пока не отменили расчёт при увольнении, в который он вошёл. Возвращённая ведомость свои записи стирает сама. */
const returned = (db: Db) => db`coalesce((select sum(r.amount) from advance_returns r left join dismissals d on d.id = r.dismissal_id left join operations x on x.id = d.operation_id where r.advance_id = a.id and x.cancelled_at is null), 0)`;

/** Авансы, которые ещё можно вычесть, старые первыми. month: ведомость за этот месяц не трогает аванс следующих. */
export async function debtsOf(db: Db, userIds: string[], month?: string): Promise<Map<string, Debt[]>> {
  const out = new Map<string, Debt[]>();
  if (!userIds.length) return out;
  const list = await db<{ id: string; user_id: string; date: string; currency: string; left: number }[]>`select * from (select a.id, a.user_id, a.date, a.currency, a.amount - ${returned(db)} as left
    from advances a join operations o on o.id = a.operation_id where o.cancelled_at is null and a.closed_at is null and a.user_id = any(${userIds}::uuid[]) and (a.month is null or ${month ? db`a.month <= ${firstDay(month)}` : db`true`})) x
    where x.left > 0 order by x.date, x.id`;
  for (const { user_id, ...x } of list) out.set(user_id, [...(out.get(user_id) ?? []), { ...x, left: Number(x.left) }]);
  return out;
}
export async function recordReturns(tx: Db, cuts: AdvanceCut[], by: { payrollId: string } | { dismissalId: string }): Promise<void> {
  if (!cuts.length) return;
  await tx`insert into advance_returns ${tx(cuts.map((c) => ({ advance_id: c.id, payroll_id: 'payrollId' in by ? by.payrollId : null, dismissal_id: 'dismissalId' in by ? by.dismissalId : null, amount: c.own })))}`;
}
/** Ведомость вернули на доработку: аванс снова не возвращён. */
export const dropReturns = async (tx: Db, payrollId: string): Promise<void> => void (await tx`delete from advance_returns where payroll_id = ${payrollId}`);

/** Аванс человеку по заявке. Одна заявка выдаёт один аванс, даже если шаг повторят. */
export async function giveAdvance(tx: Db, o: { userId: string; amount: number; currency: string; accountId: string; requestId: string; comment?: string; by: string | null }): Promise<{ advanceId: string; operationId: string }> {
  if (!Number.isSafeInteger(o.amount) || o.amount <= 0) throw bad('Сумма аванса должна быть больше нуля');
  await payQueue(tx);
  const [u] = await tx<{ name: string; status: string }[]>`select name, status from users where id = ${o.userId} for update`;
  if (!u) throw missing('Такого сотрудника нет');
  if (u.status !== 'active') throw conflict(tr('{name}: сотрудник уже не работает, аванс ему не платят', { name: u.name }));
  const [twice] = await tx`select 1 from advances a join operations x on x.id = a.operation_id where a.request_id = ${o.requestId} and x.cancelled_at is null`;
  if (twice) throw conflict('По этой заявке аванс уже выплачен');
  const today = await dayNow(tx);
  const companyId = await payerOf(tx, o.userId, today);
  const operationId = await postOperation(tx, { kind: 'expense', date: today, accountId: await accountFor(tx, companyId, o.accountId), amount: o.amount, currency: o.currency, categoryId: await salaryCategory(tx), requestId: o.requestId, comment: tr('Аванс: {name}', { name: u.name }), userId: o.by });
  const [a] = await tx<{ id: string }[]>`insert into advances ${tx({ user_id: o.userId, company_id: companyId, amount: o.amount, currency: o.currency, date: today, request_id: o.requestId, operation_id: operationId, comment: o.comment ?? '', created_by: o.by })} returning id`;
  await touchOpen(tx, [o.userId]);
  await audit(tx, { userId: o.by, action: 'pay', entity: 'advance', entityId: a.id, title: tr('Аванс: {name}', { name: u.name }), data: { requestId: o.requestId, operationId, amount: formatMoney(o.amount, o.currency) } });
  await notify(tx, [o.userId], phrase('Аванс выплачен: {sum}. Его вычтут из ближайшей зарплаты', { sum: formatMoney(o.amount, o.currency) }), '/finance/mine');
  await changed(tx);
  return { advanceId: a.id, operationId };
}

/** Отменяют операцию с авансом. Уже вычтенный аванс отменить нельзя: человек вернул бы его дважды. */
export async function advanceUndone(tx: Db, operationId: string): Promise<void> {
  const list = await tx<{ id: string; user_id: string; name: string }[]>`select a.id, a.user_id, u.name from advances a join users u on u.id = a.user_id where a.operation_id = ${operationId}`;
  if (!list.length) return;
  const [used] = await tx<{ month: string | null; user_id: string }[]>`select p.month, a.user_id from advance_returns r join advances a on a.id = r.advance_id left join payrolls p on p.id = r.payroll_id left join dismissals d on d.id = r.dismissal_id left join operations x on x.id = d.operation_id
    where a.operation_id = ${operationId} and x.cancelled_at is null limit 1`;
  if (used) {
    const name = list.find((x) => x.user_id === used.user_id)!.name;
    throw conflict(used.month ? tr('{name}: этот аванс уже вычтен в ведомости за {month}, поэтому отменить его нельзя', { name, month: monthName(used.month) }) : tr('{name}: этот аванс уже вычтен в расчёте при увольнении. Сначала отмените расчёт', { name }));
  }
  await touchOpen(tx, list.map((x) => x.user_id));
}

export default async function advances(app: FastifyInstance) {
  const { sql } = app;

  /** Кто ещё не вернул аванс. */
  app.get('/finance/advances', async (req) => {
    const u = need(req, 'payroll_prepare', 'payroll_approve', 'personal');
    const list = await sql`select * from (select a.id, a.user_id, u.name, a.company_id, a.date, a.month, a.amount, a.currency, a.request_id, q.no, a.comment, a.amount - ${returned(sql)} as left
      from advances a join operations o on o.id = a.operation_id join users u on u.id = a.user_id left join requests q on q.id = a.request_id
      where o.cancelled_at is null and a.closed_at is null and ${inCompanies(sql, companiesOf(u.access, ['payroll_prepare', 'payroll_approve', 'personal']), sql`a.company_id`)}) x where x.left > 0 order by x.date desc, x.name`;
    return list.map((a) => ({
      id: a.id, userId: a.user_id, name: a.name, companyId: a.company_id, date: a.date, month: a.month && String(a.month).slice(0, 7), amount: a.amount, left: Number(a.left), currency: a.currency, comment: a.comment, request: a.request_id ? { id: a.request_id, no: Number(a.no) } : null,
    }));
  });
  /** Остаток больше не вычитать: его вернули наличными или простили. */
  app.post('/finance/advances/:id/close', async (req) => {
    const u = need(req, 'payroll_approve');
    const { id } = read(idParam, req.params);
    const b = read(z.object({ reason: z.string().trim().min(1, 'Напишите причину').max(500, 'Слишком длинная причина') }), req.body);
    await sql.begin(async (tx) => {
      await payQueue(tx);
      const [a] = await tx`select a.*, u.name, o.cancelled_at from advances a join users u on u.id = a.user_id join operations o on o.id = a.operation_id where a.id = ${id} for update of a`;
      if (!a) throw missing('Такого аванса нет');
      needCompany(u, a.company_id, 'payroll_approve');
      if (a.closed_at || a.cancelled_at) throw conflict('Этот аванс уже закрыт');
      // Простить себе долг это то же, что утвердить выплату себе. Где зарплатой занят один человек, он делает и это.
      if (a.user_id === u.id && !(await choiceOf(tx, 'payrollSelf'))) throw ruleSays(u.access, 'payrollSelf', 'Свой аванс закрывает другой сотрудник');
      await tx`update advances set closed_at = now(), closed_by = ${u.id}, close_reason = ${b.reason} where id = ${id}`;
      await touchOpen(tx, [a.user_id]);
      await audit(tx, { userId: u.id, action: 'close', entity: 'advance', entityId: id, title: tr('Аванс: {name}, {day}', { name: a.name, day: dayText(a.date) }), data: { reason: b.reason } });
      await changed(tx);
    });
    return { ok: true };
  });
}
/** Для страницы «Мои начисления»: сколько аванса ещё не возвращено. */
export async function myDebts(db: Db, userId: string): Promise<Debt[]> {
  return mainCurrency() ? ((await debtsOf(db, [userId])).get(userId) ?? []) : [];
}
