// Стена. Здесь одно место решает, что клиент видит: какие заявки его, какие поля и состояния открыты и какими словами. Остальные файлы кабинета берут всё отсюда.
import type { Fragment } from 'postgres';
import { coverValue, isCovered, isEmpty, isMasked, isSecretRef, kindOf, type FieldDef, type Json, type RowData, type SecretRef } from '@crm/shared/fields';
import { phrase, told, tr } from '@crm/shared/i18n';
import { STATE_IDS, type PortalFile, type PortalProcess, type PortalSettings, type PortalValue, type Show, type StateTone } from '@crm/shared/portal';
import type { ProcessDef, Step } from '@crm/shared/process';
import { isBooked, isSlot, isStay, sameSlot, type SlotRules, type StayRules } from '@crm/shared/slots';
import { ruled, showOutside } from '@crm/shared/sight';
import { allSteps, requestFields, trail } from '@crm/shared/tree';
import { loadFields } from '../../core/base-fields.ts';
import { missing } from '../../core/errors.ts';
import { companyToday } from '../../core/lang.ts';
import { loadBase, loadRow, rowTitle } from '../../core/rows.ts';
import { openRef } from '../../core/vault.ts';
import type { Db } from '../../db.ts';
import { loadDef } from '../engine/defs.ts';
import type { State } from '../engine/run.ts';
import { loadWorkdays, nextDate, type Workdays } from '../engine/time.ts';
import { Values } from '../engine/values.ts';
import { handOut } from '../guard/handout.ts';
import type { Client } from './session.ts';
import { seenAs, stepName } from './settings.ts';

export interface RequestRow {
  id: string;
  no: number;
  process_id: string;
  process_name: string;
  version: number;
  status: 'active' | 'done' | 'failed' | 'cancelled' | 'error';
  result: string | null;
  starter_id: string | null;
  team_id: string | null;
  row_id: string | null;
  dialog_id: string | null;
  data: RowData;
  steps: Record<string, RowData>;
  state: State;
  created_at: Date;
  /** Чья это заявка: строка из базы клиентов. */
  owner: string | null;
}
/**
 * Заявки этого клиента и людей его фирмы. Больше нигде условие не повторяется: список, одна заявка, документы, файлы и переписка берут его отсюда.
 * Заявка его, если началась с его строки, относится к его переписке или он стоит в поле, которое назвал администратор.
 */
