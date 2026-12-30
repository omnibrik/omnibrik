// Разделы: дерево, порядок и кому что открыто.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { isNobody, NOBODY, type Audience } from '@crm/shared/company';
import { tr } from '@crm/shared/i18n';
import type { KbTree } from '@crm/shared/knowledge';
import { me, need, type SessionUser } from '../../core/access.ts';
import { bad, conflict, forbidden, missing } from '../../core/errors.ts';
import { audit, emit } from '../../core/events.ts';
import { read } from '../../core/read.ts';
import type { Db } from '../../db.ts';
import { audienceSchema, checkAudience } from '../company/audience.ts';
import { loadSections, managesKb, needSection, treeOf } from './access.ts';

const uuid = z.guid('Не найдено');
const one = z.object({ id: uuid });
export const sectionBody = z.object({
  name: z.string().trim().min(1, 'Напишите название').max(120, 'Слишком длинное название'), parentId: uuid.nullable().default(null),
  readers: audienceSchema.nullable().default(null), writers: audienceSchema.default(NOBODY),
});
export const touchKb = (tx: Db, id?: string) => emit(tx, 'push', { userIds: 'all', topic: id ? `knowledge:${id}` : 'knowledge' });

async function check(tx: Db, b: { parentId?: string | null; readers?: Audience | null; writers?: Audience }, selfId: string | null): Promise<void> {
  if (b.readers) {
    if (isNobody(b.readers)) throw bad(tr('Выберите, кто читает раздел'), { readers: tr('Все, роли или команды') });
    await checkAudience(tx, b.readers);
  }
  if (b.writers) await checkAudience(tx, b.writers);
  if (!b.parentId) return;
  const list = new Map((await loadSections(tx)).map((s) => [s.id, s]));
  if (!list.get(b.parentId) || list.get(b.parentId)!.archived) throw bad(tr('Раздела, в который вы кладёте этот, больше нет'), { parentId: tr('Выберите другой') });
  const seen = new Set<string>();
  for (let x: string | null = b.parentId; x && !seen.has(x); x = list.get(x)?.parentId ?? null) {
    if (x === selfId) throw bad(tr('Раздел нельзя вложить в самого себя'), { parentId: tr('Выберите другой') });
    seen.add(x);
  }
}
/** Дерево меняется по очереди: два одновременных переноса не создадут круг. */
const queue = (tx: Db) => tx`select pg_advisory_xact_lock(715076)`;

export async function createSection(tx: Db, u: SessionUser, b: z.output<typeof sectionBody>): Promise<string> {
  await queue(tx);
  await check(tx, b, null);
  const [s] = await tx<{ id: string }[]>`insert into kb_sections (parent_id, name, readers, writers, position) values (${b.parentId}, ${b.name}, ${b.readers && tx.json(b.readers as never)}, ${tx.json(b.writers as never)},
    (select coalesce(max(position), -1) + 1 from kb_sections where parent_id is not distinct from ${b.parentId})) returning id`;
  await audit(tx, { userId: u.id, action: 'create', entity: 'kb_section', entityId: s.id, title: b.name });
  await touchKb(tx);
  return s.id;
}

