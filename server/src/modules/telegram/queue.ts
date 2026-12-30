// Очередь отправки. CRM только записывает сюда, что нужно сказать, и работает дальше: сбой Телеграма её не задерживает.
import type { FastifyInstance } from 'fastify';
import { setTimeout as sleep } from 'node:timers/promises';
import { isLang, tr } from '@crm/shared/i18n';
import type { NoticeKind } from '@crm/shared/notices';
import type { GroupEvent, GroupRule } from '@crm/shared/telegram';
import { config } from '../../config.ts';
import { AppError } from '../../core/errors.ts';
import { on } from '../../core/events.ts';
import { inLang } from '../../core/lang.ts';
import type { Db, Sql } from '../../db.ts';
import { atomic } from '../engine/run.ts';
import { loadWorkdays } from '../engine/time.ts';
import { botFailed, findBot, loadTelegram, ready, type Bot } from './bots.ts';
import { eventText, noticeText, type Notice } from './gist.ts';
import { moved, reachable, type Group } from './groups.ts';
import { appOf } from './live.ts';
import { crmButton, withLink } from './menu.ts';
import { pace, postParams, rest, send, TelegramError, waits, withoutToken, type Post } from './net.ts';
import { quietUntil, stopped } from './people.ts';
import { taskCard, type Card } from './staff.ts';
import { actAs, wayOf } from './talk.ts';

const AT_ONCE = 8;
/** Паузы между попытками, в секундах. После последней сообщение пропадает: новость уже устарела. */
const PAUSES = [5, 30, 120, 600, 1800, 7200];
/** Событий группы в одном сообщении. */
const BUNDLE = 10;
const MAX_BUNDLE = 3500;

export interface Payload {
  /** Текст, который задан в процессе. */
  text?: string;
  /** Событие заявки для группы. */
  event?: GroupEvent;
  taskId?: string | null;
  /** Готовый запрос. */
  method?: string;
  params?: Record<string, unknown>;
}
interface Job {
  id: number;
  bot_id: string;
  user_id: string | null;
  group_id: string | null;
  chat_id: number | null;
  notification_id: string | null;
  request_id: string | null;
  payload: Payload;
  silent: boolean;
  attempts: number;
}
/** Запрос к Телеграму, который можно выполнить и чуть позже: меню бота, выход из чата. */
export const later = (db: Db, botId: string, chatId: number | null, method: string, params: Record<string, unknown>) => db`insert into telegram_jobs (bot_id, chat_id, payload) values (${botId}, ${chatId}, ${db.json({ method, params } as never)})`;

// ——— Что ставится в очередь ———

on('notified', async (tx, { ids }: { ids: string[] }) => {
  const { must } = await loadTelegram(tx);
  const list = await tx<{ id: string; user_id: string; kind: NoticeKind; bot_id: string; quiet_from: string | null; quiet_to: string | null }[]>`select n.id, n.user_id, n.kind, p.bot_id, p.quiet_from, p.quiet_to from notifications n join telegram_people p on p.user_id = n.user_id
    where n.id = any(${ids}::uuid[]) and p.bot_id is not null and p.stopped_at is null and (n.kind = any(p.kinds) or n.kind = any(${must}::text[])) order by n.id`;
  if (!list.length) return;
  const { timezone } = await loadWorkdays(tx);
  const now = new Date();
  for (const n of list) {
    // Обязательное приходит и в тихие часы, но без звука.
    const until = quietUntil(n, now, timezone);
    const hard = must.includes(n.kind);
    await tx`insert into telegram_jobs ${tx({ bot_id: n.bot_id, user_id: n.user_id, notification_id: n.id, silent: hard && !!until, next_at: hard ? now : (until ?? now) })}`;
  }
});

const wants = (r: GroupRule, e: { event: GroupEvent; process_id: string; step_id: string | null }) =>
  r.events.includes(e.event) && (!r.processId || r.processId === e.process_id) && (!e.step_id || !r.stepIds.length || r.stepIds.includes(e.step_id));
