// Что видит человек: задачи, заявки, контроль. Каждая выборка ограничена правами.
import { coverData, coverValue, isCovered, isEmpty, type FieldDef, type RowData } from '@crm/shared/fields';
import { ruled, viewOf } from '@crm/shared/sight';
import { processGrant, baseGrant, can, inScope, isAdmin, upOf, reachOf, leads, owns } from '@crm/shared/rights';
import { live, type Phrase, told, tr } from '@crm/shared/i18n';
import type { ProcessDef } from '@crm/shared/process';
import type { Live, LoopView, RequestDetail, TaskCard, TaskDetail } from '@crm/shared/runtime';
import { allSteps, formOf, locate } from '@crm/shared/tree';
import { WATCH_SETTINGS, type Act } from '@crm/shared/watch';
import { config } from '../../config.ts';
import type { SessionUser } from '../../core/access.ts';
import { forbidden, missing } from '../../core/errors.ts';
import { loadBase, loadLabels, loadRow, rowTitle } from '../../core/rows.ts';
import type { Db, Fragment } from '../../db.ts';
import { openBase, openRow, rowsWhere, titleOf, visibleFields } from '../bases/common.ts';
import { withoutCode } from '../calculators/store.ts';
import type { Hidden } from '../guard/views.ts';
import { onShift } from '../shifts/duty.ts';
import { answerUrls } from './answer.ts';
import { calculatorInput, stepCalculator } from './code/step.ts';
import { loadDef } from './defs.ts';
import { passesOf, type PassView } from './each.ts';
import { issuedData, issuedFields } from './issue.ts';
import type { State, Token } from './run.ts';
import { notYours, seenData, sightOf, type Case } from './sight.ts';
import { stepName } from './steps.ts';
import { veiled } from '@crm/shared/choose';
import { formValues, inPool, settleForm, type TaskRow } from './tasks.ts';
import { loadWorkdays, momentText } from './time.ts';
import { Values } from './values.ts';

const f = (x: unknown) => x as Fragment;

/** За какими процессами сотрудник следит и в какой области. */
async function watched(db: Db, user: SessionUser): Promise<{ all: string[]; team: string[] }> {
  const out = { all: [] as string[], team: [] as string[] };
  for (const p of await db<{ id: string; kind_id: string }[]>`select id, kind_id from processes`) {
    const { watch } = processGrant(user.access, p.id, p.kind_id);
    if (watch === 'all') out.all.push(p.id);
    if (watch === 'team') out.team.push(p.id);
  }
  return out;
}
const myTask = (db: Db, user: SessionUser) =>
  f(db`(t.assignee_id = ${user.id} or (t.assignee_id is null and t.external is null and t.role_id = any(${user.roleIds}::uuid[]) and (t.team_id is null or t.team_id = any(${upOf(user.access)}::uuid[]))))`);
const doerSql = (db: Db, user: SessionUser) => f(db`(t.done_by = ${user.id} or (t.status <> 'cancelled' and t.assignee_id = ${user.id}) or (t.status = 'open' and ${myTask(db, user)}))`);
const worksIn = (db: Db, user: SessionUser) =>
  f(db`(r.starter_id = ${user.id}
    or exists (select 1 from tasks t where t.request_id = r.id and ${doerSql(db, user)})
    or exists (select 1 from issued_rows i where i.request_id = r.id and i.user_id = ${user.id})
    or r.team_id = any(${user.access.ledIds ?? []}::uuid[]))`);
/** То же условие для списка: заявки человека собираются по его связям, а чужие не перебираются, сколько бы их ни накопилось. watches: и те, что открыты его роли. */
const allOf = (db: Db, user: SessionUser, watches: boolean) =>
  f(db`r.id in (select x.id from requests x where x.starter_id = ${user.id} union all select t.request_id from tasks t where ${doerSql(db, user)} union all select i.request_id from issued_rows i where i.user_id = ${user.id}
    union all select x.id from requests x where x.team_id = any(${user.access.ledIds ?? []}::uuid[]) ${watches ? db`union all select w.request_id from request_watchers w where w.role_id = any(${user.roleIds}::uuid[])` : db``})`);
/** Заявку видит автор, исполнители, руководитель команды и наблюдатели. Условие лежит в объекте: сам по себе await выполнил бы его как запрос. */
export async function seesSql(db: Db, user: SessionUser): Promise<{ where: Fragment }> {
  if (isAdmin(user.access)) return { where: f(db`true`) };
  const w = await watched(db, user);
  return { where: f(db`(${worksIn(db, user)} or r.watch_roles && ${user.roleIds}::uuid[] or r.process_id = any(${w.all}::uuid[]) or (r.team_id = any(${reachOf(user.access)}::uuid[]) and r.process_id = any(${w.team}::uuid[]))) ${openTo(db, user)}`) };
}
/** По ключу видны заявки только разрешённых ему процессов, даже если у сотрудника есть задачи в других. */
const openTo = (db: Db, user: SessionUser) => (user.onlyProcesses ? f(db`and r.process_id = any(${user.onlyProcesses}::uuid[])`) : f(db``));

