// Задачи и подтверждения: кому поставить, как принять ответ и что делать, если исполнитель пропал.
import { fieldStates, holds, isDyn, isEmpty, isGroup, settleFields, type Condition, type FieldDef, type FieldStates, type Filter, type Json, type RowData } from '@crm/shared/fields';
import { isOpenLink, veiled } from '@crm/shared/choose';
import { phrase, type Phrase, recall, tr } from '@crm/shared/i18n';
import { currencyOf, toMajor } from '@crm/shared/money';
import { upOf } from '@crm/shared/rights';
import { textRefs, type AiStep, type ApprovalStep, type Branch, type CalculatorStep, type FormField, type StepDue, type TaskStep } from '@crm/shared/process';
import { allSteps, closesAfter, fieldsOfStep, formOf } from '@crm/shared/tree';
import type { ShiftEmpty } from '@crm/shared/shifts';
import { commonShow, seeOf } from '@crm/shared/sight';
import { isBooked } from '@crm/shared/slots';
import { claimSlots, keepSlots } from '../../core/slots.ts';
import { choiceOf, ruleSays } from '../../core/choices.ts';
import { needChosen, type Refusal } from '../../core/choose.ts';
import { AppError, bad, conflict, forbidden, missing } from '../../core/errors.ts';
import { audit, emit } from '../../core/events.ts';
import { mergeData, requireData } from '../../core/rows.ts';
import { hideInRequest } from '../../core/vault.ts';
import { newToken } from '../../core/security.ts';
import type { SessionUser } from '../../core/access.ts';
import type { Db } from '../../db.ts';
import { openBase, rowsWhere } from '../bases/common.ts';
import { needGuides } from '../talk/learning.ts';
import { finishCalculator } from './code/step.ts';
import { onShift } from '../shifts/duty.ts';
import { passDue, startDue } from '../shifts/due.ts';
import { tellAlone, waitShift } from '../shifts/wait.ts';
import { handOver } from './issue.ts';
import { openLinks } from './outside.ts';
import { formRefusals } from './pick.ts';
import { NOBODY, type People, type Person } from './people.ts';
import { Run, type Token } from './run.ts';
import { stepName, stepTemplate } from './steps.ts';
import { addDue, instant, nextDate } from './time.ts';
import { PICK_TABLES, type Values } from './values.ts';

/** «ИИ» становится задачей, когда ответ проверяет человек. */
type HumanStep = TaskStep | ApprovalStep | CalculatorStep | AiStep;
export interface TaskRow {
  id: string;
  request_id: string;
  step_id: string;
  visit: number;
  kind: 'task' | 'approval';
  title: string;
  role_id: string | null;
  team_id: string | null;
  assignee_id: string | null;
  external: string | null;
  token: string | null;
  status: 'open' | 'done' | 'rejected' | 'cancelled';
  due_at: Date | null;
  comment: string | null;
  result: RowData | null;
  returned_with: string | null;
  created_at: Date;
  done_by: string | null;
  /** duty: задача для тех, кто сейчас на смене; wait: на смене никого, ждём. null: смена ни при чём. */
  shift: 'duty' | 'wait' | null;
  /** Срок по часам смены: сколько минут осталось и с какого момента их считать. */
  shift_left: number | null;
  shift_from: Date | null;
}

const because = (text: Phrase, why: string | null | undefined): Phrase => (why ? phrase('{text}. Причина: {why}', { text, why: recall(why) }) : text);

/** Писать ли всем, кто может взять свободную задачу: правило компании. Она и так видна в «Моих задачах». */
const tellsPool = async (run: Run, pool: unknown[]): Promise<boolean> => {
  const most = await choiceOf(run.db, 'freeTaskTell');
  return most === null || pool.length <= most;
};

/** Срок задачи. Дата из поля без времени действует до конца этого дня по часам компании, пустая означает «без срока». */
function dueAt(run: Run, due: StepDue | null): Date | null {
  if (!due) return null;
  if (!('ref' in due)) return addDue(new Date(), due, run.workdays);
  const { value } = run.values.look(due.ref);
  if (isEmpty(value)) return null;
  const text = String(value);
  // «Навсегда» пишут как 31.12.9999: такая задача просто без срока.
  if (text > '9990') return null;
  const day = /^\d{4}-\d{2}-\d{2}$/.test(text);
  const at = day ? new Date(instant(nextDate(text), '00:00', run.workdays.timezone).getTime() - 60_000) : new Date(text);
  if (Number.isNaN(at.getTime())) throw bad('Срок взять не из чего: в выбранном поле не дата');
  return at;
}

/** Что делать шагу «только кто сейчас на смене», если там никого. Когда решают несколько человек, смена важна только при выборе: голос у каждого свой. */
const shiftRule = (step: HumanStep) => (step.who?.kind === 'role' && !(step.kind === 'approval' && step.mode !== 'one') ? step.who.shift : undefined);
const poolOf = (people: People, t: { role_id: string | null; team_id: string | null }): Person[] => (t.role_id ? people.holders(t.role_id, t.team_id).filter((p) => !p.away) : []);

/** Кто передаёт ссылку человеку без входа: автор заявки, а если её подал клиент, то сотрудник, который с ней работает. Иначе всё доставалось бы администратору. */
export async function linkKeeper(run: Run): Promise<string | null> {
  if (run.starterId) return run.starterId;
  const people = await run.people();
  const last = await run.db<{ id: string }[]>`select coalesce(done_by, assignee_id) as id from tasks where request_id = ${run.id} and coalesce(done_by, assignee_id) is not null order by created_at desc, id desc`;
  return last.find((x) => people.here(x.id))?.id ?? people.chief(run.teamId);
}

