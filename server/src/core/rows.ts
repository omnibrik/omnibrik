// Единственный путь записи в строки баз: здесь проверка значений, формулы, история и события.
// Права проверяет вызывающий код (needBase), потому что процессы пишут в базы от имени системы.
import { calc, ExprError } from '@crm/shared/expr';
import { movingFormulas } from '@crm/shared/formula';
import { coverValue, fieldStates, isComputed, isEmpty, isGathered, isSecretRef, kindOf, ownerFieldOf, parseValue, toHuman, type FieldDef, type FieldStates, type Json, type RowData } from '@crm/shared/fields';
import { answered, unansweredText } from '@crm/shared/choose';
import { tr } from '@crm/shared/i18n';
import { currencyOf, rescale, toMinor } from '@crm/shared/money';
import { bookedWith, isBooked } from '@crm/shared/slots';
import type { Db } from '../db.ts';
import { loadFields, toField, toRow, type RowRecord } from './base-fields.ts';
import { holdChosen, initials, limited, needChosen, refusals, rowLooks } from './choose.ts';
import { AppError, bad, conflict, missing } from './errors.ts';
import { emit, on } from './events.ts';
import { exprEnv } from './rates.ts';
import { dependents, gather, putGathered, ROLLUP_BATCH, touched, type Cause, type Change, type RollupEvent } from './rollup.ts';
import { secretPrint } from './security.ts';
import { bookable, claimSlots, dropSlots, keepSlots, serviceChanged, type SlotOwner } from './slots.ts';
import { dropSecrets, hideSecrets, keepSecrets, type Pending } from './vault.ts';

export interface BaseRecord {
  id: string;
  key: string | null;
  name: string;
  icon: string;
  about: string;
  titleField: string | null;
  fields: FieldDef[];
  /** По каким полям искать похожую строку при добавлении. null: по телефонам и почте. */
  doubles: string[] | null;
}
/** Кто меняет строку: сотрудник, заявка или оба. */
export interface Source {
  userId: string | null;
  requestId?: string | null;
  /** Глубина цепочки запусков, чтобы процессы не запускали друг друга бесконечно. */
  depth?: number;
  /** Не запускать процессы по этой записи. */
  silent?: boolean;
  /** Пишется пачка: вызывающий один раз сам шлёт push 'rows:<baseId>', чтобы экраны не обновлялись на каждую строку. */
  batch?: boolean;
  /** Движок переносит секреты между строками и заявками ссылками. Человеку это нельзя: чужая ссылка открыла бы чужой секрет. */
  secrets?: boolean;
  /** Значения пришли из ответа ИИ, который сотрудник не подтвердил: процесс, который запустит эта запись, должен об этом знать. */
  ai?: boolean;
  /** Много строк одной базы подряд в одной транзакции: holdBatch. */
  held?: Held;
  /** Почему строку удаляют. */
  reason?: string;
  /** Значения переезжают из другой строки этой же базы: их уже выбирали, и второй раз условие выбора не проверяется. */
  moved?: boolean;
  /** Пишется много строк: кому они достались, складывается сюда, а вызывающий сам шлёт каждому одно уведомление через tellOwners. */
  given?: Given[];
}
export interface Given {
  ownerId: string;
  rowId: string;
}
/** База, которую заняли до конца транзакции. Её поля и всё, что из них посчитано, до тех пор никто не поменяет, и читать их для каждой строки незачем. */
export interface Held {
  baseId: string;
  fields: FieldDef[];
  linked: Awaited<ReturnType<typeof dependents>>;
}
export async function holdBatch(db: Db, baseId: string): Promise<Held> {
  await holdBase(db, baseId);
  return { baseId, fields: await loadFields(db, baseId), linked: await dependents(db, baseId) };
}
/** Событие очереди 'row'. По нему движок запускает процессы. */
export interface RowEvent {
  rowId: string;
  baseId: string;
  event: 'create' | 'change' | 'delete';
  before: RowData | null;
  after: RowData | null;
  userId: string | null;
  requestId: string | null;
  depth: number;
  ai?: boolean;
}

export { loadFields, toField, toRow };
export type { RowRecord };
export async function loadBase(db: Db, idOrKey: string): Promise<BaseRecord> {
  const [b] = await db`select * from bases where archived_at is null and (id::text = ${idOrKey} or key = ${idOrKey})`;
  if (!b) throw missing('Такой базы нет');
  return { id: b.id, key: b.key, name: b.name, icon: b.icon, about: b.about, titleField: b.title_field, fields: await loadFields(db, b.id), doubles: b.doubles };
}
/**
 * Не даёт менять поля базы, пока пишется строка. Структуру меняют под for update той же записи.
 * Кто сам блокирует строку до updateRow, сначала вызывает holdBase, иначе возможна взаимная блокировка.
 */
export async function holdBase(db: Db, baseId: string): Promise<void> {
  await db`select 1 from bases where id = ${baseId} for key share`;
}
export async function loadRow(db: Db, id: string, lock = false): Promise<RowRecord> {
  const [r] = await db`select * from rows where id = ${id} and deleted_at is null ${lock ? db`for update` : db``}`;
  if (!r) throw missing('Такой строки нет');
  return toRow(r);
}

/**
 * Проверяет введённые значения. Незнакомые поля отбрасывает, ошибки собирает по всем полям сразу.
 * current: уже сохранённые значения. По ним узнаётся валюта суммы, если её не прислали заново.
 */
