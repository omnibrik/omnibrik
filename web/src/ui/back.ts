// Кнопки и жест «Назад». На телефоне открытое окно закрывается ими же, как в обычном приложении: пока окно открыто, у него своя запись в истории.
// Закрытое окно оставляет после себя пустую запись. Её переступаем сами, поэтому лишний раз «Назад» нажимать не нужно.
import { useEffect, useRef } from 'react';
import { isPhone } from './media';

interface Layer {
  id: number;
  close: () => void;
}
const layers: Layer[] = [];
let last = 0;
/** Сейчас уходим с пустой записи. Переход в это время ждёт, иначе возврат унёс бы и его. */
let leaving = false;
const waiting: (() => void)[] = [];
/** Окна сейчас закрывает сам «Назад». */
let returning = false;

const here = (): number => Number((history.state as { layer?: number } | null)?.layer ?? 0);
const alive = (id: number): boolean => layers.some((l) => l.id === id);

function settle(): void {
  if (leaving) return;
  if (here() && !alive(here())) {
    leaving = true;
    history.back();
  } else for (const next of waiting.splice(0)) next();
}
/** Выполнить переход, когда история встанет на место. */
export function afterBack(go: () => void): void {
  if (leaving) waiting.push(go);
  else go();
}
/**
 * Окно со своим адресом (строка базы, карточка коллеги) закрывают переходом на адрес страницы под ним. Если закрыл его «Назад», новая запись в истории
 * замкнула бы круг: следующий «Назад» снова открыл бы окно. Поэтому вместо перехода отступаем ещё на шаг, туда, откуда окно открыли.
 * false: «Назад» ни при чём или отступать некуда, переход делает вызвавший.
 */
export function stepBack(): boolean {
  if (!returning || !canGoBack()) return false;
  if (!leaving) {
    leaving = true;
    history.back();
  }
  return true;
}
export const isReturning = (): boolean => returning;
/** То же для перехода из окна, которое закрывается этим же нажатием. */
export function afterClose(go: () => void): void {
  if (isPhone()) setTimeout(() => afterBack(go), 60);
  else go();
}

/** Пока open, «Назад» на телефоне закрывает это, а не уводит со страницы. turn: сменился, значит окно отказалось закрыться и ждёт следующего «Назад». */
export function useBackCloses(open: boolean, close: () => void, turn = 0): void {
  const now = useRef(close);
  now.current = close;
  useEffect(() => {
    if (!open || !isPhone()) return;
    // Номер растёт и после перезагрузки страницы: записи прошлой загрузки в истории остаются.
    last = Math.max(last + 1, Date.now());
    const layer: Layer = { id: last, close: () => now.current() };
    layers.push(layer);
    afterBack(() => { if (layers.includes(layer)) history.pushState({ layer: layer.id }, ''); });
    return () => {
      const at = layers.indexOf(layer);
      if (at < 0) return;
      layers.splice(at, 1);
      // Окно часто закрывается вместе с переходом на другую страницу: даём ему случиться.
      setTimeout(settle, 30);
    };
  }, [open, turn]);
}

/** Есть ли куда вернуться внутри CRM. Старые айфоны этого не говорят: тогда считаем переходы сами. */
let steps = 0;
export const stepped = (): void => void steps++;
/** Перешли вперёд: по ссылке или кнопке. Любая другая смена адреса это возврат, и страница открывается на прежнем месте. */
let ahead = '';
export const goingAhead = (path: string): void => { ahead = path; };
export function wentAhead(path: string): boolean {
  const was = ahead === path;
  ahead = '';
  return was;
}
export const canGoBack = (): boolean => (globalThis as { navigation?: { canGoBack: boolean } }).navigation?.canGoBack ?? steps > 0;

/** Включает main.tsx: сама загрузка файла ничего в браузере не трогает. */
export function startBack(): void {
  addEventListener('popstate', () => {
    leaving = false;
    const at = here();
    // Всё, что открыли позже этой записи, закрывается.
    returning = true;
    try {
      for (const l of layers.filter((x) => x.id > at).toReversed()) {
        layers.splice(layers.indexOf(l), 1);
        l.close();
      }
    } finally {
      returning = false;
    }
    settle();
  });
  addEventListener('popstate', () => { steps = Math.max(0, steps - 1); });
  settle();
}
