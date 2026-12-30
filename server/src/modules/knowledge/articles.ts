// Статьи: чтение, черновик, публикация, версии. Черновик один на всех, поэтому каждое сохранение называет редакцию, с которой начал человек.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { phrase, tr } from '@crm/shared/i18n';
import { articleUrl, linkedArticles, mapLinks, plainText, type KbArticle, type KbVersion, type KbWaiting } from '@crm/shared/knowledge';
import { config } from '../../config.ts';
import { me, type SessionUser } from '../../core/access.ts';
import { AppError, bad, conflict, forbidden, missing } from '../../core/errors.ts';
import { audit, notify } from '../../core/events.ts';
import { read } from '../../core/read.ts';
import type { Db } from '../../db.ts';
import { fileSeers, saveFile } from '../bases/files.ts';
import { loadWorkdays, zoned } from '../engine/time.ts';
import { everyone } from '../company/audience.ts';
import { coverLinks, managesKb, needSection, openArticle, openTitles, publishesKb, uncoverLinks, type ArticleRow, type SectionSight } from './access.ts';
import { askAgain, dutyOf, syncDuties } from './must.ts';
import { touchKb } from './sections.ts';

const uuid = z.guid('Не найдено');
const one = z.object({ id: uuid });
const title = z.string().trim().min(1, 'Напишите название').max(200, 'Слишком длинное название');
const text = z.string().max(200_000, 'Статья слишком длинная. Разделите её на несколько');

// Файл виден тому, кому открыта статья, и только если он есть в опубликованном тексте. Остальное видят пишущие.
fileSeers.push(async (db, u, id) => {
  const [x] = await db<{ article_id: string }[]>`select article_id from page_files where file_id = ${id} and article_id is not null`;
  if (!x) return false;
  const found = await openArticle(db, u, x.article_id).catch(() => null);
  return !!found && (found.section.write || found.a.text.includes(id));
});

/** Полный адрес своей же статьи становится коротким: иначе подпись такой ссылки не закрылась бы от тех, кому статья закрыта. */
const ownLinks = (text: string): string => mapLinks(text.replaceAll('\r\n', '\n'), (l) => (l.href.startsWith(`${config.publicUrl}/`) ? `${l.image ? '!' : ''}[${l.label}](${l.href.slice(config.publicUrl.length)})` : null));