export function mine(db: Db, c: Client): { where: Fragment } {
  const { processes } = c.settings;
  // Закрытую заявку администратор мог показывать не вечно. Пока по ней есть будущая запись на время, она остаётся на виду.
  const past = processes.filter((p) => p.closedDays !== null).map((p) => db`and not (r.process_id = ${p.id} and r.finished_at is not null and r.finished_at <= now() - make_interval(days => ${p.closedDays!}) and not exists (select 1 from slot_bookings b where b.request_id = r.id and (b.starts_at > now() or (b.from_day is not null and b.ends_at > now()))))`);
  const by = processes.filter((p) => p.by).map((p) => db`or (r.process_id = ${p.id} and r.data -> ${p.by!} ?| ${c.rowIds}::text[])`);
  return {
    where: db`(r.process_id = any(${processes.map((p) => p.id)}::uuid[]) and (r.row_id = any(${c.rowIds}::uuid[]) or exists (select 1 from dialogs d where d.id = r.dialog_id and d.row_id = any(${c.rowIds}::uuid[])) ${by.length ? by.reduce((a, b) => db`${a} ${b}`) : db``}) ${past.length ? past.reduce((a, b) => db`${a} ${b}`) : db``})`,
  };
}
const ownerSql = (db: Db, c: Client) => {
  const by = c.settings.processes.filter((p) => p.by).map((p) => db`when r.process_id = ${p.id} and jsonb_typeof(r.data -> ${p.by!}) = 'array' then r.data -> ${p.by!} ->> 0`);
  return db`case when r.row_id = any(${c.rowIds}::uuid[]) then r.row_id::text when exists (select 1 from dialogs d where d.id = r.dialog_id and d.row_id is not null) then (select d.row_id::text from dialogs d where d.id = r.dialog_id) ${by.length ? by.reduce((a, b) => db`${a} ${b}`) : db``} end`;
};
export async function requestsOf(db: Db, c: Client, o: { id?: string; closed?: boolean; before?: string; limit?: number } = {}): Promise<RequestRow[]> {
  return db<RequestRow[]>`select r.id, r.no, r.process_id, p.name as process_name, r.version, r.status, r.result, r.starter_id, r.team_id, r.row_id, r.dialog_id, r.data, r.steps, r.state, r.created_at, ${ownerSql(db, c)} as owner
    from requests r join processes p on p.id = r.process_id where ${mine(db, c).where}
    ${o.id ? db`and r.id = ${o.id}` : db``} ${o.closed === undefined ? db`` : o.closed ? db`and r.status not in ('active', 'error')` : db`and r.status in ('active', 'error')`} ${o.before ? db`and r.id < ${o.before}` : db``}
    order by r.id desc limit ${o.limit ?? 50}`;
}
/** Чужая заявка неотличима от несуществующей. */
export async function openRequest(db: Db, c: Client, id: string): Promise<{ r: RequestRow; p: PortalProcess; def: ProcessDef }> {
  const [r] = await requestsOf(db, c, { id, limit: 1 });
  if (!r) throw missing('Такой заявки нет');
  return { r, p: processOf(c.settings, r.process_id), def: await loadDef(db, r.process_id, r.version) };
}
export const processOf = (s: PortalSettings, id: string): PortalProcess => {
  const p = s.processes.find((x) => x.id === id);
  if (!p) throw missing('Такой заявки нет');
  return p;
};
export const isOpen = (r: Pick<RequestRow, 'status'>): boolean => r.status === 'active' || r.status === 'error';
/** Заявка другого человека из той же фирмы: что в ней открыто, решает settings.firm. */
export const isColleague = (c: Client, r: Pick<RequestRow, 'owner'>): boolean => !!r.owner && r.owner !== c.rowId;
export const mayAct = (c: Client, r: Pick<RequestRow, 'owner'>): boolean => !isColleague(c, r) || c.settings.firm.act;
export const mayOpenGoods = (c: Client, r: Pick<RequestRow, 'owner'>): boolean => !isColleague(c, r) || c.settings.firm.goods;
/** Может ли клиент сам отменить эту заявку: она открыта и стоит на одном из разрешённых шагов. */
export const mayDrop = (c: Client, r: RequestRow, p: PortalProcess, def: ProcessDef): boolean =>
  p.cancel && isOpen(r) && mayAct(c, r) && (!p.cancelSteps.length || (r.state.tokens ?? []).every((token) => (trail(def.steps, token.step) ?? []).some((place) => p.cancelSteps.includes(place.step.id))));
/** Почему заявку закрыли без результата. Только если администратор разрешил это читать. */
export async function reasonOf(db: Db, r: RequestRow, p: PortalProcess): Promise<string | null> {
  if (!p.reason || (r.status !== 'failed' && r.status !== 'cancelled')) return null;
  const [last] = await db<{ comment: string }[]>`select data ->> 'comment' as comment from request_log where request_id = ${r.id} and kind in ('rejected', 'finish', 'cancelled') and coalesce(data ->> 'comment', '') <> '' order by id desc limit 1`;
  return last?.comment ?? (r.status === 'failed' ? r.result : null);
}

// ——— Состояние ———

/** Свои слова для шага. Администратор мог оставить одни общие. */
const word = (p: PortalProcess, id: string) => (p.stateWords === 'simple' && !(id in STATE_IDS) ? undefined : p.states.find((s) => s.id === id)?.name);
const usual = (p: PortalProcess, id: keyof typeof STATE_IDS) => word(p, id) ?? tr(STATE_IDS[id]);
/**
 * Состояние словами для клиента. Что происходит внутри (ошибка шага, возврат, отказ с причиной), он не узнаёт:
 * для шага без своих слов стоит общее «В работе». Названия самих шагов он читает, только если администратор так решил.
 */
