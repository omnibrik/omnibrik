// «Обязательно прочитать»: кому, к какому сроку и кто уже прочитал. Правило назначает роль или человек, а обязанность со сроком у каждого своя.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { phrase, tr } from '@crm/shared/i18n';
import { articleUrl, type KbDuty, type KbReaders } from '@crm/shared/knowledge';
import { me } from '../../core/access.ts';
import { bad, conflict } from '../../core/errors.ts';
import { audit, notify } from '../../core/events.ts';
import { read } from '../../core/read.ts';
import type { Db, Fragment, Sql } from '../../db.ts';
import { everyone, type Person } from '../company/audience.ts';
import { dateText, loadWorkdays, nextDate, zoned } from '../engine/time.ts';
import { loadSections, openArticle, openIds, sightOfTree, treeOf, type SectionRow, type SectionSight } from './access.ts';
import { touchKb } from './sections.ts';

const uuid = z.guid('Не найдено');
const one = z.object({ id: uuid });
const f = (x: unknown) => x as Fragment;
const today = async (db: Db) => zoned(new Date(), (await loadWorkdays(db)).timezone).date;

/** Подходит ли правило m человеку. Оба поля пустые: правило для всех. */
const fits = (db: Db, user: Fragment): Fragment =>
  f(db`(m.user_id = ${user} or (m.user_id is null and (m.role_id is null or exists (select 1 from user_roles ur where ur.user_id = ${user} and ur.role_id = m.role_id))))`);
const live = (db: Db): Fragment => f(db`a.archived_at is null and a.version is not null and coalesce(r.version, 0) < a.must_version and exists (select 1 from kb_musts m where m.article_id = a.id and ${fits(db, f(db`d.user_id`))})`);

const sight = (sections: SectionRow[]) => {
  const known = new Map<string, Map<string, SectionSight>>();
  return (p: Person, sectionId: string): SectionSight | undefined => {
    let tree = known.get(p.id);
    if (!tree) known.set(p.id, (tree = sightOfTree(sections, p, p.admin || p.caps.includes('knowledge'))));
    const s = tree.get(sectionId);
    return s && !s.archived ? s : undefined;
  };
};

/**
 * Раздаёт статьи тем, кому они положены, но ещё не достались: новичку, сменившему роль, после нового правила. Кому раздел закрыт,
 * тому статья не достанется и её название не придёт. Повторный и одновременный вызов ничего не добавляет.
 */
export async function syncDuties(db: Db, only: string | null = null): Promise<number> {
  const wanted = await db<{ id: string; title: string; section_id: string; user_id: string; days: number; again: boolean; done: boolean }[]>`
    select a.id, a.title, a.section_id, u.id as user_id, min(m.days) as days, r.version is not null as again, coalesce(r.version, 0) >= a.must_version as done
    from kb_musts m join kb_articles a on a.id = m.article_id and a.archived_at is null and a.version is not null join users u on u.status = 'active' and u.kind = 'person' and ${fits(db, f(db`u.id`))}
    left join kb_duties d on d.article_id = a.id and d.user_id = u.id left join kb_reads r on r.article_id = a.id and r.user_id = u.id
    where d.user_id is null ${only ? db`and a.id = ${only}` : db``} group by a.id, u.id, r.version limit 5000`;
  if (!wanted.length) return 0;
  const people = new Map((await everyone(db)).map((p) => [p.id, p]));
  const sees = sight(await loadSections(db));
  const day = await today(db);
  const give = wanted.filter((w) => { const p = people.get(w.user_id); return p && sees(p, w.section_id)?.read; });
  if (!give.length) return 0;
  const made = await db<{ article_id: string; user_id: string }[]>`insert into kb_duties ${db(give.map((w) => ({ article_id: w.id, user_id: w.user_id, due_on: nextDate(day, w.days) })))} on conflict do nothing returning article_id, user_id`;
  const fresh = new Set(made.map((x) => `${x.article_id}:${x.user_id}`));
  const tell = give.filter((w) => fresh.has(`${w.id}:${w.user_id}`) && !w.done);
  for (const list of Map.groupBy(tell, (w) => `${w.id}:${w.days}:${w.again}`).values()) {
    const [w] = list;
    // От обязательного чтения в кабинете не отказаться, поэтому вид «Остальное».
    await notify(db, list.map((x) => x.user_id), phrase(w.again ? 'Статья «{title}» изменилась. Прочитайте её снова до {date}' : 'Прочитайте статью «{title}» до {date}', { title: w.title, date: dateText(nextDate(day, w.days)) }), articleUrl(w.id), 'system');
  }
  return made.length;
}
/** Прошлые «Прочитал» относятся к старому тексту: обязанность начинается заново, с новым сроком. */
export const askAgain = (tx: Db, id: string, version: number) => tx`delete from kb_duties d where d.article_id = ${id} and not exists (select 1 from kb_reads r where r.article_id = d.article_id and r.user_id = d.user_id and r.version >= ${version})`;

