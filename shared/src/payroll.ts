// Расчётный листок: начислено → удержано → вычтен выплаченный аванс → к выплате. Чистый расчёт без базы, все суммы целые в минимальных единицах.
import { live, tr } from './i18n.ts';
import { convertMinor } from './money.ts';

/** С чего считать: со всего начисленного, только со ставки и часов, с того, что осталось после прошлых удержаний. */
export type DeductionBase = 'accrued' | 'salary' | 'rest';
export const DEDUCTION_BASES: Record<DeductionBase, string> = live({ accrued: 'Со всего начисленного', salary: 'Только со ставки и часов', rest: 'С остатка после прошлых удержаний' });

/** Правило для одного человека. Порядок правил это порядок удержаний. */
export interface Rule {
  id: string;
  name: string;
  /** withhold: удержать с сотрудника. contribution: компания платит сверху, на сумму к выплате не влияет. */
  kind: 'withhold' | 'contribution';
  percent: number | null;
  amount: number | null;
  /** Валюта суммы и пределов. */
  currency: string | null;
  base: DeductionBase;
  monthLimit: number | null;
  totalLimit: number | null;
  /** Сколько уже удержано раньше, в валюте правила. */
  taken: number;
}
/** Невозвращённый аванс. */
export interface Debt {
  id: string;
  date: string;
  left: number;
  currency: string;
}
export interface Withheld {
  id: string;
  name: string;
  percent: number | null;
  base: DeductionBase;
  /** В валюте выплаты. */
  amount: number;
  /** То же в валюте правила: по этой сумме считается предел. */
  own: number;
  ownCurrency: string;
}
export interface AdvanceCut {
  id: string;
  date: string;
  amount: number;
  own: number;
  ownCurrency: string;
  /** Сколько останется вычесть потом, в валюте аванса. */
  left: number;
}
export interface Slip {
  accrued: number;
  withheld: Withheld[];
  advances: AdvanceCut[];
  contributions: Withheld[];
  /** К выплате. Меньше нуля, только если штрафы больше заработка и ведомость ещё не утверждена. */
  total: number;
  /** На сколько штрафы больше заработка: выплатили ноль, а остаток перенесли в следующую зарплату (next) или простили. */
  over?: { amount: number; next: boolean };
  /** Каких курсов не хватило: «EUR к USD». Тогда остальные суммы неполные. */
  missing: string[];
}

/** Процент от суммы. Половина единицы округляется вверх, хвосты двоичной записи не мешают: 1,005 это 1,01. */
export const share = (amount: number, percent: number): number => Math.round(Number(((amount * percent) / 100).toPrecision(15)));

export interface SlipInput {
  /** Начислено всего и из него ставка с часами, в валюте выплаты. */
  accrued: number;
  salary: number;
  currency: string;
  rules: Rule[];
  debts: Debt[];
  rate: (from: string, to: string) => number | null;
}
export function calcSlip({ accrued, salary, currency, rules, debts, rate }: SlipInput): Slip {
  const missing = new Set<string>();
  const turn = (amount: number, from: string, to: string): number | null => {
    if (from === to) return amount;
    const r = rate(from, to);
    if (r === null) missing.add(tr('{from} к {to}', { from, to }));
    return r === null ? null : convertMinor(amount, from, to, r);
  };
  let rest = Math.max(0, accrued);
  const take = (rule: Rule, roof: number): Withheld | null => {
    const unit = rule.currency ?? currency;
    const from = Math.max(0, rule.base === 'salary' ? salary : rule.base === 'rest' && rule.kind === 'withhold' ? rest : accrued);
    // Сумма в валюте правила известна точно, пока её ничто не урезало.
    let exact: number | null = rule.amount;
    let value = rule.amount !== null ? turn(rule.amount, unit, currency) : share(from, rule.percent!);
    const cap = (limit: number) => {
      const most = turn(limit, unit, currency);
      if (most !== null && value !== null && (value > most || (exact === null ? value === most : exact > limit))) [value, exact] = [most, limit];
    };
    if (rule.monthLimit !== null) cap(rule.monthLimit);
    if (rule.totalLimit !== null) cap(Math.max(0, rule.totalLimit - rule.taken));
    if (value !== null && value > roof) [value, exact] = [roof, null];
    if (!value || value <= 0) return null;
    const back = exact ?? turn(value, currency, unit);
    const own = back === null ? 0 : rule.totalLimit === null ? back : Math.min(back, rule.totalLimit - rule.taken);
    return own > 0 ? { id: rule.id, name: rule.name, percent: rule.percent, base: rule.base, amount: value, own, ownCurrency: unit } : null;
  };

  const withheld: Withheld[] = [];
  for (const rule of rules) {
    if (rule.kind !== 'withhold') continue;
    const x = take(rule, rest);
    if (!x) continue;
    withheld.push(x);
    rest -= x.amount;
  }
  const advances: AdvanceCut[] = [];
  for (const debt of debts) {
    const due = turn(debt.left, debt.currency, currency);
    if (due === null || rest <= 0) continue;
    const amount = Math.min(due, rest);
    // Вычли всё: долг закрыт ровно, без копейки, потерянной на пересчёте.
    const own = amount === due ? debt.left : Math.min(debt.left, turn(amount, currency, debt.currency) ?? 0);
    // Остаток меньше копейки валюты выплаты просто закрывается, иначе он висел бы вечно.
    if (own <= 0) continue;
    advances.push({ id: debt.id, date: debt.date, amount, own, ownCurrency: debt.currency, left: debt.left - own });
    rest -= amount;
  }
  const contributions = accrued > 0 ? rules.filter((r) => r.kind === 'contribution').map((r) => take(r, Infinity)).filter((x) => x !== null) : [];
  return { accrued, withheld, advances, contributions, total: accrued < 0 ? accrued : rest, missing: [...missing] };
}
/** Листок без удержаний: аванс и ведомости, утверждённые до их появления. */
export const plainSlip = (total: number): Slip => ({ accrued: total, withheld: [], advances: [], contributions: [], total, missing: [] });
/** Ставка сменилась посреди месяца: оклад сложился по дням и на обычную долю ставки не похож. */
export const rateVaried = (x: { base: number | null; baseFull: number | null; days: number | null; daysTotal: number | null }): boolean => !!x.daysTotal && x.base !== null && x.baseFull !== null && x.base !== Math.round((x.baseFull * (x.days ?? 0)) / x.daysTotal);
export const sumOf = (list: { amount: number }[]): number => list.reduce((s, x) => s + x.amount, 0);
