// Незаконченная работа: черновики форм, список «Продолжить» и метка «Не получается».
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { isComputed, isEmpty, type FieldDef, type RowData } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import type { FormField } from '@crm/shared/process';
import { processGrant } from '@crm/shared/rights';
import type { Blocked, DraftCard, SavedDraft } from '@crm/shared/runtime';
import { formOf, locate } from '@crm/shared/tree';
import { rulesOf, settingsOf, type WatchRules, type WatchSettings } from '@crm/shared/watch';
import { read } from '../../core/read.ts';
import { me, needBase, needProcess, type SessionUser } from '../../core/access.ts';
import { bad, conflict, forbidden, missing } from '../../core/errors.ts';
import { loadBase, loadLabels, loadRow, rowTitle } from '../../core/rows.ts';
import type { Db, Sql } from '../../db.ts';
import { loadDef, published, type Published } from './defs.ts';
import { atomic, Run } from './run.ts';
import { inPool, readForm, type Pool } from './tasks.ts';
import { loadWorkdays } from './time.ts';
import { Values } from './values.ts';

const uuid = z.guid('Не найдено');
const place = z.object({ taskId: uuid.nullish(), processId: uuid.nullish(), rowId: uuid.nullish() });
type Place = z.infer<typeof place>;

/** Процесс, который сотрудник может запустить с этой строкой. Общая проверка для запуска и его черновика. */
export async function openStart(db: Db, u: SessionUser, id: string, rowId?: string | null): Promise<Published> {
  const p = await published(db, id);
  const grant = p && processGrant(u.access, p.id, p.kindId);
  // Чужой процесс неотличим от несуществующего.
  if (!p || (!grant!.start && !grant!.edit && grant!.watch === 'none')) throw missing('Такого процесса нет или он не опубликован');
  needProcess(u, p, 'start');
  if (p.isBlock) throw bad('Это блок для других процессов, отдельно он не запускается');
  const { start } = p.def;
  if (rowId) {
    const row = await loadRow(db, rowId);
    needBase(u, row.baseId, 'view', row);
    if ((start.kind === 'row' || start.kind === 'date') && row.baseId !== start.baseId) throw bad('Этот процесс начинается со строки другой базы');
  } else if (start.kind === 'row' || start.kind === 'date') throw bad('Выберите строку, с которой начинается процесс');
  return p;
}

type OpenTask = Pool & { id: string; request_id: string; step_id: string; status: string; title: string; blocked_at: Date | null };
/** Задача, которую сотрудник сейчас может выполнять. */
export async function openTask(db: Db, u: SessionUser, id: string, lock = false): Promise<OpenTask> {
  // Замок не даёт черновику появиться у задачи, которую в этот миг закрывают.
  const [t] = await db<OpenTask[]>`select * from tasks where id = ${id} ${lock ? db`for share` : db``}`;
  if (!t || (t.assignee_id !== u.id && !inPool(u, t))) throw missing('Такой задачи нет или её выполняет другой сотрудник');
  if (t.status !== 'open') throw conflict('Эта задача уже закрыта');
  return t;
}

export interface Form {
  form: FormField[];
  /** Уже сохранённые значения заявки. */
  before: RowData;
  requestId: string | null;
  values: () => Promise<Values>;
}
export async function taskForm(db: Db, t: OpenTask): Promise<Form> {
  const [r] = await db`select * from requests where id = ${t.request_id}`;
  const def = await loadDef(db, r.process_id, r.version);
  const step = locate(def.steps, t.step_id)?.step;
  return {
    form: formOf(step),
    before: r.data,
    requestId: r.id,
    values: async () => {
      const v = new Values({ db, def, no: r.no, starterId: r.starter_id, teamId: r.team_id, createdAt: r.created_at, rowId: r.row_id, data: r.data, steps: r.steps, me: { id: r.starter_id, teamId: r.team_id }, workdays: await loadWorkdays(db) });
      await v.prepare(step ?? {});
      return v;
    },
  };
}
export const startForm = (db: Db, u: SessionUser, p: Published, rowId: string | null): Form => ({
  form: p.def.form,
  before: {},
  requestId: null,
  values: async () => {
    const v = new Values({ db, def: p.def, no: null, starterId: u.id, teamId: u.teamId, createdAt: new Date(), rowId, data: {}, steps: {}, me: { id: u.id, teamId: u.teamId }, workdays: await loadWorkdays(db) });
    await v.prepare(p.def.form);
    return v;
  },
});

