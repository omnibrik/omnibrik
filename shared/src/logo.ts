// Знак проекта: кольцо и кирпич, который его завершает. Отсюда его берут страница, значок на телефоне и файлы оформления в docs/logo.
// Видно его, пока компания не поставила своё название или логотип.

/** Размеры в квадрате 48 × 48. Концы кольца стоят на 12 и 3 часах, кирпич отступает от них на одну и ту же щель. */
export const LOGO = { size: 48, ring: { x: 23.2, y: 24.8, outer: 23.2, inner: 11, round: 2.2 }, brick: { x: 26.6, y: 0, side: 21.4, round: 4.2 } };
/** Цвета: кольцо и кирпич. light для светлого фона, dark для тёмного, tile для значка с тёмной подложкой. */
export const LOGO_INKS = { light: ['#1a1d1b', '#2d5bff'], dark: ['#edefeb', '#7f9dff'], tile: ['#ffffff', '#5b7fff'] } as const;

/** Контур кольца на три четверти со скруглёнными концами. */
export const LOGO_RING = ((): string => {
  const { x, y, outer: R, inner: r, round: q } = LOGO.ring;
  const n = (v: number) => String(Math.round(v * 100) / 100);
  const at = (radius: number, angle: number) => `${n(x + radius * Math.cos(angle))} ${n(y + radius * Math.sin(angle))}`;
  // Где прямой срез касается скругления и под каким углом скругление переходит в дугу.
  const [out, into] = [Math.sqrt((R - q) ** 2 - q ** 2), Math.sqrt((r + q) ** 2 - q ** 2)];
  const [a, b] = [Math.asin(q / (R - q)), Math.asin(q / (r + q))];
  const top = -Math.PI / 2;
  const turn = `A${q} ${q} 0 0 1`;
  return `M${n(x + out)} ${n(y)}${turn} ${at(R, a)}A${R} ${R} 0 1 1 ${at(R, top - a)}${turn} ${n(x)} ${n(y - out)}V${n(y - into)}${turn} ${at(r, top - b)}A${r} ${r} 0 1 0 ${at(r, b)}${turn} ${n(x + into)} ${n(y)}Z`;
})();
/** Сам рисунок без обёртки. */
export const logoShapes = ([ring, brick]: readonly [string, string]): string => {
  const b = LOGO.brick;
  return `<path fill="${ring}" d="${LOGO_RING}"/><rect fill="${brick}" x="${b.x}" y="${b.y}" width="${b.side}" height="${b.side}" rx="${b.round}"/>`;
};
