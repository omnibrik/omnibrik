// Разделы и статьи в документе настройки: так инструкции едут вместе с шаблоном или модулем. Черновиков, людей и самих картинок в документе нет.
import { z } from 'zod';
import { NOBODY, type Audience } from '@crm/shared/company';
import { same } from '@crm/shared/config/doc';
import { mark, tr } from '@crm/shared/i18n';
import { articleOf, articleUrl, fileOf, fileUrl, mapLinks, type KbArticle, type KbReaders } from '@crm/shared/knowledge';
import type { Db } from '../../db.ts';
import { collection } from '../config/describe.ts';
import { registerConfigPart, type ApplyContext, type ReadContext } from '../config/registry.ts';

const who = z.object({ everyone: z.boolean().default(false).describe('Все'), roles: z.array(z.string()).default([]).describe('Роли. Адреса, например roles.lead'), teams: z.array(z.string()).default([]).describe('Команды вместе с вложенными. Адреса, например teams.sales') });
type Who = z.output<typeof who>;
const whoOut = (a: Audience, ref: ReadContext['ref']): Who => ({ everyone: a.everyone, roles: a.roles.flatMap((id) => ref('roles', id) ?? []), teams: a.teams.flatMap((id) => ref('teams', id) ?? []) });
const whoIn = (a: Who, id: ApplyContext['id']): Audience => ({ everyone: a.everyone, roles: a.roles.map((r) => id(r)), teams: a.teams.map((t) => id(t)) });

const section = z.object({
  name: z.string().trim().min(1).max(120).describe('Название'), parent: z.string().nullable().default(null).describe('Раздел, в который входит. Адрес, например knowledge.rules; null: верхний уровень'),
  readers: who.nullable().default(null).describe('Кто читает. null: как у раздела выше, а наверху все. Шире раздела выше не станет'), writers: who.default(NOBODY).describe('Кто пишет. Названные роли и команды раздел и читают. everyone: все, кто читает; читателей это не прибавляет'),
});
registerConfigPart(
  collection<z.output<typeof section>>({
    tables: ['kb_sections'], key: 'knowledge', title: mark('Разделы базы знаний'), one: mark('Раздел базы знаний'), cap: 'knowledge', needs: ['roles', 'teams'], watch: ['/knowledge/sections'], whole: ['readers', 'writers'],
    about: mark('Дерево разделов и кому они открыты. Сами статьи описывает раздел articles.'), item: section,
    objects: async (db) => (await db`select id, name, archived_at from kb_sections order by position, created_at`).map((s) => ({ id: s.id, name: s.name, archived: !!s.archived_at })),
    read: async ({ db, ref }) => new Map((await db`select id, name, parent_id, readers, writers from kb_sections where archived_at is null`).map((s) => [s.id, { name: s.name, parent: ref('knowledge', s.parent_id), readers: s.readers && whoOut(s.readers, ref), writers: whoOut(s.writers, ref) }])),
    create: async (ctx, s) => (await ctx.call('POST', '/knowledge/sections', { name: s.name, parentId: ctx.id(s.parent), readers: s.readers && whoIn(s.readers, ctx.id), writers: whoIn(s.writers, ctx.id) })).id,
    update: async (ctx, id, s) => void (await ctx.call('PATCH', `/knowledge/sections/${id}`, { name: s.name, parentId: ctx.id(s.parent), readers: s.readers && whoIn(s.readers, ctx.id), writers: whoIn(s.writers, ctx.id) })),
    archive: (ctx, id) => ctx.call('DELETE', `/knowledge/sections/${id}`),
    order: (ctx, ids) => ctx.call('PUT', '/knowledge/sections/order', { ids }),
    restore: async (ctx, id) => void (await ctx.call('POST', `/knowledge/sections/${id}/restore`)),
  }),
);