export function cleanData(fields: FieldDef[], raw: RowData, current: RowData = {}, secrets = false): RowData {
  const out: RowData = {};
  const errors: Record<string, string> = {};
  // Валюты раньше сумм: от них зависит точность записи.
  for (const f of fields.toSorted((a, b) => Number(b.type === 'currency') - Number(a.type === 'currency'))) {
    if (!(f.id in raw) || isComputed(f)) continue;
    if (secrets && f.type === 'secret' && isSecretRef(raw[f.id])) {
      out[f.id] = raw[f.id];
      continue;
    }
    const r = parseValue(f, raw[f.id], { ...current, ...out });
    if (!r.ok) errors[f.id] = r.error;
    else out[f.id] = r.value ?? null;
  }
  if (Object.keys(errors).length) throw bad('Проверьте заполнение полей', errors);
  return out;
}
/** Проверяет новые значения и накладывает на сохранённые. Если сменили только валюту, 1500,50 остаётся 1500,50. */
export function mergeData(fields: FieldDef[], before: RowData, raw: RowData, secrets = false): { clean: RowData; data: RowData } {
  const clean = cleanData(fields, raw, before, secrets);
  const data = { ...before, ...clean };
  for (const f of fields) {
    const old = before[f.id];
    if (f.type !== 'money' || !f.currencyField || f.id in clean || !(f.currencyField in clean) || typeof old !== 'number') continue;
    data[f.id] = rescale(old, currencyOf(f, before), currencyOf(f, data));
  }
  return { clean, data };
}
/** states: какие поля обязательны при этих значениях. Нужны, когда условия полей зависят не только от fields и data. */
export function requireData(fields: FieldDef[], data: RowData, states: FieldStates = fieldStates(fields, data)): void {
  const list = fields.filter((f) => states.required.has(f.id) && !answered(f, data[f.id]));
  if (list.length) throw bad(list.every((f) => !isEmpty(data[f.id])) ? tr('Поле «{name}»: подходит только «Да»', { name: list[0].name }) : 'Заполните обязательные поля', Object.fromEntries(list.map((f) => [f.id, unansweredText(f, data[f.id])])));
}

/** Проверяет, что выбранные строки и сотрудники подходят под условия полей, и держит эти строки до конца транзакции. */
export async function checkChosen(db: Db, fields: FieldDef[], list: { before: RowData; data: RowData; ownerId?: string | null; teamId?: string | null; auto?: string[] }[], source: Source): Promise<void> {
  if (source.moved || !fields.some(limited)) return;
  const who = { id: source.userId };
  const looks = await rowLooks(db, fields, list, who);
  for (const one of await refusals(db, list.map((x, i) => ({ fields, before: x.before, data: x.data, look: looks[i], who, auto: x.auto })), freshRows, 'row')) needChosen(one);
}

/** Занимает выбранное время. Строки, которые потом проверит checkChosen, берутся под замок раньше места: в этом же порядке идёт форма. auto: что в строку поставила сама система. */
async function takeSlots(db: Db, source: Source, o: { fields: FieldDef[]; before: RowData; data: RowData; owner: SlotOwner }) {
  if (!source.moved && o.fields.some(isBooked)) await holdChosen(db, o.fields, o.before, o.data);
  const done = await claimSlots(db, { ...o, outside: false });
  return { ...done, auto: done.data === o.data ? [] : o.fields.map((f) => f.id).filter((id) => done.data[id] !== o.data[id]) };
}

/** Пересчитывает формулы. Ошибка в формуле даёт пустое значение, а не срывает запись. only: считать только эти, у остальных берётся сохранённое. */
export function withFormulas(fields: FieldDef[], data: RowData, only?: Set<string>): RowData {
  const out = { ...data };
  const done = new Set<string>();
  const visit = (f: FieldDef, stack: string[]): void => {
    if (done.has(f.id) || stack.includes(f.id)) return;
    let result: Json = null;
    try {
      result = calc(f.expr ?? '', (ref) => {
        const g = fields.find((x) => x.id === ref);
        if (g?.type === 'formula' && (!only || only.has(g.id))) visit(g, [...stack, f.id]);
        return toHuman(g, out[ref], out);
      }, undefined, exprEnv);
      if (f.resultType === 'money' && typeof result === 'number') result = toMinor(result, currencyOf(f, out));
    } catch (e) {
      if (!(e instanceof ExprError)) throw e;
    }
    if (isEmpty(result) || (typeof result === 'number' && !Number.isFinite(result))) delete out[f.id];
    else out[f.id] = result;
    done.add(f.id);
  };
  for (const f of fields) if (f.type === 'formula' && (!only || only.has(f.id))) visit(f, []);
  return out;
}

const compact = (data: RowData): RowData => Object.fromEntries(Object.entries(data).filter(([, v]) => !isEmpty(v)));

/** Считает формулы и отбрасывает значения, присланные в скрытые условием поля. Сохранённое там раньше остаётся. */
export function settleData(fields: FieldDef[], before: RowData, wanted: RowData): { data: RowData; states: FieldStates } {
  let data = withFormulas(fields, wanted);
  for (;;) {
    const states = fieldStates(fields, data);
    const extra = fields.filter((f) => !isComputed(f) && states.hidden.has(f.id) && JSON.stringify(data[f.id] ?? null) !== JSON.stringify(before[f.id] ?? null));
    if (!extra.length) return { data: compact(data), states };
    // Без этих значений формулы и другие условия могут дать новый ответ, поэтому считаем ещё раз.
    data = withFormulas(fields, { ...data, ...Object.fromEntries(extra.map((f) => [f.id, before[f.id] ?? null])) });
  }
}

