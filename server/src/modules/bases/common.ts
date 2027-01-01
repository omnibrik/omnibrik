// Что из базы видит сотрудник. Все маршруты модуля берут поля и строки только отсюда,
// поэтому скрытое поле не попадает ни в ответ, ни в поиск, ни в фильтр, ни в выгрузку.
import { z } from 'zod';
import { formulaDeps } from '@crm/shared/formula';
import { picks } from '@crm/shared/choose';
import { coverValue, isComputed, isCovered, isDyn, isEmpty, isGathered, isGroup, isMasked, kindOf, MAX_SOON, opsOpen, parseValue, soonDays, SYSTEM_FIELDS, toHuman, type Condition, type FieldDef, type Filter, type Json, type RowData } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { can, inScope, revealsAll, seesSource, type BaseGrant } from '@crm/shared/rights';
import { needBase, scopeSql, type SessionUser } from '../../core/access.ts';
import { choiceOf } from '../../core/choices.ts';
import { rowLooks, type Look as Known } from '../../core/choose.ts';
import { bad, forbidden, missing } from '../../core/errors.ts';
import { audit } from '../../core/events.ts';
import { searchSql, valueSql, whereSql, type Sort } from '../../core/filter-sql.ts';
import { byAlphabet, companyToday } from '../../core/lang.ts';
import { loadBase, loadLabels, loadRow, type BaseRecord, type RowRecord } from '../../core/rows.ts';
import { afresh, type Db, type Fragment } from '../../db.ts';
import { mayUseFiles } from './files.ts';
import { countGuesses } from '../guard/guess.ts';

/** База глазами сотрудника. */
export interface Sight {
  base: BaseRecord;
  grant: BaseGrant;
  /** Только видимые поля. */
  fields: FieldDef[];
  /** Посчитанные из базы, которая сотруднику закрыта. В таблице и карточке на их месте прочерк, и больше нигде их нет. */
  dashed: FieldDef[];
  /** id полей, которые сотрудник может менять. */
  writable: Set<string>;
  /** Скрытое открыто ему во всех строках, которые он видит. Иначе по скрытому нельзя сортировать и искать по части. */
  open: boolean;
}

/** Формула по скрытому полю тоже скрыта: по результату можно восстановить значение. Сумма без валюты бессмысленна, поэтому прячется вместе с ней. */
export function visibleFields(user: SessionUser, fields: FieldDef[], grant: BaseGrant): FieldDef[] {
  const closed = new Set(grant.hidden);
  if (!can(user.access, 'personal')) for (const f of fields) if (f.personal) closed.add(f.id);
  for (const f of fields) if (!seesSource(user.access, f)) closed.add(f.id);
  for (const f of fields) if (f.currencyField && closed.has(f.currencyField)) closed.add(f.id);
  return fields.filter((f) => !closed.has(f.id) && (f.type !== 'formula' || ![...formulaDeps(f.expr ?? '', fields)].some((id) => closed.has(id))));
}

/** Выданную строку сотрудник видит целиком, но посчитанное из базы, которая ему закрыта, не видит и там. */
export const openGathered = (user: SessionUser, fields: FieldDef[]): FieldDef[] => {
  const closed = new Set(fields.filter((f) => !seesSource(user.access, f)).map((f) => f.id));
  return closed.size ? fields.filter((f) => !closed.has(f.id) && (f.type !== 'formula' || ![...formulaDeps(f.expr ?? '', fields)].some((id) => closed.has(id)))) : fields;
};

const sightOf = (user: SessionUser, base: BaseRecord, grant: BaseGrant): Sight => {
  const fields = visibleFields(user, base.fields, grant);
  const dashed = base.fields.filter((f) => isGathered(f) && !fields.includes(f) && !grant.hidden.includes(f.id) && (!f.personal || can(user.access, 'personal')));
  return { base, grant, open: revealsAll(grant), fields, dashed, writable: new Set(fields.filter((f) => !isComputed(f) && !grant.readonly.includes(f.id)).map((f) => f.id)) };
};