async function duties(db: Db, userId: string, only: string | null = null): Promise<(KbDuty & { sectionId: string })[]> {
  const day = await today(db);
  const list = await db`select a.id, a.title, a.section_id, d.due_on, r.version is not null as again from kb_duties d join kb_articles a on a.id = d.article_id left join kb_reads r on r.article_id = a.id and r.user_id = d.user_id
    where d.user_id = ${userId} and ${live(db)} ${only ? db`and a.id = ${only}` : db``} order by d.due_on, a.title`;
  return list.map((x) => ({ articleId: x.id, title: x.title, dueOn: x.due_on, late: x.due_on < day, again: x.again, sectionId: x.section_id }));
}
export async function dutyOf(db: Db, userId: string, id: string): Promise<KbDuty | null> {
  const [x] = await duties(db, userId, id);
  return x ? { articleId: x.articleId, title: x.title, dueOn: x.dueOn, late: x.late, again: x.again } : null;
}

let checked = 0;
export async function knowledgeTick(sql: Sql): Promise<void> {
  if (Date.now() - checked < 15_000) return;
  checked = Date.now();
  await careOfArticles(sql);
}
/** Новичкам статьи, опоздавшим напоминание, ответственным проверка. Каждое напоминание уходит один раз, сколько бы процессов ни работало. */
export async function careOfArticles(sql: Sql): Promise<void> {
  const day = await today(sql);
  await sql.begin(async (tx) => {
    // Роль сняли или правило убрали: если они вернутся, срок пойдёт заново.
    await tx`delete from kb_duties d where not exists (select 1 from kb_musts m where m.article_id = d.article_id and ${fits(tx, f(tx`d.user_id`))})`;
    await syncDuties(tx);
    const people = await everyone(tx);
    const sees = sight(await loadSections(tx));
    const late = await tx<{ id: string; title: string; section_id: string; user_id: string }[]>`update kb_duties x set late_told = true from kb_duties d join kb_articles a on a.id = d.article_id join users u on u.id = d.user_id and u.status = 'active' left join kb_reads r on r.article_id = a.id and r.user_id = d.user_id
      where x.article_id = d.article_id and x.user_id = d.user_id and not x.late_told and d.due_on < ${day} and ${live(tx)} returning a.id, a.title, a.section_id, x.user_id`;
    // Раздел могли закрыть уже после того, как статью раздали: тогда её название человеку больше не пишем, а ссылка всё равно не открылась бы.
    const open = late.filter((x) => { const p = people.find((y) => y.id === x.user_id); return p && sees(p, x.section_id)?.read; });
    for (const x of open) await notify(tx, [x.user_id], phrase('Срок прошёл: прочитайте статью «{title}» и нажмите «Прочитал»', { title: x.title }), articleUrl(x.id), 'system');
    const review = await tx<{ id: string; title: string; section_id: string; owner_id: string | null }[]>`update kb_articles set review_told = review_on where review_on <= ${day} and review_told is distinct from review_on and archived_at is null returning id, title, section_id, owner_id`;
    for (const a of review) {
      const owner = people.find((p) => p.id === a.owner_id && sees(p, a.section_id)?.write);
      // Ответственный ушёл или потерял доступ: пусть проверят те, кто ведёт базу знаний.
      const ids = owner ? [owner.id] : people.filter((p) => p.admin || p.caps.includes('knowledge')).map((p) => p.id);
      await notify(tx, ids, phrase('Пора проверить статью «{title}»: всё ли в ней ещё верно', { title: a.title }), articleUrl(a.id), 'knowledge');
    }
  });
}

const musts = z.array(z.object({ roleId: uuid.nullable().default(null), userId: uuid.nullable().default(null), days: z.number().int().min(1, 'Дайте хотя бы день').max(365, 'Не больше года') }).refine((m) => !(m.roleId && m.userId), 'Выберите роль или человека, а не обоих сразу')).max(200);

