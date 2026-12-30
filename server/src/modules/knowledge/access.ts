// Кому открыта база знаний. Все пути к статье (страница, поиск, файл, карточка в чате, агент) спрашивают одно и то же дерево,
// поэтому закрытая статья везде неотличима от несуществующей.
import { inAudience, type Audience, type Who } from '@crm/shared/company';
import { tr } from '@crm/shared/i18n';
import { articleOf, articleUrl, linksOf, mapLinks } from '@crm/shared/knowledge';
import { reaches, type Level } from '@crm/shared/operations';
import { can } from '@crm/shared/rights';
import type { SessionUser } from '../../core/access.ts';
import { choiceOf } from '../../core/choices.ts';
import { forbidden, missing } from '../../core/errors.ts';
import type { Db } from '../../db.ts';
import { whoOf } from '../company/audience.ts';

export interface SectionRow {
  id: string;
  parentId: string | null;
  name: string;
  readers: Audience | null;
  writers: Audience;
  archived: boolean;
}
export interface SectionSight extends SectionRow {
  read: boolean;
  write: boolean;
}
export async function loadSections(db: Db): Promise<SectionRow[]> {
  const list = await db`select id, parent_id, name, readers, writers, archived_at from kb_sections order by position, created_at`;
  return list.map((s) => ({ id: s.id, parentId: s.parent_id, name: s.name, readers: s.readers, writers: s.writers, archived: !!s.archived_at }));
}
/**
 * Подраздел открыт не шире раздела над ним: иначе он выдал бы его название. Кого назвали пишущим, тот раздел и читает,
 * и пишет во всём, что внутри, если само внутреннее ему открыто. «Пишут все» значит «все, кто читает»: читателей это не прибавляет.
 */
export function sightOfTree(list: SectionRow[], w: Who, manages: boolean): Map<string, SectionSight> {
  const byId = new Map(list.map((s) => [s.id, s]));
  const out = new Map<string, SectionSight>();
  const visit = (s: SectionRow, depth = 0): { read: boolean; write: boolean; archived: boolean } => {
    const known = out.get(s.id);
    if (known) return known;
    const parent = s.parentId && depth < 50 ? byId.get(s.parentId) : undefined;
    const up = parent ? visit(parent, depth + 1) : { read: true, write: false, archived: false };
    const own = !s.writers.everyone && inAudience(s.writers, w);
    const read = manages || (up.read && (!s.readers || own || inAudience(s.readers, w)));
    const seen = { ...s, archived: s.archived || up.archived, read, write: manages || (read && (s.writers.everyone || own || up.write)) };
    out.set(s.id, seen);
    return seen;
  };
  for (const s of list) visit(s);
  return out;
}
export const managesKb = (u: SessionUser): boolean => can(u.access, 'knowledge');
/** Публикует ли человек сам: «Проверять ли статьи базы знаний перед публикацией?». */
export const publishesKb = async (db: Db, u: SessionUser): Promise<boolean> => managesKb(u) || !(await choiceOf(db, 'kbCheck'));
export async function treeOf(db: Db, u: SessionUser): Promise<Map<string, SectionSight>> {
  const tree = sightOfTree(await loadSections(db), whoOf(u), managesKb(u));
  if (!u.key) return tree;
  // Разрешение ключа на раздел действует и на всё внутри, пока у внутреннего нет своего.
  const own = u.key.scopes.knowledge ?? {};
  const level = (s: SectionSight, depth = 0): Level => (Object.hasOwn(own, s.id) ? own[s.id] : s.parentId && depth < 50 && tree.has(s.parentId) ? level(tree.get(s.parentId)!, depth + 1) : (own['*'] ?? 'none'));
  return new Map([...tree].map(([id, s]) => [id, { ...s, read: s.read && level(s) !== 'none', write: s.write && reaches(level(s), 'write') }]));
}
export const openIds = (tree: Map<string, SectionSight>): string[] => [...tree.values()].filter((s) => s.read && !s.archived).map((s) => s.id);
export const pathOf = (tree: Map<string, SectionRow>, id: string): string => {
  const names: string[] = [];
  for (let s = tree.get(id); s && names.length < 50; s = s.parentId ? tree.get(s.parentId) : undefined) names.unshift(s.name);
  return names.join(' / ');
};

