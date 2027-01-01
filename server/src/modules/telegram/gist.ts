// Что можно сказать в Телеграме. Сообщения лежат на чужих серверах, поэтому по умолчанию в них только суть: что сделать и номер заявки.
// Подробности администратор включает для каждого процесса сам. Личные и скрытые поля сотруднику уходят, только если компания разрешила это отдельно,
// и только те, что он и в CRM видит целиком. Пароли и секреты не уходят никогда.
import { isCovered, isEmpty, isSecretRef, type FieldDef } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { NOTICES, type NoticeKind } from '@crm/shared/notices';
import { fillText, textRefs, type ProcessDef, type Step } from '@crm/shared/process';
import type { Cap } from '@crm/shared/rights';
import { ruled, seeOf } from '@crm/shared/sight';
import { allSteps, locate } from '@crm/shared/tree';
import { loadUser } from '../../core/access.ts';
import { getAction } from '../../core/actions.ts';
import { choiceOf } from '../../core/choices.ts';
import { loadBase } from '../../core/rows.ts';
import type { Db } from '../../db.ts';
import { loadDef, published } from '../engine/defs.ts';
import { everyoneSees, sightOf, type Sight } from '../engine/sight.ts';
import { loadWorkdays } from '../engine/time.ts';
import { Values, type Typed } from '../engine/values.ts';
import { loadTelegram } from './bots.ts';

export const DOTS = '•••';
const MAX_FIELDS = 15;

// ——— Какие значения можно показать ———

/** Видит ли человек это поле целиком. */
type Full = (f: FieldDef) => boolean;
/** Личное, скрытое и то, что из них посчитано. Чего мы о поле не знаем, то закрыто. by: компания разрешила писать и такие поля тому, кто видит их целиком. */
export function open(f: FieldDef | undefined, near: FieldDef[] = [], been: string[] = [], by: Full | null = null): boolean {
  const shut = (x: FieldDef) => (x.personal || isCovered(x)) && !by?.(x);
  if (!f || f.type === 'secret' || f.type === 'rollup' || f.type === 'lookup' || shut(f)) return false;
  const currency = f.currencyField ? near.find((x) => x.id === f.currencyField) : undefined;
  if (currency?.personal && shut(currency)) return false;
  if (f.type !== 'formula') return true;
  if (been.includes(f.id)) return false;
  return [...(f.expr ?? '').matchAll(/\{([^{}]+)\}/g)].every(([, ref]) => open(near.find((x) => x.id === ref.trim() || x.name.toLowerCase() === ref.trim().toLowerCase()), near, [...been, f.id], by));
}
/** Название связанной строки берётся из её главного поля, и оно тоже может быть личным. */
async function openLink(db: Db, f: FieldDef): Promise<boolean> {
  if (f.type !== 'link') return true;
  const base = f.linkBaseId ? await loadBase(db, f.linkBaseId).catch(() => null) : null;
  return !!base && open(base.fields.find((x) => x.id === base.titleField) ?? base.fields[0], base.fields);
}
/** О самой заявке, а не о том, что в ней. */
const PLAIN = ['req.no', 'req.created', 'today', 'now'];
/** Поле уже проверено правилом процесса, и второй раз его закрывать не нужно. */
const bare = (t: Typed): Typed => (seeOf(t.field) ? { ...t, field: { ...t.field!, see: undefined, mask: undefined } as FieldDef } : t);
/** Кому пишем: что он видит целиком и разрешила ли компания писать ему личное и скрытое. */
export interface Reader {
  full: Full;
  personal: boolean;
}
/** Группу прочитает любой, поэтому разрешение писать личное относится только к сотруднику. */
export const readerOf = async (db: Db, sight: Sight, person: boolean): Promise<Reader> => ({ full: sight.full, personal: person && (await choiceOf(db, 'phonePersonal')) });
/** Текст автора процесса, где закрытые значения заменены точками. all: false, и закрыто всё, кроме номера заявки и дат. */
export async function safeFill(values: Values, text: string, all: boolean, { full, personal }: Reader): Promise<string> {
  const { fields } = ruled(values.s.def);
  const out = new Map<string, string>();
  for (const ref of textRefs(text)) {
    const t: Typed = values.look(ref);
    if (PLAIN.includes(ref) || !all) {
      out.set(ref, PLAIN.includes(ref) ? await values.text(t) : isEmpty(t.value) ? '' : DOTS);
      continue;
    }
    const asked = ref.startsWith('data.') && ref.split('.').length === 2;
    const own = asked ? fields : t.field ? [t.field] : [];
    const allowed = !t.field || !(ref.startsWith('data.') || seeOf(t.field)) || full(t.field);
    const seen = ref !== 'client.address' && ref !== 'client.phone' && !isSecretRef(t.value) && allowed && open(t.field, own, [], asked && personal ? full : null) && (await openLink(values.s.db, t.field!));
    out.set(ref, isEmpty(t.value) ? '' : seen ? await values.text(bare(t)) : DOTS);
  }
  return fillText(text, (ref) => out.get(ref) ?? '').trim();
}