async function addTask(run: Run, token: Token, step: HumanStep, o: { assigneeId?: string | null; roleId?: string | null; teamId?: string | null; pool?: string[]; external?: string; why?: string | null; shift?: 'duty' | 'wait' }): Promise<void> {
  const title = step.kind === 'ai' && !step.title?.trim() ? ('draft' in (run.steps[step.id] ?? {}) ? tr('Проверьте ответ ИИ') : tr('Заполните поля вместо ИИ')) : (await run.values.fill(stepTemplate(step))) || stepName(step);
  const people = await run.people();
  const byShift = step.due && !('ref' in step.due) && step.due.shift && !o.external ? await startDue(run.db, step.due, o.assigneeId ? [o.assigneeId] : poolOf(people, { role_id: o.roleId ?? null, team_id: o.teamId ?? null }).map((p) => p.id), run.workdays) : null;
  const due = byShift ? byShift.due_at : dueAt(run, step.due);
  const [t] = await run.db<{ id: string }[]>`insert into tasks ${run.db({
    request_id: run.id, step_id: step.id, visit: token.visit, kind: step.kind === 'approval' ? 'approval' : 'task', title: title.slice(0, 300), role_id: o.roleId ?? null, team_id: o.teamId ?? null,
    assignee_id: o.assigneeId ?? null, taken_at: o.assigneeId ? new Date() : null, external: o.external ?? null, token: o.external ? newToken() : null, due_at: due,
    late_mode: step.kind === 'approval' ? 'lead' : step.late, returned_with: token.note ?? null, shift: o.shift ?? null, shift_left: byShift?.shift_left ?? null, shift_from: byShift?.shift_from ?? null,
  })} returning id`;
  const link = `/tasks/${t.id}`;
  if (o.external) {
    await emit(run.db, 'external_task', { taskId: t.id, requestId: run.id, stepId: step.id });
    await run.log('task', tr('«{title}»: ссылка готова, её нужно передать. Выполняет {external}', { title, external: o.external }), { stepId: step.id });
    await run.tell([await linkKeeper(run)], tr('Передайте ссылку: «{title}», выполняет {external}. {request}', { title, external: o.external, request: run.called }));
  } else if (o.assigneeId) {
    const name = people.name(o.assigneeId) ?? '';
    await run.log(o.why ? 'substitute' : 'task', because(step.kind === 'approval' ? phrase('«{title}»: решает {name}', { title, name }) : phrase('«{title}»: выполняет {name}', { title, name }), o.why), { stepId: step.id });
    const about = { title, request: run.called };
    const news = token.note ? phrase('Вернули на доработку: «{title}». {request}', about) : step.kind === 'approval' ? phrase('Нужно ваше решение: «{title}». {request}', about) : phrase('Новая задача: «{title}». {request}', about);
    await run.tell([o.assigneeId], o.why ? phrase('{text}. Задача перешла к вам: {why}', { text: news, why: recall(o.why) }) : news, link, token.note ? 'returned' : step.kind === 'approval' ? 'approval' : 'task');
  } else if (o.shift === 'wait') await tellAlone(run, step.id, title, { roleId: o.roleId!, teamId: o.teamId ?? null });
  else {
    await run.log('task', tr('«{title}»: ждёт исполнителя, подходящих сотрудников: {n}', { title, n: o.pool!.length }), { stepId: step.id });
    if (await tellsPool(run, o.pool!)) await run.tell(o.pool!, tr('Свободная задача: «{title}». {request}', { title, request: run.called }), link, 'free');
  }
  run.touch(o.assigneeId ? [o.assigneeId] : (o.pool ?? []));
}

/** Заявка пришла на задачу или подтверждение. */
export async function openStep(run: Run, token: Token, step: HumanStep): Promise<void> {
  token.wait = 'task';
  // Человек сам продолжает начатое или просит решить ещё раз: это не возврат на доработку.
  if (token.by !== undefined && (step.kind === 'approval' || (run.steps[step.id] && (run.steps[step.id].userId ?? null) === token.by))) delete token.note;
  const many = step.kind === 'approval' && step.mode !== 'one';
  const crew = await run.crew(step.who, !many, await run.barred(step));
  if (crew.kind === 'external') {
    await addTask(run, token, step, { external: crew.label || tr('Внешний участник') });
  } else if (crew.shift === 'wait') {
    if (many) return waitShift(run, token, step.id, stepName(step), crew);
    await addTask(run, token, step, { roleId: crew.roleId, teamId: crew.teamId, pool: [], shift: 'wait' });
  } else if (!crew.ids.length) throw bad('Некому выполнить шаг');
  else if (many) {
    token.voters = crew.ids;
    // Все по очереди: первому сейчас, следующему после его согласия. Большинство: всем сразу.
    for (const id of step.mode === 'all' ? crew.ids.slice(0, 1) : crew.ids) await addTask(run, token, step, { assigneeId: id, roleId: crew.roleId, teamId: crew.teamId, why: crew.why });
  } else if (crew.ids.length === 1) await addTask(run, token, step, { assigneeId: crew.ids[0], roleId: crew.roleId, teamId: crew.teamId, why: crew.why, shift: crew.shift });
  else await addTask(run, token, step, { roleId: crew.roleId, teamId: crew.teamId, pool: crew.ids, shift: crew.shift });
  // Комментарий увидел первый исполнитель после возврата, дальше он не нужен.
  delete token.note;
  delete token.by;
}