export function stateOf(r: RequestRow, p: PortalProcess, def: ProcessDef, waits: string | null): { state: string; tone: StateTone } {
  // Состояния не показывают: клиент знает только то, что его ответа ждут, иначе заявка встала бы.
  if (p.stateWords === 'none') return waits ? { state: usual(p, '@wait'), tone: 'wait' } : { state: '', tone: isOpen(r) ? 'work' : 'closed' };
  const named = p.stateWords === 'steps';
  if (r.status === 'cancelled') return { state: usual(p, '@cancelled'), tone: 'closed' };
  if (r.status === 'done' || r.status === 'failed') {
    // Чем закончилось, говорит шаг «Конец», на котором остановилась заявка.
    const end = allSteps(def.steps).find((s): s is Extract<Step, { kind: 'end' }> => s.kind === 'end' && s.label === r.result && (s.outcome === 'ok') === (r.status === 'done'));
    return { state: (end && word(p, end.id)) ?? (named && r.result ? r.result : usual(p, r.status === 'done' ? '@done' : '@failed')), tone: r.status === 'done' ? 'done' : 'closed' };
  }
  if (waits) return { state: word(p, waits) ?? usual(p, '@wait'), tone: 'wait' };
  for (const token of r.state.tokens ?? []) {
    // Сначала сам шаг, потом тот, внутри которого он стоит.
    for (const place of (trail(def.steps, token.step) ?? []).toReversed()) {
      const said = word(p, place.step.id);
      if (said) return { state: said, tone: 'work' };
    }
    const at = named ? trail(def.steps, token.step)?.at(-1)?.step : undefined;
    if (at) return { state: stepName(at), tone: 'work' };
  }
  return { state: usual(p, '@active'), tone: 'work' };
}

// ——— Имена ———

