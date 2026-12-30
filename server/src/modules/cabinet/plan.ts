// Место для графика смен. Раздел с графиком отдаёт сюда план, и он сам появляется рядом с фактом: в кабинете, в табеле и в выгрузке.
import type { PlanDay } from '@crm/shared/worktime';
import type { Db } from '../../db.ts';

/** Сотрудник → день → план. Дни, на которые смены нет, не возвращаются. from и to включительно. */
export type PlanSource = (db: Db, userIds: string[], from: string, to: string) => Promise<Map<string, Map<string, PlanDay>>>;
let source: PlanSource | null = null;
export const registerPlan = (s: PlanSource | null): void => void (source = s);
export const hasPlan = (): boolean => !!source;
export const planOf: PlanSource = async (db, userIds, from, to) => (source ? source(db, userIds, from, to) : new Map());