// ——— Ответ исполнителя ———

/** Кто отвечает: сотрудник или человек по ссылке. nameless: имён сотрудников этому человеку не показывают, поэтому и выбирать их он не может. */
export type Doer = { user: SessionUser } | { link: string; nameless?: boolean };
interface Opened {
  run: Run;
  task: TaskRow;
  token: Token;
  step: HumanStep;
}

export interface Pool {
  assignee_id: string | null;
  external: string | null;
  role_id: string | null;
  team_id: string | null;
}
export const inPool = (user: SessionUser, t: Pool): boolean =>
  !t.external && !t.assignee_id && !!t.role_id && user.roleIds.includes(t.role_id) && (!t.team_id || upOf(user.access).includes(t.team_id));

async function openTask(db: Db, by: { id: string } | { token: string }, actorId: string | null): Promise<Opened> {
  const [found] = await db<{ id: string; request_id: string }[]>`select id, request_id from tasks where ${'id' in by ? db`id = ${by.id}` : db`token = ${by.token}`}`;
  if (!found) throw missing('Такой задачи нет');
  // Сначала заявка, потом задача: порядок замков везде один.
  const run = await Run.load(db, found.request_id, actorId);
  const [task] = await db<TaskRow[]>`select * from tasks where id = ${found.id} for update`;
  const token = run.token(task.step_id, task.visit);
  if (task.status !== 'open' || !run.open || token?.wait !== 'task') throw conflict(task.status === 'cancelled' ? 'Эта задача отменена' : 'Эта задача уже закрыта');
  await run.values.prepare(run.step(task.step_id));
  return { run, task, token, step: run.step(task.step_id) as HumanStep };
}

/** Значения формы: уже заполненные, а для пустых полей начальные. */
export async function formValues(values: Values, form: FormField[], data: RowData): Promise<RowData> {
  const out: RowData = {};
  for (const f of [...form].sort((a, b) => Number(b.type === 'currency') - Number(a.type === 'currency'))) {
    const v = isEmpty(data[f.id]) ? await values.operand(f.default, f, { ...data, ...out }, (id) => form.find((x) => x.id === id)?.default) : data[f.id];
    if (!isEmpty(v)) out[f.id] = v as Json;
  }
  return out;
}

// ——— Поля по условию ———

/** Условие может сравнивать с полем этой же формы: его значение ещё не в заявке, а в том, что прислали. */
const inForm = (form: FormField[], ref: string) => form.some((f) => ref === `data.${f.id}`);
function test(values: Values, form: FormField[], data: RowData, c: Condition, value: Json | undefined): boolean {
  const own = form.find((f) => f.id === c.field);
  const near = isDyn(c.value) && inForm(form, c.value.ref) ? { ...c, value: data[c.value.ref.slice(5)] ?? null } : c;
  // Форма на экране курсов не знает и сравнивает сами числа. Сервер делает так же, иначе он ждал бы поле, которого человек не видит.
  if (own?.currencyField && !isDyn(c.value) && typeof c.value === 'number') return holds(c.op, typeof value === 'number' ? toMajor(value, currencyOf(own, data)) : value, toMajor(c.value, own.currency));
  return values.test({ match: 'all', items: [near] }, () => (own ? { field: own, value, data } : values.look(`data.${c.field}`)));
}
/** Какие поля формы скрыты и какие обязательны при этих значениях. Условия на поля из других форм берут их из заявки. */
export const formStates = (values: Values, form: FormField[], data: RowData): FieldStates => fieldStates(form, data, undefined, (c, value) => test(values, form, data, c, value));

/** Форма для экрана: условия на то, чего человек в ней не заполняет, уже посчитаны. */
export function settleForm(values: Values, form: FormField[]): FormField[] {
  const fixed = (filter: Filter): Filter => ({
    ...filter, items: filter.items.map((x) => (isGroup(x) ? fixed(x) : isDyn(x.value) && !inForm(form, x.value.ref) ? (values.bind({ match: 'all', items: [x] }, form).items[0] as Condition) : x)),
  });
  return veiled(settleFields(form, (c) => (form.some((f) => f.id === c.field) ? undefined : test(values, form, {}, c, undefined)))).map((f) => ({
    ...f, ...(f.showWhen ? { showWhen: fixed(f.showWhen) } : {}), ...(f.requiredWhen ? { requiredWhen: fixed(f.requiredWhen) } : {}),
  }));
}
/**
 * Значения скрытых полей не принимаются. Поле, которое заполняют именно здесь, становится пустым: после возврата на шаг
 * в нём мог остаться прошлый ответ. Поле из более ранней формы остаётся каким было.
 */
function dropHidden(values: Values, form: FormField[], before: RowData, data: RowData): FieldStates {
  const states = formStates(values, form, data);
  if (!states.hidden.size) return states;
  const { def } = values.s;
  const forms = [def.form, ...allSteps(def.steps).map(fieldsOfStep)];
  for (const f of form) {
    if (!states.hidden.has(f.id)) continue;
    const mine = forms.find((list) => list.some((x) => x.id === f.id))?.includes(f);
    if (mine || isEmpty(before[f.id])) delete data[f.id];
    else data[f.id] = before[f.id];
  }
  return states;
}
/** Значения, которые собрал сам движок: для подпроцесса и автоматического запуска. */
export async function innerForm(values: Values, form: FormField[], raw: RowData, strict: boolean): Promise<RowData> {
  const data = await formValues(values, form, raw);
  const states = dropHidden(values, form, {}, data);
  const wrong = await formRefusals(values.s.db, values, form, {}, data, {});
  // Автоматический запуск никто не поправит: неподходящее значение остаётся пустым, и об этом сказано в истории заявки.
  if (strict) needChosen(wrong);
  else leaveOut(values, data, wrong);
  if (strict) requireData(form, data, states);
  return data;
}
/** Значение, которое поставил автор процесса, а не человек, и выбрать которое нельзя. */
function leaveOut(values: Values, data: RowData, wrong: Refusal[]): void {
  for (const x of wrong) {
    delete data[x.id];
    values.notes.push(tr('Поле «{name}» осталось пустым: {error}', { name: x.name, error: x.text.charAt(0).toLowerCase() + x.text.slice(1) }));
  }
}

