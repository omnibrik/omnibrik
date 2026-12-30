// Что из жизни компании открыто ключам и ИИ-агенту: объявления и общие чаты. Личных сообщений здесь нет и быть не может: их закрывает сам чат.
import { z } from 'zod';
import type { ChatCard, ChatDetail, DeletedChat, NewsItem, NewsPage, NewsReaders, NewsScope } from '@crm/shared/company';
import type { Directory } from '@crm/shared/directory';
import { later, mark, tr } from '@crm/shared/i18n';
import type { Talk } from '@crm/shared/talk';
import { config } from '../../config.ts';
import { coverRoutes } from '../../core/coverage.ts';
import { bad } from '../../core/errors.ts';
import { registerOperation, registerScope, type OperationContext } from '../../core/operations.ts';
import { choose, findTeam, findUser, isUuid, ref, refSchema, time, whoIs } from '../api/names.ts';
import { when } from './news.ts';

const DIRECT = mark('Личную переписку ведёт сам человек: агент её не видит и в неё не пишет.');
const CARD = mark('Показывать ли коллегам свой телефон и день рождения, каждый решает сам.');
const READ = mark('Подтвердить, что объявление или статья прочитаны, может только сам человек.');
const SCREEN = mark('Личная отметка на экране: прочитано, отклик, подписка на обсуждение');
coverRoutes(
  [{ part: 'company' }, 'PUT /settings/company'], [{ human: CARD }, 'PUT /company/me'],
  [{ op: 'news.create' }, 'POST /news'], [{ op: 'news.change' }, 'PATCH /news/:id'], [{ op: 'news.return' }, 'POST /news/:id/return'], [{ op: 'news.remove' }, 'DELETE /news/:id'], [{ op: 'news.restore' }, 'POST /news/:id/restore'], [{ op: 'files.add' }, 'POST /news/files'],
  [{ op: 'news.comment' }, 'POST /talk/news/:id'], [{ human: READ }, 'POST /news/:id/read'],
  [{ op: 'chats.create' }, 'POST /chats'], [{ op: 'chats.change' }, 'PATCH /chats/:id', 'POST /chats/:id/members', 'DELETE /chats/:id/members/:userId'], [{ op: 'chats.send' }, 'POST /talk/chats/:id'], [{ human: DIRECT }, 'POST /chats/direct'],
  [{ op: 'chats.delete' }, 'DELETE /chats/:id'], [{ op: 'chats.restore' }, 'POST /chats/:id/restore'],
  [{ none: SCREEN }, 'PUT /news/:id/reactions', 'POST /talk/news/:id/seen', 'PUT /talk/news/:id/follow', 'POST /talk/chats/:id/seen', 'PUT /talk/chats/:id/follow'],
);

registerScope({ id: 'news', name: mark('Объявления'), about: mark('Объявления компании: читать, публиковать, менять и видеть, кто прочитал'), caps: { read: ['news'], write: ['news'] }, levels: ['none', 'read', 'write'] });
registerScope({ id: 'chats', name: mark('Чаты команд и групп'), about: mark('Читать, писать и собирать группы. Только чаты, где участвует тот, от чьего имени работает ключ. Личные сообщения не открываются никогда'), levels: ['none', 'read', 'write', 'remove'] });

