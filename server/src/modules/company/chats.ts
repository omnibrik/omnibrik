// Чаты. Сами сообщения, файлы, упоминания и «прочитано» ведёт обсуждение (talk/discuss.ts), здесь только кто в каком чате и список.
// Состав отвечает на всё сразу: сообщения, файлы и поиск спрашивают одну и ту же chat_seats. Права администратора здесь не действуют.
// Если компания решила открыть чаты администратору (chatsOpen), он читает их отдельно, в openRoutes ниже, и только написанное с этого времени.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Choices } from '@crm/shared/choices';
import type { ChatCard, ChatDetail, ChatHit, ChatKind, DeletedChat, OpenChat, OpenChatPage } from '@crm/shared/company';
import { mark, phrase, tr } from '@crm/shared/i18n';
import { levelOf } from '@crm/shared/operations';
import { isAdmin, upOf } from '@crm/shared/rights';
import { me, type SessionUser } from '../../core/access.ts';
import { choiceOf, onChoice, ruleSays } from '../../core/choices.ts';
import { bad, conflict, forbidden, missing } from '../../core/errors.ts';
import { audit, emit, notify } from '../../core/events.ts';
import { byAlphabet } from '../../core/lang.ts';
import { read } from '../../core/read.ts';
import type { Db, Fragment, Sql } from '../../db.ts';
import { loadRules } from '../health/rules.ts';
import { filesOf, registerPlace } from '../talk/discuss.ts';
import { registerSearch } from '../views/search.ts';
import { eraseMessages, loadCompany } from './settings.ts';

const uuid = z.guid('Не найдено');
const one = z.object({ id: uuid });
const name = z.string().trim().min(1, 'Назовите группу').max(100, 'Слишком длинное название');
const userIds = z.array(uuid).max(500);
const none = () => missing(tr('Такого чата нет или вы в нём не участвуете'));

interface ChatRow {
  id: string;
  kind: ChatKind;
  name: string;
  other: string | null;
}
/** Чат глазами участника. Не участник, даже администратор, получает тот же ответ, что и на выдуманный адрес. */
async function openChat(db: Db, u: SessionUser, id: string): Promise<ChatRow> {
  const [c] = await db<ChatRow[]>`select c.id, c.kind, case when c.kind = 'team' then t.name else c.name end as name, (select m.user_id from chat_members m where m.chat_id = c.id and c.kind = 'direct' and m.user_id <> ${u.id}) as other
    from chats c left join teams t on t.id = c.team_id where c.id = ${id} and exists (select 1 from chat_seats s where s.chat_id = c.id and s.user_id = ${u.id})`;
  // Личная переписка ключам и агентам закрыта всегда, остальные чаты по отдельному разрешению.
  if (!c || (u.key && (c.kind === 'direct' || levelOf(u.key, 'chats') === 'none'))) throw none();
  return c;
}
const mine = (db: Db, u: SessionUser, only: string | null = null): Fragment =>
  db`select s.chat_id from chat_seats s join chats k on k.id = s.chat_id where s.user_id = ${u.id} ${only ? db`and s.chat_id = ${only}` : db``} ${u.key ? db`and k.kind <> 'direct'` : db``}` as unknown as Fragment;
const seats = async (db: Db, id: string): Promise<string[]> => (await db<{ user_id: string }[]>`select user_id from chat_seats where chat_id = ${id}`).map((x) => x.user_id);
async function closedWhy(db: Db, c: ChatRow): Promise<string | null> {
  if (c.kind !== 'direct') return null;
  const [x] = await db<{ status: string }[]>`select status from users where id = ${c.other}`;
  if (x?.status === 'active') return null;
  return x?.status === 'blocked' ? tr('Вход этому человеку сейчас закрыт, и сообщение он не прочитает. Прошлые сообщения остаются') : tr('Этот человек больше не работает в компании. Написать ему нельзя, а прошлые сообщения остаются');
}
const nameOf = (c: Pick<ChatRow, 'kind' | 'name'>): string => (c.kind === 'all' ? tr('Вся компания') : c.name);

