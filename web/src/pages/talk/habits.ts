// Привычки сотрудника в переписке: чем отправлять, нужен ли звук и уведомление браузера.
import type { InboxHabits } from '@crm/shared/talk';
import { api, useGet, useSend } from '../../app/api';
import { isTouch } from '../../ui/media';

export const HABITS = '/inbox/mine';
export const useHabits = (): InboxHabits | undefined => useGet<InboxHabits>(HABITS, { staleTime: 5 * 60_000 }).data;
export const useSetHabits = () => useSend((b: Partial<InboxHabits>) => api.put(HABITS, b), { refresh: [HABITS] });

/** Отправляет ли это нажатие. На телефоне Enter всегда начинает новую строку: Shift там не нажать. */
export const sendsNow = (e: { key: string; shiftKey: boolean; altKey: boolean; ctrlKey: boolean; metaKey: boolean; nativeEvent: { isComposing: boolean } }, enter: InboxHabits['enter'] | undefined): boolean =>
  // Enter посреди набора иероглифа выбирает его, а не отправляет.
  e.key === 'Enter' && !e.nativeEvent.isComposing && (e.ctrlKey || e.metaKey || (enter === 'enter' && !e.shiftKey && !e.altKey && !isTouch()));
