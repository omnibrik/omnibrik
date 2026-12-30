// Сеанс клиента. Своя кука, своя таблица, свой путь: с сеансом сотрудника они не встречаются нигде, и ни один маршрут не принимает оба.
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { PortalSettings } from '@crm/shared/portal';
import { config } from '../../config.ts';
import { flowMinutes } from '../../core/codes.ts';
import { AppError, missing } from '../../core/errors.ts';
import { mergedInto } from '../../core/merge.ts';
import { newToken, tokenHash } from '../../core/security.ts';
import type { Db, Sql } from '../../db.ts';
import { agentOf, cookieOptions } from '../auth/device.ts';
import { needOwnPage } from '../auth/session.ts';
import { limit } from '../engine/public.ts';
import { loadPortal } from './settings.ts';

const COOKIE = config.sandbox ? 'crm_copy_client' : 'crm_client';
const FLOW = config.sandbox ? 'crm_copy_client_step' : 'crm_client_step';
/** Куки уходят только на адреса кабинета: маршрутам сотрудников браузер их даже не пришлёт. */
const options = { ...cookieOptions, path: '/api/portal' };
/** Больше людей в одной фирме это уже не фирма, а неудачно выбранное поле. */
const MAX_FIRM = 300;

export interface Client {
  sessionId: string;
  /** Строка базы клиентов: сам человек. */
  rowId: string;
  /** Он и люди из той же фирмы: их заявки общие. */
  rowIds: string[];
  /** Кабинет глазами клиента смотрит сотрудник: менять ничего нельзя, прочитанным ничего не становится. */
  preview: boolean;
  settings: PortalSettings;
}
declare module 'fastify' {
  interface FastifyRequest {
    /** Клиент, вошедший в кабинет. Есть только у маршрутов /api/portal. */
    client: Client | null;
  }
}
export const clientOf = (req: FastifyRequest): Client => {
  if (!req.client) throw new AppError(401, 'login', 'Нужно войти');
  return req.client;
};

export async function startClient(tx: Db, req: FastifyRequest, reply: FastifyReply, s: PortalSettings, rowId: string, previewBy: string | null = null): Promise<void> {
  const token = newToken();
  const minutes = previewBy ? s.lookMinutes : s.sessionDays * 1440;
  await tx`insert into portal_sessions (token_hash, row_id, preview_by, expires_at, ip, agent) values (${tokenHash(token)}, ${rowId}, ${previewBy}, now() + make_interval(mins => ${minutes}), ${req.ip}, ${agentOf(req)})`;
  reply.setCookie(COOKIE, token, { ...options, maxAge: minutes * 60 });
}
export async function endClient(sql: Sql, req: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (req.cookies[COOKIE]) await sql`delete from portal_sessions where token_hash = ${tokenHash(req.cookies[COOKIE])}`;
  reply.clearCookie(COOKIE, options);
}

/** Люди той же фирмы: одинаковое значение выбранного поля. Если назначены старшие, остальные видят только своё. */
async function firmOf(db: Db, s: PortalSettings, rowId: string): Promise<string[]> {
  if (!s.firmField) return [rowId];
  if (s.firmLead && !(await db`select 1 from rows where id = ${rowId} and data -> ${s.firmLead} = 'true'::jsonb`).length) return [rowId];
  const list = await db<{ id: string }[]>`select r.id from rows me join rows r on r.base_id = me.base_id and r.deleted_at is null and lower(btrim(r.data ->> ${s.firmField})) = lower(btrim(me.data ->> ${s.firmField}))
    where me.id = ${rowId} and btrim(coalesce(me.data ->> ${s.firmField}, '')) <> '' order by r.id = me.id desc, r.created_at limit ${MAX_FIRM}`;
  return [...new Set([rowId, ...list.map((x) => x.id)])];
}