const newsUrl = (id: string) => `${config.publicUrl}/company/news/${id}`;
const wantedRoles = z.array(z.string().max(200)).max(50);
/** Роли и команды по названиям. Обе пустые: объявление всем. */
async function audienceOf(ctx: OperationContext, roles: string[], teams: string[]): Promise<{ everyone: boolean; roles: string[]; teams: string[] }> {
  const d = await ctx.call<Directory>('GET', '/directory');
  const find = (list: { id: string; name: string }[], wanted: string[], none: string) => wanted.map((w) => choose(list, w, tr(none, { name: w })).id);
  return { everyone: !roles.length && !teams.length, roles: find(d.roles, roles, mark('Роли «{name}» нет')), teams: find(d.teams, teams, mark('Команды «{name}» нет')) };
}
const newsText = z.string().max(50_000);
const TEXT = mark('Текст. Разметка Markdown. Картинка: загрузите её операцией files.add и вставьте ![подпись](/api/files/id файла)');
const news = z.string().min(1).max(300).describe('Объявление: заголовок, id или адрес');
/** Вышедшее, запланированное или черновик. */
async function findNews(ctx: OperationContext, wanted: string): Promise<NewsItem> {
  const id = wanted.trim().split('/').at(-1)!;
  if (isUuid(id)) return ctx.call<NewsItem>('GET', `/news/${id}`);
  const lists = [await ctx.call<NewsPage>('GET', '/news?limit=50'), await ctx.call<NewsPage>('GET', '/news?tab=own')];
  const all = [...new Map(lists.flatMap((l) => l.items).map((n) => [n.id, { ...n, name: n.title }])).values()];
  return choose(all, wanted, tr('Объявления «{name}» нет, или оно не для вас', { name: wanted }));
}
const audience = { everyone: z.boolean().describe('Всем'), roles: z.array(refSchema).describe('Ролям'), teams: z.array(refSchema).describe('Командам вместе с вложенными') };
registerOperation({
  id: 'news.list', title: mark('Объявления'), about: mark('Свежие объявления, сначала закреплённые. Видны адресованные тому, от чьего имени работает ключ. С drafts: черновики и те, что ещё не вышли.'), scope: 'news', kind: 'read',
  input: z.object({ limit: z.number().int().min(1).max(50).default(20).describe('Сколько'), drafts: z.boolean().default(false).describe('true: вместо вышедших показать черновики и запланированные') }), example: { limit: 5 },
  output: z.object({ items: z.array(z.object({ id: z.string().describe('id объявления'), title: z.string().describe('Заголовок'), text: z.string().describe('Текст, разметка Markdown'), author: refSchema.nullable().describe('Кто написал'), audience: z.object(audience).describe('Кому'), important: z.boolean().describe('Нужно подтвердить, что прочитал'), pinned: z.boolean().describe('Закреплено наверху'), state: z.enum(['draft', 'planned', 'published']).describe('draft черновик, planned выйдет в publishAt, published вышло'), publishAt: time.nullable().describe('Когда выйдет'), publishedAt: time.nullable().describe('Когда вышло'), url: z.string().describe('Адрес в CRM') })).describe('Объявления') }),
  run: async (q, ctx) => {
    const { items } = await ctx.call<NewsPage>('GET', `/news?limit=${q.limit}${q.drafts ? '&tab=own' : ''}`);
    const names = await whoIs(ctx, items.flatMap((n) => [n.authorId, ...n.audience.roles, ...n.audience.teams]));
    const list = (ids: string[]) => ids.flatMap((id) => ref(names, id) ?? []);
    return { items: items.map((n) => ({ id: n.id, title: n.title, text: n.text, author: ref(names, n.authorId), audience: { everyone: n.audience.everyone, roles: list(n.audience.roles), teams: list(n.audience.teams) }, important: n.must, pinned: n.pinned, state: n.state, publishAt: n.publishAt, publishedAt: n.publishedAt, url: newsUrl(n.id) })) };
  },
});
registerOperation({
  id: 'news.create', title: mark('Написать объявление'), about: mark('Объявление всем, ролям или командам. Без when выходит сразу и приходит людям уведомлением; draft: true оставит черновик, который опубликует человек.'), scope: 'news', kind: 'write', effect: 'outside',
  input: z.object({
    title: z.string().trim().min(1).max(200).describe('Заголовок'), text: newsText.default('').describe(TEXT), roles: wantedRoles.default([]).describe('Каким ролям: названия или id'), teams: wantedRoles.default([]).describe('Каким командам: названия или id. Без roles и teams объявление получат все'),
    important: z.boolean().default(false).describe('Попросить каждого подтвердить, что прочитал'), pinned: z.boolean().default(false).describe('Закрепить наверху'), when: z.iso.datetime({ offset: true }).optional().describe('Когда выйдет, ISO 8601 с часовым поясом. По умолчанию сразу'), draft: z.boolean().default(false).describe('Не публиковать'),
  }),
  example: { title: 'Офис закрыт 1 января', text: 'Работаем с 2 января.' }, output: z.object({ id: z.string().describe('id объявления'), url: z.string().describe('Адрес в CRM'), asked: z.boolean().describe('true: объявление ещё не вышло, его опубликует тот, кто ведёт объявления. Так решила компания') }), trace: (out) => ({ news: out.id }), back: (out) => tr('Убрать: run news.remove с news: "{id}"', { id: out.id }),
  run: async (q, ctx) => {
    if (q.draft && q.when) throw bad(tr('Укажите что-то одно: черновик или время выхода'));
    const { id, asked } = await ctx.call<{ id: string; asked: boolean }>('POST', '/news', { title: q.title, text: q.text, audience: await audienceOf(ctx, q.roles, q.teams), must: q.important, pinned: q.pinned, when: q.draft ? 'draft' : (q.when ?? 'now') });
    return { id, url: newsUrl(id), asked };
  },
});
const shown = z.object({
  title: z.string().optional().describe('Заголовок'), text: z.string().optional().describe('Текст'), roles: z.array(z.string()).optional().describe('Роли'), teams: z.array(z.string()).optional().describe('Команды'), important: z.boolean().optional().describe('Нужно подтвердить'),
  pinned: z.boolean().optional().describe('Закреплено'), comments: z.boolean().optional().describe('Можно комментировать'), reactions: z.boolean().optional().describe('Можно откликаться'), when: z.string().optional().describe('Когда выйдет. draft: черновик'),
}).describe('Как было, только то, что изменилось');
registerOperation({
  id: 'news.change', title: mark('Изменить объявление'), about: mark('Текст, кому, закрепить или открепить, назначить время выхода, выпустить черновик. Меняет только присланное. Уже вышедшее меняется без нового уведомления, если не указать again.'), scope: 'news', kind: 'write',
  words: mark('закрепить открепить запланировать опубликовать черновик поправить объявление новость pin schedule publish edit announcement'),
  input: z.object({
    news, title: z.string().trim().min(1).max(200).optional().describe('Новый заголовок'), text: newsText.optional().describe(later(() => tr('{about}. Заменяет весь прежний текст', { about: tr(TEXT) }))),
    roles: wantedRoles.optional().describe('Каким ролям: названия или id. Вместе с teams заменяет прежний список'), teams: wantedRoles.optional().describe('Каким командам: названия или id. roles: [] и teams: [] значит всем'),
    important: z.boolean().optional().describe('Попросить каждого подтвердить, что прочитал'), pinned: z.boolean().optional().describe('Закрепить наверху'), comments: z.boolean().optional().describe('Разрешить комментарии'), reactions: z.boolean().optional().describe('Разрешить отклики'),
    when: when.optional().describe('Для ещё не вышедшего: now выпустить сейчас, draft оставить черновиком, или время выхода по ISO 8601 с часовым поясом'),
    again: z.boolean().default(false).describe('Для вышедшего: сообщить всем ещё раз и собрать подтверждения заново'),
  }),
  example: { news: 'Офис закрыт 1 января', pinned: true }, output: z.object({ id: z.string().describe('id объявления'), url: z.string().describe('Адрес в CRM'), before: shown }), trace: (out, q) => ({ news: out.id, changed: Object.keys(q).filter((k) => k !== 'news') }),
  back: () => tr('Вернуть как было: write news.change с полями из before'),
  run: async (q, ctx) => {
    const n = await findNews(ctx, q.news);
    if (n.state === 'published' && q.when) throw bad(tr('Объявление уже вышло, время выхода у него не меняется'));
    if (n.state !== 'published' && q.again) throw bad(tr('Объявление ещё не вышло. Чтобы выпустить его, укажите when: "now"'));
    const names = await whoIs(ctx, [...n.audience.roles, ...n.audience.teams]);
    const list = (ids: string[]) => ids.map((id) => names.get(id) ?? id);
    const whom = q.roles || q.teams;
    await ctx.call('PATCH', `/news/${n.id}`, {
      title: q.title ?? n.title, text: q.text ?? n.text, audience: whom ? await audienceOf(ctx, q.roles ?? [], q.teams ?? []) : n.audience, pinned: q.pinned ?? n.pinned, must: q.important ?? n.must,
      reactions: q.reactions ?? n.reactionsOn, comments: q.comments ?? n.commentsOn, ...(q.when ? { when: q.when } : {}), rev: n.rev, again: q.again,
    });
    const was = { title: n.title, text: n.text, important: n.must, pinned: n.pinned, comments: n.commentsOn, reactions: n.reactionsOn, when: n.publishAt ?? 'draft' };
    const before = Object.fromEntries(Object.entries(was).filter(([k, v]) => q[k as keyof typeof was] !== undefined && q[k as keyof typeof was] !== v));
    return { id: n.id, url: newsUrl(n.id), before: { ...before, ...(whom ? { roles: list(n.audience.roles), teams: list(n.audience.teams) } : {}) } };
  },
});
registerOperation({
  id: 'news.return', title: mark('Вернуть объявление автору'), about: mark('Руководитель просил опубликовать объявление, а выпускать его рано: автор получит ваш комментарий. Выпустить проверенное: news.change с when: "now".'), scope: 'news', kind: 'write', words: mark('проверка объявления отклонить доработать не публиковать review reject announcement'),
  input: z.object({ news, comment: z.string().trim().min(1).max(1000).describe('Что поправить') }), example: { news: 'Офис закрыт 1 января', comment: 'Уточните дату' }, output: z.object({ id: z.string().describe('id объявления') }), trace: (out) => ({ news: out.id }),
  run: async (q, ctx) => {
    const { id } = await findNews(ctx, q.news);
    await ctx.call('POST', `/news/${id}/return`, { comment: q.comment });
    return { id };
  },
});
registerOperation({
  id: 'news.remove', title: mark('Убрать объявление'), about: mark('Объявление пропадает у всех вместе с комментариями. Его можно вернуть.'), scope: 'news', kind: 'write', words: mark('убери удалить снять объявление новость спрятать delete announcement'),
  input: z.object({ news }), example: { news: 'Офис закрыт 1 января' }, output: z.object({ id: z.string().describe('id объявления') }), trace: (out) => ({ news: out.id }), back: (out) => tr('Вернуть: write news.restore с news: "{id}"', { id: out.id }),
  run: async (q, ctx) => {
    const { id } = await findNews(ctx, q.news);
    await ctx.call('DELETE', `/news/${id}`);
    return { id };
  },
});
registerOperation({
  id: 'news.restore', title: mark('Вернуть убранное объявление'), about: mark('Возвращает объявление с комментариями и подтверждениями. Если время выхода прошло, пока объявления не было, оно вернётся черновиком.'), scope: 'news', kind: 'write', words: mark('восстановить удалённое объявление из корзины restore announcement'),
  input: z.object({ news: z.string().min(1).max(300).describe('Объявление: заголовок или id') }), example: { news: 'Офис закрыт 1 января' }, output: z.object({ id: z.string().describe('id объявления'), url: z.string().describe('Адрес в CRM') }), trace: (out) => ({ news: out.id }),
  run: async (q, ctx) => {
    let id = q.news.trim();
    if (!isUuid(id)) {
      // Чужие убранные заголовки видит только тот, кто ведёт объявления.
      const { all } = await ctx.call<NewsScope>('GET', '/news/scope');
      const gone = await ctx.sql<{ id: string; name: string }[]>`select id, title as name from news where archived_at is not null and (author_id = ${ctx.user.id} or ${all}) order by archived_at desc limit 200`;
      ({ id } = choose(gone, q.news, tr('Убранного объявления «{name}» нет', { name: q.news })));
    }
    await ctx.call('POST', `/news/${id}/restore`);
    return { id, url: newsUrl(id) };
  },
});
registerOperation({
  id: 'news.readers', title: mark('Кто прочитал объявление'), about: mark('Кому оно адресовано, кто открыл и кто подтвердил. Открыто автору и тем, кто ведёт объявления.'), scope: 'news', kind: 'read', words: mark('прочитали подтвердили ознакомились не видел объявление read receipts'),
  input: z.object({ news }), example: { news: 'Офис закрыт 1 января' },
  output: z.object({ people: z.array(refSchema.extend({ seenAt: time.nullable().describe('Когда открыл. null: не открывал'), confirmedAt: time.nullable().describe('Когда подтвердил. null: не подтверждал') })).describe('Все, кому оно адресовано') }),
  run: async (q, ctx) => {
    const { people } = await ctx.call<NewsReaders>('GET', `/news/${(await findNews(ctx, q.news)).id}/readers`);
    const names = await whoIs(ctx, people.map((p) => p.userId));
    return { people: people.map((p) => ({ id: p.userId, name: names.get(p.userId) ?? '', seenAt: p.seenAt, confirmedAt: p.confirmedAt })) };
  },
});

