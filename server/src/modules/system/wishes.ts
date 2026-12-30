// Пожелания и сообщения об ошибках от сотрудников. Наружу сами не уходят: администратор выгружает выбранное файлом.
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { phrase, tr } from '@crm/shared/i18n';
import { can, isAdmin, type Access } from '@crm/shared/rights';
import { WISH_KINDS, WISH_STATES, type Wish, type WishKind, type WishState } from '@crm/shared/upgrade/system';
import { me, need, type SessionUser } from '../../core/access.ts';
import { tooOften } from '../../core/bus.ts';
import { choiceOf } from '../../core/choices.ts';
import { AppError, bad, forbidden, missing } from '../../core/errors.ts';
import { audit, emit, notify } from '../../core/events.ts';
import { read } from '../../core/read.ts';
import type { Db } from '../../db.ts';
import { fileSeers, filesDir, mayUseFiles } from '../bases/files.ts';
import { tellWhom } from './people.ts';
import { ownVersion } from './version.ts';

export const mayWish = async (db: Db, a: Access): Promise<boolean> => {
  const who = await choiceOf(db, 'wishWho');
  return who === 'all' || (who === 'lead' && (isAdmin(a) || can(a, 'settings') || !!a.ledIds?.length));
};
const keys = <T extends string>(o: Record<T, unknown>) => Object.keys(o) as [T, ...T[]];
const one = z.object({ id: z.guid() });
export const wishBody = z.object({
  kind: z.enum(keys(WISH_KINDS)).describe('idea: предложение; bug: ошибка'), text: z.string().trim().min(3, 'Напишите хотя бы пару слов').max(5000, 'Слишком длинно, сократите').describe('Что улучшить или что не работает'),
  page: z.string().max(500).regex(/^\/(?![/\\])[^\s]*$/).default('/').describe('Адрес страницы, о которой речь, без домена: /tasks'), fileId: z.guid().nullable().default(null).describe('Снимок экрана: id загруженного файла'),
});

type Row = { id: string; kind: WishKind; text: string; page: string; version: string; file_id: string | null; state: WishState; note: string; created_at: Date; user_id: string; user_name: string };
const view = (w: Row, own: boolean): Wish => ({ id: w.id, kind: w.kind, text: w.text, page: w.page, version: w.version, fileId: w.file_id, state: w.state, note: w.note, createdAt: w.created_at.toISOString(), user: own ? null : { id: w.user_id, name: w.user_name } });
const select = (db: Db) => db`select w.*, u.name as user_name from wishes w join users u on u.id = w.user_id`;

// Снимок видит тот, кто разбирает пожелания. Автору он открыт и так: файл его.
fileSeers.push(async (db, u, id) => can(u.access, 'settings') && (await db`select 1 from wishes where file_id = ${id} limit 1`).length > 0);

export async function addWish(tx: Db, u: SessionUser, b: z.output<typeof wishBody>): Promise<string> {
  if (!(await mayWish(tx, u.access))) throw forbidden('Компания выключила эту кнопку. Скажите администратору напрямую');
  if (b.fileId && !(await mayUseFiles(tx, u, [b.fileId]))) throw bad('Снимка нет или он вам недоступен');
  if (b.fileId && !(await tx`select 1 from files where id = ${b.fileId} and mime = any('{image/png,image/jpeg,image/webp,image/gif}')`).length) throw bad('Снимок должен быть картинкой');
  const [w] = await tx<{ id: string }[]>`insert into wishes (kind, text, page, version, file_id, user_id) values (${b.kind}, ${b.text}, ${b.page}, ${ownVersion().version}, ${b.fileId}, ${u.id}) returning id`;
  if (b.fileId) await tx`update files set used_at = now() where id = ${b.fileId}`;
  await notify(tx, (await tellWhom(tx)).filter((id) => id !== u.id), b.kind === 'bug' ? phrase('{name} сообщает об ошибке', { name: u.name }) : phrase('{name} предлагает улучшение', { name: u.name }), '/settings/system/wishes', 'system');
  await emit(tx, 'push', { userIds: 'all', topic: 'wishes' });
  return w.id;
}