/**
 * То же, но вместе со сводными полями. id null: строка новая. У сохранённой пересчитываются только поля, у которых сменилась своя связь:
 * остальные считает событие, когда меняются сами связанные строки.
 */
async function settle(db: Db, fields: FieldDef[], id: string | null, before: RowData, wanted: RowData, clear: string[] = []): Promise<{ data: RowData; states: FieldStates }> {
  const list = fields.filter(isGathered);
  // Поле, которое велели очистить, прежнего значения не вернёт, даже если скрыто условием.
  const kept = clear.length ? Object.fromEntries(Object.entries(before).filter(([k]) => !clear.includes(k))) : before;
  if (!list.length) return settleData(fields, kept, wanted);
  const moved = (data: RowData, old: RowData) => new Set(list.filter((f) => (f.back ? id === null : id === null || JSON.stringify(data[f.via!] ?? null) !== JSON.stringify(old[f.via!] ?? null))).map((f) => f.id));
  const fill = async (data: RowData, only: Set<string>) => (only.size ? putGathered(data, (await gather(db, fields, [{ id: null, data }], only))[0]) : data);
  const first = settleData(fields, kept, await fill(wanted, moved(wanted, before)));
  // Поле-связь могло оказаться скрытым по условию, и тогда в нём осталось прежнее значение.
  const again = new Set(list.filter((f) => !f.back && JSON.stringify(first.data[f.via!] ?? null) !== JSON.stringify(wanted[f.via!] ?? null)).map((f) => f.id));
  return again.size ? settleData(fields, kept, await fill(first.data, again)) : first;
}

/** Замок по отпечатку секрета и строка, в которой уже стоит такой же. */
async function secretTwin(db: Db, fieldId: string, prints: Buffer[], selfId: string | null): Promise<number | null> {
  const keys = prints.map((p) => `${fieldId}:${p.toString('hex')}`).sort();
  await db`select pg_advisory_xact_lock(hashtextextended(k, 0)) from (select k from unnest(${keys}::text[]) with ordinality t(k, i) order by i) x`;
  const [twin] = await db<{ no: number }[]>`select r.no from sealed_values v join rows r on r.id = v.row_id and r.deleted_at is null
    where v.field_id = ${fieldId} and v.dropped_at is null and v.print = any(${prints}::bytea[]) and r.id is distinct from ${selfId} limit 1`;
  return twin?.no ?? null;
}

/** pending: секреты, которые ещё не записаны. Для них повтор ищется по отпечатку. */
async function checkUnique(db: Db, baseId: string, fields: FieldDef[], data: RowData, selfId: string | null, changed: (id: string) => boolean, pending: Pending[] = []) {
  for (const f of fields) {
    if (!f.unique || isEmpty(data[f.id]) || !changed(f.id)) continue;
    if (f.type === 'secret') {
      const fresh = pending.find((p) => p.fieldId === f.id);
      const ref = data[f.id];
      const prints = fresh ? [fresh.print] : isSecretRef(ref) ? (await db<{ print: Buffer }[]>`select print from sealed_values where id = ${ref.secret}`).map((x) => x.print) : [secretPrint(String(ref))];
      const no = prints.length ? await secretTwin(db, f.id, prints, selfId) : null;
      if (no !== null) throw new AppError(409, 'duplicate', tr('Поле «{name}»: такое значение уже есть в строке № {no}', { name: f.name, no }), { [f.id]: tr('Уже есть в строке № {no}', { no }) });
      continue;
    }
    // Блокировка по значению: две одновременные записи не создадут дубль.
    await db`select pg_advisory_xact_lock(hashtextextended(${`${f.id}:${JSON.stringify(data[f.id])}`}, 0))`;
    const [twin] = await db<{ no: number }[]>`select no from rows where base_id = ${baseId} and deleted_at is null
      and data @> ${db.json({ [f.id]: data[f.id] } as never)} and id is distinct from ${selfId} limit 1`;
    if (twin) throw new AppError(409, 'duplicate', tr('Поле «{name}»: такое значение уже есть в строке № {no}', { name: f.name, no: twin.no }), { [f.id]: tr('Уже есть в строке № {no}', { no: twin.no }) });
  }
}

/** Сводные поля в историю не пишутся: их меняют чужие строки, а значение, которое там потом скроют, осталось бы здесь. */
const gathered = (fields: FieldDef[]) => fields.filter(isGathered).map((f) => f.id);
async function record(db: Db, fields: FieldDef[], row: RowRecord, event: 'create' | 'change' | 'delete' | 'restore' | 'import', before: RowData | null, source: Source, moved: Record<string, [Json, Json]> = {}) {
  const after = event === 'delete' ? null : row.data;
  const skip = gathered(fields);
  const keys = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})].filter((k) => !skip.includes(k)));
  const changes = Object.fromEntries([...keys].filter((k) => JSON.stringify(before?.[k] ?? null) !== JSON.stringify(after?.[k] ?? null)).map((k) => [k, [before?.[k] ?? null, after?.[k] ?? null]]));
  await db`insert into row_history (row_id, user_id, request_id, event, changes, reason)
    values (${row.id}, ${source.userId}, ${source.requestId ?? null}, ${event}, ${db.json((event === 'delete' ? {} : { ...changes, ...moved }) as never)}, ${(event === 'delete' && source.reason) || null})`;
  const payload: RowEvent = {
    rowId: row.id, baseId: row.baseId, event: event === 'delete' ? 'delete' : event === 'change' ? 'change' : 'create',
    before, after, userId: source.userId, requestId: source.requestId ?? null, depth: source.depth ?? 0, ...(source.ai ? { ai: true } : {}),
  };
  if (!source.silent) await emit(db, 'row', payload);
  if (!source.batch) await emit(db, 'push', { userIds: 'all', topic: `rows:${row.baseId}` });
  await touched(db, row.baseId, [{ id: row.id, before: event === 'change' || event === 'delete' ? before : null, after, system: ['@updated', ...Object.keys(moved)], fresh: event === 'create' }], causeOf(source), undefined, source.held?.baseId === row.baseId ? source.held.linked : undefined);
}
export const causeOf = (s: Source): Cause => ({ userId: s.userId, requestId: s.requestId ?? null, depth: s.depth ?? 0, silent: !!s.silent, ...(s.ai ? { ai: true } : {}) });