/** Секрет в черновик не попадает: его вводят заново. */
const only = (form: FieldDef[], data: RowData): RowData => Object.fromEntries(form.filter((f) => !isComputed(f) && f.type !== 'secret' && f.id in data).map((f) => [f.id, data[f.id]]));
/** Поля, где значение это чужая запись. Их проверяем сразу, иначе через черновик можно прочитать закрытое название. */
const guarded = (f: FieldDef) => ['link', 'file', 'user', 'team'].includes(f.type) || !!f.pick;

const where = (db: Db, userId: string, p: Place) => db`user_id = ${userId} and task_id is not distinct from ${p.taskId ?? null} and process_id is not distinct from ${p.taskId ? null : (p.processId ?? null)} and row_id is not distinct from ${p.taskId ? null : (p.rowId ?? null)}`;
const target = (p: Place): Place => {
  if (!!p.taskId === !!p.processId) throw bad('Черновик относится либо к задаче, либо к запуску процесса');
  return p;
};
/** Запуск состоялся, черновик больше не нужен. Черновик задачи удаляет сама база, см. 310_drafts.sql. */
export const dropStartDraft = (db: Db, userId: string, processId: string, rowId?: string | null) => db`delete from drafts where ${where(db, userId, { processId, rowId })}`;

// ——— «Не получается» ———

const blockedOf = (t: { blocked_at: Date | null; blocked_note: string | null; blocked_pass: boolean }): Blocked | null =>
  t.blocked_at ? { at: t.blocked_at.toISOString(), note: t.blocked_note ?? '', pass: t.blocked_pass } : null;
/** Метки открытых задач по id задачи. */
export async function blockedTasks(db: Db, ids: string[]): Promise<Map<string, Blocked>> {
  if (!ids.length) return new Map();
  const list = await db`select id, blocked_at, blocked_note, blocked_pass from tasks where id = any(${ids}::uuid[]) and status = 'open' and blocked_at is not null`;
  return new Map(list.map((t) => [t.id as string, blockedOf(t as never)!]));
}
/** Заявки, в которых исполнитель остановился. */
export async function stuckRequests(db: Db, ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const list = await db`select distinct request_id from tasks where request_id = any(${ids}::uuid[]) and status = 'open' and blocked_at is not null`;
  return new Set(list.map((t) => t.request_id as string));
}

/** Снимает метку: исполнитель снова работает. */
async function resume(db: Db, u: SessionUser, taskId: string, requestId: string): Promise<boolean> {
  // Порядок замков как во всём движке: сначала заявка, потом задача.
  const run = await Run.load(db, requestId, u.id);
  const [t] = await db<{ title: string; step_id: string; assignee_id: string }[]>`update tasks set blocked_at = null, blocked_note = null, blocked_pass = false
    where id = ${taskId} and status = 'open' and assignee_id = ${u.id} and blocked_at is not null returning title, step_id, assignee_id`;
  if (!t) return false;
  await run.log('resumed', tr('«{title}»: работа продолжена', { title: t.title }), { stepId: t.step_id });
  run.touch([t.assignee_id]);
  await run.save();
  return true;
}
/** Сотрудник взялся за выданную строку: значит, его задача в этой заявке снова идёт. */
export async function resumeByRow(db: Db, u: SessionUser, issuedId: number): Promise<void> {
  const [t] = await db<{ id: string; request_id: string }[]>`select t.id, t.request_id from issued_rows i join tasks t on t.request_id = i.request_id and t.assignee_id = i.user_id
    where i.id = ${issuedId} and i.user_id = ${u.id} and t.status = 'open' and t.blocked_at is not null limit 1`;
  if (t) await resume(db, u, t.id, t.request_id);
}

/** Руководитель и ответственные за процесс, кроме самого сотрудника. Кого из них звать, решают правила «Присмотра». */
async function helpers(run: Run, userId: string): Promise<string[]> {
  const people = await run.people();
  const [p] = await run.db<{ owners: string[]; own: Partial<WatchRules> | null; common: Partial<WatchSettings> | null }[]>`select array_remove(coalesce(owner_ids, array[created_by]), null) as owners, watch as own, (select value from settings where key = 'watch') as common from processes where id = ${run.processId}`;
  const { to, about, tell } = rulesOf(p.own, settingsOf(p.common).rules);
  if (tell === 'never' || !about.includes('blocked')) return [];
  const list = [to.includes('lead') ? people.chief(run.teamId, [userId]) : null, ...(to.includes('owners') ? p.owners.filter((id) => people.list.get(id)?.active) : [])];
  return [...new Set(list.filter((id): id is string => !!id && id !== userId))];
}

// ——— «Продолжить» ———

