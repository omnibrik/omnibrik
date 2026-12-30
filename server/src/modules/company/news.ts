// Объявления: кому, когда выйдет, кто подтвердил. Комментарии это обычное обсуждение на месте news.
import type { FastifyInstance } from 'fastify';
import type postgres from 'postgres';
import { z } from 'zod';
import { inAudience, isNobody, type Audience, type NewsItem, type NewsPage, type NewsReaders, type NewsScope } from '@crm/shared/company';
import { mark, phrase, tr } from '@crm/shared/i18n';
import { linkedFiles } from '@crm/shared/knowledge';
import { levelOf } from '@crm/shared/operations';
import { can } from '@crm/shared/rights';
import { loadUser, me, type SessionUser } from '../../core/access.ts';
import { choiceOf, ruleSays } from '../../core/choices.ts';
import { bad, conflict, forbidden, missing } from '../../core/errors.ts';
import { audit, emit, notify } from '../../core/events.ts';
import { read } from '../../core/read.ts';
import type { Db, Fragment, Sql } from '../../db.ts';
import { fileSeers, saveFile } from '../bases/files.ts';
import { react, reactionBody, reactionsOf, registerPlace } from '../talk/discuss.ts';
import { registerSearch } from '../views/search.ts';
import { audienceSchema, audienceSql, checkAudience, everyone, whoOf } from './audience.ts';

const PAGE = 20;
const uuid = z.guid('Не найдено');
const one = z.object({ id: uuid });
const none = () => missing(tr('Такого объявления нет или оно не для вас'));
const f = (x: unknown) => x as Fragment;

/** Кому человек вправе писать: с правом всей компании, руководитель без него своим командам, если так решила компания. */
export async function scopeOf(db: Db, u: SessionUser): Promise<NewsScope> {
  const all = can(u.access, 'news');
  const lead = await choiceOf(db, 'newsLead');
  return { all, teams: all || lead !== 'no' ? (u.access.ledIds ?? []) : [], check: !all && lead === 'check' };
}
const mayWrite = (s: NewsScope, a: Audience) => s.all || (!a.everyone && !a.roles.length && a.teams.length > 0 && a.teams.every((t) => s.teams.includes(t)));

interface NewsRow extends postgres.Row {
  id: string;
  title: string;
  text: string;
  author_id: string;
  audience: Audience;
  must: boolean;
  comments: boolean;
  reactions: boolean;
  published_at: Date | null;
  publish_at: Date | null;
  asked_at: Date | null;
  asked_for: Date | null;
  archived_at: Date | null;
  rev: number;
}
/** Вышедшее видят те, кому оно адресовано. Черновик и ожидающее видят автор и те, кто ведёт объявления. */
const seesSql = (db: Db, u: SessionUser): Fragment =>
  f(db`(n.author_id = ${u.id} or ${can(u.access, 'news')} or (n.published_at is not null and ${audienceSql(db, whoOf(u), f(db`n.audience`))}))`);
/** Вышедшее объявление после проверки автор уже не меняет: иначе проверили бы один текст, а люди читали бы другой. */
const edits = (u: SessionUser, s: NewsScope, n: Pick<NewsRow, 'author_id' | 'audience' | 'published_at'>) => s.all || (n.author_id === u.id && mayWrite(s, n.audience) && !(s.check && n.published_at));

async function openNews(db: Db, u: SessionUser, id: string, o: { edit?: boolean; lock?: boolean } = {}): Promise<NewsRow> {
  const [n] = await db<NewsRow[]>`select n.* from news n where n.id = ${id} and n.archived_at is null and ${seesSql(db, u)} ${o.lock ? db`for update of n` : db``}`;
  if (!n || (u.key && levelOf(u.key, 'news') === 'none')) throw none();
  if (o.edit) {
    const s = await scopeOf(db, u);
    if (!edits(u, s, n)) throw s.check && n.author_id === u.id ? ruleSays(u.access, 'newsLead', 'Вышедшее объявление меняет тот, кто ведёт объявления') : forbidden(tr('Менять это объявление может его автор или тот, кто ведёт объявления'));
  }
  return n;
}
/** Кто публикует чужие объявления. */
const editorsOf = async (db: Db): Promise<string[]> => (await everyone(db)).filter((p) => p.admin || p.caps.includes('news')).map((p) => p.id);
const askEditors = async (tx: Db, u: SessionUser, n: Pick<NewsRow, 'id' | 'title'>): Promise<void> =>
  notify(tx, (await editorsOf(tx)).filter((id) => id !== u.id), phrase('{who} просит опубликовать объявление «{title}»', { who: u.name, title: n.title }), `/company/news/${n.id}`, 'approval');