/** Сохраняет черновик. over: человек видел чужую правку и сознательно пишет поверх, она останется в истории. */
export async function saveDraft(tx: Db, u: SessionUser, a: ArticleRow, b: { title: string; text: string; rev: number; over?: boolean }): Promise<number> {
  if (b.rev !== a.draft_rev) {
    const same = b.title === a.draft_title && b.text === a.draft_text;
    if (!b.over && !same) throw new AppError(409, 'edited', tr('Пока вы писали, статью сохранил кто-то ещё. Ваша правка на месте: соедините её с новой'));
    if (same) return a.draft_rev;
    await tx`insert into kb_versions (article_id, no, title, text, author_id, at) values (${a.id}, null, ${a.draft_title}, ${a.draft_text}, ${a.draft_by}, ${a.draft_at})`;
  }
  if (b.title === a.draft_title && b.text === a.draft_text) return a.draft_rev;
  await tx`update kb_articles set draft_title = ${b.title}, draft_text = ${b.text}, draft_rev = draft_rev + 1, draft_by = ${u.id}, draft_at = now() where id = ${a.id}`;
  await touchKb(tx, a.id);
  return a.draft_rev + 1;
}
/** again: попросить прочитать снова тех, кто обязан. */
export async function publish(tx: Db, u: SessionUser, id: string, again: boolean): Promise<number> {
  const [a] = await tx<ArticleRow[]>`select * from kb_articles where id = ${id} for update`;
  if (a.archived_at) throw conflict(tr('Статья в архиве. Сначала верните её'));
  if (!a.draft_title.trim()) throw bad(tr('Напишите название'));
  const same = a.version !== null && a.title === a.draft_title && a.text === a.draft_text;
  if (same && !again) throw bad(tr('В статье ничего не изменилось'));
  const no = same ? a.version! : (a.version ?? 0) + 1;
  if (!same) await tx`insert into kb_versions (article_id, no, title, text, author_id) values (${id}, ${no}, ${a.draft_title}, ${a.draft_text}, ${u.id})`;
  const { date } = zoned(new Date(), (await loadWorkdays(tx)).timezone);
  // Автор ждал проверки: его правка вышла.
  if (a.asked_by && a.asked_by !== u.id) await notify(tx, [a.asked_by], phrase('Вашу статью «{title}» опубликовали', { title: a.draft_title }), articleUrl(id), 'news');
  await tx`update kb_articles set asked_at = null, asked_by = null, title = draft_title, text = draft_text, plain = ${plainText(a.draft_text)}, version = ${no}, published_at = ${same ? a.published_at : tx`now()`},
    review_on = case when review_months is null then null else (${date}::date + make_interval(months => review_months))::date end, must_version = ${a.must_version === null || again ? no : a.must_version} where id = ${id}`;
  await audit(tx, { userId: u.id, action: 'publish', entity: 'article', entityId: id, title: a.draft_title, data: { version: no } });
  if (again && a.version !== null) await askAgain(tx, id, no);
  await syncDuties(tx, id);
  await touchKb(tx, id);
  return no;
}
/** Публикует другой: черновик ждёт того, кто управляет базой знаний. Повторная просьба никого не беспокоит второй раз. */
export async function askCheck(tx: Db, u: SessionUser, a: Pick<ArticleRow, 'id' | 'draft_title' | 'asked_at'>): Promise<void> {
  await tx`update kb_articles set asked_at = now(), asked_by = ${u.id} where id = ${a.id}`;
  await audit(tx, { userId: u.id, action: 'send_check', entity: 'article', entityId: a.id, title: a.draft_title });
  if (!a.asked_at) await notify(tx, (await everyone(tx)).filter((p) => p.id !== u.id && (p.admin || p.caps.includes('knowledge'))).map((p) => p.id), phrase('{who} просит опубликовать статью «{title}»', { who: u.name, title: a.draft_title }), articleUrl(a.id), 'approval');
  await touchKb(tx, a.id);
}
export async function createArticle(tx: Db, u: SessionUser, b: { sectionId: string; title: string; text: string }): Promise<string> {
  const [a] = await tx<{ id: string }[]>`insert into kb_articles (section_id, draft_title, draft_text, draft_by, owner_id, created_by, position)
    values (${b.sectionId}, ${b.title}, ${b.text}, ${u.id}, ${u.id}, ${u.id}, (select coalesce(max(position), -1) + 1 from kb_articles where section_id = ${b.sectionId})) returning id`;
  await audit(tx, { userId: u.id, action: 'create', entity: 'article', entityId: a.id, title: b.title });
  await touchKb(tx);
  return a.id;
}

