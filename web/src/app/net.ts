// Связь с сервером. Пропала: на экране полоса, всё введённое остаётся. Вернулась: данные читаются заново.
import { create } from 'zustand';

interface Net {
  lost: boolean;
  /** Связь есть, но вход закрыт на время обновления. */
  updating: boolean;
}
export const useLost = create<Net>()(() => ({ lost: false, updating: false }));
/** Так вместо CRM отвечает служба обновлений или прокси, пока сама CRM остановлена. */
export const isUpdating = (status: number, answer: unknown): boolean => status === 503 && ['updating', 'restarting'].includes((answer as { error?: { code?: string } } | null)?.error?.code ?? '');
let again: () => void = () => {};
/** Что сделать, когда связь вернулась. */
export const onReturn = (fn: () => void): void => void (again = fn);

let timer = 0;
async function check(): Promise<void> {
  clearTimeout(timer);
  const r = await fetch('/api/brand', { cache: 'no-store' }).catch(() => null);
  const updating = r?.status === 503 && isUpdating(r.status, await r.clone().json().catch(() => null));
  // Ответила ли вообще хоть какая-то страница: ошибка сервера это тоже связь.
  if (r && !updating && r.status !== 502 && r.status !== 504 && !r.headers.has('x-kept')) return found();
  if (useLost.getState().lost) useLost.setState({ updating });
  timer = window.setTimeout(() => void check(), document.visibilityState === 'visible' ? 4000 : 20_000);
}
export function found(): void {
  if (!useLost.getState().lost) return;
  clearTimeout(timer);
  useLost.setState({ lost: false, updating: false });
  again();
}
export function missed(updating?: boolean): void {
  if (updating && !useLost.getState().updating) useLost.setState({ updating });
  if (useLost.getState().lost) return;
  useLost.setState({ lost: true });
  clearTimeout(timer);
  timer = window.setTimeout(() => void check(), 3000);
}
export const checkNow = (): void => void check();

export function startNet(): void {
  addEventListener('offline', () => missed());
  addEventListener('online', () => void check());
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && useLost.getState().lost) void check(); });
}
