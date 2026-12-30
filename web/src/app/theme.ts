// Оформление: тема, светлая она или тёмная, и цвет выделения. На <html> их ставит только этот файл, впервые до первой отрисовки: иначе экран вспыхивал бы чужим.
import { create } from 'zustand';
import { USUAL_LOOK } from '@crm/shared/skins';
import { colorsOf, darkIn, keepLook, placeOf, readKept, type Light, type Look, type Place } from './look';

const LIGHT = 'crm-theme';
const LOOK = 'crm-look';
const NIGHT = '(prefers-color-scheme: dark)';

/** Внутри чужого сайта и в закрытом режиме браузер может не дать хранилище. */
function stored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function store(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Без хранилища выбор действует, пока открыта вкладка.
  }
}

interface Shown extends Look {
  light: Light;
  dark: boolean;
}
const useShown = create<Shown>()(() => ({ skin: USUAL_LOOK.skin, color: null, light: null, dark: false }));

function show(patch: Partial<Shown>): void {
  const next = { ...useShown.getState(), ...patch };
  next.dark = darkIn(placeOf(location.pathname), next.light, matchMedia(NIGHT).matches, new URLSearchParams(location.search).get('theme'));
  const root = document.documentElement;
  root.dataset.skin = next.skin;
  root.dataset.theme = next.dark ? 'dark' : 'light';
  for (const [name, value] of Object.entries(colorsOf(next, next.dark))) {
    if (value) root.style.setProperty(name, value);
    else root.style.removeProperty(name);
  }
  paintBar();
  useShown.setState(next);
}

/** Полоса с часами и зарядом у телефона того же цвета, что верх страницы. Цвет спрашиваем у самой страницы: у каждой темы он свой. */
export function paintBar(): void {
  const top = document.querySelector('.topbar');
  let color = getComputedStyle(document.documentElement).getPropertyValue('--surface').trim();
  if (top) {
    // Сама строка в первый миг после смены темы ещё отвечает прежним цветом: переход к новому только начался. Свежий близнец отвечает сразу новым.
    const twin = top.cloneNode() as HTMLElement;
    twin.style.display = 'none';
    top.after(twin);
    color = getComputedStyle(twin).backgroundColor;
    twin.remove();
  }
  for (const [i, m] of [...document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')].entries()) {
    if (i) m.remove();
    else { m.content = color; m.removeAttribute('media'); }
  }
}

export function startTheme(): void {
  const light = stored(LIGHT);
  show({ ...readKept(stored(LOOK))[placeOf(location.pathname)], light: light === 'dark' || light === 'light' ? light : null });
  // Пока человек не выбрал сам, светлая или тёмная меняется вместе с устройством.
  matchMedia(NIGHT).addEventListener('change', () => show({}));
}

/** Тема и цвет из ответа сервера. Запоминаются, чтобы следующее открытие началось с них. */
export function setLook(place: Place, look: Look): void {
  show(look);
  // Форма и чат на чужом сайте всегда в «Классике»: запоминать нечего.
  if (place !== 'embed') store(LOOK, keepLook(stored(LOOK), place, look));
}
export function pickLight(light: Light): void {
  store(LIGHT, light);
  show({ light });
}
/** Что сейчас на экране. */
export const useTheme = (): Shown => useShown();
