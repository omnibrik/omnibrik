// Обсуждение внутри: сообщения о заявке или строке базы. Видят его ровно те, кто видит сам объект, это проверяется на каждый запрос.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type postgres from 'postgres';
import { z } from 'zod';
import { REACTION_IDS, type Reaction, type ReactionKind } from '@crm/shared/company';
import { phrase, type Phrase } from '@crm/shared/i18n';
import type { NoticeKind } from '@crm/shared/notices';
import type { Choices } from '@crm/shared/choices';
import { baseGrant, inScope, isAdmin, owns } from '@crm/shared/rights';
import { findMentions, type Mention, type MentionOptions, type Talk, type TalkFile, type TalkMessage } from '@crm/shared/talk';
import { read } from '../../core/read.ts';
import { loadUser, me, type SessionUser } from '../../core/access.ts';
import { loadChoices, ruleSays } from '../../core/choices.ts';
import { bad, conflict, forbidden, missing } from '../../core/errors.ts';
import { audit, emit, notify } from '../../core/events.ts';
import { companyToday } from '../../core/lang.ts';
import type { Db } from '../../db.ts';
import { openRow } from '../bases/common.ts';
import { fileSeers, mayUseFiles } from '../bases/files.ts';
import { People } from '../engine/people.ts';
import { requestSight, seesSql } from '../engine/read.ts';

const PAGE = 100;
const uuid = z.guid('Не найдено');
const one = z.object({ id: uuid });
const message = z.object({
  text: z.string().trim().max(10_000, 'Слишком длинное сообщение').default(''), files: z.array(uuid).max(20, 'Не больше 20 файлов').default([]), replyTo: uuid.nullish(),
  /** Кого выбрали в подсказке: нужно, только если имена совпадают. */
  mentions: z.array(z.object({ kind: z.enum(['user', 'role', 'team']), id: uuid })).max(50).default([]),
});
type NewTalk = z.infer<typeof message>;

/** Место, где идёт разговор: заявка, строка, чат, объявление. */
export interface Place {
  id: string;
  /** Колонка этого места в talk_messages и talk_state. */
  column: 'request_id' | 'row_id' | 'chat_id' | 'news_id';
  link: string;
  /** Уведомления: человека позвали через @ и в разговоре новое сообщение. */
  called: (who: string) => Phrase;
  fresh: (who: string) => Phrase;
  notice: NoticeKind;
  /** Кто из этих людей видит место прямо сейчас: по нынешним правам, а не по списку подписчиков. */
  viewers: (db: Db, ids: string[]) => Promise<Set<string>>;
  /** Кому сообщать о каждом сообщении. Отписавшихся уберём сами. */
  tell: (db: Db) => Promise<string[]>;
  /** Кому обновить экран. Нет значения: всем, тема выдаёт только id. */
  live?: (db: Db) => Promise<string[]>;
  /** Кто написал или кого позвали, тот подписан. Нет: на это место не подписываются, его только заглушают. */
  subscribes: boolean;
  /** Почему сюда нельзя писать. */
  closed?: string | null;
  /** Отвечает ли вошедший за это место: за процесс, строку, группу, объявление. */
  heads: boolean;
}
type Opener = (db: Db, u: SessionUser, id: string) => Promise<Place>;
const openers = new Map<Place['column'], { path: string; open: Opener }>();
/** Раздел отдаёт обсуждению своё место: /talk/<path>/:id. Чужое место обязано быть неотличимо от несуществующего. */
export const registerPlace = (column: Place['column'], path: string, open: Opener): void => void openers.set(column, { path, open });

const at = (db: Db, p: Pick<Place, 'column' | 'id'>, alias = 'm') => db`${db(alias)}.${db(p.column)} = ${p.id}`;
const one2one = async (ids: string[], sees: (id: string) => Promise<boolean>) => new Set((await Promise.all(ids.map(async (id) => ((await sees(id)) ? id : null)))).filter((id) => id !== null));
const followers = async (db: Db, p: Pick<Place, 'column' | 'id'>) => (await db<{ user_id: string }[]>`select user_id from talk_state m where follows and ${at(db, p)}`).map((x) => x.user_id);

