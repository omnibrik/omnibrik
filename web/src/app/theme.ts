// Тема. Ставится до первой отрисовки: иначе ночью экран сначала вспыхивал бы белым.
import { useEffect, useState } from 'react';

const KEY = 'crm-theme';
const NIGHT = '(prefers-color-scheme: dark)';
/** Страницы для людей снаружи идут за темой телефона, а форма и чат на чужом сайте решают сами. */
const outside = (): boolean => /^\/(x|start|unsubscribe|agree)\/|^\/portal(\/|$)/.test(location.pathname);
const embedded = (): boolean => location.pathname.startsWith('/embed/');
function chosen(): 'dark' | 'light' | null {
  try {
    const saved = localStorage.getItem(KEY);
    return saved === 'dark' || saved === 'light' ? saved : null;
  } catch {
    return null;
  }
}
const isDark = (): boolean => (chosen() ? chosen() === 'dark' : matchMedia(NIGHT).matches);

function paint(dark: boolean): void {
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  // Полоса с часами и зарядом у телефона того же цвета, что верх страницы: --surface.
  for (const [i, m] of [...document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')].entries()) {
    if (i) m.remove();
    else { m.content = dark ? '#1b1e1c' : '#ffffff'; m.removeAttribute('media'); }
  }
}
export const startTheme = (): void => { if (!embedded()) paint(outside() ? matchMedia(NIGHT).matches : isDark()); };

/** Пока человек не выбрал тему сам, она меняется вместе с темой телефона. */
export function useTheme() {
  const [dark, setDark] = useState(isDark);
  useEffect(() => paint(dark), [dark]);
  useEffect(() => {
    const m = matchMedia(NIGHT);
    const on = () => { if (!chosen()) setDark(m.matches); };
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  const pick = (next: boolean) => {
    localStorage.setItem(KEY, next ? 'dark' : 'light');
    setDark(next);
  };
  return [dark, pick] as const;
}
