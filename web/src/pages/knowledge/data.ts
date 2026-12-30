import { locale } from '@crm/shared/i18n';
import type { KbItem, KbSection, KbTree } from '@crm/shared/knowledge';
import { useGet } from '../../app/api';

export const useTree = () => useGet<KbTree>('/knowledge');
/** Дата словами. Принимает и день, и момент времени. */
export const dayText = (at: string): string =>
  new Date(at.length === 10 ? `${at}T12:00:00` : at).toLocaleDateString(locale(), { day: 'numeric', month: 'long', ...(at.slice(0, 4) === String(new Date().getFullYear()) ? {} : { year: 'numeric' }) }).replace(/\s*г\.$/, '');

export interface Branch extends KbSection {
  children: Branch[];
  articles: KbItem[];
  depth: number;
}
export function branches(tree: KbTree, parentId: string | null = null, depth = 0): Branch[] {
  // Раздел, у которого верхний закрыт, показывается наверху: иначе он пропал бы из списка.
  const known = new Set(tree.sections.map((s) => s.id));
  const own = tree.sections.filter((s) => (parentId ? s.parentId === parentId : !s.parentId || !known.has(s.parentId)));
  return depth > 40 ? [] : own.map((s) => ({ ...s, depth, children: branches(tree, s.id, depth + 1), articles: tree.articles.filter((a) => a.sectionId === s.id) }));
}
export const flat = (list: Branch[]): Branch[] => list.flatMap((b) => [b, ...flat(b.children)]);
export function pathOf(tree: KbTree | undefined, id: string): KbSection[] {
  const out: KbSection[] = [];
  for (let s = tree?.sections.find((x) => x.id === id); s && out.length < 40; s = tree!.sections.find((x) => x.id === s!.parentId)) out.unshift(s);
  return out;
}
/** Разделы для выбора: вложенные подписаны полным путём. */
export const sectionOptions = (tree: KbTree | undefined, only: (s: KbSection) => boolean = () => true) =>
  (tree ? flat(branches(tree)) : []).filter(only).map((s) => ({ value: s.id, label: pathOf(tree, s.id).map((x) => x.name).join(' / ') }));
/** Соседи по порядку: поменять местами со следующим или предыдущим. */
export function moved<T extends { id: string }>(list: T[], id: string, by: -1 | 1): string[] | null {
  const ids = list.map((x) => x.id);
  const at = ids.indexOf(id);
  if (at < 0 || at + by < 0 || at + by >= ids.length) return null;
  [ids[at], ids[at + by]] = [ids[at + by], ids[at]];
  return ids;
}