registerPlace('request_id', 'requests', async (db, u, id) => {
  const r = await requestSight(db, u, id);
  if (!r) throw missing('Такой заявки нет или она вам недоступна');
  const about = { no: r.no, title: r.title };
  const [{ process_id }] = await db<{ process_id: string }[]>`select process_id from requests where id = ${id}`;
  return {
    id, column: 'request_id', heads: owns(u.access, process_id), link: `/requests/${id}?tab=talk`, notice: 'talk', subscribes: true,
    called: (who) => phrase('{who} упоминает вас. Заявка № {no} «{title}»', { who, ...about }), fresh: (who) => phrase('{who}: новое сообщение в обсуждении. Заявка № {no} «{title}»', { who, ...about }),
    viewers: (d, ids) => one2one(ids, async (x) => { const v = await loadUser(d, x); return !!v && (await d`select 1 from requests r where r.id = ${id} and ${(await seesSql(d, v)).where}`).length > 0; }),
    tell: (d) => followers(d, { column: 'request_id', id }),
  };
});
registerPlace('row_id', 'rows', async (db, u, id) => {
  const { row, base } = await openRow(db, u, id, 'view');
  const about = { no: row.no, title: base.name };
  return {
    id, column: 'row_id', heads: row.ownerId === u.id, link: `/bases/${row.baseId}?row=${id}&tab=talk`, notice: 'talk', subscribes: true,
    called: (who) => phrase('{who} упоминает вас. Строка № {no} базы «{title}»', { who, ...about }), fresh: (who) => phrase('{who}: новое сообщение в обсуждении. Строка № {no} базы «{title}»', { who, ...about }),
    viewers: (d, ids) => one2one(ids, async (x) => { const v = await loadUser(d, x); return !!v && inScope(v.access, baseGrant(v.access, row.baseId).view, row.ownerId, row.teamId); }),
    // Ответственный за строку узнаёт о сообщениях, пока не отпишется.
    tell: async (d) => [...(await followers(d, { column: 'row_id', id })), ...(row.ownerId ? [row.ownerId] : [])],
  };
});
export async function openPlace(db: Db, u: SessionUser, column: Place['column'], id: string): Promise<Place> {
  return openers.get(column)!.open(db, u, id);
}
const COLUMNS: Place['column'][] = ['request_id', 'row_id', 'chat_id', 'news_id'];
/** Место сообщения. Закрытое место неотличимо от несуществующего сообщения. */
const placeOf = (db: Db, u: SessionUser, m: postgres.Row): Promise<Place> => {
  const column = COLUMNS.find((c) => m[c])!;
  return openPlace(db, u, column, m[column]);
};

type Option = Mention & { users: string[] };
/** Все, кого здесь можно упомянуть. Роль и команда попадают сюда, только если объект видит хоть один их сотрудник. */
async function options(db: Db, p: Place): Promise<{ options: Option[]; others: Mention[] }> {
  const people = await People.load(db, companyToday());
  const active = [...people.list.values()].filter((x) => x.active);
  const seen = await p.viewers(db, active.map((x) => x.id));
  const inside = active.filter((x) => seen.has(x.id));
  const roles = await db<{ id: string; name: string }[]>`select id, name from roles order by position, name`;
  const teams = await db<{ id: string; name: string }[]>`select id, name from teams where archived_at is null order by name`;
  const group = (kind: 'role' | 'team', x: { id: string; name: string }): Option => ({
    kind, ...x, users: inside.filter((u) => (kind === 'role' ? u.roleIds.includes(x.id) : people.up(u.teamId).includes(x.id))).map((u) => u.id),
  });
  return {
    options: [
      ...inside.map((u): Option => ({ kind: 'user', id: u.id, name: u.name, users: [u.id] })),
      ...[...roles.map((r) => group('role', r)), ...teams.map((t) => group('team', t))].filter((x) => x.users.length),
    ],
    others: active.filter((x) => !seen.has(x.id)).map((x) => ({ kind: 'user', id: x.id, name: x.name })),
  };
}

async function readMentions(db: Db, p: Place, text: string, picked: NewTalk['mentions']): Promise<{ list: Option[]; missed: string[] }> {
  if (!text.includes('@')) return { list: [], missed: [] };
  const known = await options(db, p);
  const list = new Map<string, Option>();
  const missed = new Set<string>();
  for (const { items } of findMentions<Option | Mention>(text, [...known.options, ...known.others])) {
    const inside = items.filter((x): x is Option => 'users' in x);
    const chosen = inside.filter((x) => picked.some((y) => y.kind === x.kind && y.id === x.id));
    for (const x of chosen.length ? chosen : inside) list.set(`${x.kind}:${x.id}`, x);
    if (!inside.length) missed.add(items[0].name);
  }
  return { list: [...list.values()], missed: [...missed] };
}