interface Owner {
  ownerId?: string | null;
  teamId?: string | null;
  /** Строку отдаёт процесс: сотрудник узнаёт об этом. */
  given?: boolean;
}
/** Событие очереди 'row_owner': эти строки базы достались сотруднику. */
export interface OwnerEvent {
  baseId: string;
  ownerId: string;
  rowIds: string[];
}
/**
 * Кто отвечает за строку после записи. Есть поле «Он и отвечает за строку»: ответственный следует за ним, а команда строки за ответственным.
 * now: кто отвечал бы без этого поля, named: кого назвали вместе с правкой. people: команды сотрудников из таких полей.
 */
function ownerAfter(lead: FieldDef | undefined, before: RowData, data: RowData, now: { ownerId: string | null; teamId: string | null }, named: Owner, people: Map<string, string | null>): { ownerId: string | null; teamId: string | null } {
  const said = { ownerId: named.ownerId === undefined ? now.ownerId : named.ownerId, teamId: named.teamId === undefined ? now.teamId : named.teamId };
  const [old, next] = lead ? [before[lead.id] ?? null, data[lead.id] ?? null] : [null, null];
  if (!lead || (old === next && said.ownerId === now.ownerId)) return said;
  if (isEmpty(next)) return old === next ? said : { ...said, ownerId: named.ownerId ?? null };
  const id = String(next);
  // Человека с таким номером нет: ответственным он стать не может.
  if (!people.has(id)) return said;
  return { ownerId: id, teamId: named.teamId !== undefined ? named.teamId : id === now.ownerId ? now.teamId : (people.get(id) ?? now.teamId) };
}
async function teamsOf(db: Db, lead: FieldDef | undefined, list: RowData[]): Promise<Map<string, string | null>> {
  const ids = lead ? [...new Set(list.flatMap((d) => (typeof d[lead.id] === 'string' ? [d[lead.id] as string] : [])))] : [];
  return new Map(ids.length ? (await db<{ id: string; team_id: string | null }[]>`select id, team_id from users where id::text = any(${ids})`).map((u) => [u.id, u.team_id]) : []);
}
async function tellOwner(db: Db, row: RowRecord, source: Source, told: boolean): Promise<void> {
  if (!told || !row.ownerId || row.ownerId === source.userId || source.moved) return;
  if (source.given) source.given.push({ ownerId: row.ownerId, rowId: row.id });
  else if (!source.batch && !source.silent) await tellOwners(db, row.baseId, [{ ownerId: row.ownerId, rowId: row.id }]);
}
/** Каждому, кому достались строки, уходит одно уведомление, сколько бы их ни было. */
export async function tellOwners(db: Db, baseId: string, list: Given[]): Promise<void> {
  for (const [ownerId, rows] of Map.groupBy(list, (x) => x.ownerId)) await emit(db, 'row_owner', { baseId, ownerId, rowIds: [...new Set(rows.map((x) => x.rowId))] } satisfies OwnerEvent);
}

/** db должен быть транзакцией: строка, история и событие пишутся вместе. */
export async function createRow(db: Db, baseId: string, raw: RowData, source: Source, extra: Owner = {}): Promise<RowRecord> {
  await holdBase(db, baseId);
  const fields = await loadFields(db, baseId);
  const start = source.moved ? {} : (await initials(db, fields, { id: source.userId }))(raw);
  const { data: wanted, states } = await settle(db, fields, null, {}, cleanData(fields, { ...start, ...raw }, {}, source.secrets));
  requireData(fields, wanted, states);
  const { data: plain, claims, auto } = await takeSlots(db, source, { fields, before: {}, data: wanted, owner: { requestId: source.requestId, newRow: true } });
  const lead = ownerFieldOf(fields);
  const who = ownerAfter(lead, {}, plain, { ownerId: extra.ownerId ?? null, teamId: extra.teamId ?? null }, {}, await teamsOf(db, lead, [plain]));
  await checkChosen(db, fields, [{ before: {}, data: plain, ...who, auto }], source);
  const { data, pending } = await hideSecrets(db, fields, {}, plain, source.secrets);
  await checkUnique(db, baseId, fields, data, null, () => true, pending);
  const [n] = await db<{ no: number }[]>`update bases set next_no = next_no + 1 where id = ${baseId} and archived_at is null returning next_no - 1 as no`;
  if (!n) throw missing('Такой базы нет');
  const [r] = await db`insert into rows (base_id, no, data, owner_id, team_id, created_by)
    values (${baseId}, ${n.no}, ${db.json(data as never)}, ${who.ownerId}, ${who.teamId}, ${source.userId}) returning *`;
  const row = toRow(r);
  await keepSecrets(db, pending.map((x) => ({ ...x, rowId: row.id })));
  await keepSlots(db, { fields, before: {}, data, owner: { rowId: row.id } }, claims);
  await record(db, fields, row, 'create', null, source);
  await tellOwner(db, row, source, extra.given || (!!lead && !isEmpty(data[lead.id])));
  return row;
}

