// Списки для выбора в формах процессов: запуск, задача, выданная строка.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { typedSoFar, waitsFor } from '@crm/shared/choose';
import { me, type SessionUser } from '../../core/access.ts';
import { rowLooks } from '../../core/choose.ts';
import { coverRoutes } from '../../core/coverage.ts';
import { bad, missing } from '../../core/errors.ts';
import { read } from '../../core/read.ts';
import { loadFields, loadRow } from '../../core/rows.ts';
import type { Db } from '../../db.ts';
import { seesNear } from '../bases/common.ts';
import { pickBody, pickRows, type Picked } from '../bases/pick.ts';
import { openStart, openTask, startForm, taskForm, type Form } from './drafts.ts';
import { issuedFields, openIssued } from './issue.ts';
import { seesValue, withForm } from './pick.ts';

coverRoutes([{ op: 'processes.choices' }, 'POST /processes/:id/pick', 'POST /tasks/:id/pick'], [{ none: 'Только список для выбора: ничего не меняет, а подходящие строки агент видит операцией rows.choices' }, 'POST /issued/:id/pick']);

async function pickIn(db: Db, user: SessionUser, f: Form, b: z.infer<typeof pickBody>): Promise<Picked> {
  const field = f.form.find((x) => x.id === b.field && x.type === 'link' && x.linkBaseId);
  if (!field) throw bad('Такого поля нет, или оно вам не открыто');
  const typed = Object.fromEntries(Object.entries(b.data).filter(([k]) => f.form.some((x) => x.id === k)));
  const data = typedSoFar(f.form, typed, f.before);
  const v = await withForm(await f.values(), f.form, data, user);
  return pickRows(db, user, field, b.q.trim(), { look: (ref) => v.look(ref), sees: seesValue(db, user, v, f.form, f.requestId), waits: waitsFor(field.where, 'data', f.form, data) });
}

export default async function pick(app: FastifyInstance) {
  const { sql } = app;
  const id = z.object({ id: z.guid() });

  app.post('/processes/:id/pick', async (req): Promise<Picked> => {
    const u = me(req);
    const b = read(pickBody.extend({ rowId: z.guid().nullish() }), req.body);
    return pickIn(sql, u, startForm(sql, u, await openStart(sql, u, read(id, req.params).id, b.rowId), b.rowId ?? null), b);
  });
  app.post('/tasks/:id/pick', async (req): Promise<Picked> => {
    const u = me(req);
    const b = read(pickBody, req.body);
    return pickIn(sql, u, await taskForm(sql, await openTask(sql, u, read(id, req.params).id)), b);
  });
  /** Поле выданной строки, которое заполняет получатель. */
  app.post('/issued/:id/pick', async (req): Promise<Picked> => {
    const u = me(req);
    const b = read(pickBody, req.body);
    const i = await openIssued(sql, u, read(z.object({ id: z.coerce.number().int() }), req.params).id, false);
    const row = await loadRow(sql, i.row_id);
    const fields = await loadFields(sql, row.baseId);
    const seen = await issuedFields(sql, u, fields, i as never);
    const f = seen.find((x) => x.id === b.field && x.type === 'link');
    const known = fields.find((x) => x.id === f?.id);
    if (!known) throw missing('Такого поля нет, или оно вам не открыто');
    const data = typedSoFar(seen, b.data, row.data);
    const [look] = await rowLooks(sql, fields, [{ data, ownerId: row.ownerId, teamId: row.teamId }], { id: u.id });
    return pickRows(sql, u, known, b.q.trim(), { look, sees: seesNear(sql, u, seen, data), waits: waitsFor(known.where, 'row', fields, data) });
  });
}
