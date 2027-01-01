// Книга каталога: процессы одной группы вместе с базами, полями и ролями, которые им нужны. Как добавить свой: docs/ru/develop/template.md.
import type { FieldDef } from '@crm/shared/fields';
import type { ProcessGroup } from '@crm/shared/config/catalog';
import type { ProcessDef } from '@crm/shared/process';
import { process, type Ask } from '../templates/kit.ts';

export interface Recipe {
  name: string;
  /** Одна фраза пользы: что человек получит. Её видно в каталоге и в самом процессе. */
  about: string;
  icon: string;
  /** Вид процессов из KINDS в common.ts. Своего вида с таким названием у компании может не быть: он создастся вместе с процессом. */
  kind: string;
  /** Обычные слова, по которым его ищут, если их нет в названии. */
  words?: string;
  /** Пороги, сроки и часы, которые у каждого свои: каталог спросит их при создании. */
  asks?: Record<string, Ask>;
  /** Какие базы роль правит руками, а не только через задачу: { packer: ['stock_counts'] }. Новой роли каталог даст это право сам. */
  hands?: Record<string, string[]>;
  /** Кнопку нажимает любой сотрудник. */
  every?: boolean;
  /** Что завести, чтобы процесс заработал, если по его шагам этого не видно. */
  first?: string;
  def: ProcessDef;
}
export interface Book {
  id: string;
  group: ProcessGroup;
  words: Record<string, string>;
  /** Те же разделы, что и у шаблона: bases, roles, kinds, categories, accounts, processes, а если нужно, papers и rights. */
  parts: () => Record<string, unknown>;
}
/** fields: поля баз по ключам, чтобы суммы в условиях записались в основных единицах. */
export const book = (group: ProcessGroup, recipes: () => Record<string, Recipe>, fields: Record<string, FieldDef[]>, rest: () => Record<string, unknown>): Book => ({
  id: group, group,
  get words() { return Object.fromEntries(Object.entries(recipes()).map(([k, r]) => [k, r.words ?? ''])); },
  parts: () => ({ ...rest(), processes: Object.fromEntries(Object.entries(recipes()).map(([k, { words: _, ...r }]) => [k, { ...process({ ...r, group }, fields), published: false }])) }),
});
/** Тот же процесс внутри шаблона бизнеса: { ...recipe(money, 'payment_in') }. Там он сразу готов к работе. */
export const recipe = (from: Book, ...keys: string[]): Record<string, unknown> =>
  Object.fromEntries(keys.map((k) => [k, { ...(from.parts().processes as Record<string, object>)[k], published: true }]));
/**
 * Процессы книги под своё дело: другая роль, свои поля в форме, лишние шаги. Настройки принимает функция книги, а собирает их эта:
 * processes: { ...tuned(visitRecipes({ desk: 'helper' }), bases, 'visit_remind', 'visit_missed') }.
 * В каталог такой вариант не попадает: общий там уже стоит.
 */
export const tuned = (recipes: Record<string, Recipe>, bases: Record<string, FieldDef[]>, ...keys: string[]): Record<string, unknown> =>
  Object.fromEntries(keys.map((k) => { const { words: _, asks: _a, hands: _h, every: _e, first: _f, ...r } = recipes[k]; return [k, process({ ...r, group: null }, bases)]; }));
