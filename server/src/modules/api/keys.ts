// Ключи: проверка на каждый запрос, создание, отзыв. Сотрудник-агент.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { inEvery, phrase, tr } from '@crm/shared/i18n';
import { ASK_KINDS, EXTRA_IDS, EXTRAS, RATE_DEFAULT, type Extra, type KeyRights, type KeyState, type KeyView, type Level, type ScopeView } from '@crm/shared/operations';
import { can, CAPS, isAdmin } from '@crm/shared/rights';
import { read } from '../../core/read.ts';
import { loadUser, need, type SessionUser } from '../../core/access.ts';
import { AppError, bad, forbidden, missing } from '../../core/errors.ts';
import { audit, emit, notify } from '../../core/events.ts';
import { allows, getOperation, listOperations, listScopes, runOperation, viewOf, type Caller } from '../../core/operations.ts';
import { newToken, tokenHash } from '../../core/security.ts';
import { ipAllowed, network } from '../../core/net.ts';
import { config } from '../../config.ts';
import type { Db, Sql } from '../../db.ts';
import { Limits } from '../access/limits.ts';
import { createUser } from '../access/staff.ts';
import { atomic } from '../engine/run.ts';

export interface KeyRow {
  id: string;
  name: string;
  hint: string;
  source: string;
  user_id: string;
  owner_id: string;
  rights: KeyRights;
  ips: string[];
  rate: number;
  expires_at: Date | null;
  created_at: Date;
  revoked_at: Date | null;
  seen_at: Date | null;
  seen_ip: string | null;
  /** Когда подключение последний раз читало текст посторонних. */
  foreign_at: Date | null;
}

export class LimitError extends AppError {
  retryAfter: number;
  constructor(seconds: number, rate: number) {
    super(429, 'limit', tr('Слишком много запросов: этому ключу разрешено {n} в минуту. Повторите через {s} {s|секунду|секунды|секунд}', { n: rate, s: seconds }));
    this.retryAfter = seconds;
  }
}
const wrong = (text: string) => new AppError(401, 'key', text);

// ——— Адреса сети ———

export { ipAllowed };

// ——— Полный доступ ———

/** Что подключению разрешено прямо сейчас. Полный доступ действует, пока хозяин сам администратор, агент работает от его имени и срок не вышел. Иначе остаются обычные разрешения. */
export function effectiveRights(k: Pick<KeyRow, 'source' | 'user_id' | 'owner_id' | 'rights'>, user: SessionUser): KeyRights {
  const { full, ...usual } = k.rights;
  // Даже если какой-то вход забудет переслать запрос в копию, в рабочей системе такой ключ не сделает ничего.
  if (usual.place === 'copy' && !config.sandbox) return { scopes: {}, extras: [], place: 'copy' };
  if (!full) return usual;
  if (k.source !== 'agent' || k.user_id !== k.owner_id || user.id !== k.owner_id || !isAdmin(user.access) || (full.until && new Date(full.until) <= new Date())) return usual;
  const scopes = Object.fromEntries(listScopes().map((s) => [s.id, { '*': s.levels?.at(-1) ?? ('remove' as const) }]));
  // Секреты открываются только отдельной отметкой, даже здесь.
  return { scopes, extras: EXTRA_IDS.filter((x) => x !== 'secrets' || usual.extras.includes('secrets')), full, ...(usual.place ? { place: usual.place } : {}) };
}
/** Включает полный доступ только администратор и только себе. Отправить агента в пробную копию может тот, кому она самому открыта. */
export function needFull(u: SessionUser, rights: KeyRights, o: { source: string; userId: string }): void {
  if (rights.place && o.source !== 'agent') throw bad(tr('Только в пробной копии работает подключение ИИ-агента, а не ключ программы'));
  if (rights.place && !can(u.access, 'sandbox')) throw forbidden(tr('Пробная копия вам не открыта, поэтому и агента в неё не отправить'));
  if (!rights.full) return;
  if (o.source !== 'agent') throw bad(tr('Полный доступ бывает только у подключения ИИ-агента'));
  if (!isAdmin(u.access)) throw forbidden(tr('Полный доступ включает только администратор'));
  if (o.userId !== u.id) throw bad(tr('Полный доступ администратор даёт только своему агенту. У сотрудника-агента права решает его роль'));
  if (rights.full.until && new Date(rights.full.until) <= new Date()) throw bad(tr('Срок уже прошёл'), { until: tr('Выберите дату в будущем') });
}
/** Об этом узнают остальные администраторы: если доступ включил не хозяин учётной записи, это заметят. */
async function tellFull(tx: Db, u: SessionUser, name: string, before: KeyRights | null, after: KeyRights): Promise<void> {
  // Полный доступ в копии никому не страшен. О переходе с ним в рабочую систему скажут.
  if (!after.full || after.place || (before?.full && !before.place)) return;
  const admins = await tx<{ id: string }[]>`select distinct x.id from users x join user_roles ur on ur.user_id = x.id join roles r on r.id = ur.role_id where r.is_admin and x.status = 'active' and x.id <> ${u.id}`;
  await notify(tx, admins.map((a) => a.id), phrase('{who} даёт ИИ-агенту «{name}» полный доступ: всё, что может администратор', { who: u.name, name }), '/settings/agents');
}
/** Новые разрешения готового подключения: и со страницы настроек, и после повторного входа программы. */
export async function changeRights(tx: Db, u: SessionUser, k: { id: string; name: string; source: string; userId: string; before: KeyRights }, rights: KeyRights): Promise<void> {
  needExtras(u, rights.extras);
  needFull(u, rights, k);
  await tx`update api_keys set rights = ${tx.json(rights as never)} where id = ${k.id}`;
  await tellFull(tx, u, k.name, k.before, rights);
}