/** Файлы статьи зовутся в документе именами: files/схема.png, у тёзок files/2/схема.png. */
async function fileNames(db: Db): Promise<Map<string, string>> {
  const seen = new Map<string, number>();
  const out = new Map<string, string>();
  for (const f of await db`select p.file_id, p.article_id, f.name from page_files p join files f on f.id = p.file_id where p.article_id is not null order by f.created_at, f.id`) {
    const n = (seen.get(`${f.article_id}:${f.name}`) ?? 0) + 1;
    seen.set(`${f.article_id}:${f.name}`, n);
    out.set(f.file_id, `files/${n > 1 ? `${n}/` : ''}${encodeURIComponent(f.name).replace(/[()]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`);
  }
  return out;
}
const article = z.object({
  name: z.string().trim().min(1).max(200).describe('Название'), section: z.string().describe('Раздел. Адрес, например knowledge.rules'),
  text: z.string().max(200_000).default('').describe('Текст. Разметка Markdown: заголовки, списки, таблицы, «- [ ] пункт» для списка проверки. Ссылка на другую статью: [подпись](articles.ключ). Картинки не переносятся: их загружает человек'),
  review: z.number().int().min(1).max(36).nullable().default(null).describe('Проверять раз в столько месяцев. null: не напоминать'),
  must: z.array(z.object({ role: z.string().nullable().default(null).describe('Роль. null: все'), days: z.number().int().min(1).max(365).describe('Сколько дней на чтение') })).default([]).describe('Обязательно прочитать. Кому и за сколько дней. Новичку статья достаётся сама'),
});
type Article = z.output<typeof article>;
const base = collection<Article>({
  tables: ['kb_articles', 'kb_musts'], key: 'articles', title: mark('Статьи базы знаний'), one: mark('Статья'), cap: 'knowledge', needs: ['knowledge', 'roles'], whole: ['must'], item: article,
  about: mark('Опубликованные статьи. Изменённый текст публикуется сразу, прошлая редакция остаётся в истории статьи.'),
  // Черновик, который ещё не выходил, в документ не попадает, а ключ за ним уже закреплён.
  objects: async (db) => (await db`select a.id, case when a.version is null then a.draft_title else a.title end as name, a.archived_at is not null or s.archived_at is not null as gone from kb_articles a join kb_sections s on s.id = a.section_id order by a.position, a.created_at`).map((a) => ({ id: a.id, name: a.name, archived: a.gone })),
  async read({ db, ref, names }) {
    const files = await fileNames(db);
    const musts = Map.groupBy(await db`select article_id, role_id, days from kb_musts where user_id is null order by role_id nulls first, days`, (m) => m.article_id as string);
    return new Map((await db`select id, title, section_id, text, review_months from kb_articles where archived_at is null and version is not null`).map((a): [string, Article] => [a.id, {
      name: a.title, section: ref('knowledge', a.section_id) ?? '', review: a.review_months, must: (musts.get(a.id) ?? []).map((m) => ({ role: ref('roles', m.role_id), days: m.days })),
      text: mapLinks(a.text, (l) => {
        const [other, file] = [articleOf(l.href), fileOf(l.href)];
        const to = other ? names.key('articles', other) : null;
        return to ? `[${l.label}](articles.${to})` : file && files.has(file) ? `${l.image ? '!' : ''}[${l.label}](${files.get(file)})` : null;
      }),
    }]));
  },
  async create(ctx, a) {
    const { id } = await ctx.call<{ id: string }>('POST', '/knowledge/articles', { sectionId: ctx.id(a.section), title: a.name });
    await settle(ctx, id, a, null);
    return id;
  },
  update: (ctx, id, a, key) => settle(ctx, id, a, ctx.before[key] ?? null),
  archive: (ctx, id) => ctx.call('DELETE', `/knowledge/articles/${id}`),
  restore: async (ctx, id) => void (await ctx.call('POST', `/knowledge/articles/${id}/restore`)),
  added: (a) => [...(a.must.length ? [tr('Её обязаны прочитать')] : [])],
});
async function settle(ctx: ApplyContext<Record<string, Article>>, id: string, a: Article, was: Article | null): Promise<void> {
  if (was?.section !== a.section || was.review !== a.review) await ctx.call('PATCH', `/knowledge/articles/${id}`, { sectionId: ctx.id(a.section), reviewMonths: a.review });
  if (same(was?.must ?? [], a.must)) return;
  // Кого назначили поимённо, в документе не видно: эти люди остаются как были.
  const { musts } = await ctx.call<KbReaders>('GET', `/knowledge/articles/${id}/readers`);
  await ctx.call('PUT', `/knowledge/articles/${id}/musts`, { musts: [...musts.filter((m) => m.userId), ...a.must.map((m) => ({ roleId: ctx.id(m.role), days: m.days }))] });
}
registerConfigPart<Record<string, Article>>({
  ...base,
  // Тексты вторым проходом: ссылка может вести на статью, которую этот же документ создаёт позже.
  async finish(ctx) {
    const files = await fileNames(ctx.tx);
    const owners = new Map((await ctx.tx<{ file_id: string; article_id: string; mime: string }[]>`select p.file_id, p.article_id, f.mime from page_files p join files f on f.id = p.file_id where p.article_id is not null`).map((f) => [f.file_id, f]));
    for (const key of ctx.changed) {
      const [was, a] = [ctx.before[key], ctx.after[key]];
      if (!a || (was && was.text === a.text && was.name === a.name)) continue;
      const id = ctx.id(`articles.${key}`);
      const own = new Map([...files].filter(([file]) => owners.get(file)?.article_id === id).map(([file, name]) => [name, file]));
      let lost = 0;
      const text = mapLinks(a.text, (l) => {
        const other = /^articles\.([a-z][a-z0-9_]*)$/.exec(l.href)?.[1];
        const found = other && ctx.names.byKey('articles', other);
        if (found) return `[${l.label}](${articleUrl(found.id)})`;
        if (!l.href.startsWith('files/')) return null;
        const file = own.get(l.href);
        if (!file) lost++;
        return file ? `${l.image ? '!' : ''}[${l.label}](${fileUrl(file, l.image ? owners.get(file)!.mime : '')})` : null;
      });
      if (lost) ctx.warn('note', tr('Статья «{name}»: картинки и файлы не переносятся, их нужно загрузить заново ({lost})', { name: a.name, lost }), `articles.${key}`);
      const { draft } = await ctx.call<KbArticle>('GET', `/knowledge/articles/${id}`);
      const { rev } = await ctx.call<{ rev: number }>('PUT', `/knowledge/articles/${id}/draft`, { title: a.name, text, rev: draft!.rev });
      const [{ live }] = await ctx.tx<{ live: boolean }[]>`select version is not null and title = draft_title and text = draft_text as live from kb_articles where id = ${id}`;
      if (!live) await ctx.call('POST', `/knowledge/articles/${id}/publish`, { rev });
    }
  },
});
