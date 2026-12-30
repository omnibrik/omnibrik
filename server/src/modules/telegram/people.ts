// Привязка сотрудников: одноразовая ссылка, что присылать и когда молчать, коды для входа.
import { toSVG } from 'bwip-js/node';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { mark, phrase, tr } from '@crm/shared/i18n';
import { NOTICES, type NoticeKind } from '@crm/shared/notices';
import { FIRST_KINDS, type LinkedPerson, type MyTelegram, type TelegramLink } from '@crm/shared/telegram';
import { me, need } from '../../core/access.ts';
import { codeNote, registerCodeSender } from '../../core/codes.ts';
import { AppError, bad, conflict, forbidden, missing } from '../../core/errors.ts';
import { audit, emit, notify } from '../../core/events.ts';
import { byAlphabet } from '../../core/lang.ts';
import { needOutside } from '../../core/outside.ts';
import { read } from '../../core/read.ts';
import { newToken, tokenHash } from '../../core/security.ts';
import type { Db } from '../../db.ts';
import { Limits } from '../access/limits.ts';
import { lockUser, needBelow, needTarget } from '../access/staff.ts';
import { afterRemoval } from '../auth/ways.ts';
import { atomic } from '../engine/run.ts';
import { instant, nextDate, zoned } from '../engine/time.ts';
import { botsFor, findBot, fits, loadTelegram, type Bot } from './bots.ts';
import { sendNow, TelegramError, type TgUser } from './net.ts';
import { actAs, nameOfUser, wayOf } from './talk.ts';

const LIFE_MINUTES = 10;

export interface Person {
  user_id: string;
  tg_id: number;
  bot_id: string | null;
  username: string;
  name: string;
  kinds: NoticeKind[];
  quiet_from: string | null;
  quiet_to: string | null;
  stopped_at: Date | null;
  created_at: Date;
}
export const personByTg = async (db: Db, tgId: number): Promise<Person | null> => (await db<Person[]>`select * from telegram_people where tg_id = ${tgId}`)[0] ?? null;
const personOf = async (db: Db, userId: string): Promise<Person | null> => (await db<Person[]>`select * from telegram_people where user_id = ${userId}`)[0] ?? null;
const tell = (db: Db, userId: string) => emit(db, 'push', { userIds: [userId], topic: 'telegram' });

/** Когда закончатся тихие часы. null: сейчас писать можно. */
export function quietUntil(p: Pick<Person, 'quiet_from' | 'quiet_to'>, now: Date, timezone: string): Date | null {
  if (!p.quiet_from || !p.quiet_to || p.quiet_from === p.quiet_to) return null;
  const { date, minutes } = zoned(now, timezone);
  const clock = `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(Math.floor(minutes % 60)).padStart(2, '0')}`;
  const night = p.quiet_from > p.quiet_to;
  if (night ? clock < p.quiet_from && clock >= p.quiet_to : clock < p.quiet_from || clock >= p.quiet_to) return null;
  return instant(night && clock >= p.quiet_from ? nextDate(date) : date, p.quiet_to, timezone);
}