// ——— Проверка на каждый запрос ———

export interface Opened {
  caller: Caller;
  key: KeyRow;
  /** Сколько запросов осталось в этой минуте и сколько секунд до следующей. */
  left: number;
  reset: number;
}
/** Права, срок, отзыв и блокировка читаются каждый раз: изменение действует со следующего запроса. */
export async function openKey(sql: Sql, key: KeyRow | undefined, ip: string): Promise<Opened> {
  if (!key) throw wrong(tr('Ключ не подошёл. Проверьте заголовок Authorization: Bearer <ключ>'));
  if (key.revoked_at) throw wrong(tr('Этот ключ отозван'));
  if (key.expires_at && key.expires_at <= new Date()) throw wrong(tr('Срок этого ключа истёк. Продлите его в настройках или создайте новый'));
  if (!ipAllowed(key.ips, ip)) throw new AppError(403, 'ip', tr('С этого адреса ключ не работает: {ip}', { ip }));
  const user = await loadUser(sql, key.user_id);
  const owner = key.owner_id === key.user_id ? user : await loadUser(sql, key.owner_id);
  if (!owner || !user) throw wrong(tr('Ключ остановлен: сотруднику, который за него отвечает, закрыт доступ'));
  // У агента своя проверка с понятным программе ответом: modules/agent/enter.ts.
  if (key.source !== 'agent' && !can(owner.access, 'agents')) throw wrong(tr('Ключ остановлен: у сотрудника, который за него отвечает, больше нет права «{name}»', { name: tr(CAPS.agents) }));
  // Счёт ведёт база, поэтому предел один на все процессы сервера.
  const [n] = await sql<{ hits: number; reset: number }[]>`update api_keys set seen_at = now(), seen_ip = ${ip}, hits = case when minute = date_trunc('minute', now()) then hits + 1 else 1 end, minute = date_trunc('minute', now())
    where id = ${key.id} returning hits, ceil(extract(epoch from minute + interval '1 minute' - now()))::int as reset`;
  const reset = Math.max(1, Number(n.reset));
  if (n.hits > key.rate) throw new LimitError(reset, key.rate);
  return { caller: { user, rights: effectiveRights(key, user), via: { kind: key.source === 'api' ? 'key' : key.source, id: key.id, name: key.name } }, key, left: key.rate - n.hits, reset };
}
export async function openToken(sql: Sql, header: string | undefined, ip: string): Promise<Opened> {
  const token = /^Bearer\s+(\S+)$/i.exec(header ?? '')?.[1];
  if (!token) throw wrong(tr('Нужен ключ. Передайте его в заголовке Authorization: Bearer <ключ>'));
  const [key] = await sql<KeyRow[]>`select * from api_keys where hash = ${tokenHash(token)}`;
  // У агента свои ограничения: необратимое он не делает, а готовит человеку. В API их нет, поэтому его ключ сюда не подходит.
  if (key?.source === 'agent') throw wrong(tr('Это ключ ИИ-агента, он работает только по адресу /mcp. Для программы создайте ключ в «Настройки → API»'));
  return openKey(sql, key, ip);
}

// ——— Создание ———