/** Отмечает место за человеком. follow: ещё и подписывает, если он сам от него не отписался. */
async function mark(db: Db, p: Place, userId: string, o: { follow?: boolean; seen?: boolean }): Promise<void> {
  const follows = o.follow && p.subscribes ? true : null;
  await db`insert into talk_state (user_id, ${db(p.column)}, follows, seen_at) values (${userId}, ${p.id}, ${follows}, ${o.seen ? db`now()` : null})
    on conflict on constraint talk_state_place do update set follows = coalesce(talk_state.follows, excluded.follows), seen_at = coalesce(excluded.seen_at, talk_state.seen_at)`;
}

/** before: кого упоминали до правки, второй раз им не пишем. */
async function announce(tx: Db, p: Place, u: SessionUser, mentions: Option[], fresh: boolean, before: Set<string> = new Set()): Promise<void> {
  const called = [...new Set(mentions.flatMap((m) => m.users))].filter((id) => id !== u.id);
  for (const id of called) await mark(tx, p, id, { follow: true });
  await notify(tx, called.filter((id) => !before.has(id)), p.called(u.name), p.link, 'mention');
  if (!fresh) return;
  const off = new Set((await tx<{ user_id: string }[]>`select user_id from talk_state m where follows = false and ${at(tx, p)}`).map((x) => x.user_id));
  const rest = [...new Set(await p.tell(tx))].filter((id) => id !== u.id && !called.includes(id) && !off.has(id));
  if (!rest.length) return;
  // О каждом сообщении подряд не пишем: одного непрочитанного уведомления достаточно.
  const told = await tx<{ user_id: string }[]>`select distinct user_id from notifications where user_id = any(${rest}::uuid[]) and link = ${p.link} and kind = ${p.notice} and read_at is null`;
  const open = await p.viewers(tx, rest.filter((id) => !told.some((t) => t.user_id === id)));
  await notify(tx, [...open], p.fresh(u.name), p.link, p.notice);
}

const plain = (list: Option[]): Mention[] => list.map(({ kind, id, name }) => ({ kind, id, name }));
const touched = async (tx: Db, p: Place) => {
  const userIds = p.live ? await p.live(tx) : 'all';
  await emit(tx, 'push', { userIds, topic: `talk:${p.id}` });
  if (p.live) await emit(tx, 'push', { userIds, topic: 'chats' });
};

async function attach(tx: Db, u: SessionUser, messageId: string, ids: string[]): Promise<void> {
  const files = [...new Set(ids)];
  if (!files.length) return;
  if ((await mayUseFiles(tx, u, files)) < files.length) throw bad('Один из файлов вам недоступен, загрузите его заново');
  // Файл, который до этого нигде не лежал, принадлежит обсуждению: клиенту его не отправить.
  await tx`insert into talk_files (message_id, file_id, position, own) select ${messageId}, id, array_position(${files}::uuid[], id), used_at is null from files where id = any(${files}::uuid[])`;
  await tx`update files set used_at = coalesce(used_at, now()) where id = any(${files}::uuid[])`;
}

async function post(tx: Db, u: SessionUser, p: Place, b: NewTalk): Promise<{ id: string; missed: string[] }> {
  if (!b.text && !b.files.length) throw bad('Напишите сообщение');
  if (p.closed) throw conflict(p.closed);
  if (b.replyTo) {
    const [quoted] = await tx`select 1 from talk_messages m where id = ${b.replyTo} and deleted_at is null and ${at(tx, p)}`;
    if (!quoted) throw bad('Сообщения, на которое вы отвечаете, больше нет');
  }
  const { list, missed } = await readMentions(tx, p, b.text, b.mentions);
  const [m] = await tx<{ id: string }[]>`insert into talk_messages (${tx(p.column)}, user_id, text, reply_to, mentions)
    values (${p.id}, ${u.id}, ${b.text}, ${b.replyTo ?? null}, ${tx.json(plain(list) as never)}) returning id`;
  await attach(tx, u, m.id, b.files);
  await mark(tx, p, u.id, { follow: true, seen: true });
  await announce(tx, p, u, list, true);
  await touched(tx, p);
  return { id: m.id, missed };
}

