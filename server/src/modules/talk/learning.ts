// Обучение на шаге: инструкции лежат в описании процесса, здесь кто их прочитал, у кого они включены и проверка обязательных.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { tr } from '@crm/shared/i18n';
import type { Guide, ProcessDef } from '@crm/shared/process';
import { processGrant } from '@crm/shared/rights';
import type { TaskDetail, TaskLearning } from '@crm/shared/runtime';
import { shownGuide, type LearningStats, type MyLearning } from '@crm/shared/talk';
import { allSteps, locate } from '@crm/shared/tree';
import { read } from '../../core/read.ts';
import { me, need, type SessionUser } from '../../core/access.ts';
import { AppError, bad, conflict, forbidden, missing } from '../../core/errors.ts';
import { audit, emit } from '../../core/events.ts';
import type { Db } from '../../db.ts';
import { fileSeers, saveFile } from '../bases/files.ts';
import { needBlock } from '../cabinet/rules.ts';
import { loadDef } from '../engine/defs.ts';
import { stepName } from '../engine/steps.ts';
import { inPool, type Pool } from '../engine/tasks.ts';

const uuid = z.guid('Не найдено');
const one = z.object({ id: uuid });

type Part = { stepId: string; guide: Guide };
const partsOf = (def: ProcessDef, stepId: string): Part[] =>
  [{ stepId: '', guide: shownGuide(def.guide) }, { stepId, guide: shownGuide(locate(def.steps, stepId)?.step.guide) }].filter((p): p is Part => !!p.guide);

async function stateOf(db: Db, userId: string, processId: string, parts: Part[]) {
  const list = parts.length ? await db<{ step_id: string; read_rev: number | null; folded: boolean }[]>`select step_id, read_rev, folded from guide_state where user_id = ${userId} and process_id = ${processId} and step_id = any(${parts.map((p) => p.stepId)})` : [];
  return parts.map((p) => {
    const s = list.find((x) => x.step_id === p.stepId);
    return { ...p, read: (s?.read_rev ?? 0) >= p.guide.rev, folded: s?.folded ?? false };
  });
}

/** Обязательную инструкцию нельзя обойти прямым запросом: без неё задачу не закрыть. Настройка «не показывать обучение» на неё не действует. */
export async function needGuides(db: Db, userId: string, processId: string, def: ProcessDef, stepId: string): Promise<void> {
  const must = partsOf(def, stepId).filter((p) => p.guide.must);
  if ((await stateOf(db, userId, processId, must)).some((p) => !p.read)) throw new AppError(403, 'guide', 'Сначала прочитайте инструкцию к этой задаче и нажмите «Понятно»');
}
/** То же для выданных строк: их обрабатывают в задаче, инструкцию к которой ещё не прочитали. */
export async function needGuidesForRow(db: Db, userId: string, issuedId: number): Promise<void> {
  const list = await db`select t.step_id, r.process_id, r.version from issued_rows i join tasks t on t.request_id = i.request_id and t.assignee_id = ${userId} and t.status = 'open' join requests r on r.id = i.request_id where i.id = ${issuedId} and i.user_id = ${userId}`;
  for (const t of list) await needGuides(db, userId, t.process_id, await loadDef(db, t.process_id, t.version), t.step_id);
}

const loadOff = async (db: Db): Promise<string[]> => (await db<{ value: { off?: string[] } }[]>`select value from settings where key = 'learning'`)[0]?.value.off ?? [];
async function myLearning(db: Db, u: SessionUser): Promise<MyLearning> {
  const [{ guides }] = await db<{ guides: boolean | null }[]>`select guides from users where id = ${u.id}`;
  const off = await loadOff(db);
  return { own: guides, on: guides ?? (!u.roleIds.length || u.roleIds.some((r) => !off.includes(r))) };
}

/** Задача, которую сотрудник выполняет, и описание процесса той версии, по которой идёт заявка. */
async function workOf(db: Db, u: SessionUser, taskId: string) {
  const [t] = await db<(Pool & { status: string; step_id: string; process_id: string; version: number })[]>`select t.*, r.process_id, r.version from tasks t join requests r on r.id = t.request_id where t.id = ${taskId}`;
  if (!t || t.status !== 'open' || (t.assignee_id !== u.id && !inPool(u, t))) return null;
  return { stepId: t.step_id, processId: t.process_id, def: await loadDef(db, t.process_id, t.version) };
}

