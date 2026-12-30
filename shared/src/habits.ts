// Привычки страны: с какого дня неделя, вид дат на английском, размер бумаги. Отвечает на это компания, вопросы лежат в choices.ts.
// Сервер держит ответы в памяти рядом с языком компании, сайт получает их вместе с названием системы.

export interface Habits {
  week: 'monday' | 'sunday' | 'saturday';
  /** gb: 31/12/2026, us: 12/31/2026, iso: 2026-12-31. По-русски дата всегда 31.12.2026. */
  dates: 'gb' | 'us' | 'iso';
  paper: 'A4' | 'Letter';
}
export const USUAL_HABITS: Habits = { week: 'monday', dates: 'gb', paper: 'A4' };
let now: Habits = USUAL_HABITS;
export const habits = (): Habits => now;
export const setHabits = (h: Habits): void => void (now = h);

const FIRST = { monday: 1, sunday: 0, saturday: 6 };
/** Сколько дней прошло с начала недели: 0 у первого дня. day как у getDay(): 0 это воскресенье. */
export const daysIntoWeek = (day: number): number => (day - FIRST[now.week] + 7) % 7;
/** Дни недели в привычном порядке. Номера те же, что везде: 1 понедельник, 7 воскресенье. */
export const weekOrder = (): number[] => [1, 2, 3, 4, 5, 6, 7].sort((a, b) => daysIntoWeek(a % 7) - daysIntoWeek(b % 7));