/** Человек пришёл по ссылке. Код действует один раз, даже если нажать «Старт» дважды. Возвращает ответ бота. */
export async function acceptLink(app: FastifyInstance, bot: Bot, code: string, from: TgUser): Promise<{ ok: boolean; text: string }> {
  const old = { ok: false, text: tr('Ссылка устарела или уже использована. Возьмите новую в CRM: личный кабинет, «Уведомления».') };
  if (bot.kind !== 'staff' || !/^[\w-]{20,64}$/.test(code)) return old;
  return atomic(app.sql, async (tx) => {
    const [l] = await tx<{ user_id: string }[]>`delete from telegram_links where hash = ${tokenHash(code)} and bot_id = ${bot.id} and expires_at > now() returning user_id`;
    if (!l) return old;
    const [u] = await tx<{ name: string }[]>`select name from users where id = ${l.user_id} and status = 'active' for update`;
    if (!u) return { ok: false, text: tr('Вход в CRM для вас закрыт. Обратитесь к администратору.') };
    // Уволенный привязку уже не снимет, а его Телеграм мог перейти к новой учётной записи того же человека.
    await tx`delete from telegram_people p using users u where u.id = p.user_id and u.status = 'dismissed' and p.tg_id = ${from.id}`;
    const [other] = await tx<{ user_id: string }[]>`select user_id from telegram_people where tg_id = ${from.id} and user_id <> ${l.user_id} for update`;
    if (other) return { ok: false, text: tr('Этот Телеграм уже привязан к другому сотруднику. Сначала его нужно отвязать там.') };
    const was = await personOf(tx, l.user_id);
    const username = from.username ?? '';
    const name = nameOfUser(from);
    await tx`insert into telegram_people ${tx({ user_id: l.user_id, tg_id: from.id, bot_id: bot.id, username, name, kinds: was?.kinds ?? FIRST_KINDS })}
      on conflict (user_id) do update set tg_id = excluded.tg_id, bot_id = excluded.bot_id, username = excluded.username, name = excluded.name, stopped_at = null, created_at = now()`;
    await audit(tx, { userId: l.user_id, action: 'link', entity: 'telegram', entityId: l.user_id, title: u.name, data: { account: username ? `@${username}` : name } });
    await notify(tx, [l.user_id], phrase('К вашей учётной записи привязан Телеграм: {name}. Если это были не вы, отвяжите его и смените пароль', { name: username ? `@${username}` : name }), '/me/notices');
    await tell(tx, l.user_id);
    return { ok: true, text: tr('Готово, {name}. Телеграм привязан: сюда будут приходить задачи и уведомления.', { name: u.name }) };
  });
}
/** Сотрудник открыл другого своего бота: дальше уведомления идут туда. */
export async function moveTo(db: Db, p: Person, bot: Bot): Promise<boolean> {
  if (p.bot_id === bot.id && !p.stopped_at) return false;
  await db`update telegram_people set bot_id = ${bot.id}, stopped_at = null where user_id = ${p.user_id}`;
  await db`update telegram_jobs set bot_id = ${bot.id} where user_id = ${p.user_id}`;
  await tell(db, p.user_id);
  return p.bot_id !== bot.id;
}
/** Человек остановил бота или снова его включил. */
export async function stopped(db: Db, bot: Pick<Bot, 'id'>, tgId: number, off = true): Promise<void> {
  const [p] = await db<{ user_id: string }[]>`update telegram_people set stopped_at = ${off ? new Date() : null} where tg_id = ${tgId} and bot_id = ${bot.id} and (stopped_at is null) = ${off} returning user_id`;
  if (p) await tell(db, p.user_id);
}

export async function listPeople(db: Db): Promise<LinkedPerson[]> {
  const list = await db<(Person & { user: string })[]>`select p.*, u.name as user from telegram_people p join users u on u.id = p.user_id where u.status <> 'dismissed' order by u.name ${byAlphabet(db)}`;
  return list.map((p) => ({ userId: p.user_id, name: p.user, username: p.username, botId: p.bot_id, stopped: !!p.stopped_at, since: p.created_at.toISOString() }));
}

// ——— Код для входа ———

registerCodeSender({
  id: 'telegram', name: mark('Код в Телеграм'),
  ready: async (db) => (await db`select 1 from telegram_bots where kind = 'staff' and archived_at is null and secret is not null limit 1`).length > 0,
  async addressOf(db, user) {
    const p = await personOf(db, user.id);
    return p && !p.stopped_at && (await findBot(db, p.bot_id))?.secret ? String(p.tg_id) : null;
  },
  async send(sql, { address, text }) {
    try {
      const p = await personByTg(sql, Number(address));
      const bot = p && (await findBot(sql, p.bot_id));
      if (!bot) throw new TelegramError(tr('Бот отключён'));
      await sendNow(sql, wayOf(bot, p.name || address, { title: tr('Код для входа') }), p.tg_id, { text: `${text}\n${await codeNote(sql)}` });
    } catch (e) {
      // Ни кода, ни адреса в журнале нет.
      console.error(tr('Код в Телеграм:'), e instanceof TelegramError ? e.message : tr('неизвестная ошибка'));
      throw new AppError(502, 'send', 'Код в Телеграм не отправился. Выберите другой способ или обратитесь к администратору');
    }
  },
});

// ——— Маршруты ———

const kind = z.enum(Object.keys(NOTICES) as [NoticeKind, ...NoticeKind[]]);
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Укажите время');
const one = z.object({ id: z.guid('Не найдено') });
const fresh = { config: { fresh: true } };