/** Добавляет к задаче обучение. Пока обязательное не прочитано, форма и строки не приходят. */
export async function withLearning(db: Db, u: SessionUser, t: TaskDetail): Promise<TaskDetail> {
  const work = await workOf(db, u, t.id);
  const all = work ? await stateOf(db, u.id, work.processId, partsOf(work.def, work.stepId)) : [];
  if (!all.length) return t;
  const { on } = await myLearning(db, u);
  const locked = all.some((p) => p.guide.must && !p.read);
  const learning: TaskLearning = { parts: on ? all : all.filter((p) => p.guide.must && !p.read), locked };
  if (!learning.parts.length) return t;
  return locked ? { ...t, form: [], values: {}, context: [], row: null, issued: [], calculator: undefined, learning } : { ...t, learning };
}

async function mayEdit(db: Db, u: SessionUser, id: string): Promise<{ name: string; published: number | null }> {
  const [p] = await db`select id, kind_id, name, published, created_by from processes where id = ${id}`;
  if (!p) throw missing('Такого процесса нет');
  if (!processGrant(u.access, p.id, p.kind_id).edit && p.created_by !== u.id) throw forbidden('Это видит только тот, кто может менять процесс');
  return { name: p.name, published: p.published };
}

// Картинка из инструкции открыта тем, кому открыт сам процесс, и тем, у кого есть по нему задача.
fileSeers.push(async (db, u, id) => {
  if (!(await db`select 1 from guide_files where file_id = ${id}`).length) return false;
  const like = `%${id}%`;
  const list = await db`select p.id, p.kind_id, p.created_by = ${u.id} as mine, exists (select 1 from tasks t join requests r on r.id = t.request_id where r.process_id = p.id
      and (t.assignee_id = ${u.id} or t.done_by = ${u.id} or (t.status = 'open' and t.assignee_id is null and t.role_id = any(${u.roleIds}::uuid[])))) as works
    from processes p where p.draft::text like ${like} or exists (select 1 from process_versions v where v.process_id = p.id and v.def::text like ${like})`;
  return list.some((p) => {
    const g = processGrant(u.access, p.id, p.kind_id);
    return p.mine || p.works || g.start || g.edit || g.watch !== 'none';
  });
});