export async function openBase(db: Db, user: SessionUser, id: string, action: 'view' | 'create' | 'edit' | 'remove' | 'import' | 'export'): Promise<Sight> {
  const base = await loadBase(db, id);
  return sightOf(user, base, needBase(user, base.id, action));
}

/** Строка, которую сотрудник видит, и право на действие с ней. Для правки строку сначала блокируют (lock). */
export async function openRow(db: Db, user: SessionUser, rowId: string, action: 'view' | 'edit' | 'remove', lock = false): Promise<Sight & { row: RowRecord }> {
  const row = await loadRow(db, rowId, lock);
  const sight = await openBase(db, user, row.baseId, 'view');
  needBase(user, row.baseId, 'view', row);
  if (action !== 'view') needBase(user, row.baseId, action, row);
  return { ...sight, row };
}

/** Значения видимых полей. Скрытая часть закрыта для всех: целиком значение открывает только кнопка с записью в журнал. */
export const pick = (data: RowData, fields: FieldDef[]): RowData => Object.fromEntries(fields.filter((f) => f.id in data).map((f) => [f.id, coverValue(f, data[f.id]) as Json]));

/** Строка для ответа: только видимые поля. */
export const present = (row: RowRecord, fields: FieldDef[]) => ({
  id: row.id, no: row.no, data: pick(row.data, fields), ownerId: row.ownerId, teamId: row.teamId, authorId: row.authorId,
  version: row.version, createdAt: row.createdAt, updatedAt: row.updatedAt,
});

export function needWritable(sight: Sight, data: RowData): void {
  const locked = Object.keys(data).filter((id) => !sight.writable.has(id));
  if (locked.length) throw forbidden(tr('Это поле нельзя менять: {list}', { list: locked.map((id) => sight.fields.find((f) => f.id === id)?.name ?? tr('неизвестное поле')).join(', ') }));
}

/** Повторы ищутся во всей базе, и в строках, которые человеку не видны. Поэтому здесь мало открывать скрытое в своих строках: нужно во всех. */
export const isVeiled = (s: Pick<Sight, 'grant'>, f: FieldDef): boolean => isCovered(f) && !(isMasked(f) && s.grant.reveal === 'all');
/** Отказ «такое значение уже есть» говорит о чужой скрытой строке столько же, сколько поиск, поэтому и попытки общие. */
export function countUnique(user: SessionUser, s: Pick<Sight, 'fields' | 'grant'>, data: RowData): void {
  const tried = s.fields.filter((f) => f.unique && isVeiled(s, f) && !isEmpty(data[f.id])).map((f) => `${f.id} ${String(data[f.id]).trim().toLowerCase()}`);
  if (tried.length) countGuesses(user.id, tried);
}

// ——— Названия строк и файлов ———

/** Полем этих типов строку можно назвать: значение само по себе понятный текст. */
export const TITLE_TYPES = ['text', 'long', 'phone', 'email', 'url', 'number', 'date', 'list', 'formula'];
/** Название строки видно и там, где саму базу не открывают, поэтому значение из чужой базы в него не попадает даже через формулу. */
export const titleable = (f: FieldDef, fields: FieldDef[]): boolean =>
  TITLE_TYPES.includes(f.type) && (f.type !== 'formula' || ![...formulaDeps(f.expr ?? '', fields)].some((id) => isGathered(fields.find((x) => x.id === id))));
export const titleField = (titleId: string | null, fields: FieldDef[]) =>
  fields.find((f) => f.id === titleId && TITLE_TYPES.includes(f.type)) ?? fields.find((f) => ['text', 'phone', 'email'].includes(f.type));
export function titleOf(sight: Pick<Sight, 'base' | 'fields'>, row: { no: number; data: RowData }): string {
  const f = titleField(sight.base.titleField, sight.fields);
  const v = f && toHuman(f, row.data[f.id], row.data);
  return isEmpty(v ?? undefined) ? tr('№ {no}', { no: row.no }) : String(v).slice(0, 200);
}

