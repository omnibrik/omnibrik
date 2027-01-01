// Перевод: trDeep. Строки этого файла переводятся целиком, когда документ собран.
// Стойка записи: блоки страниц и права, одинаковые у салона, стоматологии и медицинского центра.
import type { FieldDef } from '@crm/shared/fields';
import type { ReportConfig } from '@crm/shared/report';
import { calc, count, is, only, period, report } from '@crm/shared/report-samples';
import type { Cap } from '@crm/shared/rights';
import type { Block } from '@crm/shared/section';
import { own as show } from '../../views/samples.ts';
import { PAYMENTS, SERVICES, VISITS } from './common.ts';

export const tasks: Block = { id: 'tasks', kind: 'tasks', width: 'half', title: '' };
export const start = (title: string, ...keys: string[]): Block => ({ id: 'start', kind: 'start', width: 'half', title, processIds: keys.map((k) => `processes.${k}`) });
/** Календарь записей. Отменённых в нём нет: их время свободно. */
export const day = (title: string, ...more: string[]): Block => ({
  id: 'day', kind: 'base', width: 'full', title, baseId: VISITS, view: 'calendar', calendar: 'day', processId: 'processes.visit_desk', field: 'vi_at', columns: ['vi_name', 'vi_service', 'vi_master', 'vi_status', ...more], filter: only(is('vi_status', 'ne', 'cancel')),
});
export const owe: Block = {
  id: 'owe', kind: 'base', width: 'full', title: 'Кто ещё не заплатил', baseId: PAYMENTS, view: 'table', field: null, columns: ['pm_client', 'pm_what', 'pm_sum', 'pm_until', 'pm_status'], filter: only(is('pm_status', 'in', ['wait', 'late'])),
};
export const income: Block = show('income', 'third', 'Пришло за месяц', report('base', PAYMENTS, { view: 'number', compare: 'prev', period: period('month', 'pm_paid'), filter: only(is('pm_status', 'eq', 'paid')), measures: [calc('sum', 'Пришло', 'sum', 'pm_sum')] }));
/** Число за месяц по записям: сколько пришли, а с more что угодно ещё. */
export const month = (id: string, title: string, more: Partial<ReportConfig> = {}): Block =>
  show(id, 'third', title, report('base', VISITS, { view: 'number', compare: 'prev', period: period('month', 'vi_at'), filter: only(is('vi_status', 'eq', 'came')), measures: [count('n', 'Визитов')], ...more }));
export const missed: Block = month('missed', 'Не пришли за месяц', { filter: only(is('vi_status', 'eq', 'missed')), measures: [count('n', 'Не пришли', undefined, 'down')] });
export const earned: Block = month('earned', 'Начислено за месяц', { measures: [calc('sum', 'Начислено', 'sum', 'vi_earned')] });
/** Услуги на странице управляющего: сразу видно, где нет цены и кто что делает. */
export const jobs = (...more: string[]): Block => ({ id: 'jobs', kind: 'base', width: 'full', title: 'Услуги: цены и кто делает', baseId: SERVICES, view: 'table', field: null, columns: ['sv_name', 'sv_price', 'sv_minutes', 'sv_who', 'sv_share', 'sv_again', 'sv_open', ...more], filter: only() });

/** Права «только видит» на всё, кроме названных полей. */
export const except = (list: FieldDef[], ...open: string[]): string[] => list.map((f) => f.id).filter((id) => !open.includes(id));
export const BOSS: Cap[] = ['finance_view', 'finance_operate', 'finance_settings', 'finance_close', 'payroll_prepare', 'payroll_approve', 'reports', 'personal', 'schedule', 'time'];