registerPlace('news_id', 'news', async (db, u, id) => {
  const n = await openNews(db, u, id);
  // Комментарии выключили: их не видно вовсе, а не только нельзя писать.
  if (!n.comments || !n.published_at) throw missing(tr('Комментарии к этому объявлению выключены'));
  return {
    id, column: 'news_id', heads: n.author_id === u.id || can(u.access, 'news'), link: `/company/news/${id}`, notice: 'talk', subscribes: true,
    called: (who) => phrase('{who} упоминает вас. Объявление «{title}»', { who, title: n.title }), fresh: (who) => phrase('{who}: новый комментарий. Объявление «{title}»', { who, title: n.title }),
    viewers: async (d, ids) => new Set((await everyone(d)).filter((p) => ids.includes(p.id) && (p.id === n.author_id || p.admin || p.caps.includes('news') || inAudience(n.audience, p))).map((p) => p.id)),
    tell: async (d) => [n.author_id, ...(await d<{ user_id: string }[]>`select user_id from talk_state where follows and news_id = ${id}`).map((x) => x.user_id)],
  };
});
fileSeers.push(async (db, u, id) => {
  const [x] = await db<{ news_id: string }[]>`select news_id from page_files where file_id = ${id} and news_id is not null`;
  return !!x && !!(await openNews(db, u, x.news_id).catch(() => null));
});

async function show(db: Db, u: SessionUser, list: NewsRow[]): Promise<NewsItem[]> {
  const ids = list.map((n) => n.id);
  const reactions = await reactionsOf(db, 'news_id', ids);
  const mine = new Map((await db`select news_id, confirmed_at from news_reads where user_id = ${u.id} and news_id = any(${ids}::uuid[])`).map((r) => [r.news_id as string, r.confirmed_at as Date | null]));
  const scope = await scopeOf(db, u);
  const comments = new Map((await db<{ news_id: string; n: number }[]>`select news_id, count(*) as n from talk_messages where news_id = any(${ids}::uuid[]) and deleted_at is null group by 1`).map((c) => [c.news_id, c.n]));
  return list.map((n) => ({
    id: n.id, title: n.title, text: n.text, authorId: n.author_id, audience: n.audience, pinned: n.pinned, must: n.must, reactionsOn: n.reactions, commentsOn: n.comments,
    state: n.published_at ? 'published' : n.publish_at ? 'planned' : 'draft', asked: n.asked_at && !n.published_at ? { at: n.asked_for?.toISOString() ?? null } : null, publishAt: n.publish_at?.toISOString() ?? null, publishedAt: n.published_at?.toISOString() ?? null, editedAt: n.edited_at?.toISOString() ?? null,
    reactions: n.reactions ? (reactions.get(n.id) ?? []) : [], comments: n.comments ? (comments.get(n.id) ?? 0) : 0, confirmed: !!mine.get(n.id), seen: mine.has(n.id), edit: edits(u, scope, n), rev: n.rev,
  }));
}
/** Адресованное мне важное, которое я ещё не подтвердил. */
const unconfirmed = (db: Db, u: SessionUser): Fragment =>
  f(db`n.must and n.published_at is not null and n.author_id <> ${u.id} and ${audienceSql(db, whoOf(u), f(db`n.audience`))} and not exists (select 1 from news_reads r where r.news_id = n.id and r.user_id = ${u.id} and r.confirmed_at is not null)`);
export async function waitingNews(db: Db, u: SessionUser): Promise<number> {
  return (await db<{ n: number }[]>`select count(*) as n from news n where n.archived_at is null and ${unconfirmed(db, u)}`)[0].n;
}

