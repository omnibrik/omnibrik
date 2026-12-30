import { useQuery } from '@tanstack/react-query';
import { locale, mark, tr } from '@crm/shared/i18n';
import type { Debt, Slip } from '@crm/shared/payroll';
import { can, ledFor, type Access, type Cap } from '@crm/shared/rights';
import { isoDay } from '@crm/shared/zone';
import { api, type ApiFail, useGet } from '../../app/api';
import { useMe } from '../../app/session';

export interface Account {
  id: string;
  name: string;
  kind: 'bank' | 'cash' | 'wallet';
  currency: string;
  companyId: string;
  archived: boolean;
  /** null: нет права видеть деньги. */
  opening: number | null;
  balance: number | null;
  main: number | null;
  operations: number;
  difference: number | null;
  missing: number;
}
export interface Category { id: string; key: string | null; name: string; kind: 'income' | 'expense'; parentId: string | null; archived: boolean }
export interface Project { id: string; name: string; archived: boolean }
export interface CurrencyRow { code: string; name: string; symbol: string; digits: number; archived: boolean; main: boolean; used: boolean;
  /** own: название своё, а не из каталога. custom: валюты в каталоге нет. */
  own: boolean; custom: boolean; peg: { base: string; rate: number } | null;
}
export interface MonthRow { month: string; operations: number; closedAt: string | null; closedBy: string | null }
export interface Operation {
  id: string; no: number; kind: 'income' | 'expense' | 'transfer'; date: string; accountId: string | null; account: string; companyId: string | null; toCompanyId: string | null; currency: string; amount: number;
  toAccountId: string | null; toAccount: string | null; toCurrency: string | null; toAmount: number | null;
  origAmount: number | null; origCurrency: string | null; rate: number | null; mainAmount: number | null;
  category: string | null; team: string | null; project: string | null; partner: string | null; requestId: string | null; requestNo: number | null;
  comment: string; author: string | null; createdAt: string; cancelledAt: string | null; cancelledBy: string | null; cancelReason: string | null; closed: boolean;
}
export interface OperationsReply {
  items: Operation[]; total: number; main: string | null;
  totals: { income: number; expense: number; missing: number; live: number; byCurrency: { currency: string; income: number; expense: number }[] };
}
export interface BudgetItem { id: string; name: string; kind: 'income' | 'expense'; parentId: string | null; archived: boolean; plan: number | null; fact: number; missing: number }
export interface Cashflow {
  months: string[]; currency: string | null; income: number[]; expense: number[]; net: number[]; missing: number;
  rows: { id: string | null; name: string; kind: 'income' | 'expense'; values: number[]; total: number; missing: number }[];
  currencies: { currency: string; opening: number; income: number[]; expense: number[]; transfers: number[]; closing: number[] }[];
  /** Переводы между своими компаниями: в общем итоге их нет, а в отчёте одной компании видны. */
  between: { arrived: number[]; sent: number[] } | null;
}
export interface RateCell { rate: number; own: boolean; at: string | null; checkedAt: string | null; asOf: string | null; source: string | null; author: string | null; stale: boolean; hours: number | null; peg: { base: string; rate: number } | null }
export interface RateSetRow { id: string; key: string | null; name: string; parentId: string | null; markup: number; sources: string[]; everyMinutes: number; updatedAt: string | null; nextAt: string | null; error: string | null; archived: boolean }
export interface RatesReply {
  main: string | null; currencies: string[]; /** Сколько включённых валют не показано: ими пока не пользуются. */ hidden: number; rules: { maxAgeHours: number | null; block: boolean }; sets: RateSetRow[]; cells: Record<string, Record<string, RateCell | null>>;
  doubts: { setId: string; code: string; rate: number; oldRate: number; source: string; asOf: string | null; at: string }[];
  providers: { id: string; name: string; about: string; site: string | null; own: boolean }[]; mayChange: boolean;
  /** Кто вводит курс руками и какой скачок ждёт проверки: правила компании. */
  mayRate: boolean; jump: number | null;
}
export interface RateSource { id: string; name: string; base: string; quote: string; url: string; path: string; everyMinutes: number; header: string | null; headerValue: string | null; secret: string | null; usedBy: string[]; archived: boolean }
/** secrets: null, если имена секретов этому человеку не видны. */
export interface SourcesReply { sources: RateSource[]; secrets: string[] | null }
export interface PayScheme { id: string; name: string; monthly: boolean; hourly: boolean; rate: number | null; currency: string | null; people: number; archived: boolean }
export interface PayTerm { id: string; userId: string; name: string; from: string; schemeId: string; scheme: string; monthly: boolean; hourly: boolean; rate: number | null; currency: string }
export type PayStatus = 'draft' | 'review' | 'approved' | 'paid';
export type SheetKind = 'salary' | 'advance';
export type LineKind = 'salary' | 'hours' | 'advance' | 'base' | 'task' | 'percent' | 'bonus' | 'penalty';
export interface Line { kind: LineKind; currency: string; amount: number; count: number; rate: number | null; paid: number | null; hours?: number; price?: number }
export interface Settlement { userId: string; teamId: string | null; lastDay: string; amount: number; currency: string; main: number | null; request: { id: string; no: number } }
export interface PayItem { userId: string; teamId: string | null; baseFull: number | null; base: number | null; baseCurrency: string; days: number | null; daysTotal: number | null; currency: string; lines: Line[]; slip: Slip | null; total: number | null; main: number | null; /** Сумму аванса исправил человек. */ manual: boolean }
export interface Accrual { id: string; userId: string; kind: LineKind; amount: number; currency: string; date: string; comment: string; author: string | null; request: { id: string; no: number; title: string } | null; mayRemove?: boolean }
export interface Sheet {
  month: string; kind: SheetKind; companyId: string; /** Авансы в компании включены. */ advance: boolean; sheets: null; view: 'all' | 'total' | 'team'; currency: string | null; people: PayItem[]; settled: Settlement[]; total: number | null; gaps: string[]; free: number; why: string | null;
  can: Record<'build' | 'add' | 'review' | 'back' | 'approve' | 'pay', boolean>;
  payroll: { id: string; status: PayStatus; rev: number; builders: string[]; approvedBy: string | null; approvedAt: string | null; paidAt: string | null; warnings: string[]; rates: { main: string; at: string; prices: Record<string, number> } | null; requestId: string | null; operationId: string | null } | null;
}
/** Ведомости всех компаний за месяц и общий итог. */
export interface SheetGroup { month: string; kind: SheetKind; companyId: null; advance: boolean; view: Sheet['view']; currency: string | null; sheets: Sheet[]; total: number | null; gaps: string[] }
export interface PersonSheet { month: string; kind: SheetKind; status: PayStatus; item: PayItem; accruals: Accrual[] }
export interface PayRules { finalPay: 'separate' | 'payroll'; advance: { mode: 'off' | 'percent' | 'fixed' | 'days'; percent: number; amount: number; currency: string | null; day: number } }
export interface Mine { leads: boolean; open: Accrual[]; debts: Debt[]; slips: { id: string; month: string; kind: SheetKind; companyId: string; status: PayStatus; approvedAt: string | null; paidAt: string | null; item: PayItem; accruals: Accrual[] }[] }
export interface Overview {
  main: string | null; month: string; setup: { currency: boolean; account: boolean; started: boolean; mayChange: boolean };
  accounts: Account[] | null; total: { main: number; missing: number } | null; flow: { income: number; expense: number; missing: number } | null; budget: BudgetItem[] | null;
  waiting: { payrolls: { id: string; month: string; kind: SheetKind; companyId: string; status: PayStatus; mine: boolean }[]; doubts: number; rateErrors: number; unrated: number };
}

