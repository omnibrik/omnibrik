// Боковое меню. Встроенные разделы описаны здесь, свой порядок и группы администратор собирает на странице «Меню».
// Меню только показывает и прячет: право на содержимое проверяет сам раздел.
import { mark } from './i18n.ts';
import { buildsCalculators, can, inboxScope, isAdmin, oversees, type Access } from './rights.ts';

export interface PageInfo {
  id: string;
  path: string;
  name: string;
  /** Имя значка из web/src/ui/icon-set.ts. */
  icon: string;
  /** Есть ли человеку что открыть внутри. */
  show: (a: Access) => boolean;
}
const sees = (g: Record<string, { watch: string; start: boolean; edit: boolean }>) => Object.values(g).some((x) => x.watch !== 'none' || x.start || x.edit);
export const PAGES: PageInfo[] = [
  { id: 'home', path: '/', name: mark('Главная'), icon: 'house', show: () => true },
  { id: 'tasks', path: '/tasks', name: mark('Мои задачи'), icon: 'list-checks', show: () => true },
  { id: 'inbox', path: '/inbox', name: mark('Входящие'), icon: 'inbox', show: (a) => inboxScope(a) !== 'none' },
  { id: 'bases', path: '/bases', name: mark('Базы'), icon: 'table-2', show: (a) => isAdmin(a) || can(a, 'bases') || a.roles.some((r) => Object.values(r.bases).some((b) => b.view !== 'none' || b.create)) },
  { id: 'processes', path: '/processes', name: mark('Процессы'), icon: 'workflow', show: (a) => isAdmin(a) || can(a, 'processes') || a.roles.some((r) => sees(r.kinds) || sees(r.processes)) },
  { id: 'watch', path: '/watch', name: mark('Присмотр'), icon: 'eye', show: oversees },
  { id: 'papers', path: '/papers', name: mark('Документы'), icon: 'file-text', show: (a) => can(a, 'processes') },
  { id: 'calculators', path: '/calculators', name: mark('Калькуляторы'), icon: 'calculator', show: (a) => buildsCalculators(a) || a.roles.some((r) => Object.values(r.calculators ?? {}).some((x) => x.view)) },
  { id: 'finance', path: '/finance', name: mark('Финансы'), icon: 'wallet', show: (a) => (['finance_view', 'finance_operate', 'finance_settings', 'payroll_prepare', 'payroll_approve'] as const).some((c) => can(a, c)) },
  { id: 'motivation', path: '/motivation', name: mark('Мотивация'), icon: 'award', show: () => true },
  { id: 'reports', path: '/reports', name: mark('Отчёты'), icon: 'chart-column', show: (a) => can(a, 'reports') || a.roles.some((r) => Object.values(r.reports).some((x) => x.view)) },
  { id: 'shifts', path: '/shifts', name: mark('График смен'), icon: 'calendar', show: () => true },
  { id: 'company', path: '/company', name: mark('Компания'), icon: 'message-circle', show: () => true },
  { id: 'knowledge', path: '/knowledge', name: mark('База знаний'), icon: 'book-open', show: () => true },
  { id: 'people', path: '/people', name: mark('Сотрудники'), icon: 'users', show: (a) => (['users', 'teams', 'roles'] as const).some((c) => can(a, c)) },
  { id: 'settings', path: '/settings', name: mark('Настройки'), icon: 'settings', show: (a) => can(a, 'settings') || can(a, 'audit') || can(a, 'sections') },
];

/** Полоса внизу на телефоне: до четырёх мест, пятое всегда «Меню». search и notices это поиск и уведомления, остальное: пункт вида «page:tasks» или «section:<id>». */
export const BAR_USUAL = ['page:home', 'page:tasks', 'search', 'notices'] as const;
export const BAR_MAX = 4;