async function sortEvents(sql: Sql): Promise<void> {
  const [any] = await sql`select 1 from telegram_events limit 1`;
  if (!any) return;
  await atomic(sql, async (tx) => {
    const list = await tx<{ id: number; event: GroupEvent; request_id: string; task_id: string | null; process_id: string; step_id: string | null }[]>`with x as (select id from telegram_events order by id limit 200 for update skip locked) delete from telegram_events e using x where e.id = x.id returning e.*`;
    const groups = (await tx<Group[]>`select g.* from telegram_groups g join telegram_bots b on b.id = g.bot_id and b.archived_at is null where g.archived_at is null and g.rules <> '[]'`).filter(reachable);
    for (const e of list.toSorted((a, b) => a.id - b.id)) {
      for (const g of groups.filter((g) => g.rules.some((r) => wants(r, e)))) {
        await tx`insert into telegram_jobs ${tx({ bot_id: g.bot_id, group_id: g.id, request_id: e.request_id, payload: tx.json({ event: e.event, taskId: e.task_id } as never) })}`;
      }
    }
  });
}

// ——— Что именно отправить ———

interface Letter {
  chat: number;
  to: string;
  title: string;
  method: string;
  params: Record<string, unknown>;
  requestId: string | null;
}
const letter = (chat: number | null, to: string, title: string, post: Post, requestId: string | null): Letter => ({ chat: chat ?? 0, to, title, method: 'sendMessage', params: postParams(chat ?? 0, post), requestId });

async function forPerson(app: FastifyInstance, sql: Sql, j: Job): Promise<Letter | null> {
  const [p] = await sql<{ tg_id: number; name: string; lang: string | null }[]>`select p.tg_id, u.name, u.lang from telegram_people p join users u on u.id = p.user_id and u.status = 'active' where p.user_id = ${j.user_id} and p.bot_id = ${j.bot_id} and p.stopped_at is null`;
  if (!p) return null;
  return inLang(isLang(p.lang) ? p.lang : null, async () => {
    if (j.payload.text) {
      const link = j.request_id ? `/requests/${j.request_id}` : null;
      return letter(p.tg_id, p.name, tr('Сообщение сотруднику'), { text: link ? withLink(j.payload.text, link) : j.payload.text, buttons: link ? crmButton(link) : [], silent: j.silent }, j.request_id);
    }
    // Прочитал в CRM: второй раз об этом же не пишем.
    const [n] = await sql<Notice[]>`select id, user_id, kind, text, link from notifications where id = ${j.notification_id} and read_at is null`;
    const said = n && (await noticeText(sql, n));
    if (!said) return null;
    // Самой заявки человек может не видеть, тогда ссылки нет, а прочитать уведомление он может в CRM.
    const link = n.link ?? '/';
    let card: Card = { text: withLink(said.text, link), buttons: crmButton(link) };
    if (said.taskId) {
      // Кнопки ставятся по правам на эту минуту. Роль, которой открыта только сеть компании, получает одну ссылку.
      const me = await actAs(app, n.user_id).catch((e) => { if (e instanceof AppError && e.status < 500) return undefined; throw e; });
      if (me === null) return null;
      const own = me && (await taskCard(sql, me, said.taskId, n.kind));
      if (own === null) return null;
      card = own ?? card;
    }
    const [, id] = /^\/requests\/([0-9a-f-]{36})/.exec(n.link ?? '') ?? [];
    return letter(p.tg_id, p.name, tr('Уведомление'), { ...card, silent: j.silent }, id ?? null);
  });
}
/** Несколько событий подряд уходят одним сообщением: в группу можно писать только 20 раз в минуту. */
async function forGroup(sql: Sql, jobs: Job[]): Promise<{ letter: Letter | null; used: Job[] }> {
  const [g] = await sql<Group[]>`select * from telegram_groups where id = ${jobs[0].group_id} and archived_at is null`;
  if (!g || !reachable(g)) return { letter: null, used: jobs };
  return inLang(null, async () => {
    const parts: { text: string; link: string | null }[] = [];
    const used: Job[] = [];
    for (const j of jobs) {
      const x = j.payload.text ? { text: j.payload.text, link: j.request_id ? `/requests/${j.request_id}` : null } : await eventText(sql, { event: j.payload.event!, request_id: j.request_id!, task_id: j.payload.taskId ?? null });
      if (parts.length && parts.reduce((n, p) => n + p.text.length + 2, 0) + (x?.text.length ?? 0) > MAX_BUNDLE) break;
      used.push(j);
      if (x) parts.push(x);
    }
    if (!parts.length) return { letter: null, used };
    const [only] = parts;
    const alone = parts.length === 1 && only.link;
    const text = parts.map((p) => p.text).join('\n\n');
    return { used, letter: letter(g.chat_id, g.name, tr('Сообщение в группу'), { text: alone ? withLink(text, alone) : text, buttons: alone ? crmButton(alone) : [] }, used.length === 1 ? used[0].request_id : null) };
  });
}