/**
 * Много новых строк одной пачкой: для импорта. Значения уже разобраны, дубли уникальных полей проверяются как обычно.
 * События о строках растягиваются по времени (spread: сдвиг в секундах), чтобы не задерживать события других людей.
 */
export async function createRows(db: Db, baseId: string, list: RowData[], source: Source, extra: { ownerId?: string | null; teamId?: string | null; spread?: number } = {}): Promise<{ id: string; no: number }[]> {
  if (!list.length) return [];
  await holdBase(db, baseId);
  const fields = await loadFields(db, baseId);
  const made: { data: RowData; pending: Pending[] }[] = [];
  const start = await initials(db, fields, { id: source.userId });
  const clean = list.map((raw) => cleanData(fields, { ...start(raw), ...raw }, {}, source.secrets));
  const sums = await gather(db, fields, clean.map((data) => ({ id: null, data })));
  for (const [i, wanted] of clean.entries()) {
    let { data, states } = settleData(fields, {}, putGathered(wanted, sums[i]));
    if (fields.some((f) => isGathered(f) && !f.back && JSON.stringify(data[f.via!] ?? null) !== JSON.stringify(wanted[f.via!] ?? null))) ({ data, states } = await settle(db, fields, null, {}, wanted));
    requireData(fields, data, states);
    made.push(await hideSecrets(db, fields, {}, data, source.secrets));
  }
  const ready = made.map((x) => x.data);
  const lead = ownerFieldOf(fields);
  const people = await teamsOf(db, lead, ready);
  const who = ready.map((data) => ownerAfter(lead, {}, data, { ownerId: extra.ownerId ?? null, teamId: extra.teamId ?? null }, {}, people));
  await checkChosen(db, fields, ready.map((data, i) => ({ before: {}, data, ...who[i] })), source);
  for (const f of fields.filter((x) => x.unique && x.type === 'secret')) {
    const prints = made.flatMap((x) => x.pending.filter((p) => p.fieldId === f.id).map((p) => p.print));
    if (new Set(prints.map((p) => p.toString('hex'))).size < prints.length) throw new AppError(409, 'duplicate', tr('Поле «{name}»: значение повторяется', { name: f.name }));
    const no = prints.length ? await secretTwin(db, f.id, prints, null) : null;
    if (no !== null) throw new AppError(409, 'duplicate', tr('Поле «{name}»: такое значение уже есть в строке № {no}', { name: f.name, no }));
  }
  for (const f of fields.filter((x) => x.unique && x.type !== 'secret')) {
    const values = ready.map((d) => d[f.id]).filter((v) => !isEmpty(v));
    if (new Set(values.map((v) => JSON.stringify(v))).size < values.length) throw new AppError(409, 'duplicate', tr('Поле «{name}»: значение повторяется', { name: f.name }));
    // Замки берутся в одном порядке, чтобы два импорта не ждали друг друга по кругу.
    const keys = values.map((v) => `${f.id}:${JSON.stringify(v)}`).sort();
    await db`select pg_advisory_xact_lock(hashtextextended(k, 0)) from (select k from unnest(${keys}::text[]) with ordinality t(k, i) order by i) x`;
    const [twin] = await db<{ no: number }[]>`select r.no from unnest(${values.map((v) => JSON.stringify({ [f.id]: v }))}::text[]) v
      join rows r on r.base_id = ${baseId} and r.deleted_at is null and r.data @> v::jsonb limit 1`;
    if (twin) throw new AppError(409, 'duplicate', tr('Поле «{name}»: такое значение уже есть в строке № {no}', { name: f.name, no: twin.no }));
  }
  const [n] = await db<{ no: number }[]>`update bases set next_no = next_no + ${list.length} where id = ${baseId} and archived_at is null returning next_no - ${list.length} as no`;
  if (!n) throw missing('Такой базы нет');
  const saved = await db<{ id: string; no: number }[]>`
    insert into rows (base_id, no, data, owner_id, team_id, created_by)
    select ${baseId}, ${n.no}::bigint + i - 1, d::jsonb, o, g, ${source.userId}
    from unnest(${ready.map((d) => JSON.stringify(d))}::text[], ${who.map((x) => x.ownerId)}::uuid[], ${who.map((x) => x.teamId)}::uuid[]) with ordinality t(d, o, g, i) returning id, no`;
  const byNo = saved.toSorted((a, b) => a.no - b.no);
  const ids = byNo.map((r) => r.id);
  await keepSecrets(db, made.flatMap((x, i) => x.pending.map((p) => ({ ...p, rowId: ids[i] }))));
  await db`insert into row_history (row_id, user_id, request_id, event, changes)
    select id, ${source.userId}, ${source.requestId ?? null}, 'import', (select coalesce(jsonb_object_agg(key, jsonb_build_array(null, value)), '{}') from jsonb_each(data - ${gathered(fields)}::text[])) from rows where id = any(${ids}::uuid[])`;
  if (!source.silent) {
    const events = byNo.map((r, i): RowEvent => ({ rowId: r.id, baseId, event: 'create', before: null, after: ready[i], userId: source.userId, requestId: source.requestId ?? null, depth: source.depth ?? 0 }));
    await db`insert into outbox (kind, payload, run_at) select 'row', e::jsonb, now() + make_interval(secs => ${extra.spread ?? 0}) from unnest(${events.map((e) => JSON.stringify(e))}::text[]) e`;
    await db`select pg_notify('outbox', '')`;
  }
  // Запись на время занимается и при переносе из таблицы. «К кому» здесь не подбирается: строка уже записана такой, какой её прислали.
  for (const f of fields.filter(isBooked)) {
    const near = fields.filter((x) => x === f || (bookedWith(f).includes(x.id) && !isBooked(x)));
    for (const [i, r] of byNo.entries()) {
      if (!bookable(f, ready[i])) continue;
      const o = { fields: near, before: {}, data: ready[i], owner: { rowId: r.id, requestId: source.requestId } };
      await keepSlots(db, o, (await claimSlots(db, { ...o, outside: false, settled: true })).claims);
    }
  }
  if (lead) source.given?.push(...ids.flatMap((rowId, i) => (isEmpty(ready[i][lead.id]) || !who[i].ownerId || who[i].ownerId === source.userId ? [] : [{ ownerId: who[i].ownerId!, rowId }])));
  if (!source.batch) await emit(db, 'push', { userIds: 'all', topic: `rows:${baseId}` });
  await touched(db, baseId, byNo.map((r, i): Change => ({ id: r.id, before: null, after: ready[i], fresh: true })), causeOf(source), new Date(Date.now() + (extra.spread ?? 0) * 1000));
  return byNo.map((r) => ({ id: r.id, no: r.no }));
}

