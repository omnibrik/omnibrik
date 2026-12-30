// Вход через CRM для программ с ИИ: OAuth 2.1 с PKCE, как его описывает спецификация MCP 2026-07-28.
// Программа называет себя адресом своего описания (Client ID Metadata Document) или регистрируется сама: второй способ нужен программам, которые первого ещё не знают.
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AgentConsent, AgentProgram } from '@crm/shared/agent';
import { tr } from '@crm/shared/i18n';
import type { KeyRights } from '@crm/shared/operations';
import { PROJECT } from '@crm/shared/project';
import { can } from '@crm/shared/rights';
import { read } from '../../core/read.ts';
import { loadUser, me, need, type SessionUser } from '../../core/access.ts';
import { tooOftenHere } from '../../core/bus.ts';
import { AppError, bad, conflict } from '../../core/errors.ts';
import { audit } from '../../core/events.ts';
import { newToken, tokenHash } from '../../core/security.ts';
import type { Db, Sql } from '../../db.ts';
import { changeRights, cleanRights, createKey, needAgent, needFull, needExtras, rightsSchema } from '../api/keys.ts';
import { sendHttp } from '../engine/http.ts';
import { issuer, resource, SCOPE } from './enter.ts';

const CODE_SECONDS = 60;
const ACCESS_SECONDS = 3600;
const REFRESH_DAYS = 30;
/** Ответ с новым токеном мог потеряться в сети: столько секунд прежний ещё подходит. */
const AGAIN_SECONDS = 30;
const PROGRAM_MINUTES = 10;
const OFFLINE = 'offline_access';
const LOCAL = ['localhost', '127.0.0.1', '[::1]'];