registerPlace('chat_id', 'chats', async (db, u, id) => {
  const c = await openChat(db, u, id);
  const chat = nameOf(c);
  // За группу отвечает тот, кто ею управляет, за чат команды её руководитель. В личном чате главных нет.
  const [{ heads }] = await db<{ heads: boolean }[]>`select exists (select 1 from chat_members m where m.chat_id = ${id} and m.user_id = ${u.id} and m.admin) or exists (select 1 from chats k join teams t on t.id = k.team_id where k.id = ${id} and t.lead_id = ${u.id}) as heads`;
  return {
    id, column: 'chat_id', heads, link: `/company/chats/${id}`, notice: 'chat', subscribes: false, closed: await closedWhy(db, c),
    called: (who) => (c.kind === 'direct' ? phrase('{who} пишет вам', { who }) : phrase('{who} упоминает вас в чате «{chat}»', { who, chat })),
    fresh: (who) => phrase('{who} пишет вам', { who }),
    viewers: async (d, ids) => { const now = await seats(d, id); return new Set(ids.filter((x) => now.includes(x))); },
    // О каждом сообщении общего чата не сообщаем: для этого есть число у чата. Личное сообщение пропустить нельзя.
    tell: async (d) => (c.kind === 'direct' ? seats(d, id) : []),
    live: (d) => seats(d, id),
  };
});

/** Чаты человека одним запросом: последнее сообщение, непрочитанное, позвали ли. */
async function listChats(db: Db, u: SessionUser, only: string | null = null): Promise<ChatCard[]> {
  const list = await db`with mine as materialized (${mine(db, u, only)})
    select c.id, c.kind, case when c.kind = 'team' then t.name else c.name end as name, c.created_at,
      (select m.user_id from chat_members m where m.chat_id = c.id and c.kind = 'direct' and m.user_id <> ${u.id}) as other,
      (select count(*) from chat_seats x where x.chat_id = c.id) as people, s.follows, l.created_at as last_at, l.text as last_text, l.user_id as last_user, l.files as last_files, n.unread, n.called
    from mine join chats c on c.id = mine.chat_id left join teams t on t.id = c.team_id
    left join talk_state s on s.chat_id = c.id and s.user_id = ${u.id}
    left join lateral (select m.created_at, m.text, m.user_id, exists (select 1 from talk_files f where f.message_id = m.id) as files from talk_messages m where m.chat_id = c.id and m.deleted_at is null order by m.created_at desc, m.id desc limit 1) l on true
    left join lateral (select count(*) as unread, coalesce(bool_or(exists (select 1 from jsonb_array_elements(x.mentions) e where e ->> 'id' = any(${[u.id, ...u.roleIds, ...upOf(u.access)]}))), false) as called
      from (select m.mentions from talk_messages m where m.chat_id = c.id and m.deleted_at is null and m.user_id <> ${u.id} and m.created_at > coalesce(s.seen_at, '-infinity') order by m.created_at desc limit 100) x) n on true
    where c.kind <> 'direct' or l.created_at is not null or c.created_by = ${u.id}
    order by coalesce(l.created_at, c.created_at) desc, c.id`;
  return list.map((c) => ({
    id: c.id, kind: c.kind, name: c.kind === 'all' ? '' : c.name, userId: c.other, people: c.people, lastAt: c.last_at?.toISOString() ?? null, lastText: c.last_text ? String(c.last_text).slice(0, 160) : c.last_files ? tr('Файл') : '',
    lastUserId: c.last_user, unread: c.unread, called: c.called, muted: c.follows === false,
  }));
}
/** Сколько чатов ждут внимания: число у пункта меню. Без звука не считаются, если человека в них не позвали. */
export async function unreadChats(db: Db, u: SessionUser): Promise<number> {
  return (await listChats(db, u)).filter((c) => c.unread && (!c.muted || c.called)).length;
}