export interface ArticleRow {
  id: string;
  section_id: string;
  title: string;
  text: string;
  version: number | null;
  published_at: Date | null;
  draft_title: string;
  draft_text: string;
  draft_rev: number;
  draft_by: string | null;
  draft_at: Date;
  owner_id: string | null;
  review_months: number | null;
  review_on: string | null;
  must_version: number | null;
  archived_at: Date | null;
  asked_at: Date | null;
  asked_by: string | null;
}
const none = () => missing(tr('Такой статьи нет или она вам не открыта'));
/** Черновик, который ещё не выходил, и статью из архива видит только тот, кто пишет в разделе. */
export async function openArticle(db: Db, u: SessionUser, id: string, o: { write?: boolean; lock?: boolean } = {}): Promise<{ a: ArticleRow; section: SectionSight; tree: Map<string, SectionSight> }> {
  const [a] = await db<ArticleRow[]>`select id, section_id, title, text, version, published_at, draft_title, draft_text, draft_rev, draft_by, draft_at, owner_id, review_months, review_on, must_version, archived_at, asked_at, asked_by from kb_articles where id = ${id} ${o.lock ? db`for update` : db``}`;
  const tree = await treeOf(db, u);
  const section = a && tree.get(a.section_id);
  if (!section?.read || (!section.write && (section.archived || a.archived_at || a.version === null))) throw none();
  if (o.write && !section.write) throw forbidden(tr('Менять статьи этого раздела вам не разрешено'));
  return { a, section, tree };
}
export async function needSection(db: Db, u: SessionUser, id: string, write = false): Promise<SectionSight> {
  const s = (await treeOf(db, u)).get(id);
  if (!s?.read || s.archived) throw missing(tr('Такого раздела нет или он вам не открыт'));
  if (write && !s.write) throw forbidden(tr('Писать в этом разделе вам не разрешено'));
  return s;
}

/** Названия опубликованных статей, которые человеку открыты. */
export async function openTitles(db: Db, tree: Map<string, SectionSight>, ids: string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const list = await db<{ id: string; title: string }[]>`select id, title from kb_articles where id = any(${ids}::uuid[]) and archived_at is null and version is not null and section_id = any(${openIds(tree)}::uuid[])`;
  return new Map(list.map((a) => [a.id, a.title]));
}
/** Подпись ссылки на закрытую статью обычно и есть её название, поэтому читателю её не отдаём. */
export const coverLinks = (text: string, open: Map<string, string>): string =>
  mapLinks(text, (l) => { const id = articleOf(l.href); return id && !open.has(id) ? `[${tr('закрытая статья')}](${articleUrl(id)})` : null; });
/** Автор правил текст с такими пометками: при сохранении на их место возвращаются прежние подписи. */
export function uncoverLinks(text: string, old: string, open: Map<string, string>): string {
  const labels = new Map(linksOf(old).flatMap((l) => { const id = articleOf(l.href); return id ? [[id, l.label] as const] : []; }));
  return mapLinks(text, (l) => { const id = articleOf(l.href); return id && !open.has(id) && labels.has(id) && l.label === tr('закрытая статья') ? `[${labels.get(id)}](${articleUrl(id)})` : null; });
}

export async function articleCard(db: Db, u: SessionUser, id: string): Promise<{ title: string; section: string } | null> {
  const tree = await treeOf(db, u);
  const [a] = await db`select title, section_id from kb_articles where id = ${id} and archived_at is null and version is not null`;
  const s = a && tree.get(a.section_id);
  return s?.read && !s.archived ? { title: a.title, section: pathOf(tree, s.id) } : null;
}
