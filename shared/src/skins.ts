// Темы оформления. Цвета и формы лежат в web/src/skins/<id>.css, а здесь то, что о темах знают сервер, настройки и ИИ-агент.
// Тема меняет только вид: расположение, подписи и права от неё не зависят. Светлая она или тёмная, решает каждое устройство само.
import type { Color } from './directory.ts';
import { mark } from './i18n.ts';

export const SKIN_IDS = ['classic', 'cards', 'pastel', 'neon', 'indigo', 'ruby'] as const;
export type SkinId = (typeof SKIN_IDS)[number];
export const isSkin = (x: unknown): x is SkinId => SKIN_IDS.includes(x as SkinId);

export const SKINS: Record<SkinId, { name: string; about: string }> = {
  classic: { name: mark('Классика'), about: mark('Спокойная и строгая, ничего лишнего') },
  cards: { name: mark('Карточки'), about: mark('Крупные карточки, чёрные кнопки, оранжевый и салатовый') },
  pastel: { name: mark('Пастель'), about: mark('Мягкие серо-голубые тона и тонкие рамки') },
  neon: { name: mark('Неон'), about: mark('Глубокий тёмно-синий и яркий салатовый') },
  indigo: { name: mark('Индиго'), about: mark('Светлый фон и насыщенный сине-фиолетовый') },
  ruby: { name: mark('Рубин'), about: mark('Белый, чёрный и красный') },
};

/** Что человек выбрал себе. null: как у компании. */
export interface OwnLook {
  skin: SkinId | null;
  color: Color | null;
}
/** Чем компания встречает людей. */
export interface CompanyLook {
  /** Тема компании. */
  skin: SkinId;
  /** Какие ещё темы сотрудник может поставить себе. Тему компании можно всегда. */
  skins: SkinId[];
}
/** Какая тема действует. Выбранную раньше администратор мог убрать: тогда снова тема компании. */
export const skinFor = (company: CompanyLook, own: SkinId | null | undefined): SkinId => (own && (own === company.skin || company.skins.includes(own)) ? own : company.skin);
export const USUAL_LOOK: CompanyLook = { skin: 'classic', skins: [...SKIN_IDS] };
