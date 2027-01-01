// Страница раздела: сетка блоков. Новый вид блока описывают в двух местах: server/src/modules/views/blocks.ts и web/src/pages/sections/blocks.tsx.
import type { CalendarMode } from './agenda.ts';
import type { Filter } from './fields.ts';
import { mark } from './i18n.ts';
import type { Period, ReportConfig, ReportView } from './report.ts';

export type BlockWidth = 'full' | 'half' | 'third';
export const WIDTHS: Record<BlockWidth, string> = { full: mark('Вся строка'), half: mark('Половина'), third: mark('Треть') };

interface Common {
  id: string;
  width: BlockWidth;
  /** Пусто: название подставится само. */
  title: string;
}
export interface BaseBlock extends Common {
  kind: 'base';
  baseId: string | null;
  view: 'table' | 'board' | 'calendar';
  filter: Filter;
  /** Список для доски, дата для календаря. */
  field: string | null;
  /** Какие поля показать. Пусто: первые поля базы. */
  columns: string[];
  /** Каким открыть календарь. Нет значения: месяц. */
  calendar?: CalendarMode | null;
  /** Что открывает свободное место календаря. Пусто: форма новой строки. */
  processId?: string | null;
}
/** Число, график, цель, сравнение людей, воронка: всё это отчёт. Готовый из раздела «Отчёты» или свой, описанный прямо в блоке. */
export interface ReportBlock extends Common {
  kind: 'report';
  reportId: string | null;
  /** Приходит только тому, кто правит страницу. */
  config: ReportConfig | null;
  /** Приходит смотрящему вместо описания. */
  view?: ReportView;
  period?: Period;
}
export interface CalculatorBlock extends Common {
  kind: 'calculator';
  calculatorId: string | null;
}
export interface TasksBlock extends Common {
  kind: 'tasks';
}
export interface StartBlock extends Common {
  kind: 'start';
  processIds: string[];
}
export interface FormBlock extends Common {
  kind: 'form';
  baseId: string | null;
  /** Какие поля спросить. Пусто: все, которые человек может заполнить. */
  fields: string[];
}
export interface RequestsBlock extends Common {
  kind: 'requests';
  /** null: все процессы. */
  processId: string | null;
  show: 'open' | 'all';
  /** Только те, где человек участвует. */
  mine: boolean;
}
export interface InboxBlock extends Common {
  kind: 'inbox';
}
export interface TextBlock extends Common {
  kind: 'text';
  text: string;
}
/** Объявления компании: каждый видит адресованные ему. */
export interface NewsBlock extends Common {
  kind: 'news';
  limit: number;
}
/** Кто сейчас на смене. */
export interface DutyBlock extends Common {
  kind: 'duty';
  /** team: только команда смотрящего. */
  scope: 'all' | 'team';
}
/** Страница модуля. */
export interface ModuleBlock extends Common {
  kind: 'module';
  /** Имя модуля: example.stock. */
  module: string;
  /** Какая из его страниц для раздела. */
  panel: string;
  /** Приходит смотрящему: как показать. */
  view?: { name: string; kind: 'blocks' | 'html' | 'url'; height: number };
}
export type Block = BaseBlock | ReportBlock | CalculatorBlock | TasksBlock | StartBlock | FormBlock | RequestsBlock | InboxBlock | TextBlock | NewsBlock | DutyBlock | ModuleBlock;
export type BlockKind = Block['kind'];
export const BLOCKS_MAX = 40;

/** Как страница лежит в базе. Массив это та же первая версия без номера. */
export interface Layout {
  version: 1;
  blocks: Block[];
}
export const blocksOf = (layout: unknown): Block[] => (Array.isArray(layout) ? layout : ((layout as Layout | null)?.blocks ?? [])) as Block[];

/** GET /api/sections: список для настройки. */
export interface SectionItem {
  id: string;
  name: string;
  icon: string;
  blocks: number;
  archived: boolean;
}
/** GET /api/sections/:id */
export interface SectionCard {
  id: string;
  name: string;
  icon: string;
  version: number;
  /** Может ли смотрящий менять страницу. */
  edit: boolean;
  /** Только те блоки, на данные которых у человека есть права. */
  blocks: Block[];
  /** Для правки: блоки, данные которых самому составителю закрыты. Их содержимое не приходит, но при сохранении останется как было. */
  closed: string[];
}