/** Сообщает о вышедшем объявлении всем, кому оно адресовано. */
async function announce(tx: Db, n: NewsRow): Promise<void> {
  const ids = (await everyone(tx)).filter((p) => p.id !== n.author_id && inAudience(n.audience, p)).map((p) => p.id);
  // От важного отказаться нельзя, поэтому у него вид «Остальное».
  await notify(tx, ids, phrase(n.must ? 'Важное объявление, подтвердите, что прочитали: «{title}»' : 'Объявление: «{title}»', { title: n.title }), `/company/news/${n.id}`, n.must ? 'system' : 'news');
  await emit(tx, 'push', { userIds: 'all', topic: 'news' });
}
/** Выпускает то, чьё время пришло. Строку берёт один процесс, остальные её пропускают, поэтому объявление выходит один раз. */
export async function newsTick(sql: Sql): Promise<void> {
  for (;;) {
    const done = await sql.begin(async (tx) => {
      const [n] = await tx<NewsRow[]>`select * from news where published_at is null and archived_at is null and publish_at <= now() order by publish_at limit 1 for update skip locked`;
      if (!n) return true;
      // Пока объявление ждало, автор мог уйти или перестать руководить этими людьми. Молча выпускать его от имени такого человека нельзя, а терять тем более.
      const author = await loadUser(tx, n.author_id);
      if (!author || !mayWrite(await scopeOf(tx, author), n.audience)) {
        await tx`update news set publish_at = null, rev = rev + 1 where id = ${n.id}`;
        await notify(tx, (await editorsOf(tx)).filter((id) => id !== n.author_id), phrase('Объявление «{title}» не вышло: его автор больше не пишет этим людям. Проверьте и опубликуйте сами', { title: n.title }), `/company/news/${n.id}`, 'approval');
        await emit(tx, 'push', { userIds: 'all', topic: 'news' });
        return false;
      }
      await tx`update news set published_at = now() where id = ${n.id}`;
      await audit(tx, { userId: n.author_id, action: 'publish', entity: 'news', entityId: n.id, title: n.title });
      await announce(tx, n);
      return false;
    });
    if (done) return;
  }
}

const body = z.object({
  title: z.string().trim().min(1, 'Напишите заголовок').max(200, 'Слишком длинный заголовок'), text: z.string().max(50_000, 'Слишком длинный текст').default(''), audience: audienceSchema,
  pinned: z.boolean().default(false), must: z.boolean().default(false), reactions: z.boolean().default(true), comments: z.boolean().default(true),
});
/** when: now сразу, draft черновик, или время выхода. */
const WHEN = mark('Укажите дату и время, now (сразу) или draft (черновик)');
export const when = z.union([z.literal('now'), z.literal('draft'), z.iso.datetime({ offset: true, error: WHEN })], { error: WHEN });
async function check(tx: Db, u: SessionUser, b: { audience: Audience }): Promise<NewsScope> {
  if (isNobody(b.audience)) throw bad(tr('Выберите, кому это объявление'), { audience: tr('Всем, ролям или командам') });
  await checkAudience(tx, b.audience);
  const s = await scopeOf(tx, u);
  if (!mayWrite(s, b.audience)) throw !s.all && u.access.ledIds?.length && (await choiceOf(tx, 'newsLead')) === 'no' ? ruleSays(u.access, 'newsLead', 'Объявления публикует только тот, кто их ведёт') : forbidden(tr('Вы можете писать только командам, которыми руководите'));
  return s;
}
/** Что сделать с временем выхода. Кто сам не публикует, оставляет черновик с просьбой. */
const turnOf = (s: NewsScope, w: z.output<typeof when>, at: Date | null) =>
  s.check && w !== 'draft' ? { ask: true, now: false, publish_at: null, asked_at: new Date(), asked_for: w === 'now' ? null : at } : { ask: false, now: w === 'now', publish_at: at, asked_at: null, asked_for: null };