/** Как сотрудник связан с заявкой. null: она ему не открыта. works: он автор, исполнитель или руководитель, а не только наблюдатель. */
export async function requestSight(db: Db, user: SessionUser, id: string): Promise<{ no: number; title: string; works: boolean } | null> {
  const [r] = await db`select r.no, r.title, r.process_id, r.team_id, p.kind_id, x.lead_id, ${worksIn(db, user)} as works from requests r join processes p on p.id = r.process_id left join teams x on x.id = r.team_id
    where r.id = ${id} and ${(await seesSql(db, user)).where}`;
  return r ? { no: r.no, title: r.title, works: r.works || managesRequest(user, { processId: r.process_id, kindId: r.kind_id, leadId: r.lead_id, teamId: r.team_id }) } : null;
}

/** Чья это заявка для человека со стороны: по ней решают, что ему можно. */
export interface Place {
  processId: string;
  kindId: string;
  leadId: string | null;
  teamId?: string | null;
}
const leadsIt = (user: SessionUser, r: Place) => r.leadId === user.id || leads(user.access, r.teamId);
/** Кто распоряжается заявкой: руководитель её команды, ответственный за процесс, его редактор, администратор. */
export const managesRequest = (user: SessionUser, r: Place): boolean => leadsIt(user, r) || owns(user.access, r.processId) || processGrant(user.access, r.processId, r.kindId).edit;
/** Что можно с чужой заявкой. Тот, кто правит процесс, может всё; остальным это выбирает администратор в настройках «Присмотра». Подходит под несколько ролей сразу: действует самое широкое. */
export function mayAct(user: SessionUser, act: Act, r: Place): boolean {
  const { edit, watch } = processGrant(user.access, r.processId, r.kindId);
  if (edit) return true;
  const acts = user.access.acts ?? WATCH_SETTINGS.acts;
  const own = owns(user.access, r.processId);
  // Ответственному заявки открыты самой ответственностью, наблюдателем по роли он от этого не становится.
  const watches = !own && (watch === 'all' || (watch === 'team' && !!r.teamId && reachOf(user.access).includes(r.teamId)));
  return (acts.lead.includes(act) && leadsIt(user, r)) || (acts.own.includes(act) && own) || (acts.watch.includes(act) && watches);
}

// ——— Задачи ———

const isLate = (due: Date | null) => !!due && due.getTime() < Date.now();
const card = (t: any): TaskCard => ({
  id: t.id, kind: t.kind, title: t.title, requestId: t.request_id, requestNo: t.request_no, requestTitle: t.request_title, processId: t.process_id, processName: t.process_name, kindId: t.kind_id,
  teamId: t.request_team, assigneeId: t.assignee_id, createdAt: t.created_at.toISOString(), dueAt: t.due_at?.toISOString() ?? null, late: t.status === 'open' && isLate(t.due_at),
});
const cardSql = (db: Db) => f(db`select t.*, r.no as request_no, r.title as request_title, r.process_id, r.team_id as request_team, r.status as request_status, p.name as process_name, p.kind_id
  from tasks t join requests r on r.id = t.request_id join processes p on p.id = r.process_id`);

export async function listTasks(db: Db, user: SessionUser, tab?: string): Promise<TaskCard[]> {
  const kind = tab === 'approvals' ? db`and t.kind = 'approval'` : tab === 'tasks' ? db`and t.kind = 'task'` : db``;
  const list = await db`${cardSql(db)} where t.status = 'open' and r.status in ('active', 'error') and ${myTask(db, user)} ${openTo(db, user)} ${kind} order by t.due_at nulls last, t.created_at limit 500`;
  // Свободные задачи «только кто сейчас на смене» остальным не показываем: взять их они не могут.
  const waits = (t: (typeof list)[number]) => t.shift && !t.assignee_id;
  const off = list.some(waits) && !(await onShift(db)).on.has(user.id);
  return (off ? list.filter((t) => !waits(t)) : [...list]).map(card);
}

/** Поля без личных, если их видеть нельзя. Поля заявки сюда не годятся: у них есть ещё правило «Кто что видит», его знает sightOf. */
export const openFields = (user: SessionUser, fields: FieldDef[]) => {
  if (can(user.access, 'personal')) return fields;
  const closed = new Set(fields.filter((x) => x.personal).map((x) => x.id));
  // Сумма без своей валюты выглядела бы как сумма в основной.
  return fields.filter((x) => !x.personal && !(x.currencyField && closed.has(x.currencyField)));
};

