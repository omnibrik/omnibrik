// Поиск по статьям: слова в любой форме, русские и английские. Ищет только в опубликованном и только там, куда у человека есть доступ.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { mark } from '@crm/shared/i18n';
import { articleUrl, HIT, type KbHit } from '@crm/shared/knowledge';
import { me, type SessionUser } from '../../core/access.ts';
import { read } from '../../core/read.ts';
import type { Db } from '../../db.ts';
import { registerSearch } from '../views/search.ts';
import { openIds, pathOf, treeOf, type SectionRow } from './access.ts';

/** Лежит ли раздел в одном из этих, на любой глубине. */
export const within = (tree: Map<string, SectionRow>, id: string, tops: string[]): boolean => {
  const seen = new Set<string>();
  for (let x: string | null = id; x && !seen.has(x); x = tree.get(x)?.parentId ?? null) {
    if (tops.includes(x)) return true;
    seen.add(x);
  }
  return false;
};
export async function searchArticles(db: Db, u: SessionUser, q: string, limit: number, tops: string[] | null = null): Promise<KbHit[]> {
  const text = q.toLowerCase().replaceAll('ё', 'е');
  const words = (text.match(/[\p{L}\p{N}]+/gu) ?? []).slice(0, 12);
  if (!words.length) return [];
  const tree = await treeOf(db, u);
  const open = openIds(tree).filter((id) => !tops || within(tree, id, tops));
  // Второе условие находит начало слова: человек ещё печатает.
  const list = await db`with q as (select websearch_to_tsquery('russian', ${text}) || to_tsquery('simple', ${words.map((w) => `${w}:*`).join(' & ')}) as q),
      best as (select a.id, a.title, a.section_id, a.plain, ts_rank_cd(a.search, q.q, 32) as rank from kb_articles a, q
        where a.search @@ q.q and a.archived_at is null and a.version is not null and a.section_id = any(${open}::uuid[]) order by rank desc, a.published_at desc limit ${limit})
    select b.id, b.title, b.section_id, ts_headline('russian', b.plain, q.q, ${`StartSel="${HIT[0]}", StopSel="${HIT[1]}", MaxFragments=1, MaxWords=30, MinWords=12`}) as place from best b, q order by b.rank desc`;
  return list.map((a) => ({ id: a.id, title: a.title, section: pathOf(tree, a.section_id), place: String(a.place).replace(/\s+/g, ' ').trim() }));
}

registerSearch({
  kind: 'knowledge', title: mark('База знаний'),
  find: async (db, user, words, limit) => (await searchArticles(db, user, words.join(' '), limit)).map((h) => ({ id: h.id, title: h.title, about: h.place.replaceAll(HIT[0], '').replaceAll(HIT[1], '') || h.section, link: articleUrl(h.id), icon: 'book-open' })),
});

export default async function search(app: FastifyInstance) {
  const { sql } = app;
  /** sections: искать только внутри этих разделов. Шире своего доступа это поиск не сделает. */
  app.get('/knowledge/search', async (req): Promise<KbHit[]> => {
    const b = read(z.object({ q: z.string().trim().max(300).default(''), limit: z.coerce.number().int().min(1).max(50).default(20), sections: z.string().max(4000).optional() }), req.query);
    return searchArticles(sql, me(req), b.q, b.limit, b.sections === undefined ? null : b.sections.split(',').filter(Boolean));
  });
}
