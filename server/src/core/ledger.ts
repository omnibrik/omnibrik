// Деньги. Проведённая операция не меняется: её можно только отменить, след остаётся.
import { tr } from '@crm/shared/i18n';
import { convertMinor, mainCurrency } from '@crm/shared/money';
import type { Db, Fragment } from '../db.ts';
import { dayNow } from './day.ts';
import { bad, conflict, missing } from './errors.ts';
import { rateAt, rateOn, rateRules } from './rates.ts';

export interface NewOperation {
  kind: 'income' | 'expense' | 'transfer';
  /** 'ГГГГ-ММ-ДД', по умолчанию сегодня. */
  date?: string;
  accountId: string;
  toAccountId?: string | null;
  /** В минимальных единицах валюты currency, больше нуля. */
  amount: number;
  /** Валюта суммы. По умолчанию валюта счёта; другая пересчитывается по курсу на дату операции. */
  currency?: string | null;
  /** Каким набором курсов пересчитывать; по умолчанию основным. */
  rateSetId?: string | null;
  /** Для перевода между валютами: сколько пришло на второй счёт. Без неё считается по курсу. */
  toAmount?: number | null;
  categoryId?: string | null;
  teamId?: string | null;
  projectId?: string | null;
  partnerRowId?: string | null;
  requestId?: string | null;
  comment?: string;
  userId: string | null;
}

const monthOf = (date: string) => `${date.slice(0, 7)}-01`;

/** Держит месяц открытым до конца транзакции, чтобы его не закрыли посередине. */
export async function needOpenMonth(db: Db, date: string): Promise<void> {
  const month = monthOf(date);
  await db`select pg_advisory_xact_lock_shared(hashtextextended(${`month:${month}`}, 0))`;
  const [closed] = await db`select 1 from closed_months where month = ${month}`;
  if (closed) throw conflict(tr('Месяц {month}.{month2} закрыт, операции за него не меняются', { month: month.slice(5, 7), month2: month.slice(0, 4) }));
}

/** День, которым можно провести деньги задним числом. Он ещё впереди или его месяц закрыт: сегодня. */
export async function openDay(db: Db, date: string): Promise<string> {
  const today = await dayNow(db);
  if (date >= today || monthOf(date) === monthOf(today)) return date < today ? date : today;
  await db`select pg_advisory_xact_lock_shared(hashtextextended(${`month:${monthOf(date)}`}, 0))`;
  return (await db`select 1 from closed_months where month = ${monthOf(date)}`).length ? today : date;
}

/** Дальше этого предела число уже не точное: копейки пропали бы молча. */
function whole(amount: number): number {
  if (!Number.isSafeInteger(amount)) throw bad('Слишком большая сумма');
  return amount;
}
export async function postOperation(db: Db, op: NewOperation): Promise<string> {
  if (!Number.isSafeInteger(op.amount) || op.amount <= 0) throw bad('Сумма должна быть больше нуля');
  const date = op.date ?? (await dayNow(db));
  await needOpenMonth(db, date);
  if (op.categoryId) {
    const [c] = await db<{ kind: string }[]>`select kind from categories where id = ${op.categoryId}`;
    if (!c) throw missing('Такой статьи нет');
    if (c.kind !== op.kind) throw bad(op.kind === 'transfer' ? 'У перевода не бывает статьи' : 'Статья не подходит к виду операции');
  }
  const ids = [op.accountId, ...(op.toAccountId ? [op.toAccountId] : [])];
  // Держим счёт, чтобы его валюту не сменили между пересчётом и записью.
  const found = await db<{ id: string; currency: string }[]>`select id, currency from accounts where id = any(${ids}::uuid[]) and archived_at is null for key share`;
  const currencyOfAccount = (id: string) => {
    const a = found.find((x) => x.id === id);
    if (!a) throw missing('Такого счёта нет');
    return a.currency;
  };
  const account = currencyOfAccount(op.accountId);
  const rateFor = async (from: string, to: string, set?: string | null) => {
    const r = await rateAt(db, from, to, date, set);
    if (r.old && rateRules().block) throw conflict(tr('Курс {from} к {to} старый: его не подтверждали {n} {n|час|часа|часов}. Обновите его в разделе «Финансы», «Курсы» и повторите', { from, to, n: Math.round(r.hours!) }));
    return r.rate;
  };
  const convert = async (amount: number, from: string, to: string) => {
    const rate = await rateFor(from, to, op.rateSetId);
    if (!rate) throw bad(tr('Нет курса {from} к {to}. Добавьте его в разделе «Финансы», «Курсы»', { from, to }));
    const result = whole(convertMinor(amount, from, to, rate));
    if (result <= 0) throw bad('После пересчёта сумма получилась нулевой');
    return { rate, result };
  };
  const foreign = op.currency && op.currency !== account ? op.currency : null;
  const converted = foreign ? await convert(op.amount, foreign, account) : null;
  const amount = converted?.result ?? op.amount;
  const target = op.toAccountId ? currencyOfAccount(op.toAccountId) : null;
  const received = target ? (op.toAmount ?? (target === account ? amount : (await convert(amount, account, target)).result)) : null;
  // Сумма в основной валюте нужна отчётам. Нет курса: операция всё равно проходит, но в общий итог не войдёт.
  const main = mainCurrency();
  const toMain = main ? await rateFor(account, main) : null;
  const [r] = await db<{ id: string }[]>`insert into operations ${db({
    kind: op.kind, date, account_id: op.accountId, to_account_id: op.toAccountId ?? null, amount,
    orig_amount: foreign ? op.amount : null, orig_currency: foreign, rate: converted?.rate ?? null, main_amount: main && toMain ? whole(convertMinor(amount, account, main, toMain)) : null,
    to_amount: received, category_id: op.categoryId ?? null, team_id: op.teamId ?? null,
    project_id: op.projectId ?? null, partner_row_id: op.partnerRowId ?? null, request_id: op.requestId ?? null,
    comment: op.comment ?? '', created_by: op.userId,
  })} returning id`;
  return r.id;
}

