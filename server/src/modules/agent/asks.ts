// Просьбы агента. Необратимое он не делает, а готовит: человек видит, что именно будет сделано, и нажимает сам.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AgentAsk, AgentAskFull } from '@crm/shared/agent';
import { isObj } from '@crm/shared/config/doc';
import { phrase, tr } from '@crm/shared/i18n';
import type { KeyRights } from '@crm/shared/operations';
import { isAdmin } from '@crm/shared/rights';
import { read } from '../../core/read.ts';
import { loadUser, need, type SessionUser } from '../../core/access.ts';
import { AppError, bad, conflict, missing } from '../../core/errors.ts';
import { audit, notify } from '../../core/events.ts';
import { getOperation, runOperation, type Operation } from '../../core/operations.ts';
import { openSecret, sealSecret } from '../../core/security.ts';
import type { Db } from '../../db.ts';
import { effectiveRights } from '../api/keys.ts';
import { needFresh } from '../auth/session.ts';
import { link, type Agent } from './common.ts';

type Payload = { doc: unknown } | { operation: string; input: Record<string, unknown> };

export async function askHuman(a: Agent, o: { kind: 'config' | 'operation'; title: string; note: string; payload: Payload }): Promise<{ id: string; url: string }> {
  return a.sql.begin(async (tx) => {
    const [k] = await tx<{ owner_id: string }[]>`select owner_id from api_keys where id = ${a.caller.via.id} for update`;
    const [{ n }] = await tx<{ n: number }[]>`select count(*) as n from agent_asks where key_id = ${a.caller.via.id} and state = 'waiting'`;
    if (n >= a.rules.agentWaiting) throw conflict(tr('Человека уже ждут {n} {n|просьба|просьбы|просьб}. Дождитесь ответа на них', { n }));
    const [r] = await tx<{ id: string }[]>`insert into agent_asks (key_id, kind, title, note, payload) values (${a.caller.via.id}, ${o.kind}, ${o.title.slice(0, 300)}, ${o.note.slice(0, 1000)}, ${JSON.stringify(o.kind === 'operation' ? { sealed: sealSecret(JSON.stringify(o.payload)).toString('base64') } : o.payload)}::text::json) returning id`;
    await audit(tx, { userId: a.user.id, action: 'ask', entity: 'agent', entityId: a.caller.via.id, title: a.caller.via.name, data: { ask: r.id, ...(o.kind === 'operation' ? { operation: (o.payload as { operation: string }).operation } : {}) } });
    await notify(tx, [k.owner_id], phrase('Агент «{name}» просит подтвердить: {what}', { name: a.caller.via.name, what: o.title.slice(0, 200) }), `/settings/agents/ask/${r.id}`);
    return { id: r.id, url: link(`/settings/agents/ask/${r.id}`) };
  }) as Promise<{ id: string; url: string }>;
}

