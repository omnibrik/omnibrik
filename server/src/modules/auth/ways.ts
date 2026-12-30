// Способы второго шага: у кого что настроено и как это меняют.
import { toSVG } from 'bwip-js/node';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { phrase, tr } from '@crm/shared/i18n';
import { CODE_KINDS, isCodeKind, WAY_KINDS, type CodeKind, type ContactKind, type DeviceView, type MySignin, type SigninSettings, type UserSignin, type WayAdded, type WayKind } from '@crm/shared/signin';
import { read } from '../../core/read.ts';
import { me, need, type SessionUser } from '../../core/access.ts';
import { getSender, issueCode, readySenders, takeCode } from '../../core/codes.ts';
import { bad, conflict, forbidden, missing } from '../../core/errors.ts';
import { audit, notify } from '../../core/events.ts';
import { backupCode, codeHash, openSecret, sealSecret } from '../../core/security.ts';
import type { Db } from '../../db.ts';
import { Limits } from '../access/limits.ts';
import { isPeer, lockUser, needTarget } from '../access/staff.ts';
import { loadBrand } from '../brand.ts';
import { atomic } from '../engine/run.ts';
import { attempt } from './attempts.ts';
import { agentOf, deviceName } from './device.ts';
import { askNewKey, createdSchema, readNewKey, saveKey } from './keys.ts';
import { dropSession, dropSessions, giveSession, isRequired, raiseSession } from './session.ts';
import { loadSettings, secondSince, whyNot } from './settings.ts';
import { phoneSchema } from './sms.ts';
import { findStep, newSecret, totpUri } from './totp.ts';

export interface UsableWay {
  kind: WayKind;
  /** Куда придёт код. null: у приложения и ключа. */
  address: string | null;
}
/** Чем этот человек может пройти второй шаг прямо сейчас: способ настроен, включён администратором и работает. */
export async function usableWays(db: Db, userId: string, settings: SigninSettings): Promise<UsableWay[]> {
  if (!settings.ways.length) return [];
  const have = new Set((await db<{ kind: WayKind }[]>`select distinct kind from signin_ways where user_id = ${userId} and confirmed_at is not null and kind = any(${settings.ways})`).map((w) => w.kind));
  const out: UsableWay[] = [];
  for (const kind of WAY_KINDS) {
    if (!have.has(kind) || (await whyNot(db, kind))) continue;
    const address = isCodeKind(kind) ? await getSender(kind)!.addressOf(db, { id: userId }) : null;
    if (address || !isCodeKind(kind)) out.push({ kind, address });
  }
  return out;
}
/** «+1•••••23», «i•••@mail.ru». Номер чата Телеграма человеку ничего не скажет. */
export function masked(kind: WayKind, address: string | null): string | null {
  if (!address || kind === 'telegram') return null;
  if (kind === 'email') return address.replace(/^(.).*(@.*)$/, '$1•••$2');
  return `${address.slice(0, 2)}•••••${address.slice(-2)}`;
}

/** Код из приложения. Один и тот же код второй раз не подойдёт, даже если два запроса пришли одновременно. */
export async function takeAppCode(db: Db, userId: string, code: string): Promise<boolean> {
  const apps = await db<{ id: string; secret: Buffer; step: number }[]>`select id, secret, step from signin_ways where user_id = ${userId} and kind = 'app' and confirmed_at is not null`;
  for (const a of apps) {
    const step = findStep(openSecret(a.secret), code, a.step);
    if (step === null) continue;
    const [mine] = await db`update signin_ways set step = ${step}, seen_at = now() where id = ${a.id} and step < ${step} returning 1 as ok`;
    if (mine) return true;
  }
  return false;
}

// ——— Запасные коды ———