function timeOf(w: z.output<typeof when>): Date | null {
  if (w === 'draft') return null;
  if (w === 'now') return new Date();
  const at = new Date(w);
  if (at.getTime() < Date.now() - 60_000) throw bad(tr('Это время уже прошло'), { when: tr('Выберите время в будущем') });
  return at;
}
/** Картинка, вставленная в текст, становится файлом объявления. Чужой файл по адресу не прикрепить. */
async function keepFiles(tx: Db, u: SessionUser, id: string, text: string): Promise<void> {
  const files = linkedFiles(text);
  await tx`insert into page_files (file_id, news_id) select id, ${id} from files where id = any(${files}::uuid[]) and created_by = ${u.id} and used_at is null on conflict do nothing`;
  await tx`update files set used_at = coalesce(used_at, now()) where id in (select file_id from page_files where news_id = ${id})`;
}

registerSearch({
  kind: 'news', title: mark('Объявления'),
  async find(db, user, words, limit) {
    const long = words.filter((w) => [...w].length >= 2);
    if (!long.length) return [];
    const like = (w: string) => `%${w.replace(/[\\%_]/g, '\\$&')}%`;
    const list = await db`select n.id, n.title, n.published_at from news n where n.archived_at is null and n.published_at is not null and ${seesSql(db, user)} and ${long.map((w, i) => db`${i ? db` and ` : db``}(n.title || ' ' || n.text) ilike ${like(w)}`)} order by n.published_at desc limit ${limit}`;
    return list.map((n) => ({ id: n.id, title: n.title, about: tr('Объявление'), link: `/company/news/${n.id}`, icon: 'megaphone' }));
  },
});

export async function listNews(db: Db, u: SessionUser, o: { tab?: 'feed' | 'own'; before?: string; limit?: number }): Promise<NewsPage> {
  const limit = o.limit ?? PAGE;
  // «Мои и ожидающие»: черновики, запланированные и всё, что человек ведёт.
  const list = o.tab === 'own'
    ? await db<NewsRow[]>`select n.* from news n where n.archived_at is null and n.published_at is null and (n.author_id = ${u.id} or ${can(u.access, 'news')}) order by n.publish_at nulls last, n.created_at desc limit 200`
    : await db<NewsRow[]>`select n.* from news n where n.archived_at is null and n.published_at is not null and (n.author_id = ${u.id} or ${audienceSql(db, whoOf(u), f(db`n.audience`))})
        ${o.before ? db`and not n.pinned and n.published_at < (select published_at from news where id = ${o.before})` : db``} order by n.pinned desc, n.published_at desc limit ${limit + 1}`;
  return { items: await show(db, u, o.tab === 'own' ? list : list.slice(0, limit)), more: o.tab !== 'own' && list.length > limit };
}