const tellChats = async (tx: Db, ids: string[]) => { if (ids.length) await emit(tx, 'push', { userIds: [...new Set(ids)], topic: 'chats' }); };

/** Кого можно позвать: только работающих людей. */
async function needPeople(tx: Db, ids: string[]): Promise<string[]> {
  const list = [...new Set(ids)];
  const found = await tx`select id from users where id = any(${list}::uuid[]) and status = 'active' and kind = 'person'`;
  if (found.length < list.length) throw bad(tr('Кто-то из выбранных больше не работает. Обновите страницу'));
  return list;
}
/** Группа под замком. manages: свой администратор группы, а если его не осталось, любой участник. leads: только сам администратор группы. */
async function lockGroup(tx: Db, u: SessionUser, id: string): Promise<{ name: string; manages: boolean; leads: boolean }> {
  const c = await openChat(tx, u, id);
  if (c.kind !== 'group') throw forbidden(tr('Состав этого чата меняется сам, вместе с командой'));
  const [held] = await tx`select 1 from chats where id = ${id} and closed_at is null for update`;
  if (!held) throw none();
  const admins = await tx<{ user_id: string }[]>`select m.user_id from chat_members m join chat_seats s on s.chat_id = m.chat_id and s.user_id = m.user_id where m.chat_id = ${id} and m.admin`;
  const leads = admins.some((a) => a.user_id === u.id);
  return { name: c.name, manages: !admins.length || leads, leads };
}
const needManager = (g: { manages: boolean }) => { if (!g.manages) throw forbidden(tr('Менять группу может тот, кто её создал')); };

const like = (w: string) => `%${w.replace(/[\\%_]/g, '\\$&')}%`;
/** Сообщения только тех чатов, где человек участвует сейчас. */
export async function searchChats(db: Db, u: SessionUser, words: string[], limit: number, chatId: string | null = null): Promise<ChatHit[]> {
  const long = words.filter((w) => [...w].length >= 2);
  if (!long.length) return [];
  const list = await db`select m.id, m.chat_id, m.user_id, m.text, m.created_at, c.kind, case when c.kind = 'team' then t.name else c.name end as name, o.name as other
    from talk_messages m join chats c on c.id = m.chat_id left join teams t on t.id = c.team_id left join chat_members x on x.chat_id = c.id and c.kind = 'direct' and x.user_id <> ${u.id} left join users o on o.id = x.user_id
    where m.deleted_at is null and m.chat_id is not null and m.chat_id in (${mine(db, u, chatId)})
      and ${long.map((w, i) => db`${i ? db` and ` : db``}rough_text(m.text) like '%' || replace(replace(replace(rough_text(${w}), '\\', '\\\\'), '%', '\\%'), '_', '\\_') || '%' and m.text ilike ${like(w)}`)}
    order by m.created_at desc limit ${limit}`;
  return list.map((m) => ({ id: m.id, chatId: m.chat_id, chat: m.kind === 'direct' ? (m.other ?? '') : nameOf(m as never), userId: m.user_id, text: cut(m.text, long[0]), at: m.created_at.toISOString() }));
}
const cut = (text: string, w: string): string => {
  const found = text.toLowerCase().indexOf(w.toLowerCase());
  // Отрывок начинается с целого слова, если рядом есть пробел.
  const near = Math.max(0, found - 40);
  const space = near && text.slice(near, found).search(/\s/);
  const at = space > 0 ? near + space + 1 : near;
  return `${at ? '…' : ''}${text.slice(at, at + 160).replace(/\s+/g, ' ')}${text.length > at + 160 ? '…' : ''}`;
};
registerSearch({
  kind: 'chats', title: mark('Сообщения в чатах'),
  find: async (db, user, words, limit) => (await searchChats(db, user, words, limit)).map((m) => ({ id: m.id, title: m.text, about: m.chat, link: `/company/chats/${m.chatId}?m=${m.id}`, icon: 'message-circle' })),
});