export function wishRoutes(app: FastifyInstance): void {
  const { sql } = app;
  /** Показывать ли кнопку и что человек уже писал. */
  app.get('/wishes/mine', async (req): Promise<{ may: boolean; items: Wish[] }> => {
    const u = me(req);
    return { may: await mayWish(sql, u.access), items: (await sql<Row[]>`${select(sql)} where w.user_id = ${u.id} order by w.created_at desc limit 50`).map((w) => view(w, true)) };
  });
  app.post('/wishes', async (req) => {
    const u = me(req);
    const b = read(wishBody, req.body);
    if (await tooOften(sql, `wish:${u.id}`, 20, 3600)) throw new AppError(429, 'wait', 'Вы уже много написали за этот час. Продолжите чуть позже');
    return { id: await sql.begin((tx) => addWish(tx, u, b)) };
  });
  app.get('/wishes', async (req): Promise<{ items: Wish[]; more: boolean; counts: Record<string, number> }> => {
    need(req, 'settings');
    const q = read(z.object({ state: z.enum(keys(WISH_STATES)).optional(), before: z.iso.datetime({ offset: true }).optional() }), req.query);
    const list = await sql<Row[]>`${select(sql)} where ${q.state ? sql`w.state = ${q.state}` : sql`true`} and ${q.before ? sql`w.created_at < ${q.before}` : sql`true`} order by w.created_at desc limit 51`;
    const counts = await sql<{ state: string; n: number }[]>`select state, count(*)::int as n from wishes group by 1`;
    return { items: list.slice(0, 50).map((w) => view(w, false)), more: list.length > 50, counts: Object.fromEntries(counts.map((c) => [c.state, c.n])) };
  });
  app.patch('/wishes/:id', async (req) => {
    const u = need(req, 'settings');
    const { id } = read(one, req.params);
    const b = read(z.object({ state: z.enum(keys(WISH_STATES)).optional(), note: z.string().trim().max(2000).optional() }), req.body);
    await sql.begin(async (tx) => {
      const [w] = await tx<Row[]>`select w.*, '' as user_name from wishes w where id = ${id} for update`;
      if (!w) throw missing('Такой записи нет');
      const [state, note] = [b.state ?? w.state, b.note ?? w.note];
      if (state === w.state && note === w.note) return;
      await tx`update wishes set state = ${state}, note = ${note}, changed_at = now() where id = ${id}`;
      await audit(tx, { userId: u.id, action: 'change', entity: 'wish', entityId: id, title: w.text.slice(0, 80), data: { state } });
      // Автору важно знать, что его услышали.
      if (state !== w.state && w.user_id !== u.id) await notify(tx, [w.user_id], note ? phrase('Ваше предложение: «{state}». {note}', { state: phrase(WISH_STATES[state]), note }) : phrase('Ваше предложение: «{state}»', { state: phrase(WISH_STATES[state]) }), '/', 'system');
      await emit(tx, 'push', { userIds: 'all', topic: 'wishes' });
    });
    return { ok: true };
  });
  /** Файл для разработчика. Имён нет, а снимки попадают туда только с отметкой: на них бывают данные клиентов. */
  app.post('/wishes/export', async (req, reply) => {
    const u = need(req, 'settings');
    const b = read(z.object({ ids: z.array(z.guid()).min(1, 'Выберите, что выгрузить').max(200), shots: z.boolean().default(false) }), req.body);
    const list = await sql<(Row & { path: string | null; mime: string | null })[]>`select w.*, '' as user_name, f.path, f.mime from wishes w left join files f on f.id = w.file_id where w.id = any(${b.ids}::uuid[]) order by w.created_at`;
    const items = [];
    for (const w of list) {
      const shot = b.shots && w.path ? await readFile(resolve(filesDir(), w.path)).catch(() => null) : null;
      // В адресе страницы бывают номера заявок и строк: разработчику они ничего не говорят, а чужому говорят лишнее.
      items.push({ kind: w.kind, text: w.text, page: w.page.split(/[?#]/)[0].replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ':id'), version: w.version, at: w.created_at.toISOString().slice(0, 10), state: w.state, note: w.note, ...(shot ? { screenshot: `data:${w.mime};base64,${shot.toString('base64')}` } : {}) });
    }
    await audit(sql, { userId: u.id, action: 'export', entity: 'wish', title: tr('Пожелания сотрудников'), data: { count: items.length, shots: b.shots } });
    return reply.header('content-disposition', 'attachment; filename="crm-feedback.json"').type('application/json').send(JSON.stringify({ product: 'crm', version: ownVersion().version, items }, null, 2));
  });
}
