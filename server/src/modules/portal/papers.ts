// Документы и файлы клиента. Документы те же, что у сотрудников, и согласие он даёт на той же странице /agree.
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { PortalDocument } from '@crm/shared/portal';

import { missing } from '../../core/errors.ts';
import { read } from '../../core/read.ts';
import { loadRow } from '../../core/rows.ts';
import type { Db } from '../../db.ts';
import { filesDir } from '../bases/files.ts';
import { loadDef } from '../engine/defs.ts';
import { clientOf, needClient, type Client } from './session.ts';
import { clientFields, mine, processOf } from './sight.ts';
import { seesMessageFile } from './talk.ts';

interface Doc {
  id: string;
  title: string;
  number: string;
  created_at: Date;
  pdf_id: string | null;
  word_id: string | null;
  token: string | null;
  live: boolean;
  state: 'open' | 'agreed' | 'refused' | 'closed' | null;
  sheet_id: string | null;
}
/** Последние редакции готовых документов по тем шаблонам, которые открыл администратор. */
async function openDocs(db: Db, all: Client, o: { requestId?: string } = {}): Promise<Doc[]> {
  if (!all.settings.papers.length) return [];
  // Документы коллег по фирме администратор мог закрыть: тогда ищем так, будто коллег нет.
  const c = all.settings.firm.documents ? all : { ...all, rowIds: [all.rowId] };
  const list = await db<Doc[]>`select d.id, d.title, d.number, d.created_at, d.pdf_id, d.word_id, k.token, coalesce(k.state = 'open' and k.expires_at > now(), false) as live, k.state, k.sheet_id
    from (select distinct on (x.first_id) x.* from documents x where x.paper_id = any(${c.settings.papers}::uuid[]) and ${o.requestId ? db`x.request_id in (select r.id from requests r where r.id = ${o.requestId} and ${mine(db, c).where})` : db`(x.row_id = any(${c.rowIds}::uuid[]) or x.request_id in (select r.id from requests r where ${mine(db, c).where}))`} order by x.first_id, x.edition desc) d
    left join lateral (select token, state, expires_at, sheet_id from document_consents where document_id = d.id order by created_at desc limit 1) k on true
    where d.status = 'ready' order by d.created_at desc limit 200`;
  return c.settings.word ? list : list.map((d) => ({ ...d, word_id: d.pdf_id ? null : d.word_id }));
}
export async function documentsOf(db: Db, c: Client, o: { requestId?: string } = {}): Promise<PortalDocument[]> {
  return (await openDocs(db, c, o)).map((d) => ({
    id: d.id, title: d.title, number: d.number, at: d.created_at.toISOString(), pdf: d.pdf_id, word: d.word_id, agree: d.live ? `/agree/${d.token}` : null, agreed: d.state === 'agreed' || d.state === 'refused' ? d.state : null, sheet: d.state === 'agreed' ? d.sheet_id : null,
  }));
}

/** Открыт ли клиенту файл. Для каждого места свой ответ, а незнакомый файл закрыт. */
async function seesFile(db: Db, c: Client, id: string): Promise<boolean> {
  if ((await openDocs(db, c)).some((d) => d.pdf_id === id || d.word_id === id || (d.state === 'agreed' && d.sheet_id === id))) return true;
  if (await seesMessageFile(db, c, id)) return true;
  const holds = (value: unknown) => Array.isArray(value) && value.includes(id);
  const list = await db<{ process_id: string; version: number; data: Record<string, unknown> }[]>`select r.process_id, r.version, r.data from file_links l join requests r on r.id = l.request_id where l.file_id = ${id} and ${mine(db, c).where} limit 50`;
  for (const r of list) {
    if (clientFields(processOf(c.settings, r.process_id), await loadDef(db, r.process_id, r.version)).some((x) => x.f.type === 'file' && x.show !== 'dots' && holds(r.data[x.f.id]))) return true;
  }
  const row = await loadRow(db, c.rowId);
  return c.settings.profile.some((f) => f.show !== 'dots' && holds(row.data[f.id]));
}

/** Картинки и PDF открываются в браузере, остальное скачивается: чужой файл не должен выполниться на нашем адресе. */
const INLINE = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'application/pdf'];
export async function giveFile(db: Db, reply: FastifyReply, id: string): Promise<FastifyReply> {
  const [f] = await db<{ name: string; mime: string; size: number; path: string }[]>`select name, mime, size, path from files where id = ${id}`;
  const full = f && resolve(filesDir(), f.path);
  if (!f || !(await stat(full).catch(() => null))) throw missing('Файла нет или он вам недоступен');
  const inline = INLINE.includes(f.mime);
  return reply.header('content-type', inline ? f.mime : 'application/octet-stream').header('content-length', f.size)
    .header('content-disposition', `${inline ? 'inline' : 'attachment'}; filename="file"; filename*=UTF-8''${encodeURIComponent(f.name).replace(/['()*]/g, (x) => `%${x.charCodeAt(0).toString(16)}`)}`)
    .header('x-content-type-options', 'nosniff').header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'").send(createReadStream(full));
}

export default async function papers(app: FastifyInstance) {
  const { sql } = app;
  const own = { config: { public: true }, preHandler: needClient };
  app.get('/portal/documents', own, async (req): Promise<PortalDocument[]> => documentsOf(sql, clientOf(req)));
  app.get('/portal/files/:id', own, async (req, reply) => {
    const { id } = read(z.object({ id: z.guid('Не найдено') }), req.params);
    // Чужой файл неотличим от несуществующего.
    if (!(await seesFile(sql, clientOf(req), id))) throw missing('Файла нет или он вам недоступен');
    return giveFile(sql, reply, id);
  });
}