const isInner = (f: FieldDef) => f.type === 'user' || f.type === 'team' || f.type === 'link' || !!f.pick;
/** Поля, которые можно дать человеку без входа: внутренних списков он не видит и их значений не присылает. Строки базы видит, только если автор это разрешил. */
export const outerForm = (form: FormField[]): FormField[] => form.filter((f) => !isInner(f) || isOpenLink(f));

/** Одни и те же слова для строки, которой нет, которую только что заняли и которую показывать нельзя. */
const GONE = () => tr('Этого в списке уже нет. Выберите другое');

const idsOf = (v: Json | undefined): string[] => (Array.isArray(v) ? v.map(String) : isEmpty(v) ? [] : [String(v)]);
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/**
 * Значения, которые можно подменить в запросе: связанную строку отвечающий видит или получил в этой заявке,
 * файл загрузил он сам, остальное существует. Иначе, вписав чужой id, можно было бы прочитать чужую строку или файл.
 */
async function checkLinks(db: Db, fields: FieldDef[], data: RowData, before: RowData, doer: Doer, requestId: string | null): Promise<void> {
  const errors: Record<string, string> = {};
  for (const f of fields) {
    if (!isInner(f) && f.type !== 'file') continue;
    const old = idsOf(before[f.id]);
    const ids = [...new Set(idsOf(data[f.id]))].filter((id) => !old.includes(id));
    if (!ids.length) continue;
    let found = 0;
    if (ids.length <= 200 && ids.every((id) => UUID.test(id))) {
      const list = db`any(${ids}::uuid[])`;
      const user = 'user' in doer ? doer.user : null;
      if (f.type === 'file') {
        const mine = user ? db`created_by = ${user.id}` : db`id in (select file_id from link_files where token = ${(doer as { link: string }).link})`;
        found = (await db`update files set used_at = coalesce(used_at, now()) where id = ${list} and ${mine} returning 1`).length;
      } else if (f.type === 'link') {
        const sight = user && f.linkBaseId ? await openBase(db, user, f.linkBaseId, 'view').catch(() => null) : null;
        const seen = sight ? db`(${rowsWhere(db, user!, sight, {})})` : db`false`;
        const issued = db`exists (select 1 from issued_rows i where i.row_id = r.id and i.request_id = ${requestId} and i.user_id = ${user?.id ?? null} and i.status <> 'returned')`;
        found = (await db`select 1 from rows r where r.id = ${list} and r.base_id = ${f.linkBaseId ?? null} and r.deleted_at is null and (${seen} or ${issued})`).length;
      } else found = (await db`select 1 from ${db(f.pick ? PICK_TABLES[f.pick] : f.type === 'user' ? 'users' : 'teams')} where id = ${list}`).length;
    }
    if (found < ids.length) errors[f.id] = f.type === 'file' ? tr('Этот файл вам недоступен, загрузите его заново') : tr('Выберите из списка');
  }
  if (Object.keys(errors).length) throw bad('Проверьте заполнение полей', errors);
}

/** Проверяет ответ и возвращает новые значения полей формы. draft: форму ещё заполняют, и подходит ли выбранное, решит отправка. */
export async function readForm(db: Db, values: Values, form: FormField[], raw: RowData, before: RowData, doer: Doer, strict: boolean, requestId: string | null = null, draft = false): Promise<RowData> {
  const fields = 'link' in doer ? outerForm(form) : form;
  const known = { ...before, ...(await formValues(values, form, before)) };
  const { data } = mergeData(fields, known, raw);
  const states = dropHidden(values, form, before, data);
  if (strict) requireData(fields, data, states);
  if ('link' in doer) {
    const { wrong } = await openLinks(values, form, known, data);
    if (wrong.length) throw bad('Проверьте заполнение полей', Object.fromEntries(wrong.map((f) => [f.id, GONE()])));
  }
  await checkLinks(db, 'link' in doer ? fields.filter((f) => !isOpenLink(f)) : fields, data, known, doer, requestId);
  if (!draft) {
    const wrong = await formRefusals(db, values, form, before, data, { user: 'user' in doer ? doer.user : undefined, requestId });
    needChosen(wrong.filter((x) => fields.some((f) => f.id === x.id)).map((x) => ('link' in doer && form.some((f) => f.id === x.id && isOpenLink(f)) ? { ...x, text: GONE() } : x)));
    // Человек без входа внутренних полей не видит и поправить их не может.
    leaveOut(values, data, wrong);
  }
  const ready = requestId ? await hideInRequest(db, requestId, form, data, known) : data;
  return Object.fromEntries(form.filter((f) => f.type !== 'formula').map((f) => [f.id, ready[f.id] ?? null]));
}