/** Решать такое в Телеграме: обычно нет, но компания может разрешить. Подробности таких заявок сюда не приходят при любом ответе. */
export const decidesHere = async (db: Db, def: ProcessDef): Promise<boolean> => !(await closedHere(db, def)) || (await choiceOf(db, 'phoneRisky'));

/** Название шага словами автора. Подстановок в нём нет: на их месте стоит то, что вписали люди. */
export function plainStep(s: Step | undefined): string {
  if (!s) return tr('Задача');
  const options = [s.title, 'action' in s && s.kind !== 'action' ? s.action : ''].map((x) => x?.trim() ?? '').filter(Boolean);
  const text = options.find((x) => !x.includes('{{')) ?? (options[0] ?? '').replace(/\{\{[^{}]*\}\}/g, '…');
  return text || (s.kind === 'approval' ? tr('Подтверждение') : tr('Задача'));
}

// ——— Заявка ———

export interface Case {
  id: string;
  no: number;
  processId: string;
  process: string;
  status: string;
  def: ProcessDef;
  row: Record<string, any>;
}
export async function loadCase(db: Db, id: string): Promise<Case | null> {
  const [r] = await db`select r.*, p.name as process_name from requests r join processes p on p.id = r.process_id where r.id = ${id}`;
  return r ? { id: r.id, no: r.no, processId: r.process_id, process: r.process_name, status: r.status, def: await loadDef(db, r.process_id, r.version), row: r } : null;
}
const valuesOf = async (db: Db, c: Case): Promise<Values> => new Values({
  db, def: c.def, no: c.no, starterId: c.row.starter_id, teamId: c.row.team_id, createdAt: c.row.created_at, rowId: c.row.row_id, data: c.row.data, steps: c.row.steps, me: { id: c.row.starter_id, teamId: c.row.team_id }, workdays: await loadWorkdays(db),
});
/** Подробности включены для этого процесса. Зарплата, люди и права остаются в CRM, даже если их включили. */
export const isDetailed = async (db: Db, processId: string, def: ProcessDef): Promise<boolean> => (await loadTelegram(db)).details.includes(processId) && !(await closedHere(db, def));
/** Чьими глазами собрать сообщение. userId: null это группа, и прочитать его может любой. */
async function eyesFor(db: Db, c: Case, userId: string | null, step?: string): Promise<Reader> {
  const user = userId ? await loadUser(db, userId) : null;
  return readerOf(db, user ? await sightOf(db, user, { id: c.id, process_id: c.processId, version: c.row.version, starter_id: c.row.starter_id, team_id: c.row.team_id, finished_at: c.row.finished_at }, { def: c.def, step }) : everyoneSees(c.def), !!user);
}
/** Подробности заявки строками. */
async function details(db: Db, c: Case, reader: Reader): Promise<string[]> {
  const values = await valuesOf(db, c);
  const { fields } = ruled(c.def);
  await values.prepare(c.def.title);
  const title = await safeFill(values, c.def.title, true, reader);
  const lines = [title && title !== c.process ? `${c.process}: ${title}` : c.process];
  for (const f of fields) {
    if (lines.length > MAX_FIELDS) break;
    if (f.type === 'file' || isEmpty(c.row.data[f.id]) || isSecretRef(c.row.data[f.id]) || !open(f, fields, [], reader.personal ? reader.full : null) || !reader.full(f) || !(await openLink(db, f))) continue;
    lines.push(`${f.name}: ${(await values.text(bare({ field: f, value: c.row.data[f.id], data: c.row.data }))).slice(0, 300)}`);
  }
  return lines;
}