// ——— Отправка ———

const busy = new Set<Promise<void>>();
const free = (sql: Sql) => sql`(j.busy_until is null or j.busy_until < now())`;
async function claim(sql: Sql): Promise<Job[]> {
  // Одному человеку и одному чату сообщения уходят по порядку, поэтому следующее ждёт, пока решится судьба прошлого.
  const [first] = await sql<Job[]>`with x as (select j.id from telegram_jobs j where j.next_at <= now() and ${free(sql)}
      and not exists (select 1 from telegram_jobs y where y.bot_id = j.bot_id and y.user_id is not distinct from j.user_id and y.group_id is not distinct from j.group_id and y.chat_id is not distinct from j.chat_id
        and y.id <> j.id and (y.busy_until > now() or (y.id < j.id and y.next_at <= now())))
      order by j.next_at, j.id limit 1 for update skip locked)
    update telegram_jobs j set busy_until = now() + interval '3 minutes', attempts = attempts + 1 from x where j.id = x.id returning j.*`;
  if (!first?.group_id) return first ? [first] : [];
  const more = await sql<Job[]>`with x as (select j.id from telegram_jobs j where j.group_id = ${first.group_id} and j.bot_id = ${first.bot_id} and j.next_at <= now() and ${free(sql)} order by j.id limit ${BUNDLE - 1} for update skip locked)
    update telegram_jobs j set busy_until = now() + interval '3 minutes', attempts = attempts + 1 from x where j.id = x.id returning j.*`;
  return [first, ...more.toSorted((a, b) => a.id - b.id)];
}
/** Вернуть в очередь. Паузу назначил сам Телеграм или наша частота: попытка не считается. */
const putBack = (sql: Sql, jobs: Job[], ms: number, o: { free: boolean; error?: string }) =>
  sql`update telegram_jobs set busy_until = null, next_at = now() + make_interval(secs => ${ms / 1000}), attempts = attempts - ${o.free ? 1 : 0}, error = ${o.error ?? null} where id = any(${jobs.map((j) => j.id)}::bigint[])`;
const drop = (sql: Sql, jobs: Job[]) => sql`delete from telegram_jobs where id = any(${jobs.map((j) => j.id)}::bigint[])`;