/** Занимает время, которое выбрали в этой форме. Значения, собранные самим движком, сюда не попадают: их время уже занял тот, кто выбирал. */
export async function bookForm(run: Run, form: FormField[], raw: RowData, before: RowData, data: RowData, doer: Doer): Promise<RowData> {
  if (!form.some(isBooked)) return data;
  const o = { fields: form as FieldDef[], before, raw, outside: 'link' in doer, nameless: 'link' in doer && doer.nameless, owner: { requestId: run.id } };
  const done = await claimSlots(run.db, { ...o, data });
  await keepSlots(run.db, { ...o, data: done.data }, done.claims);
  return done.data;
}

/** При отказе время не занимают. Останься оно в заявке, следующее согласие сочло бы его уже своим, и на него записались бы двое. */
function unbooked(form: FormField[], before: RowData, data: RowData): RowData {
  const kept = new Set(form.filter(isBooked).flatMap((f) => [f.id, f.slot?.by, f.stay?.by, f.stay?.until]));
  return Object.fromEntries(Object.entries(data).map(([id, v]) => [id, kept.has(id) ? (before[id] ?? null) : v]));
}

/** Что исполнитель написал словами: этот текст увидит тот, кому заявку вернут, и все, кто читает её историю. Поэтому поля, открытого не всем, в нём нет. */
function said(values: Values, form: FormField[], data: RowData, comment: string): string {
  const open = (f: FormField) => { const see = seeOf(values.look(`data.${f.id}`).field); return !see || commonShow(see) === 'full'; };
  const notes = form.filter((f) => f.type === 'long' && !isEmpty(data[f.id]) && open(f)).map((f) => `${f.name}: ${data[f.id]}`);
  return [comment, ...notes].filter(Boolean).join('\n').slice(0, 2000);
}

async function settle(o: Opened, doer: Doer, status: 'done' | 'rejected', data: RowData, comment: string): Promise<void> {
  const { run, task, step } = o;
  const userId = 'user' in doer ? doer.user.id : null;
  run.setData(data);
  run.state.autos = 0;
  const form = formOf(step);
  run.state.said = said(run.values, form, data, comment);
  run.state.saidBy = userId;
  await run.db`update tasks set status = ${status}, assignee_id = coalesce(assignee_id, ${userId}), done_by = ${userId}, done_at = now(), comment = ${comment || null}, result = ${run.db.json(data as never)} where id = ${task.id}`;
  if (userId && task.role_id) run.state.workers[task.role_id] = userId;
  const people = task.role_id && !task.assignee_id ? (await run.people()).holders(task.role_id, task.team_id).map((p) => p.id) : [];
  run.touch([userId, ...people]);
  // Название может состоять из полей, которых при запуске ещё не было: «Платёж: {{за что платим}}».
  const { title } = run.def;
  if (textRefs(title).some((ref) => form.some((f) => ref === `data.${f.id}` || ref.startsWith(`data.${f.id}.`)))) {
    await run.values.prepare(title);
    run.title = ((await run.values.fill(title)) || run.processName).slice(0, 300);
  }
}
async function authorize(o: Opened, doer: Doer): Promise<void> {
  if ('link' in doer) return;
  const { user } = doer;
  await needGuides(o.run.db, user.id, o.run.processId, o.run.def, o.step.id);
  if (o.task.assignee_id === user.id) return;
  if (!inPool(user, o.task)) throw o.task.assignee_id ? forbidden('Эту задачу выполняет другой сотрудник') : forbidden();
  await needShift(o.run.db, o.task, user.id);
  await handOver(o.run, [...(o.token.gave ? [o.token.gave] : []), ...(await formerHolders(o.run))], user);
}
async function needShift(db: Db, task: TaskRow, userId: string): Promise<void> {
  if (task.shift && !(await onShift(db)).on.has(userId)) throw forbidden(tr('Эту задачу берут те, кто сейчас на смене. Начните смену или дождитесь её начала'));
}
/** Уволенные и заблокированные, у которых остались строки этой заявки. */
async function formerHolders(run: Run): Promise<string[]> {
  const people = await run.people();
  const list = await run.db<{ user_id: string }[]>`select distinct user_id from issued_rows where request_id = ${run.id} and status = 'active' and user_id is not null`;
  return list.map((r) => r.user_id).filter((id) => !people.list.get(id)?.active);
}

export async function completeTask(db: Db, by: { id: string } | { token: string }, doer: Doer, raw: RowData, comment = ''): Promise<Run> {
  const o = await openTask(db, by, 'user' in doer ? doer.user.id : null);
  if (o.task.kind !== 'task') throw bad('Здесь нужно решение: подтвердить или отказать');
  await authorize(o, doer);
  const data = await bookForm(o.run, formOf(o.step), raw, o.run.data, await readForm(db, o.run.values, formOf(o.step), raw, o.run.data, doer, true, o.run.id), doer);
  await settle(o, doer, 'done', data, comment);
  await o.run.log('done', tr('«{title}»: выполнено{value}', { title: o.task.title, value: o.task.external ? `, ${o.task.external}` : '' }), { stepId: o.step.id, comment });
  o.run.steps[o.step.id] = { status: 'done', userId: 'user' in doer ? doer.user.id : null, at: new Date().toISOString(), ...(comment ? { comment } : {}), ...(o.step.kind === 'ai' ? { person: true } : {}) };
  if (o.step.kind === 'calculator') await finishCalculator(o.run, o.token, o.step);
  else await o.run.leave(o.token);
  await o.run.go();
  return o.run;
}