/** Поводы, которые имеют смысл, только пока задача открыта. */
const ABOUT_TASK: NoticeKind[] = ['task', 'approval', 'free', 'returned', 'late'];
const head = (kind: NoticeKind, step: string, no: number): string => {
  switch (kind) {
    case 'task': return tr('Новая задача: «{step}». Заявка № {no}', { step, no: String(no) });
    case 'approval': return tr('Нужно ваше решение: «{step}». Заявка № {no}', { step, no: String(no) });
    case 'free': return tr('Свободная задача: «{step}». Заявка № {no}', { step, no: String(no) });
    case 'returned': return tr('Вернули на доработку: «{step}». Заявка № {no}', { step, no: String(no) });
    case 'late': return tr('Срок прошёл: «{step}». Заявка № {no}', { step, no: String(no) });
    default: return tr('«{step}». Заявка № {no}', { step, no: String(no) });
  }
};

/** Текст о задаче для этого человека. kind: по какому поводу пишем. */
export async function taskText(db: Db, taskId: string, userId: string, kind: NoticeKind | null = null): Promise<{ text: string; request: Case; open: boolean } | null> {
  const [t] = await db<{ request_id: string; step_id: string; status: string; kind: 'task' | 'approval'; assignee_id: string | null; returned_with: string | null }[]>`select request_id, step_id, status, kind, assignee_id, returned_with from tasks where id = ${taskId}`;
  const c = t && (await loadCase(db, t.request_id));
  if (!c) return null;
  const step = locate(c.def.steps, t.step_id)?.step;
  const why = kind && ABOUT_TASK.includes(kind) ? kind : t.kind === 'approval' ? 'approval' : t.assignee_id ? 'task' : 'free';
  const lines = [head(kind === null && why === 'task' ? 'system' : why, plainStep(step), c.no)];
  if (await isDetailed(db, c.processId, c.def)) {
    lines.push('', ...(await details(db, c, await eyesFor(db, c, userId, t.status === 'open' && !t.assignee_id ? t.step_id : undefined))));
    if (t.returned_with) lines.push(tr('Комментарий: {text}', { text: t.returned_with.slice(0, 500) }));
  }
  return { text: lines.join('\n'), request: c, open: t.status === 'open' && ['active', 'error'].includes(c.status) };
}
/** Короткая подпись задачи для списка. */
export async function taskLine(db: Db, taskId: string): Promise<string | null> {
  const [t] = await db<{ request_id: string; step_id: string }[]>`select request_id, step_id from tasks where id = ${taskId}`;
  const c = t && (await loadCase(db, t.request_id));
  return c ? tr('№ {no}. {step}', { no: String(c.no), step: plainStep(locate(c.def.steps, t.step_id)?.step) }) : null;
}

export interface Notice {
  id: string;
  user_id: string;
  kind: NoticeKind;
  text: string;
  link: string | null;
}
export const nameOf = (kind: NoticeKind): string => (kind === 'system' ? tr('Важное сообщение о вашей работе в системе') : tr(NOTICES[kind] ?? NOTICES.system));
/** Уведомление без имён, сумм и названий. taskId: о какой задаче речь. null: сообщать уже не о чем. */
export async function noticeText(db: Db, n: Notice): Promise<{ text: string; taskId: string | null } | null> {
  const [, what, id] = /^\/(requests|tasks)\/([0-9a-f-]{36})/.exec(n.link ?? '') ?? [];
  if (what === 'tasks') {
    const t = await taskText(db, id, n.user_id, n.kind);
    if (!t) return null;
    // Задачу уже закрыли в CRM: кнопки не сработают, а новость устарела.
    if (ABOUT_TASK.includes(n.kind) && !t.open) return null;
    return { text: t.text, taskId: t.open ? id : null };
  }
  const c = what === 'requests' ? await loadCase(db, id) : null;
  if (!c) return { text: nameOf(n.kind), taskId: null };
  const lines = [tr('{name}. Заявка № {no}', { name: nameOf(n.kind), no: String(c.no) })];
  if (await isDetailed(db, c.processId, c.def)) {
    const reader = await eyesFor(db, c, n.user_id);
    // Текст уведомления собран из полей заявки, и среди них бывают личные. Поэтому он собирается заново по шагу, который его отправил.
    const [l] = n.kind === 'message' ? await db<{ step_id: string }[]>`select l.step_id from request_log l join notifications x on x.id = ${n.id} and x.created_at = l.at where l.request_id = ${c.id} and l.kind = 'notify' and l.step_id is not null limit 1` : [];
    const step = l && locate(c.def.steps, l.step_id)?.step;
    if (step?.kind === 'notify') {
      const values = await valuesOf(db, c);
      await values.prepare(step);
      const said = await safeFill(values, step.text, true, reader);
      if (said) lines.push('', said);
    }
    lines.push('', ...(await details(db, c, reader)));
  }
  return { text: lines.join('\n'), taskId: null };
}

