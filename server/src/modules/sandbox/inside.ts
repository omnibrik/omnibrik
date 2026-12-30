// Маршруты внутри самой копии. Снаружи открыт только вход по билету, остальное зовёт рабочий сервер: он уже проверил, кто просит.
import { randomUUID, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Json } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { reaches, widestLevel } from '@crm/shared/operations';
import { can } from '@crm/shared/rights';
import type { CopyInside, ExitView } from '@crm/shared/sandbox';
import { config } from '../../config.ts';
import { receive } from '../../core/channels.ts';
import { AppError, bad, missing } from '../../core/errors.ts';
import { openInside } from '../../core/inside.ts';
import { answerOutside } from '../../core/outside.ts';
import { refreshMoney } from '../../core/rates.ts';
import { read } from '../../core/read.ts';
import { newToken, tokenHash } from '../../core/security.ts';
import type { Db, Sql } from '../../db.ts';
import { giveDevice, keepDevice } from '../auth/device.ts';
import { giveSession, needOwnPage, startSession } from '../auth/session.ts';
import { keepPeople } from '../config/def-map.ts';
import { openNames, readDocs } from '../config/engine.ts';
import { moveClock, shiftNow } from './clock.ts';
import { fill } from './fill.ts';
import type { Pack } from './pack.ts';
import { INNER } from './runner.ts';

export const sameSecret = (given: unknown): boolean => {
  const [a, b] = [Buffer.from(String(given ?? '')), Buffer.from(config.copySecret)];
  return b.length > 0 && a.length === b.length && timingSafeEqual(a, b);
};
/** Адреса открыты без входа, поэтому каждый проверяет слово, которое знает только рабочий сервер. */
async function needParent(req: FastifyRequest): Promise<void> {
  if (!sameSecret(req.headers[INNER])) throw new AppError(404, 'missing', 'Такого адреса нет');
}
/** То же, но ещё и для операций sandbox.* внутри самой копии: их раздел разрешений уже проверен. */
async function needParentOrKey(req: FastifyRequest): Promise<void> {
  const who = openInside(req)?.user;
  if (who && (who.key ? reaches(widestLevel(who.key, 'sandbox'), req.method === 'GET' ? 'read' : 'write') : can(who.access, 'sandbox'))) return;
  await needParent(req);
}

interface Settings {
  filled?: boolean;
  answers?: 'example' | 'wait';
}
const loadOwn = async (db: Db): Promise<Settings> => (await db<{ value: Settings }[]>`select value from settings where key = 'sandbox'`)[0]?.value ?? {};
let start: (() => void) | null = null;
/** Очереди и расписания копии начинают работать, только когда она наполнена. */
export async function whenFilled(sql: Sql, run: () => void): Promise<void> {
  if ((await loadOwn(sql)).filled) run();
  else start = run;
}

const TICKET_SECONDS = 60;
const tickets = new Map<string, { userId: string; until: number }>();

async function people(sql: Sql): Promise<CopyInside['people']> {
  const list = await sql`select u.id, u.name, t.name as team, array(select r.name from user_roles ur join roles r on r.id = ur.role_id where ur.user_id = u.id order by r.position, r.name) as roles,
      exists (select 1 from user_roles ur join roles r on r.id = ur.role_id where ur.user_id = u.id and r.is_admin) as admin
    from users u left join teams t on t.id = u.team_id where u.status = 'active' and u.kind = 'person' order by u.created_at, u.login`;
  return list.map((u) => ({ id: u.id, name: u.name, roles: u.roles, team: u.team, admin: u.admin }));
}

const idParam = z.object({ id: z.coerce.number().int().positive() });
const PAGE = 50;