interface Written {
  id: string;
  user_id: string;
  text: string;
  mentions: Mention[];
  created_at: Date;
  deleted_at: Date | null;
  deleted_by: string | null;
}
const WAIT: Record<Exclude<Choices['ownMessage'], 'never'>, number> = { always: Infinity, day: 86_400_000, hour: 3_600_000 };
/** Можно ли ещё менять своё сообщение: «Сколько времени можно менять и удалять своё сообщение?». «Никогда» времени не сравнивает: часы базы бывают впереди часов сервера, и новое сообщение было бы «младше нуля». */
const inTime = (c: Choices, m: Pick<Written, 'created_at'>): boolean => c.ownMessage !== 'never' && Date.now() - m.created_at.getTime() < WAIT[c.ownMessage];
/** Чужое удаляет тот, кому это разрешила компания. Ключ и агент убирают только своё: за чужие слова решает человек. */
const removesOthers = (c: Choices, u: SessionUser, p: Pick<Place, 'heads'>): boolean => !u.key && c.otherMessage !== 'nobody' && (isAdmin(u.access) || (c.otherMessage === 'owner' && p.heads));
/** Сообщение вместе с местом, где оно написано. Чужое место неотличимо от несуществующего. */
async function held(tx: Db, u: SessionUser, id: string): Promise<{ place: Place; m: Written; c: Choices }> {
  const [m] = await tx<Written[]>`select * from talk_messages where id = ${id} for update`;
  if (!m) throw missing('Такого сообщения нет');
  return { place: await placeOf(tx, u, m as unknown as postgres.Row), m, c: await loadChoices(tx) };
}
const late = (u: SessionUser, c: Choices): Error =>
  ruleSays(u.access, 'ownMessage', c.ownMessage === 'never' ? 'Написанное здесь не меняют и не удаляют' : c.ownMessage === 'hour' ? 'Менять и удалять сообщение можно в течение часа' : 'Менять и удалять сообщение можно в течение суток');

export async function filesOf(db: Db, table: 'talk_files' | 'client_files', ids: string[]): Promise<Map<string, TalkFile[]>> {
  if (!ids.length) return new Map();
  const list = await db`select x.message_id, f.id, f.name, f.mime, f.size from ${db(table)} x join files f on f.id = x.file_id where x.message_id = any(${ids}::uuid[]) order by x.position`;
  return Map.groupBy(list.map((f) => ({ messageId: f.message_id as string, id: f.id, name: f.name, mime: f.mime, size: f.size })), (f) => f.messageId);
}

export const reactionBody = z.object({ kind: z.enum(REACTION_IDS as [ReactionKind, ...ReactionKind[]]), on: z.boolean() });
export async function reactionsOf(db: Db, column: 'message_id' | 'news_id', ids: string[]): Promise<Map<string, Reaction[]>> {
  if (!ids.length) return new Map();
  const list = await db`select ${db(column)} as target, kind, array_agg(user_id order by at) as users from reactions where ${db(column)} = any(${ids}::uuid[]) group by 1, 2 order by min(at)`;
  const out = new Map<string, Reaction[]>();
  for (const x of list) out.set(x.target, [...(out.get(x.target) ?? []), { kind: x.kind, userIds: x.users }]);
  return out;
}
export async function react(tx: Db, userId: string, column: 'message_id' | 'news_id', id: string, kind: ReactionKind, on: boolean): Promise<void> {
  if (on) await tx`insert into reactions (user_id, ${tx(column)}, kind) values (${userId}, ${id}, ${kind}) on conflict on constraint reactions_once do nothing`;
  else await tx`delete from reactions where user_id = ${userId} and ${tx(column)} = ${id} and kind = ${kind}`;
}

fileSeers.push(async (db, u, id) => {
  const list = await db`select m.request_id, m.row_id, m.chat_id, m.news_id from talk_files f join talk_messages m on m.id = f.message_id where f.file_id = ${id} and m.deleted_at is null limit 20`;
  for (const m of list) if (await placeOf(db, u, m).catch(() => null)) return true;
  return false;
});