const BACKUPS = 10;
const backupScope = (userId: string) => `backup:${userId}`;
async function newBackups(tx: Db, userId: string): Promise<string[]> {
  const codes = Array.from({ length: BACKUPS }, backupCode);
  await tx`delete from signin_backups where user_id = ${userId}`;
  await tx`insert into signin_backups ${tx(codes.map((c) => ({ user_id: userId, hash: codeHash(backupScope(userId), c) })))}`;
  return codes;
}
export async function takeBackup(db: Db, userId: string, text: string): Promise<boolean> {
  const m = /^([a-z0-9]{5})-?([a-z0-9]{5})$/.exec(text.toLowerCase().replace(/\s/g, ''));
  if (!m) return false;
  return (await db`delete from signin_backups where user_id = ${userId} and hash = ${codeHash(backupScope(userId), `${m[1]}-${m[2]}`)} returning 1 as ok`).length > 0;
}
export const backupsLeft = async (db: Db, userId: string): Promise<number> => (await db<{ n: number }[]>`select count(*) as n from signin_backups where user_id = ${userId}`)[0].n;

// ——— Изменения ———

const CONTACT_OF: Partial<Record<WayKind, ContactKind>> = { sms: 'phone', email: 'email' };
/** Человек видит каждое изменение своего входа: если это был не он, узнает сразу. */
async function record(tx: Db, u: SessionUser, action: string, data: unknown, text: ReturnType<typeof phrase>): Promise<void> {
  await audit(tx, { userId: u.id, action, entity: 'user', entityId: u.id, title: u.name, data });
  await notify(tx, [u.id], text, '/me/security');
}
const ADDED = phrase('В ваш вход добавлен новый способ. Если это были не вы, смените пароль и сообщите администратору');
const REMOVED = phrase('Из вашего входа убран один из способов. Если это были не вы, смените пароль и сообщите администратору');

/** Вместе с первым способом человек получает запасные коды. */
async function added(tx: Db, u: SessionUser, kind: WayKind): Promise<WayAdded> {
  await record(tx, u, 'add_way', { way: kind }, ADDED);
  return { codes: (await backupsLeft(tx, u.id)) ? null : await newBackups(tx, u.id) };
}
/** Сейчас человек уже показал, что способ работает: этот сеанс прошёл второй шаг. */
async function raised(tx: Db, req: FastifyRequest): Promise<string | null> {
  return req.session && !req.session.second ? raiseSession(tx, req.session.id, { second: true }) : null;
}
const give = <T extends object>(reply: FastifyReply, token: string | null, body: T): T => {
  if (token) giveSession(reply, token);
  reply.header('cache-control', 'no-store');
  return body;
};
/** Последний способ нельзя убрать, пока второй шаг обязателен. Если способов не осталось, запасные коды тоже гаснут. */
export async function afterRemoval(tx: Db, u: SessionUser): Promise<void> {
  const settings = await loadSettings(tx);
  if (!(await usableWays(tx, u.id, settings)).length && (await isRequired(tx, settings, u.roleIds))) throw conflict('Для вашей роли второй шаг обязателен. Сначала добавьте другой способ, потом уберите этот');
  const [left] = await tx`select 1 from signin_ways where user_id = ${u.id} and confirmed_at is not null limit 1`;
  if (left) return;
  await tx`delete from signin_backups where user_id = ${u.id}`;
  await tx`update signin_devices set trusted_at = null where user_id = ${u.id}`;
}
/** Изменения входа одного человека идут по очереди: иначе двумя запросами сразу убрали бы два последних способа. */
const queue = (tx: Db, userId: string) => tx`select 1 from users where id = ${userId} for no key update`;

const uuid = z.guid('Не найдено');
const one = z.object({ id: uuid });
const wayName = z.string().trim().max(60, 'Слишком длинное название');
export const codeSchema = z.string().max(40).transform((x) => x.replace(/\s/g, ''));
const contactKind = z.enum(['email', 'phone']);
const contactScope = (userId: string, kind: ContactKind) => `contact:${userId}:${kind}`;
const setup = { config: { signin: 'setup' as const } };
const setupFresh = { config: { signin: 'setup' as const, fresh: true } };
const fresh = { config: { fresh: true } };

