// Файлы: загрузка, скачивание по правам и уборка брошенных.
import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rm, stat } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { MultipartFile } from '@fastify/multipart';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { tr } from '@crm/shared/i18n';
import { can, inScope, processGrant, upOf } from '@crm/shared/rights';
import { ruled } from '@crm/shared/sight';
import { locate } from '@crm/shared/tree';
import type { RowData } from '@crm/shared/fields';
import { read } from '../../core/read.ts';
import { config } from '../../config.ts';
import { me, scopeSql, type SessionUser } from '../../core/access.ts';
import { AppError, bad, missing } from '../../core/errors.ts';
import type { Db, Sql } from '../../db.ts';
import { loadDef } from '../engine/defs.ts';
import { sightOf, type Case } from '../engine/sight.ts';
import { openBase } from './common.ts';

export const filesDir = () => resolve(config.dataDir, 'files');
/** Открываются прямо в браузере. SVG сюда нельзя: внутри может быть код. */
const INLINE = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif', 'application/pdf', 'video/mp4', 'video/webm', 'audio/mpeg', 'audio/ogg', 'audio/wav', 'audio/mp4', 'audio/aac', 'audio/webm'];

interface Saved { id: string; name: string; size: number; mime: string }
/** Сохраняет загруженный файл под случайным именем. Подходит и для людей без входа в CRM (userId: null). */
export const saveFile = (db: Db, part: MultipartFile, userId: string | null): Promise<Saved> =>
  storeFile(db, { name: part.filename, mime: part.mimetype, body: part.file, cut: () => part.file.truncated }, userId);

