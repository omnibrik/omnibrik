// Что сотрудник ещё не видел во «Входящих», его привычки (клавиша, звук, уведомление браузера) и кому подать звук.
// «Прочитано» здесь личное, клиент о нём не узнаёт. Отметка для клиента это POST /inbox/:id/read в acts.ts.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { tr } from '@crm/shared/i18n';
import { fileWords, type ClientAlert, type InboxHabits, type InboxUnread } from '@crm/shared/talk';
import { me, needInbox, type SessionUser } from '../../core/access.ts';
import { UNSURE } from '../../core/channels.ts';
import { loadChoices } from '../../core/choices.ts';
import { missing } from '../../core/errors.ts';
import { emit } from '../../core/events.ts';
import { read } from '../../core/read.ts';
import type { Db, Fragment } from '../../db.ts';
import { coverRoutes } from '../../core/coverage.ts';
import { atomic } from '../engine/run.ts';
import { addressCover } from '../guard/address.ts';
import { dialogsSql, openDialog } from './dialogs.ts';
import { filesOf } from './discuss.ts';

const uuid = z.guid('Не найдено');
const one = z.object({ id: uuid });
const MOST = 100;

/**
 * Куски запроса по диалогам (таблица d). Диалог новый, если клиент написал после того, как человек его видел, и отвечать на него этому человеку:
 * он ведёт диалог, или его не ведёт никто. Условия в объекте: сами по себе await выполнил бы их как запрос.
 */
export function freshSql(db: Db, u: SessionUser): { join: Fragment; since: Fragment; fresh: Fragment } {
  const since = db`coalesce(r.seen_at, (select coalesce(p.since, x.created_at) from users x left join inbox_people p on p.user_id = x.id where x.id = ${u.id}))` as unknown as Fragment;
  return {
    join: db`left join dialog_reads r on r.dialog_id = d.id and r.user_id = ${u.id}` as unknown as Fragment, since,
    fresh: db`(coalesce(r.marked, false) or (d.status = 'open' and (d.assignee_id = ${u.id} or d.assignee_id is null) and coalesce(d.in_at > ${since}, false)))` as unknown as Fragment,
  };
}

export interface Extra {
  unread: number;
  marked: boolean;
  failed: boolean;
  unsure?: boolean;
  until: string | null;
  newFrom: string | null;
}
/** То, что в диалоге зависит от смотрящего, и отметки, которые нужны только списку. */
export async function extrasOf(db: Db, u: SessionUser, ids: string[]): Promise<Map<string, Extra>> {
  if (!ids.length) return new Map();
  const { join, since, fresh } = freshSql(db, u);
  const list = await db<{ id: string; fresh: boolean; marked: boolean; unsure: boolean | null; until: Date | null; n: number; first: string | null }[]>`select q.*, coalesce(x.n, 0) as n, x.first from (
      select d.id, ${fresh} as fresh, coalesce(r.marked, false) as marked, ${since} as since, (select bool_and(coalesce(m.why ->> 'text', m.error, '') ilike ${`%${UNSURE.source}%`}) from client_messages m where m.dialog_id = d.id and m.status = 'failed' and m.removed_at is null) as unsure,
        case when d.status = 'open' and d.waiting_since is not null then (select c.until from contacts c where c.dialog_id = d.id order by c.last_in_at desc nulls last limit 1) end as until
      from dialogs d ${join} where d.id = any(${ids}::uuid[])) q
    left join lateral (select count(*)::int as n, (array_agg(m.id order by m.at, m.id))[1] as first from (select id, at from client_messages where dialog_id = q.id and incoming and created_at > q.since order by created_at limit ${MOST}) m) x on q.fresh`;
  return new Map(list.map((x) => [x.id, { unread: x.fresh ? Math.max(x.n, x.marked ? 0 : 1) : 0, marked: x.marked, failed: x.unsure !== null, ...(x.unsure ? { unsure: true } : {}), until: x.until?.toISOString() ?? null, newFrom: x.first }]));
}
export const NOTHING: Extra = { unread: 0, marked: false, failed: false, until: null, newFrom: null };

/** Человек видел всё до этого сообщения. null: наоборот, вернуться к диалогу позже. true: что-то изменилось. */
export async function markSeen(tx: Db, userId: string, dialogId: string, upTo: string | null): Promise<boolean> {
  const rows = upTo === null
    ? await tx`insert into dialog_reads (dialog_id, user_id, marked) values (${dialogId}, ${userId}, true) on conflict (user_id, dialog_id) do update set marked = true where not dialog_reads.marked returning 1`
    : await tx`insert into dialog_reads (dialog_id, user_id, seen_at) select dialog_id, ${userId}, created_at from client_messages where id = ${upTo} and dialog_id = ${dialogId}
        on conflict (user_id, dialog_id) do update set seen_at = greatest(dialog_reads.seen_at, excluded.seen_at), marked = false where dialog_reads.marked or dialog_reads.seen_at is null or dialog_reads.seen_at < excluded.seen_at returning 1`;
  // Уведомление «Написал клиент» своё дело сделало: иначе о следующем сообщении колокольчик промолчит.
  const told = upTo === null ? [] : await tx`update notifications set read_at = now() where user_id = ${userId} and kind = 'client' and link = ${`/inbox/${dialogId}`} and read_at is null returning id`;
  if (told.length) await emit(tx, 'push', { userIds: [userId], topic: 'notifications' });
  if (rows.length) await emit(tx, 'push', { userIds: [userId], topic: `seen:${dialogId}` });
  return rows.length > 0;
}
/** Сам ответил, значит всё прочитал. */
export async function seenAll(tx: Db, userId: string, dialogId: string): Promise<void> {
  const [last] = await tx<{ id: string }[]>`select id from client_messages where dialog_id = ${dialogId} order by created_at desc, id desc limit 1`;
  if (last) await markSeen(tx, userId, dialogId, last.id);
}