// ——— Удалённые группы ———

/** Удалить группу целиком может тот, кому это разрешила компания. Чужую группу не видит и администратор, поэтому удаляет он только свою. */
const mayDelete = (rule: Choices['groupDelete'], u: SessionUser, leads: boolean): boolean => rule !== 'nobody' && (isAdmin(u.access) || (rule === 'owner' && leads));
/** Вернуть её могут те же люди и тот, кто удалил, даже если правило с тех пор поменяли. */
const restorable = (db: Db, u: SessionUser): Fragment =>
  db`c.kind = 'group' and c.closed_at is not null and (c.closed_by = ${u.id} or exists (select 1 from chat_members m where m.chat_id = c.id and m.user_id = ${u.id} and (m.admin or ${isAdmin(u.access)})))` as unknown as Fragment;

function trashRoutes(app: FastifyInstance): void {
  const { sql } = app;
  app.get('/chats/deleted', async (req): Promise<DeletedChat[]> => {
    const u = me(req);
    const { trash } = (await loadRules(sql)).keep;
    const list = await sql`select c.id, c.name, c.closed_at, c.closed_by, c.closed_at + make_interval(days => ${trash}) as until, (select count(*) from chat_members m where m.chat_id = c.id) as people
      from chats c where ${restorable(sql, u)} order by c.closed_at desc limit 200`;
    return list.map((c) => ({ id: c.id, name: c.name, people: Number(c.people), deletedAt: c.closed_at.toISOString(), deletedBy: c.closed_by, until: c.until.toISOString() }));
  });
  app.delete('/chats/:id', async (req) => {
    const u = me(req);
    const { id } = read(one, req.params);
    await sql.begin(async (tx) => {
      const g = await lockGroup(tx, u, id);
      const rule = await choiceOf(tx, 'groupDelete');
      if (!mayDelete(rule, u, g.leads)) throw ruleSays(u.access, 'groupDelete', rule === 'nobody' ? 'Группу удалить нельзя, из неё можно только выйти' : rule === 'admin' ? 'Группу удаляет администратор, который в ней участвует' : 'Группу удаляет тот, кто её ведёт, или администратор, который в ней участвует');
      const people = await seats(tx, id);
      await tx`update chats set closed_at = now(), closed_by = ${u.id} where id = ${id}`;
      await audit(tx, { userId: u.id, action: 'delete', entity: 'chat', entityId: id, title: g.name, data: { people: people.length } });
      await notify(tx, people.filter((x) => x !== u.id), phrase('{who} удаляет группу «{chat}» вместе с перепиской', { who: u.name, chat: g.name }), '/company/chats', 'chat');
      await tellChats(tx, people);
    });
    return { ok: true };
  });
  app.post('/chats/:id/restore', async (req) => {
    const u = me(req);
    const { id } = read(one, req.params);
    await sql.begin(async (tx) => {
      const [c] = await tx<{ name: string }[]>`select c.name from chats c where c.id = ${id} and ${restorable(tx, u)} for update of c`;
      if (!c) {
        if ((await tx`select 1 from chat_seats where chat_id = ${id} and user_id = ${u.id}`).length) throw conflict(tr('Эту группу уже вернули'));
        throw missing(tr('Такой удалённой группы нет, или вернуть её может другой человек'));
      }
      await tx`update chats set closed_at = null, closed_by = null where id = ${id}`;
      await audit(tx, { userId: u.id, action: 'restore', entity: 'chat', entityId: id, title: c.name });
      const people = await seats(tx, id);
      await notify(tx, people.filter((x) => x !== u.id), phrase('{who} возвращает группу «{chat}»', { who: u.name, chat: c.name }), `/company/chats/${id}`, 'chat');
      await tellChats(tx, [u.id, ...people]);
    });
    return { ok: true };
  });
}

