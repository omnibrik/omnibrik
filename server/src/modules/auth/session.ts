// Сеансы: чтение на каждый запрос и что ему открыто. Решение принимается здесь одно на все маршруты.
import type { FastifyReply, FastifyRequest } from 'fastify';
import { choicesOf } from '@crm/shared/choices';
import { isAdmin } from '@crm/shared/rights';
import { hoursOpen, type SigninSettings } from '@crm/shared/signin';
import { config } from '../../config.ts';
import { loadUser, type SessionUser } from '../../core/access.ts';
import { AppError, forbidden } from '../../core/errors.ts';
import { leaveTabs } from '../../core/events.ts';
import { inside } from '../../core/inside.ts';
import { userLang } from '../../core/lang.ts';
import { newToken, tokenHash } from '../../core/security.ts';
import type { Db, Sql } from '../../db.ts';
import { ipAllowed } from '../../core/net.ts';
import { loadWorkdays, weekday, zoned } from '../engine/time.ts';
import { agentOf, cookieOptions } from './device.ts';
import { parseSettings, secondSince } from './settings.ts';
import { usableWays } from './ways.ts';

export interface Session {
  id: string;
  /** Человек подтвердил, что это он, не больше 10 минут назад. */
  fresh: boolean;
  /** Второй шаг пройден. */
  second: boolean;
}
declare module 'fastify' {
  interface FastifyRequest {
    /** Сеанс браузера. null: без входа или внутренний запрос. */
    session: Session | null;
  }
  interface FastifyContextConfig {
    /** Что открыто, пока вход не закончен. out: всегда; step: второй шаг ещё не пройден; setup: то же и ещё его настройка, если она обязательна. */
    signin?: 'out' | 'step' | 'setup';
    /** Важное: просит войти ещё раз, если с прошлого раза прошло больше минут, чем разрешила компания (freshMinutes). */
    fresh?: boolean;
  }
}

// Копия открывается по тому же адресу, поэтому её куки называются иначе: сеансы не смешиваются.
const COOKIE = config.sandbox ? 'crm_copy_session' : 'crm_session';

export const giveSession = (reply: FastifyReply, token: string) => reply.setCookie(COOKIE, token, { ...cookieOptions, maxAge: 366 * 86_400 });
export const forgetSession = (reply: FastifyReply) => reply.clearCookie(COOKIE, { path: '/' });
export const sessionHash = (req: FastifyRequest): Buffer => tokenHash(req.cookies[COOKIE] ?? '');

export async function startSession(tx: Db, req: FastifyRequest, o: { userId: string; deviceId: string; second: boolean; idleMinutes: number }): Promise<string> {
  const token = newToken();
  await tx`insert into sessions (token_hash, user_id, device_id, second_at, expires_at, ip, agent)
    values (${tokenHash(token)}, ${o.userId}, ${o.deviceId}, ${o.second ? tx`now()` : null}, now() + make_interval(mins => ${o.idleMinutes}), ${req.ip}, ${agentOf(req)})`;
  return token;
}
/** Доверие выросло: у сеанса новый номер, прежний больше не действует. */
export async function raiseSession(tx: Db, sessionId: string, o: { second?: boolean; proved?: boolean }): Promise<string> {
  const token = newToken();
  const [s] = await tx`update sessions set token_hash = ${tokenHash(token)}, second_at = ${o.second ? tx`now()` : tx`second_at`}, proved_at = ${o.proved ? tx`now()` : tx`proved_at`} where id = ${sessionId} returning 1 as ok`;
  if (!s) throw new AppError(401, 'login', 'Нужно войти');
  return token;
}
/** Закрывает все входы сотрудника: при блокировке, увольнении, сбросе и смене пароля. keep: какой сеанс оставить. */
export async function dropSessions(db: Db, userId: string, keep: string | null = null): Promise<void> {
  await db`delete from sessions where user_id = ${userId} and id is distinct from ${keep}`;
  await leaveTabs(db, { userId, keep });
  await db`delete from signin_flows where user_id = ${userId}`;
  await db`update signin_devices set trusted_at = null where user_id = ${userId} and trusted_at is not null and id is distinct from (select device_id from sessions where id = ${keep})`;
}

/** Закрывает один вход: выход, новый вход в том же браузере, «Выйти» у чужого устройства в списке. */
export async function dropSession(db: Db, where: { hash: Buffer } | { id: string | null; userId: string }): Promise<{ device_id: string } | undefined> {
  const [s] = await db<{ id: string; user_id: string; device_id: string }[]>`delete from sessions where ${'hash' in where ? db`token_hash = ${where.hash}` : db`user_id = ${where.userId} and id = ${where.id}`} returning id, user_id, device_id`;
  if (s) await leaveTabs(db, { userId: s.user_id, session: s.id });
  return s;
}
/** Какие сеансы ещё действуют: для открытых вкладок, которые сами ничего не спрашивают. */
export const aliveSessions = (sql: Sql) => async (ids: string[]): Promise<Set<string>> =>
  new Set((await sql<{ id: string }[]>`select s.id from sessions s join users u on u.id = s.user_id where s.id = any(${ids}::uuid[]) and s.expires_at > now() and u.status = 'active'`).map((s) => s.id));