export default async function articles(app: FastifyInstance) {
  const { sql } = app;
  /** Подписи ссылок на закрытое убираются на каждом пути, которым уходит текст. */
  const linksFor = async (db: Db, tree: Map<string, SectionSight>, texts: string[]) => {
    const open = await openTitles(db, tree, [...new Set(texts.flatMap(linkedArticles))]);
    return { open, cover: (x: string) => coverLinks(x, open) };
  };

  app.get('/knowledge/articles/:id', async (req): Promise<KbArticle> => {
    const u = me(req);
    const { a, section, tree } = await openArticle(sql, u, read(one, req.params).id);
    const { open, cover } = await linksFor(sql, tree, section.write ? [a.text, a.draft_text] : [a.text]);
    const [mine] = await sql`select at, version from kb_reads where article_id = ${a.id} and user_id = ${u.id}`;
    return {
      id: a.id, sectionId: a.section_id, title: a.version === null ? a.draft_title : a.title, text: cover(a.text), version: a.version, publishedAt: a.published_at?.toISOString() ?? null, ownerId: a.owner_id, write: section.write, archived: !!a.archived_at || section.archived,
      draft: section.write ? { title: a.draft_title, text: cover(a.draft_text), rev: a.draft_rev, by: a.draft_by, at: a.draft_at.toISOString() } : null,
      publishes: section.write && (await publishesKb(sql, u)), asked: section.write && a.asked_at ? { by: a.asked_by, at: a.asked_at.toISOString() } : null,
      reviewMonths: a.review_months, reviewOn: a.review_on, duty: await dutyOf(sql, u.id, a.id), readAt: mine?.at.toISOString() ?? null, links: Object.fromEntries(open),
    };
  });
  app.post('/knowledge/articles', async (req) => {
    const u = me(req);
    const b = read(z.object({ sectionId: uuid, title, text: text.default('') }), req.body);
    return sql.begin(async (tx) => {
      await needSection(tx, u, b.sectionId, true);
      return { id: await createArticle(tx, u, { ...b, text: ownLinks(b.text) }) };
    });
  });
  app.put('/knowledge/articles/:id/draft', async (req) => {
    const u = me(req);
    const b = read(z.object({ title, text, rev: z.number().int(), over: z.boolean().default(false) }), req.body);
    return sql.begin(async (tx) => {
      const { a, tree } = await openArticle(tx, u, read(one, req.params).id, { write: true, lock: true });
      const next = ownLinks(b.text);
      const { open, cover } = await linksFor(tx, tree, [a.draft_text, next]);
      const saved = uncoverLinks(next, a.draft_text, open);
      // Текст возвращается таким, каким он лёг в черновик: от него пойдёт следующая правка.
      return { rev: await saveDraft(tx, u, a, { ...b, text: saved }), text: cover(saved) };
    });
  });
  app.post('/knowledge/articles/:id/publish', async (req) => {
    const u = me(req);
    const { id } = read(one, req.params);
    const b = read(z.object({ rev: z.number().int(), again: z.boolean().default(false) }), req.body);
    return sql.begin(async (tx) => {
      const { a } = await openArticle(tx, u, id, { write: true, lock: true });
      if (a.draft_rev !== b.rev) throw new AppError(409, 'edited', tr('Черновик успел измениться. Посмотрите новую правку и опубликуйте ещё раз'));
      if (!(await publishesKb(tx, u))) {
        if (a.version !== null && a.title === a.draft_title && a.text === a.draft_text) throw bad(tr('В статье ничего не изменилось'));
        await askCheck(tx, u, a);
        return { version: a.version, asked: true };
      }
      return { version: await publish(tx, u, id, b.again), asked: false };
    });
  });
  /** Что ждёт проверки. Другим список не нужен: публикуют не они. */
  app.get('/knowledge/waiting', async (req): Promise<KbWaiting[]> => {
    if (!managesKb(me(req))) return [];
    const list = await sql`select id, draft_title, asked_by, asked_at from kb_articles where asked_at is not null and archived_at is null order by asked_at limit 200`;
    return list.map((a) => ({ articleId: a.id, title: a.draft_title, by: a.asked_by, at: a.asked_at.toISOString() }));
  });
  /** Не публикую: автор узнаёт, что поправить, а текст остаётся в черновике. */
  app.post('/knowledge/articles/:id/return', async (req) => {
    const u = me(req);
    if (!managesKb(u)) throw forbidden();
    const { comment } = read(z.object({ comment: z.string().trim().min(1, 'Напишите, что поправить').max(1000) }), req.body);
    await sql.begin(async (tx) => {
      const { a } = await openArticle(tx, u, read(one, req.params).id, { write: true, lock: true });
      if (!a.asked_at) throw conflict(tr('Эта статья уже не ждёт проверки'));
      await tx`update kb_articles set asked_at = null, asked_by = null where id = ${a.id}`;
      await audit(tx, { userId: u.id, action: 'send_back', entity: 'article', entityId: a.id, title: a.draft_title, data: { comment } });
      if (a.asked_by) await notify(tx, [a.asked_by], phrase('Статью «{title}» вернули на доработку: {comment}', { title: a.draft_title, comment }), articleUrl(a.id), 'returned');
      await touchKb(tx, a.id);
    });
    return { ok: true };
  });
  app.patch('/knowledge/articles/:id', async (req) => {
    const u = me(req);
    const { id } = read(one, req.params);
    const b = read(z.object({ sectionId: uuid, ownerId: uuid.nullable(), reviewMonths: z.number().int().min(1).max(36).nullable() }).partial(), req.body);
    await sql.begin(async (tx) => {
      const { a } = await openArticle(tx, u, id, { write: true, lock: true });
      if (b.sectionId && b.sectionId !== a.section_id) await needSection(tx, u, b.sectionId, true);
      if (b.ownerId && !(await tx`select 1 from users where id = ${b.ownerId} and status = 'active' and kind = 'person'`).length) throw bad(tr('Этот сотрудник не работает'), { ownerId: tr('Выберите другого') });
      const months = b.reviewMonths === undefined ? a.review_months : b.reviewMonths;
      const { date } = zoned(new Date(), (await loadWorkdays(tx)).timezone);
      await tx`update kb_articles set section_id = ${b.sectionId ?? a.section_id}, owner_id = ${b.ownerId === undefined ? a.owner_id : b.ownerId}, review_months = ${months},
        review_on = ${months === a.review_months ? a.review_on : months === null || a.version === null ? null : tx`(${date}::date + make_interval(months => ${months}))::date`} where id = ${id}`;
      await audit(tx, { userId: u.id, action: 'change', entity: 'article', entityId: id, title: a.draft_title, data: b });
      await syncDuties(tx, id);
      await touchKb(tx, id);
    });
    return { ok: true };
  });
  /** «Проверено, всё верно»: следующая проверка через тот же срок. */
  app.post('/knowledge/articles/:id/checked', async (req) => {
    const u = me(req);
    const { id } = read(one, req.params);
    await sql.begin(async (tx) => {
      const { a } = await openArticle(tx, u, id, { write: true, lock: true });
      const { date } = zoned(new Date(), (await loadWorkdays(tx)).timezone);
      await tx`update kb_articles set review_on = (${date}::date + make_interval(months => review_months))::date where id = ${id} and review_months is not null and version is not null`;
      await audit(tx, { userId: u.id, action: 'check', entity: 'article', entityId: id, title: a.title });
      await touchKb(tx, id);
    });
    return { ok: true };
  });
  /** ids: статьи одного раздела по порядку. */
  app.put('/knowledge/sections/:id/articles', async (req) => {
    const u = me(req);
    const { id } = read(one, req.params);
    const { ids } = read(z.object({ ids: z.array(uuid).max(1000) }), req.body);
    await needSection(sql, u, id, true);
    await sql.begin(async (tx) => {
      await tx`update kb_articles a set position = x.n from unnest(${ids}::uuid[]) with ordinality x(id, n) where a.id = x.id and a.section_id = ${id}`;
      await touchKb(tx);
    });
    return { ok: true };
  });
  const setArchived = (u: SessionUser, id: string, gone: boolean) =>
    sql.begin(async (tx) => {
      const { a } = await openArticle(tx, u, id, { write: true, lock: true });
      await tx`update kb_articles set archived_at = ${gone ? tx`now()` : null} where id = ${id}`;
      await audit(tx, { userId: u.id, action: gone ? 'delete' : 'restore', entity: 'article', entityId: id, title: a.draft_title });
      await touchKb(tx, id);
      return { ok: true };
    });
  app.delete('/knowledge/articles/:id', async (req) => setArchived(me(req), read(one, req.params).id, true));
  app.post('/knowledge/articles/:id/restore', async (req) => setArchived(me(req), read(one, req.params).id, false));

  app.get('/knowledge/articles/:id/versions', async (req): Promise<KbVersion[]> => {
    const { a } = await openArticle(sql, me(req), read(one, req.params).id, { write: true });
    const list = await sql`select id, no, title, author_id, at from kb_versions where article_id = ${a.id} order by at desc limit 300`;
    return list.map((v) => ({ id: v.id, no: v.no, title: v.title, authorId: v.author_id, at: v.at.toISOString() }));
  });
  const version = async (db: Db, u: SessionUser, raw: unknown, o: { lock?: boolean } = {}) => {
    const { id, versionId } = read(one.extend({ versionId: uuid }), raw);
    const { a, tree } = await openArticle(db, u, id, { write: true, ...o });
    const [v] = await db<{ title: string; text: string }[]>`select title, text from kb_versions where id = ${versionId} and article_id = ${id}`;
    if (!v) throw missing(tr('Такой версии нет'));
    return { a, v, tree };
  };
  app.get('/knowledge/articles/:id/versions/:versionId', async (req) => {
    const { v, tree } = await version(sql, me(req), req.params);
    return { title: v.title, text: (await linksFor(sql, tree, [v.text])).cover(v.text) };
  });
  /** Возвращает старый текст в черновик. Читатели увидят его после публикации. */
  app.post('/knowledge/articles/:id/versions/:versionId/restore', async (req) => {
    const u = me(req);
    return sql.begin(async (tx) => {
      const { a, v } = await version(tx, u, req.params, { lock: true });
      const unsaved = a.draft_title !== a.title || a.draft_text !== a.text;
      if (unsaved) await tx`insert into kb_versions (article_id, no, title, text, author_id, at) values (${a.id}, null, ${a.draft_title}, ${a.draft_text}, ${a.draft_by}, ${a.draft_at})`;
      return { rev: await saveDraft(tx, u, a, { ...v, rev: a.draft_rev }) };
    });
  });

  app.post('/knowledge/articles/:id/files', async (req) => {
    const u = me(req);
    const { id } = read(one, req.params);
    await openArticle(sql, u, id, { write: true });
    const part = await req.file();
    if (!part) throw bad('Выберите файл');
    const file = await saveFile(sql, part, u.id);
    await sql.begin((tx) => keepFile(tx, file.id, id));
    return file;
  });
}
/** Файл принадлежит статье, и общая уборка его не тронет. */
export async function keepFile(tx: Db, fileId: string, articleId: string): Promise<void> {
  await tx`update files set used_at = coalesce(used_at, now()) where id = ${fileId}`;
  await tx`insert into page_files (file_id, article_id) values (${fileId}, ${articleId}) on conflict do nothing`;
}
