// Клиент написал: сервер сказал об этом открытой странице. Отдельно от экрана, как и звонок: связь с сервером не зависит от того, что открыто.
import { useSyncExternalStore } from 'react';

let listener: ((messageId: string) => void) | null = null;
export const onClient = (fn: typeof listener): void => void (listener = fn);
export const ringClient = (messageId: string): void => listener?.(messageId);

/** Кто написал, пока «Входящие» на экране. Список стоит по срокам ответа, и новый диалог мог лечь ниже его края. */
export interface News {
  id: string;
  name: string;
}
let news: News[] = [];
const watchers = new Set<() => void>();
const put = (next: News[]): void => { news = next; for (const f of watchers) f(); };
export const tellNews = (n: News): void => put([...news.filter((x) => x.id !== n.id), n].slice(-50));
/** Без id: забыть обо всех. */
export const dropNews = (id?: string): void => { if (id ? news.some((x) => x.id === id) : news.length) put(id ? news.filter((x) => x.id !== id) : []); };
const watch = (changed: () => void) => { watchers.add(changed); return () => void watchers.delete(changed); };
export const useNews = (): News[] => useSyncExternalStore(watch, () => news);