export default async function news(app: FastifyInstance) {
  const { sql } = app;

  app.get('/news', async (req): Promise<NewsPage> => listNews(sql, me(req), read(z.object({ tab: z.enum(['feed', 'own']).default('feed'), before: uuid.optional(), limit: z.coerce.number().int().min(1).max(50).optional() }), req.query)));
  app.get('/news/scope', async (req): Promise<NewsScope> => scopeOf(sql, me(req)));
  /** Для главной: важное без подтверждения, закреплённое и свежее. */
  app.get('/news/home', async (req): Promise<NewsItem[]> => {
    const u = me(req);
    const list = await sql<NewsRow[]>`select n.*, ${unconfirmed(sql, u)} as waits from news n where n.archived_at is null and n.published_at is not null and ${audienceSql(sql, whoOf(u), f(sql`n.audience`))}
      and (n.pinned or n.published_at > now() - interval '14 days' or (${unconfirmed(sql, u)})) order by waits desc, n.pinned desc, n.published_at desc limit 4`;
    return show(sql, u, list);
  });
  app.get('/news/:id', async (req): Promise<NewsItem> => {
    const u = me(req);
    return (await show(sql, u, [await openNews(sql, u, read(one, req.params).id)]))[0];
  });

  app.post('/news', async (req) => {
    const u = me(req);
    const b = read(body.extend({ when }), req.body);
    const at = timeOf(b.when);
    return sql.begin(async (tx) => {
      const turn = turnOf(await check(tx, u, b), b.when, at);
      const [n] = await tx<NewsRow[]>`insert into news (title, text, author_id, audience, pinned, must, reactions, comments, publish_at, published_at, asked_at, asked_for)
        values (${b.title}, ${b.text}, ${u.id}, ${tx.json(b.audience as never)}, ${b.pinned}, ${b.must}, ${b.reactions}, ${b.comments}, ${turn.publish_at}, ${turn.now ? at : null}, ${turn.asked_at}, ${turn.asked_for}) returning *`;
      await keepFiles(tx, u, n.id, b.text);
      await audit(tx, { userId: u.id, action: turn.now ? 'publish' : turn.ask ? 'ask' : 'create', entity: 'news', entityId: n.id, title: b.title });
      if (turn.now) await announce(tx, n);
      else await emit(tx, 'push', { userIds: turn.ask ? 'all' : [u.id], topic: 'news' });
      if (turn.ask) await askEditors(tx, u, n);
      return { id: n.id, asked: turn.ask };
    });
  });
  /** when не передан: время выхода прежнее. Уже вышедшее объявление правят без нового уведомления. */
  app.patch('/news/:id', async (req) => {
    const u = me(req);
    const { id } = read(one, req.params);
    const b = read(body.extend({ when: when.optional(), rev: z.number().int(), again: z.boolean().default(false) }), req.body);
    return sql.begin(async (tx) => {
      const n = await openNews(tx, u, id, { edit: true, lock: true });
      if (n.rev !== b.rev) throw conflict(tr('Пока вы писали, объявление изменил кто-то другой. Скопируйте свой текст и обновите страницу'));
      const scope = await check(tx, u, b);
      const out = !!n.published_at;
      const turn = out || !b.when ? { ask: false, now: false, publish_at: n.publish_at, asked_at: n.asked_at, asked_for: n.asked_for } : turnOf(scope, b.when, timeOf(b.when));
      const { now, publish_at: at } = turn;
      const [next] = await tx<NewsRow[]>`update news set title = ${b.title}, asked_at = ${turn.asked_at}, asked_for = ${turn.asked_for}, text = ${b.text}, audience = ${tx.json(b.audience as never)}, pinned = ${b.pinned}, must = ${b.must}, reactions = ${b.reactions}, comments = ${b.comments},
        publish_at = ${at}, published_at = ${now ? at : n.published_at}, edited_at = ${out && (b.text !== n.text || b.title !== n.title) ? new Date() : (n.edited_at as Date | null)}, rev = rev + 1 where id = ${id} returning *`;
      await keepFiles(tx, u, id, b.text);
      // Смысл поменялся: прошлые подтверждения относятся к другому тексту.
      if (out && b.again && b.must) await tx`delete from news_reads where news_id = ${id}`;
      await audit(tx, { userId: u.id, action: now ? 'publish' : 'change', entity: 'news', entityId: id, title: b.title });
      if (now || (out && b.again)) await announce(tx, next);
      else await emit(tx, 'push', { userIds: 'all', topic: 'news' });
      if (turn.ask) await askEditors(tx, u, next);
      if (n.asked_at && !turn.asked_at && n.author_id !== u.id && (now || at)) await notify(tx, [n.author_id], phrase('Ваше объявление «{title}» опубликовали', { title: next.title }), `/company/news/${id}`, 'news');
      return { rev: next.rev, asked: turn.ask };
    });
  });
  /** Не публикую: автор узнаёт почему, а объявление остаётся у него черновиком. */
  app.post('/news/:id/return', async (req) => {
    const u = me(req);
    if (!can(u.access, 'news')) throw forbidden();
    const { comment } = read(z.object({ comment: z.string().trim().min(1, 'Напишите, что поправить').max(1000) }), req.body);
    return sql.begin(async (tx) => {
      const n = await openNews(tx, u, read(one, req.params).id, { lock: true });
      if (!n.asked_at || n.published_at) throw conflict(tr('Это объявление уже не ждёт публикации'));
      await tx`update news set asked_at = null, asked_for = null where id = ${n.id}`;
      await audit(tx, { userId: u.id, action: 'send_back', entity: 'news', entityId: n.id, title: n.title, data: { comment } });
      await notify(tx, [n.author_id], phrase('Объявление «{title}» вернули на доработку: {comment}', { title: n.title, comment }), `/company/news/${n.id}`, 'returned');
      await emit(tx, 'push', { userIds: 'all', topic: 'news' });
      return { ok: true };
    });
  });
  const setGone = (u: SessionUser, id: string, gone: boolean) =>
    sql.begin(async (tx) => {
      const [n] = await tx<NewsRow[]>`select * from news where id = ${id} for update`;
      // Убрать своё вышедшее объявление автор может и тогда, когда менять его уже нельзя.
      if (!n || !(edits(u, await scopeOf(tx, u), n) || n.author_id === u.id)) throw none();
      // Вернуть можно только черновиком во времени: просроченное не должно выйти само в секунду возврата.
      await tx`update news set archived_at = ${gone ? tx`now()` : null}, publish_at = case when published_at is null and publish_at < now() then null else publish_at end where id = ${id}`;
      await audit(tx, { userId: u.id, action: gone ? 'delete' : 'restore', entity: 'news', entityId: id, title: n.title });
      await emit(tx, 'push', { userIds: 'all', topic: 'news' });
      return { ok: true };
    });
  app.delete('/news/:id', async (req) => setGone(me(req), read(one, req.params).id, true));
  app.post('/news/:id/restore', async (req) => setGone(me(req), read(one, req.params).id, false));

  /** Отметить увиденным или подтвердить. Только за себя: чужого id здесь передать нельзя. */
  app.post('/news/:id/read', async (req) => {
    const u = me(req);
    const { confirm, rev } = read(z.object({ confirm: z.boolean().default(false), rev: z.number().int().optional() }).strict(), req.body);
    const n = await openNews(sql, u, read(one, req.params).id);
    if (!n.published_at) throw bad(tr('Это объявление ещё не вышло'));
    if (confirm && rev !== n.rev) throw conflict(tr('Объявление изменилось. Прочитайте новый текст'));
    await sql`insert into news_reads (news_id, user_id, confirmed_at) values (${n.id}, ${u.id}, ${confirm ? sql`now()` : null}) on conflict (news_id, user_id) do update set confirmed_at = coalesce(news_reads.confirmed_at, excluded.confirmed_at)`;
    if (confirm) await sql`update notifications set read_at = now() where user_id = ${u.id} and link = ${`/company/news/${n.id}`} and read_at is null`;
    return { ok: true };
  });
  app.get('/news/:id/readers', async (req): Promise<NewsReaders> => {
    const n = await openNews(sql, me(req), read(one, req.params).id, { edit: true });
    const reads = new Map((await sql`select user_id, seen_at, confirmed_at from news_reads where news_id = ${n.id}`).map((r) => [r.user_id as string, r]));
    return { people: (await everyone(sql)).filter((p) => p.id !== n.author_id && inAudience(n.audience, p)).map((p) => ({ userId: p.id, seenAt: reads.get(p.id)?.seen_at.toISOString() ?? null, confirmedAt: reads.get(p.id)?.confirmed_at?.toISOString() ?? null })) };
  });
  app.put('/news/:id/reactions', async (req) => {
    const u = me(req);
    const { kind, on } = read(reactionBody, req.body);
    await sql.begin(async (tx) => {
      const n = await openNews(tx, u, read(one, req.params).id);
      if (!n.reactions || !n.published_at) throw forbidden(tr('Отклики к этому объявлению выключены'));
      await react(tx, u.id, 'news_id', n.id, kind, on);
      await emit(tx, 'push', { userIds: 'all', topic: 'news' });
    });
    return { ok: true };
  });
  /** Картинка до первого сохранения ещё ни к чему не привязана, поэтому объявления она узнаёт из текста. */
  app.post('/news/files', async (req) => {
    const u = me(req);
    const s = await scopeOf(sql, u);
    if (!s.all && !s.teams.length) throw forbidden();
    const part = await req.file();
    if (!part) throw bad('Выберите файл');
    return saveFile(sql, part, u.id);
  });
}
