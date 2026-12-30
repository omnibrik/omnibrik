// Где в системе встречаются валюты. Нужно трижды: нужные стоят первыми, курс к ним точнее, а убрать или сменить точность у них нельзя.
import { tr } from '@crm/shared/i18n';
import { mainCurrency } from '@crm/shared/money';
import type { Db } from '../../db.ts';

/** Есть ли где-нибудь суммы в этой валюте: тогда её точность менять нельзя, иначе все они станут другими. */
export async function usedWhere(db: Db, c: string, empty = true): Promise<string | null> {
  const main = mainCurrency();
  const isMain = c === main;
  const [r] = await db<Record<'operations' | 'accounts' | 'accruals' | 'sources' | 'pegs' | 'budgets' | 'rows' | 'defs', boolean>[]>`select
    exists (select 1 from operations o join accounts a on a.id = o.account_id left join accounts b on b.id = o.to_account_id where ${c} in (a.currency, b.currency, o.orig_currency) or ${isMain}) as operations,
    exists (select 1 from accounts where currency = ${c} and (opening <> 0 or (${empty} and archived_at is null))) as accounts,
    ${isMain} and exists (select 1 from budgets) as budgets,
    exists (select 1 from accruals where coalesce(currency, ${main}) = ${c}) or exists (select 1 from payroll_items where ${c} in (currency, base_currency))
      or exists (select 1 from pay_terms where currency = ${c}) or exists (select 1 from pay_schemes where currency = ${c} and hour_rate is not null)
      or exists (select 1 from advances where currency = ${c}) or exists (select 1 from deductions where currency = ${c} and archived_at is null) or exists (select 1 from withholdings where currency = ${c})
      or exists (select 1 from settings where key = 'payroll' and value->'advance'->>'currency' = ${c}) as accruals,
    ${empty} and exists (select 1 from rate_sources where archived_at is null and ${c} in (base, quote)) as sources,
    ${empty} and exists (select 1 from (select distinct on (p.code) p.code, p.base from currency_pegs p join currencies x on x.code = p.code and x.archived_at is null order by p.code, p.at desc) p where p.base = ${c}) as pegs,
    exists (select 1 from fields f join rows r on r.base_id = f.base_id and r.data ? f.id where (f.type = 'money' or f.config->>'resultType' = 'money')
      and coalesce(r.data->>(f.config->>'currencyField'), f.config->>'currency', ${main}) = ${c}) as rows,
    exists (select 1 from processes where draft::text like ${`%"${c}"%`}) or exists (select 1 from process_versions where def::text like ${`%"${c}"%`})
      or exists (select 1 from requests where data::text like ${`%"${c}"%`}) as defs`;
  const where = { operations: tr('в операциях'), accounts: tr('у счёта'), accruals: tr('в начислениях'), sources: tr('у источника курсов'), pegs: tr('у валюты, которая считается от неё'), budgets: tr('в бюджете'), rows: tr('в базах'), defs: tr('в процессах') };
  return (Object.keys(where) as (keyof typeof where)[]).filter((k) => r[k]).map((k) => where[k]).join(', ') || null;
}

/** Все валюты, которые сейчас в ходу, одним запросом. Заявки не просматриваются: их валюты есть в процессах и полях. */
export async function usedCodes(db: Db): Promise<Set<string>> {
  const list = await db<{ code: string }[]>`
    select currency as code from accounts where archived_at is null
    union select orig_currency from operations where orig_currency is not null
    union select currency from accruals where currency is not null union select currency from payroll_items union select base_currency from payroll_items
    union select currency from pay_terms where currency is not null union select currency from pay_schemes where currency is not null and archived_at is null
    union select currency from payout_currencies union select currency from advances union select currency from deductions where currency is not null and archived_at is null
    union select value->'advance'->>'currency' from settings where key = 'payroll'
    union select unnest(array[base, quote]) from rate_sources where archived_at is null
    union select unnest(array[base, quote]) from rate_pairs
    union select unnest(array[code, base]) from (select distinct on (code) code, base from currency_pegs order by code, at desc) p where base is not null
    union select config->>'currency' from fields where archived_at is null and config->>'currency' is not null
    union select distinct r.data->>f.id from fields f join rows r on r.base_id = f.base_id where f.type = 'currency' and f.archived_at is null and r.deleted_at is null
    union select m[1] from processes p left join process_versions v on v.process_id = p.id and v.version = p.published cross join lateral regexp_matches(coalesce(v.def, p.draft)::text, '"([A-Z][A-Z0-9]{1,9})"', 'g') m where p.archived_at is null`;
  const out = new Set(list.map((x) => x.code).filter(Boolean));
  const main = mainCurrency();
  if (main) out.add(main);
  return out;
}
/** Обновляет отметку «в ходу» и возвращает эти валюты. */
export async function markUsed(db: Db): Promise<Set<string>> {
  const used = await usedCodes(db);
  await db`update currencies set used = code = any(${[...used]}) where used <> (code = any(${[...used]}))`;
  return used;
}