/** patch меняет только переданные поля; null очищает поле. version защищает от перезаписи чужих правок. note: пометка в истории вместе с правкой. clear: эти поля очистить, даже если они скрыты условием. */
export async function updateRow(db: Db, rowId: string, patch: RowData, source: Source, extra: Owner & { version?: number; note?: Record<string, [Json, Json]>; check?: (row: RowRecord) => void; clear?: string[] } = {}): Promise<RowRecord> {
  const { held } = source;
  if (!held) await holdBase(db, (await loadRow(db, rowId)).baseId);
  const row = await loadRow(db, rowId, true);
  extra.check?.(row);
  if (extra.version !== undefined && extra.version !== row.version) throw conflict('Строку уже изменил кто-то другой. Обновите страницу и повторите');
  const fields = held?.baseId === row.baseId ? held.fields : await loadFields(db, row.baseId);
  const lead = ownerFieldOf(fields);
  // Ответственного назвали сами по себе: он записывается в поле, которое его задаёт, иначе они разошлись бы.
  const put = lead && extra.ownerId !== undefined && extra.ownerId !== row.ownerId && !(lead.id in patch) ? { [lead.id]: extra.ownerId } : {};
  const { clean, data: merged } = mergeData(fields, row.data, { ...patch, ...put }, source.secrets);
  const { data: wanted, states } = await settle(db, fields, rowId, row.data, merged, extra.clear);
  const { data: plain, claims, auto } = await takeSlots(db, source, { fields, before: row.data, data: wanted, owner: { rowId, requestId: source.requestId } });
  if (lead && lead.id in put && !source.moved && (plain[lead.id] ?? null) !== (put[lead.id] ?? null)) throw bad(tr('За строку отвечает тот, кто выбран в поле «{name}», а оно сейчас скрыто своим условием', { name: lead.name }), { '@owner': tr('Сначала покажите поле «{name}»', { name: lead.name }) });
  const who = ownerAfter(lead, row.data, plain, row, extra, await teamsOf(db, lead, [plain]));
  await checkChosen(db, fields, [{ before: row.data, data: plain, ...who, auto }], source);
  const { data, pending } = await hideSecrets(db, fields, row.data, plain, source.secrets);
  const changed = (id: string) => JSON.stringify(data[id] ?? null) !== JSON.stringify(row.data[id] ?? null);
  // Проверяются присланные поля и те, которые стали обязательными из-за этой правки. Старый пробел и старое «Нет» чужую правку не останавливают.
  const old = fieldStates(fields, row.data);
  requireData(fields.filter((f) => (f.id in clean && (isEmpty(data[f.id]) || changed(f.id))) || !(old.required.has(f.id) && !answered(f, row.data[f.id]))), data, states);
  await checkUnique(db, row.baseId, fields, data, rowId, changed, pending);
  await keepSecrets(db, pending.map((x) => ({ ...x, rowId })));
  await dropSecrets(db, fields, row.data, data);
  await keepSlots(db, { fields, before: row.data, data, owner: { rowId } }, claims);
  const [r] = await db`update rows set data = ${db.json(data as never)}, version = version + 1, updated_at = now(),
    owner_id = ${who.ownerId}, team_id = ${who.teamId} where id = ${rowId} returning *`;
  const next = toRow(r);
  await serviceChanged(db, [rowId]);
  const moved: Record<string, [Json, Json]> = { ...extra.note };
  if (next.ownerId !== row.ownerId) moved['@owner'] = [row.ownerId, next.ownerId];
  if (next.teamId !== row.teamId) moved['@team'] = [row.teamId, next.teamId];
  await record(db, fields, next, 'change', row.data, source, moved);
  if (next.ownerId !== row.ownerId) await tellOwner(db, next, source, extra.given || !!lead);
  return next;
}

