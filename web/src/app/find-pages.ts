// Вкладки внутри разделов для быстрого поиска. Списки те же, что рисуют сами разделы: лишнего человек не увидит.
import { BLOCKS, type BlockId, type Cabinet } from '@crm/shared/cabinet';
import { inEvery, mark, tr } from '@crm/shared/i18n';
import type { SearchHit } from '@crm/shared/report';
import type { Access } from '@crm/shared/rights';
import { financeTabs } from '../pages/finance/data';
import { motivationTabs } from '../pages/motivation/data';
import { peopleTabs } from '../pages/people/data';
import type { Tab } from '../pages/people/SubNav';
import { settingsTabs } from '../pages/settings/tabs';

type Page = Tab & { words?: string };
/** Что ещё набирают, когда ищут эту вкладку личного кабинета. */
const MINE: Partial<Record<BlockId, string>> = {
  profile: mark('фото имя телефон язык'), work: mark('часы смена табель начислено зарплата рост'), away: mark('отпуск заместитель замена'),
  notices: mark('телеграм почта звук тихие часы'), security: mark('пароль сменить код второй шаг ключ устройства выйти везде'), learning: mark('инструкции подсказки'),
  look: mark('тема темы цвет цвета вид дизайн тёмная светлая'),
};
const mine = (c: Cabinet | undefined): Page[] => (c?.blocks ?? []).flatMap((b) => (b.id in MINE ? [{ path: `/me/${b.id}`, name: BLOCKS[b.id].name, show: true, words: MINE[b.id] }] : []));

export const plain = (s: string) => s.toLowerCase().replaceAll('ё', 'е');
/** Слово начинается с набранного: «тема» это «тема», а не «система». */
export const opens = (text: string, w: string) => ` ${text}`.includes(` ${w}`);
/** До трёх подходящих мест: сначала те, где с набранного начинается слово в самом названии. */
export function findPages(access: Access, cabinet: Cabinet | undefined, words: string[]): SearchHit[] {
  const asked = words.map(plain).filter(Boolean);
  if (!asked.length) return [];
  const sections: { name: string; icon: string; tabs: () => Page[] }[] = [
    { name: mark('Личный кабинет'), icon: 'user', tabs: () => mine(cabinet) },
    { name: mark('Сотрудники'), icon: 'users', tabs: () => peopleTabs(access) },
    { name: mark('Финансы'), icon: 'wallet', tabs: () => financeTabs(access) },
    { name: mark('Мотивация'), icon: 'award', tabs: () => motivationTabs(access) },
    { name: mark('Настройки'), icon: 'settings', tabs: () => settingsTabs(access) },
  ];
  return sections.flatMap((s) => s.tabs().map((t, i) => {
    // Ищется на всех языках сразу: название могли запомнить по-русски, а система сейчас на английском.
    const every = (read: (x: Page) => string) => plain(inEvery(() => read(s.tabs()[i])).join(' '));
    const [title, more, section] = [every((x) => tr(x.name)), every((x) => tr(x.words ?? '')), plain(inEvery(() => tr(s.name)).join(' '))];
    const fits = t.show && asked.every((w) => title.includes(w) || more.includes(w) || section.includes(w)) && asked.some((w) => title.includes(w) || more.includes(w));
    return { hit: { id: `tab:${t.path}`, title: tr(t.name), about: tr(s.name), link: t.path, icon: s.icon }, fits, rank: title.startsWith(asked[0]) ? 0 : asked.some((w) => opens(title, w)) ? 1 : asked.some((w) => opens(more, w)) ? 2 : 3 };
  })).filter((x) => x.fits).sort((a, b) => a.rank - b.rank).slice(0, 3).map((x) => x.hit);
}