const level = z.enum(['none', 'read', 'write', 'remove']);
export const rightsSchema = z.object({ scopes: z.record(z.string().max(40), z.record(z.string().max(60), level)), extras: z.array(z.enum(EXTRA_IDS)).max(EXTRA_IDS.length).default([]),
  full: z.object({ ask: z.array(z.enum(ASK_KINDS)).max(ASK_KINDS.length).default([...ASK_KINDS]), trust: z.boolean().default(false), until: z.iso.datetime({ offset: true }).nullable().default(null) }).optional(),
  place: z.literal('copy').optional(),
});
const ipsSchema = z.array(z.string().trim().max(60).refine((x) => !!network(x), 'Нужен адрес вида 203.0.113.7 или сеть 203.0.113.0/24')).max(50);
const body = z.object({
  name: z.string().trim().min(1, 'Напишите, для чего ключ').max(100, 'Слишком длинное название'), rights: rightsSchema, ips: ipsSchema.default([]), rate: z.number().int().min(1, 'Не меньше одного').max(10_000, 'Не больше 10 000').default(RATE_DEFAULT),
  expiresAt: z.iso.datetime({ offset: true }).nullable().default(null),
});
/** Незнакомые разделы и пустые разрешения не храним. */
export function cleanRights(r: z.output<typeof rightsSchema>): KeyRights {
  const known = new Map(listScopes().map((s) => [s.id, s]));
  const scopes: KeyRights['scopes'] = {};
  for (const [id, list] of Object.entries(r.scopes)) {
    const s = known.get(id);
    if (!s) throw bad(tr('Раздела разрешений «{name}» нет', { name: id }));
    const kept = Object.entries(list).filter(([object, l]) => (object === '*' ? l !== 'none' : !!s.objects)) as [string, Level][];
    if (kept.length) scopes[id] = Object.fromEntries(kept);
  }
  return { scopes, extras: [...new Set(r.extras)], ...(r.full ? { full: { ...r.full, ask: ASK_KINDS.filter((k) => r.full!.ask.includes(k)) } } : {}), ...(r.place ? { place: r.place } : {}) };
}
/** Ключ и так не может больше владельца. Но обещать в нём то, чего у человека нет, нельзя: это ввело бы в заблуждение. */
export function needExtras(u: SessionUser, extras: Extra[]): void {
  const caps = { personal: 'personal', roles: 'roles', code: 'code' } as const;
  for (const x of extras) if (x in caps && !can(u.access, caps[x as keyof typeof caps])) throw forbidden(tr('Разрешение «{name}» дать нельзя: у вас самих такого права нет', { name: tr(EXTRAS[x].name) }));
}
export async function createKey(tx: Db, actor: SessionUser, o: z.output<typeof body> & { userId: string; source?: string; token?: boolean }): Promise<{ id: string; token: string | null }> {
  const rights = cleanRights(o.rights);
  needExtras(actor, rights.extras);
  needFull(actor, rights, { source: o.source ?? 'api', userId: o.userId });
  const token = o.token === false ? null : `crm_${newToken()}`;
  const [k] = await tx<{ id: string }[]>`insert into api_keys ${tx({
    name: o.name, hash: token && tokenHash(token), hint: token?.slice(0, 9) ?? '', source: o.source ?? 'api', user_id: o.userId, owner_id: actor.id, rights: tx.json(rights as never), ips: o.ips, rate: o.rate, expires_at: o.expiresAt,
  })} returning id`;
  await audit(tx, { userId: actor.id, action: 'create', entity: 'key', entityId: k.id, title: o.name, data: { userId: o.userId, rights, expiresAt: o.expiresAt } });
  await tellFull(tx, actor, o.name, null, rights);
  return { id: k.id, token };
}

// ——— Сотрудник-агент ———

/** Отвечать за агента может тот, кто вправе выдать все его роли: иначе через его ключ получили бы чужие права. */
export async function needAgent(db: Db, actor: SessionUser, id: string): Promise<void> {
  const [u] = await db<{ kind: string; status: string; roles: string[] }[]>`select kind, status, array(select role_id::text from user_roles where user_id = users.id) as roles from users where id = ${id}`;
  if (u?.kind !== 'agent') throw missing(tr('Такого агента нет'));
  if (u.status !== 'active') throw bad(tr('Этому агенту закрыт доступ'));
  (await Limits.load(db, actor)).need(u.roles);
}

const uuid = z.guid('Не найдено');
const one = z.object({ id: uuid });
type Listed = KeyRow & { user_ok: boolean; owner_ok: boolean; owner_may: boolean; agent: boolean };