export async function cancelOperation(db: Db, id: string, userId: string, reason: string): Promise<void> {
  if (!reason.trim()) throw bad('Напишите причину отмены');
  const [op] = await db<{ date: string; cancelled_at: Date | null }[]>`select date, cancelled_at from operations where id = ${id} for update`;
  if (!op) throw missing('Такой операции нет');
  if (op.cancelled_at) throw conflict('Операция уже отменена');
  await needOpenMonth(db, op.date);
  await db`update operations set cancelled_at = now(), cancelled_by = ${userId}, cancel_reason = ${reason.trim()} where id = ${id}`;
}

export interface NewAccrual {
  userId: string;
  kind: 'base' | 'task' | 'bonus' | 'penalty' | 'percent';
  /** Штраф передаётся отрицательным числом. */
  amount: number;
  /** Валюта суммы; по умолчанию основная. */
  currency?: string | null;
  date?: string;
  requestId?: string | null;
  comment?: string;
  createdBy: string | null;
  /** Остаток, перенесённый из этой ведомости. */
  fromPayroll?: string;
}
/** Начисление попадёт в ведомость за месяц своей даты. */
export async function addAccrual(db: Db, a: NewAccrual): Promise<string> {
  if (!Number.isSafeInteger(a.amount) || a.amount === 0) throw bad('Сумма начисления не может быть нулевой');
  // Комиссию по заявке исправляет обратное начисление: оно остаётся в той же строке ведомости.
  const reversal = a.kind === 'percent' && !!a.requestId;
  if (a.kind === 'penalty' ? a.amount > 0 : a.amount < 0 && !reversal) throw bad('Штраф уменьшает зарплату, остальные начисления увеличивают');
  const [r] = await db<{ id: string }[]>`insert into accruals ${db({
    user_id: a.userId, kind: a.kind, amount: a.amount, currency: a.currency ?? null, date: a.date ?? (await dayNow(db)), request_id: a.requestId ?? null, comment: a.comment ?? '', created_by: a.createdBy, from_payroll: a.fromPayroll ?? null,
  })} returning id`;
  return r.id;
}

/** Комментарий начисления c. В комиссии он говорит, по какой ставке посчитано: кому чужая ставка не открыта, видит вместо расчёта название правила. */
export const accrualNote = (db: Db, open: Fragment | boolean): Fragment =>
  db`case when ${open} then c.comment else coalesce((select x.name from commissions k join commission_rules x on x.id = k.rule_id where k.accrual_id = c.id), c.comment) end` as unknown as Fragment;

// ——— Часы для оплаты ———

