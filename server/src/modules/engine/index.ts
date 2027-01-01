// Выполнение процессов: заявки, задачи, сроки, выдача строк, внешние ссылки. Файлы миграций: 3xx.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { tr } from '@crm/shared/i18n';
import type { RequestDetail, StartManyReply, StartReply, TaskDetail } from '@crm/shared/runtime';
import { isAdmin, processGrant, upOf, leads } from '@crm/shared/rights';
import { read } from '../../core/read.ts';
import { me, type SessionUser } from '../../core/access.ts';
import { AppError, bad, conflict, forbidden, missing } from '../../core/errors.ts';
import { audit, everySecond } from '../../core/events.ts';
import { closeCode, codeTick } from './code/step.ts';
import { needGuidesForRow, withLearning } from '../talk/learning.ts';
import { published } from './defs.ts';
import drafts, { blockedTasks, dropStartDraft, openStart, resumeByRow, stuckRequests } from './drafts.ts';
import { closeEach, eachTick, stopRows } from './each.ts';
import { hookTick } from './hook/log.ts';
import hookRoutes from './hook/routes.ts';
import { httpIdle, httpTick } from './http.ts';
import { needFresh } from '../auth/session.ts';
import { revealValue, type Hidden } from '../guard/views.ts';
import { visitProcess } from '../views/visits.ts';
import { editIssued, finishIssued, hiddenOfIssued } from './issue.ts';
import pickRoutes from './pick-routes.ts';
import publicRoutes from './public.ts';
import { getLive, getRequest, getTask, hiddenOfRequest, listRequests, listTasks, mayAct, seesSql } from './read.ts';
import { atomic, Run } from './run.ts';
import { startRequest } from './start.ts';
import { completeTask, decideTask, reassignTask, takeTask } from './tasks.ts';
import { engineTick } from './ticks.ts';

const data = z.record(z.string(), z.json()).default({});
const comment = z.string().trim().max(5000).default('');
const uuid = z.guid('Не найдено');
const one = z.object({ id: uuid });
const issuedId = z.object({ id: z.coerce.number().int().positive() });