export async function decideTask(db: Db, by: { id: string } | { token: string }, doer: Doer, ok: boolean, comment: string, raw: RowData = {}): Promise<Run> {
  const o = await openTask(db, by, 'user' in doer ? doer.user.id : null);
  const { run, task, token } = o;
  if (task.kind !== 'approval' || o.step.kind !== 'approval') throw bad('Эту задачу нужно выполнить, а не подтвердить');
  await authorize(o, doer);
  if (ok && 'user' in doer && run.unsure(o.step.id)) {
    const [agent] = await db`select 1 from users where id = ${doer.user.id} and kind = 'agent'`;
    if (agent) throw forbidden('Здесь подтверждают ответ ИИ. Сделать это должен человек, а не ИИ-агент');
  }
  if (ok && 'user' in doer) {
    const barred = await run.barred(o.step);
    if (barred.includes(doer.user.id)) {
      const crew = await run.crew(o.step.who, false, barred);
      if (crew.kind !== 'people' || !crew.ids.includes(doer.user.id)) throw ruleSays(doer.user.access, 'ownApprove', 'Эту заявку создали вы, поэтому подтверждает её другой человек. Передайте задачу ему');
    }
  }
  if (!ok && !comment) throw bad('Напишите, почему отказываете', { comment: 'Напишите причину' });
  const read = await readForm(db, run.values, o.step.form, raw, run.data, doer, ok, run.id);
  await settle(o, doer, ok ? 'done' : 'rejected', ok ? await bookForm(run, o.step.form, raw, run.data, read, doer) : unbooked(o.step.form, run.data, read), comment);
  await run.log(ok ? 'approved' : 'rejected', task.external ? (ok ? tr('«{title}»: подтверждено, {name}', { title: task.title, name: task.external }) : tr('«{title}»: отказ, {name}', { title: task.title, name: task.external })) : ok ? tr('«{title}»: подтверждено', { title: task.title }) : tr('«{title}»: отказ', { title: task.title }), { stepId: o.step.id, comment });
  await audit(db, { userId: 'user' in doer ? doer.user.id : null, action: ok ? 'approve' : 'reject', entity: 'request', entityId: run.id, title: phrase('{request}: {step}', { request: run.called, step: task.title }), data: comment ? { comment } : undefined });
  await countVotes(run, token, o.step);
  await run.go();
  return run;
}

/** Решает, хватает ли голосов, чтобы идти дальше. */
async function countVotes(run: Run, token: Token, step: ApprovalStep): Promise<void> {
  const votes = await run.db<TaskRow[]>`select * from tasks where request_id = ${run.id} and step_id = ${step.id} and visit = ${token.visit} and status <> 'cancelled' order by done_at nulls last, created_at`;
  const yes = votes.filter((v) => v.status === 'done').length;
  const no = votes.filter((v) => v.status === 'rejected');
  const total = step.mode === 'one' ? 1 : (token.voters?.length ?? 1);
  const need = step.mode === 'all' ? total : Math.floor(total / 2) + 1;
  if (yes < need && total - no.length >= need) {
    if (step.mode === 'all' && !votes.some((v) => v.status === 'open')) await nextVoter(run, token, step, votes);
    return;
  }
  const passed = yes >= need;
  const last = (passed ? votes.filter((v) => v.status === 'done') : no).at(-1);
  run.steps[step.id] = { decision: passed ? 'ok' : 'reject', status: passed ? 'done' : 'failed', userId: last?.done_by ?? null, at: new Date().toISOString(), comment: last?.comment ?? null };
  if (votes.some((v) => v.status === 'open')) {
    const gone = await run.db<TaskRow[]>`update tasks set status = 'cancelled', done_at = now() where request_id = ${run.id} and step_id = ${step.id} and visit = ${token.visit} and status = 'open' returning *`;
    run.touch(gone.map((t) => t.assignee_id));
    await run.log('note', tr('«{step}»: решение принято большинством, остальные голоса не нужны', { step: stepName(step) }), { stepId: step.id });
  }
  const [agreed, refused] = step.branches ?? [];
  if (passed) return agreed ? run.enter(token, step, agreed.steps) : run.leave(token);
  if (refused) return refuse(run, token, step, refused);
  const comment = no.map((v) => v.comment).filter(Boolean).join('\n');
  if (!step.reject) return run.refused(step);
  await run.log('return_to', tr('Заявка возвращена на шаг «{step}»', { step: stepName(run.step(step.reject)) }), { stepId: step.id, comment });
  await run.jump(token, step.reject, comment);
}
/** Заявка идёт по ветке «Отказ». Дойдёт до её конца и закроется, если автор не выбрал «Продолжить дальше»: об этом знает Run.leave. */
async function refuse(run: Run, token: Token, step: ApprovalStep, branch: Branch): Promise<void> {
  const closes = closesAfter(step, branch.id);
  if (closes && !branch.steps.length) return run.refused(step);
  await run.log('note', tr('Заявка идёт по ветке «{branch}»', { branch: branch.label || tr('Отказ') }), { stepId: step.id });
  const rest = run.state.tokens.filter((t) => t !== token);
  // Заявка уже закрывается, и делать что-то в соседних ветках незачем. Если отказ умеет вернуть её на шаг, они ещё пригодятся.
  if (closes && rest.length && !allSteps(branch.steps).some((s) => s.kind === 'goto')) {
    await run.drop(rest);
    await run.log('join', tr('Отказ закрывает заявку, поэтому остальные ветки остановлены'), { stepId: step.id });
  }
  await run.enter(token, step, branch.steps);
}
async function nextVoter(run: Run, token: Token, step: ApprovalStep, votes: TaskRow[]): Promise<void> {
  const people = await run.people();
  const voted = votes.map((v) => v.done_by ?? v.assignee_id ?? '');
  const next = token.voters![votes.length];
  const crew = await run.crew(step.who, false, await run.barred(step));
  const role = crew.kind === 'people' ? { roleId: crew.roleId, teamId: crew.teamId } : {};
  const who = people.here(next) && !voted.includes(next) ? { id: next, why: null } : people.stand(next, run.teamId, voted);
  if (who) return addTask(run, token, step, { assigneeId: who.id, why: who.why, ...role });
  token.voters = token.voters!.filter((_, i) => i !== votes.length);
  await countVotes(run, token, step);
}