const said = z.array(z.object({ id: z.string().describe('id сообщения'), at: time.describe('Когда'), person: refSchema.nullable().describe('Кто написал'), text: z.string().describe('Текст') }));
/** Написанное другими людьми: после него агент снова спрашивает перед необратимым. */
async function talkOf(ctx: OperationContext, url: string, before?: string): Promise<{ items: z.output<typeof said>; more: boolean }> {
  const t = await ctx.call<Talk>('GET', `${url}${before ? `?before=${before}` : ''}`);
  const list = t.messages.filter((m) => !m.deleted);
  if (list.some((m) => m.userId !== ctx.user.id)) ctx.foreign();
  const names = await whoIs(ctx, list.map((m) => m.userId));
  return { items: list.map((m) => ({ id: m.id, at: m.at, person: ref(names, m.userId), text: m.text })), more: t.more };
}
const earlier = z.guid().optional().describe('Сообщения раньше этого');
const missed = z.array(z.string()).describe('Кого позвали, но сюда им хода нет');
registerOperation({
  id: 'news.comments', title: mark('Комментарии к объявлению'), about: mark('Что сотрудники написали под объявлением, по порядку.'), scope: 'news', kind: 'read', words: mark('обсуждение объявления ответы комментарий comments'), input: z.object({ news, before: earlier }), example: { news: 'Офис закрыт 1 января' },
  output: z.object({ items: said.describe('Комментарии'), more: z.boolean().describe('Есть более старые') }),
  run: async (q, ctx) => talkOf(ctx, `/talk/news/${(await findNews(ctx, q.news)).id}`, q.before),
});
registerOperation({
  id: 'news.comment', title: mark('Ответить под объявлением'), about: mark('Комментарий к вышедшему объявлению. @Имя зовёт человека, роль или команду.'), scope: 'news', kind: 'write', effect: 'outside', words: mark('комментарий прокомментировать объявление reply comment'),
  input: z.object({ news, text: z.string().trim().min(1).max(10_000).describe('Текст') }), example: { news: 'Офис закрыт 1 января', text: 'Склад тоже не работает' }, output: z.object({ id: z.string().describe('id комментария'), missed }), trace: (out) => ({ message: out.id }),
  run: async (q, ctx) => ctx.call('POST', `/talk/news/${(await findNews(ctx, q.news)).id}`, { text: q.text }),
});

