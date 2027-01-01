// Клиент написал: сервер сказал об этом открытой странице. Отдельно от экрана, как и звонок: связь с сервером не зависит от того, что открыто.
let listener: ((messageId: string) => void) | null = null;
export const onClient = (fn: typeof listener): void => void (listener = fn);
export const ringClient = (messageId: string): void => listener?.(messageId);
