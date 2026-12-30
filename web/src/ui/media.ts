// Телефон это узкий экран или положенный набок: высота меньше 500 px. Те же условия стоят в phone.css.
import { useSyncExternalStore } from 'react';

export const PHONE = '(max-width: 860px), (max-height: 500px) and (pointer: coarse)';
/** Работают пальцем, а не мышью. */
export const TOUCH = '(pointer: coarse)';

export function useMedia(query: string): boolean {
  return useSyncExternalStore(
    (changed) => {
      const m = matchMedia(query);
      m.addEventListener('change', changed);
      return () => m.removeEventListener('change', changed);
    },
    () => matchMedia(query).matches,
    () => false,
  );
}
/** Экран одной колонкой: таблица превращается в список карточек. */
export const useNarrow = (): boolean => useMedia('(max-width: 700px)');
export const usePhone = (): boolean => useMedia(PHONE);
export const isPhone = (): boolean => matchMedia(PHONE).matches;
export const isTouch = (): boolean => matchMedia(TOUCH).matches;