export async function deleteRow(db: Db, rowId: string, source: Source): Promise<void> {
  const row = await loadRow(db, rowId, true);
  await db`update rows set deleted_at = now() where id = ${rowId}`;
  await dropSlots(db, { rowId });
  await record(db, [], row, 'delete', row.data, source);
}
export async function restoreRow(db: Db, rowId: string, source: Source): Promise<RowRecord> {
  const [r] = await db`select * from rows where id = ${rowId} and deleted_at is not null for update`;
  if (!r) throw missing('Строки нет в корзине');
  const row = toRow(r);
  const fields = await loadFields(db, row.baseId);
  await checkUnique(db, row.baseId, fields, row.data, rowId, () => true);
  // Пока строка лежала в корзине, её время могли занять.
  const o = { fields: fields.filter((f) => !isBooked(f) || bookable(f, row.data)), before: {}, data: row.data, owner: { rowId } };
  await keepSlots(db, o, (await claimSlots(db, { ...o, outside: false, settled: true })).claims);
  // Пока строка лежала в корзине, связанные строки могли измениться.
  const [sums] = fields.some(isGathered) ? await gather(db, fields, [row]) : [];
  if (sums) row.data = withFormulas(fields, putGathered(row.data, sums));
  await db`update rows set deleted_at = null, updated_at = now() ${sums ? db`, data = ${db.json(row.data as never)}` : db``} where id = ${rowId}`;
  await record(db, fields, row, 'restore', null, source);
  return { ...row, deletedAt: null };
}

// ——— Сводные поля ———

/** Ждёт ли кто-нибудь изменений этой базы. Пересчёт задевает тысячи строк, и событие о каждой нужно не всегда. */
const listens = async (db: Db, baseId: string): Promise<boolean> => (await db`select 1 where exists (select 1 from timers t where t.done_at is null and (t.kind = 'change' or (t.kind = 'rows' and t.payload ->> 'baseId' = ${baseId})))
  or exists (select 1 from processes p join process_versions v on v.process_id = p.id and v.version = p.published where p.archived_at is null and v.def -> 'start' ->> 'kind' = 'row' and v.def -> 'start' ->> 'baseId' = ${baseId})`).length > 0;

/**
 * Пересчитывает сводные поля этих строк и формулы от них. В истории строки и в её версии это не видно: человек её не менял.
 * Возвращает строки, которые сейчас держит чужая транзакция: ждать её нельзя, она сама может ждать нас.
 */
export async function refreshRows(db: Db, baseId: string, ids: string[], cause: Cause, only?: Set<string>): Promise<string[]> {
  await holdBase(db, baseId);
  const fields = await loadFields(db, baseId);
  if (!fields.some((f) => isGathered(f) && (!only || only.has(f.id)))) return [];
  const rows = (await db`select * from rows where id = any(${ids}::uuid[]) and base_id = ${baseId} and deleted_at is null order by id for no key update skip locked`).map(toRow);
  const busy = ids.filter((id) => !rows.some((r) => r.id === id));
  const sums = await gather(db, fields, rows, only);
  const next = rows.flatMap((r, i) => {
    const data = withFormulas(fields, putGathered(r.data, sums[i]));
    return JSON.stringify(data) === JSON.stringify(r.data) ? [] : [{ id: r.id, before: r.data, after: data }];
  });
  if (next.length) {
    await db`update rows r set data = v.data::jsonb from unnest(${next.map((x) => x.id)}::uuid[], ${next.map((x) => JSON.stringify(x.after))}::text[]) v(id, data) where r.id = v.id`;
    if (!cause.silent && (await listens(db, baseId))) {
      for (const x of next) await emit(db, 'row', { rowId: x.id, baseId, event: 'change', before: x.before, after: x.after, userId: cause.userId, requestId: cause.requestId, depth: cause.depth, ...(cause.ai ? { ai: true } : {}) } satisfies RowEvent);
    }
    await serviceChanged(db, next.map((x) => x.id));
    await emit(db, 'push', { userIds: 'all', topic: `rows:${baseId}` });
    await touched(db, baseId, next, cause);
  }
  return busy.length ? (await db<{ id: string }[]>`select id from rows where id = any(${busy}::uuid[]) and deleted_at is null`).map((r) => r.id) : [];
}

/**
 * Порция строк, в которых формулы устарели сами: с «сегодня» и с курсом, за которым просили следить. from: после какого номера идти или номера,
 * которые в прошлый раз держала чужая транзакция. В истории, версии и времени правки строки пересчёт не виден, и процессы от него не запускаются.
 */
export async function refreshDay(db: Db, baseId: string, from: number | number[]): Promise<{ last: number | null; busy: number[]; changed: number }> {
  await holdBase(db, baseId);
  const fields = await loadFields(db, baseId);
  const only = movingFormulas(fields);
  const near = !only.size ? [] : await db<{ id: string; no: number }[]>`select id, no from rows where base_id = ${baseId} and ${typeof from === 'number' ? db`no > ${from}` : db`no = any(${from}::bigint[])`} order by no limit ${ROLLUP_BATCH}`;
  if (!near.length) return { last: null, busy: [], changed: 0 };
  // Корзина тоже: вернувшаяся строка должна показать сегодняшнее значение.
  const rows = (await db`select * from rows where id = any(${near.map((r) => r.id)}::uuid[]) order by id for no key update skip locked`).map(toRow);
  const next = rows.flatMap((r) => {
    const data = withFormulas(fields, r.data, only);
    return JSON.stringify(data) === JSON.stringify(r.data) ? [] : [{ id: r.id, gone: !!r.deletedAt, before: r.data, after: data }];
  });
  if (next.length) {
    await db`update rows r set data = v.data::jsonb from unnest(${next.map((x) => x.id)}::uuid[], ${next.map((x) => JSON.stringify(x.after))}::text[]) v(id, data) where r.id = v.id`;
    await touched(db, baseId, next.filter((x) => !x.gone), { userId: null, requestId: null, depth: 0, silent: true });
  }
  const got = new Set(rows.map((r) => r.id));
  return { last: near.length < ROLLUP_BATCH ? null : near.at(-1)!.no, busy: near.filter((r) => !got.has(r.id)).map((r) => r.no), changed: next.length };
}