/** Срок корзины вышел: переписка стирается насовсем порциями, последней уходит сама группа. */
export async function eraseGroups(sql: Sql, limit = 2000): Promise<void> {
  const { trash } = (await loadRules(sql)).keep;
  for (;;) {
    const more = await sql.begin(async (tx) => {
      const [c] = await tx<{ id: string }[]>`select id from chats where kind = 'group' and closed_at < now() - make_interval(days => ${trash}) order by closed_at limit 1 for update skip locked`;
      if (!c) return false;
      const ids = (await tx<{ id: string }[]>`select id from talk_messages where chat_id = ${c.id} limit ${limit}`).map((m) => m.id);
      if (ids.length) await eraseMessages(tx, ids);
      if (ids.length < limit) await tx`delete from chats where id = ${c.id}`;
      return true;
    });
    if (!more) return;
  }
}

let erased = 0;
export async function groupsTick(sql: Sql): Promise<void> {
  if (Date.now() - erased < 600_000) return;
  erased = Date.now();
  await eraseGroups(sql);
}

// ——— Чаты, открытые администратору ———

onChoice('chatsOpen', async (tx, now, _before, userId) => {
  if (now) await tx`insert into chats_open (by_id) values (${userId}) on conflict do nothing`;
  else await tx`update chats_open set until_at = now() where until_at is null`;
  // Узнать об этом должен каждый, и до того, как напишет следующее сообщение.
  const people = await tx<{ id: string }[]>`select id from users where status = 'active' and kind = 'person'`;
  await notify(tx, people.map((p) => p.id), now ? phrase('С этого времени администратор может читать чаты и группы. Написанное раньше ему закрыто') : phrase('Администратор больше не может читать чаты и группы'), '/company/chats', 'system');
  await emit(tx, 'push', { userIds: 'all', topic: 'chats' });
});
const openSince = async (db: Db): Promise<string | null> =>
  (await choiceOf(db, 'chatsOpen')) ? ((await db<{ from_at: Date }[]>`select from_at from chats_open where until_at is null`)[0]?.from_at.toISOString() ?? null) : null;
/** Написано, пока чаты были открыты и люди об этом знали. */
const inOpen = (db: Db): Fragment => db`exists (select 1 from chats_open o where m.created_at >= o.from_at and (o.until_at is null or m.created_at < o.until_at))` as unknown as Fragment;