export async function getTask(db: Db, user: SessionUser, id: string): Promise<TaskDetail> {
  const [t] = await db`${cardSql(db)} where t.id = ${id} and ${(await seesSql(db, user)).where}`;
  if (!t) throw missing('Такой задачи нет или она вам недоступна');
  const [r] = await db`select * from requests where id = ${t.request_id}`;
  const def = await loadDef(db, r.process_id, r.version);
  const step = locate(def.steps, t.step_id)?.step;
  const form = formOf(step);
  const values = new Values({
    db, def, no: r.no, starterId: r.starter_id, teamId: r.team_id, createdAt: r.created_at, rowId: r.row_id, data: r.data, steps: r.steps, me: { id: r.starter_id, teamId: r.team_id }, workdays: await loadWorkdays(db),
    urls: (ids) => answerUrls(db, r.id, r.state as State, ids, false),
  });
  await values.prepare(step ?? {});
  const doer = t.assignee_id === user.id || t.done_by === user.id;
  const works = doer || inPool(user, t as unknown as TaskRow);
  const sight = await sightOf(db, user, r as never, { def, ...(works && !doer ? { step: t.step_id } : {}) });
  const settled = t.status === 'open' ? settleForm(values, form) : veiled(form);
  const mine = new Set(form.map((x) => x.id));
  // Свою форму исполнитель заполняет, поэтому её поля он видит всегда, а вписанное раньше другими только по правилу поля.
  const visibleForm = sight.fields(settled, works ? { own: mine } : {});
  // Ответ ИИ, который ждёт проверки, в саму заявку ещё не записан.
  const answer = step?.kind === 'ai' && t.status === 'open' ? r.steps[step.id] : undefined;
  const filled = await seenData(db, user.id, visibleForm, t.status === 'open' ? await formValues(values, settled, { ...r.data, ...answer?.draft }) : ((t.result ?? {}) as RowData), r.id);
  // «Только выбранное» сужает саму карточку, кем бы ещё человек заявке ни приходился.
  const view = doer || works ? viewOf(step) : undefined;
  const shows = (ref: string) => !view || view.includes(ref);
  const fields = sight.fields(ruled(def).fields);
  const around = fields.filter((x) => !mine.has(x.id) && !isEmpty(r.data[x.id]) && shows(`data.${x.id}`));
  const near = await seenData(db, user.id, around, r.data, r.id);
  const context = around.map((field) => ({ field, value: near[field.id] ?? coverValue(field, r.data[field.id])! }));

  let row: TaskDetail['row'] = null;
  const source = r.row_id ? await loadRow(db, r.row_id).catch(() => null) : null;
  const shown: [FieldDef[], RowData][] = [[visibleForm, filled], [around, near]];
  if (source) {
    const base = await loadBase(db, source.baseId).catch(() => null);
    if (base) {
      const grant = baseGrant(user.access, base.id);
      const [given] = await db<{ process_id: string; step_id: string; process_version: number }[]>`select i.process_id, i.step_id, q.version as process_version from issued_rows i join requests q on q.id = i.request_id where i.row_id = ${source.id} and i.user_id = ${user.id} and i.status = 'active' limit 1`;
      const all = given ? await issuedFields(db, user, base.fields, given) : inScope(user.access, grant.view, source.ownerId, source.teamId) ? visibleFields(user, base.fields, grant) : [];
      const list = all.filter((x) => shows(`row.${x.id}`));
      const data = coverData(list, Object.fromEntries(list.filter((x) => x.id in source.data).map((x) => [x.id, source.data[x.id]])));
      row = { id: source.id, baseId: base.id, title: rowTitle(base, source), open: inScope(user.access, grant.view, source.ownerId, source.teamId), fields: veiled(list), data };
      shown.push([list, data]);
    }
  }

  const issued: TaskDetail['issued'] = [];
  const lacking: string[] = [];
  if (works && t.assignee_id === user.id) {
    // Получатель видит выданную строку целиком, даже если сама база ему закрыта. Возвращённую уже не видит.
    const list = await db`select i.*, x.no, x.data from issued_rows i join rows x on x.id = i.row_id where i.request_id = ${r.id} and i.user_id = ${user.id} order by i.id`;
    for (const group of Map.groupBy([...list], (i) => `${i.base_id}:${i.step_id}`).values()) {
      const base = await loadBase(db, group[0].base_id).catch(() => null);
      if (!base) continue;
      const from = locate(def.steps, group[0].step_id)?.step;
      const editable = from?.kind === 'issue' ? from.editable : [];
      const open = (await issuedFields(db, user, base.fields, { process_id: r.process_id, step_id: group[0].step_id, process_version: r.version })).filter((x) => editable.includes(x.id) || shows(`step.${group[0].step_id}.${x.id}`));
      const rows: TaskDetail['issued'][number]['rows'] = [];
      for (const i of group) rows.push({ id: String(i.id), rowId: i.row_id, no: i.no, data: i.status === 'returned' ? {} : await issuedData(db, user, open, i as never), status: i.status, returnAt: i.return_at?.toISOString() ?? null });
      issued.push({ baseId: base.id, fields: veiled(open), editable, rows });
      for (const x of rows) shown.push([open, x.data]);
    }
    // Строк дали меньше, чем просил шаг: без этих слов человек искал бы их на экране. Добавили потом руками, значит уже не мало.
    if (t.status === 'open') for (const [id, s] of Object.entries(r.steps as Record<string, { userId?: string; count?: number; lack?: string | Phrase } | null>)) {
      if (s?.lack && s.userId === user.id && list.filter((i) => i.step_id === id).length <= (s.count ?? 0)) lacking.push(told(s.lack));
    }
  }

  let calculator: TaskDetail['calculator'];
  if (step?.kind === 'calculator' && works && t.status === 'open') {
    const own = await stepCalculator(db, step);
    calculator = {
      id: step.calculatorId!, version: step.version!, def: withoutCode(own),
      fields: Object.fromEntries(step.inputs.flatMap((x) => ('field' in x ? [[x.key, x.field.id]] : []))), fixed: await calculatorInput(values, step, own, r.data, 'fixed', (x) => sight.full(x)),
    };
  }

  const labels: Record<string, string> = {};
  for (const [list, data] of shown) Object.assign(labels, await loadLabels(db, list, [data]));
  return {
    ...card(t), status: t.status, action: step && 'action' in step ? await values.fill(step.action, undefined, (x) => sight.field(x)) : t.title,
    form: visibleForm, values: filled, context, row, issued, ...(lacking.length ? { lacking } : {}), labels, ...(calculator ? { calculator } : {}), ...(answer ? { ai: { why: sight.clean(String(answer.why ?? ''), { ...r.data, ...answer.draft }), drafted: !!answer.draft } } : {}), returnedWith: t.returned_with && sight.clean(t.returned_with, r.data),
    reveals: sight.plain ? works || r.starter_id === user.id || isAdmin(user.access) : [...fields, ...visibleForm].some((x) => isCovered(x) && !x.locked),
  };
}