export default async function people(app: FastifyInstance) {
  const { sql } = app;

  app.get('/telegram/mine', async (req): Promise<MyTelegram> => {
    const u = me(req);
    const p = await personOf(sql, u.id);
    const { must } = await loadTelegram(sql);
    return {
      bots: (await botsFor(sql, u.access)).map((b) => ({ id: b.id, name: b.name, username: b.username })), must,
      link: p && { username: p.username, name: p.name, botId: p.bot_id, kinds: p.kinds, quiet: p.quiet_from && p.quiet_to ? { from: p.quiet_from, to: p.quiet_to } : null, stopped: !!p.stopped_at, since: p.created_at.toISOString() },
    };
  });
  app.put('/telegram/mine', async (req) => {
    const u = me(req);
    const b = read(z.object({ kinds: z.array(kind).max(100).optional(), quiet: z.object({ from: time, to: time }).refine((q) => q.from !== q.to, 'Начало и конец совпадают').nullable().optional() }), req.body);
    const done = await sql`update telegram_people set ${sql({ ...(b.kinds ? { kinds: [...new Set(b.kinds)] } : {}), ...(b.quiet === undefined ? {} : { quiet_from: b.quiet?.from ?? null, quiet_to: b.quiet?.to ?? null }), user_id: u.id })} where user_id = ${u.id} returning 1 as ok`;
    if (!done.length) throw bad('Сначала привяжите свой Телеграм');
    return { ok: true };
  });
  /** Привязанный Телеграм может стать и вторым шагом входа, поэтому перед этим человек подтверждает, что это он. */
  app.post('/telegram/link', fresh, async (req, reply): Promise<TelegramLink> => {
    const u = me(req);
    needOutside();
    const { botId } = read(z.object({ botId: z.guid().nullish() }), req.body);
    const bots = await botsFor(sql, u.access);
    const bot = botId ? bots.find((b) => b.id === botId) : bots[0];
    if (!bot) throw missing('Бота, который вам открыт, пока нет. Его подключает администратор');
    const code = newToken();
    const [l] = await sql<{ expires_at: Date }[]>`insert into telegram_links (user_id, hash, bot_id, expires_at) values (${u.id}, ${tokenHash(code)}, ${bot.id}, now() + make_interval(mins => ${LIFE_MINUTES}))
      on conflict (user_id) do update set hash = excluded.hash, bot_id = excluded.bot_id, expires_at = excluded.expires_at returning expires_at`;
    const url = `https://t.me/${bot.username}?start=${code}`;
    reply.header('cache-control', 'no-store');
    return { url, qr: toSVG({ bcid: 'qrcode', text: url, scale: 4 }), until: l.expires_at.toISOString() };
  });
  app.delete('/telegram/mine', fresh, async (req) => {
    const u = me(req);
    await atomic(sql, async (tx) => {
      await tx`select 1 from users where id = ${u.id} for no key update`;
      await unlink(tx, u.id, u.id, u.name);
      // Вместе с адресом исчезает и способ входа, который им пользовался. Последний обязательный так не убрать.
      if ((await tx`delete from signin_ways where user_id = ${u.id} and kind = 'telegram' returning 1 as ok`).length) await afterRemoval(tx, u);
    });
    return { ok: true };
  });

  app.get('/telegram/people/:id', async (req): Promise<{ person: LinkedPerson | null }> => {
    need(req, 'users', 'telegram');
    const { id } = read(one, req.params);
    if (!(await sql`select 1 from users where id = ${id}`).length) throw missing('Такого сотрудника нет');
    return { person: (await listPeople(sql)).find((p) => p.userId === id) ?? null };
  });
  app.delete('/telegram/people/:id', fresh, async (req) => {
    const u = need(req, 'users');
    const { id } = read(one, req.params);
    if (id === u.id) throw bad('Свой Телеграм отвязывают в личном кабинете');
    await atomic(sql, async (tx) => {
      const x = await lockUser(tx, id);
      needTarget(u, x);
      const [way] = await tx`select 1 from signin_ways where user_id = ${id} and kind = 'telegram'`;
      if (way) {
        const limits = await Limits.load(tx, u);
        if (!x.roleIds.every((r) => limits.fits(r))) throw forbidden('Этот сотрудник входит с кодом из Телеграма, а права у него шире ваших. Отвязать может администратор');
        await needBelow(tx, u, x);
        await tx`delete from signin_ways where user_id = ${id} and kind = 'telegram'`;
      }
      await unlink(tx, id, u.id, x.name);
      await notify(tx, [id], phrase('{name} отвязывает ваш Телеграм от учётной записи', { name: u.name }), '/me/notices');
    });
    return { ok: true };
  });

  async function unlink(tx: Db, userId: string, byId: string, name: string): Promise<void> {
    const [gone] = await tx<Person[]>`delete from telegram_people where user_id = ${userId} returning *`;
    if (!gone) throw conflict('Телеграм не привязан');
    await tx`delete from telegram_links where user_id = ${userId}`;
    await tx`delete from telegram_jobs where user_id = ${userId}`;
    await tx`delete from telegram_talks where tg_id = ${gone.tg_id}`;
    await audit(tx, { userId: byId, action: 'unlink', entity: 'telegram', entityId: userId, title: name, data: { account: gone.username ? `@${gone.username}` : gone.name } });
    await tell(tx, userId);
  }
}

/** Сотрудник, который нажал кнопку. Привязка сама прав не даёт: каждый раз читаются роли и состояние учётной записи. */
export async function openPerson(app: FastifyInstance, bot: Bot, tgId: number): Promise<{ person: Person; who: Awaited<ReturnType<typeof actAs>> } | null> {
  const person = await personByTg(app.sql, tgId);
  if (!person) return null;
  const who = await actAs(app, person.user_id);
  if (who && !fits(bot, who.user.access)) throw forbidden('Этот бот работает для другой команды');
  return { person, who };
}
