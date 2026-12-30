// Есть ли человек за экраном. Забытая вкладка сама обновляет данные, но сеанс этим не продлевает.
import { useEffect } from 'react';

let acted = Date.now();
let counted = Date.now();
for (const name of ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart']) addEventListener(name, () => (acted = Date.now()), { passive: true, capture: true });

/** Когда человек последний раз двигал мышью, нажимал или печатал. */
export const lastActed = (): number => acted;

/** Для каждого запроса: true, если человек уже минуту ничего не делал. */
export function isAway(): boolean {
  const away = Date.now() - acted > 60_000;
  if (!away) counted = Date.now();
  return away;
}
/** check: спросить сервер, открыт ли ещё сеанс. Нужен и тому, кто ушёл, и тому, кто долго пишет и ничего не отправляет. */
export function useIdle(minutes: number | undefined, check: () => void): void {
  useEffect(() => {
    if (!minutes) return;
    const timer = setInterval(() => {
      const still = Date.now() - acted;
      if (still > minutes * 60_000 || (still < 60_000 && Date.now() - counted > Math.min(5, minutes / 5) * 60_000)) check();
    }, 30_000);
    return () => clearInterval(timer);
  }, [minutes, check]);
}