async function needOpen(db: Db, u: SessionUser): Promise<void> {
  // Ключам и агентам чужая переписка не открывается никогда.
  if (u.key || !isAdmin(u.access)) throw forbidden();
  if (!(await choiceOf(db, 'chatsOpen'))) throw ruleSays(u.access, 'chatsOpen', 'Чаты читают только их участники');
}
function openRoutes(app: FastifyInstance): void {
  const { sql } = app;
  const fresh = { config: { fresh: true } };
  // Удалённую группу здесь видно, пока она в корзине: иначе удалением прятали бы написанное, о котором люди знали, что его читают.
  const peopleOf = sql`case when c.kind = 'group' then array(select m.user_id from chat_members m where m.chat_id = c.id limit 200) else array(select s.user_id from chat_seats s where s.chat_id = c.id limit 200) end`;
  app.get('/chats/open', fresh, async (req): Promise<OpenChat[]> => {
    const u = me(req);
    await needOpen(sql, u);
    await audit(sql, { userId: u.id, action: 'view_chat', entity: 'chat', title: tr('Список чатов сотрудников') });
    const list = await sql`select c.id, c.kind, case when c.kind = 'team' then t.name else c.name end as name, x.n, x.last_at, ${peopleOf} as people
      from chats c left join teams t on t.id = c.team_id join lateral (select count(*) as n, max(m.created_at) as last_at from talk_messages m where m.chat_id = c.id and m.deleted_at is null and ${inOpen(sql)}) x on x.n > 0 order by x.last_at desc limit 500`;
    return list.map((c) => ({ id: c.id, kind: c.kind, name: nameOf(c as never), userIds: c.people, lastAt: c.last_at.toISOString(), messages: Number(c.n) }));
  });
  app.get('/chats/open/:id', fresh, async (req): Promise<OpenChatPage> => {
    const u = me(req);
    await needOpen(sql, u);
    const { id } = read(one, req.params);
    const { before } = read(z.object({ before: uuid.optional() }), req.query);
    const [c] = await sql`select c.id, c.kind, case when c.kind = 'team' then t.name else c.name end as name, ${peopleOf} as people from chats c left join teams t on t.id = c.team_id where c.id = ${id}`;
    if (!c) throw missing(tr('Такого чата нет'));
    const list = await sql`select m.id, m.user_id, m.text, m.created_at from talk_messages m where m.chat_id = ${id} and m.deleted_at is null and ${inOpen(sql)}
      ${before ? sql`and (m.created_at, m.id) < (select x.created_at, x.id from talk_messages x where x.id = ${before} and x.chat_id = ${id})` : sql``} order by m.created_at desc, m.id desc limit ${PAGE + 1}`;
    const page = list.slice(0, PAGE).reverse();
    const people = await sql<{ name: string }[]>`select name from users where id = any(${c.people}::uuid[]) order by name limit 5`;
    // В журнале каждое чтение: кто, когда, какой чат и сколько сообщений увидел.
    await audit(sql, { userId: u.id, action: 'view_chat', entity: 'chat', entityId: id, title: c.kind === 'direct' ? people.map((p) => p.name).join(', ') : nameOf(c as never), data: { messages: page.length } });
    const files = await filesOf(sql, 'talk_files', page.map((m) => m.id as string));
    return { chat: { id: c.id, kind: c.kind, name: nameOf(c as never), userIds: c.people }, messages: page.map((m) => ({ id: m.id, userId: m.user_id, text: m.text, files: (files.get(m.id) ?? []).map((f) => f.name), at: m.created_at.toISOString() })), more: list.length > PAGE };
  });
}
const PAGE = 100;

