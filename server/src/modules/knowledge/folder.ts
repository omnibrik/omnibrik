// Папка Markdown: выгрузить базу знаний архивом и загрузить обратно. Папка это раздел, файл .md это статья, картинки лежат рядом.
import { readFile, rm } from 'node:fs/promises';
import { posix, resolve } from 'node:path';
import { Readable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { NOBODY } from '@crm/shared/company';
import { tr } from '@crm/shared/i18n';
import { articleOf, articleUrl, fileOf, fileUrl, mapLinks, mdLabel } from '@crm/shared/knowledge';
import { me, type SessionUser } from '../../core/access.ts';
import { bad, forbidden } from '../../core/errors.ts';
import { audit } from '../../core/events.ts';
import { read } from '../../core/read.ts';
import type { Db } from '../../db.ts';
import { filesDir, storeFile } from '../bases/files.ts';
import { coverLinks, managesKb, needSection, openIds, openTitles, publishesKb, treeOf, type ArticleRow } from './access.ts';
import { askCheck, createArticle, keepFile, publish, saveDraft } from './articles.ts';
import { within } from './search.ts';
import { createSection } from './sections.ts';
import { MAX_FILES, MAX_TOTAL, unzip, zip, type Entry } from './zip.ts';

const safe = (name: string): string => name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+|\.+$/g, '').slice(0, 100).trim() || tr('Без названия');
/** Имя, которого в этой папке ещё нет: «Отпуск», «Отпуск 2». Регистр не различаем, как и Windows. */
function unique(taken: Set<string>, dir: string, name: string, end = ''): string {
  for (let i = 1; ; i++) {
    const path = posix.join(dir, `${i > 1 ? `${name} ${i}` : name}${end}`);
    if (taken.has(path.toLowerCase())) continue;
    taken.add(path.toLowerCase());
    return path;
  }
}
const relative = (from: string, to: string) => encodeURI(posix.relative(posix.dirname(from), to)).replace(/[()#?]/g, (c) => `%${c.charCodeAt(0).toString(16)}`);

async function pack(db: Db, u: SessionUser, top: string | null): Promise<Buffer> {
  const tree = await treeOf(db, u);
  const open = openIds(tree).filter((id) => !top || within(tree, id, [top]));
  const articles = await db<{ id: string; section_id: string; title: string; text: string }[]>`select id, section_id, title, text from kb_articles where archived_at is null and version is not null and section_id = any(${open}::uuid[]) order by position, created_at`;
  const taken = new Set<string>(['files']);
  const dirs = new Map<string, string>();
  const dirOf = (id: string): string => {
    if (id === top) return '';
    const known = dirs.get(id);
    if (known !== undefined) return known;
    const s = tree.get(id)!;
    const dir = unique(taken, s.parentId ? dirOf(s.parentId) : '', safe(s.name));
    dirs.set(id, dir);
    return dir;
  };
  const paths = new Map(articles.map((a) => [a.id, unique(taken, dirOf(a.section_id), safe(a.title), '.md')]));
  const files = new Map((await db<{ id: string; name: string; path: string; size: number }[]>`select f.id, f.name, f.path, f.size from page_files p join files f on f.id = p.file_id where p.article_id = any(${articles.map((a) => a.id)}::uuid[])`).map((f) => [f.id, f]));
  const titles = await openTitles(db, tree, articles.flatMap((a) => [...a.text.matchAll(/\/knowledge\/a\/([0-9a-f-]{36})/g)].map((m) => m[1])));
  const out: Entry[] = [];
  const saved = new Map<string, string>();
  let left = MAX_TOTAL;
  for (const a of articles) {
    const path = paths.get(a.id)!;
    const text = mapLinks(coverLinks(a.text, titles), (l) => {
      const other = articleOf(l.href);
      if (other && paths.has(other)) return `[${l.label}](${relative(path, paths.get(other)!)})`;
      const file = files.get(fileOf(l.href) ?? '');
      if (!file) return null;
      if (!saved.has(file.id)) {
        const dot = file.name.lastIndexOf('.');
        saved.set(file.id, unique(taken, 'files', safe(dot > 0 ? file.name.slice(0, dot) : file.name), dot > 0 ? file.name.slice(dot).replace(/[^\w.]/g, '') : ''));
        if ((left -= file.size) < 0) throw bad(tr('Вместе с файлами получается больше 100 МБ. Выгрузите разделы по одному'));
      }
      return `${l.image ? '!' : ''}[${l.label}](${relative(path, saved.get(file.id)!)})`;
    });
    out.push({ path, body: Buffer.from(`# ${a.title}\n\n${text}\n`, 'utf8') });
  }
  for (const [id, path] of saved) {
    const body = await readFile(resolve(filesDir(), files.get(id)!.path)).catch(() => null);
    if (body) out.push({ path, body });
  }
  return zip(out);
}

/** Без раздела папка ложится наверх, а новые разделы наверху создаёт тот, кто управляет базой знаний. */
export async function needPlace(db: Db, u: SessionUser, section: string | null): Promise<void> {
  if (section) await needSection(db, u, section, true);
  else if (!managesKb(u)) throw forbidden(tr('Выберите раздел, в который положить статьи'));
}

const MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', mp4: 'video/mp4', webm: 'video/webm', pdf: 'application/pdf' };
const mimeOf = (name: string) => MIME[name.split('.').at(-1)!.toLowerCase()] ?? 'application/octet-stream';
export interface Unpacked {
  created: number;
  updated: number;
  same: number;
  sections: number;
  files: number;
  /** Ссылки, для которых в папке ничего не нашлось. */
  lost: string[];
}
/** undo: файлы на диске, которые надо убрать, если запись не состоялась. */
export async function unpack(tx: Db, u: SessionUser, list: Entry[], top: string | null, live: boolean, undo: string[]): Promise<Unpacked> {
  const entries = new Map(list.map((e) => [posix.normalize(e.path).replace(/^\/+/, ''), e.body]));
  const pages = [...entries.keys()].filter((p) => /\.(md|markdown)$/i.test(p) && !p.split('/').some((x) => x.startsWith('.') || x === '__MACOSX')).sort((a, b) => a.localeCompare(b, 'ru', { numeric: true }));
  if (!pages.length) throw bad(tr('В папке нет ни одной статьи: нужны файлы с расширением .md'));
  const out: Unpacked = { created: 0, updated: 0, same: 0, sections: 0, files: 0, lost: [] };
  const publishes = await publishesKb(tx, u);

  const dirs = new Map<string, string>(top ? [['.', top]] : []);
  const sectionOf = async (dir: string): Promise<string> => {
    const known = dirs.get(dir);
    if (known) return known;
    if (dir === '.') throw bad(tr('Статьи лежат не в папке. Выберите раздел, в который их положить'));
    const above = posix.dirname(dir);
    const parentId = above === '.' && !top ? null : await sectionOf(above);
    const name = posix.basename(dir).slice(0, 120);
    const [old] = await tx<{ id: string }[]>`select id from kb_sections where parent_id is not distinct from ${parentId} and name = ${name} and archived_at is null order by created_at limit 1`;
    let id = old?.id;
    if (id) await needSection(tx, u, id, true);
    else {
      if (!parentId && !managesKb(u)) throw forbidden(tr('Новый раздел наверху создаёт тот, кто управляет базой знаний. Загрузите папку внутрь своего раздела'));
      id = await createSection(tx, u, { name, parentId, readers: null, writers: NOBODY });
      out.sections++;
    }
    dirs.set(dir, id);
    return id;
  };

  // Сначала сами статьи, потом тексты: ссылка может вести на ту, до которой очередь ещё не дошла.
  const made = new Map<string, { id: string; title: string; text: string; fresh: boolean }>();
  for (const path of pages) {
    const raw = new TextDecoder('utf-8').decode(entries.get(path)!).replace(/^\uFEFF/, '').replaceAll('\r\n', '\n').replaceAll('\u0000', '').replace(/^---\n[\s\S]*?\n---\n/, '');
    const head = /^\s*#\s+(.+)\n*/.exec(raw);
    const title = (head ? head[1] : posix.basename(path).replace(/\.\w+$/, '')).trim().slice(0, 200) || tr('Без названия');
    const text = (head ? raw.slice(head[0].length) : raw).trimEnd();
    if (text.length > 200_000) throw bad(tr('Статья «{title}» слишком длинная. Разделите её на несколько', { title }));
    const sectionId = await sectionOf(posix.dirname(path));
    const taken = [...made.values()].map((x) => x.id);
    const [old] = await tx<{ id: string }[]>`select id from kb_articles where section_id = ${sectionId} and archived_at is null and ${title} in (title, draft_title) and id <> all(${taken}::uuid[]) order by created_at limit 1`;
    made.set(path, { id: old?.id ?? (await createArticle(tx, u, { sectionId, title, text: '' })), title, text, fresh: !old });
  }
  for (const [path, a] of made) {
    const before = new Map((await tx<{ id: string; name: string; size: number }[]>`select f.id, f.name, f.size from page_files p join files f on f.id = p.file_id where p.article_id = ${a.id}`).map((f) => [`${f.name}:${f.size}`, f.id]));
    const found = new Map<string, string>();
    for (const [, href] of a.text.matchAll(/\]\(\s*<?([^\s)>]+)>?/g)) {
      if (found.has(href) || /^([a-z][\w+.-]*:|\/|#)/i.test(href)) continue;
      let target: string;
      try {
        target = posix.join(posix.dirname(path), decodeURIComponent(href.split('#')[0]));
      } catch {
        continue;
      }
      const page = made.get(target);
      const body = entries.get(target);
      if (page) found.set(href, articleUrl(page.id));
      else if (!body?.length) out.lost.push(`${path}: ${href}`);
      else {
        const name = posix.basename(target);
        let id = before.get(`${name}:${body.length}`);
        if (!id) {
          const saved = await storeFile(tx, { name, mime: mimeOf(name), body: Readable.from([body]) }, u.id);
          undo.push((await tx<{ path: string }[]>`select path from files where id = ${saved.id}`)[0].path);
          id = saved.id;
          await keepFile(tx, id, a.id);
          out.files++;
        }
        found.set(href, fileUrl(id, mimeOf(name)));
      }
    }
    const text = mapLinks(a.text, (l) => (found.has(l.href) ? `${l.image ? '!' : ''}[${mdLabel(l.label.replace(/\\(.)/g, '$1'))}](${found.get(l.href)})` : null));
    const [row] = await tx<ArticleRow[]>`select * from kb_articles where id = ${a.id} for update`;
    const rev = await saveDraft(tx, u, row, { title: a.title, text, rev: row.draft_rev });
    if (live && (a.fresh || row.version === null || row.title !== a.title || row.text !== text)) {
      if (publishes) await publish(tx, u, a.id, false);
      else await askCheck(tx, u, { id: a.id, draft_title: a.title, asked_at: row.asked_at });
    }
    if (a.fresh) out.created++;
    else if (rev !== row.draft_rev) out.updated++;
    else out.same++;
  }
  await audit(tx, { userId: u.id, action: 'import', entity: 'article', title: tr('База знаний'), data: { created: out.created, updated: out.updated, sections: out.sections } });
  return { ...out, lost: out.lost.slice(0, 50) };
}

export default async function folder(app: FastifyInstance) {
  const { sql } = app;
  app.get('/knowledge/folder', async (req, reply) => {
    const u = me(req);
    const { section } = read(z.object({ section: z.guid().optional() }), req.query);
    if (section) await needSection(sql, u, section);
    const body = await pack(sql, u, section ?? null);
    await audit(sql, { userId: u.id, action: 'export', entity: 'article', title: tr('База знаний') });
    return reply.header('content-type', 'application/zip').header('x-content-type-options', 'nosniff').header('cache-control', 'private, no-store')
      .header('content-disposition', `attachment; filename="knowledge.zip"; filename*=UTF-8''${encodeURIComponent(`${tr('База знаний')}.zip`)}`).send(body);
  });
  /** Один архив zip или файлы папки. У файлов папки пути идут отдельным полем paths перед ними: браузер в имени файла путь не передаёт. */
  app.post('/knowledge/folder', async (req): Promise<Unpacked> => {
    const u = me(req);
    const { section, publish: live } = read(z.object({ section: z.guid().optional(), publish: z.enum(['0', '1']).default('0') }), req.query);
    await needPlace(sql, u, section ?? null);
    const list: Entry[] = [];
    let paths: string[] = [];
    let total = 0;
    for await (const part of req.parts({ limits: { files: MAX_FILES, fields: 5, fieldSize: 1024 * 1024 } })) {
      if (part.type === 'field') {
        if (part.fieldname === 'paths') paths = read(z.array(z.string().max(1000)).max(MAX_FILES), JSON.parse(String(part.value)));
        continue;
      }
      const body = await part.toBuffer();
      if ((total += body.length) > MAX_TOTAL) throw bad(tr('Файлов больше чем на 100 МБ. Загрузите папку по частям'));
      if (/\.zip$/i.test(part.filename) && !paths.length) list.push(...unzip(body));
      else list.push({ path: paths[list.length] ?? part.filename, body });
    }
    const undo: string[] = [];
    try {
      return (await sql.begin((tx) => unpack(tx, u, list, section ?? null, live === '1', undo))) as Unpacked;
    } catch (e) {
      for (const path of undo) await rm(resolve(filesDir(), path), { force: true });
      throw e;
    }
  });
}