/** Часы сотрудника за дни с from по to включительно. hours: одобренные, за них платят. waiting: ещё ждут одобрения. Доли часа допустимы. */
export type HoursSource = (db: Db, userId: string, from: string, to: string) => Promise<{ hours: number; waiting: number }>;
let hours: HoursSource | null = null;
/** Модуль учёта времени отдаёт часы зарплате. Пока источника нет, оплата «за час» не предлагается. */
export const registerHours = (source: HoursSource | null): void => void (hours = source);
export const hoursSource = (): HoursSource | null => hours;

/** Ставка часа, которая зависит от уровня: с какого дня какая. price null: с этого дня ставки у уровня нет. */
export interface LevelPrice {
  from: string;
  price: number | null;
  currency: string | null;
}
export type LevelPrices = (db: Db, userIds: string[]) => Promise<Map<string, LevelPrice[]>>;
let levelPrices: LevelPrices = async () => new Map();
/** Модуль мотивации отдаёт ставки уровней зарплате: они действуют там, где в назначенной схеме своя ставка часа не вписана. */
export const registerLevelPrices = (source: LevelPrices): void => void (levelPrices = source);
/** По дням от старых к новым. */
export const levelPricesOf: LevelPrices = (db, userIds) => levelPrices(db, userIds);

/** Убирает начисление, внесённое человеком, пока ведомость с ним не утверждена. */
export async function removeAccrual(db: Db, id: string): Promise<void> {
  const [a] = await db`select a.request_id, a.payroll_id, (select true from dismissals d left join operations o on o.id = d.operation_id where d.id = a.dismissal_id and o.cancelled_at is null) as settled from accruals a where a.id = ${id} for update`;
  if (!a) throw missing('Такого начисления нет');
  const [p] = a.payroll_id ? await db`select status from payrolls where id = ${a.payroll_id} for share` : [];
  if (a.request_id) throw conflict('Начисление пришло из заявки. Исправьте его обратным начислением');
  if (a.settled) throw conflict('Начисление уже выплачено в расчёте при увольнении');
  if (p?.status === 'approved' || p?.status === 'paid') throw conflict('Ведомость уже утверждена, начисления в ней не меняются');
  await db`delete from accruals where id = ${id}`;
}

/**
 * Считает сумму в основной валюте операциям, у которых в день записи не было курса, и начальным остаткам счетов. Закрытые месяцы не трогает.
 * companies: только у этих компаний. closed: основную валюту выбрали впервые, итогов не было ни у одного месяца, поэтому закрытые тоже входят.
 */
export async function fillMain(db: Db, companies: string[] | null = null, { main = mainCurrency(), closed = false }: { main?: string | null; closed?: boolean } = {}): Promise<number> {
  if (!main) return 0;
  const today = await dayNow(db);
  for (const a of await db<{ id: string; opening: number; currency: string }[]>`select id, opening, currency from accounts where opening_main is null and ${companies ? db`company_id = any(${companies}::uuid[])` : db`true`} for update`) {
    const rate = a.opening === 0 ? 1 : await rateOn(db, a.currency, main, today);
    const amount = rate && convertMinor(a.opening, a.currency, main, rate);
    if (amount !== null && Number.isSafeInteger(amount)) await db`update accounts set opening_main = ${amount} where id = ${a.id}`;
  }
  const list = await db<{ id: string; date: string; amount: number; currency: string }[]>`select o.id, o.date, o.amount, a.currency from operations o join accounts a on a.id = o.account_id
    where o.main_amount is null and ${companies ? db`a.company_id = any(${companies}::uuid[])` : db`true`} and ${closed ? db`true` : db`not exists (select 1 from closed_months m where m.month = date_trunc('month', o.date)::date)`} order by o.date`;
  let filled = 0;
  if (!closed) for (const month of new Set(list.map((o) => monthOf(o.date)))) await needOpenMonth(db, month);
  // Операций за день много, а курс у них один.
  const rates = new Map<string, number | null>();
  for (const o of list) {
    const key = `${o.currency}:${o.date}`;
    if (!rates.has(key)) rates.set(key, await rateOn(db, o.currency, main, o.date));
    const rate = rates.get(key) ?? null;
    const amount = rate && convertMinor(o.amount, o.currency, main, rate);
    if (amount === null || !Number.isSafeInteger(amount)) continue;
    await db`update operations set main_amount = ${amount} where id = ${o.id} and main_amount is null`;
    filled++;
  }
  return filled;
}