export default async function ways(app: FastifyInstance) {
  const { sql } = app;
  const needEnabled = async (kind: WayKind) => {
    if (!(await loadSettings(sql)).ways.includes(kind) || (await whyNot(sql, kind))) throw forbidden('Этот способ сейчас выключен. Выберите другой');
  };
  const senderFor = async (kind: ContactKind) => (await readySenders(sql)).find((s) => s.contact === kind);

  app.get('/signin/mine', setup, async (req): Promise<MySignin> => {
    const u = me(req);
    const settings = await loadSettings(sql);
    const list = await sql`select id, kind, name, created_at, seen_at from signin_ways where user_id = ${u.id} and confirmed_at is not null order by created_at`;
    const contacts = await sql`select kind, value, confirmed_at from signin_contacts where user_id = ${u.id} order by kind`;
    const offers: MySignin['offers'] = [];
    for (const kind of settings.ways) {
      if ((await whyNot(sql, kind)) || (isCodeKind(kind) && list.some((w) => w.kind === kind))) continue;
      offers.push({ kind, to: isCodeKind(kind) ? await getSender(kind)!.addressOf(sql, u) : null });
    }
    // Телеграм привязывает своя страница: пока он не привязан, предлагать здесь нечего.
    return {
      ways: list.map((w) => ({ id: w.id, kind: w.kind, name: w.name, createdAt: w.created_at, seenAt: w.seen_at })), offers: offers.filter((o) => o.kind !== 'telegram' || o.to),
      contacts: contacts.map((c) => ({ kind: c.kind, value: c.value, confirmedAt: c.confirmed_at })), contactKinds: (await readySenders(sql)).flatMap((s) => (s.contact ? [s.contact] : [])),
      backup: await backupsLeft(sql, u.id), since: secondSince(settings, u.roleIds),
    };
  });

  // ——— Приложение с кодами ———

  /** Секрет виден только сейчас: потом сервер его не отдаёт. */
  app.post('/signin/ways/app', setupFresh, async (req, reply) => {
    const u = me(req);
    await needEnabled('app');
    const secret = newSecret();
    const { name } = await loadBrand(sql);
    const uri = totpUri(secret, name, u.login);
    await sql`delete from signin_ways where user_id = ${u.id} and kind = 'app' and confirmed_at is null`;
    const [w] = await sql<{ id: string }[]>`insert into signin_ways (user_id, kind, secret) values (${u.id}, 'app', ${sealSecret(secret)}) returning id`;
    return give(reply, null, { id: w.id, secret, uri, qr: toSVG({ bcid: 'qrcode', text: uri, scale: 4 }) });
  });
  app.post('/signin/ways/app/:id', setup, async (req, reply) => {
    const u = me(req);
    const { id } = read(one, req.params);
    const b = read(z.object({ code: codeSchema, name: wayName.default('') }), req.body);
    await needEnabled('app');
    const clear = await attempt(sql, 'mine', u.login, req);
    const [w] = await sql<{ secret: Buffer }[]>`select secret from signin_ways where id = ${id} and user_id = ${u.id} and kind = 'app' and confirmed_at is null and created_at > now() - interval '1 hour'`;
    if (!w) throw missing('Время вышло. Начните настройку приложения заново');
    const step = findStep(openSecret(w.secret), b.code, 0);
    if (step === null) throw bad('Код не подошёл. Проверьте, что на телефоне верное время, и введите новый код', { code: 'Код не подошёл' });
    await clear();
    const r = await atomic(sql, async (tx) => {
      await queue(tx, u.id);
      const [done] = await tx`update signin_ways set confirmed_at = now(), step = ${step}, name = ${b.name} where id = ${id} and confirmed_at is null returning 1 as ok`;
      if (!done) throw conflict('Это приложение уже добавлено');
      return { body: await added(tx, u, 'app'), token: await raised(tx, req) };
    });
    return give(reply, r.token, r.body);
  });

  // ——— Ключ входа ———

  app.post('/signin/ways/key/ask', setupFresh, async (req) => {
    const u = me(req);
    await needEnabled('key');
    return askNewKey(sql, `new-key:${req.session!.id}`, { company: (await loadBrand(sql)).name, userId: u.id, login: u.login, name: u.name });
  });
  app.post('/signin/ways/key', setup, async (req, reply) => {
    const u = me(req);
    await needEnabled('key');
    const b = read(z.object({ key: createdSchema, name: wayName.default('') }), req.body);
    const key = await readNewKey(sql, `new-key:${req.session!.id}`, b.key);
    if (!key) throw bad('Ключ не подошёл. Попробуйте ещё раз');
    const r = await atomic(sql, async (tx) => {
      await queue(tx, u.id);
      await saveKey(tx, u.id, b.name || deviceName(agentOf(req)), key);
      return { body: await added(tx, u, 'key'), token: await raised(tx, req) };
    });
    return give(reply, r.token, r.body);
  });

  // ——— Код по SMS, на почту, в Телеграм ———

  /** Адрес уже подтверждён кодом, здесь его только разрешают использовать для входа. */
  app.post('/signin/ways/code', setupFresh, async (req, reply) => {
    const u = me(req);
    const { kind } = read(z.object({ kind: z.enum(CODE_KINDS) }), req.body);
    await needEnabled(kind);
    if (!(await getSender(kind)!.addressOf(sql, u))) throw bad(kind === 'telegram' ? 'Сначала привяжите свой Телеграм' : 'Сначала подтвердите адрес кодом');
    const r = await atomic(sql, async (tx) => {
      await queue(tx, u.id);
      const [made] = await tx`insert into signin_ways (user_id, kind, confirmed_at) values (${u.id}, ${kind}, now()) on conflict do nothing returning 1 as ok`;
      if (!made) throw conflict('Этот способ уже включён');
      const contact = CONTACT_OF[kind];
      const [recent] = contact ? await tx`select 1 from signin_contacts where user_id = ${u.id} and kind = ${contact} and confirmed_at > now() - interval '10 minutes'` : [];
      return { body: await added(tx, u, kind), token: recent ? await raised(tx, req) : null };
    });
    return give(reply, r.token, r.body);
  });

  app.patch('/signin/ways/:id', async (req) => {
    const u = me(req);
    const { id } = read(one, req.params);
    const { name } = read(z.object({ name: wayName.min(1, 'Напишите название') }), req.body);
    const done = await sql`update signin_ways set name = ${name} where id = ${id} and user_id = ${u.id} returning 1 as ok`;
    if (!done.length) throw missing('Такого способа нет');
    return { ok: true };
  });
  app.delete('/signin/ways/:id', fresh, async (req) => {
    const u = me(req);
    const { id } = read(one, req.params);
    await atomic(sql, async (tx) => {
      await queue(tx, u.id);
      const [gone] = await tx<{ kind: string }[]>`delete from signin_ways where id = ${id} and user_id = ${u.id} returning kind`;
      if (!gone) throw missing('Такого способа нет');
      await afterRemoval(tx, u);
      await record(tx, u, 'remove_way', { way: gone.kind }, REMOVED);
    });
    return { ok: true };
  });
  /** Прежние запасные коды перестают действовать. */
  app.post('/signin/backup', fresh, async (req, reply): Promise<WayAdded> => {
    const u = me(req);
    const codes = await atomic(sql, async (tx) => {
      await queue(tx, u.id);
      if (!(await tx`select 1 from signin_ways where user_id = ${u.id} and confirmed_at is not null limit 1`).length) throw bad('Запасные коды нужны вместе со вторым шагом. Сначала настройте его');
      await audit(tx, { userId: u.id, action: 'new_backups', entity: 'user', entityId: u.id, title: u.name });
      return newBackups(tx, u.id);
    });
    return give(reply, null, { codes });
  });

  // ——— Почта и телефон ———

  app.post('/signin/contacts', setupFresh, async (req) => {
    const u = me(req);
    const { kind } = read(z.object({ kind: contactKind }), req.body);
    const { value } = read(z.object({ value: kind === 'phone' ? phoneSchema : z.string().trim().toLowerCase().max(200).pipe(z.email('Проверьте адрес почты')) }), req.body);
    const sender = await senderFor(kind);
    if (!sender) throw bad(kind === 'phone' ? 'Подтвердить телефон пока нельзя: сервис SMS не подключён' : 'Подтвердить почту пока нельзя: почтовый ящик не подключён');
    await attempt(sql, 'send', u.login, req);
    const code = await issueCode(sql, contactScope(u.id, kind), { value });
    await sender.send(sql, { address: value, code, text: tr('Код подтверждения: {code}. Никому его не говорите', { code }) });
    return { ok: true };
  });
  app.post('/signin/contacts/confirm', setup, async (req) => {
    const u = me(req);
    const b = read(z.object({ kind: contactKind, code: codeSchema }), req.body);
    const clear = await attempt(sql, 'mine', u.login, req);
    const ok = await takeCode<{ value: string }>(sql, contactScope(u.id, b.kind), b.code);
    if (!ok) throw bad('Код не подошёл или устарел', { code: 'Код не подошёл' });
    await clear();
    await sql.begin(async (tx) => {
      await tx`insert into signin_contacts (user_id, kind, value) values (${u.id}, ${b.kind}, ${ok.data.value}) on conflict (user_id, kind) do update set value = excluded.value, confirmed_at = now()`;
      await record(tx, u, 'confirm_contact', { contact: b.kind }, phrase('В вашем входе подтверждён новый адрес для кодов. Если это были не вы, смените пароль и сообщите администратору'));
    });
    return { ok: true };
  });
  /** Вместе с адресом исчезает и способ входа, который им пользовался. */
  app.delete('/signin/contacts/:kind', fresh, async (req) => {
    const u = me(req);
    const { kind } = read(z.object({ kind: contactKind }), req.params);
    await atomic(sql, async (tx) => {
      await queue(tx, u.id);
      const gone = await tx`delete from signin_contacts where user_id = ${u.id} and kind = ${kind} returning 1 as ok`;
      if (!gone.length) throw missing('Такого адреса нет');
      const way = (Object.keys(CONTACT_OF) as CodeKind[]).find((k) => CONTACT_OF[k] === kind)!;
      const used = await tx`delete from signin_ways where user_id = ${u.id} and kind = ${way} returning 1 as ok`;
      if (used.length) await afterRemoval(tx, u);
      await record(tx, u, 'remove_contact', { contact: kind }, REMOVED);
    });
    return { ok: true };
  });

  // ——— Свои устройства ———

  app.get('/signin/devices', async (req): Promise<DeviceView[]> => {
    const u = me(req);
    const { rememberDays } = await loadSettings(sql);
    const list = await sql`
      select s.id as session_id, d.id as device_id, coalesce(nullif(d.agent, ''), s.agent) as agent, s.ip, s.created_at, s.seen_at, d.trusted_at > now() - make_interval(days => ${rememberDays}) as trusted
      from sessions s left join signin_devices d on d.id = s.device_id where s.user_id = ${u.id} and s.expires_at > now()
      union all
      select null, d.id, d.agent, d.ip, d.created_at, d.seen_at, true from signin_devices d where d.user_id = ${u.id} and d.trusted_at > now() - make_interval(days => ${rememberDays})
        and not exists (select 1 from sessions s where s.device_id = d.id and s.expires_at > now())
      order by seen_at desc`;
    return list.map((d) => ({
      sessionId: d.session_id, deviceId: d.device_id, name: deviceName(d.agent), ip: d.ip, createdAt: d.created_at, seenAt: d.seen_at, current: d.session_id === req.session?.id, trusted: d.trusted === true,
    }));
  });
  app.post('/signin/devices/drop', async (req) => {
    const u = me(req);
    const b = read(z.object({ sessionId: uuid.nullable().default(null), deviceId: uuid.nullable().default(null) }), req.body);
    await sql.begin(async (tx) => {
      const gone = await dropSession(tx, { userId: u.id, id: b.sessionId });
      const known = await tx`update signin_devices set trusted_at = null where user_id = ${u.id} and id = ${gone?.device_id ?? b.deviceId} returning 1 as ok`;
      if (!gone && !known.length) throw missing('С этого устройства уже вышли');
      await audit(tx, { userId: u.id, action: 'logout_device', entity: 'user', entityId: u.id, title: u.name });
    });
    return { ok: true };
  });
  /** «Выйти везде, кроме этого». Запомненные устройства тоже забываются. */
  app.post('/signin/devices/others', async (req) => {
    const u = me(req);
    await sql.begin(async (tx) => {
      await dropSessions(tx, u.id, req.session!.id);
      await audit(tx, { userId: u.id, action: 'logout_others', entity: 'user', entityId: u.id, title: u.name });
    });
    return { ok: true };
  });

  // ——— Потерян телефон: второй шаг сбрасывает администратор или отдел кадров ———

  const mayReset = async (db: Db, u: SessionUser, id: string, roleIds: string[], admin: boolean): Promise<boolean> => {
    if (u.id === id || (admin && !u.access.roles.some((r) => r.admin))) return false;
    const limits = await Limits.load(db, u);
    const [x] = await db<{ team_id: string | null }[]>`select team_id from users where id = ${id}`;
    return roleIds.every((r) => limits.fits(r)) && !(await isPeer(db, u, { id, teamId: x?.team_id ?? null }));
  };
  app.get('/users/:id/signin', async (req): Promise<UserSignin> => {
    const u = need(req, 'users');
    const { id } = read(one, req.params);
    if (!(await sql`select 1 from users where id = ${id}`).length) throw missing('Такого сотрудника нет');
    const roles = await sql<{ id: string; is_admin: boolean }[]>`select r.id, r.is_admin from user_roles ur join roles r on r.id = ur.role_id where ur.user_id = ${id}`;
    const have = await sql<{ kind: WayKind }[]>`select distinct kind from signin_ways where user_id = ${id} and confirmed_at is not null`;
    return { ways: WAY_KINDS.filter((k) => have.some((h) => h.kind === k)), mayReset: await mayReset(sql, u, id, roles.map((r) => r.id), roles.some((r) => r.is_admin)) };
  });
  app.post('/users/:id/signin/reset', fresh, async (req) => {
    const u = need(req, 'users');
    const { id } = read(one, req.params);
    await atomic(sql, async (tx) => {
      const x = await lockUser(tx, id);
      if (u.id === id) throw bad('Свои способы входа меняют в меню профиля');
      needTarget(u, x);
      if (!(await mayReset(tx, u, id, x.roleIds, x.admin))) throw forbidden('Права этого сотрудника не уже ваших. Сбросить второй шаг может администратор');
      // Телефон могли украсть: вместе со способами забываем адреса, запомненные устройства и открытые сеансы.
      await tx`delete from signin_ways where user_id = ${id}`;
      await tx`delete from signin_backups where user_id = ${id}`;
      await tx`delete from signin_contacts where user_id = ${id}`;
      await tx`delete from telegram_people where user_id = ${id}`;
      await dropSessions(tx, id);
      await audit(tx, { userId: u.id, action: 'reset_second', entity: 'user', entityId: id, title: x.name });
      await notify(tx, [id], phrase('{name} сбрасывает ваш второй шаг входа. Если вы об этом не просили, сообщите администратору', { name: u.name }), '/me/security');
    });
    return { ok: true };
  });
}
