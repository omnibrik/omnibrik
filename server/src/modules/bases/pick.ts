// Список строк для поля «Связь с базой», у которого выбирать можно не всё. Что человеку из условия можно узнать, решает pickClosed в common.ts.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { typedSoFar, waitsFor } from '@crm/shared/choose';
import type { FieldDef } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { me, type SessionUser } from '../../core/access.ts';
import { boundWhere, rowLooks, type Look } from '../../core/choose.ts';
import { coverRoutes } from '../../core/coverage.ts';
import { AppError, bad, missing } from '../../core/errors.ts';
import { nearSql, whereSql } from '../../core/filter-sql.ts';
import { read } from '../../core/read.ts';
import { loadRow } from '../../core/rows.ts';
import { afresh, type Db } from '../../db.ts';
import { takeViews } from '../guard/views.ts';
import { openBase, openRow, pickClosed, rowsWhere, seesNear, titleField, titleOf, type Sees } from './common.ts';

coverRoutes([{ op: 'rows.choices' }, 'POST /bases/:id/pick']);

export interface Picked {
  rows: { id: string; title: string }[];
  /** Почему список пуст. */
  why?: string;
}
/** Строки, которые этот человек может выбрать в этом поле. waits: соседние поля, без которых условию не с чем сравнить. */
export async function pickRows(db: Db, user: SessionUser, f: FieldDef, q: string, o: { look: Look; sees: Sees; waits: FieldDef[] }): Promise<Picked> {
  const s = await openBase(db, user, f.linkBaseId!, 'view');
  const closed = await pickClosed(db, user, f, o);
  if (closed) return { rows: [], why: closed };
  const title = titleField(s.base.titleField, s.fields);
  // Ищем только по названию: остальное человеку в списке не видно.
  const only = { ...s, fields: title ? [title] : [] };
  const where = boundWhere(f, s.base.fields, o.look);
  const fits = whereSql(db, s.base.fields, where);
  const list = await afresh(db`select r.id, r.no, r.data from rows r where ${rowsWhere(db, user, only, { search: q })} and ${fits} order by ${nearSql(db, s.base.fields, where) ?? db``} r.created_at desc, r.id limit 30`);
  const seen = await takeViews(db as never, user, s.base, s.grant, 'list', list.map((r) => r.id));
  if (seen.limit && !seen.ids.size) throw new AppError(429, 'limit', seen.limit.text);
  const rows = list.filter((r) => seen.ids.has(r.id)).map((r) => ({ id: r.id as string, title: titleOf(s, r as never) }));
  if (rows.length) return { rows };
  return { rows, ...(o.waits.length ? { why: tr('Сначала заполните «{name}»: от этого зависит, что можно выбрать', { name: o.waits[0].name }) } : f.where?.items.length && !q ? { why: tr('Сейчас нет ни одной подходящей строки') } : {}) };
}

export const pickBody = z.object({ field: z.string().min(1).max(60), q: z.string().max(200).default(''), data: z.record(z.string().max(60), z.json()).default({}) });

export default async function pick(app: FastifyInstance) {
  const { sql } = app;

  /** data: то, что сейчас набрано в карточке. rowId: строка уже есть, и её остальные значения сервер возьмёт сам. */
  app.post('/bases/:id/pick', async (req): Promise<Picked> => {
    const u = me(req);
    const { id } = read(z.object({ id: z.guid() }), req.params);
    const b = read(pickBody.extend({ rowId: z.guid().optional() }), req.body);
    const own = b.rowId ? await openRow(sql, u, b.rowId, 'view') : await openBase(sql, u, id, 'view').catch(() => openBase(sql, u, id, 'create'));
    if ('row' in own && own.base.id !== id) throw missing('Такой строки нет');
    const f = own.fields.find((x) => x.id === b.field && x.type === 'link' && x.linkBaseId);
    if (!f) throw bad('Такого поля нет, или оно вам не открыто');
    const row = b.rowId ? await loadRow(sql, b.rowId) : null;
    // Из запроса берётся только то, что человек и сам может вписать: подставленное скрытое поле помогло бы его подобрать.
    const typed = Object.fromEntries(Object.entries(b.data).filter(([k]) => own.writable.has(k)));
    const data = typedSoFar(own.fields, typed, row?.data);
    const [look] = await rowLooks(sql, own.base.fields, [{ data, ownerId: row ? row.ownerId : u.id, teamId: row ? row.teamId : u.teamId }], { id: u.id });
    return pickRows(sql, u, f, b.q.trim(), { look, sees: seesNear(sql, u, own.fields, data), waits: waitsFor(f.where, 'row', own.base.fields, data) });
  });
}