// ——— Заявки ———

export interface RequestFilter {
  processId?: string;
  status?: string;
  teamId?: string;
  rowId?: string;
  mine?: boolean;
  search?: string;
  limit: number;
  offset: number;
}
/** Что из заявок видно в списке. Ответ тот же, что у seesSql, но считается от человека, а не от заявки. */
export async function listedSql(db: Db, user: SessionUser): Promise<{ where: Fragment }> {
  if (isAdmin(user.access)) return { where: f(db`true`) };
  const w = await watched(db, user);
  const team = w.team.length && reachOf(user.access).length;
  const wide = [...(w.all.length ? [db`r.process_id = any(${w.all}::uuid[])`] : []), ...(team ? [db`(r.team_id = any(${reachOf(user.access)}::uuid[]) and r.process_id = any(${w.team}::uuid[]))`] : [])];
  return { where: f(db`(${wide.length ? wide.map((x) => db`${x} or `) : db``}${allOf(db, user, true)}) ${openTo(db, user)}`) };
}

/**
 * Заявки, в которых названа строка: её выбрали в поле, создал или нашёл шаг. Поле бывает закрыто от человека, и тогда ему закрыта
 * и сама связь: по карточке клиента не узнать того, что спрятано в заявке.
 */
async function naming(db: Db, user: SessionUser, rowId: string): Promise<string[]> {
  const list = await db<(Case & { data: RowData })[]>`select r.id, r.process_id, r.version, r.starter_id, r.team_id, r.finished_at, r.data from request_rows l join requests r on r.id = l.request_id
    where l.row_id = ${rowId} and ${(await listedSql(db, user)).where} order by l.request_id desc limit 500`;
  const out: string[] = [];
  const defs = new Map<string, ProcessDef>();
  for (const r of list) {
    const key = `${r.process_id}:${r.version}`;
    const def = defs.get(key) ?? (await loadDef(db, r.process_id, r.version));
    defs.set(key, def);
    const { fields, any } = ruled(def);
    const own = fields.filter((x) => [r.data[x.id]].flat().includes(rowId));
    // Чаще всего правил нет: связь видна всем, кому видна заявка, и смотреть глубже незачем.
    if (!any && (!own.length || own.some((x) => !isCovered(x)))) { out.push(r.id); continue; }
    const sight = await sightOf(db, user, r, { def });
    // Строку назвал не человек в поле, а шаг. По какому значению он её нашёл, отсюда не видно, поэтому открытой должна быть вся заявка.
    if (own.length ? own.some((x) => sight.full(x)) : fields.every((x) => sight.full(x))) out.push(r.id);
  }
  return out;
}