export default async function chats(app: FastifyInstance) {
  const { sql } = app;
  openRoutes(app);
  trashRoutes(app);

  app.get('/chats', async (req): Promise<ChatCard[]> => listChats(sql, me(req)));
  app.get('/chats/search', async (req): Promise<ChatHit[]> => {
    const { q, chat } = read(z.object({ q: z.string().trim().max(200).default(''), chat: uuid.optional() }), req.query);
    return searchChats(sql, me(req), [...new Set(q.split(/\s+/).filter(Boolean))].slice(0, 5), 40, chat ?? null);
  });
  app.get('/chats/:id', async (req): Promise<ChatDetail> => {
    const u = me(req);
    const c = await openChat(sql, u, read(one, req.params).id);
    const members = await sql<{ user_id: string; admin: boolean }[]>`select s.user_id, coalesce(m.admin, false) as admin from chat_seats s join users x on x.id = s.user_id left join chat_members m on m.chat_id = s.chat_id and m.user_id = s.user_id where s.chat_id = ${c.id} order by x.name ${byAlphabet(sql)}`;
    const admins = members.filter((m) => m.admin);
    const leads = admins.some((m) => m.user_id === u.id);
    const [card] = await listChats(sql, u, c.id);
    const { keepMonths, taskProcessId } = await loadCompany(sql);
    return {
      ...(card ?? { id: c.id, kind: c.kind, name: c.kind === 'all' ? '' : c.name, userId: c.other, people: members.length, lastAt: null, lastText: '', lastUserId: null, unread: 0, called: false, muted: false }),
      members: members.map((m) => ({ userId: m.user_id, admin: m.admin })), manages: c.kind === 'group' && (!admins.length || leads),
      removable: c.kind === 'group' && mayDelete(await choiceOf(sql, 'groupDelete'), u, leads) ? (await loadRules(sql)).keep.trash : null,
      closed: await closedWhy(sql, c), openSince: await openSince(sql), keepMonths, taskProcessId,
    };
  });

  /** Личный чат с человеком: находит прежний или заводит новый. */
  app.post('/chats/direct', async (req) => {
    const u = me(req);
    const { userId } = read(z.object({ userId: uuid }), req.body);
    if (userId === u.id) throw bad(tr('Это вы сами. Выберите другого человека'));
    return sql.begin(async (tx) => {
      const pair = [u.id, userId].sort().join(':');
      const [old] = await tx<{ id: string }[]>`select id from chats where pair = ${pair}`;
      if (old) return { id: old.id };
      await needPeople(tx, [userId]);
      const [made] = await tx<{ id: string }[]>`insert into chats (kind, pair, created_by) values ('direct', ${pair}, ${u.id}) on conflict (pair) do nothing returning id`;
      const [chat] = made ? [made] : await tx<{ id: string }[]>`select id from chats where pair = ${pair}`;
      await tx`insert into chat_members ${tx([u.id, userId].map((user_id) => ({ chat_id: chat.id, user_id })))} on conflict do nothing`;
      return { id: chat.id };
    });
  });

  app.post('/chats', async (req) => {
    const u = me(req);
    const b = read(z.object({ name, userIds }), req.body);
    return sql.begin(async (tx) => {
      const others = (await needPeople(tx, b.userIds)).filter((id) => id !== u.id);
      const [chat] = await tx<{ id: string }[]>`insert into chats (kind, name, created_by) values ('group', ${b.name}, ${u.id}) returning id`;
      await tx`insert into chat_members ${tx([u.id, ...others].map((user_id) => ({ chat_id: chat.id, user_id, admin: user_id === u.id })))}`;
      await notify(tx, others, phrase('{who} добавляет вас в группу «{chat}»', { who: u.name, chat: b.name }), `/company/chats/${chat.id}`, 'chat');
      await tellChats(tx, [u.id, ...others]);
      return { id: chat.id };
    });
  });
  app.patch('/chats/:id', async (req) => {
    const u = me(req);
    const { id } = read(one, req.params);
    const b = read(z.object({ name }), req.body);
    await sql.begin(async (tx) => {
      needManager(await lockGroup(tx, u, id));
      await tx`update chats set name = ${b.name} where id = ${id}`;
      await tellChats(tx, await seats(tx, id));
    });
    return { ok: true };
  });
  /** Позвать может любой участник: группу собирают вместе. */
  app.post('/chats/:id/members', async (req) => {
    const u = me(req);
    const { id } = read(one, req.params);
    const b = read(z.object({ userIds: userIds.min(1, 'Выберите людей') }), req.body);
    await sql.begin(async (tx) => {
      const g = await lockGroup(tx, u, id);
      const list = await needPeople(tx, b.userIds);
      const added = await tx<{ user_id: string }[]>`insert into chat_members ${tx(list.map((user_id) => ({ chat_id: id, user_id })))} on conflict do nothing returning user_id`;
      await notify(tx, added.map((x) => x.user_id), phrase('{who} добавляет вас в группу «{chat}»', { who: u.name, chat: g.name }), `/company/chats/${id}`, 'chat');
      await tellChats(tx, await seats(tx, id));
    });
    return { ok: true };
  });
  app.delete('/chats/:id/members/:userId', async (req) => {
    const u = me(req);
    const { id, userId } = read(one.extend({ userId: uuid }), req.params);
    await sql.begin(async (tx) => {
      const g = await lockGroup(tx, u, id);
      if (userId !== u.id) needManager(g);
      const [gone] = await tx`delete from chat_members where chat_id = ${id} and user_id = ${userId} returning 1`;
      if (!gone) throw missing(tr('Этого человека в группе уже нет'));
      await tellChats(tx, [userId, ...(await seats(tx, id))]);
    });
    return { ok: true };
  });
}