export const FIN = ['/finance'];
/** После правки справочников обновляем ещё и общие списки. */
export const BOOKS = ['/finance', '/directory', '/rates'];

export const STATUS: Record<PayStatus, { name: string; color: string }> = {
  draft: { name: tr('Черновик'), color: 'slate' }, review: { name: tr('На проверке'), color: 'gold' }, approved: { name: tr('Утверждена'), color: 'blue' }, paid: { name: tr('Выплачена'), color: 'green' },
};
export const LINES: Record<LineKind, string> = { salary: tr('Ставка'), hours: tr('По часам'), advance: tr('Аванс'), base: tr('Доплата к ставке'), task: tr('За задачи'), percent: tr('Комиссии'), bonus: tr('Премии'), penalty: tr('Штрафы') };
export const SHEET_KIND: Record<SheetKind, string> = { salary: mark('Зарплата'), advance: mark('Аванс') };
export const sheetTitle = (kind: SheetKind, month: string) => (kind === 'advance' ? tr('Аванс за {month}', { month: monthName(month) }) : tr('Зарплата за {month}', { month: monthName(month) }));
export const KIND = { income: tr('Доход'), expense: tr('Расход'), transfer: tr('Перевод') } as const;
export const ACCOUNT_KIND = { bank: tr('Банк'), cash: tr('Наличные'), wallet: tr('Кошелёк') } as const;