/** Звук и уведомление браузера: тем же людям, кому идёт «Написал клиент». Отказался от этих уведомлений: молчим. */
export async function ring(tx: Db, userIds: string[], messageId: string): Promise<void> {
  const list = userIds.length ? await tx<{ id: string }[]>`select u.id from users u where u.id = any(${userIds}::uuid[]) and (not ('client' = any(u.muted)) or exists (select 1 from settings where key = 'notices' and value -> 'must' ? 'client'))` : [];
  if (list.length) await emit(tx, 'push', { userIds: list.map((x) => x.id), topic: `client:${messageId}` });
}

async function habitsOf(db: Db, userId: string): Promise<InboxHabits> {
  const [own] = await db<{ enter: InboxHabits['enter'] | null; sound: boolean | null; popup: boolean | null }[]>`select enter, sound, popup from inbox_people where user_id = ${userId}`;
  const rules = await loadChoices(db);
  return { enter: own?.enter ?? (rules.replyEnter as InboxHabits['enter']), sound: own?.sound ?? rules.clientSound, popup: own?.popup ?? false };
}

// без перевода: объяснение для разработчика
coverRoutes([{ none: 'Личное удобство на экране: клавиша, звук и уведомления браузера. На работу компании не влияет' }, 'PUT /inbox/mine'], [{ op: 'dialogs.change' }, 'PUT /inbox/:id/seen', 'POST /inbox/seen']);

export default async function unread(app: FastifyInstance) {
  const { sql } = app;

  app.get('/inbox/unread', async (req): Promise<InboxUnread> => {
    const u = needInbox(req);
    const { join, since } = freshSql(sql, u);
    const { where } = dialogsSql(sql, u);
    // Два счёта вместо одного с «или»: так каждому хватает своего указателя, а спрашивает об этом каждая открытая страница.
    const [n] = await sql<InboxUnread[]>`select ((select count(*) from dialogs d ${join} where ${where} and d.status = 'open' and (d.assignee_id = ${u.id} or d.assignee_id is null) and d.in_at > ${since} and not coalesce(r.marked, false))
      + (select count(*) from dialog_reads r join dialogs d on d.id = r.dialog_id where r.user_id = ${u.id} and r.marked and ${where}))::int as unread`;
    return { unread: n.unread };
  });
  /** upTo: последнее сообщение, которое было на экране. null: отметить непрочитанным. */
  app.put('/inbox/:id/seen', async (req) => {
    const u = needInbox(req);
    const { upTo } = read(z.object({ upTo: uuid.nullable() }), req.body);
    return atomic(sql, async (tx) => {
      const d = await openDialog(tx, u, read(one, req.params).id);
      if (upTo && !(await tx`select 1 from client_messages where id = ${upTo} and dialog_id = ${d.id}`).length) throw missing('Такого сообщения в диалоге нет');
      return { changed: await markSeen(tx, u.id, d.id, upTo) };
    });
  });
  /** Прочитать всё разом, например после отпуска. */
  app.post('/inbox/seen', async (req) => {
    const u = needInbox(req);
    await atomic(sql, async (tx) => {
      await tx`insert into inbox_people (user_id) values (${u.id}) on conflict (user_id) do update set since = now()`;
      await tx`delete from dialog_reads where user_id = ${u.id}`;
      await emit(tx, 'push', { userIds: [u.id], topic: 'seen' });
    });
    return { ok: true };
  });

  // Поле ввода общее с обсуждениями внутри, поэтому клавишу спрашивают и те, кому «Входящие» закрыты.
  app.get('/inbox/mine', async (req): Promise<InboxHabits> => habitsOf(sql, me(req).id));
  /** null: как решила компания. */
  app.put('/inbox/mine', async (req): Promise<InboxHabits> => {
    const u = me(req);
    const b = read(z.object({ enter: z.enum(['ctrl', 'enter']).nullable(), sound: z.boolean().nullable(), popup: z.boolean().nullable() }).partial(), req.body);
    return sql.begin(async (tx) => {
      await tx`insert into inbox_people (user_id, since) select id, created_at from users where id = ${u.id} on conflict do nothing`;
      for (const k of ['enter', 'sound', 'popup'] as const) if (b[k] !== undefined) await tx`update inbox_people set ${tx({ [k]: b[k] })} where user_id = ${u.id}`;
      return habitsOf(tx, u.id);
    }) as Promise<InboxHabits>;
  });
  app.get('/inbox/alerts/:id', async (req): Promise<ClientAlert> => {
    const u = needInbox(req);
    const { id } = read(one, req.params);
    const [m] = await sql<{ dialog_id: string; no: number; name: string; text: string; channel: string; kind: string; unsure: boolean; removed: boolean }[]>`select m.dialog_id, d.no, d.name, left(m.text, 200) as text, c.channel, m.kind, coalesce((m.call ->> 'unsure')::boolean, false) as unsure, m.removed_at is not null as removed
      from client_messages m join contacts c on c.id = m.contact_id join dialogs d on d.id = m.dialog_id where m.id = ${id} and m.incoming and ${dialogsSql(sql, u).where}`;
    if (!m) throw missing('Такого сообщения нет');
    return { dialogId: m.dialog_id, name: (await addressCover(sql, u)).dialog(m), text: m.removed ? '' : m.text.replace(/\s+/g, ' ').trim() || (m.unsure ? tr('Звонок. Чем закончился, неизвестно') : m.kind === 'call' ? tr('Пропущенный звонок') : fileWords((await filesOf(sql, 'client_files', [id])).get(id) ?? [])), channel: m.channel };
  });
}
