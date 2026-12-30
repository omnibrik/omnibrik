/**
 * Страницу записи открыли из памяти браузера, а сервер ответил, что её больше нет или она закрыта: показывать старое нельзя, все кнопки на нём
 * ответят отказом. Если данные приходили уже при этом открытии, запись удалили только что с этой же страницы, и страница сейчас уйдёт сама.
 */
export const gone = (q: { data?: unknown; error: { status?: number } | null; dataUpdatedAt: number }, opened: number): boolean =>
  q.data !== undefined && (q.error?.status === 404 || q.error?.status === 403) && q.dataUpdatedAt < opened;