/** Почему заявка стоит, на языке того, кто читает. Причина без сохранённой фразы осталась от прежней версии. */
function reasonOf(r: { error?: string | null; state?: unknown }): string | null {
  const { why } = (r.state as State).tokens.find((t) => t.wait === 'error') ?? {};
  return r.error ? (why ? told(why) : tr(r.error)) : null;
}

export async function listRequests(db: Db, user: SessionUser, q: RequestFilter) {
  const named = q.rowId && (isAdmin(user.access) ? db`select request_id from request_rows where row_id = ${q.rowId}` : db`select unnest(${await naming(db, user, q.rowId)}::uuid[])`);
  const where = f(db`${(await listedSql(db, user)).where}
    ${q.processId ? db`and r.process_id = ${q.processId}` : db``}
    ${q.status === 'open' ? db`and r.status in ('active', 'error')` : q.status ? db`and r.status = ${q.status}` : db``}
    ${q.teamId ? db`and r.team_id = ${q.teamId}` : db``}
    ${q.rowId && named ? db`and r.id in (select id from requests where row_id = ${q.rowId} union select request_id from issued_rows where row_id = ${q.rowId} union ${named})` : db``}
    ${q.mine ? db`and ${allOf(db, user, false)}` : db``}
    ${q.search?.trim() ? db`and (r.no::text = ${q.search.trim()} or r.title ilike ${`%${q.search.trim().replace(/[\\%_]/g, '\\$&')}%`})` : db``}`);
  // Сначала номера: их даёт указатель. Сами заявки с ответами и состоянием шагов в десятки раз тяжелее, их читаем только для одной страницы.
  // Заявки сотрудника собираются по его связям, и число берётся из того же прохода. Администратору открыто всё: страница находится сразу, считать отдельно быстрее.
  const once = !isAdmin(user.access);
  const page = await db<{ id: string; total?: number }[]>`select r.id ${once ? db`, count(*) over () as total` : db``} from requests r where ${where} order by r.created_at desc, r.id limit ${q.limit} offset ${q.offset}`;
  const total = page[0]?.total ?? (await db<{ total: number }[]>`select count(*) as total from requests r where ${where}`)[0].total;
  const list = page.length ? await db`select r.*, p.name as process_name, p.kind_id from requests r join processes p on p.id = r.process_id where r.id = any(${page.map((r) => r.id)}::uuid[]) order by r.created_at desc, r.id` : [];
  const items = [];
  // У открытой задачи название уже со значениями заявки, как его видит исполнитель.
  const tasks = list.length ? await db<{ request_id: string; step_id: string; visit: number; title: string }[]>`select request_id, step_id, visit, title from tasks where request_id = any(${list.map((r) => r.id)}::uuid[]) and status = 'open'` : [];
  for (const r of list) {
    const def = ['active', 'error'].includes(r.status) ? await loadDef(db, r.process_id, r.version) : null;
    const now = def ? (r.state as State).tokens.flatMap((t) => {
      const step = locate(def.steps, t.step)?.step;
      return tasks.find((x) => x.request_id === r.id && x.step_id === t.step && x.visit === t.visit)?.title ?? (step ? stepName(step) : []);
    }) : [];
    items.push({
      id: r.id, no: r.no, title: r.title, status: r.status, result: r.result && told(r.result_phrase ?? r.result), error: reasonOf(r), processId: r.process_id, processName: r.process_name, kindId: r.kind_id, starterId: r.starter_id,
      teamId: r.team_id, rowId: r.row_id, createdAt: r.created_at.toISOString(), finishedAt: r.finished_at?.toISOString() ?? null, now: [...new Set(now)].join(', '),
    });
  }
  return { total, items };
}

const WAITING: Record<NonNullable<Token['wait']>, string> = live({
  task: '', time: 'Ожидание', change: 'Ждёт изменения строки', rows: 'Ждёт строк', shift: 'Ждёт смены', http: 'Ждёт ответа сервиса', tool: 'Ждёт ответа сервиса', ai: 'Отвечает ИИ', code: 'Выполняется код', reply: 'Ждёт ответа клиента', child: 'Ждёт другую заявку', answer: 'Ждёт, когда сервис пришлёт ответ',
  each: 'Обрабатывает строки', sent: 'Отправляет сообщение', module: 'Выполняет модуль', paper: 'Готовит документ', consent: 'Ждёт согласия клиента', error: 'Остановлен ошибкой',
});
const tasksAt = (list: any[], t: Token) => list.filter((x) => x.step_id === t.step && x.visit === t.visit);

