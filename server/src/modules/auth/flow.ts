// Ход входа: пароль, второй шаг, вход по ключу, повторное подтверждение и восстановление пароля.
// Пока вход не закончен, у браузера есть только кука начатого входа. Сеанс появляется в самом конце, в finish.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { mark, phrase, tr } from '@crm/shared/i18n';
import { isAdmin } from '@crm/shared/rights';
import { CODE_KINDS, isCodeKind, WAY_KINDS, type CodeKind, type SecondAsk, type SigninOptions, type SigninReply, type SigninSettings, type WayKind } from '@crm/shared/signin';
import { read } from '../../core/read.ts';
import { config } from '../../config.ts';
import { loadAccess, loadUser, type SessionUser } from '../../core/access.ts';
import { flowMinutes, getSender, issueCode, readySenders, sendLater, takeCode } from '../../core/codes.ts';
import { AppError, bad, forbidden } from '../../core/errors.ts';
import { audit, notify } from '../../core/events.ts';
import { inLang } from '../../core/lang.ts';
import { checkPassword, hashPassword, newToken, passwordProblem, tokenHash } from '../../core/security.ts';
import type { Db } from '../../db.ts';
import { attempt, netOf } from './attempts.ts';
import { isNear } from './near.ts';
import { agentOf, cookieOptions, deviceName, deviceOf, giveDevice, keepDevice } from './device.ts';
import { askKey, keysWork, readKey, signedSchema } from './keys.ts';
import { dropSession, dropSessions, forgetSession, giveSession, needOwnPage, needPlace, openSession, raiseSession, sessionHash, startSession } from './session.ts';
import { loadSettings } from './settings.ts';
import { backupsLeft, codeSchema, masked, takeAppCode, takeBackup, usableWays } from './ways.ts';

const COOKIE = config.sandbox ? 'crm_copy_signin' : 'crm_signin';
const decoy = hashPassword(mark('нет такого сотрудника'));
const closed = () => new AppError(403, 'blocked', 'Доступ закрыт. Обратитесь к администратору');
const again = () => new AppError(409, 'start_over', 'Время вышло. Начните сначала');
const wrongCode = () => bad('Код не подошёл или устарел', { code: 'Код не подошёл' });

const byKey = (s: SigninSettings) => s.keyLogin && s.ways.includes('key') && keysWork();

interface Flow {
  id: string;
  purpose: 'login' | 'prove' | 'recover';
  stage: 'key' | 'code' | 'second' | 'password';
  user_id: string | null;
  session_id: string | null;
  login: string;
  via: CodeKind | null;
}

