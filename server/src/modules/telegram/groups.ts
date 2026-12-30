// Групповые чаты: бот попал в чат, чат появился в CRM, и ему назначают, о чём туда писать.
// Добавить бота к себе может кто угодно, поэтому без назначенных правил в чат не уходит ничего.
import { tr } from '@crm/shared/i18n';
import type { GroupRule, GroupView } from '@crm/shared/telegram';
import { config } from '../../config.ts';
import { audit, emit } from '../../core/events.ts';
import type { Db, Sql } from '../../db.ts';
import { atomic } from '../engine/run.ts';
import type { Bot } from './bots.ts';
import type { TgUpdate } from './net.ts';
import { nameOfUser } from './talk.ts';

export interface Group {
  id: string;
  bot_id: string;
  name: string;
  chat_id: number | null;
  title: string;
  added_by: string | null;
  added_name: string;
  gone_at: Date | null;
  rules: GroupRule[];
  archived_at: Date | null;
}
/** Можно ли туда писать. В пробной копии чата может не быть: туда всё равно ничего не уходит. */
export const reachable = (g: Pick<Group, 'chat_id' | 'gone_at'>): boolean => config.sandbox || (!!g.chat_id && !g.gone_at);
/** Чужих чатов, которым ничего не назначили, больше не заводим: иначе список забили бы посторонние. */
const MAX_IDLE = 100;

export async function listGroups(db: Db): Promise<GroupView[]> {
  const list = await db<(Group & { by: string | null })[]>`select g.*, u.name as by from telegram_groups g join telegram_bots b on b.id = g.bot_id and b.archived_at is null left join users u on u.id = g.added_by where g.archived_at is null order by g.created_at`;
  return list.map((g) => ({ id: g.id, botId: g.bot_id, name: g.name, chat: g.chat_id ? g.title : null, gone: !!g.gone_at, addedBy: g.by || g.added_name ? { name: g.by ?? g.added_name, known: !!g.by } : null, rules: g.rules }));
}
/** Название группы ни с чем не совпадает: по нему её выбирают в процессах. */
export async function freeName(db: Db, wanted: string, except: string | null = null): Promise<string> {
  const base = wanted.trim().slice(0, 90) || tr('Группа');
  const used = new Set((await db<{ name: string }[]>`select lower(name) as name from telegram_groups where archived_at is null and id is distinct from ${except}`).map((g) => g.name));
  for (let i = 1; ; i++) {
    const name = i === 1 ? base : `${base} ${i}`;
    if (!used.has(name.toLowerCase())) return name;
  }
}
const tell = (db: Db) => emit(db, 'push', { userIds: 'all', topic: 'telegram' });

/** Бота добавили в чат или убрали оттуда. */
export async function joined(sql: Sql, bot: Bot, c: NonNullable<TgUpdate['my_chat_member']>): Promise<void> {
  if (bot.kind !== 'staff') return;
  const here = !['left', 'kicked'].includes(c.new_chat_member.status);
  const title = (c.chat.title ?? '').slice(0, 200);
  await atomic(sql, async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtextextended(${`telegram:${bot.id}`}, 3))`;
    const [old] = await tx<Group[]>`select * from telegram_groups where bot_id = ${bot.id} and chat_id = ${c.chat.id} and archived_at is null`;
    if (old) {
      await tx`update telegram_groups set title = ${title || old.title}, gone_at = ${here ? null : (old.gone_at ?? new Date())} where id = ${old.id}`;
      return tell(tx);
    }
    if (!here) return;
    const [{ idle }] = await tx<{ idle: number }[]>`select count(*) as idle from telegram_groups where archived_at is null and rules = '[]' and chat_id is not null`;
    if (idle >= MAX_IDLE) return;
    const [by] = await tx<{ user_id: string }[]>`select p.user_id from telegram_people p join users u on u.id = p.user_id and u.status = 'active' where p.tg_id = ${c.from.id}`;
    const [g] = await tx<{ id: string }[]>`insert into telegram_groups ${tx({ bot_id: bot.id, name: await freeName(tx, title), chat_id: c.chat.id, title, added_by: by?.user_id ?? null, added_name: nameOfUser(c.from) })} returning id`;
    await audit(tx, { userId: by?.user_id ?? null, action: 'create', entity: 'telegram_group', entityId: g.id, title });
    await tell(tx);
  });
}
/** Группа стала супергруппой: у неё новый номер, а настройки прежние. */
export async function moved(db: Db, bot: Pick<Bot, 'id'>, from: number, to: number): Promise<void> {
  await db`update telegram_groups set chat_id = ${to} where bot_id = ${bot.id} and chat_id = ${from} and archived_at is null and not exists (select 1 from telegram_groups x where x.bot_id = ${bot.id} and x.chat_id = ${to} and x.archived_at is null)`;
}

/** Процессы, которые пишут в эти группы. */
export async function usedBy(db: Db, ids: string[]): Promise<string[]> {
  if (!ids.length) return [];
  return (await db<{ name: string }[]>`select p.name from processes p join process_versions v on v.process_id = p.id and v.version = p.published where p.archived_at is null and v.def::text ~ ${ids.join('|')} order by p.name limit 5`).map((p) => p.name);
}