interface Common {
  id: string;
  /** Пусто: своё название раздела, базы или отчёта. */
  name: string;
  icon: string;
  /** Роли, от которых пункт спрятан. Скрыт, только если его прячут все роли человека. */
  hiddenFor: string[];
}
export type MenuLink = Common & (
  | { kind: 'page'; page: string }
  | { kind: 'section'; sectionId: string }
  | { kind: 'base'; baseId: string }
  | { kind: 'report'; reportId: string }
  | { kind: 'calculator'; calculatorId: string }
  | { kind: 'process'; processId: string; open: 'requests' | 'start' }
  | { kind: 'url'; url: string }
);
/** closed: свёрнута, пока человек сам её не раскроет. flat: единственный видимый пункт стоит в меню сам, без группы. */
export type MenuGroup = Common & { kind: 'group'; closed: boolean; flat?: boolean; items: MenuLink[] };
/** Группа, которую система заполняет сама: процессы, которые человек запускает или за которые отвечает. limit: сколько показать. */
export type MenuMine = Common & { kind: 'my_processes'; closed: boolean; limit?: number };
export type MenuItem = MenuLink | MenuGroup | MenuMine;
export const MINE = { id: 'my_processes', name: mark('Мои процессы'), icon: 'rocket', limit: 5 } as const;
/** Как разложено обычное меню. Встроенные разделы, которых здесь нет, стоят сами по себе в порядке PAGES. */
export const GROUPS: { id: string; name: string; closed: boolean; pages: string[] }[] = [
  { id: 'g-money', name: mark('Деньги и отчёты'), closed: false, pages: ['finance', 'motivation', 'reports'] },
  { id: 'g-team', name: mark('Люди и знания'), closed: false, pages: ['company', 'knowledge', 'shifts', 'people'] },
  { id: 'g-tools', name: mark('Инструменты'), closed: true, pages: ['papers', 'calculators'] },
];
/** Всё, что есть в обычном меню и без администратора. Чего при сохранении своего меню ещё не было, добавится в него в конец. */
export const BUILT_IN: string[] = [...PAGES.map((p) => p.id), MINE.id];
export type LinkKind = MenuLink['kind'];

export interface MenuConfig {
  items: MenuItem[];
  /** Что из BUILT_IN уже было при последнем сохранении. */
  known: string[];
  /** Чем заменена главная. Действует первая строка, роль которой есть у человека. */
  homes: { roleId: string; sectionId: string }[];
}
/** Пункт готового меню в GET /api/me. */
export interface MenuEntry {
  id: string;
  name: string;
  icon: string;
  path?: string;
  /** Адрес чужого сайта: открывается в новой вкладке. */
  external?: string;
  /** Какой процесс запустить. Без path запускает само нажатие, с path для запуска справа отдельный знак. */
  start?: string;
  /** Процесс появился недавно, и человек его ещё не открывал. */
  fresh?: boolean;
  /** Только у группы. */
  items?: MenuEntry[];
  closed?: boolean;
  /** Группа «Мои процессы». add: человек может создать новый. */
  mine?: { add: boolean };
}
/** GET /api/menu: всё для конструктора. */
export interface MenuState {
  config: MenuConfig;
  /** Меню ещё не меняли: показывается обычное, а новые разделы попадают в него сами. */
  standard: boolean;
  /** Встроенные разделы, которыми компания ещё не пользуется: их видят только те, кто может их начать. */
  idle: string[];
  /** Полоса внизу на телефоне. null: обычная, BAR_USUAL. */
  bar: string[] | null;
  /** Что можно поставить в меню: разделы, базы, отчёты, калькуляторы, процессы. */
  options: { kind: LinkKind; id: string; name: string; icon: string; /** У процесса: можно ли запустить кнопкой. */ start?: boolean }[];
}
export const linkTarget = (x: MenuLink): string =>
  x.kind === 'page' ? x.page : x.kind === 'section' ? x.sectionId : x.kind === 'base' ? x.baseId : x.kind === 'report' ? x.reportId : x.kind === 'calculator' ? x.calculatorId : x.kind === 'process' ? x.processId : x.url;