/** Файл не из формы: вложение письма или сообщения из канала. cut: приём оборвали, потому что файл слишком большой. */
export async function storeFile(db: Db, part: { name?: string; mime: string; body: Readable; cut?: () => boolean }, userId: string | null): Promise<Saved> {
  const key = randomUUID();
  const path = `${key.slice(0, 2)}/${key}`;
  const full = resolve(filesDir(), path);
  await mkdir(dirname(full), { recursive: true });
  try {
    await pipeline(part.body, createWriteStream(full, { flags: 'wx' }));
    if (part.cut?.()) throw new AppError(413, 'large', 'Файл больше 25 МБ');
    const { size } = await stat(full);
    if (!size) throw bad('Файл пустой');
    const name = (part.name ?? '').replace(/^.*[\\/]/, '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(-200) || tr('Файл');
    const mime = /^[\w.+-]+\/[\w.+-]+$/.test(part.mime) ? part.mime.toLowerCase() : 'application/octet-stream';
    const [f] = await db<{ id: string }[]>`insert into files (name, mime, size, path, created_by) values (${name}, ${mime}, ${size}, ${path}, ${userId}) returning id`;
    return { id: f.id, name, size, mime };
  } catch (e) {
    await rm(full, { force: true });
    throw e;
  }
}

/** Где ещё бывают файлы, кроме строк и заявок: модуль сам отвечает, открыт ли сотруднику файл в его разделе. */
export const fileSeers: ((db: Db, user: SessionUser, id: string) => Promise<boolean>)[] = [];

/** Человек только что открыл это поле кнопкой: столько времени есть, чтобы скачать файл. */
const justOpened = async (db: Db, user: SessionUser, requestId: string, fieldId: string): Promise<boolean> =>
  (await db`select 1 from view_log where user_id = ${user.id} and kind = 'reveal' and request_id = ${requestId} and field_id = ${fieldId} and at > now() - interval '10 minutes' limit 1`).length > 0;

/** Видит ли сотрудник место, где прикреплён файл. Где он лежит, говорит file_links: искать его по всем строкам и заявкам не нужно. */
export async function seesFile(db: Db, user: SessionUser, id: string): Promise<boolean> {
  for (const sees of fileSeers) if (await sees(db, user, id)) return true;
  // Получатель выданной строки видит её, даже если сама база ему закрыта. Отдельные поля шаг выдачи мог закрыть и от него.
  const given = await db<{ request_id: string; process_id: string; step_id: string; version: number; field_id: string }[]>`select i.request_id, q.process_id, i.step_id, q.version, f.id as field_id
    from file_links l join issued_rows i on i.row_id = l.row_id and i.user_id = ${user.id} and i.status = 'active' join requests q on q.id = i.request_id join rows r on r.id = l.row_id and r.deleted_at is null
    join fields f on f.base_id = r.base_id and f.type = 'file' and f.archived_at is null and r.data -> f.id ? ${id} where l.file_id = ${id} limit 50`;
  for (const g of given) {
    const step = locate((await loadDef(db, g.process_id, g.version)).steps, g.step_id)?.step;
    const show = step?.kind === 'issue' ? step.see?.find((x) => x.field === g.field_id)?.show : undefined;
    if (!show || show === 'full' || (await justOpened(db, user, g.request_id, g.field_id))) return true;
  }
  const bases = await db<{ id: string }[]>`select distinct r.base_id as id from file_links l join rows r on r.id = l.row_id and r.deleted_at is null where l.file_id = ${id}`;
  for (const b of bases) {
    const s = await openBase(db, user, b.id, 'view').catch(() => null);
    const open = s?.fields.filter((f) => f.type === 'file').map((f) => f.id) ?? [];
    if (!s || !open.length) continue;
    const [seen] = await db`select 1 from file_links l join rows r on r.id = l.row_id and r.deleted_at is null and r.base_id = ${b.id} and ${scopeSql(db, user.access, s.grant.view)}
      where l.file_id = ${id} and exists (select 1 from unnest(${open}::text[]) f(id) where r.data -> f.id ? ${id}) limit 1`;
    if (seen) return true;
  }
  const requests = await db`
    select q.id, q.starter_id, q.team_id, q.version, q.finished_at, q.data, p.id as process_id, p.kind_id,
      exists (select 1 from tasks t where t.request_id = q.id and (t.assignee_id = ${user.id} or t.done_by = ${user.id}
        or (t.status = 'open' and t.assignee_id is null and t.role_id = any(${user.roleIds}::uuid[]) and (t.team_id is null or t.team_id = any(${upOf(user.access)}::uuid[]))))) as works
    from file_links l join requests q on q.id = l.request_id join processes p on p.id = q.process_id where l.file_id = ${id} ${user.onlyProcesses ? db`and p.id = any(${user.onlyProcesses}::uuid[])` : db``} order by works desc, q.starter_id = ${user.id} desc limit 200`;
  for (const q of requests) {
    if (!q.works && q.starter_id !== user.id && !inScope(user.access, processGrant(user.access, q.process_id, q.kind_id).watch, q.starter_id, q.team_id)) continue;
    // Правило процесса сильнее участия в заявке: файл открыт тому, кому открыто поле, в котором он лежит.
    const def = await loadDef(db, q.process_id, q.version);
    const { any, fields: all } = ruled(def);
    const held = any ? all.filter((f) => Array.isArray((q.data as RowData)[f.id]) && ((q.data as RowData)[f.id] as unknown[]).includes(id)) : [];
    if (held.length) {
      const sight = await sightOf(db, user, q as unknown as Case, { def });
      for (const f of held) if (sight.full(f) || (await justOpened(db, user, q.id, f.id))) return true;
      continue;
    }
    if (q.works) return true;
    // Поле с личными данными в заявке видит только тот, кто в ней работает, и тот, кому личное открыто. С файлом в нём так же.
    if (can(user.access, 'personal')) return true;
    if (all.some((f) => !f.personal && Array.isArray((q.data as RowData)[f.id]) && ((q.data as RowData)[f.id] as unknown[]).includes(id))) return true;
  }
  return false;
}

/** Сколько из этих файлов сотрудник может прикрепить: свои загрузки и те, что ему уже видны. */
export async function mayUseFiles(db: Db, user: SessionUser, ids: string[]): Promise<number> {
  const files = await db<{ id: string; created_by: string | null }[]>`select id, created_by from files where id = any(${ids}::uuid[])`;
  let n = 0;
  for (const f of files) if (f.created_by === user.id || (await seesFile(db, user, f.id))) n++;
  return n;
}

export default async function files(app: FastifyInstance) {
  const { sql } = app;

  app.post('/files', async (req) => {
    const u = me(req);
    const part = await req.file();
    if (!part) throw bad('Выберите файл');
    return saveFile(sql, part, u.id);
  });

  app.get('/files/:id', async (req, reply) => {
    const u = me(req);
    const { id } = read(z.object({ id: z.guid() }), req.params);
    const [f] = await sql`select * from files where id = ${id}`;
    // Чужой файл неотличим от несуществующего.
    if (!f || (f.created_by !== u.id && !(await seesFile(sql, u, id)))) throw missing('Файла нет или он вам недоступен');
    const full = resolve(filesDir(), f.path);
    if (!(await stat(full).catch(() => null))) throw missing('Файл потерян. Загрузите его заново');
    const inline = INLINE.includes(f.mime);
    // Проигрыватель видео просит файл кусками, без этого в Safari оно не запускается.
    const part = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
    const [from, to] = part ? [Number(part[1]), Math.min(Number(part[2] || f.size - 1), f.size - 1)] : [0, f.size - 1];
    const cut = !!part && from <= to;
    if (cut) reply.status(206).header('content-range', `bytes ${from}-${to}/${f.size}`);
    return reply
      .header('accept-ranges', 'bytes')
      .header('content-type', inline ? f.mime : 'application/octet-stream')
      .header('content-length', cut ? to - from + 1 : f.size)
      .header('content-disposition', `${inline ? 'inline' : 'attachment'}; filename="file"; filename*=UTF-8''${encodeURIComponent(f.name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`)
      .header('x-content-type-options', 'nosniff')
      .header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'")
      .header('cache-control', 'private, no-cache')
      .send(createReadStream(full, cut ? { start: from, end: to } : {}));
  });
}

/**
 * Удаляет файлы, которые за сутки никуда не прикрепили. Движок процессов может прикрепить файл сам,
 * поэтому перед удалением ищем файл в строках и заявках.
 */
export async function removeLostFiles(sql: Sql): Promise<void> {
  const lost = await sql.begin(async (tx) => {
    const list = await tx<{ id: string; path: string }[]>`select id, path from files where used_at is null and created_at < now() - interval '1 day' order by created_at limit 100 for update skip locked`;
    if (!list.length) return [];
    const ids = list.map((f) => f.id);
    const used = await tx<{ id: string }[]>`select x.id from unnest(${ids}::text[]) x(id) where
      exists (select 1 from file_links l where l.file_id = x.id::uuid)
      or exists (select 1 from requests q where q.steps::text like '%"' || x.id || '"%')
      or exists (select 1 from tasks t where t.result::text like '%"' || x.id || '"%')`;
    const keep = new Set(used.map((f) => f.id));
    if (keep.size) await tx`update files set used_at = now() where id = any(${[...keep]}::uuid[])`;
    const gone = list.filter((f) => !keep.has(f.id));
    if (gone.length) await tx`delete from files where id = any(${gone.map((f) => f.id)}::uuid[])`;
    return gone;
  });
  for (const f of lost as { path: string }[]) await rm(resolve(filesDir(), f.path), { force: true });
}