interface Row {
  id: string;
  key_id: string;
  kind: 'config' | 'operation';
  title: string;
  note: string;
  payload: Payload;
  state: AgentAsk['state'];
  created_at: Date;
  decided_at: Date | null;
  owner_id: string;
  user_id: string;
  agent: string;
  source: string;
  rights: KeyRights;
  revoked_at: Date | null;
  expires_at: Date | null;
}
const present = (r: Row): AgentAsk => ({ id: r.id, keyId: r.key_id, agent: r.agent, kind: r.kind, title: r.title, note: r.note, state: r.state, createdAt: r.created_at.toISOString(), decidedAt: r.decided_at?.toISOString() ?? null });
const select = (db: Db) => db`select a.*, k.owner_id, k.user_id, k.name as agent, k.source, k.rights, k.revoked_at, k.expires_at from agent_asks a join api_keys k on k.id = a.key_id`;
export async function listAsks(db: Db, u: SessionUser): Promise<AgentAsk[]> {
  const list = await db<Row[]>`${select(db)} where ${isAdmin(u.access) ? db`true` : db`k.owner_id = ${u.id}`} and (a.state = 'waiting' or a.decided_at > now() - interval '7 days') order by a.state = 'waiting' desc, a.created_at desc limit 50`;
  return list.map(present);
}
/** Отвечает на просьбу тот, кто отвечает за подключение, или администратор. */
async function own(db: Db, u: SessionUser, id: string, lock = false): Promise<Row> {
  const [r] = await db<Row[]>`${select(db)} where a.id = ${id} ${lock ? db`for update of a` : db``}`;
  if (!r || (r.owner_id !== u.id && !isAdmin(u.access))) throw missing(tr('Такой просьбы нет'));
  // Среди значений, которые агент просит записать, может быть секрет.
  const { sealed } = r.payload as { sealed?: unknown };
  return typeof sealed === 'string' ? { ...r, payload: JSON.parse(openSecret(Buffer.from(sealed, 'base64'))) } : r;
}
/** Названия и id всех полей типа «Секрет»: в базах и в формах процессов. Их значения в просьбе закрыты и от того, кто её подтверждает. */
async function secretNames(db: Db): Promise<Set<string>> {
  const list = await db<{ id: string; name: string }[]>`select id, name from fields where type = 'secret' and archived_at is null
    union select x ->> 'id', x ->> 'name' from processes p join process_versions v on v.process_id = p.id and v.version = p.published, jsonb_path_query(v.def, '$.** ? (@.type == "secret")') x where p.archived_at is null`;
  return new Set(list.flatMap((f) => [f.id, f.name].filter(Boolean).map((x) => x.trim().toLowerCase())));
}

/** «Процесс: название или id» → «Процесс», «true: сделать напрямую, даже если…» → «Сделать напрямую». */
const label = (op: Operation | undefined, k: string): string | undefined => {
  const about = op?.input.shape[k]?.description;
  const name = about && tr(about).replace(/^(true|false): /, '').split(/[.:,;(]/)[0].trim();
  return name ? name[0].toUpperCase() + name.slice(1) : undefined;
};
/** Что будет сделано, строками: значения уже в человеческом виде, их так прислал агент. */
function linesOf(input: Record<string, unknown>, secret: Set<string>, op?: Operation): { name: string; value: string }[] {
  const names: Record<string, string> = { fields: '', comment: tr('Комментарий'), approve: tr('Решение'), text: tr('Текст'), request: '', task: '', rows: tr('Строки'), base: tr('База'), process: tr('Процесс'), items: tr('Строки') };
  const text = (v: unknown): string => (typeof v === 'boolean' ? (v ? tr('Да') : tr('Нет')) : typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v ?? ''));
  return Object.entries(input).flatMap(([k, v]) => {
    if (k === 'fields' && typeof v === 'object' && v) return Object.entries(v).map(([name, x]) => ({ name, value: secret.has(name.trim().toLowerCase()) ? '•••' : text(x) }));
    // Строки базы: по значению на строчку. Номер нужен, только когда строк несколько.
    if (k === 'items' && Array.isArray(v)) return v.flatMap((x, i) => linesOf(isObj(x) && isObj(x.fields) ? { fields: x.fields } : { [names.items]: x }, secret).map((l) => (v.length > 1 ? { ...l, name: `${i + 1}. ${l.name}` } : l)));
    if (v === '' || v === null || v === undefined || names[k] === '') return [];
    if (k === 'content') return [{ name: tr('Файл'), value: tr('{n} КБ', { n: Math.ceil((String(v).length * 3) / 4 / 1024) }) }];
    if (k === 'value' && op?.extra === 'secrets') return [{ name: tr('Значение'), value: '•••' }];
    return [{ name: names[k] ?? label(op, k) ?? k, value: k === 'approve' ? (v ? tr('Подтвердить⟨решение⟩') : tr('Отказать')) : (Array.isArray(v) && v.every((x) => typeof x !== 'object') ? v.join(', ') : text(v)).slice(0, 2000) }];
  });
}
async function placeOf(db: Db, input: Record<string, unknown>): Promise<string | null> {
  const uuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v);
  if (uuid(input.request)) return `/requests/${input.request}`;
  if (!uuid(input.task)) return null;
  const [t] = await db<{ request_id: string }[]>`select request_id from tasks where id = ${input.task}`;
  return t ? `/requests/${t.request_id}` : null;
}
const one = z.object({ id: z.guid('Не найдено') });

