// Какая тема и какой цвет действуют. Только счёт, без страницы и браузера: на экран ставит theme.ts, проверяет server/test/skins-web.test.ts.
import { COLORS, type Brand, type Color } from '@crm/shared/directory';
import { isSkin, skinFor, USUAL_LOOK, type OwnLook, type SkinId } from '@crm/shared/skins';

/** Где открыта страница: у сотрудника, у человека снаружи (клиент, ссылка из письма) или внутри чужого сайта. */
export type Place = 'inside' | 'outside' | 'embed';
export const placeOf = (path: string): Place => (path.startsWith('/embed/') ? 'embed' : /^\/(x|start|unsubscribe|agree)\/|^\/portal(\/|$)/.test(path) ? 'outside' : 'inside');

export interface Look {
  skin: SkinId;
  /** null: свой цвет темы. */
  color: Color | null;
}
export const colorOf = (x: unknown): Color | null => COLORS.find((c) => c === x) ?? null;
/** Что действует. own: выбор вошедшего человека, на экране входа его нет. */
export function lookFor(place: Place, brand: Pick<Brand, 'look' | 'clientSkin' | 'color'>, own?: OwnLook | null): Look {
  if (place === 'embed') return { skin: USUAL_LOOK.skin, color: colorOf(brand.color) };
  if (place === 'outside') return { skin: brand.clientSkin, color: colorOf(brand.color) };
  return { skin: skinFor(brand.look, own?.skin), color: own?.color ?? colorOf(brand.color) };
}

/** Светлая или тёмная: выбор этого устройства. null: как на устройстве. */
export type Light = 'light' | 'dark' | null;
/** Страницы для людей снаружи идут за темой телефона, а форма и чат на чужом сайте за словом theme в своём адресе. */
export function darkIn(place: Place, light: Light, night: boolean, asked: string | null = null): boolean {
  if (place === 'embed') return asked === 'dark' || (asked === 'auto' && night);
  return place === 'inside' && light ? light === 'dark' : night;
}

/** Цвета, которые ставятся поверх темы. Мягкий фон идёт за выбранным цветом везде, кроме «Классики»: в ней он всегда был свой. */
export const colorsOf = ({ skin, color }: Look, dark: boolean): Record<'--accent' | '--accent-soft', string | null> => ({
  '--accent': color && `var(--c-${color})`,
  '--accent-soft': color && skin !== 'classic' ? `color-mix(in srgb, var(--accent) ${dark ? 18 : 9}%, var(--surface))` : null,
});

export type Kept = Partial<Record<Place, Look>>;
/** Что стояло в прошлый раз. Хранилище мог испортить кто угодно: непонятное читается как пустое. */
export function readKept(text: string | null): Kept {
  let all: Record<string, Partial<Look> | null> | null = null;
  try {
    all = JSON.parse(text ?? 'null');
  } catch {
    // Останется пустым.
  }
  return Object.fromEntries((['inside', 'outside'] as const).flatMap((place) => {
    const { skin, color } = all?.[place] ?? {};
    return isSkin(skin) ? [[place, { skin, color: colorOf(color) }]] : [];
  }));
}
/** Что записать теперь. */
export const keepLook = (text: string | null, place: Place, look: Look): string => JSON.stringify({ ...readKept(text), [place]: look });
