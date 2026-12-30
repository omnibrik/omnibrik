/**
 * Отказ сервера, которого страница не ждала: обращение без обработчика. Что сказать человеку; пусто: говорить нечего, об окончании входа
 * говорит страница входа; null: это не отказ сервера, а ошибка программы, её прятать нельзя.
 */
export function untold(reason: unknown): string | null {
  if (!(reason instanceof Error) || !('status' in reason) || !('fields' in reason)) return null;
  return reason.status === 401 ? '' : reason.message;
}