export default async function must(app: FastifyInstance) {
  const { sql } = app;

  app.get('/knowledge/mine', async (req): Promise<KbDuty[]> => {
    const u = me(req);
    const open = openIds(await treeOf(sql, u));
    return (await duties(sql, u.id)).filter((x) => open.includes(x.sectionId)).map(({ sectionId: _, ...x }) => x);
  });
  /** Только за себя: лишнее поле в теле запроса это ошибка, а не чужое имя. */
  app.post('/knowledge/articles/:id/read', async (req) => {
    const u = me(req);
    const { version } = read(z.object({ version: z.number().int() }).strict(), req.body);
    const { a } = await openArticle(sql, u, read(one, req.params).id);
    if (a.version === null) throw bad(tr('Статья ещё не опубликована'));
    if (a.version !== version) throw conflict(tr('Статья изменилась. Прочитайте новую редакцию'));
    await sql.begin(async (tx) => {
      await tx`insert into kb_reads (article_id, user_id, version) values (${a.id}, ${u.id}, ${version}) on conflict (article_id, user_id) do update set version = greatest(kb_reads.version, excluded.version), at = now()`;
      await tx`update notifications set read_at = now() where user_id = ${u.id} and link = ${articleUrl(a.id)} and read_at is null`;
      await touchKb(tx, a.id);
    });
    return { ok: true };
  });

  app.put('/knowledge/articles/:id/musts', async (req) => {
    const u = me(req);
    const { id } = read(one, req.params);
    const b = read(z.object({ musts }), req.body);
    await sql.begin(async (tx) => {
      const { a } = await openArticle(tx, u, id, { write: true, lock: true });
      await saveMusts(tx, id, b.musts);
      await audit(tx, { userId: u.id, action: 'change', entity: 'article', entityId: id, title: a.draft_title, data: { musts: b.musts } });
      await syncDuties(tx, id);
      await touchKb(tx, id);
    });
    return { ok: true };
  });
  app.get('/knowledge/articles/:id/readers', async (req): Promise<KbReaders> => {
    const { a } = await openArticle(sql, me(req), read(one, req.params).id, { write: true });
    const rules = await sql<{ role_id: string | null; user_id: string | null; days: number }[]>`select role_id, user_id, days from kb_musts where article_id = ${a.id} order by days, id`;
    const given = new Map((await sql`select user_id, due_on from kb_duties where article_id = ${a.id}`).map((x) => [x.user_id as string, x.due_on as string]));
    const reads = new Map((await sql`select user_id, version, at from kb_reads where article_id = ${a.id}`).map((x) => [x.user_id as string, x]));
    const sees = sight(await loadSections(sql));
    const day = await today(sql);
    const people = (await everyone(sql)).filter((p) => rules.some((m) => m.user_id === p.id || (!m.user_id && (!m.role_id || p.roleIds.includes(m.role_id)))));
    return {
      musts: rules.map((m) => ({ roleId: m.role_id, userId: m.user_id, days: m.days })),
      people: people.map((p) => {
        const [r, dueOn] = [reads.get(p.id), given.get(p.id) ?? null];
        const done = !!r && r.version >= (a.must_version ?? 1);
        return { userId: p.id, state: !sees(p, a.section_id)?.read ? 'closed' : done ? 'read' : dueOn && dueOn < day ? 'late' : 'waiting', dueOn, readAt: done ? r.at.toISOString() : null };
      }),
    };
  });
}
export async function saveMusts(tx: Db, id: string, list: z.output<typeof musts>): Promise<void> {
  const [roles, users] = [[...new Set(list.flatMap((m) => m.roleId ?? []))], [...new Set(list.flatMap((m) => m.userId ?? []))]];
  const [n] = await tx`select (select count(*) from roles where id = any(${roles}::uuid[])) as roles, (select count(*) from users where id = any(${users}::uuid[]) and status = 'active') as users, (select count(*) from kb_musts where article_id = ${id}) as had`;
  if (n.roles < roles.length) throw bad(tr('Одной из ролей больше нет. Обновите страницу'));
  if (n.users < users.length) throw bad(tr('Кто-то из выбранных больше не работает. Обновите страницу'));
  if (new Set(list.map((m) => `${m.roleId}:${m.userId}`)).size < list.length) throw bad(tr('Одно и то же указано дважды'));
  // Обязательной статья стала сейчас, значит, прочитать нужно нынешнюю редакцию.
  if (!n.had && list.length) await tx`update kb_articles set must_version = version where id = ${id} and version is not null`;
  await tx`delete from kb_musts where article_id = ${id}`;
  if (list.length) await tx`insert into kb_musts ${tx(list.map((m) => ({ article_id: id, role_id: m.roleId, user_id: m.userId, days: m.days })))}`;
}