export default async function keys(app: FastifyInstance) {
  const { sql } = app;
  const list = (db: Db, id?: string) => db<Listed[]>`select k.*, u.status = 'active' as user_ok, o.status = 'active' as owner_ok, u.kind = 'agent' as agent,
      exists (select 1 from user_roles ur join roles r on r.id = ur.role_id left join grants g on g.role_id = r.id and g.object = 'cap' and g.object_id = 'agents' where ur.user_id = k.owner_id and (r.is_admin or g.role_id is not null)) as owner_may from api_keys k join users u on u.id = k.user_id join users o on o.id = k.owner_id
    where ${id ? db`k.id = ${id}` : db`true`} order by k.revoked_at nulls first, k.created_at desc`;
  const mine = (u: SessionUser, k: Listed) => k.owner_id === u.id || isAdmin(u.access);
  const view = (u: SessionUser, k: Listed): KeyView => {
    const stopped = !k.user_ok || !k.owner_ok || !k.owner_may;
    const state: KeyState = k.revoked_at ? 'revoked' : k.expires_at && k.expires_at <= new Date() ? 'expired' : stopped ? 'stopped' : 'active';
    return {
      id: k.id, name: k.name, hint: k.hint, source: k.source, state, why: state !== 'stopped' ? null : !k.user_ok ? tr('Закрыт доступ тому, от чьего имени работает ключ') : !k.owner_ok ? tr('Закрыт доступ сотруднику, который отвечает за ключ') : tr('У сотрудника, который отвечает за ключ, больше нет права «{name}»', { name: tr(CAPS.agents) }), userId: k.user_id, agent: k.agent, ownerId: k.owner_id,
      rights: k.rights, ips: k.ips, rate: k.rate, expiresAt: k.expires_at?.toISOString() ?? null, createdAt: k.created_at.toISOString(), seenAt: k.seen_at?.toISOString() ?? null, seenIp: k.seen_ip, mayChange: mine(u, k),
    };
  };
  const own = async (db: Db, u: SessionUser, id: string): Promise<Listed> => {
    const [k] = await list(db, id);
    if (!k || !mine(u, k)) throw missing(tr('Такого ключа нет'));
    return k;
  };

  app.get('/keys', async (req) => {
    const u = need(req, 'agents');
    const scopes: ScopeView[] = [];
    for (const s of listScopes()) scopes.push({ id: s.id, name: tr(s.name), about: tr(s.about), levels: s.levels ?? ['none', 'read', 'write', 'remove'], objects: s.objects ? (await s.objects(sql, u)).map(({ id, name }) => ({ id, name })) : null });
    const limits = await Limits.load(sql, u);
    const agents = await sql<{ id: string; name: string; roles: string[] }[]>`select id, name, array(select role_id::text from user_roles where user_id = users.id) as roles from users where kind = 'agent' and status = 'active' order by name`;
    const roles = await sql<{ id: string; is_admin: boolean }[]>`select id, is_admin from roles`;
    return {
      keys: (await list(sql)).filter((k) => mine(u, k)).map((k) => view(u, k)), scopes, agents: agents.filter((a) => a.roles.every((r) => !limits.why(r))).map(({ id, name }) => ({ id, name })),
      /** Какие роли можно дать новому агенту. */
      roles: roles.filter((r) => !r.is_admin && !limits.why(r.id)).map((r) => r.id),
      // Пока ни одна операция не открывает секреты, предлагать такое разрешение незачем.
      extras: EXTRA_IDS.filter((x) => x !== 'secrets' || listOperations().some((op) => op.extra === 'secrets')),
    };
  });
  app.post('/keys', { config: { fresh: true } }, async (req) => {
    const u = need(req, 'agents');
    const b = read(body.extend({ agentId: uuid.nullable().default(null), source: z.enum(['api', 'agent']).default('api') }), req.body);
    if (b.expiresAt && new Date(b.expiresAt) <= new Date()) throw bad(tr('Срок уже прошёл'), { expiresAt: tr('Выберите дату в будущем') });
    return sql.begin(async (tx) => {
      if (b.agentId) await needAgent(tx, u, b.agentId);
      return createKey(tx, u, { ...b, userId: b.agentId ?? u.id });
    });
  });
  app.patch('/keys/:id', { config: { fresh: true } }, async (req) => {
    const u = need(req, 'agents');
    const { id } = read(one, req.params);
    // Значения по умолчанию здесь не нужны: чего не прислали, то не меняется.
    const b = read(z.object({ name: body.shape.name, rights: rightsSchema, ips: ipsSchema, rate: z.number().int().min(1).max(10_000), expiresAt: z.iso.datetime({ offset: true }).nullable(), takeOver: z.literal(true) }).partial(), req.body);
    return sql.begin(async (tx) => {
      await tx`select 1 from api_keys where id = ${id} for update`;
      const k = await own(tx, u, id);
      if (k.revoked_at) throw bad(tr('Отозванный ключ не меняют. Создайте новый'));
      // Чужим личным ключом управлять нельзя: администратор может только отозвать его или забрать ключ агента себе.
      if (k.owner_id !== u.id && !(b.takeOver && k.agent)) throw forbidden(tr('Это ключ другого сотрудника. Его можно только отозвать'));
      if (k.agent) await needAgent(tx, u, k.user_id);
      if (b.expiresAt && new Date(b.expiresAt) <= new Date()) throw bad(tr('Срок уже прошёл'), { expiresAt: tr('Выберите дату в будущем') });
      const rights = b.rights ? cleanRights(b.rights) : k.rights;
      if (b.rights) await changeRights(tx, u, { id, name: b.name ?? k.name, source: k.source, userId: k.user_id, before: k.rights }, rights);
      await tx`update api_keys set name = ${b.name ?? k.name}, ips = ${b.ips ?? k.ips}, rate = ${b.rate ?? k.rate}, expires_at = ${b.expiresAt === undefined ? k.expires_at : b.expiresAt}, owner_id = ${u.id} where id = ${id}`;
      await audit(tx, { userId: u.id, action: 'change', entity: 'key', entityId: id, title: b.name ?? k.name, data: { before: { rights: k.rights, ownerId: k.owner_id }, after: { rights, ownerId: u.id } } });
      return { ok: true };
    });
  });
  app.post('/keys/:id/revoke', async (req) => {
    const u = need(req, 'agents');
    const { id } = read(one, req.params);
    await sql.begin(async (tx) => {
      const k = await own(tx, u, id);
      const gone = await tx`update api_keys set revoked_at = now(), revoked_by = ${u.id} where id = ${id} and revoked_at is null returning 1`;
      if (gone.length) await audit(tx, { userId: u.id, action: 'revoke', entity: 'key', entityId: id, title: k.name });
    });
    return { ok: true };
  });

  /** «Попробовать» на странице API: тот же путь, что у внешней программы, только сам ключ знать не нужно. */
  app.post('/keys/:id/try', async (req) => {
    const u = need(req, 'agents');
    const b = read(z.object({ operation: z.string().max(60), input: z.unknown(), dry: z.boolean().default(true) }), req.body);
    const k = await own(sql, u, read(one, req.params).id);
    if (k.owner_id !== u.id) throw forbidden(tr('Это ключ другого сотрудника'));
    const { caller } = await openKey(sql, { ...k, ips: [] }, req.ip);
    const op = getOperation(b.operation);
    if (b.dry && op?.own && op.kind !== 'read') throw bad(tr('Эту операцию нельзя проверить без записи'));
    return { output: (await runOperation(app, caller, b.operation, b.input, { dry: b.dry && op?.kind !== 'read' })).output };
  });
  app.get('/keys/operations', async (req) => {
    const u = need(req, 'agents');
    const open = (await list(sql)).filter((k) => k.owner_id === u.id && view(u, k).state === 'active');
    // Каким ключом что можно попробовать: страница не предлагает заведомо закрытого.
    return listOperations().map((op) => ({ ...viewOf(op), find: inEvery(() => `${tr(op.title)} ${op.words ? tr(op.words) : ''}`).join(' '), keys: open.filter((k) => allows(k.rights, op)).map((k) => k.id) }));
  });

  app.post('/keys/agents', { config: { fresh: true } }, async (req) => {
    const u = need(req, 'agents');
    const b = read(z.object({ name: z.string().trim().min(1, 'Напишите имя').max(200), roleIds: z.array(uuid).min(1, 'Выберите хотя бы одну роль').max(30), teamId: uuid.nullable().default(null) }), req.body);
    return atomic(sql, async (tx) => {
      const admins = await tx`select 1 from roles where id = any(${b.roleIds}::uuid[]) and is_admin`;
      if (admins.length) throw bad(tr('Агент не может быть администратором. Дайте ему роль с нужными правами'), { roleIds: tr('Уберите администратора') });
      const { id } = await createUser(tx, u, { name: b.name, roleIds: b.roleIds, teamId: b.teamId });
      // Пароля нет: такая запись не подходит ни к одному паролю, и войти в интерфейс агент не может.
      await tx`update users set kind = 'agent', password_hash = '!', must_change_password = false where id = ${id}`;
      await emit(tx, 'push', { userIds: 'all', topic: 'processes' });
      return { id };
    });
  });
}
