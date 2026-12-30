// То, что у телефона не как у компьютера: клавиатура поверх страницы, значок на главном экране, работа без связи.
import { isTouch } from '../ui/media';

const isField = (el: Element | null): el is HTMLElement => !!el && (el.matches('textarea, [contenteditable="true"]') || (el instanceof HTMLInputElement && !['checkbox', 'radio', 'file', 'button', 'submit', 'range', 'color', 'hidden'].includes(el.type)));

/**
 * --kb: сколько снизу закрыла клавиатура. Андроид сам сжимает страницу (interactive-widget в index.html), и там всегда 0,
 * айфон рисует клавиатуру поверх страницы. data-typing: клавиатура открыта, полоса внизу уступает место.
 */
function followKeyboard(): void {
  const root = document.documentElement;
  const view = window.visualViewport;
  if (!view || !isTouch()) return;
  let [width, tallest] = [innerWidth, innerHeight];
  const measure = () => {
    if (innerWidth !== width) [width, tallest] = [innerWidth, innerHeight];
    tallest = Math.max(tallest, innerHeight);
    const field = document.activeElement;
    // Страницу увеличили пальцами: видимая часть меньше, но клавиатуры нет.
    const kb = isField(field) && view.scale < 1.05 ? Math.max(0, Math.round(innerHeight - view.height)) : 0;
    const typing = kb > 100 || (isField(field) && tallest - innerHeight > 120);
    root.style.setProperty('--kb', `${kb > 100 ? kb : 0}px`);
    root.toggleAttribute('data-typing', typing);
    if (!typing) return;
    // Каркас уже сжался до видимой части, сдвиг страницы больше не нужен. Поле, в котором пишут, остаётся на виду.
    if (kb) window.scrollTo(0, 0);
    requestAnimationFrame(() => {
      const box = isField(field) ? field.getBoundingClientRect() : null;
      if (box && (box.top < 60 || box.bottom > innerHeight - kb - 60)) field!.scrollIntoView({ block: 'center' });
    });
  };
  view.addEventListener('resize', measure);
  document.addEventListener('focusout', () => setTimeout(measure, 80));
}

interface InstallEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}
/** Андроид сам предлагает поставить CRM на главный экран. Держим предложение, пока человек не нажмёт кнопку. */
let offer: InstallEvent | null = null;
export const canOffer = (): boolean => !!offer;
export async function install(): Promise<boolean> {
  const now = offer;
  offer = null;
  if (!now) return false;
  await now.prompt();
  return (await now.userChoice).outcome === 'accepted';
}
/** Открыта со значка на главном экране, а не в браузере. */
export const installed = (): boolean => matchMedia('(display-mode: standalone), (display-mode: fullscreen)').matches || (navigator as { standalone?: boolean }).standalone === true;

export type Kind = 'iphone' | 'android' | null;
/** Новые айпады называют себя Маком, выдаёт их только касание. */
export const phoneKind = (): Kind => (/iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1) ? 'iphone' : /Android/.test(navigator.userAgent) ? 'android' : null);
/** Страница открыта внутри другого приложения, например из переписки: оттуда на главный экран не добавить. */
export const insideApp = (): boolean => (phoneKind() === 'iphone' ? !/Safari\//.test(navigator.userAgent) : /; wv\)/.test(navigator.userAgent));

export function startPhone(): void {
  followKeyboard();
  addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    offer = e as InstallEvent;
  });
  // У сотрудников и у клиентов в кабинете интерфейс хранится на телефоне. Форме и чату на чужом сайте это не нужно.
  if (import.meta.env.PROD && 'serviceWorker' in navigator && self === top && !location.pathname.startsWith('/embed/')) void navigator.serviceWorker.register('/sw.js').catch(() => {});
}
