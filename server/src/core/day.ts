// Каким числом записать деньги. День у компании свой: в Гринвиче уже первое, а у неё ещё тридцать первое, и это другой месяц ведомости.
import type { Db } from '../db.ts';
import { instant, loadWorkdays, nextDate, zoned } from '../modules/engine/time.ts';

/** Сегодня по часам компании, ГГГГ-ММ-ДД. */
export const dayNow = async (db: Db): Promise<string> => zoned(new Date(), (await loadWorkdays(db)).timezone).date;
/** Начало, полдень и конец этого дня по часам компании. */
export async function dayOf(db: Db, date: string): Promise<{ start: Date; noon: Date; end: Date; today: string }> {
  const { timezone } = await loadWorkdays(db);
  return { start: instant(date, '00:00', timezone), noon: instant(date, '12:00', timezone), end: new Date(instant(nextDate(date), '00:00', timezone).getTime() - 1), today: zoned(new Date(), timezone).date };
}