async function openClient(sql: Sql, req: FastifyRequest, reply: FastifyReply, settings: PortalSettings): Promise<Client | null> {
  if (!req.cookies[COOKIE] || !settings.baseId) return null;
  // Срок сеанса уменьшили: прежние входы, которыми давно не пользовались, тоже закрываются.
  // Просмотр глазами клиента живёт, пока открыт сеанс самого сотрудника: уволенному и сменившему пароль он не остаётся.
  const [s] = await sql<{ id: string; row_id: string; preview: boolean; idle: number }[]>`select id, row_id, preview_by is not null as preview, extract(epoch from now() - seen_at)::int as idle from portal_sessions where token_hash = ${tokenHash(req.cookies[COOKIE])} and expires_at > now()
    and case when preview_by is null then seen_at > now() - make_interval(days => ${settings.sessionDays}) else exists (select 1 from sessions s where s.user_id = preview_by and s.expires_at > now()) end`;
  if (!s) return null;
  let rowId = s.row_id;
  const alive = async () => (await sql<{ closed: boolean }[]>`select c.closed_at is not null as closed from rows r left join portal_clients c on c.row_id = r.id where r.id = ${rowId} and r.base_id = ${settings.baseId} and r.deleted_at is null`)[0];
  let row = await alive();
  if (!row) {
    // Строку объединили с другой: человек остаётся в кабинете, теперь под главной строкой.
    const into = await mergedInto(sql, rowId);
    if (!into) return null;
    rowId = into.id;
    row = await alive();
    if (!row) return null;
    await sql`update portal_sessions set row_id = ${rowId} where id = ${s.id}`;
    await sql`insert into portal_clients (row_id, invited_at, first_at, seen_at, email, phone) select ${rowId}, invited_at, first_at, seen_at, email, phone from portal_clients where row_id = ${s.row_id} on conflict (row_id) do nothing`;
    await sql`update contacts c set address = case when exists (select 1 from contacts x where x.channel = 'portal' and x.address = ${rowId}) then ${rowId} || '/' || c.id else ${rowId} end where c.channel = 'portal' and split_part(c.address, '/', 1) = ${s.row_id}`;
  }
  if (row.closed && !s.preview) return null;
  if (!s.preview && s.idle > 60) {
    await sql`update portal_sessions set seen_at = now(), expires_at = now() + make_interval(days => ${settings.sessionDays}) where id = ${s.id}`;
    await sql`update portal_clients set seen_at = now() where row_id = ${rowId}`;
    // Кто заходит, у того срок в браузере отодвигается вместе со сроком на сервере.
    reply.setCookie(COOKIE, req.cookies[COOKIE], { ...options, maxAge: settings.sessionDays * 86_400 });
  }
  return { sessionId: s.id, rowId, rowIds: await firmOf(sql, settings, rowId), preview: s.preview, settings };
}

/** Общее для всех адресов кабинета. Выключенный кабинет не отвечает никому, кроме сотрудника, который смотрит его глазами клиента. */
export const portalGate = (sql: Sql) => async (req: FastifyRequest, reply: FastifyReply): Promise<void> => {
  reply.header('cache-control', 'no-store').header('referrer-policy', 'no-referrer').header('x-robots-tag', 'noindex');
  limit(`portal:ip:${req.ip}`, 300);
  await needOwnPage(req);
  const settings = await loadPortal(sql);
  req.client = await openClient(sql, req, reply, settings);
  if (!settings.on && !req.client?.preview) throw missing('Такого адреса нет');
  if (req.client?.preview && req.method !== 'GET' && !req.url.startsWith('/api/portal/logout')) throw new AppError(403, 'preview', 'Это просмотр глазами клиента: менять здесь ничего нельзя');
};
export const needClient = async (req: FastifyRequest): Promise<void> => void clientOf(req);

// ——— Начатый вход ———

export interface Flow {
  id: string;
  way: 'email' | 'sms' | 'telegram';
  address: string;
  contactId: string | null;
  passed: boolean;
}
export async function startFlow(db: Db, req: FastifyRequest, reply: FastifyReply, o: { way: string; address: string; contactId: string | null; sent: boolean }): Promise<string> {
  const token = newToken();
  const minutes = await flowMinutes(db);
  const [f] = await db<{ id: string }[]>`insert into portal_flows (token_hash, way, address, contact_id, sent, ip, expires_at) values (${tokenHash(token)}, ${o.way}, ${o.address}, ${o.contactId}, ${o.sent}, ${req.ip}, now() + make_interval(mins => ${minutes})) returning id`;
  reply.setCookie(FLOW, token, { ...options, maxAge: minutes * 60 });
  return f.id;
}
export async function readFlow(db: Db, req: FastifyRequest): Promise<Flow> {
  const token = req.cookies[FLOW];
  const [f] = token ? await db<Flow[]>`select id, way, address, contact_id as "contactId", passed_at is not null as passed from portal_flows where token_hash = ${tokenHash(token)} and expires_at > now()` : [];
  if (!f) throw new AppError(400, 'flow', 'Начните вход сначала: прошло слишком много времени');
  return f;
}
export async function endFlow(db: Db, reply: FastifyReply, id: string): Promise<void> {
  await db`update portal_flows set expires_at = now(), passed_at = null where id = ${id}`;
  reply.clearCookie(FLOW, options);
}