export const supportName = (s: PortalSettings): string => s.staffLabel || tr('Поддержка');
/** Как назвать сотрудников. Настоящее имя уходит клиенту, только если администратор это выбрал. */
export async function staffNames(db: Db, s: PortalSettings, ids: (string | null | undefined)[]): Promise<Map<string, string>> {
  const list = [...new Set(ids.filter((x): x is string => !!x))];
  if (!list.length || s.staff === 'hidden') return new Map(list.map((id) => [id, supportName(s)]));
  const found = await db<{ id: string; name: string | null }[]>`select u.id, ${s.staff === 'name' ? db`u.name` : db`(select r.name from user_roles x join roles r on r.id = x.role_id where x.user_id = u.id order by r.position, r.name limit 1)`} as name from users u where u.id = any(${list}::uuid[])`;
  return new Map(list.map((id) => [id, found.find((x) => x.id === id)?.name || supportName(s)]));
}
/** Названия строк базы клиентов: только людей этой же фирмы. */
export async function clientNames(db: Db, c: Client, ids: (string | null)[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const list = [...new Set(ids.filter((x): x is string => !!x && c.rowIds.includes(x)))];
  if (!list.length || !c.settings.baseId) return out;
  const base = await loadBase(db, c.settings.baseId);
  for (const id of list) out.set(id, rowTitle(base, await loadRow(db, id)));
  return out;
}

// ——— Значения ———

const subject = (db: Db, r: RequestRow, def: ProcessDef, workdays: Workdays) =>
  new Values({ db, def, no: r.no, starterId: r.starter_id, teamId: r.team_id, createdAt: r.created_at, rowId: r.row_id, data: r.data, steps: r.steps, me: { id: null, teamId: null }, workdays });

export const fileList = async (db: Db, ids: string[]): Promise<PortalFile[]> => {
  const found = ids.length ? await db<PortalFile[]>`select id, name, size from files where id = any(${ids}::uuid[])` : [];
  return ids.flatMap((id) => found.find((f) => f.id === id) ?? []);
};
const listed = (v: Json | undefined): string[] => (Array.isArray(v) ? v.map(String) : isEmpty(v) ? [] : [String(v)]);

export interface ClientField {
  f: FieldDef;
  name: string;
  show: Show;
  /** Клиент знает только то, что поле заполнено. */
  filled: boolean;
}
/**
 * Поля заявки, которые видит клиент. Их выбирает администратор кабинета, а правило самого поля в процессе может закрыть сильнее
 * или добавить поле, которое автор процесса открыл клиенту сам.
 */
export function clientFields(p: PortalProcess, def: ProcessDef): ClientField[] {
  const { fields, taken } = ruled(def);
  const put = (f: FieldDef, name: string, level: string, show: Show): ClientField[] => (level === 'none' ? [] : [level === 'full' ? { f, name, show, filled: false } : { f: { ...f, mask: f.mask ?? 0 }, name, show: 'dots', filled: level === 'filled' }]);
  const chosen = p.fields.flatMap((x) => {
    const f = fields.find((y) => y.id === x.id);
    if (!f) return [];
    const said = showOutside(f.see, 'client');
    return put(f, x.name || f.name, said ?? (f.see && x.show === 'same' ? f.see.rest : 'full'), said && x.show === 'same' ? 'full' : x.show);
  });
  const more = fields.filter((f) => !taken.has(f.id) && !p.fields.some((x) => x.id === f.id)).flatMap((f) => put(f, f.name, showOutside(f.see, 'client') ?? 'none', 'full'));
  return [...chosen, ...more];
}

/** Значение, готовое к показу. Наружу уходит текст, а не id: по id можно было бы узнать, что ещё есть в системе. null: показывать нечего. */
async function shown(db: Db, s: PortalSettings, values: Values, own: FieldDef, show: Show, name: string, value: Json | undefined, data: RowData): Promise<PortalValue | null> {
  if (isEmpty(value) || own.type === 'secret') return null;
  const f = { ...seenAs(own, show), see: undefined } as FieldDef;
  if (isMasked(f)) return { name, kind: 'text', text: String(coverValue(f, value)) };
  // Дату, сумму или файл частью не покажешь: видно только, что значение есть.
  if (show === 'dots') return { name, kind: 'text', text: '•••' };
  const kind = kindOf(f);
  if (kind === 'file') {
    const files = await fileList(db, listed(value));
    return files.length ? { name, kind: 'file', text: files.map((x) => x.name).join(', '), files } : null;
  }
  if (kind === 'user') {
    const ids = listed(value);
    const names = await staffNames(db, s, ids);
    return { name, kind: 'text', text: [...new Set(ids.map((id) => names.get(id)!))].join(', ') };
  }
  // Дату и время переводит браузер: у клиента может быть другой часовой пояс.
  if (kind === 'datetime' || kind === 'date' || kind === 'url') return { name, kind: isSlot(f) ? 'booking' : kind, text: String(value) };
  return { name, kind: kind === 'long' ? 'long' : 'text', text: await values.text({ field: f, value, data }) };
}

/** Записи закрытой заявки больше нет: её отменили, или сотрудник убрал строку. В самой заявке прежнее время остаётся, но верить ему нельзя. */
const slotGone = (r: RequestRow, f: FieldDef, booked: { request_field: string }[]): boolean => {
  const by = f.slot?.by ?? f.stay?.by;
  return isBooked(f) && !isOpen(r) && !isEmpty(r.data[f.id]) && (isStay(f) ? String(r.data[f.stay!.until] ?? '') > companyToday() : new Date(String(r.data[f.id])).getTime() > Date.now())
    && (!by || !isEmpty(r.data[by])) && !booked.some((b) => b.request_field === f.id);
};
/** Правила записи или брони, как бы поле ни взяло их из базы. */
export async function rulesOf(db: Db, f: FieldDef | undefined): Promise<Pick<SlotRules & StayRules, 'choose' | 'cancel' | 'turn'> | null> {
  if (!f || !isBooked(f)) return null;
  const own = f.slot ?? f.stay!;
  if (!own.same) return own as SlotRules & StayRules;
  const { baseId, fieldId } = sameSlot(own.same);
  const base = (await loadFields(db, baseId)).find((x) => x.id === fieldId);
  return ((f.slot ? base?.slot : base?.stay) ?? null) as (SlotRules & StayRules) | null;
}
/** Дни, о которых говорят человеку: последний день, а не тот, с которого место свободно. */
export const daysOf = (b: { from_day: string | null; free_day: string | null }, rules: { turn?: boolean } | null) => (b.from_day ? { from: b.from_day, until: rules?.turn === false ? nextDate(b.free_day!, -1) : b.free_day! } : undefined);
export const bookingGone = (r: RequestRow, def: ProcessDef, booked: { request_field: string }[]): boolean => requestFields(def).some((f) => slotGone(r, f, booked));

/** Секрет, который автор процесса решил показать клиенту. Первый показ остаётся в истории заявки. */
async function secretFor(db: Db, requestId: string, name: string, ref: SecretRef): Promise<string> {
  const text = await openRef(db, ref);
  if (await handOut(db, requestId, { sealedId: ref.secret, field: name, way: 'page' })) {
    const said = phrase('«{field}» показано клиенту в кабинете', { field: name });
    await db`insert into request_log (request_id, kind, text, phrase) values (${requestId}, 'handout', ${told(said)}, ${db.json(said as never)})`;
  }
  return text;
}
/** Видимые поля заявки в порядке, который задал администратор. */
export async function requestValues(db: Db, c: Client, r: RequestRow, p: PortalProcess, def: ProcessDef): Promise<PortalValue[]> {
  const all = requestFields(def);
  const values = subject(db, r, def, await loadWorkdays(db));
  const list = clientFields(p, def);
  // Запись могли перенести: настоящее время знает занятость, а не ответ в форме.
  const moved = all.some(isBooked) ? await db<{ request_field: string; starts_at: Date; from_day: string | null; free_day: string | null }[]>`select request_field, starts_at, from_day, free_day from slot_bookings where request_id = ${r.id}` : [];
  const gone = new Set(all.filter((f) => slotGone(r, f, moved)).flatMap((f) => [f.id, ...(f.stay ? [f.stay.until] : [])]));
  const now = new Map<string, string>();
  for (const m of moved) {
    const f = all.find((x) => x.id === m.request_field);
    if (f && isSlot(f)) now.set(f.id, m.starts_at.toISOString());
    const days = f?.stay && daysOf(m, await rulesOf(db, f));
    if (days) now.set(f!.id, days.from).set(f!.stay!.until, days.until);
  }
  const out: PortalValue[] = [];
  for (const { f, name, show, filled } of list) {
    if (gone.has(f.id)) continue;
    const value = now.get(f.id) ?? r.data[f.id];
    if (filled || f.type === 'secret') {
      if (!isEmpty(value)) out.push({ name, kind: 'text', text: filled ? tr('Заполнено') : show === 'full' && isSecretRef(value) ? await secretFor(db, r.id, name, value) : '•••' });
      continue;
    }
    const v = await shown(db, c.settings, values, f, show, name, value, r.data);
    if (v) out.push(v);
  }
  return out;
}
/** Одно-два коротких значения для списка: по ним заявку узнают. */
export async function requestBrief(db: Db, r: RequestRow, p: PortalProcess, def: ProcessDef, workdays: Workdays): Promise<string> {
  const values = subject(db, r, def, workdays);
  const out: string[] = [];
  for (const { f, show } of clientFields(p, def)) {
    // Время показывает само приложение, а за именами пришлось бы ходить в базу для каждой строки списка.
    if (f.pick || show === 'dots' || isCovered(f) || !['text', 'long', 'number', 'money', 'list', 'multi', 'phone', 'email'].includes(kindOf(f)) || isEmpty(r.data[f.id])) continue;
    out.push((await values.text({ field: { ...f, see: undefined } as FieldDef, value: r.data[f.id], data: r.data })).replace(/\s+/g, ' ').slice(0, 80));
    if (out.length === 2) break;
  }
  return out.join(', ');
}
/** Значения карточки самого клиента. */
export async function profileValues(db: Db, c: Client, fields: FieldDef[], data: RowData): Promise<(PortalValue & { id: string })[]> {
  const values = new Values({ db, def: { form: fields, steps: [], start: { kind: 'button' } } as unknown as ProcessDef, no: null, starterId: null, teamId: null, createdAt: new Date(), rowId: null, data, steps: {}, me: { id: null, teamId: null }, workdays: await loadWorkdays(db) });
  const out: (PortalValue & { id: string })[] = [];
  for (const x of c.settings.profile) {
    const f = fields.find((y) => y.id === x.id);
    const v = f && (await shown(db, c.settings, values, f, x.show, x.name || f.name, data[f.id], data));
    if (f) out.push({ id: f.id, ...(v ?? { name: x.name || f.name, kind: 'text', text: '' }) });
  }
  return out;
}