export interface Open {
  user: SessionUser;
  session: Session;
  settings: SigninSettings;
}
/** Кто пришёл, без проверки, закончен ли вход. Маршрутам нужен admit или readSession. */
export async function openSession(sql: Sql, req: FastifyRequest): Promise<Open | null> {
  if (!req.cookies[COOKIE]) return null;
  const [s] = await sql`
    select s.id, s.user_id, extract(epoch from now() - s.proved_at) / 60 as proved, (select value from settings where key = 'choices') as choices, s.second_at is not null as second, extract(epoch from now() - s.seen_at) / 60 as idle, extract(epoch from now() - s.created_at) / 86400 as age,
      (select value from settings where key = 'signin') as settings
    from sessions s join users u on u.id = s.user_id where s.token_hash = ${sessionHash(req)} and s.expires_at > now() and u.status = 'active' and u.kind = 'person'`;
  if (!s) return null;
  const settings = parseSettings(s.settings);
  // В пробной копии часы переводят вперёд, а её саму открывает только рабочий сервер.
  if (!config.sandbox && (s.idle > settings.idleMinutes || s.age > settings.sessionDays)) return null;
  // Открытая и забытая вкладка сама обновляет данные. Такой запрос не считается действием человека.
  if (s.idle > Math.min(5, settings.idleMinutes / 15) && req.headers['x-away'] !== '1') await sql`update sessions set seen_at = now(), expires_at = now() + make_interval(mins => ${settings.idleMinutes}) where id = ${s.id}`;
  const user = await loadUser(sql, s.user_id);
  return user && { user, session: { id: s.id, fresh: s.proved < choicesOf(s.choices).freshMinutes, second: s.second }, settings };
}

/** Можно ли этому человеку войти с этого адреса и в это время. Администратора это не касается: иначе ошибка в настройке закрыла бы систему всем. */
export async function needPlace(db: Db, user: Pick<SessionUser, 'access' | 'roleIds'>, settings: SigninSettings, ip: string): Promise<void> {
  if (config.sandbox || isAdmin(user.access)) return;
  const rules = user.roleIds.map((r) => settings.rules[r]).filter((r) => r !== undefined);
  if (rules.some((r) => !ipAllowed(r.ips, ip))) throw new AppError(403, 'outside', 'Из этой сети входить нельзя. Подключитесь к сети компании или обратитесь к администратору');
  const hours = rules.flatMap((r) => (r.hours ? [r.hours] : []));
  if (!hours.length) return;
  const { date, minutes } = zoned(new Date(), (await loadWorkdays(db)).timezone);
  if (!hours.every((h) => hoursOpen(h, weekday(date), minutes))) throw new AppError(403, 'outside', 'Сейчас нерабочее время, и вход для вашей роли закрыт. Часы задаёт администратор');
}

/** Чего не хватает, чтобы считать вход законченным. */
async function unfinished(db: Db, { user, session, settings }: Open): Promise<'step' | 'setup' | null> {
  if (session.second) return null;
  if ((await usableWays(db, user.id, settings)).length) return 'step';
  // Сначала человек меняет временный пароль, потом настраивает второй шаг.
  return !user.mustChangePassword && (await isRequired(db, settings, user.roleIds)) ? 'setup' : null;
}
export async function isRequired(db: Db, settings: SigninSettings, roleIds: string[]): Promise<boolean> {
  const since = secondSince(settings, roleIds);
  return since !== null && since <= zoned(new Date(), (await loadWorkdays(db)).timezone).date;
}

/** Пускает запрос дальше или объясняет, чего не хватает. Вызывается один раз на запрос, до любого маршрута. */
export async function admit(sql: Sql, req: FastifyRequest): Promise<SessionUser> {
  const open = await openSession(sql, req);
  if (!open) throw new AppError(401, 'login', 'Нужно войти');
  userLang(req, open.user.lang);
  req.session = open.session;
  const { signin, fresh } = req.routeOptions.config;
  if (signin !== 'out') {
    await needPlace(sql, open.user, open.settings, req.ip);
    const left = await unfinished(sql, open);
    if (left === 'step' && signin !== 'step') throw new AppError(403, 'second_step', 'Подтвердите вход вторым шагом');
    if (left === 'setup' && !signin) throw new AppError(403, 'second_setup', 'Для вашей роли нужен второй шаг входа. Настройте его, чтобы продолжить');
  }
  if (fresh) needFresh(req);
  return open.user;
}
/** Для маршрутов вне /api. null и тогда, когда вход не закончен. */
export async function readSession(sql: Sql, req: FastifyRequest): Promise<SessionUser | null> {
  const open = await openSession(sql, req);
  if (!open || open.user.mustChangePassword || (await unfinished(sql, open))) return null;
  return needPlace(sql, open.user, open.settings, req.ip).then(() => open.user, () => null);
}
/** Внутренних запросов это не касается: их делает уже проверенный маршрут или ключ со своими разрешениями. Кто передаёт чужую правку как есть, ставит stale. */
export function needFresh(req: FastifyRequest): void {
  // В пробную копию входят по билету, пароля у её сотрудников нет.
  if ((inside()?.stale || (req.session && !req.session.fresh)) && !config.sandbox) throw new AppError(403, 'prove', 'Подтвердите, что это вы: войдите ещё раз');
}
/** Изменяющие запросы без входа тоже требуют свой заголовок: чужой сайт его не добавит. */
export async function needOwnPage(req: FastifyRequest): Promise<void> {
  if (req.method !== 'GET' && req.headers['x-crm'] !== '1') throw forbidden('Запрос отклонён');
}