/** Событие заявки для группы. */
export async function eventText(db: Db, e: { event: string; request_id: string; task_id: string | null }): Promise<{ text: string; link: string; processId: string } | null> {
  const c = await loadCase(db, e.request_id);
  if (!c) return null;
  const [t] = e.task_id ? await db<{ step_id: string; status: string }[]>`select step_id, status from tasks where id = ${e.task_id}` : [];
  const at = { no: String(c.no), process: c.process, step: plainStep(t && locate(c.def.steps, t.step_id)?.step) };
  const say = (): string => {
    switch (e.event) {
      case 'started': return tr('Новая заявка № {no}, «{process}»', at);
      case 'step': return tr('Заявка № {no}, «{process}»: пришла на шаг «{step}»', at);
      case 'step_done': return t?.status === 'rejected' ? tr('Заявка № {no}, «{process}»: отказ на шаге «{step}»', at) : tr('Заявка № {no}, «{process}»: шаг «{step}» выполнен', at);
      case 'late': return tr('Заявка № {no}, «{process}»: прошёл срок шага «{step}»', at);
      case 'stuck': return t ? tr('Заявка № {no}, «{process}»: не получается шаг «{step}»', at) : tr('Заявка № {no}, «{process}»: остановилась, нужна помощь', at);
      default: return c.status === 'done' ? tr('Заявка № {no}, «{process}»: выполнена', at) : c.status === 'cancelled' ? tr('Заявка № {no}, «{process}»: отменена', at) : tr('Заявка № {no}, «{process}»: закрыта без результата', at);
    }
  };
  const lines = [say()];
  if (await isDetailed(db, c.processId, c.def)) lines.push(...(await details(db, c, await eyesFor(db, c, null))));
  return { text: lines.join('\n'), link: `/requests/${c.id}`, processId: c.processId };
}

// ——— Что в Телеграме решать нельзя ———

const CLOSED: Cap[] = ['users', 'teams', 'roles', 'settings', 'agents', 'motivation', 'payroll_prepare', 'payroll_approve'];
/**
 * Процесс платит зарплату или меняет людей и их права: здесь решают только в CRM.
 * Закрыт весь процесс, а не один шаг: иначе автор переставил бы подтверждение на шаг раньше, и защита бы молча исчезла.
 */
export async function closedHere(db: Db, def: ProcessDef, been: string[] = []): Promise<boolean> {
  const steps = allSteps(def.steps);
  const bases = steps.flatMap((s) => (s.kind === 'record' && s.op !== 'find' && s.baseId ? [s.baseId] : []));
  const spends = steps.flatMap((s) => (s.kind === 'money' && s.categoryId ? [s.categoryId] : []));
  if (bases.length && (await db`select 1 from bases where id = any(${bases}::uuid[]) and key in ('staff', 'salary')`).length) return true;
  if (spends.length && (await db`select 1 from categories where id = any(${spends}::uuid[]) and key = 'salary'`).length) return true;
  for (const s of steps) {
    if (s.kind === 'action') {
      const a = getAction(s.action);
      if (!a || CLOSED.includes(a.cap) || s.action.startsWith('payroll.')) return true;
    }
    if (s.kind !== 'subprocess' || !s.processId || been.includes(s.processId)) continue;
    const inner = await published(db, s.processId);
    if (inner && (await closedHere(db, inner.def, [...been, s.processId]))) return true;
  }
  return false;
}
