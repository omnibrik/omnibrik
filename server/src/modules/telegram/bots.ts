// Боты: что о них известно, кому они открыты и как их показать.
import { phrase, tr, type Phrase } from '@crm/shared/i18n';
import { type NoticeKind } from '@crm/shared/notices';
import { isAdmin, reachOf, upOf, type Access } from '@crm/shared/rights';
import type { BotKind, BotMenuItem, BotMode, BotView, TelegramSettings } from '@crm/shared/telegram';
import { config } from '../../config.ts';
import { bad, missing } from '../../core/errors.ts';
import { notify } from '../../core/events.ts';
import { openSecret } from '../../core/security.ts';
import type { Db } from '../../db.ts';

export interface Bot {
  id: string;
  name: string;
  kind: BotKind;
  team_id: string | null;
  tg_id: number | null;
  username: string;
  secret: Buffer | null;
  mode: BotMode;
  hook_hash: Buffer | null;
  menu: BotMenuItem[];
  greeting: string;
  status: BotView['status'];
  error: string | null;
  seen_at: Date | null;
  next_update: number;
  fails: number;
  archived_at: Date | null;
}
export async function findBot(db: Db, id: string | null): Promise<Bot | null> {
  const [b] = id ? await db<Bot[]>`select * from telegram_bots where id = ${id} and archived_at is null` : [];
  return b ?? null;
}
export async function loadBot(db: Db, id: string, lock = false): Promise<Bot> {
  const [b] = await db<Bot[]>`select * from telegram_bots where id = ${id} and archived_at is null ${lock ? db`for update` : db``}`;
  if (!b) throw missing('Такого бота больше нет');
  return b;
}
export function tokenOf(b: Pick<Bot, 'name' | 'secret'>): string {
  if (!b.secret) throw bad(tr('Боту «{name}» ещё не вписали токен', { name: b.name }));
  return openSecret(b.secret);
}
/** Может ли бот писать. В пробной копии токенов нет, а до отправки дело всё равно не доходит. */
export const ready = (b: Pick<Bot, 'secret'>): boolean => config.sandbox || !!b.secret;

export async function loadTelegram(db: Db): Promise<TelegramSettings> {
  const list = await db<{ key: string; value: { must?: NoticeKind[]; details?: string[] } }[]>`select key, value from settings where key in ('telegram', 'notices')`;
  const of = (key: string) => list.find((x) => x.key === key)?.value;
  return { must: of('notices')?.must ?? [], details: of('telegram')?.details ?? [] };
}

/** Бот одной команды открыт ей, командам внутри неё, их руководителям и администратору. */
export const fits = (b: Pick<Bot, 'team_id'>, a: Access): boolean => !b.team_id || isAdmin(a) || upOf(a).includes(b.team_id) || reachOf(a).includes(b.team_id);
/** Боты, которых этот сотрудник может подключить. Бот своей команды стоит раньше общего. */
export async function botsFor(db: Db, a: Access): Promise<Bot[]> {
  const list = await db<Bot[]>`select * from telegram_bots where kind = 'staff' and archived_at is null and username <> '' and secret is not null order by team_id is null, created_at`;
  return list.filter((b) => fits(b, a));
}

export async function listBots(db: Db): Promise<BotView[]> {
  const list = await db<(Bot & { people: number })[]>`select b.*, (select count(*) from telegram_people p join users u on u.id = p.user_id and u.status = 'active' where p.bot_id = b.id) as people from telegram_bots b where b.archived_at is null order by b.created_at`;
  return list.map((b) => ({
    id: b.id, name: b.name, kind: b.kind, teamId: b.team_id, username: b.username, hasToken: !!b.secret, mode: b.mode, status: b.status, error: b.error, seenAt: b.seen_at?.toISOString() ?? null, menu: b.menu, greeting: b.greeting, people: b.people,
  }));
}

/** Не чаще одного непрочитанного уведомления об одном и том же. */
export async function tellAdmins(db: Db, text: Phrase): Promise<void> {
  const admins = await db<{ id: string }[]>`select distinct u.id from users u join user_roles ur on ur.user_id = u.id join roles r on r.id = ur.role_id where r.is_admin and u.status = 'active' and u.kind = 'person'
    and not exists (select 1 from notifications n where n.user_id = u.id and n.link = '/settings/telegram' and n.read_at is null and n.phrase = ${db.json(text as never)})`;
  await notify(db, admins.map((u) => u.id), text, '/settings/telegram', 'error');
}
/** Бот сломался: администраторы узнают один раз, а не на каждом сообщении. */
export async function botFailed(db: Db, b: Pick<Bot, 'id' | 'name'>, text: string): Promise<void> {
  const [first] = await db`update telegram_bots set status = 'error', error = ${text} where id = ${b.id} and status <> 'error' returning 1 as ok`;
  if (!first) return void (await db`update telegram_bots set error = ${text} where id = ${b.id}`);
  await tellAdmins(db, phrase('Телеграм-бот «{name}» не работает. {error}', { name: b.name, error: text }));
}
export const botWorks = (db: Db, id: string) => db`update telegram_bots set status = 'ok', error = null, fails = 0, seen_at = now() where id = ${id} and (status <> 'ok' or seen_at is null or seen_at < now() - interval '1 minute')`;

/** Ссылка на страницу CRM. Телеграм не принимает в кнопках адреса без точки, такие уходят текстом. */
export const crmUrl = (path: string): string => new URL(path, config.publicUrl).href;
export const linkable = (): boolean => /\.[a-z]{2,}$/i.test(new URL(config.publicUrl).hostname) && !new URL(config.publicUrl).hostname.endsWith('.localhost');