async function unfinished(db: Db, u: SessionUser): Promise<DraftCard[]> {
  const out: DraftCard[] = [];
  const progress = (form: FormField[], data: RowData, last: string | null) => {
    const list = form.filter((f) => !isComputed(f));
    return { filled: list.filter((f) => !isEmpty(data[f.id])).length, total: list.length, last: last === 'comment' ? tr('Комментарий') : (list.find((f) => f.id === last)?.name ?? null) };
  };
  const tasks = await db`
    select t.*, r.no, r.title as request_title, r.data as request_data, r.process_id, r.version, d.data, d.comment, d.last_field, d.updated_at, d.dismissed_at, i.done, i.total, i.at as rows_at
    from tasks t join requests r on r.id = t.request_id
      left join drafts d on d.task_id = t.id and d.user_id = ${u.id}
      left join lateral (select count(*) filter (where status = 'done') as done, count(*) filter (where status <> 'returned') as total, max(closed_at) filter (where status = 'done') as at
        from issued_rows where request_id = r.id and user_id = ${u.id}) i on true
    where t.status = 'open' and r.status in ('active', 'error') and (t.assignee_id = ${u.id} or (d.id is not null and t.assignee_id is null))
      and (d.data <> '{}' or d.comment <> '' or i.at > greatest(t.created_at, d.dismissed_at))
    order by t.created_at desc limit 100`;
  for (const t of tasks) {
    if (t.assignee_id !== u.id && !inPool(u, t as unknown as Pool)) continue;
    const def = await loadDef(db, t.process_id, t.version);
    const step = locate(def.steps, t.step_id)?.step;
    const form = formOf(step);
    const moments = [t.data && (t.comment || Object.keys(t.data).length) ? t.updated_at : null, t.rows_at].filter((x): x is Date => !!x);
    out.push({
      kind: 'task', taskId: t.id, processId: t.process_id, rowId: null, title: t.title, about: tr('№ {no}. {request_title}', { no: t.no, request_title: t.request_title }),
      at: new Date(Math.max(...moments.map((x) => x.getTime()))).toISOString(), ...progress(form, { ...t.request_data, ...t.data }, t.last_field), rowsDone: t.done, rowsTotal: t.total, blocked: blockedOf(t as never),
    });
  }
  for (const d of await db`select * from drafts where user_id = ${u.id} and process_id is not null order by updated_at desc limit 100`) {
    // Процесс закрыли, строку удалили или право забрали: продолжить уже нельзя.
    const p = await openStart(db, u, d.process_id, d.row_id).catch(() => null);
    if (!p) continue;
    const row = d.row_id ? await loadRow(db, d.row_id) : null;
    out.push({
      kind: 'start', taskId: null, processId: p.id, rowId: d.row_id, title: p.name, about: row ? rowTitle(await loadBase(db, row.baseId), row) : '',
      at: d.updated_at.toISOString(), ...progress(p.def.form, d.data, d.last_field), rowsDone: 0, rowsTotal: 0, blocked: null,
    });
  }
  return out.sort((a, b) => b.at.localeCompare(a.at));
}

const body = place.extend({ data: z.record(z.string(), z.json()).default({}), comment: z.string().max(5000).default(''), teamId: uuid.nullish(), last: z.string().max(100).nullish() });