/** Что не вышло со строками. Название строки видит только тот, кому открыта сама строка. */
async function loopErrors(db: Db, user: SessionUser, p: PassView): Promise<LoopView['errors']> {
  if (!p.failed) return [];
  const sight = await openBase(db, user, p.baseId, 'view').catch(() => null);
  const list = await db`select e.row_id, e.error, r.no, r.data, ${sight ? rowsWhere(db, user, sight, {}) : db`false`} as seen from each_rows e left join rows r on r.id = e.row_id where e.pass_id = ${p.id} and e.status = 'failed' order by e.n limit 50`;
  return list.map((x) => ({
    rowId: x.seen ? x.row_id : null, error: x.error ?? '', title: x.seen && sight ? titleOf(sight, { no: x.no, data: x.data }) : x.no ? tr('Строка № {no}', { no: String(x.no) }) : tr('Удалённая строка'),
  }));
}

/** Строка, которой ждёт заявка. null: этому человеку она не видна. */
const seenRow = async (db: Db, user: SessionUser, id: string): Promise<{ id: string; baseId: string; title: string } | null> => {
  const x = await openRow(db, user, id, 'view').catch(() => null);
  return x && { id, baseId: x.row.baseId, title: titleOf(x, x.row) };
};

export async function getRequest(db: Db, user: SessionUser, id: string): Promise<RequestDetail> {
  const [r] = await db`select r.*, p.name as process_name, p.kind_id, p.created_by as author_id, x.lead_id, ${worksIn(db, user)} as works from requests r join processes p on p.id = r.process_id left join teams x on x.id = r.team_id
    where r.id = ${id} and ${(await seesSql(db, user)).where}`;
  if (!r) throw missing('Такой заявки нет или она вам недоступна');
  const def = await loadDef(db, r.process_id, r.version);
  const { timezone } = await loadWorkdays(db);
  const open = r.status === 'active' || r.status === 'error';
  const place: Place = { processId: r.process_id, kindId: r.kind_id, leadId: r.lead_id, teamId: r.team_id };
  const manages = managesRequest(user, place);
  const sight = await sightOf(db, user, r as never, { def });
  const fields = sight.fields(ruled(def).fields.filter((x) => !isEmpty(r.data[x.id])));
  const data = await seenData(db, user.id, fields, r.data, r.id);
  const clean = <T extends string | null>(text: T): T => (text && sight.clean(text, r.data)) as T;

  const tasks = await db`select t.*, u.name as person from tasks t left join users u on u.id = t.assignee_id where t.request_id = ${id} and t.status = 'open' order by t.created_at`;
  const timers = await db`select step_id, visit, kind, payload ->> 'rowId' as row_id, case when isfinite(fire_at) then fire_at end as fire_at from timers where request_id = ${id} and done_at is null`;
  const passes = await passesOf(db, [id]);
  const now: RequestDetail['now'] = [];
  for (const t of open ? (r.state as State).tokens : []) {
    const step = locate(def.steps, t.step)?.step;
    const name = step ? stepName(step) : tr('Неизвестный шаг');
    const list = tasksAt([...tasks], t);
    if (!list.length) {
      const own = timers.filter((x) => x.step_id === t.step && x.visit === t.visit);
      const timer = own.find((x) => x.kind === 'time' || x.kind === 'answer' || x.kind === 'consent' || (x.kind === 'change' && x.fire_at));
      const rows = t.wait === 'change' ? own.flatMap((x) => (x.row_id ? [x.row_id as string] : [])) : [];
      const pass = t.wait === 'each' ? passes.find((p) => p.stepId === t.step && p.visit === t.visit) : undefined;
      const text = pass ? tr('{step}. Обработано {done} из {total}', { step: name, done: pass.done + pass.failed + pass.skipped, total: pass.total }) : timer?.fire_at && t.wait === 'consent' ? tr('{step}. Ждёт согласия клиента до {time}', { step: name, time: momentText(timer.fire_at, timezone) }) : timer?.fire_at && t.wait === 'change' ? tr('{step}. Ждёт изменения строки до {time}', { step: name, time: momentText(timer.fire_at, timezone) }) : timer?.fire_at ? tr('{name}. До {fire_at}', { name, fire_at: momentText(timer.fire_at, timezone) }) : t.wait && WAITING[t.wait] && WAITING[t.wait] !== name ? `${name}. ${WAITING[t.wait]}` : name;
      now.push({ stepId: t.step, text, person: null, taskId: null, dueAt: null, late: false, link: null, ...(rows.length === 1 ? { row: await seenRow(db, user, rows[0]) } : {}) });
    }
    for (const x of list) {
      now.push({
        stepId: t.step, text: x.shift === 'wait' ? tr('{title}. Ждёт смены', { title: x.title }) : x.title, person: x.external ?? x.person ?? null, taskId: x.id, dueAt: x.due_at?.toISOString() ?? null, late: isLate(x.due_at),
        // Ссылка даёт право ответить за внешнего участника, поэтому наблюдателям её не показываем.
        link: x.token && (r.works || manages) ? `${config.publicUrl}/x/${x.token}` : null,
      });
    }
  }

  const source = r.row_id ? await loadRow(db, r.row_id).catch(() => null) : null;
  const base = source ? await loadBase(db, source.baseId).catch(() => null) : null;
  const sees = (await seesSql(db, user)).where;
  const [parent] = r.parent_id ? await db`select r.id, r.no, r.title from requests r where r.id = ${r.parent_id} and ${sees}` : [];
  const children = await db`select r.id, r.no, r.title, r.status from requests r where r.parent_id = ${id} and ${sees} order by r.status in ('active', 'error') desc, r.created_at limit 200`;
  const loops: LoopView[] = [];
  for (const p of passes) {
    const step = locate(def.steps, p.stepId)?.step;
    const [b] = await db<{ name: string }[]>`select name from bases where id = ${p.baseId}`;
    loops.push({
      id: p.id, stepId: p.stepId, name: step ? stepName(step) : '', baseId: p.baseId, base: b?.name ?? '', total: p.total, done: p.done, failed: p.failed, skipped: p.skipped, running: open && p.running, stopped: p.stopped, errors: await loopErrors(db, user, p),
    });
  }
  const cancel = open && (mayAct(user, 'cancel', place) || r.starter_id === user.id);
  // Вывод кода видит тот, кто может менять процесс. Если в код приходили личные данные, нужно право и на них.
  const mayDebug = processGrant(user.access, r.process_id, r.kind_id).edit || (r.author_id === user.id && can(user.access, 'processes'));
  const output = (l: { output: string[] | null; personal: boolean | null }) => (mayDebug && l.output && (!l.personal || can(user.access, 'personal')) ? { output: l.output } : {});
  const log = await db`select l.at, l.user_id, l.kind, l.text, l.phrase, l.data ->> 'comment' as comment, l.data -> 'output' as output, (l.data ->> 'personal')::boolean as personal, u.name as person from request_log l left join users u on u.id = l.user_id where l.request_id = ${id} order by l.id`;
  return {
    id: r.id, no: r.no, title: r.title, status: r.status, result: r.result && clean(told(r.result_phrase ?? r.result)), error: clean(reasonOf(r)), process: { id: r.process_id, name: r.process_name, kindId: r.kind_id, version: r.version },
    starterId: r.starter_id, teamId: r.team_id, createdAt: r.created_at.toISOString(), finishedAt: r.finished_at?.toISOString() ?? null,
    fields: veiled(fields), data, labels: await loadLabels(db, fields, [data]), row: source && base ? { id: source.id, baseId: base.id, title: rowTitle(base, source), open: inScope(user.access, baseGrant(user.access, base.id).view, source.ownerId, source.teamId) } : null,
    parent: parent ? { id: parent.id, no: parent.no, title: parent.title } : null, children: children.map((c) => ({ id: c.id, no: c.no, title: c.title, status: c.status })),
    ...(sight.plain ? fields.some((x) => isCovered(x) && sight.opening(x)) : fields.some((x) => isCovered(x) && !x.locked)) ? { reveals: true } : {}, now, loops, log: log.map((l) => ({ at: l.at.toISOString(), userId: l.user_id, person: l.person, kind: l.kind, text: clean(told(l.phrase ?? l.text)), comment: clean(l.comment), ...output(l as never) })),
    can: { cancel, stop: cancel && passes.some((p) => p.running && !p.stopped), retry: r.status === 'error' && mayAct(user, 'retry', place), reassign: open && mayAct(user, 'pass', place) },
  };
}