export default async function discuss(app: FastifyInstance) {
  const { sql } = app;

  const quoted = sql`select m.*, q.user_id as quoted_user, q.text as quoted_text, q.deleted_at as quoted_gone from talk_messages m left join talk_messages q on q.id = m.reply_to`;
  for (const [column, { path }] of openers) {
    const open = (db: Db, req: FastifyRequest) => openPlace(db, me(req), column, read(one, req.params).id);
    app.get(`/talk/${path}/:id`, async (req): Promise<Talk> => {
      const u = me(req);
      const p = await open(sql, req);
      const { before, around } = read(z.object({ before: uuid.optional(), around: uuid.optional() }), req.query);
      const spot = sql`(select x.created_at, x.id from talk_messages x where x.id = ${before ?? around ?? null} and ${at(sql, p, 'x')})`;
      const older = await sql`${quoted} where ${at(sql, p)} ${before ? sql`and (m.created_at, m.id) < ${spot}` : around ? sql`and (m.created_at, m.id) <= ${spot}` : sql``} order by m.created_at desc, m.id desc limit ${PAGE + 1}`;
      const newer = around ? await sql`${quoted} where ${at(sql, p)} and (m.created_at, m.id) > ${spot} order by m.created_at, m.id limit ${PAGE + 1}` : [];
      const page = [...older.slice(0, PAGE).reverse(), ...newer.slice(0, PAGE)];
      const c = await loadChoices(sql);
      const others = removesOthers(c, u, p);
      const live = page.filter((m) => !m.deleted_at).map((m) => m.id as string);
      const files = await filesOf(sql, 'talk_files', live);
      const reactions = await reactionsOf(sql, 'message_id', live);
      const [state] = await sql`select follows, seen_at from talk_state m where user_id = ${u.id} and ${at(sql, p)}`;
      const [{ unread }] = await sql<{ unread: number }[]>`select count(*) as unread from talk_messages m where ${at(sql, p)} and user_id <> ${u.id} and deleted_at is null and created_at > ${state?.seen_at ?? new Date(0)}`;
      return {
        messages: page.map((m): TalkMessage => ({
          id: m.id, userId: m.user_id, text: m.deleted_at ? '' : m.text, files: files.get(m.id) ?? [], mentions: m.deleted_at ? [] : m.mentions, reactions: reactions.get(m.id) ?? [],
          replyTo: m.reply_to && !m.deleted_at ? { id: m.reply_to, userId: m.quoted_user, text: m.quoted_gone ? '' : String(m.quoted_text).slice(0, 200) } : null,
          at: m.created_at.toISOString(), editedAt: m.edited_at?.toISOString() ?? null, deleted: !!m.deleted_at,
          mayEdit: !m.deleted_at && m.user_id === u.id && inTime(c, m as never), mayRemove: !m.deleted_at && ((m.user_id === u.id && inTime(c, m as never)) || (m.user_id !== u.id && others)),
        })),
        more: older.length > PAGE, later: newer.length > PAGE, unread, follows: state?.follows ?? !p.subscribes, closed: p.closed ?? null,
      };
    });
    app.post(`/talk/${path}/:id`, async (req) => {
      const b = read(message, req.body);
      return sql.begin(async (tx) => post(tx, me(req), await open(tx, req), b));
    });
    app.get(`/talk/${path}/:id/people`, async (req): Promise<MentionOptions> => plain((await options(sql, await open(sql, req))).options));
    app.post(`/talk/${path}/:id/seen`, async (req) => {
      const u = me(req);
      await sql.begin(async (tx) => {
        const p = await open(tx, req);
        await mark(tx, p, u.id, { seen: true });
        // Разговор прочитан: напоминать о нём в уведомлениях больше незачем.
        const told = await tx`update notifications set read_at = now() where user_id = ${u.id} and link = ${p.link} and read_at is null returning 1`;
        if (told.length) await emit(tx, 'push', { userIds: [u.id], topic: 'notifications' });
        if (p.live) await emit(tx, 'push', { userIds: [u.id], topic: 'chats' });
      });
      return { ok: true };
    });
    app.put(`/talk/${path}/:id/follow`, async (req) => {
      const u = me(req);
      const { on } = read(z.object({ on: z.boolean() }), req.body);
      const p = await open(sql, req);
      await sql`insert into talk_state (user_id, ${sql(p.column)}, follows) values (${u.id}, ${p.id}, ${on}) on conflict on constraint talk_state_place do update set follows = ${on}`;
      return { ok: true };
    });
  }

  app.put('/talk/messages/:id/reactions', async (req) => {
    const u = me(req);
    const { id } = read(one, req.params);
    const { kind, on } = read(reactionBody, req.body);
    await sql.begin(async (tx) => {
      const [m] = await tx`select * from talk_messages where id = ${id} and deleted_at is null`;
      if (!m) throw missing('Такого сообщения нет');
      const place = await placeOf(tx, u, m);
      if (place.closed) throw conflict(place.closed);
      await react(tx, u.id, 'message_id', id, kind, on);
      await touched(tx, place);
    });
    return { ok: true };
  });
  app.patch('/talk/messages/:id', async (req) => {
    const u = me(req);
    const { text, mentions } = read(message.pick({ text: true, mentions: true }), req.body);
    return sql.begin(async (tx) => {
      const { place, m, c } = await held(tx, u, read(one, req.params).id);
      if (m.user_id !== u.id) throw forbidden('Менять можно только свои сообщения');
      if (m.deleted_at) throw bad('Это сообщение удалено');
      if (!inTime(c, m)) throw late(u, c);
      if (!text && !(await tx`select 1 from talk_files where message_id = ${m.id} limit 1`).length) throw bad('Напишите сообщение');
      if (text === m.text) return { id: m.id, missed: [] };
      const { list, missed } = await readMentions(tx, place, text, mentions);
      const old = new Set(m.mentions.map((x) => `${x.kind}:${x.id}`));
      await tx`update talk_messages set text = ${text}, mentions = ${tx.json(plain(list) as never)}, edited_at = now() where id = ${m.id}`;
      const kept = list.filter((x) => old.has(`${x.kind}:${x.id}`));
      await announce(tx, place, u, list, false, new Set(kept.flatMap((x) => x.users)));
      await touched(tx, place);
      return { id: m.id, missed };
    });
  });
  const setDeleted = (u: SessionUser, id: string, gone: boolean) =>
    sql.begin(async (tx) => {
      const { place, m, c } = await held(tx, u, id);
      const mine = m.user_id === u.id;
      if (!mine && !removesOthers(c, u, place)) throw ruleSays(u.access, 'otherMessage', c.otherMessage === 'nobody' ? 'Удалять можно только свои сообщения' : c.otherMessage === 'admin' ? 'Чужое сообщение удаляет администратор' : 'Чужое сообщение удаляет администратор или тот, кто отвечает за это место');
      if (gone === !!m.deleted_at) return { ok: true };
      // Вернуть может тот, кто удалил: иначе автор вернул бы то, что убрал ответственный.
      if (!gone && (m.deleted_by ?? m.user_id) !== u.id) throw forbidden('Вернуть сообщение может тот, кто его удалил');
      if (gone && mine && !inTime(c, m)) throw late(u, c);
      await tx`update talk_messages set deleted_at = ${gone ? tx`now()` : null}, deleted_by = ${gone ? u.id : null} where id = ${id}`;
      if (!mine) await audit(tx, { userId: u.id, action: gone ? 'delete' : 'restore', entity: 'message', entityId: id, title: (await tx<{ name: string }[]>`select name from users where id = ${m.user_id}`)[0]?.name ?? '', data: { place: place.link, author: m.user_id } });
      await touched(tx, place);
      return { ok: true };
    });
  app.delete('/talk/messages/:id', async (req) => setDeleted(me(req), read(one, req.params).id, true));
  app.post('/talk/messages/:id/restore', async (req) => setDeleted(me(req), read(one, req.params).id, false));

  // ——— Прежние маршруты комментариев к строке ———

  app.get('/rows/:id/comments', async (req) => {
    const p = await openPlace(sql, me(req), 'row_id', read(one, req.params).id);
    const list = await sql`select id, user_id, text, created_at from talk_messages m where ${at(sql, p)} and deleted_at is null and text <> '' order by created_at limit 500`;
    return list.map((c) => ({ id: c.id, userId: c.user_id, text: c.text, createdAt: c.created_at }));
  });
  app.post('/rows/:id/comments', async (req) => {
    const u = me(req);
    const { text } = read(z.object({ text: z.string().trim().min(1, 'Напишите комментарий').max(5000) }), req.body);
    await sql.begin(async (tx) => post(tx, u, await openPlace(tx, u, 'row_id', read(one, req.params).id), { text, files: [], mentions: [] }));
    return { ok: true };
  });
  app.delete('/comments/:id', async (req) => setDeleted(me(req), read(one, req.params).id, true));
}