export default async function inside(app: FastifyInstance): Promise<void> {
  const { sql } = app;
  const inner = { config: { public: true }, onRequest: needParent };
  const checking = { config: { public: true }, onRequest: needParentOrKey };

  app.post('/sandbox/fill', { ...inner, bodyLimit: 256 * 1024 * 1024 }, async (req) => {
    if ((await loadOwn(sql)).filled) throw bad('Эта копия уже наполнена');
    const r = await fill(app, req.body as Pack);
    start?.();
    start = null;
    return r;
  });
  app.get('/sandbox/doc', inner, async () => sql.begin((tx) => keepPeople(async () => readDocs(tx, await openNames(tx)))));
  app.get('/sandbox/inside', checking, async (): Promise<CopyInside> => {
    const [{ n }] = await sql<{ n: number }[]>`select count(*) as n from outside_log where state = 'waiting'`;
    return { shift: shiftNow(), wait: (await loadOwn(sql)).answers === 'wait', waiting: n, people: await people(sql) };
  });

  // ——— Вход ———

  /** want: сначала свой же номер, а если такого человека в копии нет, администратор. */
  app.post('/sandbox/ticket', inner, async (req) => {
    const b = read(z.object({ userId: z.guid().nullable(), want: z.guid().nullable() }), req.body);
    const [u] = await sql<{ id: string }[]>`select u.id from users u where u.status = 'active' and u.kind = 'person' and ${b.userId ? sql`u.id = ${b.userId}` : sql`(u.id = ${b.want} or u.login = 'admin')`} order by u.id is distinct from ${b.want} limit 1`;
    if (!u) throw missing('Такого сотрудника в копии нет');
    const ticket = newToken();
    for (const [k, t] of tickets) if (t.until < Date.now()) tickets.delete(k);
    tickets.set(tokenHash(ticket).toString('hex'), { userId: u.id, until: Date.now() + TICKET_SECONDS * 1000 });
    return { ticket };
  });
  /** Единственный адрес, открытый браузеру без входа. Билет выдаёт рабочий сервер, он живёт минуту и подходит один раз. */
  app.post('/sandbox/enter', { config: { public: true }, preHandler: needOwnPage }, async (req, reply) => {
    const { ticket } = read(z.object({ ticket: z.string().max(200) }), req.body);
    const hash = tokenHash(ticket).toString('hex');
    const t = tickets.get(hash);
    tickets.delete(hash);
    if (!t || t.until < Date.now()) throw new AppError(403, 'ticket', 'Билет в копию уже использован или устарел. Войдите ещё раз');
    const { device, session } = (await sql.begin(async (tx) => {
      const d = await keepDevice(tx, req, t.userId);
      return { device: d.token, session: await startSession(tx, req, { userId: t.userId, deviceId: d.id, second: true, idleMinutes: 60 * 24 * 365 }) };
    })) as { device: string; session: string };
    giveDevice(reply, device);
    giveSession(reply, session);
    return { ok: true };
  });

  app.post('/sandbox/time', checking, async (req) => {
    const { hours } = read(z.object({ hours: z.number().min(1).max(24 * 366) }), req.body);
    const shift = await moveClock(sql, hours);
    await refreshMoney(sql);
    return { shift };
  });

  // ——— Что было бы отправлено ———

  const view = (x: any, kept: Set<string>): ExitView => ({
    id: x.id, at: x.at.toISOString(), kind: x.kind, to: x.target, title: x.title, body: x.body, request: x.request_id ? { id: x.request_id, no: x.no, title: x.request_title } : null, state: x.state, ask: x.ask,
    values: x.answer, error: x.error, kept: kept.has(x.place), replies: !!x.contact_id,
  });
  app.get('/sandbox/sent', checking, async (req): Promise<{ items: ExitView[]; more: boolean }> => {
    const q = read(z.object({ before: z.coerce.number().int().positive().optional(), waiting: z.literal('1').optional(), request: z.guid().optional() }), req.query);
    const list = await sql`select x.*, r.no, r.title as request_title from outside_log x left join requests r on r.id = x.request_id
      where ${q.before ? sql`x.id < ${q.before}` : sql`true`} and ${q.waiting ? sql`x.state = 'waiting'` : sql`true`} and ${q.request ? sql`x.request_id = ${q.request}` : sql`true`} order by x.id desc limit ${PAGE + 1}`;
    const kept = new Set((await sql<{ place: string }[]>`select place from outside_answers`).map((a) => a.place));
    return { items: list.slice(0, PAGE).map((x) => view(x, kept)), more: list.length > PAGE };
  });
  app.post('/sandbox/sent/:id/answer', checking, async (req) => {
    const { id } = read(idParam, req.params);
    const b = read(z.object({ values: z.record(z.string().max(300), z.json()).default({}), error: z.string().trim().max(500).nullable().default(null), keep: z.boolean().default(false) }), req.body);
    await sql.begin((tx) => answerOutside(tx, id, { values: b.values as Record<string, Json>, error: b.error, keep: b.keep }));
    return { ok: true };
  });
  /** Больше не отвечать так же на следующие запросы. */
  app.delete('/sandbox/sent/:id/kept', inner, async (req) => {
    const { id } = read(idParam, req.params);
    await sql`delete from outside_answers where place = (select place from outside_log where id = ${id})`;
    return { ok: true };
  });
  /** Ответ за клиента: дальше всё идёт так, как будто он написал сам. */
  app.post('/sandbox/sent/:id/reply', checking, async (req) => {
    const { id } = read(idParam, req.params);
    const { text } = read(z.object({ text: z.string().trim().min(1, 'Напишите ответ').max(10_000) }), req.body);
    await sql.begin(async (tx) => {
      const [c] = await tx`select c.channel, c.account, c.address, c.name from outside_log x join contacts c on c.id = x.contact_id where x.id = ${id}`;
      if (!c) throw missing('Ответить за этого получателя нельзя');
      await receive(tx, { channel: c.channel, account: c.account, address: c.address, name: c.name, text, externalId: `copy-in-${randomUUID()}` });
    });
    return { ok: true };
  });
  app.delete('/sandbox/sent', inner, async () => {
    await sql`delete from outside_log where state <> 'waiting'`;
    return { ok: true };
  });
  app.put('/sandbox/answers', inner, async (req) => {
    const { wait } = read(z.object({ wait: z.boolean() }), req.body);
    await sql`update settings set value = value || ${sql.json({ answers: wait ? 'wait' : 'example' })} where key = 'sandbox'`;
    // Новый порядок касается следующих запросов. Те, что уже ждут, ждут ответа человека.
    return { wait, note: wait ? null : tr('Запросы, которые уже ждут, останутся ждать вашего ответа') };
  });
}