/** Скрытое поле самой заявки. Кто его открывает и нужен ли свежий вход, решает правило поля, а без него правила компании. */
export async function hiddenOfRequest(db: Db, user: SessionUser, id: string, fieldId: string): Promise<Hidden> {
  const [r] = await db`select r.* from requests r where r.id = ${id} and ${(await seesSql(db, user)).where}`;
  if (!r) throw missing('Такой заявки нет или она вам недоступна');
  const def = await loadDef(db, r.process_id, r.version);
  const sight = await sightOf(db, user, r as never, { def });
  const own = ruled(def).fields.find((f) => f.id === fieldId);
  const field = own && sight.field(own);
  if (!own || !field || !isCovered(field)) throw missing('Такого скрытого поля нет');
  const how = sight.opening(own);
  if (!how) throw forbidden(notYours());
  const hidden = { title: tr('Заявка № {no}', { no: r.no }), requestId: r.id as string, fresh: how === 'login' };
  // Телефон, почта и секрет открываются как есть, а сумма, дата или сотрудник словами.
  if (own.type === 'secret' || !field.shut || isEmpty(r.data[own.id])) return { field: own, value: r.data[own.id], ...hidden };
  const values = new Values({ db, def, no: r.no, starterId: r.starter_id, teamId: r.team_id, createdAt: r.created_at, rowId: r.row_id, data: r.data, steps: r.steps, me: { id: r.starter_id, teamId: r.team_id }, workdays: await loadWorkdays(db) });
  return { field: own, value: await values.text({ field: own, value: r.data[own.id], data: r.data }, true), ...(own.type === 'file' ? { files: r.data[own.id] as string[] } : {}), ...hidden };
}