on('rollup', async (tx, e: RollupEvent) => {
  const { rows, links, ...rest } = e;
  let ids = rows ?? [];
  if (rows) {
    // Массовая правка даёт по событию на строку. Все такие же события забираем сразу: одна строка считается один раз, а разные вместе.
    const more = await tx<{ rows: string[] }[]>`update outbox set done_at = now() where id in (select id from outbox where done_at is null and kind = 'rollup' and run_at <= now() and payload ? 'rows' and payload - 'rows' = ${tx.json(rest as never)}
      order by id limit ${ROLLUP_BATCH} for update skip locked) returning payload -> 'rows' as rows`;
    const all = [...new Set([...rows, ...more.flatMap((x) => x.rows)])].sort();
    ids = all.slice(0, ROLLUP_BATCH);
    for (let i = ROLLUP_BATCH; i < all.length; i += ROLLUP_BATCH) await emit(tx, 'rollup', { ...rest, rows: all.slice(i, i + ROLLUP_BATCH) });
  } else await tx`update outbox set done_at = now() where id in (select id from outbox where done_at is null and kind = 'rollup' and run_at <= now() and payload = ${tx.json(e as never)} for update skip locked)`;
  if (links) {
    ids = (await tx<{ id: string }[]>`select distinct r.id from unnest(${links.ids}::text[]) x(id) join rows r on r.data @> jsonb_build_object(${links.via}::text, jsonb_build_array(x.id))
      where r.base_id = ${e.base} and r.deleted_at is null and r.id > ${links.after ?? '00000000-0000-0000-0000-000000000000'} order by r.id limit ${ROLLUP_BATCH}`).map((r) => r.id);
    if (ids.length === ROLLUP_BATCH) await emit(tx, 'rollup', { ...rest, links: { ...links, after: ids.at(-1) } });
  }
  const busy = await refreshRows(tx, e.base, ids, { userId: e.userId, requestId: e.requestId, depth: e.depth, silent: e.silent, ai: e.ai }, new Set(e.fields));
  if (busy.length) await emit(tx, 'rollup', { ...rest, rows: busy }, new Date(Date.now() + 1000));
});

/** Строки со значениями на эту минуту: процесс, который сам только что записал заказ, не должен ждать очереди. В базу ничего не пишет. */
export async function freshRows(db: Db, rows: RowRecord[], fieldsOf: (baseId: string) => Promise<FieldDef[]> = (id) => loadFields(db, id)): Promise<RowRecord[]> {
  const out = [...rows];
  for (const [baseId, list] of Map.groupBy(rows, (r) => r.baseId)) {
    const fields = await fieldsOf(baseId);
    if (!fields.some(isGathered)) continue;
    const sums = await gather(db, fields, list);
    list.forEach((r, i) => (out[rows.indexOf(r)] = { ...r, data: withFormulas(fields, putGathered(r.data, sums[i])) }));
  }
  return out;
}

/** Убирает из строки поля, которые сотруднику не видны. */
export function hideFields(data: RowData, fields: FieldDef[], hidden: string[], seesPersonal: boolean): RowData {
  const closed = new Set([...hidden, ...(seesPersonal ? [] : fields.filter((f) => f.personal).map((f) => f.id))]);
  return Object.fromEntries(Object.entries(data).filter(([k]) => !closed.has(k)));
}
/** Название строки для списков и ссылок. */
export function rowTitle(base: { titleField: string | null; fields: FieldDef[] }, row: { no: number; data: RowData }): string {
  const f = base.fields.find((x) => x.id === base.titleField) ?? base.fields[0];
  const v = f && toHuman(f, row.data[f.id], row.data);
  return isEmpty(v ?? null) ? tr('№ {no}', { no: row.no }) : String(v);
}

/** Названия связанных строк и файлов: { id: название }. Уходят клиенту рядом со строками как labels. */
export async function loadLabels(db: Db, fields: FieldDef[], list: RowData[]): Promise<Record<string, string>> {
  const ids = (type: 'link' | 'file') =>
    [...new Set(fields.filter((f) => kindOf(f) === type).flatMap((f) => list.flatMap((d) => (Array.isArray(d[f.id]) ? (d[f.id] as string[]) : []))))];
  const [links, files] = [ids('link'), ids('file')];
  const out: Record<string, string> = {};
  if (files.length) for (const f of await db`select id, name from files where id = any(${files}::uuid[])`) out[f.id] = f.name;
  if (links.length) {
    const rows = await db`select r.id, r.no, r.data ->> b.title_field as title, f.config, f.type
      from rows r join bases b on b.id = r.base_id left join fields f on f.id = b.title_field where r.id = any(${links}::uuid[])`;
    for (const r of rows) {
      const own = r.title === null || r.type === 'secret' ? tr('№ {no}', { no: r.no }) : String(coverValue(r.type && { ...r.config, type: r.type }, r.title));
      out[r.id] = r.type === 'list' ? (r.config.options?.find((o: { id: string }) => o.id === own)?.label ?? own) : own;
    }
  }
  return out;
}