// Сохранённые виды базы: свои и общие.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { CALENDARS } from '@crm/shared/agenda';
import { baseGrant, can } from '@crm/shared/rights';
import { read } from '../../core/read.ts';
import { me, type SessionUser } from '../../core/access.ts';
import { choiceOf } from '../../core/choices.ts';
import { forbidden, missing } from '../../core/errors.ts';
import { emit } from '../../core/events.ts';
import type { Db } from '../../db.ts';
import { filterSchema, openBase, sortSchema } from './common.ts';
import { needNoSecretValue } from './secrets.ts';

const id = z.object({ id: z.guid() });
const config = z.object({
  filter: filterSchema.nullish(),
  sort: sortSchema.default([]),
  group: z.string().max(60).nullish(),
  columns: z.array(z.object({ id: z.string().max(60), width: z.number().int().min(60).max(900).optional(), hidden: z.boolean().optional() })).max(250).default([]),
  /** Поле-список для доски. */
  boardField: z.string().max(60).nullish(),
  /** Поле-дата для календаря. */
  dateField: z.string().max(60).nullish(),
  /** Каким открыть календарь. */
  calendar: z.enum(CALENDARS).nullish(),
});
const body = z.object({ name: z.string().trim().min(1, 'Напишите название').max(60), type: z.enum(['table', 'board', 'calendar']), config, shared: z.boolean().default(false) });
const present = (v: any) => ({ id: v.id, name: v.name, type: v.type, config: { sort: [], columns: [], ...v.config }, shared: v.owner_id === null });

/** Кто делает вид общим: правило компании «Кто создаёт и меняет общие виды базы?». Саму базу человек уже открыл. */
export async function sharesViews(db: Db, u: SessionUser, baseId: string): Promise<boolean> {
  if (can(u.access, 'bases')) return true;
  const who = await choiceOf(db, 'baseViews');
  const g = baseGrant(u.access, baseId);
  return who === 'view' ? g.view !== 'none' : who === 'edit' && g.edit !== 'none';
}

export default async function views(app: FastifyInstance) {
  const { sql } = app;
  const needShared = async (u: SessionUser, baseId: string) => {
    if (!(await sharesViews(sql, u, baseId))) throw forbidden('Общие виды этой базы вам создавать и менять нельзя');
  };
  /** Чужой личный вид неотличим от несуществующего. */
  const own = async (u: SessionUser, viewId: string) => {
    const [v] = await sql`select * from views where id = ${viewId} and (owner_id = ${u.id} or owner_id is null)`;
    if (!v) throw missing('Такого вида нет');
    if (v.owner_id === null) await needShared(u, v.base_id);
    return v;
  };

  app.get('/bases/:id/views', async (req) => {
    const u = me(req);
    const s = await openBase(sql, u, read(id, req.params).id, 'view');
    return (await sql`select * from views where base_id = ${s.base.id} and (owner_id is null or owner_id = ${u.id}) order by (owner_id is not null), position, created_at`).map(present);
  });
  app.post('/bases/:id/views', async (req) => {
    const u = me(req);
    const b = read(body, req.body);
    const s = await openBase(sql, u, read(id, req.params).id, 'view');
    if (b.shared) await needShared(u, s.base.id);
    needNoSecretValue(s.base.fields, b.config.filter);
    const [v] = await sql`insert into views (base_id, name, type, config, owner_id, position)
      values (${s.base.id}, ${b.name}, ${b.type}, ${sql.json(b.config as never)}, ${b.shared ? null : u.id}, (select coalesce(max(position), -1) + 1 from views where base_id = ${s.base.id})) returning *`;
    if (b.shared) await emit(sql, 'push', { userIds: 'all', topic: `rows:${s.base.id}` });
    return present(v);
  });
  app.patch('/views/:id', async (req) => {
    const u = me(req);
    const b = read(z.object({ name: body.shape.name, type: body.shape.type, config, shared: z.boolean() }).partial(), req.body);
    const v = await own(u, read(id, req.params).id);
    needNoSecretValue((await openBase(sql, u, v.base_id, 'view')).base.fields, b.config?.filter);
    if (b.shared !== undefined && b.shared !== (v.owner_id === null)) await needShared(u, v.base_id);
    const owner = b.shared === undefined ? v.owner_id : b.shared ? null : u.id;
    const [next] = await sql`update views set name = ${b.name ?? v.name}, type = ${b.type ?? v.type}, config = ${sql.json((b.config ?? v.config) as never)}, owner_id = ${owner} where id = ${v.id} returning *`;
    if (v.owner_id === null || owner === null) await emit(sql, 'push', { userIds: 'all', topic: `rows:${v.base_id}` });
    return present(next);
  });
  app.delete('/views/:id', async (req) => {
    const v = await own(me(req), read(id, req.params).id);
    await sql`delete from views where id = ${v.id}`;
    if (v.owner_id === null) await emit(sql, 'push', { userIds: 'all', topic: `rows:${v.base_id}` });
    return { ok: true };
  });
}
