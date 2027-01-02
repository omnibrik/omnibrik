// Приём. Сообщение сначала записывается, потом разбирается: обрыв ничего не теряет, а повтор узнаётся по номеру.
// Бота в каждый момент читает один процесс сервера: он держит аренду в базе и продлевает её каждым чтением.
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { isLang, LANGS, tr, type Lang } from '@crm/shared/i18n';
import { config } from '../../config.ts';
import { forgetHits, hear, tellAll, tooOftenHere } from '../../core/bus.ts';
import { AppError } from '../../core/errors.ts';
import { inLang } from '../../core/lang.ts';
import type { Sql } from '../../db.ts';
import { atomic } from '../engine/run.ts';
import { botFailed, botWorks, findBot, tokenOf, type Bot } from './bots.ts';
import { businessDeleted, businessEdited, businessMessage, sift } from './business.ts';
import { clientEdited, clientMessage, clientPress } from './client.ts';
import { joined, moved } from './groups.ts';
import { freshHook } from './hook.ts';
import { appOf } from './live.ts';
import { callApi, TelegramError, UPDATES, withoutToken, type TgUpdate } from './net.ts';
import { stopped } from './people.ts';
import { staffMessage, staffPress } from './staff.ts';
import { Talk } from './talk.ts';

/** Секунд Телеграм держит запрос открытым, пока нового нет. */
const WAIT = 25;
const LEASE = 90;
const AT_ONCE = 6;
const TRIES = 5;
/** Паузы после сбоя связи, в секундах. */
const PAUSES = [2, 5, 15, 30, 60];

// ——— Чтение ———

const readers = new Map<string, { app: FastifyInstance; work: Promise<void>; stop: AbortController }>();
/** Бота изменили: прежний запрос больше не нужен. Читать его мог любой из процессов. */
export const dropReader = (id: string): void => tellAll('telegram-drop', id);
hear('telegram-drop', (id: string) => readers.get(id)?.stop.abort());

const plain = (u: TgUpdate): TgUpdate => JSON.parse(JSON.stringify(u), (_k, v) => (typeof v === 'string' ? v.replaceAll('\0', '').toWellFormed() : v));
/** Чат аккаунта компании это не чат бота с тем же человеком: номера у них совпадают. */
const ownChat = (u: TgUpdate): number | undefined => (u.business_message ?? u.edited_business_message ?? u.deleted_business_messages)?.chat.id;
const chatOf = (u: TgUpdate): string => ownChat(u) !== undefined ? `account:${ownChat(u)}` : String(u.message?.chat.id ?? u.edited_message?.chat.id ?? u.callback_query?.message?.chat.id ?? u.callback_query?.from.id ?? u.my_chat_member?.chat.id ?? '');
const rowOf = (botId: string, u: TgUpdate, sql: Sql) => ({ bot_id: botId, update_id: u.update_id, chat: chatOf(u), body: sql.json(plain(u) as never) });

/** false: бота уже читает другой процесс или его настройки сменились, и прочитанное записывать нельзя. */
async function keep(sql: Sql, bot: Bot, lease: string, list: TgUpdate[]): Promise<boolean> {
  const mine = await sift(sql, bot, list);
  // Пусто: место чтения забываем. После недели тишины Телеграм начинает нумерацию с другого места, и старый номер прятал бы новые сообщения.
  const next = list.length ? Math.max(...list.map((u) => u.update_id)) + 1 : 0;
  return atomic(sql, async (tx) => {
    const [held] = await tx`update telegram_bots set next_update = ${next}, lease_until = now() + make_interval(secs => ${LEASE}) where id = ${bot.id} and lease = ${lease} and mode = 'poll' and archived_at is null returning 1 as ok`;
    if (!held) return false;
    if (mine.length) await tx`insert into telegram_updates ${tx(mine.map((u) => rowOf(bot.id, u, sql)))} on conflict do nothing`;
    bot.next_update = next;
    return true;
  });
}

