// Журнал действий и свои компании: роль, которой открыты деньги одной компании, видит в журнале только её деньги.
import type { Db, Fragment } from '../../db.ts';
import { payerSql } from './companies.ts';

type Part = Parameters<typeof payerSql>[1];

/** Условие для записей журнала a. only: открытые компании, null: все. Записи не о деньгах компаний видны, как раньше. */
export function auditSql(db: Db, only: string[] | null): Fragment {
  if (!only) return db`true` as unknown as Fragment;
  const part = (x: unknown) => x as Part;
  const id = part(db`(case when a.entity_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then a.entity_id::uuid end)`);
  const mine = (company: Part) => db`${company} = any(${only}::uuid[])`;
  /** Кто платит этому человеку в день записи. */
  const payer = (user: Part) => mine(part(payerSql(db, user, part(db`a.at::date`))));
  return db`(case a.entity
    when 'operation' then a.entity_id is null or exists (select 1 from operations o join accounts x on x.id in (o.account_id, o.to_account_id) where o.id = ${id} and ${mine(part(db`x.company_id`))})
    when 'account' then exists (select 1 from accounts x where x.id = ${id} and ${mine(part(db`x.company_id`))})
    when 'company' then ${mine(id)}
    when 'payroll' then case when exists (select 1 from payrolls x where x.id = ${id}) then exists (select 1 from payrolls x where x.id = ${id} and ${mine(part(db`x.company_id`))}) else exists (select 1 from users x where x.id = ${id}) and ${payer(id)} end
    when 'advance' then exists (select 1 from advances x where x.id = ${id} and ${mine(part(db`x.company_id`))})
    when 'accrual' then exists (select 1 from accruals x where x.id = ${id} and ${payer(part(db`x.user_id`))})
    when 'commission' then exists (select 1 from commissions x where x.id = ${id} and ${mine(part(db`coalesce(x.company_id, main_company())`))})
    when 'deduction' then a.entity_id is null or exists (select 1 from deductions x where x.id = ${id} and (x.company_id is null or ${mine(part(db`x.company_id`))}) and (x.user_id is null or ${payer(part(db`x.user_id`))}))
    when 'budget' then a.data->>'companyId' = any(${only}::text[])
    when 'pay_term' then ${payer(id)}
    when 'pay_company' then ${payer(id)}
    else true end)` as unknown as Fragment;
}
