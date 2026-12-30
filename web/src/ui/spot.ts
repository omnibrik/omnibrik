// Где показать всплывающее сообщение, чтобы под ним не оказалось кнопок, ссылок и полей.
const PRESSED = 'button, a[href], input, select, textarea, summary, [role="button"], [role="tab"], [role="option"], [role="menuitem"], [contenteditable="true"]';
/** Сообщение не касается кнопок и рядом: по краю легко промахнуться. */
const AIR = 6;
const STEP = 12;

/** Сколько всего нажимают под прямоугольником. Главная кнопка экрана весит больше остальных. */
function covered(zone: HTMLElement, left: number, top: number, width: number, height: number): number {
  const found = new Set<Element>();
  const across = Math.max(2, Math.ceil((width + AIR * 2) / 28));
  const down = Math.max(2, Math.ceil((height + AIR * 2) / 14));
  for (let i = 0; i <= across; i++) {
    for (let k = 0; k <= down; k++) {
      const x = left - AIR + ((width + AIR * 2) * i) / across;
      const y = top - AIR + ((height + AIR * 2) * k) / down;
      // Важно только то, что видно: под панелью или окном лежат кнопки, которых сейчас не нажать.
      const hit = document.elementsFromPoint(x, y).find((el) => !zone.contains(el))?.closest(PRESSED);
      if (hit) found.add(hit);
    }
  }
  return [...found].reduce((sum, el) => sum + (el.matches('.primary') ? 5 : 1), 0);
}

/**
 * Сдвиг от обычного места внизу посередине. Порядок такой: внизу по центру, внизу справа и слева, выше от низа, вверху.
 * Свободного места нет нигде: туда, где закрыто меньше.
 */
export function freeSpot(zone: HTMLElement, now: { x: number; y: number }): { x: number; y: number } {
  const r = zone.getBoundingClientRect();
  if (!r.width) return now;
  const base = { left: r.left - now.x, top: r.top - now.y };
  const cost = (at: { x: number; y: number }) => covered(zone, base.left + at.x, base.top + at.y, r.width, r.height);
  // Уже стоит удачно: не прыгаем.
  if (!cost(now)) return now;
  const edge = 14;
  const sides = [0, innerWidth - edge - r.width - base.left, edge - base.left].filter((x, i) => !i || Math.abs(x) > STEP);
  const highest = edge - base.top;
  const places = sides.map((x) => ({ x, y: 0 }));
  for (let y = -STEP; y > Math.max(highest, -innerHeight * 0.4); y -= STEP) places.push({ x: 0, y });
  places.push(...sides.map((x) => ({ x, y: highest })));
  let best = now;
  let least = Infinity;
  for (const at of places) {
    const n = cost(at);
    if (n < least) [best, least] = [at, n];
    if (!n) break;
  }
  return best;
}