// ——— Контроль ———

export async function getLive(db: Db, user: SessionUser, processId: string, teamId: string | null): Promise<Live> {
  const [p] = await db`select id, kind_id, published from processes where id = ${processId}`;
  if (!p) throw missing('Такого процесса нет');
  const { watch } = processGrant(user.access, p.id, p.kind_id);
  // Без права следить за процессом видны только шаги, которые открыты роли сотрудника.
  const full = f(watch === 'all' ? db`true` : watch === 'team' ? db`(r.team_id = any(${reachOf(user.access)}::uuid[]) or r.starter_id = ${user.id})` : watch === 'own' ? db`r.starter_id = ${user.id}` : db`false`);
  const list = await db`select r.id, r.no, r.title, r.version, r.team_id, r.state, r.status, ${full} as full_view from requests r
    where r.process_id = ${processId} and r.status in ('active', 'error') and (${full} or r.watch_roles && ${user.roleIds}::uuid[]) ${teamId ? db`and r.team_id = ${teamId}` : db``} order by r.created_at limit 5000`;
  if (!list.length && watch === 'none') {
    const def = p.published ? await loadDef(db, p.id, p.published) : null;
    if (!def || !allSteps(def.steps).some((s) => 'watchers' in s && s.watchers.some((x) => user.roleIds.includes(x)))) throw missing('Такого процесса нет или он вам недоступен');
  }
  const tasks = await db`select t.request_id, t.step_id, t.visit, t.due_at, t.external, t.assignee_id, t.shift, u.name as person from tasks t left join users u on u.id = t.assignee_id
    where t.status = 'open' and t.request_id = any(${list.map((r) => r.id)}::uuid[])`;
  const byRequest = Map.groupBy([...tasks], (t) => t.request_id as string);
  const speed = await db<{ step_id: string; minutes: number }[]>`select t.step_id, avg(extract(epoch from t.done_at - t.created_at)) / 60 as minutes from tasks t join requests r on r.id = t.request_id
    where r.process_id = ${processId} and t.status in ('done', 'rejected') and t.done_at > now() - interval '30 days' ${teamId ? db`and r.team_id = ${teamId}` : db``}
      ${watch === 'all' ? db`` : db`and (${full} or r.watch_roles && ${user.roleIds}::uuid[])`} group by t.step_id`;

  const passes = await passesOf(db, list.filter((r) => (r.state as State).tokens.some((t) => t.wait === 'each')).map((r) => r.id));
  const out: Live = { total: 0, late: 0, failed: 0, steps: {} };
  const at = (id: string) => (out.steps[id] ??= { count: 0, late: 0, avgMinutes: null, items: [] });
  for (const r of list) {
    const def = await loadDef(db, processId, r.version);
    let seen = false;
    for (const t of (r.state as State).tokens) {
      const step = locate(def.steps, t.step)?.step;
      if (!r.full_view && !(step && 'watchers' in step && step.watchers.some((x) => user.roleIds.includes(x)))) continue;
      seen = true;
      const own = tasksAt(byRequest.get(r.id) ?? [], t);
      const due = own.map((x) => x.due_at as Date | null).filter((x): x is Date => !!x).sort((a, b) => a.getTime() - b.getTime())[0] ?? null;
      const pass = t.wait === 'each' ? passes.find((p) => p.requestId === r.id && p.stepId === t.step && p.visit === t.visit) : undefined;
      const person = own.length ? own.map((x) => x.external ?? x.person ?? (x.shift === 'wait' ? WAITING.shift : tr('Свободна'))).join(', ') : pass ? tr('Обработано {done} из {total}', { done: pass.done + pass.failed + pass.skipped, total: pass.total }) : t.wait ? WAITING[t.wait] : '';
      const s = at(t.step);
      s.count++;
      if (isLate(due)) {
        s.late++;
        out.late++;
      }
      s.items.push({ requestId: r.id, no: r.no, title: r.title, person, teamId: r.team_id, since: t.since, dueAt: due?.toISOString() ?? null, late: isLate(due) });
    }
    if (seen) out.total++;
    if (seen && r.status === 'error') out.failed++;
  }
  for (const x of speed) if (watch !== 'none' || out.steps[x.step_id]) at(x.step_id).avgMinutes = Math.round(x.minutes);
  return out;
}