// ——— Кто выполняет ———

/** Срок по часам смены идёт дальше по смене нового исполнителя. */
async function moveDue(run: Run, task: TaskRow, to: string[]): Promise<void> {
  if (task.shift_left === null || !task.shift_from) return;
  const from = task.assignee_id ? [task.assignee_id] : poolOf(await run.people(), task).map((p) => p.id);
  await run.db`update tasks set ${run.db(await passDue(run.db, { shift_left: task.shift_left, shift_from: task.shift_from }, from, to, run.workdays))} where id = ${task.id}`;
}
async function assign(run: Run, task: TaskRow, userId: string, why: string | null): Promise<void> {
  const people = await run.people();
  const rule = shiftRule(run.step(task.step_id) as HumanStep);
  if (rule) await people.loadShift(run.db);
  const token = run.token(task.step_id, task.visit);
  await moveDue(run, task, [userId]);
  // Тот, кому задачу отдали не как человеку на смене, держит её до конца: смена у него своя или её нет вовсе.
  await run.db`update tasks set assignee_id = ${userId}, taken_at = now(), shift = ${rule && people.onShift(userId) ? 'duty' : null}, late_at = case when due_at > now() then null else late_at end where id = ${task.id}`;
  await handOver(run, [...new Set([...(task.assignee_id ? [task.assignee_id] : []), ...(token?.gave ? [token.gave] : []), ...(await formerHolders(run))])], { id: userId, teamId: people.list.get(userId)?.teamId ?? null });
  delete token?.gave;
  if (task.role_id) run.state.workers[task.role_id] = userId;
  if (token?.voters && task.assignee_id) token.voters = token.voters.map((id) => (id === task.assignee_id ? userId : id));
  run.touch([task.assignee_id, userId, ...(!task.assignee_id && task.role_id ? people.holders(task.role_id, task.team_id).map((p) => p.id) : [])]);
  await run.log(why ? 'substitute' : 'assign', because(phrase('«{title}»: теперь выполняет {name}', { title: task.title, name: people.name(userId) ?? '' }), why), { stepId: task.step_id });
  await run.tell([userId], because(phrase('Вам передана задача «{title}». {request}', { title: task.title, request: run.called }), why), `/tasks/${task.id}`, 'task');
}

export async function takeTask(db: Db, id: string, user: SessionUser): Promise<void> {
  const { run, task } = await openTask(db, { id }, user.id);
  if (task.assignee_id === user.id) return;
  if (task.assignee_id) throw conflict(tr('Задачу уже взяли: {name}', { name: (await run.people()).name(task.assignee_id) ?? '' }));
  if (!inPool(user, task)) throw forbidden();
  await needShift(db, task, user.id);
  await assign(run, task, user.id, null);
  await run.save();
}

/** userId null возвращает задачу в общую очередь роли. */
export async function reassignTask(db: Db, id: string, user: SessionUser, userId: string | null, mayManage: (run: Run, leadId: string | null) => boolean): Promise<void> {
  const { run, task } = await openTask(db, { id }, user.id);
  const people = await run.people();
  if (!mayManage(run, people.leadOf(run.teamId))) throw forbidden();
  if (task.external) throw bad('Этот шаг выполняет человек по ссылке, передать его сотруднику нельзя');
  if (!userId) {
    if (!task.role_id || run.token(task.step_id, task.visit)?.voters) throw bad('Выберите сотрудника: этот шаг назначен конкретному человеку');
    await toPool(run, task);
  } else {
    const p = people.list.get(userId);
    if (!p?.active) throw bad('Этот сотрудник не работает', { userId: 'Выберите другого' });
    if (p.away) throw bad(tr('{name} в отпуске', { name: p.name }), { userId: 'Выберите другого' });
    if (task.assignee_id === userId) return;
    const [twin] = await db`select 1 from tasks where request_id = ${run.id} and step_id = ${task.step_id} and visit = ${task.visit} and coalesce(done_by, assignee_id) = ${userId} and status <> 'cancelled'`;
    if (twin) throw bad(tr('{name} уже участвует в этом решении', { name: p.name }), { userId: 'Выберите другого' });
    await assign(run, task, userId, null);
  }
  await run.save();
}
async function toPool(run: Run, task: TaskRow): Promise<void> {
  const people = await run.people();
  const rule = shiftRule(run.step(task.step_id) as HumanStep);
  if (rule) await people.loadShift(run.db);
  const free = poolOf(people, task);
  const here = free.filter((p) => people.onShift(p.id));
  const shift = !rule ? null : here.length ? 'duty' : rule === 'wait' ? 'wait' : null;
  const token = run.token(task.step_id, task.visit);
  if (rule && token && task.assignee_id) token.gave = task.assignee_id;
  await moveDue(run, task, free.map((p) => p.id));
  await run.db`update tasks set assignee_id = null, taken_at = null, shift = ${shift} where id = ${task.id}`;
  if (task.role_id && run.state.workers[task.role_id] === task.assignee_id) delete run.state.workers[task.role_id];
  const pool = (shift ? here : free).map((p) => p.id);
  run.touch([task.assignee_id, ...pool]);
  if (shift === 'wait') return tellAlone(run, task.step_id, task.title, { roleId: task.role_id, teamId: task.team_id });
  await run.log('assign', task.assignee_id ? tr('«{title}»: снова ждёт исполнителя', { title: task.title }) : tr('«{title}»: ждёт исполнителя, подходящих сотрудников: {n}', { title: task.title, n: pool.length }), { stepId: task.step_id });
  if (await tellsPool(run, pool)) await run.tell(pool, tr('Свободная задача: «{title}». {request}', { title: task.title, request: run.called }), `/tasks/${task.id}`, 'free');
}