async function sendJobs(app: FastifyInstance, sql: Sql, all: Job[]): Promise<void> {
  const [first] = all;
  let jobs = all;
  let bot: Bot | null = null;
  try {
    bot = await findBot(sql, first.bot_id);
    if (!bot) return void (await drop(sql, all));
    // Токен ещё не вписали заново: пусть подождёт.
    if (!ready(bot)) return void (await putBack(sql, all, 600_000, { free: true }));
    let l: Letter | null;
    if (first.payload.method) l = { chat: first.chat_id ?? 0, to: String(first.chat_id ?? bot.name), title: first.payload.method, method: first.payload.method, params: first.payload.params ?? {}, requestId: null };
    else if (first.group_id) {
      const r = await forGroup(sql, all);
      l = r.letter;
      jobs = r.used;
      if (jobs.length < all.length) await putBack(sql, all.slice(jobs.length), 0, { free: true });
    } else l = await forPerson(app, sql, first);
    if (!l) return void (await drop(sql, jobs));
    if (!config.sandbox && l.chat) {
      const wait = waits(bot.id, l.chat);
      if (wait > 1500) return void (await putBack(sql, jobs, wait, { free: true }));
      await sleep(pace(bot.id, l.chat));
    }
    await send(sql, wayOf(bot, l.to, { title: l.title, requestId: l.requestId }), l.method, l.params);
    await drop(sql, jobs);
  } catch (e) {
    await failed(sql, bot, jobs, e);
  }
}
async function failed(sql: Sql, bot: Bot | null, jobs: Job[], e: unknown): Promise<void> {
  const [j] = jobs;
  const known = e instanceof TelegramError ? e : null;
  if (!known) console.error(tr('Очередь Телеграма:'), withoutToken(e instanceof Error ? (e.stack ?? e.message) : String(e)));
  if (known && bot) {
    if (known.retryAfter !== null) {
      rest(bot.id, known.retryAfter);
      return void (await putBack(sql, jobs, known.retryAfter * 1000, { free: true, error: known.message }));
    }
    if (known.badToken) {
      await botFailed(sql, bot, known.message);
      return void (await putBack(sql, jobs, 600_000, { free: true, error: known.message }));
    }
    if (known.movedTo && j.group_id) {
      const [g] = await sql<{ chat_id: number }[]>`select chat_id from telegram_groups where id = ${j.group_id}`;
      await moved(sql, bot, g.chat_id, known.movedTo);
      return void (await putBack(sql, jobs, 0, { free: false }));
    }
    if (known.code === 403 || known.code === 400) {
      if (known.code === 403 && j.group_id) await sql`update telegram_groups set gone_at = now() where id = ${j.group_id} and gone_at is null`;
      if (known.code === 403 && j.user_id) await sql`select tg_id from telegram_people where user_id = ${j.user_id}`.then(([p]) => p && stopped(sql, bot, p.tg_id));
      if (known.code === 400) console.error(tr('Телеграм не принял сообщение:'), known.message);
      return void (await drop(sql, jobs));
    }
  }
  const pause = PAUSES[j.attempts - 1];
  if (pause !== undefined) return void (await putBack(sql, jobs, pause * 1000, { free: false, error: known?.message ?? tr('неизвестная ошибка') }));
  console.error(tr('Сообщение в Телеграм не отправлено: {message}', { message: known?.message ?? tr('неизвестная ошибка') }));
  await drop(sql, jobs);
}

function pump(sql: Sql): void {
  const app = appOf(sql);
  if (!app || busy.size >= AT_ONCE) return;
  const work = (async () => {
    while (appOf(sql) === app) {
      const jobs = await claim(sql);
      if (!jobs.length) return;
      // Одному адресу пишем не чаще раза в секунду, а остальные в это время ждать не должны.
      pump(sql);
      await sendJobs(app, sql, jobs);
    }
  })().catch((e) => console.error(tr('Очередь Телеграма:'), e)).finally(() => busy.delete(work));
  busy.add(work);
}
let cleaned = 0;
export async function telegramSendTick(sql: Sql): Promise<void> {
  if (!appOf(sql)) return;
  await sortEvents(sql);
  pump(sql);
  if (cleaned > Date.now() - 3_600_000) return;
  cleaned = Date.now();
  // Бот молчал двое суток: старая новость уже не нужна.
  await sql`delete from telegram_jobs where created_at < now() - interval '2 days' and next_at < now() and (busy_until is null or busy_until < now())`;
}
/** Ждёт начатую отправку: нужна тестам и остановке сервера. */
export async function queueIdle(): Promise<void> {
  while (busy.size) await Promise.all(busy);
}