export default async function drafts(app: FastifyInstance) {
  const sql: Sql = app.sql;

  app.get('/drafts', async (req) => unfinished(sql, me(req)));

  /** open: администратор разрешил тем, кто следит за заявкой, читать черновики. Автор обязан об этом знать. */
  app.get('/drafts/one', async (req): Promise<{ draft: SavedDraft | null; open: boolean }> => {
    const u = me(req);
    const at = target(read(place, req.query));
    const form = at.taskId ? (await taskForm(sql, await openTask(sql, u, at.taskId))).form : (await openStart(sql, u, at.processId!, at.rowId)).def.form;
    const [d] = await sql`select * from drafts where ${where(sql, u.id, at)} and (data <> '{}' or comment <> '')`;
    const open = !!at.taskId && (await sql`select 1 from settings where key = 'watch' and value ->> 'drafts' = 'text'`).length > 0;
    if (!d) return { draft: null, open };
    const data = only(form, d.data);
    return { open, draft: { data, comment: d.comment, teamId: d.team_id, last: d.last_field, at: d.updated_at.toISOString(), labels: await loadLabels(sql, form, [data]) } };
  });

  /** Сохраняет набранное как есть. Обязательные поля и формат проверит отправка, права на чужие записи проверяем сразу. */
  app.put('/drafts', async (req) => {
    const u = me(req);
    const b = read(body, req.body);
    const at = target(b);
    return atomic(sql, async (tx) => {
      const seen = at.taskId ? await openTask(tx, u, at.taskId) : null;
      const [old] = await tx`select data, comment from drafts where ${where(tx, u.id, at)}`;
      const f = seen ? await taskForm(tx, seen) : startForm(tx, u, await openStart(tx, u, at.processId!, at.rowId), at.rowId ?? null);
      const data = only(f.form, b.data);
      const changed = JSON.stringify([data, b.comment]) !== JSON.stringify([old ? only(f.form, old.data) : {}, old?.comment ?? '']);
      // Набирает дальше, значит, помощь больше не нужна.
      const resumed = !!seen?.blocked_at && seen.assignee_id === u.id && changed && (await resume(tx, u, seen.id, seen.request_id));
      if (seen) await openTask(tx, u, seen.id, true);
      const checked = f.form.filter((x) => guarded(x) && x.id in data);
      if (checked.length) await readForm(tx, await f.values(), checked, only(checked, data), f.before, { user: u }, false, f.requestId, true);
      const last = b.last && (b.last === 'comment' || f.form.some((x) => x.id === b.last)) ? b.last : null;
      const [saved] = await tx<{ updated_at: Date }[]>`
        insert into drafts (user_id, task_id, process_id, row_id, data, comment, team_id, last_field)
        values (${u.id}, ${at.taskId ?? null}, ${seen ? null : at.processId!}, ${seen ? null : (at.rowId ?? null)}, ${tx.json(data as never)}, ${b.comment}, ${b.teamId ?? null}, ${last})
        on conflict (user_id, task_id, process_id, row_id) do update set data = excluded.data, comment = excluded.comment, team_id = excluded.team_id, last_field = excluded.last_field, updated_at = now()
        returning updated_at`;
      return { at: saved.updated_at.toISOString(), resumed };
    });
  });

  /** Убирает из «Продолжить». Задача при этом остаётся в списке задач. */
  app.delete('/drafts', async (req) => {
    const u = me(req);
    const at = target(read(place, req.query));
    await atomic(sql, async (tx) => {
      if (!at.taskId) return void (await tx`delete from drafts where ${where(tx, u.id, at)}`);
      await openTask(tx, u, at.taskId, true);
      await tx`insert into drafts (user_id, task_id, dismissed_at) values (${u.id}, ${at.taskId}, now())
        on conflict (user_id, task_id, process_id, row_id) do update set data = '{}', comment = '', last_field = null, dismissed_at = now()`;
    });
    return { ok: true };
  });

  app.post('/tasks/:id/stuck', async (req) => {
    const u = me(req);
    const { id } = read(z.object({ id: uuid }), req.params);
    const b = read(z.object({ note: z.string().trim().min(1, 'Напишите, что мешает').max(2000), pass: z.boolean().default(false) }), req.body);
    const seen = await openTask(sql, u, id);
    if (seen.assignee_id !== u.id) throw forbidden('Сначала возьмите эту задачу');
    const told = await atomic(sql, async (tx) => {
      const run = await Run.load(tx, seen.request_id, u.id);
      const [t] = await tx<{ title: string; step_id: string }[]>`update tasks set blocked_at = now(), blocked_note = ${b.note}, blocked_pass = ${b.pass}
        where id = ${id} and status = 'open' and assignee_id = ${u.id} and blocked_at is null returning title, step_id`;
      if (!t || !run.open) throw conflict('Вы уже сообщили об этом или задачу закрыли');
      await run.log('stuck', b.pass ? tr('«{title}»: не получается, просьба передать задачу другому', { title: t.title }) : tr('«{title}»: не получается', { title: t.title }), { stepId: t.step_id, comment: b.note });
      const list = await helpers(run, u.id);
      await run.tell(list, b.pass ? tr('{name}: не получается «{title}», просит передать задачу другому. {note}. {request}', { name: u.name, title: t.title, note: b.note, request: run.called }) : tr('{name}: не получается «{title}». {note}. {request}', { name: u.name, title: t.title, note: b.note, request: run.called }), undefined, 'stuck');
      run.touch([u.id]);
      await run.save();
      return list.length;
    });
    return { ok: true, told };
  });
  app.post('/tasks/:id/resume', async (req) => {
    const u = me(req);
    const t = await openTask(sql, u, read(z.object({ id: uuid }), req.params).id);
    await atomic(sql, (tx) => resume(tx, u, t.id, t.request_id));
    return { ok: true };
  });
}
