// Страница «ИИ-агенты»: адрес подключения, чем вошли, что агенты изменили и о чём просят.
import { isIP } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AgentChange, AgentsReply } from '@crm/shared/agent';
import type { Change } from '@crm/shared/config/doc';
import { tr } from '@crm/shared/i18n';
import { isAdmin } from '@crm/shared/rights';
import { read } from '../../core/read.ts';
import { need, type SessionUser } from '../../core/access.ts';
import { getOperation } from '../../core/operations.ts';
import type { Db } from '../../db.ts';
import { allowed } from '../config/engine.ts';
import { tellChanges } from '../config/history.ts';
import { getPart } from '../config/registry.ts';
import asks, { listAsks } from './asks.ts';
import { changesText } from './common.ts';
import { issuer, resource } from './enter.ts';

/** Приложения Claude и ChatGPT ходят в CRM со своих серверов: адрес внутренней сети им не открыть. */
function reachable(): boolean {
  const u = new URL(issuer());
  const host = u.hostname;
  return u.protocol === 'https:' && !isIP(host.replace(/^\[|\]$/g, '')) && host.includes('.') && !/\.(localhost|local|internal|test|lan|home)$/.test(host);
}

interface Entry {
  id: number;
  at: Date;
  key_id: string;
  agent: string;
  action: string;
  data: Record<string, unknown> | null;
  history_id: number | null;
  changes: Change[] | null;
  lang: string | null;
  undone_by: number | null;
}
const text = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

async function linkOf(db: Db, d: Record<string, unknown>): Promise<string | null> {
  if (text(d.ask)) return `/settings/agents/ask/${d.ask as string}`;
  if (text(d.request)) return `/requests/${d.request as string}`;
  if (text(d.dialog)) return `/inbox/${d.dialog as string}`;
  if (text(d.task)) {
    const [t] = await db<{ request_id: string }[]>`select request_id from tasks where id = ${d.task as string}`;
    return t ? `/requests/${t.request_id}` : null;
  }
  const rows = Array.isArray(d.rows) ? d.rows : text(d.row) ? [d.row] : [];
  if (!rows.length) return null;
  const [r] = await db<{ base_id: string }[]>`select base_id from rows where id = ${rows[0] as string}`;
  return r ? `/bases/${r.base_id}` : null;
}
/** Одной строкой, без значений: журнал их не хранит. */
function wordsOf(e: Entry, d: Record<string, unknown>, changes: Change[]): string {
  const op = text(d.operation) ? getOperation(d.operation as string) : undefined;
  if (e.action === 'ask') return op ? tr('Попросил человека: {what}', { what: tr(op.title) }) : tr('Попросил человека применить настройку');
  if (changes.length) return changesText(changes);
  if (e.history_id) return tr('Изменил настройку');
  const n = Array.isArray(d.rows) ? d.rows.length : 0;
  return op ? (n > 1 ? `${tr(op.title)}: ${n}` : tr(op.title)) : tr('Действие «{name}»', { name: text(d.tool) ?? e.action });
}

export default async function routes(app: FastifyInstance) {
  const { sql } = app;
  const mine = (db: Db, u: SessionUser) => (isAdmin(u.access) ? db`true` : db`k.owner_id = ${u.id}`);

  app.get('/agents', async (req): Promise<AgentsReply> => {
    const u = need(req, 'agents');
    const list = await sql<{ key_id: string; id: string; name: string; asleep: boolean }[]>`select l.key_id, p.id, p.name, not exists (select 1 from agent_tokens t where t.key_id = l.key_id and t.kind = 'refresh' and t.used_at is null and t.until > now()) as asleep
      from agent_links l join agent_programs p on p.id = l.program_id join api_keys k on k.id = l.key_id where ${mine(sql, u)}`;
    return {
      url: resource(), reachable: reachable(), asks: await listAsks(sql, u),
      programs: Object.fromEntries(list.map((p) => [p.key_id, { name: p.name, site: p.id.startsWith('https://') ? new URL(p.id).host : null, asleep: p.asleep }])),
    };
  });

  /** before: id последней показанной записи. */
  app.get('/agents/changes', async (req): Promise<{ items: AgentChange[]; more: boolean }> => {
    const u = need(req, 'agents');
    const q = read(z.object({ key: z.guid('Не найдено').optional(), before: z.coerce.number().int().optional(), limit: z.coerce.number().int().min(1).max(100).default(30) }), req.query);
    const list = await sql<Entry[]>`select l.id, l.at, k.id as key_id, k.name as agent, l.action, l.data, h.id as history_id, h.changes, h.lang, h.undone_by from audit_log l join api_keys k on k.id::text = l.entity_id
      left join config_history h on h.id = (l.data ->> 'history')::bigint
      where l.entity = 'agent' and l.action in ('operation', 'ask') and ${mine(sql, u)} and ${q.key ? sql`l.entity_id = ${q.key}` : sql`true`} and ${q.before ? sql`l.id < ${q.before}` : sql`true`} order by l.id desc limit ${q.limit + 1}`;
    const items: AgentChange[] = [];
    const told = new Map((await tellChanges(sql, list.flatMap((e) => (e.history_id && e.changes ? [{ id: e.history_id, changes: e.changes, lang: e.lang ?? 'ru' }] : [])))).map((h) => [h.id, h.changes]));
    for (const e of list.slice(0, q.limit)) {
      const d = e.data ?? {};
      const changes = ((e.history_id && told.get(e.history_id)) || []).filter((c) => getPart(c.part) && allowed(u, getPart(c.part)!));
      items.push({
        id: e.id, at: e.at.toISOString(), keyId: e.key_id, agent: e.agent, text: wordsOf(e, d, changes), link: e.history_id ? null : await linkOf(sql, d),
        history: e.history_id && changes.length ? { id: e.history_id, undone: e.undone_by !== null, changes, partial: changes.length < (e.changes?.length ?? 0) } : null,
      });
    }
    return { items, more: list.length > q.limit };
  });

  await app.register(asks);
}
