// Какие клиенты сейчас печатают. Отдельно от экрана, как и звонок: связь с сервером не зависит от того, что открыто.
import { create } from 'zustand';

/** Сервисы повторяют отметку раз в несколько секунд. Не повторили: человек перестал. */
const LASTS = 7000;
const useAll = create<Record<string, number>>(() => ({}));
export function showTyping(dialogId: string): void {
  const at = Date.now();
  useAll.setState({ [dialogId]: at });
  setTimeout(() => { if (useAll.getState()[dialogId] === at) hideTyping(dialogId); }, LASTS);
}
export const hideTyping = (dialogId: string): void => useAll.setState({ [dialogId]: 0 });
export const useTyping = (dialogId: string | null | undefined): boolean => useAll((s) => !!dialogId && !!s[dialogId]);