export default async function flow(app: FastifyInstance) {
  const { sql } = app;

  const keep = (reply: FastifyReply, token: string, minutes: number) => reply.setCookie(COOKIE, token, { ...cookieOptions, path: '/api', maxAge: minutes * 60 });
  async function begin(req: FastifyRequest, reply: FastifyReply, o: Pick<Flow, 'purpose' | 'stage'> & Partial<Flow>): Promise<string> {
    const token = newToken();
    await sql`delete from signin_flows where token_hash = ${tokenHash(req.cookies[COOKIE] ?? '')}`;
    const minutes = await flowMinutes(sql);
    const [f] = await sql<{ id: string }[]>`insert into signin_flows (token_hash, purpose, stage, user_id, session_id, login, via, expires_at)
      values (${tokenHash(token)}, ${o.purpose}, ${o.stage}, ${o.user_id ?? null}, ${o.session_id ?? null}, ${o.login ?? ''}, ${o.via ?? null}, now() + make_interval(mins => ${minutes})) returning id`;
    keep(reply, token, minutes);
    return f.id;
  }
  async function current(req: FastifyRequest, ...stages: Flow['stage'][]): Promise<Flow> {
    const [f] = await sql<Flow[]>`select * from signin_flows where token_hash = ${tokenHash(req.cookies[COOKIE] ?? '')} and expires_at > now()`;
    if (!f || !stages.includes(f.stage)) throw again();
    return f;
  }
  /** Начатый вход заканчивается один раз, даже если верный код прислали двумя запросами сразу. */
  const close = async (tx: Db, id: string) => {
    if (!(await tx`delete from signin_flows where id = ${id} returning 1 as ok`).length) throw again();
  };
  const forget = (reply: FastifyReply) => reply.clearCookie(COOKIE, { path: '/api' });

  /** Чем пройти второй шаг. null: у человека его нет. except: этим способом уже пришёл код восстановления. */
  async function ask(userId: string, settings: SigninSettings, except: string | null = null): Promise<SecondAsk | null> {
    const ways = await usableWays(sql, userId, settings);
    if (!ways.length) return null;
    const open = ways.filter((w) => w.kind !== except);
    return { ways: open.map((w) => ({ kind: w.kind, to: masked(w.kind, w.address) })), backup: (await backupsLeft(sql, userId)) > 0, rememberDays: settings.rememberDays };
  }

  /** Единственное место, где появляется сеанс. Здесь ещё раз проверяется, что человеку можно войти. */
  async function finish(req: FastifyRequest, reply: FastifyReply, o: { userId: string; flowId?: string; second: WayKind | 'backup' | 'device' | null; remember?: boolean }): Promise<SigninReply> {
    const settings = await loadSettings(sql);
    const made = await sql.begin(async (tx) => {
      // Блокировка строки: увольнение, которое идёт в эту же секунду, либо отменит вход, либо закроет готовый сеанс.
      const [u] = await tx<{ id: string; name: string; login: string }[]>`select id, name, login from users where id = ${o.userId} and status = 'active' and kind = 'person' for share`;
      if (!u) throw closed();
      if (o.flowId) await close(tx, o.flowId);
      const device = await keepDevice(tx, req, u.id);
      if (o.remember && settings.rememberDays > 0) await tx`update signin_devices set trusted_at = now() where id = ${device.id}`;
      await dropSession(tx, { hash: sessionHash(req) });
      const token = await startSession(tx, req, { userId: u.id, deviceId: device.id, second: o.second !== null, idleMinutes: settings.idleMinutes });
      await tx`insert into login_attempts (login, ip, device_id, ok) values (${u.login}, ${netOf(req.ip)}, ${device.id}, true)`;
      await audit(tx, { userId: u.id, action: 'login', entity: 'user', entityId: u.id, title: u.name, data: { way: o.second } });
      if (device.fresh) await notify(tx, [u.id], phrase('Вход с нового устройства: {device}, адрес {ip}. Если это были не вы, смените пароль и выйдите на всех устройствах', { device: deviceName(agentOf(req)), ip: req.ip }), '/me/security');
      return { token, device: device.token };
    });
    // Кука сеанса идёт первой: на это рассчитывают программы, которые читают ответ сами.
    giveSession(reply, made.token);
    giveDevice(reply, made.device);
    if (o.flowId) forget(reply);
    return { ok: true };
  }
  /** Человек подтвердил, что это он: сеанс тот же, номер у него новый. */
  async function proved(reply: FastifyReply, o: { userId: string; sessionId: string; flowId?: string; second: boolean; remember?: boolean }): Promise<SigninReply> {
    const settings = await loadSettings(sql);
    const token = await sql.begin(async (tx) => {
      const [u] = await tx`select 1 from users where id = ${o.userId} and status = 'active' for share`;
      if (!u) throw closed();
      if (o.flowId) await close(tx, o.flowId);
      if (o.remember && settings.rememberDays > 0) await tx`update signin_devices set trusted_at = now() where id = (select device_id from sessions where id = ${o.sessionId}) and user_id = ${o.userId}`;
      return raiseSession(tx, o.sessionId, { proved: true, second: o.second });
    });
    giveSession(reply, token);
    if (o.flowId) forget(reply);
    return { ok: true };
  }

  const checked = async (req: FastifyRequest, login: string, password: string, kind: 'password' | 'prove' = 'password') => {
    const clear = await attempt(sql, kind, login, req);
    const [u] = await sql<{ id: string; password_hash: string; status: string }[]>`select id, password_hash, status from users where login = ${login}`;
    // Для несуществующего логина и для агента, у которого пароля нет, считаем столько же: по времени ответа их не отличить.
    const own = u?.password_hash.includes('$') ? u.password_hash : null;
    const right = await checkPassword(password, own ?? (await decoy));
    if (!right || !own) return null;
    await clear();
    return u;
  };

  const open = { config: { public: true }, preHandler: needOwnPage };

  // ——— Вход ———

  app.get('/signin/options', { config: { public: true } }, async (req): Promise<SigninOptions> => {
    const s = await loadSettings(sql);
    const ready = new Set((await readySenders(sql)).map((x) => x.id));
    // Постороннему незачем знать, что в систему ещё никто не входил: подсказка видна только у себя.
    const people = isNear(req) ? await sql<{ fresh: boolean }[]>`select must_change_password as fresh from users where kind = 'person' limit 2` : [];
    return { keyLogin: byKey(s), recovery: s.recovery.filter((k) => ready.has(k)), ...(people.length === 1 && people[0].fresh ? { first: true as const } : {}) };
  });

  app.post('/login', { config: { public: true } }, async (req, reply): Promise<SigninReply> => {
    const { login, password } = read(z.object({ login: z.string().trim().toLowerCase().max(100), password: z.string().max(200) }), req.body);
    const u = await checked(req, login, password);
    if (!u) throw new AppError(401, 'wrong', 'Неверный логин или пароль');
    const user = u.status === 'active' ? await loadUser(sql, u.id) : null;
    if (!user) throw closed();
    const settings = await loadSettings(sql);
    await needPlace(sql, user, settings, req.ip);
    const second = await ask(u.id, settings);
    if (!second) return finish(req, reply, { userId: u.id, second: null });
    const trusted = (await deviceOf(sql, req, login))?.trustedAt;
    if (trusted && trusted.getTime() > Date.now() - settings.rememberDays * 86_400_000) return finish(req, reply, { userId: u.id, second: 'device' });
    await begin(req, reply, { purpose: 'login', stage: 'second', user_id: u.id, login });
    return { ok: false, second };
  });

  app.post('/logout', { config: { signin: 'out' } }, async (req, reply) => {
    await dropSession(sql, { hash: sessionHash(req) });
    forgetSession(reply);
    return { ok: true };
  });

  /** Ключ вместо пароля. С открытым сеансом это повторное подтверждение. */
  app.post('/signin/key/ask', open, async (req, reply) => {
    const s = await loadSettings(sql);
    if (!byKey(s)) throw forbidden('Вход по ключу выключен');
    const o = await openSession(sql, req);
    const id = await begin(req, reply, o ? { purpose: 'prove', stage: 'key', user_id: o.user.id, session_id: o.session.id, login: o.user.login } : { purpose: 'login', stage: 'key' });
    return askKey(sql, `key:${id}`, { userId: o?.user.id ?? null, verify: true });
  });
  app.post('/signin/key', open, async (req, reply): Promise<SigninReply> => {
    const { key } = read(z.object({ key: signedSchema }), req.body);
    const f = await current(req, 'key');
    const settings = await loadSettings(sql);
    if (!byKey(settings)) throw again();
    const clear = await attempt(sql, 'key', f.login || tr('(ключ)'), req);
    const mine = await readKey(sql, `key:${f.id}`, key, { userId: f.user_id, verify: true });
    if (!mine) throw new AppError(401, 'wrong', 'Ключ не подошёл. Войдите с паролем');
    await clear();
    const user = await loadUser(sql, mine.userId);
    if (!user) throw closed();
    await needPlace(sql, user, settings, req.ip);
    return f.purpose === 'prove' ? proved(reply, { userId: user.id, sessionId: f.session_id!, flowId: f.id, second: true }) : finish(req, reply, { userId: user.id, flowId: f.id, second: 'key' });
  });

  // ——— Второй шаг ———

  const second = async (req: FastifyRequest) => {
    const f = await current(req, 'second');
    const ways = await usableWays(sql, f.user_id!, await loadSettings(sql));
    return { f, ways: ways.filter((w) => w.kind !== f.via) };
  };
  app.post('/signin/second/send', open, async (req, reply) => {
    const { way } = read(z.object({ way: z.enum(CODE_KINDS) }), req.body);
    const { f, ways } = await second(req);
    const w = ways.find((x) => x.kind === way);
    if (!w) throw bad('Этим способом войти нельзя. Выберите другой');
    await attempt(sql, 'send', f.login, req);
    const code = await issueCode(sql, `second:${f.id}:${way}`);
    // Код могли попросить под конец: вход ждёт его столько же, сколько он действует.
    const minutes = await flowMinutes(sql);
    await sql`update signin_flows set expires_at = now() + make_interval(mins => ${minutes}) where id = ${f.id}`;
    keep(reply, req.cookies[COOKIE]!, minutes);
    await getSender(way)!.send(sql, { address: w.address!, code, text: tr('Код для входа: {code}. Никому его не говорите', { code }) });
    return { ok: true, to: masked(way, w.address) };
  });
  app.post('/signin/second/key', open, async (req) => {
    const { f, ways } = await second(req);
    if (!ways.some((w) => w.kind === 'key')) throw bad('Этим способом войти нельзя. Выберите другой');
    return askKey(sql, `second:${f.id}:key`, { userId: f.user_id!, verify: false });
  });
  app.post('/signin/second', open, async (req, reply): Promise<SigninReply> => {
    const b = read(z.object({ way: z.enum([...WAY_KINDS, 'backup']), code: codeSchema.default(''), key: signedSchema.optional(), remember: z.boolean().default(false) }), req.body);
    const { f, ways } = await second(req);
    const userId = f.user_id!;
    if (b.way !== 'backup' && !ways.some((w) => w.kind === b.way)) throw bad('Этим способом войти нельзя. Выберите другой');
    const clear = await attempt(sql, 'code', f.login, req);
    let ok = false;
    if (b.way === 'app') ok = await takeAppCode(sql, userId, b.code);
    else if (b.way === 'backup') ok = await takeBackup(sql, userId, b.code);
    else if (b.way === 'key') ok = !!b.key && !!(await readKey(sql, `second:${f.id}:key`, b.key, { userId, verify: false }));
    else ok = !!(await takeCode(sql, `second:${f.id}:${b.way}`, b.code));
    if (!ok) {
      if (f.purpose === 'login') await warnOwner(userId, f.login);
      throw b.way === 'key' ? bad('Ключ не подошёл. Попробуйте ещё раз или выберите другой способ') : wrongCode();
    }
    await clear();
    if (isCodeKind(b.way)) await sql`update signin_ways set seen_at = now() where user_id = ${userId} and kind = ${b.way}`;
    if (b.way === 'backup') await notify(sql, [userId], phrase('Для входа использован запасной код, осталось {n}. Если это были не вы, смените пароль', { n: await backupsLeft(sql, userId) }), '/me/security');
    if (f.purpose === 'login') return finish(req, reply, { userId, flowId: f.id, second: b.way, remember: b.remember });
    if (f.purpose === 'prove') return proved(reply, { userId, sessionId: f.session_id!, flowId: f.id, second: true, remember: b.remember });
    await sql`update signin_flows set stage = 'password' where id = ${f.id}`;
    return { ok: true };
  });
  /** Пароль верный, а код нет, и так пять раз: похоже, пароль знает кто-то ещё. Чаще раза в час не пишем. */
  async function warnOwner(userId: string, login: string): Promise<void> {
    const [{ n }] = await sql<{ n: number }[]>`select count(*) as n from login_attempts where kind = 'code' and login = ${login} and not ok and at > now() - interval '15 minutes'`;
    if (n < 5) return;
    const text = phrase('Кто-то вводит ваш верный пароль, но ошибается во втором шаге. Если это не вы, сразу смените пароль');
    const [told] = await sql`select 1 from notifications where user_id = ${userId} and phrase ->> 'text' = ${text.text} and created_at > now() - interval '1 hour' limit 1`;
    if (!told) await notify(sql, [userId], text, '/me/security');
  }
  app.post('/signin/cancel', open, async (req, reply) => {
    await sql`delete from signin_flows where token_hash = ${tokenHash(req.cookies[COOKIE] ?? '')}`;
    forget(reply);
    return { ok: true };
  });

  // ——— Подтвердить, что это вы ———

  /** Без пароля, только если сеанс открыт, а второй шаг в нём ещё не пройден: его включили позже. */
  app.post('/signin/prove', { config: { signin: 'step' } }, async (req, reply): Promise<SigninReply> => {
    const { password } = read(z.object({ password: z.string().max(200).default('') }), req.body);
    const u = req.user!;
    const s = req.session!;
    const need = await ask(u.id, await loadSettings(sql));
    if (s.second || !need) {
      if (!(await checked(req, u.login, password, 'prove'))) throw bad('Неверный пароль', { password: 'Неверный пароль' });
      if (!need) return proved(reply, { userId: u.id, sessionId: s.id, second: false });
    }
    await begin(req, reply, { purpose: 'prove', stage: 'second', user_id: u.id, session_id: s.id, login: u.login });
    return { ok: false, second: need };
  });

  // ——— Восстановление пароля ———

  /** Ответ одинаков для всех логинов, и приходит он до того, как сервер начал искать сотрудника. */
  app.post('/signin/recover', open, async (req, reply) => {
    const { login, way } = read(z.object({ login: z.string().trim().toLowerCase().min(1, 'Напишите логин').max(100), way: z.enum(CODE_KINDS) }), req.body);
    const settings = await loadSettings(sql);
    const sender = settings.recovery.includes(way) ? getSender(way) : undefined;
    if (!sender || !(await sender.ready(sql))) throw forbidden('Восстановить пароль самому сейчас нельзя. Попросите администратора');
    await attempt(sql, 'recover', login, req);
    const id = await begin(req, reply, { purpose: 'recover', stage: 'code', login, via: way });
    sendLater(async () => {
      const [u] = await sql<{ id: string; team_id: string | null; lang: SessionUser['lang'] }[]>`select id, team_id, lang from users where login = ${login} and status = 'active' and kind = 'person'`;
      const address = u ? await sender.addressOf(sql, u) : null;
      // Администратор восстанавливает пароль сам, только если есть второй шаг другим способом: одного чужого телефона для полного доступа мало.
      const others = u ? (await usableWays(sql, u.id, settings)).filter((w) => w.kind !== way) : [];
      const allowed = u && address && (others.length || !isAdmin(await loadAccess(sql, u.id, u.team_id)));
      const code = await issueCode(sql, `recover:${id}`);
      if (!allowed) return;
      await sql`update signin_flows set user_id = ${u.id} where id = ${id}`;
      await sender.send(sql, { address, code, text: inLang(u.lang, () => tr('Код для восстановления пароля: {code}. Никому его не говорите', { code })) });
    });
    return { ok: true };
  });
  app.post('/signin/recover/check', open, async (req): Promise<SigninReply> => {
    const { code } = read(z.object({ code: codeSchema }), req.body);
    const f = await current(req, 'code');
    const clear = await attempt(sql, 'restore', f.login, req);
    if (!(await takeCode(sql, `recover:${f.id}`, code)) || !f.user_id) throw wrongCode();
    await clear();
    const need = await ask(f.user_id, await loadSettings(sql), f.via);
    if (need && !need.ways.length && !need.backup) throw forbidden('Второй шаг входа приходит туда же, куда и этот код, поэтому сам пароль восстановить нельзя. Попросите администратора');
    await sql`update signin_flows set stage = ${need ? 'second' : 'password'} where id = ${f.id}`;
    return need ? { ok: false, second: { ...need, rememberDays: 0 } } : { ok: true };
  });
  app.post('/signin/recover/password', open, async (req, reply) => {
    const { next } = read(z.object({ next: z.string().max(200) }), req.body);
    const f = await current(req, 'password');
    const problem = passwordProblem(next, f.login);
    if (problem) throw bad(problem, { next: problem });
    const hash = await hashPassword(next);
    await sql.begin(async (tx) => {
      const [u] = await tx<{ name: string }[]>`select name from users where id = ${f.user_id} and status = 'active' for no key update`;
      if (!u) throw closed();
      await close(tx, f.id);
      await tx`update users set password_hash = ${hash}, must_change_password = false, updated_at = now() where id = ${f.user_id}`;
      await dropSessions(tx, f.user_id!);
      await audit(tx, { userId: f.user_id, action: 'recover_password', entity: 'user', entityId: f.user_id, title: u.name, data: { way: f.via } });
      await notify(tx, [f.user_id!], phrase('Пароль изменён через восстановление. Если это были не вы, сразу сообщите администратору'), '/me/security');
    });
    forget(reply);
    return { ok: true };
  });
}
