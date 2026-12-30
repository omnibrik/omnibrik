import { useEffect, useLayoutEffect } from 'react';
import { useLocation } from 'wouter';
import type { Cabinet } from '@crm/shared/cabinet';
import type { Brand, Me } from '@crm/shared/directory';
import { USUAL_HABITS } from '@crm/shared/habits';
import { tr } from '@crm/shared/i18n';
import { LOGO, LOGO_INKS, LOGO_RING, logoShapes } from '@crm/shared/logo';
import { PROJECT_SHORT } from '@crm/shared/project';
import { USUAL_LOOK } from '@crm/shared/skins';
import { useGet } from './api';
import { inCopy } from './place';
import { lookFor, placeOf } from './look';
import { setLook } from './theme';

/** Вкладку с копией видно среди остальных: свой цвет и колба вместо логотипа. */
const COPY_ICON = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#6d4bc3"/><path d="M12 7h8M14 7v6l-5.5 9.2A2 2 0 0 0 10.2 25.2h11.6a2 2 0 0 0 1.7-3L18 13V7M11 19h10" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>')}`;
/** Пока логотипа нет, во вкладке стоит знак проекта. Полоса вкладок бывает тёмной, поэтому цвет кольца выбирает сам браузер. */
const OWN_ICON = `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${LOGO.size} ${LOGO.size}"><style>@media (prefers-color-scheme: dark) { path { fill: ${LOGO_INKS.dark[0]} } rect { fill: ${LOGO_INKS.dark[1]} } }</style>${logoShapes(LOGO_INKS.light)}</svg>`)}`;
const EMPTY: Brand = { name: 'CRM', color: null, logo: null, logoDark: null, icon: '/api/brand/icon/180', ownIcon: false, lang: 'ru', habits: USUAL_HABITS, look: USUAL_LOOK, clientSkin: USUAL_LOOK.skin };
/** Клиент ставит на главный экран свой кабинет, а не вход сотрудников. */
const manifest = (): string => `/api/brand/manifest${/^\/portal(\/|$)/.test(location.pathname) ? '?for=portal' : ''}`;

const useAnswer = () => useGet<Brand>('/brand', { staleTime: 60_000 }).data;
/** Название, логотип, цвет и тема. Работает и до входа. */
export const useBrand = (): Brand => useAnswer() ?? EMPTY;

/** Может ли человек выбрать себе тему: администратор прячет это вместе с блоком кабинета. */
export const useOwnLook = (): boolean => !!useGet<Cabinet>('/cabinet', { staleTime: 5 * 60_000 }).data?.blocks.some((b) => b.id === 'look');

/** Тема и цвет выделения по ответам сервера. Пока их нет, на экране стоит то, что было в прошлый раз: startTheme(). */
export function useLookOnPage(): void {
  const place = placeOf(useLocation()[0]);
  const brand = useAnswer();
  // Только смотрим на ответ: спрашивает /me сама страница, а человеку снаружи его и не задают.
  const { data: me, error } = useGet<Me>('/me', { enabled: false });
  // Вход закончился или не закончен: на экране входа тема компании, а не того, кто сидел здесь раньше.
  const own = error && error.status >= 400 && error.status < 500 ? null : me?.look;
  useLayoutEffect(() => {
    // Без связи название приходит из памяти телефона, и записать его могла прежняя версия, где тем ещё не было.
    if (brand?.look && (place !== 'inside' || own !== undefined)) setLook(place, lookFor(place, brand, own));
  }, [place, brand, own]);
}

/** Ставит название во вкладку браузера, а логотип в значок вкладки. */
export function useBrandOnPage(): void {
  const brand = useBrand();
  useEffect(() => {
    document.title = inCopy ? tr('Копия: {name}', { name: brand.name }) : brand.name;
    const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]') ?? document.head.appendChild(Object.assign(document.createElement('link'), { rel: 'icon' }));
    icon.href = inCopy ? COPY_ICON : (brand.logo ?? OWN_ICON);
    document.querySelector<HTMLLinkElement>('link[rel="manifest"]')?.setAttribute('href', manifest());
    document.querySelector<HTMLLinkElement>('link[rel="apple-touch-icon"]')?.setAttribute('href', brand.icon);
  }, [brand.name, brand.logo, brand.icon]);
}

/** Знак проекта. Кирпич берёт цвет выделения. */
function ProjectMark() {
  const { x, y, side, round } = LOGO.brick;
  return (
    <svg viewBox={`0 0 ${LOGO.size} ${LOGO.size}`} aria-hidden>
      <path fill="currentColor" d={LOGO_RING} />
      <rect fill="var(--accent)" x={x} y={y} width={side} height={side} rx={round} />
    </svg>
  );
}

/** Логотип с названием. Знак проекта стоит, пока компания не поставила своё: рядом с чужим названием он выглядел бы её логотипом. */
export function BrandMark({ big, compact }: { big?: boolean; compact?: boolean }) {
  const brand = useBrand();
  const picture = brand.logo ? (
    <>
      <img className="only-light" src={brand.logo} alt="" />
      <img className="only-dark" src={brand.logoDark ?? brand.logo} alt="" />
    </>
  ) : brand.name === PROJECT_SHORT && <ProjectMark />;
  return (
    <span className="brand" data-big={big || undefined}>
      {picture || (compact && <b className="brand-letter">{brand.name.slice(0, 1).toUpperCase()}</b>)}
      {!compact && <b>{brand.name}</b>}
    </span>
  );
}
