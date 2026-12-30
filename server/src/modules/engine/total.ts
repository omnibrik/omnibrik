// Шаг «Посчитать по базе» и сложение сумм в разных валютах.
import { isEmpty, kindOf, type Json } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { convertMinor, currencyOf, mainCurrency } from '@crm/shared/money';
import type { TotalStep } from '@crm/shared/process';
import { bad } from '../../core/errors.ts';
import { orderSql, valueSql, whereSql } from '../../core/filter-sql.ts';
import { rateNow } from '../../core/rates.ts';
import { loadBase, toRow } from '../../core/rows.ts';
import { afresh, type Fragment } from '../../db.ts';
import type { Run } from './run.ts';
import { rowTyped } from './values.ts';

type Rates = { setId: string | null } | null | undefined;
interface Part {
  currency: string | null;
  amount: number;
}
/** Сумма в валюте to. Разные валюты складываются только по выбранному набору курсов. */
export function exchange(part: Part, to: string | null, rates: Rates): number {
  if (!part.currency || !to || part.currency === to) return part.amount;
  if (!rates) throw bad(tr('Суммы в разных валютах: {from} и {to}. Выберите в этом шаге набор курсов', { from: part.currency, to }));
  const rate = rateNow(part.currency, to, rates.setId);
  if (!rate) throw bad(tr('Нет курса {from} к {to}. Добавьте его в разделе «Финансы», «Курсы» и повторите шаг', { from: part.currency, to }));
  return convertMinor(part.amount, part.currency, to, rate);
}
export const addUp = (parts: Part[], to: string | null, rates: Rates): number => Number(parts.reduce((sum, p) => sum + exchange(p, to, rates), 0).toPrecision(15));


async function measure(run: Run, step: TotalStep): Promise<Json | undefined> {
  const { db, values, data } = run;
  if (!step.baseId) throw bad('Не выбрана база');
  const base = await loadBase(db, step.baseId);
  const fits = { sql: db`r.base_id = ${base.id} and r.deleted_at is null and ${whereSql(db, base.fields, values.bind(step.filter, base.fields))}` };
  if (step.op === 'count') return values.convert({ value: (await afresh(db<{ n: number }[]>`select count(*) as n from rows r where ${fits.sql}`))[0].n }, step.field, data);

  const f = base.fields.find((x) => x.id === step.of);
  if (!f) throw bad(tr('В базе «{base}» больше нет поля, по которому считает этот шаг', { base: base.name }));
  const money = kindOf(f) === 'money';
  const to = money ? currencyOf(step.field, data) : null;
  /** Поле результата принимает число или сумму уже в своей валюте. */
  const fit = (value: Json | undefined) => values.convert({ value, field: money ? { ...f, type: 'money', currency: to ?? undefined, currencyField: undefined } : { ...f, type: kindOf(f) } }, step.field, data);

  if (step.op === 'first' || step.op === 'last') {
    const [raw] = await afresh(db`select r.* from rows r where ${fits.sql} and r.data ? ${f.id} order by ${orderSql(db, base.fields, [{ field: step.order ?? '@created', desc: step.op === 'last' }])} limit 1`);
    if (!raw) return undefined;
    const t = rowTyped(base.fields, toRow(raw), f.id);
    return money && typeof t.value === 'number' ? fit(exchange({ currency: currencyOf(f, t.data), amount: t.value }, to, step.rates)) : values.convert(t, step.field, data);
  }

  const v = { sql: valueSql(db, db`r` as unknown as Fragment, f) };
  if (!money && kindOf(f) !== 'number') {
    const [r] = await afresh(db<{ v: string | null }[]>`select ${step.op === 'min' ? db`min` : db`max`}(${v.sql} collate "C") as v from rows r where ${fits.sql}`);
    return isEmpty(r.v) ? undefined : fit(r.v);
  }
  const code = { sql: money ? db`coalesce(${f.currencyField ? db`nullif(r.data ->> ${f.currencyField}, '')` : db`null`}, ${f.currency ?? mainCurrency()})` : db`null::text` };
  const groups = await afresh(db<{ currency: string | null; n: number; sum: number; min: number; max: number }[]>`select ${code.sql} as currency, count(${v.sql}) as n, sum(${v.sql}) as sum, min(${v.sql}) as min, max(${v.sql}) as max
    from rows r where ${fits.sql} and ${v.sql} is not null group by 1 order by 1`);
  if (!groups.length) return step.op === 'sum' ? fit(0) : undefined;
  const parts = (key: 'sum' | 'min' | 'max') => groups.map((g) => ({ currency: g.currency, amount: g[key] }));
  if (step.op === 'min' || step.op === 'max') return fit(Math[step.op](...parts(step.op).map((p) => exchange(p, to, step.rates))));
  const sum = addUp(parts('sum'), to, step.rates);
  if (step.op === 'sum') return fit(sum);
  const avg = sum / groups.reduce((n, g) => n + g.n, 0);
  return fit(money ? Math.round(avg) : Number(avg.toPrecision(15)));
}

export async function total(run: Run, step: TotalStep): Promise<void> {
  const value = (await measure(run, step)) ?? null;
  run.setData({ [step.field.id]: value });
  await run.log('calc', tr('«{name}» = {value}', { name: step.field.name, value: await run.values.result(step.field.id) }), { stepId: step.id });
}