async function readBot(sql: Sql, id: string, stop: AbortSignal): Promise<void> {
  const lease = randomUUID();
  const [bot] = await sql<Bot[]>`update telegram_bots set lease = ${lease}, lease_until = now() + make_interval(secs => ${LEASE}) where id = ${id} and archived_at is null and secret is not null and mode = 'poll' and (lease_until is null or lease_until < now()) returning *`;
  if (!bot) return;
  let pause = 0;
  try {
    while (!stop.aborted) {
      const list = await callApi<TgUpdate[]>(tokenOf(bot), 'getUpdates', { offset: bot.next_update, limit: 100, timeout: WAIT, allowed_updates: UPDATES }, { seconds: WAIT + 15, signal: stop });
      if (!(await keep(sql, bot, lease, list))) return;
      await botWorks(sql, bot.id);
      if (list.length) handleUpdates(sql);
    }
  } catch (e) {
    if (stop.aborted) return;
    if (!(e instanceof TelegramError)) throw e;
    const [mine] = await sql<{ fails: number }[]>`update telegram_bots set fails = fails + 1 where id = ${id} and lease = ${lease} and mode = 'poll' returning fails`;
    if (!mine) return;
    pause = e.retryAfter ?? (e.badToken || e.code === 409 ? 60 : PAUSES[Math.min(mine.fails, PAUSES.length) - 1]);
    // Одиночный обрыв связи это ещё не поломка: администраторов зовём, когда он повторился.
    if (e.badToken || e.code === 409 || mine.fails >= PAUSES.length) await botFailed(sql, bot, e.message);
  } finally {
    await sql`update telegram_bots set lease = null, lease_until = null, next_poll_at = now() + make_interval(secs => ${pause}) where id = ${id} and lease = ${lease}`.catch(() => {});
  }
}

let cleaned = 0;
export async function telegramReadTick(sql: Sql): Promise<void> {
  // Пробная копия чужие сообщения не забирает: их должна получить настоящая.
  const app = appOf(sql);
  if (config.sandbox || !app) return;
  const due = await sql<{ id: string }[]>`select id from telegram_bots where archived_at is null and secret is not null and mode = 'poll' and next_poll_at <= now() and (lease_until is null or lease_until < now()) and id <> all(${[...readers.keys()]}::uuid[])`;
  for (const { id } of due) {
    const stop = new AbortController();
    readers.set(id, { app, stop, work: readBot(sql, id, stop.signal).catch((e) => console.error(tr('Телеграм, бот {id}:', { id }), safe(e))).finally(() => readers.delete(id)) });
  }
  handleUpdates(sql);
  if (cleaned > Date.now() - 3_600_000) return;
  cleaned = Date.now();
  await sql`delete from telegram_updates where done_at < now() - interval '2 days'`;
  await sql`delete from telegram_links where expires_at < now()`;
  await sql`delete from telegram_talks where updated_at < now() - interval '1 day'`;
  // Базу могли восстановить из копии с другим словом. Ответа не ждём: один бот не должен держать остальных.
  for (const bot of await sql<Bot[]>`select * from telegram_bots where mode = 'hook' and archived_at is null and secret is not null`) void freshHook(sql, bot, null).catch((e) => console.error(tr('Телеграм, бот {id}:', { id: bot.id }), safe(e)));
}
/** Каким ботам этот процесс уже сверил список событий: после обновления CRM он остаётся от прежней версии. */
const checked = new Set<string>();
/** Веб-хук: Телеграм принёс сообщение сам и назвал слово. */
export async function takeUpdate(sql: Sql, bot: Bot, u: TgUpdate, word: string): Promise<void> {
  if ((await sift(sql, bot, [u])).length) await sql`insert into telegram_updates ${sql(rowOf(bot.id, u, sql))} on conflict do nothing`;
  await botWorks(sql, bot.id);
  handleUpdates(sql);
  if (checked.has(bot.id)) return;
  checked.add(bot.id);
  void freshHook(sql, bot, word).catch((e) => { checked.delete(bot.id); console.error(tr('Телеграм, бот {id}:', { id: bot.id }), safe(e)); });
}
/** Для проверок: как после запуска новой версии. */
export const forgetHooks = (): void => checked.clear();

// ——— Разбор ———

