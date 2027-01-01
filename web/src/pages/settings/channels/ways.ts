// Какие способы подключения видны на странице «Каналы». Главный способ: вход с обычного номера или аккаунта. Официальные по правилу компании спрятаны: на живых аккаунтах они ещё не проверены.
import type { AccountView, ChannelsPage, MessengerView } from '@crm/shared/talk';

export type Way = MessengerView['ways'][number];
/** Официальный способ того же мессенджера, у которого есть и вход с обычного аккаунта. Бот, почта и сайт настраиваются на своих страницах и сюда не входят. */
export const isOfficial = (m: MessengerView, w: Way): boolean => w.official && w.page === null && m.ways.some((x) => !x.official);
/** Вход с обычного аккаунта стоит первым. Закрыт владельцем сервера: уступает место тому, что здесь работает. */
const order = (w: Way): number => (w.state === 'off' ? 2 : w.official ? 1 : 0);

export interface Shown {
  messengers: MessengerView[];
  /** Владелец сервера оставил только официальные: прятать их здесь нельзя, иначе подключать было бы нечего. */
  only: boolean;
  /** Что-то спрятано, и его можно было бы подключить. */
  hidden: boolean;
  /** У каких мессенджеров: id. */
  tucked: string[];
}
/** rule: ответ компании на officialWays. Уже подключённое видно всегда. */
export function shownWays(page: Pick<ChannelsPage, 'messengers'> & { accounts: Pick<AccountView, 'channel'>[] }, rule: boolean): Shown {
  const all = page.messengers.flatMap((m) => m.ways.map((w) => ({ m, w })));
  const officials = all.filter(({ m, w }) => isOfficial(m, w) && w.channel);
  const mine = (w: Way) => page.accounts.some((a) => a.channel === w.channel);
  const only = all.some(({ w }) => !w.official && w.state === 'off') && officials.some(({ w }) => w.state !== 'off');
  const shows = only || rule;
  const tucked = shows ? [] : [...new Set(officials.filter(({ w }) => w.state === 'ready' && !mine(w)).map(({ m }) => m.id))];
  return {
    messengers: page.messengers.map((m) => ({ ...m, ways: m.ways.filter((w) => shows || !isOfficial(m, w) || mine(w)).sort((a, b) => order(a) - order(b)) })),
    only, hidden: tucked.length > 0, tucked,
  };
}