/** Кому достанется задача «только кто сейчас на смене», у которой не стало исполнителя. */
async function giveToShift(run: Run, task: TaskRow, rule: ShiftEmpty, why: string | null): Promise<void> {
  const people = await run.people();
  const free = poolOf(people, task);
  const here = free.filter((p) => people.onShift(p.id));
  if (here.length === 1) return assign(run, task, here[0].id, why);
  if (here.length || rule === 'wait' || (rule === 'usual' && free.length > 1)) return toPool(run, task);
  const next = rule === 'usual' && free.length ? free[0].id : people.chief(run.teamId);
  if (next && next !== task.assignee_id) await assign(run, task, next, NOBODY);
  else await run.db`update tasks set shift = null where id = ${task.id}`;
}
/** На смену вышли, с неё ушли или её отменили: задача шага «только кто сейчас на смене» переходит к тем, кто работает. */
export async function shiftTask(db: Db, id: string): Promise<void> {
  const { run, task, step } = await openTask(db, { id }, null);
  const rule = shiftRule(step);
  if (!task.shift || !rule || !task.role_id) return;
  const people = await run.people();
  await people.loadShift(db);
  const held = task.assignee_id;
  if (held && (people.onShift(held) || people.finishing(held))) return;
  // Пока очередь дошла до этой задачи, всё могло вернуться как было.
  if (!held && (task.shift === 'wait') !== poolOf(people, task).some((p) => people.onShift(p.id))) return;
  await giveToShift(run, task, rule, held ? tr('{name} уже не на смене', { name: people.name(held) ?? '' }) : null);
  await run.save();
}

/** Исполнитель уволен, заблокирован или ушёл в отпуск: задача переходит другому. false: передать её сейчас некому. */
export async function rescueTask(db: Db, id: string): Promise<boolean> {
  // Пока до неё дошла очередь, задачу сделали или отменили: передавать уже нечего.
  const found = await openTask(db, { id }, null).catch((e) => { if (e instanceof AppError && e.status === 409) return null; throw e; });
  if (!found) return true;
  const { run, task, token, step } = found;
  const people = await run.people();
  if (task.external || (task.assignee_id && people.here(task.assignee_id))) return true;
  const voters = token.voters;
  const barred = await run.barred(step);
  if (!voters && task.role_id) {
    const free = people.holders(task.role_id, task.team_id).filter((p) => !p.away && !barred.includes(p.id));
    const rule = shiftRule(step);
    if (rule && free.length) {
      // Свободная задача ждёт тех, кто выйдет на смену: за этим следит shiftTask.
      if (!task.assignee_id) return true;
      await people.loadShift(db);
      await giveToShift(run, task, rule, tr('{name} не может выполнить', { name: people.name(task.assignee_id) ?? '' }));
      await run.save();
      return true;
    }
    if (free.length > 1 && task.assignee_id) {
      await toPool(run, task);
      await run.save();
      return true;
    }
    if (free.length > 1) return true;
    if (free.length === 1) {
      await assign(run, task, free[0].id, task.assignee_id ? tr('{name} не может выполнить', { name: people.name(task.assignee_id) ?? '' }) : null);
      await run.save();
      return true;
    }
  }
  const others = await db<{ id: string }[]>`select coalesce(done_by, assignee_id) as id from tasks where request_id = ${run.id} and step_id = ${task.step_id} and visit = ${task.visit} and id <> ${task.id} and status <> 'cancelled' and coalesce(done_by, assignee_id) is not null`;
  const except = [...(voters ?? []).filter((v) => v !== task.assignee_id), ...others.map((x) => x.id), ...barred];
  const next = task.assignee_id ? people.stand(task.assignee_id, run.teamId, except) : { id: people.heir(run.teamId, except) ?? '', why: tr('нет сотрудника с этой ролью') };
  if (next?.id === task.assignee_id) return false;
  if (next?.id) await assign(run, task, next.id, next.why);
  else if (voters && step.kind === 'approval') {
    // Заменить некем: все остальные уже голосуют. Решение принимают без этого голоса.
    await db`update tasks set status = 'cancelled', done_at = now() where id = ${task.id}`;
    token.voters = voters.filter((v) => v !== task.assignee_id);
    await run.log('substitute', tr('«{title}»: {name} не может ответить, решение примут остальные', { title: task.title, name: people.name(task.assignee_id) ?? '' }), { stepId: task.step_id });
    await countVotes(run, token, step);
    await run.go();
    return true;
  }
  await run.save();
  return !!next?.id;
}