const safe = (e: unknown): string => withoutToken(e instanceof Error ? (e.stack ?? e.message) : String(e));
const busy = new Set<Promise<void>>();
interface Row {
  bot_id: string;
  update_id: number;
  body: TgUpdate;
  attempts: number;
}
/** Начинает разбор и сразу возвращается. Сообщения одного чата разбираются по очереди, разных: одновременно. */
export function handleUpdates(sql: Sql): void {
  if (busy.size >= AT_ONCE) return;
  const work = handleAll(sql).catch((e) => console.error(tr('Телеграм:'), safe(e))).finally(() => busy.delete(work));
  busy.add(work);
}
async function handleAll(sql: Sql): Promise<void> {
  const app = appOf(sql);
  while (app && appOf(sql) === app) {
    const [row] = await sql<Row[]>`with x as (select bot_id, update_id from telegram_updates u where done_at is null and (busy_until is null or busy_until < now())
        and not exists (select 1 from telegram_updates y where y.bot_id = u.bot_id and y.chat = u.chat and y.done_at is null and y.update_id < u.update_id) order by at, update_id limit 1 for update skip locked)
      update telegram_updates u set busy_until = now() + interval '5 minutes', attempts = attempts + 1 from x where u.bot_id = x.bot_id and u.update_id = x.update_id returning u.*`;
    if (!row) return;
    // Пока разбирается это сообщение, другой чат ждать не должен.
    handleUpdates(sql);
    const problem = await one(app, row).then(() => null, (e) => e);
    if (problem) console.error(tr('Телеграм, сообщение {update_id}:', { update_id: row.update_id }), safe(problem));
    const again = problem && row.attempts < TRIES;
    if (again) await sql`update telegram_updates set busy_until = now() + make_interval(secs => ${row.attempts * 10}) where bot_id = ${row.bot_id} and update_id = ${row.update_id}`;
    else await sql`update telegram_updates set done_at = now(), busy_until = null, body = null where bot_id = ${row.bot_id} and update_id = ${row.update_id}`;
  }
}

/** Незнакомцу бот отвечает редко: иначе его заставили бы тратить отправки впустую. */
const often = (key: string, max: number): boolean => tooOftenHere(`telegram-staff:${key}`, max);
export const forgetOften = forgetHits;
const STRANGERS = 6;

async function langOf(app: FastifyInstance, bot: Bot, tgId: number, code: string | undefined): Promise<{ lang: Lang | null; known: boolean }> {
  const [p] = bot.kind === 'staff' ? await app.sql<{ lang: string | null }[]>`select u.lang from telegram_people p join users u on u.id = p.user_id where p.tg_id = ${tgId}` : [];
  const own = p ? p.lang : code?.slice(0, 2);
  return { lang: isLang(own) && LANGS[own].ready ? own : null, known: !!p };
}

async function one(app: FastifyInstance, row: Row): Promise<void> {
  const { sql } = app;
  const { message: m, callback_query: q, my_chat_member: c } = row.body;
  const bot = await findBot(sql, row.bot_id);
  if (!bot) return;
  const { business_message: own, edited_business_message: fixed, deleted_business_messages: gone } = row.body;
  if (own) return businessMessage(sql, bot, own);
  if (fixed) return businessEdited(sql, bot, fixed);
  if (gone) return businessDeleted(sql, bot, gone);
  const edited = row.body.edited_message;
  if (edited) return bot.kind === 'client' && edited.chat.type === 'private' ? clientEdited(sql, bot, edited) : undefined;
  if (c && c.chat.type !== 'private') return joined(sql, bot, c);
  if (c) return stopped(sql, bot, c.from.id, c.new_chat_member.status === 'kicked');
  // В группе бот только пишет сам: чужие разговоры он не читает и на них не отвечает.
  if (m && m.chat.type !== 'private') return m.migrate_to_chat_id ? moved(sql, bot, m.chat.id, m.migrate_to_chat_id) : undefined;
  const from = m?.from ?? q?.from;
  if (!from || from.is_bot || (q?.message && q.message.chat.type !== 'private')) return;
  const { lang, known } = await langOf(app, bot, from.id, from.language_code);
  if (bot.kind === 'staff' && !known && often(`${bot.id}:${from.id}`, STRANGERS)) return;
  await inLang(lang, async () => {
    const t = new Talk(app, bot, from.id, from, m ?? q?.message ?? null, q?.id ?? null);
    try {
      if (m) await (bot.kind === 'staff' ? staffMessage(t, m) : clientMessage(t, m));
      else await (bot.kind === 'staff' ? staffPress(t, q!.data ?? '') : clientPress(t, q!.data ?? ''));
    } catch (e) {
      const known = e instanceof AppError && e.status < 500;
      if (!known && row.attempts < TRIES) throw e;
      await t.say(known ? e.message : tr('Что-то сломалось. Попробуйте ещё раз позже.'));
      if (!known) throw e;
    } finally {
      await t.close();
    }
  });
}

/** Ждёт разбор: нужна тестам и остановке сервера. */
export async function updatesIdle(): Promise<void> {
  while (busy.size) await Promise.all(busy);
}
/** Вызывать после closeLive. */
export async function closeUpdates(app: FastifyInstance): Promise<void> {
  const mine = [...readers.values()].filter((r) => r.app === app);
  for (const r of mine) r.stop.abort();
  await Promise.all(mine.map((r) => r.work));
  await updatesIdle();
}