function rightsIn(access: Access) {
  const has = (...caps: Cap[]) => caps.some((c) => can(access, c));
  const money = has('finance_view', 'finance_operate');
  const pay = has('payroll_prepare', 'payroll_approve', 'personal', 'finance_operate') || ledFor(access, 'accruals', 'pay').length > 0;
  const rates = has('finance_view', 'finance_operate', 'finance_settings', 'finance_close', 'payroll_prepare', 'payroll_approve');
  return { has, money, pay, rates, inside: rates, operate: has('finance_operate'), settings: has('finance_settings'), close: has('finance_close') };
}
export const useRights = () => rightsIn(useMe().access);
export const useTabs = () => financeTabs(useMe().access);
/** Вкладки раздела. По ним же ищет быстрый поиск. */
export function financeTabs(access: Access) {
  const r = rightsIn(access);
  return [
    { path: '/finance', name: tr('Сводка'), show: r.inside },
    { path: '/finance/operations', name: tr('Операции'), show: r.money },
    { path: '/finance/budget', name: tr('Бюджет'), show: r.money },
    { path: '/finance/cashflow', name: tr('Движение денег'), show: r.money },
    { path: '/finance/payroll', name: tr('Зарплата'), show: r.pay },
    { path: '/finance/rates', name: tr('Курсы'), show: r.rates },
    { path: '/finance/settings', name: tr('Настройки'), show: r.settings || r.close },
  ];
}

export const localToday = () => new Date().toLocaleDateString('en-CA');
export const thisMonth = () => localToday().slice(0, 7);
export const addMonths = (m: string, n: number) => isoDay(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 1 + n, 1)).slice(0, 7);
export const lastDay = (m: string) => isoDay(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0));
export const monthName = (m: string) => new Date(`${m}-01T00:00:00`).toLocaleDateString(locale(), { month: 'long', year: 'numeric' }).replace(/\s*г\.$/, '');
export const monthShort = (m: string) => new Date(`${m}-01T00:00:00`).toLocaleDateString(locale(), { month: 'short', year: '2-digit' }).replace(/\s*г\.$/, '');
export const dayText = (d: string) => new Date(`${d.slice(0, 10)}T00:00:00`).toLocaleDateString(locale());
export const whenText = (iso: string) => new Date(iso).toLocaleString(locale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
export const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** Курс: шесть значащих цифр хватает, чтобы узнать число. */
export const rateText = (n: number) => n.toLocaleString(locale(), n >= 1000 ? { maximumFractionDigits: 2 } : { maximumSignificantDigits: 6 });

/** Сколько назад курс последний раз подтвердили. */
export const ageText = (hours: number): string => (hours < 1 ? tr('меньше часа назад') : hours < 48 ? tr('{n} {n|час|часа|часов} назад', { n: Math.floor(hours) }) : tr('{n} {n|день|дня|дней} назад', { n: Math.floor(hours / 24) }));
export const everyText = (minutes: number): string =>
  minutes === 1440 ? tr('Раз в день') : minutes === 1 ? tr('Раз в минуту') : minutes === 60 ? tr('Раз в час') : minutes % 60 === 0 ? tr('Раз в {n} {n|час|часа|часов}', { n: minutes / 60 }) : tr('Раз в {n} {n|минуту|минуты|минут}', { n: minutes });

export const query = (o: Record<string, string | number | undefined | null>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== null && v !== '') p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
};

/** Пересчёт на лету. Пустая или неверная сумма не отправляется. */
export function useConvert(o: { amount: string; from: string | null; to: string | null; set?: string | null; date?: string | null }) {
  const amount = o.amount.trim();
  const on = !!amount && /^[\d\s.,]+$/.test(amount) && !!o.from && !!o.to;
  return useQuery<{ amount: number; rate: number }, ApiFail>({
    queryKey: [`/finance/convert${query({ ...o, amount })}`], enabled: on, staleTime: 5_000, retry: false, placeholderData: (old) => (on ? old : undefined),
    queryFn: () => api.post('/finance/convert', { ...o, amount }),
  });
}
export const useAccounts = () => useGet<Account[]>('/finance/accounts');