const nameOf = (c: ChatCard) => (c.kind === 'all' ? tr('Вся компания') : c.name);
async function findChat(ctx: OperationContext, wanted: string): Promise<{ id: string; name: string }> {
  const list = (await ctx.call<ChatCard[]>('GET', '/chats')).map((c) => ({ id: c.id, name: nameOf(c) }));
  return choose(list, wanted, tr('Чата «{name}» нет, или вы в нём не участвуете', { name: wanted }));
}
const chat = z.string().min(1).max(200).describe('Название чата или id');
registerOperation({
  id: 'chats.list', title: mark('Чаты'), about: mark('Чаты команд, отделов и групп, в которых участвует тот, от чьего имени работает ключ.'), scope: 'chats', kind: 'read', input: z.object({}), example: {},
  output: z.object({ items: z.array(refSchema.extend({ people: z.number().describe('Сколько участников'), lastAt: time.nullable().describe('Последнее сообщение'), unread: z.number().describe('Не прочитано') })).describe('Чаты') }),
  run: async (_q, ctx) => ({ items: (await ctx.call<ChatCard[]>('GET', '/chats')).map((c) => ({ id: c.id, name: nameOf(c), people: c.people, lastAt: c.lastAt, unread: c.unread })) }),
});
registerOperation({
  id: 'chats.read', title: mark('Прочитать чат'), about: mark('Последние сообщения чата по порядку. Непрочитанными они остаются.'), scope: 'chats', kind: 'read', input: z.object({ chat, before: earlier }), example: { chat: 'Команда 1' },
  output: z.object({ items: said.describe('Сообщения'), more: z.boolean().describe('Есть более старые') }),
  run: async (q, ctx) => talkOf(ctx, `/talk/chats/${(await findChat(ctx, q.chat)).id}`, q.before),
});
registerOperation({
  id: 'chats.send', title: mark('Написать в чат'), about: mark('Сообщение в чат команды или группы. @Имя зовёт человека, роль или команду из этого чата.'), scope: 'chats', kind: 'write', effect: 'outside',
  input: z.object({ chat, text: z.string().trim().min(1).max(10_000).describe('Текст') }), example: { chat: 'Команда 1', text: 'Отчёт за неделю готов' },
  output: z.object({ id: z.string().describe('id сообщения'), missed }), trace: (out) => ({ message: out.id }),
  run: async (q, ctx) => ctx.call('POST', `/talk/chats/${(await findChat(ctx, q.chat)).id}`, { text: q.text }),
});

