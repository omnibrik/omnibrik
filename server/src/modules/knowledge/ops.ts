// База знаний для ключей и ИИ-агента. Что закрыто ключу, решает access.ts: здесь только удобные имена и ссылки на статьи.
import { readFile, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { z } from 'zod';
import { mark, tr } from '@crm/shared/i18n';
import { articleOf, articleUrl, fileUrl, HIT, mdLabel, type KbArticle, type KbHit, type KbMust, type KbReaders, type KbTree, type KbVersion, type KbWaiting } from '@crm/shared/knowledge';
import { config } from '../../config.ts';
import { coverRoutes } from '../../core/coverage.ts';
import { bad, missing } from '../../core/errors.ts';
import { registerOperation, registerScope, type OperationContext } from '../../core/operations.ts';
import { choose, findUser, isUuid, ref, refSchema, time, whoIs } from '../api/names.ts';
import { filesDir } from '../bases/files.ts';
import { keepFile } from './articles.ts';
import { needPlace, unpack } from './folder.ts';
import { unzip, type Entry } from './zip.ts';

const READ = mark('Подтвердить, что объявление или статья прочитаны, может только сам человек.');
coverRoutes(
  [{ part: 'knowledge' }, 'POST /knowledge/sections', 'PATCH /knowledge/sections/:id', 'DELETE /knowledge/sections/:id', 'PUT /knowledge/sections/order'], [{ op: 'trash.restore' }, 'POST /knowledge/sections/:id/restore'],
  [{ op: 'knowledge.save' }, 'POST /knowledge/articles', 'PUT /knowledge/articles/:id/draft'], [{ op: 'knowledge.publish' }, 'POST /knowledge/articles/:id/publish'], [{ op: 'knowledge.return' }, 'POST /knowledge/articles/:id/return'], [{ op: 'knowledge.change' }, 'PATCH /knowledge/articles/:id', 'PUT /knowledge/sections/:id/articles'],
  [{ op: 'knowledge.remove' }, 'DELETE /knowledge/articles/:id'], [{ op: 'knowledge.restore' }, 'POST /knowledge/articles/:id/restore'], [{ op: 'knowledge.revert' }, 'POST /knowledge/articles/:id/versions/:versionId/restore'],
  [{ op: 'knowledge.require' }, 'PUT /knowledge/articles/:id/musts'], [{ op: 'knowledge.checked' }, 'POST /knowledge/articles/:id/checked'], [{ op: 'knowledge.file' }, 'POST /knowledge/articles/:id/files'], [{ op: 'knowledge.folder' }, 'POST /knowledge/folder'],
  [{ human: READ }, 'POST /knowledge/articles/:id/read'],
);

registerScope({
  id: 'knowledge', name: mark('База знаний'), about: mark('Искать, читать и писать статьи. Разрешение можно дать на отдельные разделы вместе со всем, что внутри'), caps: { read: ['knowledge'], write: ['knowledge'] }, levels: ['none', 'read', 'write'],
  objects: async (db) => db<{ id: string; name: string }[]>`select id, name from kb_sections where archived_at is null order by lower(name)`,
});
const url = (id: string) => config.publicUrl + articleUrl(id);
const link = z.string().describe('Адрес статьи в CRM: приводите его в ответе');
const tree = (ctx: OperationContext) => ctx.call<KbTree>('GET', '/knowledge');
const path = (t: KbTree, id: string): string => { const s = t.sections.find((x) => x.id === id); return s ? [s.parentId && path(t, s.parentId), s.name].filter(Boolean).join(' / ') : ''; };

const findSection = (t: KbTree, wanted: string) => choose(t.sections.map((s) => ({ id: s.id, name: s.name })), wanted, tr('Раздела «{name}» нет, или он вам не открыт', { name: wanted }));
/** Статья по id, адресу или названию. */
async function findArticle(ctx: OperationContext, wanted: string): Promise<string> {
  const id = isUuid(wanted.trim()) ? wanted.trim() : articleOf(wanted.trim().replace(config.publicUrl, ''));
  if (id) return id;
  return choose((await tree(ctx)).articles.map((a) => ({ id: a.id, name: a.title })), wanted, tr('Статьи «{name}» нет, или она вам не открыта', { name: wanted })).id;
}

registerOperation({
  id: 'knowledge.search', title: mark('Найти в базе знаний'), about: mark('Правила и инструкции компании. Вызывайте, когда спрашивают, как в компании принято что-то делать. Слова подходят в любой форме, русские и английские. Чтобы ответить точно, прочитайте найденное через knowledge.read и дайте ссылку на статью.'), scope: 'knowledge', kind: 'read',
  input: z.object({ query: z.string().trim().min(1).max(300).describe('Что искать'), limit: z.number().int().min(1).max(20).default(8).describe('Сколько статей') }), example: { query: 'оформить отпуск' },
  output: z.object({ items: z.array(z.object({ id: z.string().describe('id статьи'), title: z.string().describe('Название'), section: z.string().describe('Раздел'), place: z.string().describe('Найденное место'), url: link })).describe('Статьи, сначала самые подходящие') }),
  run: async (q, ctx) => ({
    items: (await ctx.call<KbHit[]>('GET', `/knowledge/search?limit=${q.limit}&q=${encodeURIComponent(q.query)}`)).map((h) => ({ id: h.id, title: h.title, section: h.section, place: h.place.replaceAll(HIT[0], '').replaceAll(HIT[1], ''), url: url(h.id) })),
  }),
});
registerOperation({
  id: 'knowledge.read', title: mark('Прочитать статью'), about: mark('Полный текст статьи. В ответе человеку дайте ссылку url.'), scope: 'knowledge', kind: 'read', input: z.object({ article: z.string().min(1).max(300).describe('id, название или адрес статьи') }), example: { article: 'Отпуск' },
  output: z.object({ id: z.string().describe('id статьи'), title: z.string().describe('Название'), section: z.string().describe('Раздел'), text: z.string().describe('Текст, разметка Markdown'), publishedAt: time.nullable().describe('Когда опубликована'), url: link }),
  run: async (q, ctx) => {
    const a = await ctx.call<KbArticle>('GET', `/knowledge/articles/${await findArticle(ctx, q.article)}`);
    return { id: a.id, title: a.title, section: path(await tree(ctx), a.sectionId), text: a.version === null ? (a.draft?.text ?? '') : a.text, publishedAt: a.publishedAt, url: url(a.id) };
  },
});
registerOperation({
  id: 'knowledge.list', title: mark('Содержание базы знаний'), about: mark('Все открытые разделы и статьи.'), scope: 'knowledge', kind: 'read', input: z.object({}), example: {},
  output: z.object({ sections: z.array(z.object({ id: z.string().describe('id раздела'), name: z.string().describe('Раздел вместе с разделами над ним'), write: z.boolean().describe('Можно ли в нём писать'), articles: z.array(z.object({ id: z.string().describe('id статьи'), title: z.string().describe('Название'), draft: z.boolean().describe('Ещё не опубликована') })).describe('Статьи') })).describe('Разделы'),
    waiting: z.array(z.object({ id: z.string().describe('id статьи'), title: z.string().describe('Название'), at: time.describe('Когда попросили') })).describe('Статьи, которые ждут вашей проверки: опубликовать knowledge.publish, вернуть knowledge.return') }),
  run: async (_q, ctx) => { const t = await tree(ctx); const waiting = await ctx.call<KbWaiting[]>('GET', '/knowledge/waiting'); return { waiting: waiting.map((a) => ({ id: a.articleId, title: a.title, at: a.at })), sections: t.sections.map((s) => ({ id: s.id, name: path(t, s.id), write: s.write, articles: t.articles.filter((a) => a.sectionId === s.id).map(({ id, title, draft }) => ({ id, title, draft })) })) }; },
});
registerOperation({
  id: 'knowledge.save', title: mark('Написать статью'), about: mark('Создаёт статью или меняет текст прежней. Без publish остаётся черновиком, который проверит и опубликует человек. Прошлые редакции сохраняются.'), scope: 'knowledge', kind: 'write',
  input: z.object({ article: z.string().max(300).optional().describe('Какую изменить: id, название или адрес. Без этого создаётся новая'), section: z.string().max(300).optional().describe('Раздел новой статьи: название или id'), title: z.string().trim().min(1).max(200).optional().describe('Название. У прежней статьи можно не указывать'), text: z.string().max(200_000).describe('Весь текст целиком. Разметка Markdown: заголовки, списки, таблицы, «- [ ] пункт» для списка проверки'), publish: z.boolean().default(false).describe('Сразу показать читателям') }),
  example: { section: 'Правила', title: 'Как оформить отпуск', text: '1. Выберите даты\n2. Назначьте заместителя' }, output: z.object({ id: z.string().describe('id статьи'), published: z.boolean().describe('Видят ли её читатели'), url: link }), trace: (out) => ({ article: out.id }),
  run: async (q, ctx) => {
    let id = q.article ? await findArticle(ctx, q.article) : null;
    let rev = 1;
    if (id) {
      const { draft } = await ctx.call<KbArticle>('GET', `/knowledge/articles/${id}`);
      ({ rev } = await ctx.call<{ rev: number }>('PUT', `/knowledge/articles/${id}/draft`, { title: q.title ?? draft?.title, text: q.text, rev: draft?.rev ?? 0 }));
    } else {
      if (!q.title || !q.section) throw bad(tr('Для новой статьи нужны title и section'));
      const t = await tree(ctx);
      const section = findSection(t, q.section);
      ({ id } = await ctx.call<{ id: string }>('POST', '/knowledge/articles', { sectionId: section.id, title: q.title, text: q.text }));
    }
    const asked = q.publish && (await ctx.call<{ asked: boolean }>('POST', `/knowledge/articles/${id}/publish`, { rev })).asked;
    return { id: id!, published: q.publish && !asked, url: url(id!) };
  },
});

// ——— Порядок в статьях ———

const article = z.string().min(1).max(300).describe('Статья: id, название или адрес');
const done = z.object({ id: z.string().describe('id статьи'), url: link });
registerOperation({
  id: 'knowledge.publish', title: mark('Опубликовать статью'), about: mark('Показывает читателям текст из черновика. again просит прочитать снова тех, для кого статья обязательна.'), scope: 'knowledge', kind: 'write', words: mark('выложить черновик статьи обновить инструкцию publish article'),
  input: z.object({ article, again: z.boolean().default(false).describe('Попросить прочитать снова всех, кто обязан') }), example: { article: 'Отпуск' }, output: done.extend({ published: z.boolean().describe('false: статью отправили на проверку, её опубликует тот, кто управляет базой знаний. Так решила компания') }), trace: (out) => ({ article: out.id }), back: (out) => tr('Прошлый текст вернёт write knowledge.revert с article: "{id}"', { id: out.id }),
  run: async (q, ctx) => {
    const id = await findArticle(ctx, q.article);
    const { draft } = await ctx.call<KbArticle>('GET', `/knowledge/articles/${id}`);
    // Без черновика статья открыта только для чтения, и маршрут скажет об этом сам.
    const { asked } = await ctx.call<{ asked: boolean }>('POST', `/knowledge/articles/${id}/publish`, { rev: draft?.rev ?? 0, again: q.again });
    return { id, url: url(id), published: !asked };
  },
});
registerOperation({
  id: 'knowledge.return', title: mark('Вернуть статью автору'), about: mark('Статья ждала проверки, а публиковать её рано: автор получит ваш комментарий. Что ждёт проверки, видно в waiting у knowledge.list. Публикует проверенное knowledge.publish.'), scope: 'knowledge', kind: 'write', words: mark('проверка статьи отклонить доработать не публиковать review reject article'),
  input: z.object({ article, comment: z.string().trim().min(1).max(1000).describe('Что поправить') }), example: { article: 'Отпуск', comment: 'Добавьте, кто согласует' }, output: done, trace: (out) => ({ article: out.id }),
  run: async (q, ctx) => {
    const id = await findArticle(ctx, q.article);
    await ctx.call('POST', `/knowledge/articles/${id}/return`, { comment: q.comment });
    return { id, url: url(id) };
  },
});
registerOperation({
  id: 'knowledge.versions', title: mark('Редакции статьи'), about: mark('Кто и когда менял статью, свежие сверху. С version: текст этой редакции.'), scope: 'knowledge', kind: 'read', words: mark('история статьи прошлый текст кто менял инструкцию article history'),
  input: z.object({ article, version: z.guid().optional().describe('id редакции, если нужен её текст') }), example: { article: 'Отпуск' },
  output: z.object({ items: z.array(z.object({ id: z.string().describe('id редакции'), no: z.number().nullable().describe('Номер публикации. null: черновик, поверх которого записали другой'), title: z.string().describe('Название'), by: refSchema.nullable().describe('Кто'), at: time.describe('Когда') })).describe('Редакции'), text: z.string().nullable().describe('Текст редакции version') }),
  run: async (q, ctx) => {
    const id = await findArticle(ctx, q.article);
    const list = await ctx.call<KbVersion[]>('GET', `/knowledge/articles/${id}/versions`);
    const names = await whoIs(ctx, list.map((v) => v.authorId));
    return { items: list.map((v) => ({ id: v.id, no: v.no, title: v.title, by: ref(names, v.authorId), at: v.at })), text: q.version ? (await ctx.call<{ text: string }>('GET', `/knowledge/articles/${id}/versions/${q.version}`)).text : null };
  },
});
registerOperation({
  id: 'knowledge.revert', title: mark('Вернуть прошлую редакцию статьи'), about: mark('Кладёт старый текст в черновик, нынешний остаётся в истории. Читатели увидят его после публикации: publish: true или knowledge.publish.'), scope: 'knowledge', kind: 'write', words: mark('откатить статью старый текст инструкции отменить правку revert article'),
  input: z.object({ article, version: z.guid().describe('id редакции из knowledge.versions'), publish: z.boolean().default(false).describe('Сразу показать читателям') }), example: { article: 'Отпуск', version: '0199f1c0-0000-7000-8000-000000000000' }, output: done.extend({ published: z.boolean().describe('Видят ли этот текст читатели') }), trace: (out, q) => ({ article: out.id, version: q.version }),
  run: async (q, ctx) => {
    const id = await findArticle(ctx, q.article);
    const { rev } = await ctx.call<{ rev: number }>('POST', `/knowledge/articles/${id}/versions/${q.version}/restore`);
    const asked = q.publish && (await ctx.call<{ asked: boolean }>('POST', `/knowledge/articles/${id}/publish`, { rev })).asked;
    return { id, url: url(id), published: q.publish && !asked };
  },
});
registerOperation({
  id: 'knowledge.change', title: mark('Перенести статью, назначить ответственного и срок проверки'), about: mark('Раздел, место в нём, кто отвечает за статью и как часто её проверять. Меняет только присланное. Текст меняет knowledge.save.'), scope: 'knowledge', kind: 'write',
  words: mark('переместить статью в другой раздел порядок статей ответственный владелец проверять раз в месяц review owner move article'),
  input: z.object({
    article, section: z.string().max(300).optional().describe('Новый раздел: название или id'), after: z.string().max(300).nullable().optional().describe('Поставить после этой статьи: название или id. null: первой в разделе'),
    owner: z.string().max(200).nullable().optional().describe('Кто отвечает: имя, логин или id. null: никто'), review: z.number().int().min(1).max(36).nullable().optional().describe('Проверять раз в столько месяцев. null: не напоминать'),
  }),
  example: { article: 'Отпуск', owner: 'Анна', review: 6 }, trace: (out, q) => ({ article: out.id, changed: Object.keys(q).filter((k) => k !== 'article') }),
  output: done.extend({ before: z.object({ section: z.string().describe('Раздел'), owner: z.string().nullable().describe('Кто отвечал'), review: z.number().nullable().describe('Раз в сколько месяцев проверяли') }).describe('Как было') }), back: () => tr('Вернуть как было: write knowledge.change с полями из before'),
  run: async (q, ctx) => {
    const id = await findArticle(ctx, q.article);
    const [a, t] = [await ctx.call<KbArticle>('GET', `/knowledge/articles/${id}`), await tree(ctx)];
    const sectionId = q.section === undefined ? a.sectionId : findSection(t, q.section).id;
    const body = { ...(sectionId === a.sectionId ? {} : { sectionId }), ...(q.owner === undefined ? {} : { ownerId: q.owner && (await findUser(ctx, q.owner)).id }), ...(q.review === undefined ? {} : { reviewMonths: q.review }) };
    if (!Object.keys(body).length && q.after === undefined) throw bad(tr('Не сказано, что менять'));
    if (Object.keys(body).length) await ctx.call('PATCH', `/knowledge/articles/${id}`, body);
    if (q.after !== undefined) {
      const near = t.articles.filter((x) => x.sectionId === sectionId && x.id !== id).map((x) => ({ id: x.id, name: x.title }));
      const at = q.after === null ? 0 : near.indexOf(choose(near, q.after, tr('Статьи «{name}» в этом разделе нет', { name: q.after }))) + 1;
      await ctx.call('PUT', `/knowledge/sections/${sectionId}/articles`, { ids: near.map((x) => x.id).toSpliced(at, 0, id) });
    }
    return { id, url: url(id), before: { section: path(t, a.sectionId), owner: a.ownerId && ((await whoIs(ctx, [a.ownerId])).get(a.ownerId) ?? null), review: a.reviewMonths } };
  },
});
registerOperation({
  id: 'knowledge.checked', title: mark('Отметить статью проверенной'), about: mark('Всё верно, менять нечего: следующая проверка через тот же срок. Срок задаёт knowledge.change, поле review.'), scope: 'knowledge', kind: 'write', words: mark('проверено статья актуальна инструкция не устарела reviewed up to date'), input: z.object({ article }), example: { article: 'Отпуск' },
  output: done.extend({ next: z.string().describe('Когда проверить снова') }), trace: (out) => ({ article: out.id }),
  run: async (q, ctx) => {
    const id = await findArticle(ctx, q.article);
    if (!(await ctx.call<KbArticle>('GET', `/knowledge/articles/${id}`)).reviewMonths) throw bad(tr('У статьи нет срока проверки. Задайте его: write knowledge.change, поле review'));
    await ctx.call('POST', `/knowledge/articles/${id}/checked`);
    return { id, url: url(id), next: (await ctx.call<KbArticle>('GET', `/knowledge/articles/${id}`)).reviewOn ?? '' };
  },
});
registerOperation({
  id: 'knowledge.remove', title: mark('Убрать статью в архив'), about: mark('Статья пропадает у читателей и из поиска. Текст, редакции и файлы сохраняются, её можно вернуть.'), scope: 'knowledge', kind: 'write', words: mark('удалить статью инструкцию устарела спрятать archive delete article'), input: z.object({ article }), example: { article: 'Отпуск' },
  output: z.object({ id: z.string().describe('id статьи') }), trace: (out) => ({ article: out.id }), back: (out) => tr('Вернуть: write knowledge.restore с article: "{id}"', { id: out.id }),
  run: async (q, ctx) => {
    const id = await findArticle(ctx, q.article);
    await ctx.call('DELETE', `/knowledge/articles/${id}`);
    return { id };
  },
});
registerOperation({
  id: 'knowledge.restore', title: mark('Вернуть статью из архива'), about: mark('Статья снова видна в своём разделе. Раздел возвращает trash.restore.'), scope: 'knowledge', kind: 'write', words: mark('восстановить удалённую статью инструкцию restore article'), input: z.object({ article }), example: { article: 'Отпуск' }, output: done, trace: (out) => ({ article: out.id }),
  run: async (q, ctx) => {
    const wanted = q.article.trim();
    const writes = (await tree(ctx)).sections.filter((s) => s.write).map((s) => s.id);
    const gone = await ctx.sql<{ id: string; name: string }[]>`select id, draft_title as name from kb_articles where archived_at is not null and section_id = any(${writes}::uuid[]) order by archived_at desc limit 500`;
    const { id } = choose(gone, articleOf(wanted.replace(config.publicUrl, '')) ?? wanted, tr('Статьи «{name}» в архиве нет', { name: q.article }));
    await ctx.call('POST', `/knowledge/articles/${id}/restore`);
    return { id, url: url(id) };
  },
});

// ——— Обязательно прочитать ———

const rule = z.strictObject({ role: z.string().max(200).nullable().default(null).describe('Роль: название или id'), person: z.string().max(200).nullable().default(null).describe('Или один сотрудник: имя, логин или id. Оба пустые: все'), days: z.number().int().min(1).max(365).default(7).describe('Сколько дней дать') });
const rules = z.array(z.object({ role: z.string().nullable().describe('Роль'), person: z.string().nullable().describe('Сотрудник. Оба пустые: все'), days: z.number().describe('Сколько дней') }));
async function rulesOf(ctx: OperationContext, list: KbMust[]): Promise<z.infer<typeof rules>> {
  const names = await whoIs(ctx, list.flatMap((m) => [m.roleId, m.userId]));
  return list.map((m) => ({ role: ref(names, m.roleId)?.name ?? null, person: ref(names, m.userId)?.name ?? null, days: m.days }));
}
registerOperation({
  id: 'knowledge.require', title: mark('Сделать статью обязательной'), about: mark('Кому и за сколько дней прочитать статью: роли, человеку или всем. Люди получат уведомление, а новичку статья достанется сама. Кто прочитал, показывает knowledge.readers.'), scope: 'knowledge', kind: 'write',
  words: mark('обязательно прочитать ознакомить продавцов менеджеров сотрудников под подпись инструктаж необязательная must read mandatory'),
  input: z.object({ article, who: z.array(rule).max(100).describe('Кому'), act: z.enum(['add', 'remove', 'set']).default('add').describe('add добавить к прежним, remove снять с названных, set заменить весь список; пустой список с set: никому') }), example: { article: 'Отпуск', who: [{ role: 'Менеджер', days: 7 }] },
  output: done.extend({ who: rules.describe('Кому статья обязательна теперь'), before: rules.describe('Кому была') }), trace: (out, q) => ({ article: out.id, act: q.act, rules: out.who.length }),
  back: (out) => tr('Вернуть как было: write knowledge.require с input {input}', { input: JSON.stringify({ article: out.id, act: 'set', who: out.before }) }),
  run: async (q, ctx) => {
    if (!q.who.length && q.act !== 'set') throw bad(tr('Укажите в who, кому'));
    const id = await findArticle(ctx, q.article);
    const roles = await ctx.sql<{ id: string; name: string }[]>`select id, name from roles order by position`;
    const given: KbMust[] = [];
    for (const w of q.who) {
      if (w.role && w.person) throw bad(tr('В одной строке who укажите что-то одно: роль или сотрудника'));
      given.push({ roleId: w.role && choose(roles, w.role, tr('Роли «{name}» нет', { name: w.role })).id, userId: w.person && (await findUser(ctx, w.person)).id, days: w.days });
    }
    const same = (a: KbMust, b: KbMust) => a.roleId === b.roleId && a.userId === b.userId;
    const { musts: was } = await ctx.call<KbReaders>('GET', `/knowledge/articles/${id}/readers`);
    const rest = q.act === 'set' ? [] : was.filter((m) => !given.some((g) => same(g, m)));
    if (q.act === 'remove' && rest.length === was.length) throw bad(tr('Названным эта статья и так не обязательна'));
    const next = q.act === 'remove' ? rest : [...rest, ...given];
    await ctx.call('PUT', `/knowledge/articles/${id}/musts`, { musts: next });
    return { id, url: url(id), who: await rulesOf(ctx, next), before: await rulesOf(ctx, was) };
  },
});
registerOperation({
  id: 'knowledge.readers', title: mark('Кто прочитал статью'), about: mark('Кому статья обязательна, кто прочитал, а кто ещё нет или опаздывает.'), scope: 'knowledge', kind: 'read', words: mark('ознакомились прочитали инструкцию не прочитал опаздывает read confirmations'), input: z.object({ article }), example: { article: 'Отпуск' },
  output: z.object({
    who: rules.describe('Кому обязательна'),
    people: z.array(refSchema.extend({ state: z.enum(['read', 'waiting', 'late', 'closed']).describe('read прочитал, waiting срок ещё есть, late опаздывает, closed раздел ему не открыт'), due: z.string().nullable().describe('До какого дня'), readAt: time.nullable().describe('Когда прочитал') })).describe('Сотрудники'),
  }),
  run: async (q, ctx) => {
    const r = await ctx.call<KbReaders>('GET', `/knowledge/articles/${await findArticle(ctx, q.article)}/readers`);
    const names = await whoIs(ctx, r.people.map((p) => p.userId));
    return { who: await rulesOf(ctx, r.musts), people: r.people.map((p) => ({ id: p.userId, name: names.get(p.userId) ?? '', state: p.state, due: p.dueOn, readAt: p.readAt })) };
  },
});

// ——— Файлы и папки ———

const upload = z.guid().describe('id файла, который загрузил этот же ключ: files.add');
/** Только что загруженный этим же подключением и ещё никуда не прикреплённый. */
async function uploaded(ctx: OperationContext, id: string): Promise<{ name: string; mime: string; path: string }> {
  const [f] = await ctx.sql<{ name: string; mime: string; path: string }[]>`select name, mime, path from files where id = ${id} and created_by = ${ctx.user.id} and used_at is null`;
  if (!f) throw missing(tr('Такого файла нет, или он уже к чему-то прикреплён. Загрузите его заново: write files.add'));
  return f;
}
registerOperation({
  id: 'knowledge.file', title: mark('Прикрепить файл к статье'), about: mark('Картинка, видео или документ для статьи. В ответе готовая ссылка: вставьте её в текст через knowledge.save.'), scope: 'knowledge', kind: 'write', words: mark('картинка скриншот видео вложение в статью инструкцию attach image article'),
  input: z.object({ article, file: upload }), example: { article: 'Отпуск', file: '0199f1c0-0000-7000-8000-000000000000' }, output: done.extend({ insert: z.string().describe('Что вставить в текст статьи') }), trace: (out, q) => ({ article: out.id, file: q.file }),
  run: async (q, ctx) => {
    const id = await findArticle(ctx, q.article);
    if (!(await ctx.call<KbArticle>('GET', `/knowledge/articles/${id}`)).write) throw bad(tr('Менять статьи этого раздела вам не разрешено'));
    const f = await uploaded(ctx, q.file);
    await keepFile(ctx.sql, q.file, id);
    return { id, url: url(id), insert: `${/^(image|video)\//.test(f.mime) ? '!' : ''}[${mdLabel(f.name)}](${fileUrl(q.file, f.mime)})` };
  },
});
registerOperation({
  id: 'knowledge.folder', title: mark('Загрузить папку статей'), about: mark('Много статей за раз: архив zip с файлами .md или список pages. Папка становится разделом, файл статьёй, картинки из архива встают на свои места. Статья с тем же названием в том же разделе обновляется.'), scope: 'knowledge', kind: 'write',
  words: mark('импорт базы знаний перенести инструкции из Notion Confluence markdown архив zip import wiki'),
  input: z.object({
    file: upload.optional().describe('Архив zip: id файла из files.add. Нужно одно из двух: file или pages'), pages: z.array(z.strictObject({ path: z.string().min(1).max(1000).describe('Папка и имя: «Правила/Отпуск.md»'), text: z.string().max(200_000).describe('Текст, разметка Markdown') })).max(200).optional().describe('Или сами статьи'),
    section: z.string().max(300).optional().describe('Раздел, внутрь которого положить: название или id. Без него папки становятся разделами наверху'), publish: z.boolean().default(false).describe('Сразу показать читателям. Без этого статьи остаются черновиками'),
  }),
  example: { pages: [{ path: 'Правила/Отпуск.md', text: '# Как оформить отпуск\n\n1. Выберите даты' }], publish: true },
  output: z.object({ created: z.number().describe('Новых статей'), updated: z.number().describe('Обновлено'), same: z.number().describe('Не изменилось'), sections: z.number().describe('Новых разделов'), files: z.number().describe('Файлов'), lost: z.array(z.string()).describe('Ссылки, для которых в папке ничего не нашлось') }),
  trace: (out) => ({ created: out.created, updated: out.updated, sections: out.sections }),
  run: async (q, ctx) => {
    if (!q.file === !q.pages) throw bad(tr('Укажите что-то одно: file или pages'));
    const section = q.section ? findSection(await tree(ctx), q.section).id : null;
    await needPlace(ctx.sql, ctx.user, section);
    const list: Entry[] = q.pages ? q.pages.map((p) => ({ path: /\.(md|markdown)$/i.test(p.path) ? p.path : `${p.path}.md`, body: Buffer.from(p.text, 'utf8') }))
      : unzip(await readFile(resolve(filesDir(), (await uploaded(ctx, q.file!)).path)));
    const saved: string[] = [];
    ctx.undo(async () => { for (const p of saved) await rm(resolve(filesDir(), p), { force: true }); });
    return unpack(ctx.sql, ctx.user, list, section, q.publish, saved);
  },
});