export default async function sections(app: FastifyInstance) {
  const { sql } = app;

  app.get('/knowledge', async (req): Promise<KbTree> => {
    const u = me(req);
    const manages = managesKb(u);
    const tree = [...(await treeOf(sql, u)).values()].filter((s) => s.read && !s.archived);
    const writes = tree.filter((s) => s.write).map((s) => s.id);
    const list = await sql`select id, section_id, title, draft_title, version, (title, text) is distinct from (draft_title, draft_text) as changed from kb_articles
      where archived_at is null and section_id = any(${tree.map((s) => s.id)}::uuid[]) and (version is not null or section_id = any(${writes}::uuid[])) order by position, created_at`;
    return {
      manages,
      sections: tree.map((s) => ({ id: s.id, parentId: s.parentId, name: s.name, write: s.write, ...(manages ? { readers: s.readers, writers: s.writers } : {}) })),
      articles: list.map((a) => ({ id: a.id, sectionId: a.section_id, title: a.version === null ? a.draft_title : a.title, draft: a.version === null, changed: a.version !== null && a.changed && writes.includes(a.section_id) })),
    };
  });

  /** Кому открыт раздел, решает только тот, кто управляет базой знаний. Писать в разделе недостаточно: иначе автор открыл бы закрытое всем. */
  app.post('/knowledge/sections', async (req) => {
    const u = me(req);
    const b = read(sectionBody, req.body);
    if (!managesKb(u)) {
      // Подраздел без своего доступа ничего не открывает, поэтому его заводит и автор.
      if (!b.parentId || b.readers || !isNobody(b.writers)) throw forbidden(tr('Разделы и доступ к ним настраивает тот, кто управляет базой знаний'));
      await needSection(sql, u, b.parentId, true);
    }
    return sql.begin(async (tx) => ({ id: await createSection(tx, u, b) }));
  });
  app.patch('/knowledge/sections/:id', async (req) => {
    const u = me(req);
    const { id } = read(one, req.params);
    const b = read(z.object({ name: sectionBody.shape.name, parentId: uuid.nullable(), readers: audienceSchema.nullable(), writers: audienceSchema }).partial(), req.body);
    if (!managesKb(u)) throw forbidden(tr('Разделы и доступ к ним настраивает тот, кто управляет базой знаний'));
    await sql.begin(async (tx) => {
      await queue(tx);
      const [s] = await tx`select * from kb_sections where id = ${id} and archived_at is null for update`;
      if (!s) throw missing(tr('Такого раздела нет или он вам не открыт'));
      await check(tx, b, id);
      const next = { name: b.name ?? s.name, parentId: b.parentId === undefined ? s.parent_id : b.parentId, readers: b.readers === undefined ? s.readers : b.readers, writers: b.writers ?? s.writers };
      await tx`update kb_sections set name = ${next.name}, parent_id = ${next.parentId}, readers = ${next.readers && tx.json(next.readers)}, writers = ${tx.json(next.writers)} where id = ${id}`;
      await audit(tx, { userId: u.id, action: 'change', entity: 'kb_section', entityId: id, title: next.name, data: { before: { name: s.name, parentId: s.parent_id, readers: s.readers, writers: s.writers }, after: next } });
      await touchKb(tx);
    });
    return { ok: true };
  });
  /** ids: разделы одного уровня по порядку. */
  app.put('/knowledge/sections/order', async (req) => {
    need(req, 'knowledge');
    const { ids } = read(z.object({ ids: z.array(uuid).max(500) }), req.body);
    await sql.begin(async (tx) => {
      await tx`update kb_sections s set position = x.n from unnest(${ids}::uuid[]) with ordinality x(id, n) where s.id = x.id`;
      await touchKb(tx);
    });
    return { ok: true };
  });
  app.delete('/knowledge/sections/:id', async (req) => {
    const u = need(req, 'knowledge');
    const { id } = read(one, req.params);
    await sql.begin(async (tx) => {
      await queue(tx);
      const [s] = await tx`select name from kb_sections where id = ${id} and archived_at is null for update`;
      if (!s) throw missing(tr('Такого раздела нет или он вам не открыт'));
      const [{ n }] = await tx<{ n: number }[]>`select (select count(*) from kb_sections where parent_id = ${id} and archived_at is null) + (select count(*) from kb_articles where section_id = ${id} and archived_at is null) as n`;
      if (n) throw conflict(tr('В разделе ещё есть статьи или подразделы. Сначала перенесите или удалите их'));
      await tx`update kb_sections set archived_at = now() where id = ${id}`;
      await audit(tx, { userId: u.id, action: 'archive', entity: 'kb_section', entityId: id, title: s.name });
      await touchKb(tx);
    });
    return { ok: true };
  });
  app.post('/knowledge/sections/:id/restore', async (req) => {
    const u = need(req, 'knowledge');
    const { id } = read(one, req.params);
    await sql.begin(async (tx) => {
      await queue(tx);
      if (!(await tx`select 1 from kb_sections where id = ${id}`).length) throw missing(tr('Такого раздела нет или он вам не открыт'));
      const [s] = await tx`update kb_sections s set archived_at = null, parent_id = (select p.id from kb_sections p where p.id = s.parent_id and p.archived_at is null) where id = ${id} and archived_at is not null returning name`;
      if (!s) return;
      await audit(tx, { userId: u.id, action: 'restore', entity: 'kb_section', entityId: id, title: s.name });
      await touchKb(tx);
    });
    return { ok: true };
  });
}