export default async function asks(app: FastifyInstance) {
  const { sql } = app;
  app.get('/agents/asks/:id', async (req): Promise<AgentAskFull> => {
    const u = need(req, 'agents');
    const r = await own(sql, u, read(one, req.params).id);
    const input = 'operation' in r.payload ? r.payload.input : {};
    const op = 'operation' in r.payload ? getOperation(r.payload.operation) : undefined;
    return { ...present(r), title: r.title || (op ? tr(op.title) : ''), lines: op?.confirm && r.state === 'waiting' ? await op.confirm(app, u, input) : linesOf(input, await secretNames(sql), op), link: await placeOf(sql, input), doc: 'doc' in r.payload ? r.payload.doc : null };
  });
  /** Настройку человек применяет обычным сравнением от своего имени, сюда приходит только отметка. Операция выполняется от имени агента: права остаются его. */
  app.post('/agents/asks/:id/accept', async (req) => {
    const u = need(req, 'agents');
    const { id } = read(one, req.params);
    const { history } = read(z.object({ history: z.number().int().nullable().default(null) }), req.body);
    const claimed = await sql.begin(async (tx) => {
      const r = await own(tx, u, id, true);
      if (r.state !== 'waiting') throw conflict(r.state === 'done' ? tr('Эту просьбу уже выполнили') : tr('Эту просьбу уже отклонили'));
      // Настройку человек применяет отдельным запросом, у него своя проверка. Здесь же просьба выполняется сразу.
      if (r.kind === 'operation') needFresh(req);
      if (r.kind === 'operation' && (r.revoked_at || (r.expires_at && r.expires_at <= new Date()))) throw bad(tr('Подключение отозвано или его срок вышел, поэтому просьбу выполнить нельзя'));
      // Отметка ставится до выполнения: двойное нажатие не выполнит просьбу дважды.
      await tx`update agent_asks set state = 'done', decided_by = ${u.id}, decided_at = now(), result = ${history === null ? null : tx.json({ history })} where id = ${id}`;
      await audit(tx, { userId: u.id, action: 'confirm', entity: 'agent', entityId: r.key_id, title: r.agent, data: { ask: id, ...('operation' in r.payload ? { operation: r.payload.operation } : { history }) } });
      return r;
    }) as Row;
    if ('operation' in claimed.payload) {
      try {
        // Ключ от повторов: связь могла оборваться, когда дело уже сделано, и второе нажатие вернёт прежний ответ, а не проведёт его ещё раз.
        const user = await loadUser(sql, claimed.user_id);
        if (!user) throw bad(tr('Тому, от чьего имени работает агент, закрыт доступ'));
        await runOperation(app, { user, rights: effectiveRights(claimed, user), via: { kind: claimed.source, id: claimed.key_id, name: claimed.agent } }, claimed.payload.operation, claimed.payload.input, { once: `ask-${id}` });
      } catch (e) {
        await sql`update agent_asks set state = 'waiting', decided_by = null, decided_at = null where id = ${id}`;
        throw e;
      }
    }
    return { ok: true };
  });
  app.post('/agents/asks/:id/decline', async (req) => {
    const u = need(req, 'agents');
    const { id } = read(one, req.params);
    await sql.begin(async (tx) => {
      const r = await own(tx, u, id, true);
      if (r.state !== 'waiting') throw new AppError(409, 'conflict', tr('На эту просьбу уже ответили'));
      await tx`update agent_asks set state = 'declined', decided_by = ${u.id}, decided_at = now() where id = ${id}`;
      await audit(tx, { userId: u.id, action: 'decline', entity: 'agent', entityId: r.key_id, title: r.agent, data: { ask: id } });
    });
    return { ok: true };
  });
}