export default async function engine(app: FastifyInstance) {
  const { sql } = app;
  everySecond(engineTick);
  everySecond(httpTick);
  everySecond(codeTick);
  everySecond(eachTick);
  everySecond(hookTick);
  app.addHook('onClose', closeEach);
  app.addHook('onClose', httpIdle);
  app.addHook('onClose', closeCode);
  await app.register(publicRoutes);
  await app.register(hookRoutes);
  await app.register(drafts);
  await app.register(pickRoutes);

  // ——— Запуск ———

  /** Запуск сотрудником: права, команда и форма проверяются одинаково для одной строки и для многих. */
  const launch = async (u: SessionUser, id: string, b: { data: z.output<typeof data>; rowId?: string | null; teamId?: string | null }, many = false): Promise<Run> => {
    const p = await openStart(sql, u, id, b.rowId);
    const grant = processGrant(u.access, p.id, p.kindId);
    const { teams } = p.def;
    const teamId = b.teamId ?? u.teamId ?? (teams?.length === 1 ? teams[0] : null);
    if (teamId && teamId !== u.teamId && u.teamId && !isAdmin(u.access) && grant.watch !== 'all') {
      if (!leads(u.access, teamId)) throw forbidden('Заявку можно запустить только от своей команды');
    }
    if (b.teamId) {
      const [team] = await sql`select 1 from teams where id = ${b.teamId} and archived_at is null`;
      if (!team) throw bad('Такой команды нет', { teamId: 'Выберите команду' });
    }
    return atomic(sql, async (tx) => {
      const fresh = await published(tx, id, true);
      if (!fresh) throw missing('Процесс больше не опубликован');
      await dropStartDraft(tx, u.id, id, b.rowId);
      return startRequest(tx, fresh, { data: b.data, strict: true, doer: { user: u }, starterId: u.id, teamId, actorId: u.id, rowId: b.rowId, many });
    });
  };
  app.post('/processes/:id/start', async (req): Promise<StartReply> => {
    const u = me(req);
    const { id } = read(one, req.params);
    const run = await launch(u, id, read(z.object({ data, rowId: uuid.nullish(), teamId: uuid.nullish() }), req.body));
    // Запуски программ по ключу о привычках человека не говорят.
    if (!u.key) await visitProcess(sql, u.id, id);
    const [task] = await sql<{ id: string }[]>`select id from tasks where request_id = ${run.id} and status = 'open' and assignee_id = ${u.id} order by created_at limit 1`;
    return { requestId: run.id, no: run.no, taskId: task?.id ?? null };
  });

  /** Один и тот же процесс для выбранных строк базы. Права у каждой строки свои, поэтому часть может не запуститься. */
  /** own: поле формы, в которое у каждой заявки встанет своя строка. */
  app.post('/processes/:id/start-many', async (req): Promise<StartManyReply> => {
    const u = me(req);
    const { id } = read(one, req.params);
    const b = read(z.object({ rowIds: z.array(uuid).min(1, 'Выберите строки').max(100, 'За один раз не больше 100 строк'), data, teamId: uuid.nullish(), own: z.string().max(80).optional() }), req.body);
    const out: StartManyReply = { done: [], failed: [] };
    const rows = new Set(b.rowIds);
    for (const rowId of rows) {
      try {
        const run = await launch(u, id, { data: b.own ? { ...b.data, [b.own]: [rowId] } : b.data, rowId, teamId: b.teamId }, rows.size > 1);
        out.done.push({ rowId, requestId: run.id, no: run.no });
      } catch (e) {
        if (!(e instanceof AppError)) throw e;
        // Форма у всех строк общая: если она не заполнена, пробовать остальные незачем. Своё у каждой только поле own.
        if (e.fields && !out.done.length && !(b.own && b.own in e.fields)) throw e;
        out.failed.push({ rowId, message: tr(e.message) });
      }
    }
    return out;
  });

  // ——— Задачи ———

  app.get('/tasks', async (req) => {
    const list = await listTasks(sql, me(req), read(z.object({ tab: z.enum(['tasks', 'approvals']).optional() }), req.query).tab);
    const blocked = await blockedTasks(sql, list.map((t) => t.id));
    return list.map((t) => ({ ...t, blocked: blocked.get(t.id) ?? null }));
  });
  app.get('/tasks/:id', async (req): Promise<TaskDetail> => {
    const t = await getTask(sql, me(req), read(one, req.params).id);
    return withLearning(sql, me(req), { ...t, blocked: (await blockedTasks(sql, [t.id])).get(t.id) ?? null });
  });
  app.post('/tasks/:id/take', async (req) => {
    const u = me(req);
    const { id } = read(one, req.params);
    await visibleTask(u, id);
    await atomic(sql, (tx) => takeTask(tx, id, u));
    return { ok: true };
  });
  app.post('/tasks/:id/complete', async (req) => {
    const u = me(req);
    const { id } = read(one, req.params);
    const b = read(z.object({ data, comment }), req.body);
    await visibleTask(u, id);
    const run = await atomic(sql, (tx) => completeTask(tx, { id }, { user: u }, b.data, b.comment));
    return next(run, u.id);
  });
  app.post('/tasks/:id/decide', async (req) => {
    const u = me(req);
    const { id } = read(one, req.params);
    const b = read(z.object({ ok: z.boolean(), comment, data }), req.body);
    await visibleTask(u, id);
    const run = await atomic(sql, (tx) => decideTask(tx, { id }, { user: u }, b.ok, b.comment, b.data));
    return next(run, u.id);
  });
  /** Несколько решений сразу. Каждое отдельно: одно неудачное не отменяет остальные. */
  app.post('/tasks/decide', async (req) => {
    const u = me(req);
    const b = read(z.object({ ids: z.array(uuid).min(1).max(100), ok: z.boolean(), comment }), req.body);
    if (!b.ok && !b.comment) throw bad('Напишите, почему отказываете', { comment: 'Напишите причину' });
    const done: string[] = [];
    const failed: { id: string; message: string }[] = [];
    for (const id of new Set(b.ids)) {
      try {
        await visibleTask(u, id);
        await atomic(sql, (tx) => decideTask(tx, { id }, { user: u }, b.ok, b.comment));
        done.push(id);
      } catch (e) {
        if (!(e instanceof AppError)) throw e;
        failed.push({ id, message: e.fields ? tr('В форме есть обязательные поля. Откройте это подтверждение отдельно') : tr(e.message) });
      }
    }
    return { done, failed };
  });
  app.post('/tasks/:id/reassign', async (req) => {
    const u = me(req);
    const { id } = read(one, req.params);
    const { userId } = read(z.object({ userId: uuid.nullable() }), req.body);
    await visibleTask(u, id);
    await atomic(sql, (tx) => reassignTask(tx, id, u, userId, (run, leadId) => mayAct(u, 'pass', { processId: run.processId, kindId: run.kindId, leadId, teamId: run.teamId })));
    return { ok: true };
  });

  // ——— Выданные строки ———

  app.patch('/issued/:id', async (req) => {
    const u = me(req);
    const { id } = read(issuedId, req.params);
    const b = read(z.object({ data }), req.body);
    return {
      data: await atomic(sql, async (tx) => {
        await needGuidesForRow(tx, u.id, id);
        await resumeByRow(tx, u, id);
        return editIssued(tx, u, id, b.data);
      }),
    };
  });
  /** Скрытое значение выданной строки или самой заявки. Каждое открытие попадает в журнал. */
  const reveal = (find: (u: SessionUser, id: unknown, field: string) => Promise<Hidden>) => async (req: FastifyRequest, reply: FastifyReply) => {
    const u = me(req);
    const b = read(z.object({ field: z.string().max(60), copy: z.boolean().default(false) }), req.body);
    const h = await find(u, req.params, b.field);
    if (h.fresh ?? h.field.type === 'secret') needFresh(req);
    reply.header('cache-control', 'no-store');
    return revealValue(sql, u, h, b.copy);
  };
  app.post('/issued/:id/reveal', reveal((u, params, field) => hiddenOfIssued(sql, u, read(issuedId, params).id, field)));
  app.post('/requests/:id/reveal', reveal((u, params, field) => hiddenOfRequest(sql, u, read(one, params).id, field)));

  app.post('/issued/:id/done', async (req) => {
    const { id } = read(issuedId, req.params);
    await atomic(sql, async (tx) => {
      await needGuidesForRow(tx, me(req).id, id);
      await resumeByRow(tx, me(req), id);
      await finishIssued(tx, me(req), id, 'done');
    });
    return { ok: true };
  });
  app.post('/issued/:id/return', async (req) => {
    await atomic(sql, (tx) => finishIssued(tx, me(req), read(issuedId, req.params).id, 'returned'));
    return { ok: true };
  });

  // ——— Заявки ———

  app.get('/requests', async (req) => {
    const flag = z.enum(['0', '1', 'true', 'false']).transform((x) => x === '1' || x === 'true');
    const q = read(
      z.object({
        processId: uuid.optional(), status: z.enum(['open', 'active', 'done', 'failed', 'cancelled', 'error']).optional(), teamId: uuid.optional(), rowId: uuid.optional(), mine: flag.optional(),
        search: z.string().max(200).optional(), limit: z.coerce.number().int().min(1).max(200).default(50), offset: z.coerce.number().int().min(0).default(0),
      }),
      req.query,
    );
    const { total, items } = await listRequests(sql, me(req), q);
    const stuck = await stuckRequests(sql, items.map((r) => r.id));
    return { total, items: items.map((r) => ({ ...r, stuck: stuck.has(r.id) })) };
  });
  app.get('/requests/:id', async (req): Promise<RequestDetail> => {
    const r = await getRequest(sql, me(req), read(one, req.params).id);
    const blocked = await blockedTasks(sql, r.now.flatMap((n) => n.taskId ?? []));
    return { ...r, now: r.now.map((n) => ({ ...n, blocked: blocked.get(n.taskId ?? '') ?? null })) };
  });
  app.post('/requests/:id/cancel', async (req) => {
    const u = me(req);
    const { id } = read(one, req.params);
    const b = read(z.object({ comment }), req.body);
    const { can, status } = await getRequest(sql, u, id);
    if (status !== 'active' && status !== 'error') throw conflict('Заявка уже закрыта');
    if (!can.cancel) throw forbidden('Отменить заявку может её автор, руководитель команды или редактор процесса');
    await atomic(sql, async (tx) => {
      const run = await Run.load(tx, id, u.id);
      run.needOpen();
      await run.close('cancelled', tr('Отменена'), b.comment);
      await audit(tx, { userId: u.id, action: 'cancel', entity: 'request', entityId: id, title: run.called });
    });
    return { ok: true };
  });
  /** Остановить «Для каждой строки»: оставшиеся строки пропускаются, заявка идёт дальше. */
  app.post('/requests/:id/rows/stop', async (req): Promise<{ ok: true; skipped: number }> => {
    const u = me(req);
    const { id } = read(one, req.params);
    const { can, status } = await getRequest(sql, u, id);
    if (status !== 'active' && status !== 'error') throw conflict('Заявка уже закрыта');
    if (!can.cancel) throw forbidden('Остановить обработку может автор заявки, руководитель команды или редактор процесса');
    const skipped = await atomic(sql, async (tx) => {
      const r = await stopRows(tx, id, u.id);
      await audit(tx, { userId: u.id, action: 'stop', entity: 'request', entityId: id, title: r.run.called, data: { skipped: r.skipped } });
      return r.skipped;
    });
    return { ok: true, skipped };
  });
  app.post('/requests/:id/retry', async (req) => {
    const u = me(req);
    const { id } = read(one, req.params);
    const { status, can } = await getRequest(sql, u, id);
    if (status !== 'error') throw conflict('В этой заявке нечего повторять');
    if (!can.retry) throw forbidden('Повторить шаг вам нельзя. Кому это можно, выбирают в настройках «Присмотра»');
    await atomic(sql, async (tx) => {
      const run = await Run.load(tx, id, u.id);
      const stopped = run.state.tokens.filter((t) => t.wait === 'error');
      if (!run.open || !stopped.length) throw conflict('В этой заявке нечего повторять');
      for (const t of stopped) {
        delete t.wait;
        delete t.error;
        delete t.why;
      }
      run.state.autos = 0;
      await run.log('retry', tr('Остановленный шаг запущен ещё раз'));
      await run.go();
    });
    return { ok: true };
  });
  app.get('/processes/:id/live', async (req) => {
    const { team } = read(z.object({ team: z.union([z.literal('all'), uuid]).optional() }), req.query);
    return getLive(sql, me(req), read(one, req.params).id, !team || team === 'all' ? null : team);
  });

  /** Чужая задача неотличима от несуществующей. Но тот, кто видел её свободной, узнает, что её уже взяли. */
  async function visibleTask(u: ReturnType<typeof me>, id: string): Promise<void> {
    const [t] = await sql`select 1 from tasks t join requests r on r.id = t.request_id where t.id = ${id}
      and (${(await seesSql(sql, u)).where} or (t.role_id = any(${u.roleIds}::uuid[]) and (t.team_id is null or t.team_id = any(${upOf(u.access)}::uuid[]))))`;
    if (!t) throw missing('Такой задачи нет или она вам недоступна');
  }
  /** Следующая задача этого же сотрудника в заявке: интерфейс может сразу её открыть. */
  async function next(run: Run, userId: string) {
    const [t] = await sql<{ id: string }[]>`select id from tasks where request_id = ${run.id} and status = 'open' and assignee_id = ${userId} order by created_at limit 1`;
    return { ok: true, requestId: run.id, taskId: t?.id ?? null };
  }
}