/** Названия файлов и связанных строк. Чужую связанную строку показывает только номером. */
export async function labelsFor(db: Db, user: SessionUser, fields: FieldDef[], list: RowData[]): Promise<Record<string, string>> {
  const out = await loadLabels(db, fields.filter((f) => f.type === 'file'), list);
  const ids = [...new Set(fields.filter((f) => kindOf(f) === 'link').flatMap((f) => list.flatMap((d) => (Array.isArray(d[f.id]) ? (d[f.id] as string[]) : []))))];
  if (!ids.length) return out;
  const rows = await db`select id, no, base_id, data, owner_id, team_id, deleted_at from rows where id = any(${ids}::uuid[])`;
  const sights = new Map<string, Sight | null>();
  for (const id of new Set(rows.map((r) => r.base_id as string))) sights.set(id, await openBase(db, user, id, 'view').catch(() => null));
  for (const r of rows) {
    const s = sights.get(r.base_id);
    const seen = s && inScope(user.access, s.grant.view, r.owner_id, r.team_id);
    out[r.id] = r.deleted_at ? tr('Строка удалена') : seen ? titleOf(s, r as never) : tr('№ {no}', { no: r.no });
  }
  return out;
}

// ——— Условия, поиск и порядок ———

const operand = z.union([z.string().max(1000), z.number(), z.boolean(), z.null(), z.array(z.string().max(200)).max(200), z.object({ ref: z.enum(['me', 'my.team', 'today', 'now']) })]);
const condition = z.object({ id: z.string().max(60).default(''), field: z.string().max(60), op: z.enum(['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'has', 'in', 'soon', 'empty', 'filled']), value: operand.optional() });
const group = <T extends z.ZodType>(item: T) => z.object({ match: z.enum(['all', 'any']), items: z.array(item).max(50) });
/** Условие и группы в три уровня: глубже редактор не строит. */
export const filterSchema = group(z.union([group(z.union([group(condition), condition])), condition]));
export const sortSchema = z.array(z.object({ field: z.string().max(60), desc: z.boolean().optional() })).max(5);

export interface Look {
  filter?: Filter | null;
  sort?: Sort[];
  search?: string;
}
const anyField = (fields: FieldDef[], id: string): FieldDef => {
  const f = SYSTEM_FIELDS.find((x) => x.id === id) ?? fields.find((x) => x.id === id);
  // Скрытое поле неотличимо от удалённого.
  if (!f) throw bad('Одного из полей в фильтре или сортировке больше нет, либо оно вам недоступно');
  return f;
};
function checkFilter(fields: FieldDef[], filter: Filter, open: boolean): void {
  for (const x of filter.items) {
    if (isGroup(x)) {
      checkFilter(fields, x, open);
      continue;
    }
    const f = anyField(fields, x.field);
    if (!opsOpen(f, open).includes(x.op)) throw bad(isCovered(f) ? tr('Значение поля «{name}» скрыто: искать по нему можно только целиком', { name: f.name }) : tr('Поле «{name}» так сравнить нельзя', { name: f.name }));
    if (f.type === 'secret' && x.op === 'eq' && typeof x.value !== 'string') throw bad(tr('Поле «{name}» сравнивается с текстом', { name: f.name }));
    if (x.op === 'soon') {
      if (soonDays(x.value) === null) throw bad(tr('Поле «{name}»: напишите, сколько дней считать ближайшими, от 0 до {n}', { name: f.name, n: MAX_SOON }));
      continue;
    }
    if (kindOf(f) === 'datetime' && !isDyn(x.value) && !isEmpty(x.value as Json) && Number.isNaN(Date.parse(String(x.value)))) throw bad(tr('Поле «{name}» сравнивается с датой', { name: f.name }));
  }
}
/** Значения, с которыми условие сравнивает поля, закрытые этому человеку. */
const covered = (fields: FieldDef[], filter: Filter): string[] =>
  filter.items.flatMap((x) => {
    if (isGroup(x)) return covered(fields, x);
    return isCovered(fields.find((f) => f.id === x.field)) && !['empty', 'filled'].includes(x.op) ? [x.value ?? null].flat().map((v) => `${x.field} ${String(v).trim().toLowerCase()}`) : [];
  });
export const resolver = (user: SessionUser) => (ref: string): Json | undefined =>
  ({ me: user.id, 'my.team': user.teamId, today: companyToday(), now: new Date().toISOString() })[ref];

/** Какие строки подходят: база, корзина, область прав, фильтр и поиск. */
export function rowsWhere(db: Db, user: SessionUser, s: Sight, q: Look): Fragment {
  if (q.filter) checkFilter(s.fields, q.filter, s.open);
  const closed = s.open ? [] : s.fields.filter(isMasked);
  // Поиск находит скрытое только по значению целиком, поэтому попыткой считается лишь то, что на него похоже.
  const whole = q.search?.trim() ? closed.flatMap((f) => { const v = parseValue({ ...f, mask: undefined }, q.search!); return v.ok && !isEmpty(v.value) ? [`${f.id} ${String(v.value).toLowerCase()}`] : []; }) : [];
  const tried = [...(q.filter ? covered(s.open ? s.fields.filter((f) => !isMasked(f)) : s.fields, q.filter) : []), ...whole];
  if (tried.length) countGuesses(user.id, tried);
  return db`r.base_id = ${s.base.id} and r.deleted_at is null and ${scopeSql(db, user.access, s.grant.view)}
    and ${whereSql(db, s.fields, q.filter, resolver(user))} and ${q.search?.trim() ? searchSql(db, s.fields.filter((f) => !closed.includes(f)), q.search, 'r', closed) : db`true`}` as unknown as Fragment;
}

/** Фрагмент завёрнут в объект: сам по себе он похож на Promise, и await выполнил бы его как запрос. Списки, сотрудники и команды идут в понятном порядке: как в настройках поля или по алфавиту, а не по id. */
async function rankSql(db: Db, f: FieldDef): Promise<{ sql: Fragment } | null> {
  const kind = kindOf(f);
  const v = valueSql(db, db('r') as unknown as Fragment, f);
  const order = async (table: 'users' | 'teams') => (await db<{ id: string }[]>`select id from ${db(table)} order by name ${byAlphabet(db)}`).map((x) => x.id);
  if (kind === 'list') return { sql: db`array_position(${(f.options ?? []).map((o) => o.id)}::text[], ${v})` as unknown as Fragment };
  if (kind === 'user' || kind === 'team') return { sql: db`array_position(${await order(kind === 'user' ? 'users' : 'teams')}::text[], ${v}::text)` as unknown as Fragment };
  return null;
}
/** open: см. Sight.open. */
export async function rowsOrder(db: Db, fields: FieldDef[], sort: Sort[], groupBy?: string, open = false): Promise<{ sql: Fragment }> {
  const parts: Fragment[] = [];
  const add = (x: Fragment | unknown, desc = false) => parts.push(db`${x as Fragment} ${desc ? db`desc nulls last` : db`asc nulls last`}, ` as unknown as Fragment);
  if (groupBy) {
    const f = anyField(fields, groupBy);
    const rank = await rankSql(db, f);
    if (rank) add(rank.sql);
    add(valueSql(db, db('r') as unknown as Fragment, f));
  }
  for (const s of sort) {
    const f = anyField(fields, s.field);
    if (f.type === 'secret' || (isMasked(f) && !open)) throw bad(tr('Значение поля «{name}» скрыто: сортировать по нему нельзя', { name: f.name }));
    const v = valueSql(db, db('r') as unknown as Fragment, f);
    // Суммы в разных валютах между собой не сравниваются: сначала валюта, внутри неё сумма.
    const currency = fields.find((x) => x.id === f.currencyField);
    if (kindOf(f) === 'money' && currency) add(valueSql(db, db('r') as unknown as Fragment, currency));
    add((await rankSql(db, f))?.sql ?? (['text', 'long', 'email', 'url'].includes(kindOf(f)) ? db`lower(${v})` : v), s.desc);
  }
  return { sql: db`${(parts.length ? parts : db``) as Fragment} r.created_at desc, r.id` as unknown as Fragment };
}
export const GROUP_TYPES = ['list', 'bool', 'user', 'team', 'currency'];
export async function rowGroups(db: Db, fields: FieldDef[], groupBy: string, where: Fragment): Promise<{ value: Json; count: number }[]> {
  const f = anyField(fields, groupBy);
  if (!GROUP_TYPES.includes(kindOf(f))) throw bad(tr('По полю «{name}» сгруппировать нельзя', { name: f.name }));
  const v = valueSql(db, db('r') as unknown as Fragment, f);
  const rank = (await rankSql(db, f))?.sql ?? db`null::int`;
  const list = await afresh(db`select ${v}::text as value, ${rank} as rank, count(*) as count from rows r where ${where} group by 1, 2 order by 2 nulls last, 1 nulls last limit 1000`);
  return list.map((g) => ({ value: g.value, count: g.count }));
}

// ——— Условие выбора глазами человека ———
// Условие пишет автор, а по списку подходящих строк человек догадался бы о значении, которого ему не показывают. Поэтому, если сравнивается скрытое от него,
// выбор закрыт. Компания может решить иначе (правило pickBlind), и тогда каждое такое сравнение считается попыткой подбора, как в поиске: guard/guess.ts.

/** Видит ли человек правую часть условия. */
export type Sees = (ref: string) => Promise<boolean>;
const conditions = (filter: Filter): Condition[] => filter.items.flatMap((x) => (isGroup(x) ? conditions(x) : [x]));

/** Видит ли человек это поле этой строки целиком. rowId null: строки ещё нет, дело только в поле. */
export async function seesCell(db: Db, user: SessionUser, baseId: string, fieldId: string, rowId: string | null): Promise<boolean> {
  const s = await openBase(db, user, baseId, 'view').catch(() => null);
  if (!s) return false;
  if (!SYSTEM_FIELDS.some((f) => f.id === fieldId)) {
    const f = s.fields.find((x) => x.id === fieldId);
    if (!f || (isCovered(f) && !(isMasked(f) && s.open))) return false;
  }
  if (!rowId) return true;
  const [r] = await db<{ owner_id: string | null; team_id: string | null }[]>`select owner_id, team_id from rows where id = ${rowId}`;
  return !r || inScope(user.access, s.grant.view, r.owner_id, r.team_id);
}
const firstId = (v: Json | undefined): string | null => (Array.isArray(v) ? (v.length ? String(v[0]) : null) : typeof v === 'string' && v ? v : null);
/** Для полей базы: соседние поля этой строки и поля строк, на которые она ссылается. */
export const seesNear = (db: Db, user: SessionUser, fields: FieldDef[], data: RowData): Sees => async (ref) => {
  const [root, id, sub] = ref.split('.');
  if (root !== 'row' || id.startsWith('@')) return true;
  const f = fields.find((x) => x.id === id);
  if (!f || isCovered(f)) return false;
  return !sub || (!!f.linkBaseId && seesCell(db, user, f.linkBaseId, sub, firstId(data[id])));
};

/** Условия, по которым человек узнал бы скрытое от него. */
async function blindOnes(s: Sight, f: FieldDef, sees: Sees): Promise<Condition[]> {
  const out: Condition[] = [];
  for (const c of conditions(f.where!)) {
    const left = SYSTEM_FIELDS.some((x) => x.id === c.field) || s.fields.some((x) => x.id === c.field && (!isCovered(x) || (isMasked(x) && s.open) || c.op === 'empty' || c.op === 'filled'));
    if (!left || (isDyn(c.value) && !(await sees(c.value.ref)))) out.push(c);
  }
  return out;
}
/** Видит ли человек всё, с чем сравнивает условие. */
export const seesWhere = async (s: Sight, f: FieldDef, sees: Sees): Promise<boolean> => !(await blindOnes(s, f, sees)).length;
/** Почему этому человеку выбирать здесь нельзя. null: можно. */
export async function pickClosed(db: Db, user: SessionUser, f: FieldDef, o: { look: Known; sees: Sees }): Promise<string | null> {
  if (!f.where?.items.length) return null;
  const s = await openBase(db, user, f.linkBaseId!, 'view').catch(() => null);
  if (!s) return null;
  const blind = await blindOnes(s, f, o.sees);
  if (!blind.length) return null;
  if ((await choiceOf(db, 'pickBlind')) === 'stop') return tr('Выбрать здесь вы не сможете: строки отбираются по полю, которое вам не видно. Попросите администратора открыть его вашей роли');
  countGuesses(user.id, blind.map((c) => `${c.field} ${isDyn(c.value) ? `${c.value.ref} ${JSON.stringify(o.look(c.value.ref).value ?? null)}` : JSON.stringify(c.value ?? null)}`.toLowerCase()));
  return null;
}

// ——— Проверка ссылок на людей, строки и файлы ———

const list = (v: Json | undefined): string[] => (Array.isArray(v) ? v.map(String) : typeof v === 'string' && v ? [v] : []);

/**
 * Проверяет, что новые ссылки ведут на существующее и доступное сотруднику. before: прошлые значения строки.
 * Без проверки файлов чужой файл можно было бы скачать, вписав его id в свою строку.
 */
export async function checkRefs(db: Db, user: SessionUser, fields: FieldDef[], data: RowData, before: RowData = {}): Promise<void> {
  const errors: Record<string, string> = {};
  for (const f of fields) {
    if (!(f.id in data) || !['user', 'team', 'link', 'file'].includes(f.type)) continue;
    const old = list(before[f.id]);
    const ids = [...new Set(list(data[f.id]))].filter((id) => !old.includes(id));
    if (!ids.length) continue;
    if (ids.length > 200 || ids.some((id) => !z.guid().safeParse(id).success)) {
      errors[f.id] = tr('Выберите из списка');
      continue;
    }
    let found = 0;
    if (f.type === 'user') found = (await db`select 1 from users where id = any(${ids}::uuid[])`).length;
    if (f.type === 'team') found = (await db`select 1 from teams where id = any(${ids}::uuid[])`).length;
    if (f.type === 'link' && f.linkBaseId) {
      const s = await openBase(db, user, f.linkBaseId, 'view').catch(() => null);
      found = s ? (await db`select 1 from rows r where r.id = any(${ids}::uuid[]) and ${rowsWhere(db, user, s, {})}`).length : 0;
    }
    if (f.type === 'file') found = await mayUseFiles(db, user, ids);
    if (found < ids.length) errors[f.id] = f.type === 'file' ? tr('Этот файл вам недоступен, загрузите его заново') : tr('Выберите из списка');
    else if (picks(f)) {
      const all = { ...before, ...data };
      const [look] = await rowLooks(db, fields, [{ data: all }], { id: user.id });
      const closed = await pickClosed(db, user, f, { look, sees: seesNear(db, user, fields, all) });
      if (closed) errors[f.id] = closed;
    }
  }
  if (Object.keys(errors).length) throw bad('Проверьте заполнение полей', errors);
}
/** Прикреплённые файлы больше не считаются брошенными. */
export async function attachFiles(db: Db, fields: FieldDef[], data: RowData): Promise<void> {
  const ids = fields.filter((f) => f.type === 'file').flatMap((f) => list(data[f.id]));
  if (ids.length) await db`update files set used_at = now() where id = any(${ids}::uuid[]) and used_at is null`;
}

// ——— Журнал просмотра личных данных ———

/** Одна запись на человека и объект за 10 минут: повторные обновления экрана не засоряют журнал. */
export async function auditPersonal(db: Db, user: SessionUser, s: Sight, entity: 'row' | 'base', entityId: string, title: string): Promise<void> {
  const names = s.fields.filter((f) => f.personal).map((f) => f.name);
  if (!names.length) return;
  const [recent] = await db`select 1 from audit_log where entity = ${entity} and entity_id = ${entityId} and user_id = ${user.id} and action = 'view_personal' and at > now() - interval '10 minutes' limit 1`;
  if (!recent) await audit(db, { userId: user.id, action: 'view_personal', entity, entityId, title, data: { fields: names } });
}

/** Блокирует структуру базы до конца транзакции: пока меняются поля, строки не пишутся. */
export async function lockBase(db: Db, id: string): Promise<{ id: string; key: string | null; name: string; title_field: string | null }> {
  const [b] = await db`select id, key, name, title_field from bases where id = ${id} and archived_at is null for update`;
  if (!b) throw missing('Такой базы нет');
  return b as never;
}