export default async function learning(app: FastifyInstance) {
  const { sql } = app;

  app.get('/learning/me', async (req): Promise<MyLearning> => myLearning(sql, me(req)));
  app.put('/learning/me', async (req): Promise<MyLearning> => {
    const u = me(req);
    const { on } = read(z.object({ on: z.boolean().nullable() }), req.body);
    await needBlock(sql, u, 'learning');
    await sql`update users set guides = ${on}, updated_at = now() where id = ${u.id}`;
    return myLearning(sql, u);
  });

  const place = z.object({ taskId: uuid, stepId: z.string().max(60) });
  const partOf = async (u: SessionUser, b: z.infer<typeof place>) => {
    const work = await workOf(sql, u, b.taskId);
    const part = work && partsOf(work.def, work.stepId).find((p) => p.stepId === b.stepId);
    if (!part) throw missing('Такой инструкции нет или задача вам недоступна');
    return { ...part, processId: work.processId };
  };
  /** rev: редакция, которую человек видел на экране. */
  app.post('/learning/read', async (req) => {
    const u = me(req);
    const b = read(place.extend({ rev: z.number().int() }), req.body);
    const part = await partOf(u, b);
    if (b.rev !== part.guide.rev) throw conflict('Инструкция изменилась. Прочитайте её новую редакцию');
    await sql`insert into guide_state (user_id, process_id, step_id, read_rev, read_at, folded) values (${u.id}, ${part.processId}, ${b.stepId}, ${part.guide.rev}, now(), true)
      on conflict (user_id, process_id, step_id) do update set read_rev = greatest(guide_state.read_rev, excluded.read_rev), read_at = now(), folded = true`;
    return { ok: true };
  });
  app.put('/learning/fold', async (req) => {
    const u = me(req);
    const b = read(place.extend({ folded: z.boolean() }), req.body);
    const part = await partOf(u, b);
    await sql`insert into guide_state (user_id, process_id, step_id, folded) values (${u.id}, ${part.processId}, ${b.stepId}, ${b.folded})
      on conflict (user_id, process_id, step_id) do update set folded = excluded.folded`;
    return { ok: true };
  });

  /** Роли, у которых обучение сначала выключено. Сотрудник может включить его себе сам. */
  app.get('/learning/settings', async (req) => {
    need(req, 'roles');
    return { off: await loadOff(sql) };
  });
  app.put('/learning/settings', async (req) => {
    const u = need(req, 'roles');
    const b = read(z.object({ off: z.array(uuid).max(500) }), req.body);
    const known = (await sql<{ id: string }[]>`select id from roles where id = any(${b.off}::uuid[])`).map((r) => r.id);
    if (known.length < new Set(b.off).size) throw bad('Одной из ролей больше нет');
    await sql.begin(async (tx) => {
      await tx`insert into settings (key, value) values ('learning', ${tx.json({ off: known })}) on conflict (key) do update set value = excluded.value`;
      await audit(tx, { userId: u.id, action: 'change', entity: 'settings', title: tr('Обучение'), data: { off: known } });
      await emit(tx, 'push', { userIds: 'all', topic: 'tasks' });
    });
    return { ok: true };
  });

  app.post('/processes/:id/guide-files', async (req) => {
    const u = me(req);
    const { id } = read(one, req.params);
    await mayEdit(sql, u, id);
    const part = await req.file();
    if (!part) throw bad('Выберите файл');
    const file = await saveFile(sql, part, u.id);
    // Черновик процесса пишется отдельно, поэтому уборка брошенных файлов этот файл трогать не должна.
    await sql.begin(async (tx) => {
      await tx`update files set used_at = now() where id = ${file.id}`;
      await tx`insert into guide_files (file_id, process_id) values (${file.id}, ${id})`;
    });
    return file;
  });

  app.get('/processes/:id/learning', async (req): Promise<LearningStats> => {
    const { id } = read(one, req.params);
    const p = await mayEdit(sql, me(req), id);
    if (!p.published) return { steps: [] };
    const def = await loadDef(sql, id, p.published);
    const reads = await sql`select g.step_id, g.user_id, g.read_rev, g.read_at from guide_state g join users u on u.id = g.user_id and u.status = 'active' where g.process_id = ${id} and g.read_rev is not null order by g.read_at desc`;
    const workers = await sql<{ step_id: string; user_id: string }[]>`select distinct t.step_id, u.id as user_id from tasks t join requests r on r.id = t.request_id join users u on u.id = coalesce(t.done_by, t.assignee_id) and u.status = 'active'
      where r.process_id = ${id} and t.created_at > now() - interval '90 days'`;
    const stuck = await sql<{ step_id: string; n: number }[]>`select l.step_id, count(*) as n from request_log l join requests r on r.id = l.request_id where r.process_id = ${id} and l.kind = 'stuck' and l.at > now() - interval '90 days' group by 1`;
    const line = (stepId: string, name: string, g: Guide | null) => {
      const list = reads.filter((x) => x.step_id === stepId);
      const known = new Set(list.filter((x) => g && x.read_rev >= g.rev).map((x) => x.user_id));
      return {
        stepId, name, rev: g?.rev ?? null, must: g?.must ?? false, read: list.map((x) => ({ userId: x.user_id, at: x.read_at.toISOString(), old: !known.has(x.user_id) })),
        waiting: g ? [...new Set(workers.filter((w) => !stepId || w.step_id === stepId).map((w) => w.user_id))].filter((x) => !known.has(x)) : [],
        stuck: stepId ? (stuck.find((x) => x.step_id === stepId)?.n ?? 0) : stuck.reduce((n, x) => n + x.n, 0),
      };
    };
    const human = allSteps(def.steps).filter((s) => s.kind === 'task' || s.kind === 'approval' || s.kind === 'calculator');
    return { steps: [line('', tr('Весь процесс'), shownGuide(def.guide)), ...human.map((s) => line(s.id, stepName(s), shownGuide(s.guide)))] };
  });
}