const members = z.array(refSchema.extend({ admin: z.boolean().describe('Может переименовать группу и убирать людей') })).describe('Кто в чате');
async function peopleOf(ctx: OperationContext, id: string): Promise<z.output<typeof members>> {
  const { members: list } = await ctx.call<ChatDetail>('GET', `/chats/${id}`);
  const names = await whoIs(ctx, list.map((m) => m.userId));
  return list.map((m) => ({ id: m.userId, name: names.get(m.userId) ?? '', admin: m.admin }));
}
registerOperation({
  id: 'chats.deleted', title: mark('Удалённые группы'), about: mark('Группы, которые ещё можно вернуть: их удалил тот, от чьего имени работает ключ, или он их ведёт.'), scope: 'chats', kind: 'read', words: mark('корзина чатов удалённая группа вернуть переписку deleted groups trash'), input: z.object({}), example: {},
  output: z.object({ items: z.array(refSchema.extend({ people: z.number().describe('Сколько было участников'), deletedAt: time.describe('Когда удалили'), until: time.describe('Когда переписка сотрётся насовсем') })).describe('Группы') }),
  run: async (_q, ctx) => ({ items: (await ctx.whole<DeletedChat[]>('GET', '/chats/deleted')).map(({ id, name, people, deletedAt, until }) => ({ id, name, people, deletedAt, until })) }),
});
registerOperation({
  id: 'chats.delete', title: mark('Удалить группу'), about: mark('Группа пропадает у всех участников вместе с перепиской. Кто может это сделать, решает правило groupDelete: обычно никто. Пока не вышел срок корзины, обычно 30 дней (настройка server.keep.trash), группу вернёт chats.restore, потом переписка стирается насовсем. Чат команды, отдела и всей компании удалить нельзя.'), scope: 'chats', kind: 'remove', effect: 'forever',
  words: mark('удалить чат группу беседу убрать переписку стереть delete group chat'), input: z.object({ chat }), example: { chat: 'Открытие филиала' }, output: refSchema, trace: (out) => ({ chat: out.id }),
  back: (out) => tr('Вернуть группу с перепиской: write chats.restore с chat: "{id}"', { id: out.id }),
  run: async (q, ctx) => {
    const c = await findChat(ctx, q.chat);
    await ctx.whole('DELETE', `/chats/${c.id}`);
    return c;
  },
});
registerOperation({
  id: 'chats.restore', title: mark('Вернуть удалённую группу'), about: mark('Группа снова появляется у всех участников со всей перепиской. Какие группы ещё можно вернуть, показывает chats.deleted.'), scope: 'chats', kind: 'write', words: mark('восстановить чат группу переписку из корзины restore group'),
  input: z.object({ chat: z.string().min(1).max(200).describe('Название группы или id из chats.deleted') }), example: { chat: 'Открытие филиала' }, output: refSchema, trace: (out) => ({ chat: out.id }),
  run: async (q, ctx) => {
    const list = (await ctx.whole<DeletedChat[]>('GET', '/chats/deleted')).map((c) => ({ id: c.id, name: c.name }));
    const c = choose(list, q.chat, tr('Удалённой группы «{name}» нет, или вернуть её может другой человек', { name: q.chat }));
    await ctx.whole('POST', `/chats/${c.id}/restore`);
    return c;
  },
});
const wantedPeople = z.array(z.string().min(1).max(200)).max(300);
/** Люди по именам и целые команды вместе с вложенными. */
async function peopleFor(ctx: OperationContext, people: string[], teams: string[]): Promise<string[]> {
  const ids = [];
  for (const p of people) ids.push((await findUser(ctx, p)).id);
  for (const wanted of teams) {
    const { id } = await findTeam(ctx, wanted);
    const list = await ctx.sql<{ id: string }[]>`with recursive t as (select id from teams where id = ${id} union select x.id from teams x join t on x.parent_id = t.id where x.archived_at is null)
      select u.id from users u join t on t.id = u.team_id where u.status = 'active' and u.kind = 'person'`;
    ids.push(...list.map((u) => u.id));
  }
  return [...new Set(ids)];
}
registerOperation({
  id: 'chats.people', title: mark('Кто в чате'), about: mark('Участники чата и кто из них ведёт группу.'), scope: 'chats', kind: 'read', words: mark('состав участники группы чат members'), input: z.object({ chat }), example: { chat: 'Команда 1' }, output: z.object({ people: members }),
  run: async (q, ctx) => ({ people: await peopleOf(ctx, (await findChat(ctx, q.chat)).id) }),
});
registerOperation({
  id: 'chats.create', title: mark('Создать чат группы'), about: mark('Группа с названием и людьми. Людям придёт уведомление, а вести её будет тот, от чьего имени работает ключ. У каждой команды и отдела чат уже есть, сначала посмотрите chats.list.'), scope: 'chats', kind: 'write',
  words: mark('новый чат отдела команды группа беседа собрать людей create group chat'),
  input: z.object({ name: z.string().trim().min(1).max(100).describe('Название'), people: wantedPeople.default([]).describe('Кого позвать: имена, логины или id'), teams: z.array(z.string().max(200)).max(50).default([]).describe('Позвать всех из этих команд и вложенных в них: названия или id') }),
  example: { name: 'Открытие филиала', people: ['Анна'] }, output: z.object({ id: z.string().describe('id чата'), url: z.string().describe('Адрес в CRM'), people: members }), trace: (out) => ({ chat: out.id }),
  back: (out) => tr('Убрать людей: write chats.change с chat: "{id}" и remove. Удалить группу: run chats.delete, если это разрешает правило groupDelete', { id: out.id }),
  run: async (q, ctx) => {
    const { id } = await ctx.call<{ id: string }>('POST', '/chats', { name: q.name, userIds: await peopleFor(ctx, q.people, q.teams) });
    return { id, url: `${config.publicUrl}/company/chats/${id}`, people: await peopleOf(ctx, id) };
  },
});
registerOperation({
  id: 'chats.change', title: mark('Изменить чат группы: люди и название'), about: mark('Переименовать, добавить людей или убрать. Убирает и переименовывает тот, кто ведёт группу. Состав чата команды меняется сам, вместе с командой.'), scope: 'chats', kind: 'write',
  words: mark('добавить в чат убрать из чата удалить участника название группы состав переименовать add remove member rename chat'),
  input: z.object({ chat, name: z.string().trim().min(1).max(100).optional().describe('Новое название'), add: wantedPeople.default([]).describe('Кого добавить: имена, логины или id'), add_teams: z.array(z.string().max(200)).max(50).default([]).describe('Добавить всех из этих команд'), remove: wantedPeople.default([]).describe('Кого убрать: имена, логины или id') }),
  example: { chat: 'Открытие филиала', add: ['Пётр'] }, output: z.object({ id: z.string().describe('id чата'), before: z.string().describe('Прежнее название'), people: members }), trace: (out, q) => ({ chat: out.id, added: q.add.length + q.add_teams.length, removed: q.remove.length }),
  back: (out, q) => (q.name ? tr('Вернуть название: write chats.change с chat: "{id}" и name: "{name}"', { id: out.id, name: out.before }) : null),
  run: async (q, ctx) => {
    if (!q.name && !q.add.length && !q.add_teams.length && !q.remove.length) throw bad(tr('Не сказано, что менять'));
    const c = await findChat(ctx, q.chat);
    const now = await peopleOf(ctx, c.id);
    if (q.name) await ctx.call('PATCH', `/chats/${c.id}`, { name: q.name });
    const added = await peopleFor(ctx, q.add, q.add_teams);
    if (added.length) await ctx.call('POST', `/chats/${c.id}/members`, { userIds: added });
    const gone = q.remove.map((x) => choose(now, x, tr('Человека «{name}» в этом чате нет', { name: x })).id);
    // Себя последним: ушедшему группа уже не открыта.
    const self = gone.includes(ctx.user.id);
    for (const id of gone.filter((x) => x !== ctx.user.id)) await ctx.call('DELETE', `/chats/${c.id}/members/${id}`);
    const people = self ? now.filter((p) => !gone.includes(p.id)) : await peopleOf(ctx, c.id);
    if (self) await ctx.call('DELETE', `/chats/${c.id}/members/${ctx.user.id}`);
    return { id: c.id, before: c.name, people };
  },
});