/** Ошибка в виде, который понимает программа. */
class OAuthFail extends Error {
  code: string;
  status: number;
  constructor(code: string, message: string, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}
/** Человеку показывают текст. back: куда вернуть его с отказом, если адрес возврата проверен. */
class AskFail extends Error {
  code: string;
  back: string | null = null;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

// ——— Описания для программ ———

const metadata = () => ({
  issuer: issuer(), authorization_endpoint: `${issuer()}/authorize`, token_endpoint: `${issuer()}/api/oauth/token`, registration_endpoint: `${issuer()}/api/oauth/register`, revocation_endpoint: `${issuer()}/api/oauth/revoke`,
  scopes_supported: [SCOPE, OFFLINE], response_types_supported: ['code'], response_modes_supported: ['query'], grant_types_supported: ['authorization_code', 'refresh_token'], code_challenge_methods_supported: ['S256'],
  token_endpoint_auth_methods_supported: ['none'], revocation_endpoint_auth_methods_supported: ['none'], client_id_metadata_document_supported: true, authorization_response_iss_parameter_supported: true,
});
const resourceMetadata = () => ({ resource: resource(), authorization_servers: [issuer()], scopes_supported: [SCOPE], bearer_methods_supported: ['header'], resource_name: PROJECT });

export function wellKnown(app: FastifyInstance): void {
  const send = (body: () => object) => async (_req: FastifyRequest, reply: FastifyReply) => reply.header('cache-control', 'public, max-age=300').send(body());
  app.get('/.well-known/oauth-protected-resource', send(resourceMetadata));
  app.get('/.well-known/oauth-protected-resource/mcp', send(resourceMetadata));
  app.get('/.well-known/oauth-authorization-server', send(metadata));
}

// ——— Программы ———

interface Program {
  id: string;
  name: string;
  redirects: string[];
  checked_at: Date;
}
const isLocal = (u: URL) => LOCAL.includes(u.hostname);
/** По спецификации вернуть человека можно только на https или на его же компьютер. */
function redirectOf(text: string): URL | null {
  if (text.length > 2000 || !URL.canParse(text) || text.includes('#')) return null;
  const u = new URL(text);
  return !u.username && !u.password && (u.protocol === 'https:' || (u.protocol === 'http:' && isLocal(u))) ? u : null;
}
/** Совпадение точное. У адреса на своём компьютере порт любой: программа каждый раз занимает свободный (RFC 8252). */
function sameRedirect(known: string, asked: string): boolean {
  if (known === asked) return true;
  const [a, b] = [redirectOf(known), redirectOf(asked)];
  return !!a && !!b && a.protocol === 'http:' && b.protocol === 'http:' && isLocal(a) && a.hostname === b.hostname && a.pathname === b.pathname && a.search === b.search;
}
const cleanName = (name: unknown): string => (typeof name === 'string' ? name.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) : '');
function readRedirects(v: unknown): string[] {
  const list = Array.isArray(v) ? v : [];
  if (!list.length || list.length > 20) throw new OAuthFail('invalid_redirect_uri', 'redirect_uris: from 1 to 20 addresses');
  for (const r of list) if (typeof r !== 'string' || !redirectOf(r)) throw new OAuthFail('invalid_redirect_uri', 'redirect_uris: only https:// or http://localhost, without a fragment');
  return list as string[];
}

const describedBy = (id: string): boolean => id.startsWith('https://');
/** Описание читаем с её сайта. Адреса внутренней сети закрыты той же проверкой, что у запросов из процессов. */
async function fetchProgram(sql: Sql, id: string): Promise<Program> {
  const url = URL.canParse(id) ? new URL(id) : null;
  if (!url || url.pathname === '/' || url.hash || url.username || url.password || url.href !== id) throw new AskFail('invalid_client', tr('У программы неверный адрес описания'));
  const [known] = await sql<Program[]>`select * from agent_programs where id = ${id}`;
  if (known && known.checked_at > new Date(Date.now() - PROGRAM_MINUTES * 60_000)) return known;
  let doc: Record<string, unknown>;
  try {
    const r = await sendHttp({ method: 'GET', url: id, headers: { accept: 'application/json' } });
    if (r.status !== 200 || r.text.length > 64 * 1024) throw bad(tr('сайт программы ответил {n}', { n: r.status }));
    doc = JSON.parse(r.text) as Record<string, unknown>;
  } catch (e) {
    throw new AskFail('invalid_client', tr('Не получилось прочитать описание программы на {host}: {why}', { host: url.host, why: e instanceof AppError ? tr(e.message) : tr('это не JSON') }));
  }
  if (typeof doc !== 'object' || doc === null || doc.client_id !== id) throw new AskFail('invalid_client', tr('Описание программы выдано для другого адреса'));
  let redirects: string[];
  try {
    redirects = readRedirects(doc.redirect_uris);
  } catch {
    throw new AskFail('invalid_client', tr('В описании программы неверные адреса возврата'));
  }
  const [saved] = await sql<Program[]>`insert into agent_programs (id, name, redirects) values (${id}, ${cleanName(doc.client_name) || url.host}, ${redirects})
    on conflict (id) do update set name = excluded.name, redirects = excluded.redirects, checked_at = now() returning *`;
  return saved;
}

// ——— Просьба о доступе ———

const askSchema = z.object({
  response_type: z.string().max(50), client_id: z.string().max(2000), redirect_uri: z.string().max(2000), state: z.string().max(4000), scope: z.string().max(1000),
  code_challenge: z.string().max(200), code_challenge_method: z.string().max(20), resource: z.string().max(2000),
}).partial();
interface Ask {
  program: Program;
  redirect: string;
  state?: string;
  challenge: string;
  scope: string;
}
const backTo = (redirect: string, params: Record<string, string | undefined>): string => {
  const u = new URL(redirect);
  // iss защищает программу, которая работает с несколькими серверами, от чужого ответа (RFC 9207).
  for (const [k, v] of Object.entries({ ...params, iss: issuer() })) if (v !== undefined) u.searchParams.set(k, v);
  return u.href;
};
async function readAsk(sql: Sql, raw: unknown): Promise<Ask> {
  const q = askSchema.safeParse(raw);
  if (!q.success) throw new AskFail('invalid_request', tr('Программа прислала неверный запрос'));
  const { client_id: id, redirect_uri: redirect, state } = q.data;
  if (!id) throw new AskFail('invalid_client', tr('Программа не назвала себя. Начните подключение в ней заново'));
  const [known] = describedBy(id) ? [await fetchProgram(sql, id)] : await sql<Program[]>`select * from agent_programs where id = ${id}`;
  if (!known) throw new AskFail('invalid_client', tr('CRM не знает эту программу. Удалите подключение в самой программе и добавьте его заново'));
  // Пока адрес возврата не проверен, никуда человека не отправляем.
  const to = redirect ?? (known.redirects.length === 1 ? known.redirects[0] : undefined);
  if (!to || !redirectOf(to) || !known.redirects.some((r) => sameRedirect(r, to))) throw new AskFail('invalid_request', tr('Адрес возврата не совпадает с тем, который назвала программа. Доступ не выдан: так пытаются перехватить чужой вход'));
  const fail = (code: string, message: string): never => {
    const e = new AskFail(code, message);
    e.back = backTo(to, { error: code, state });
    throw e;
  };
  if (q.data.response_type !== 'code') fail('unsupported_response_type', tr('Программа просит вход, которого CRM не поддерживает'));
  if (q.data.code_challenge_method !== 'S256' || !/^[\w-]{43}$/.test(q.data.code_challenge ?? '')) fail('invalid_request', tr('Программа не защитила вход (нет PKCE S256). Обновите её'));
  if (q.data.resource !== undefined && !sameResource(q.data.resource)) fail('invalid_target', tr('Программа просит доступ к другому адресу: {url}', { url: q.data.resource!.slice(0, 200) }));
  const asked = new Set((q.data.scope ?? '').split(' '));
  return { program: known, redirect: to, state, challenge: q.data.code_challenge!, scope: [SCOPE, ...(asked.has(OFFLINE) ? [OFFLINE] : [])].join(' ') };
}
/** Схему и имя сайта можно писать любыми буквами, косая черта в конце не важна. */
function sameResource(text: string): boolean {
  if (!URL.canParse(text) || text.includes('#')) return false;
  const trim = (u: string) => new URL(u).href.replace(/\/$/, '');
  return trim(text) === trim(resource());
}
const describeProgram = (p: Program, redirect: string): AgentProgram => {
  const u = new URL(redirect);
  return { name: p.name, returns: u.host, local: isLocal(u), site: describedBy(p.id) ? new URL(p.id).host : null };
};

// ——— Токены ———

async function issue(tx: Db, o: { keyId: string; chain: string; scope: string }): Promise<Record<string, unknown>> {
  const [access, refresh] = [`mcp_${newToken()}`, `mcr_${newToken()}`];
  await tx`insert into agent_tokens ${tx([
    { hash: tokenHash(access), key_id: o.keyId, chain: o.chain, kind: 'access', resource: resource(), scope: o.scope, until: new Date(Date.now() + ACCESS_SECONDS * 1000) },
    { hash: tokenHash(refresh), key_id: o.keyId, chain: o.chain, kind: 'refresh', resource: resource(), scope: o.scope, until: new Date(Date.now() + REFRESH_DAYS * 86_400_000) },
  ])}`;
  return { access_token: access, token_type: 'Bearer', expires_in: ACCESS_SECONDS, refresh_token: refresh, scope: o.scope };
}
/** Подключением можно пользоваться: не отозвано, не просрочено, и у обоих людей есть доступ. */
async function alive(db: Db, keyId: string): Promise<boolean> {
  const [k] = await db`select k.owner_id from api_keys k join users u on u.id = k.user_id and u.status = 'active' where k.id = ${keyId} and k.revoked_at is null and (k.expires_at is null or k.expires_at > now())`;
  const owner = k && (await loadUser(db, k.owner_id));
  return !!owner && can(owner.access, 'agents');
}
type Answer = { ok: Record<string, unknown> } | { error: OAuthFail };
const refuse = (message: string, code = 'invalid_grant'): Answer => ({ error: new OAuthFail(code, message) });

const form = z.object({
  grant_type: z.string().max(100), code: z.string().max(300), redirect_uri: z.string().max(2000), client_id: z.string().max(2000), code_verifier: z.string().max(300), resource: z.string().max(2000), refresh_token: z.string().max(300), token: z.string().max(300),
}).partial();
type Form = z.infer<typeof form>;

/** Ошибка возвращается, а не бросается: код и токен должны сгореть, даже если обмен не удался. */
async function exchangeCode(tx: Db, f: Form): Promise<Answer> {
  const [c] = await tx`select * from agent_codes where hash = ${tokenHash(f.code ?? '')} for update`;
  if (!c) return refuse('The code is unknown');
  if (c.used_at) {
    // Код предъявили второй раз: значит, его видел кто-то ещё. Закрываем всё, что по нему выдано.
    await tx`delete from agent_tokens where chain = ${c.chain}`;
    return refuse('The code has already been used');
  }
  await tx`update agent_codes set used_at = now() where hash = ${c.hash}`;
  if (c.until <= new Date()) return refuse('The code has expired');
  if (c.program_id !== f.client_id) return refuse('The code was issued to another client');
  if (c.redirect !== f.redirect_uri) return refuse('redirect_uri does not match');
  const sum = createHash('sha256').update(f.code_verifier ?? '').digest();
  const want = Buffer.from(c.challenge, 'base64url');
  if (!/^[\w.~-]{43,128}$/.test(f.code_verifier ?? '') || sum.length !== want.length || !timingSafeEqual(sum, want)) return refuse('code_verifier does not match');
  if (f.resource !== undefined && !sameResource(f.resource)) return refuse('Unknown resource', 'invalid_target');
  const owner = await loadUser(tx, c.owner_id);
  if (!owner || !can(owner.access, 'agents')) return refuse('The owner has no access');
  const keyId = await connect(tx, owner, c as unknown as Granted);
  await tx`update agent_programs set used_at = now() where id = ${c.program_id}`;
  return { ok: await issue(tx, { keyId, chain: c.chain, scope: c.scope }) };
}
interface Granted {
  program_id: string;
  user_id: string;
  name: string;
  rights: KeyRights;
  ends_at: Date | null;
}
const existing = async (db: Db, ownerId: string, userId: string, programId: string) =>
  (await db<{ id: string; name: string; rights: KeyRights; expires_at: Date | null }[]>`select k.id, k.name, k.rights, k.expires_at from api_keys k join agent_links l on l.key_id = k.id
    where l.program_id = ${programId} and k.owner_id = ${ownerId} and k.user_id = ${userId} and k.revoked_at is null order by k.created_at desc limit 1`)[0];
/** Та же программа того же человека входит снова: подключение остаётся одно, а разрешения становятся последними выбранными. */
async function connect(tx: Db, owner: SessionUser, c: Granted): Promise<string> {
  const old = await existing(tx, owner.id, c.user_id, c.program_id);
  if (old) {
    await changeRights(tx, owner, { id: old.id, name: c.name, source: 'agent', userId: c.user_id, before: old.rights }, c.rights);
    await tx`update api_keys set name = ${c.name}, expires_at = ${c.ends_at} where id = ${old.id}`;
    if (JSON.stringify(old.rights) !== JSON.stringify(c.rights)) await audit(tx, { userId: owner.id, action: 'change', entity: 'key', entityId: old.id, title: c.name, data: { before: { rights: old.rights }, after: { rights: c.rights } } });
    return old.id;
  }
  const { id } = await createKey(tx, owner, { name: c.name, rights: c.rights, ips: [], rate: 100, expiresAt: c.ends_at?.toISOString() ?? null, userId: c.user_id, source: 'agent', token: false });
  await tx`insert into agent_links (key_id, program_id) values (${id}, ${c.program_id})`;
  return id;
}

async function renew(tx: Db, f: Form): Promise<Answer> {
  const [t] = await tx`select t.*, l.program_id from agent_tokens t join agent_links l on l.key_id = t.key_id where t.hash = ${tokenHash(f.refresh_token ?? '')} and t.kind = 'refresh' for update of t`;
  if (!t) return refuse('The refresh token is unknown');
  if (t.program_id !== f.client_id) return refuse('The refresh token was issued to another client');
  if (t.used_at && t.used_at < new Date(Date.now() - AGAIN_SECONDS * 1000)) {
    await tx`delete from agent_tokens where chain = ${t.chain}`;
    await audit(tx, { userId: null, action: 'reuse', entity: 'key', entityId: t.key_id, title: tr('Токен обновления предъявили второй раз, вход закрыт') });
    return refuse('The refresh token has already been used');
  }
  if (t.until <= new Date() || t.resource !== resource() || !(await alive(tx, t.key_id))) return refuse('The refresh token is no longer valid');
  if (f.resource !== undefined && !sameResource(f.resource)) return refuse('Unknown resource', 'invalid_target');
  await tx`update agent_tokens set used_at = coalesce(used_at, now()) where hash = ${t.hash}`;
  return { ok: await issue(tx, { keyId: t.key_id, chain: t.chain, scope: t.scope }) };
}

/** Просроченное и программы, которым так и не дали доступ. */
export async function sweepAgents(sql: Sql): Promise<void> {
  await sql`delete from agent_tokens where until < now() - interval '1 day'`;
  await sql`delete from agent_codes where until < now() - interval '1 day'`;
  await sql`delete from agent_programs p where used_at is null and created_at < now() - interval '7 days' and not exists (select 1 from agent_links l where l.program_id = p.id)`;
}

// ——— Ограничение частоты для адресов без входа ———

function slow(key: string, max: number): void {
  if (tooOftenHere(`oauth:${key}`, max)) throw new OAuthFail('temporarily_unavailable', 'Too many requests, try again in a minute', 429);
}
const PROGRAMS_WAITING = 2000;

// ——— Маршруты ———

export default async function oauth(app: FastifyInstance) {
  const { sql } = app;
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit: 64 * 1024 }, (_req, body, done) => done(null, Object.fromEntries(new URLSearchParams(String(body)))));
  const open = { config: { public: true }, bodyLimit: 64 * 1024 };

  /** Ответы для программ идут в виде OAuth, а не в общем виде ошибок CRM. */
  const machine = (max: number, fn: (req: FastifyRequest) => Promise<{ status: number; body: object | null }>) => async (req: FastifyRequest, reply: FastifyReply) => {
    reply.header('cache-control', 'no-store').header('pragma', 'no-cache');
    try {
      slow(`${req.routeOptions.url}:${req.ip}`, max);
      const r = await fn(req);
      return reply.status(r.status).send(r.body ?? '');
    } catch (e) {
      // Пока код шёл, у человека забрали право, которое он разрешил программе.
      if (e instanceof AppError) return reply.status(400).send({ error: 'invalid_grant', error_description: e.message });
      if (!(e instanceof OAuthFail)) throw e;
      if (e.status === 429) reply.header('retry-after', 60);
      return reply.status(e.status).send({ error: e.code, error_description: e.message });
    }
  };

  app.post('/oauth/register', open, machine(20, async (req) => {
    const b = (typeof req.body === 'object' && req.body !== null ? req.body : {}) as Record<string, unknown>;
    const redirects = readRedirects(b.redirect_uris);
    const grants = Array.isArray(b.grant_types) ? b.grant_types : ['authorization_code'];
    if (!grants.includes('authorization_code')) throw new OAuthFail('invalid_client_metadata', 'Only the authorization_code grant is supported');
    const [{ n }] = await sql<{ n: number }[]>`select count(*) as n from agent_programs where used_at is null`;
    if (n >= PROGRAMS_WAITING) throw new OAuthFail('temporarily_unavailable', 'Too many pending registrations, try again later', 503);
    const id = `prog_${newToken()}`;
    const name = cleanName(b.client_name) || new URL(redirects[0]).host;
    await sql`insert into agent_programs (id, name, redirects) values (${id}, ${name}, ${redirects})`;
    return { status: 201, body: { client_id: id, client_id_issued_at: Math.floor(Date.now() / 1000), client_name: name, redirect_uris: redirects, grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' } };
  }));

  app.post('/oauth/token', open, machine(120, async (req) => {
    const f = form.safeParse(req.body ?? {});
    if (!f.success) throw new OAuthFail('invalid_request', 'Malformed request');
    const { grant_type: grant } = f.data;
    if (grant !== 'authorization_code' && grant !== 'refresh_token') throw new OAuthFail('unsupported_grant_type', 'Only authorization_code and refresh_token are supported');
    const r = (await sql.begin((tx) => (grant === 'refresh_token' ? renew(tx, f.data) : exchangeCode(tx, f.data)))) as Answer;
    if ('error' in r) throw r.error;
    return { status: 200, body: r.ok };
  }));

  app.post('/oauth/revoke', open, machine(120, async (req) => {
    const f = form.safeParse(req.body ?? {});
    // Незнакомый токен тоже ответ 200: так велит RFC 7009, и по ответу нельзя угадать чужой.
    if (f.success && f.data.token) {
      await sql`delete from agent_tokens where chain = (select t.chain from agent_tokens t join agent_links l on l.key_id = t.key_id where t.hash = ${tokenHash(f.data.token)} and (${f.data.client_id ?? null}::text is null or l.program_id = ${f.data.client_id ?? null}))`;
    }
    return { status: 200, body: null };
  }));

  // ——— Страница «Агент просит доступ» ———

  app.get('/oauth/ask', async (req): Promise<AgentConsent> => {
    const u = me(req);
    try {
      const a = await readAsk(sql, req.query);
      const old = await existing(sql, u.id, u.id, a.program.id);
      return { ok: true, may: can(u.access, 'agents'), program: describeProgram(a.program, a.redirect), known: old ? { name: old.name, rights: old.rights } : null };
    } catch (e) {
      if (!(e instanceof AskFail)) throw e;
      return { ok: false, text: tr(e.message), back: e.back };
    }
  });
  /** Просьбу проверяем заново: между показом страницы и нажатием её могли подменить. */
  const again = async (raw: unknown): Promise<Ask> => {
    try {
      return await readAsk(sql, raw);
    } catch (e) {
      if (e instanceof AskFail) throw bad(e.message);
      throw e;
    }
  };
  const answer = z.object({ query: z.unknown(), name: z.string().trim().min(1, 'Напишите название').max(100, 'Слишком длинное название'), rights: rightsSchema, agentId: z.guid('Не найдено').nullable().default(null), expiresAt: z.iso.datetime({ offset: true }).nullable().default(null) });
  app.post('/oauth/allow', { config: { fresh: true } }, async (req) => {
    const u = need(req, 'agents');
    const b = read(answer, req.body);
    const a = await again(b.query);
    needExtras(u, b.rights.extras);
    needFull(u, cleanRights(b.rights), { source: 'agent', userId: b.agentId ?? u.id });
    if (b.expiresAt && new Date(b.expiresAt) <= new Date()) throw bad(tr('Срок уже прошёл'), { expiresAt: tr('Выберите дату в будущем') });
    const code = newToken();
    await sql.begin(async (tx) => {
      if (b.agentId) await needAgent(tx, u, b.agentId);
      const [{ n }] = await tx<{ n: number }[]>`select count(*) as n from agent_codes where owner_id = ${u.id} and used_at is null and until > now()`;
      if (n >= 20) throw conflict(tr('Слишком много незаконченных подключений. Подождите минуту'));
      await tx`insert into agent_codes ${tx({
        hash: tokenHash(code), chain: randomUUID(), program_id: a.program.id, redirect: a.redirect, challenge: a.challenge, resource: resource(), scope: a.scope, owner_id: u.id, user_id: b.agentId ?? u.id,
        name: b.name, rights: tx.json(cleanRights(b.rights) as never), ends_at: b.expiresAt, until: new Date(Date.now() + CODE_SECONDS * 1000),
      })}`;
    });
    return { to: backTo(a.redirect, { code, state: a.state }) };
  });
  app.post('/oauth/deny', async (req) => {
    me(req);
    const a = await again((req.body as { query?: unknown } | null)?.query);
    return { to: backTo(a.redirect, { error: 'access_denied', state: a.state }) };
  });
}
