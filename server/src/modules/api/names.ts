// Как внешняя программа называет вещи: база, процесс, поле и сотрудник по названию или id, значения человеческие.
// Права проверяют маршруты. Здесь ключу только не подсказывают названий, которые ему не открыты.
import { z } from 'zod';
import { initialText, limitsPeople, peopleText, picks } from '@crm/shared/choose';
import { coverValue, FIELD_TYPES, isComputed, isCovered, isDyn, isEmpty, isFilledMark, isGroup, kindOf, MAX_SOON, needsValue, OPS as OP_NAMES, parseValue, soonDays, SYSTEM_FIELDS, toHuman, urlFieldOf, type Condition, type FieldDef, type Filter, type Json, type Op, type Pick, type RowData } from '@crm/shared/fields';
import { later, tr } from '@crm/shared/i18n';
import { currencyOf, toMajor } from '@crm/shared/money';
import { baseGrant, processGrant } from '@crm/shared/rights';
import { AppError, missing } from '../../core/errors.ts';
import { ChoiceError, type OperationContext } from '../../core/operations.ts';
import type { Db } from '../../db.ts';
import { openBase, type Sight } from '../bases/common.ts';
import { published, type Published } from '../engine/defs.ts';

export interface Named {
  id: string;
  name: string;
  key?: string | null;
}
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export const isUuid = (s: unknown): s is string => typeof s === 'string' && UUID.test(s);
const low = (s: string) => s.trim().toLowerCase().replaceAll('ё', 'е');

// ——— Похожие названия ———

function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}
export function near<T extends Named>(text: string, list: T[]): T[] {
  const t = low(text).slice(0, 80);
  const rated = list.map((x) => {
    const n = low(x.name).slice(0, 80);
    return { x, far: !t || n.includes(t) || t.includes(n) ? 0 : distance(t, n) };
  });
  const close = rated.filter((r) => r.far <= Math.max(2, Math.floor(t.length / 3))).sort((a, b) => a.far - b.far);
  return (close.length ? close : rated).slice(0, 8).map((r) => r.x);
}
const options = (list: Named[]) => list.map(({ id, name }) => ({ id, name }));
const quoted = (list: Named[]) => list.map((x) => tr('«{name}»', { name: x.name })).join(', ');

/** Один объект по id, ключу или названию. Нет или несколько: ошибка с вариантами. */
export function choose<T extends Named>(list: T[], wanted: string, none: string): T {
  const text = wanted.trim();
  const exact = list.find((x) => x.id === text || (!!x.key && x.key === text));
  if (exact) return exact;
  const same = list.filter((x) => low(x.name) === low(text));
  if (same.length === 1) return same[0];
  if (same.length) throw new ChoiceError(tr('Название «{name}» подходит нескольким. Укажите id одного из них', { name: text }), options(same));
  const like = near(text, list);
  throw new ChoiceError(like.length ? tr('{none}. Есть: {list}', { none, list: quoted(like) }) : none, options(like), 404);
}

// ——— Базы, процессы, люди ———

export async function findBase(ctx: OperationContext, wanted: string, action: 'view' | 'create' | 'edit' | 'remove' = 'view'): Promise<Sight> {
  const all = await ctx.sql<Named[]>`select id, key, name from bases where archived_at is null order by position, name`;
  const open = all.filter((b) => {
    const g = baseGrant(ctx.user.access, b.id);
    return ctx.may('bases', b.id, 'read') && (g.view !== 'none' || g.create);
  });
  const base = choose(open, wanted, tr('Базы «{name}» нет, или она не открыта этому ключу', { name: wanted }));
  if (action !== 'view') ctx.need('bases', base.id, action === 'remove' ? 'remove' : 'write');
  const seen = baseGrant(ctx.user.access, base.id).view !== 'none';
  return openBase(ctx.sql, ctx.user, base.id, action === 'view' && !seen ? 'create' : action);
}

export async function findProcess(ctx: OperationContext, wanted: string): Promise<Published> {
  const all = await ctx.sql<(Named & { kind_id: string })[]>`select id, key, name, kind_id from processes where archived_at is null and published is not null and not is_block order by name`;
  const open = all.filter((p) => {
    const g = processGrant(ctx.user.access, p.id, p.kind_id);
    return ctx.may('processes', p.id, 'read') && (g.start || g.watch !== 'none');
  });
  const p = choose(open, wanted, tr('Процесса «{name}» нет, или он не открыт этому ключу', { name: wanted }));
  return (await published(ctx.sql, p.id))!;
}

const people = async (ctx: OperationContext) => ctx.sql<(Named & { login: string; active: boolean; team: string | null })[]>`
  select u.id, u.name, u.login, u.status = 'active' as active, t.name as team from users u left join teams t on t.id = u.team_id order by u.status = 'active' desc, u.name`;
/** Сотрудник по id, логину или имени. Список имён показываем, только если ключу открыты сотрудники. */
export async function findUser(ctx: OperationContext, wanted: string): Promise<Named> {
  const list = await people(ctx);
  const text = wanted.trim();
  const exact = list.find((u) => u.id === text || u.login === text.toLowerCase());
  if (exact) return exact;
  const same = list.filter((u) => u.active && low(u.name) === low(text));
  if (same.length === 1) return same[0];
  const named = ctx.may('people', '*', 'read');
  if (same.length) throw new ChoiceError(tr('Сотрудников с именем «{name}» несколько. Укажите логин или id', { name: text }), named ? same.map((u) => ({ id: u.id, name: [u.name, u.login, u.team].filter(Boolean).join(', ') })) : []);
  const none = tr('Сотрудника «{name}» нет. Укажите имя, логин или id', { name: text });
  if (!named) throw missing(none);
  return choose(list.filter((u) => u.active), text, none);
}
export async function findTeam(ctx: OperationContext, wanted: string): Promise<Named> {
  return choose(await ctx.sql<Named[]>`select id, name from teams where archived_at is null order by name`, wanted, tr('Команды «{name}» нет', { name: wanted }));
}

const personField = z.union([z.string(), z.null()]);
/** Ответственный и команда: null убирает, нет значения оставляет как есть. */
export async function ownerAndTeam(ctx: OperationContext, o: { owner?: string | null; team?: string | null }): Promise<{ ownerId?: string | null; teamId?: string | null }> {
  return {
    ...(o.owner !== undefined ? { ownerId: o.owner && (await findUser(ctx, o.owner)).id } : {}),
    ...(o.team !== undefined ? { teamId: o.team && (await findTeam(ctx, o.team)).id } : {}),
  };
}
export const ownerInput = {
  owner: personField.optional().describe('Ответственный: имя, логин или id. null убирает'),
  team: personField.optional().describe('Команда: название или id. null убирает'),
};

// ——— Поля ———

/** Название поля в ответе. Одинаковые названия в форме различает только id. */
export const keyOf = (f: FieldDef, fields: FieldDef[], byId: boolean): string => (byId || fields.some((x) => x.id !== f.id && low(x.name) === low(f.name)) ? f.id : f.name);

export function findField(fields: FieldDef[], wanted: string): FieldDef {
  const exact = fields.find((f) => f.id === wanted);
  if (exact) return exact;
  return choose(fields, wanted, tr('Поля «{name}» нет, или оно не открыто этому ключу', { name: wanted }));
}

export const fieldSchema = z.object({
  id: z.string().describe('id поля: не меняется при переименовании'),
  name: z.string().describe('Название. Им можно писать и читать значение'),
  type: z.string().describe(later(() => tr('Тип. {list}', { list: Object.entries(FIELD_TYPES).map(([k, v]) => `${k}: ${v.toLowerCase()}`).join(', ') }))),
  required: z.boolean().describe('Обязательное'),
  readonly: z.boolean().describe('Только для чтения: менять это поле ключ не может'),
  unique: z.boolean().optional().describe('Значения не повторяются'),
  personal: z.boolean().optional().describe('Личные данные'),
  hidden: z.enum(['all', 'part']).optional().describe('Значение скрыто. all: секрет, видно только { "filled": true }; part: видна часть, остальное точками. Целиком его открывает операция rows.reveal, записывать можно как обычно'),
  hint: z.string().optional().describe('Подсказка'),
  shownWhen: z.string().optional().describe('Когда поле есть в форме. Если условие не выполнено, присланное значение отбрасывается'),
  requiredWhen: z.string().optional().describe('Когда поле обязательно'),
  result: z.string().optional().describe('Тип значения у поля, которое считает система: formula, rollup и lookup'),
  options: z.array(z.string()).optional().describe('Варианты списка'),
  currency: z.string().nullable().optional().describe('Валюта суммы. null: её выбирают в поле currencyField'),
  currencyField: z.string().optional().describe('Поле, в котором выбирают валюту этой суммы'),
  urlField: z.string().optional().describe('Поле со ссылкой, которую открывает нажатие на это значение'),
  base: z.string().optional().describe('На какую базу ссылается поле'),
  pick: z.string().optional().describe('Значение выбирают из справочника: role, account, category, project, company и других'),
  choice: z.string().optional().describe('Выбрать можно не всё. У поля link подходящие строки покажет операция rows.choices, а в форме процесса processes.choices. У поля user здесь написано, каких сотрудников можно выбрать'),
  onlyYes: z.boolean().optional().describe('Согласие: когда поле обязательно, подходит только true'),
  owner: z.boolean().optional().describe('Кто выбран в этом поле, тот и отвечает за строку. Меняя ответственного, вы меняете и это поле'),
  initial: z.string().optional().describe('Что поставит система, если в новой строке это поле не прислать. null в запросе оставит его пустым'),
});
/** Условие словами: «Вид клиента» равно Компания. */
const whenText = (filter: Filter, fields: FieldDef[]): string => filter.items.map((x) => {
  if (isGroup(x)) return `(${whenText(x, fields)})`;
  const f = fields.find((y) => y.id === x.field);
  const one = f?.type === 'multi' ? { ...f, type: 'list' as const } : f;
  const value = needsValue(x.op) && !isDyn(x.value) ? ` ${(Array.isArray(x.value) ? x.value : [x.value ?? null]).map((v) => String(toHuman(one, v))).join(', ')}` : '';
  return tr('«{name}» {OP_NAMES}{value}', { name: f?.name ?? x.field, OP_NAMES: OP_NAMES[x.op], value });
}).join(filter.match === 'all' ? tr(' и ') : tr(' или '));

/** Чего нет в самом поле: названия баз, ролей, команд и людей, о которых оно говорит. */
export async function fieldNames(ctx: OperationContext, fields: FieldDef[]): Promise<{ bases: Map<string, string>; names: Map<string, string> }> {
  const people = fields.flatMap((f) => (f.type === 'user' && limitsPeople(f.people) ? [f.people] : []));
  const fixed = fields.flatMap((f) => ((f.type === 'user' || f.type === 'team') && f.initial && 'value' in f.initial ? [String(f.initial.value)] : []));
  const names = await whoIs(ctx, [...fixed, ...people.map((p) => p.team)]);
  const roles = people.flatMap((p) => p.roles ?? []);
  if (roles.length) for (const r of await ctx.sql<Named[]>`select id, name from roles where id = any(${roles}::uuid[])`) names.set(r.id, r.name);
  return { bases: await baseNames(ctx), names };
}
export function describeFields(fields: FieldDef[], o: { writable?: Set<string>; bases?: Map<string, string>; names?: Map<string, string> } = {}): z.input<typeof fieldSchema>[] {
  const called = (id: string) => o.names?.get(id);
  return fields.map((f) => ({
    id: f.id, name: f.name, type: f.type, required: !!f.required, readonly: isComputed(f) || (!!o.writable && !o.writable.has(f.id)),
    ...(f.unique ? { unique: true } : {}), ...(f.personal ? { personal: true } : {}), ...(isCovered(f) ? { hidden: f.type === 'secret' || f.shut ? 'all' as const : 'part' as const } : {}), ...(f.hint ? { hint: f.hint } : {}),
    ...(f.showWhen?.items.length ? { shownWhen: whenText(f.showWhen, fields) } : {}), ...(!f.required && f.requiredWhen?.items.length ? { requiredWhen: whenText(f.requiredWhen, fields) } : {}),
    ...(isComputed(f) ? { result: kindOf(f) } : {}), ...(f.options ? { options: f.options.map((x) => x.label) } : {}),
    ...(kindOf(f) === 'money' ? (f.currencyField ? { currency: null, currencyField: fields.find((x) => x.id === f.currencyField)?.name ?? f.currencyField } : { currency: currencyOf(f) }) : {}),
    ...(f.linkBaseId ? { base: o.bases?.get(f.linkBaseId) ?? f.linkBaseId } : {}), ...(f.pick ? { pick: f.pick } : {}),
    // Поля, которого этот ключ не видит, для него и нет.
    ...(urlFieldOf(f, fields) ? { urlField: urlFieldOf(f, fields)!.name } : {}),
    // Само условие не пересказываем: в нём бывают поля и значения, которых этот ключ не видит.
    ...(picks(f) ? { choice: tr('Подходят не все строки этой базы') } : f.type === 'user' && limitsPeople(f.people) ? { choice: peopleText(f.people, { role: called, team: called }) } : {}),
    ...(f.type === 'bool' && f.onlyYes ? { onlyYes: true } : {}), ...(f.type === 'user' && f.owner ? { owner: true } : {}), ...(f.initial ? { initial: initialText(f, (v) => called(String(v)) ?? String(toHuman(f, v))) } : {}),
  }));
}
export const baseNames = async (ctx: OperationContext): Promise<Map<string, string>> =>
  new Map((await ctx.sql<Named[]>`select id, name from bases`).filter((b) => ctx.may('bases', b.id, 'read')).map((b) => [b.id, b.name]));

// ——— Значения внутрь ———

export const valuesInput = z.record(z.string().max(200), z.unknown()).describe(
  'Значения: { "Название поля или id": значение }. Деньги числом в основных единицах (1500.5) или { amount, currency }; список подписью; сотрудник именем, логином или id; связь названием строки или id; файл id; дата ГГГГ-ММ-ДД; null очищает поле',
);
/** 1e-7 записывается цифрами: так же, как это набрал бы человек. */
const digits = (n: number) => n.toLocaleString('en-US', { useGrouping: false, maximumFractionDigits: 20 });
const idIn = (v: unknown): unknown => (typeof v === 'object' && v !== null && !Array.isArray(v) && 'id' in v ? v.id : v);

const DIRECTORY: Record<Pick, string> = { role: 'roles', account: 'accounts', category: 'categories', project: 'projects', rateSet: 'rateSets', kind: 'kinds', base: 'bases', process: 'processes', company: 'companies', grade: 'grades', chat: 'telegramGroups' };
const directories = new WeakMap<OperationContext, Promise<Record<string, Named[]>>>();
/** Справочники глазами этого сотрудника: ровно то, что он видит в списках интерфейса. */
const directory = (ctx: OperationContext): Promise<Record<string, Named[]>> => {
  let d = directories.get(ctx);
  if (!d) directories.set(ctx, (d = ctx.call('GET', '/directory')));
  return d;
};

async function linkIds(ctx: OperationContext, f: FieldDef, v: unknown): Promise<string[]> {
  const out: string[] = [];
  for (const raw of Array.isArray(v) ? v : [v]) {
    const x = idIn(raw);
    if (isUuid(x)) {
      out.push(x);
      continue;
    }
    const no = typeof x === 'number' ? x : Number(/^(?:№\s*)?(\d+)$/.exec(String(x).trim())?.[1] ?? NaN);
    const base = f.linkBaseId!;
    if (!Number.isNaN(no)) {
      const { rows } = await ctx.call('POST', `/bases/${base}/query`, { filter: { match: 'all', items: [{ field: '@no', op: 'eq', value: no }] }, limit: 1 });
      if (!rows.length) throw missing(tr('Строки № {n} нет, или она не открыта этому ключу', { n: String(no) }));
      out.push(rows[0].id);
      continue;
    }
    const list = (await ctx.call<{ id: string; title: string }[]>('GET', `/bases/${base}/lookup?q=${encodeURIComponent(String(x))}`)).map((r) => ({ id: r.id, name: r.title }));
    out.push(choose(list, String(x), tr('Строки «{name}» нет, или она не открыта этому ключу', { name: String(x) })).id);
  }
  return out;
}

/** Человеческие значения в вид, который принимают маршруты. Формат проверят они сами. */
export async function toStored(ctx: OperationContext, fields: FieldDef[], raw: Record<string, unknown>): Promise<RowData> {
  const out: RowData = {};
  const errors: Record<string, string> = {};
  const given = new Set<string>();
  for (const [name, v] of Object.entries(raw)) {
    try {
      const f = findField(fields, name);
      if (given.has(f.id)) throw missing(tr('Поле указано дважды: названием и id'));
      given.add(f.id);
      if (isEmpty(v as Json)) out[f.id] = null;
      else out[f.id] = await storedValue(ctx, f, v, fields, out, given);
    } catch (e) {
      if (!(e instanceof AppError)) throw e;
      errors[name] = e.message;
    }
  }
  if (Object.keys(errors).length) throw fieldErrors(errors);
  return out;
}
async function storedValue(ctx: OperationContext, f: FieldDef, v: unknown, fields: FieldDef[], out: RowData, given: Set<string>): Promise<Json> {
  switch (f.type) {
    case 'money': {
      if (typeof v !== 'object' || v === null) return typeof v === 'number' ? digits(v) : String(v);
      const { amount, currency } = v as { amount?: unknown; currency?: unknown };
      if (typeof amount !== 'number' && typeof amount !== 'string') throw missing(tr('Сумма пишется числом или так: { amount: 1500.5, currency: "USD" }'));
      if (typeof currency === 'string') {
        const code = currency.trim().toUpperCase();
        const chosen = fields.find((x) => x.id === f.currencyField);
        if (chosen) {
          if (given.has(chosen.id) && String(out[chosen.id] ?? code).toUpperCase() !== code) throw missing(tr('Валюта суммы не совпадает с полем «{name}»', { name: chosen.name }));
          out[chosen.id] = code;
        } else if (code !== currencyOf(f)) throw missing(currencyOf(f) ? tr('Это поле хранит суммы в {code}, а пришла сумма в {other}', { code: currencyOf(f)!, other: code }) : tr('Основная валюта компании ещё не выбрана: пришлите сумму просто числом'));
      }
      return typeof amount === 'number' ? digits(amount) : amount;
    }
    case 'list':
    case 'multi': {
      const items = f.type === 'multi' && Array.isArray(v) ? v : [v];
      const chosen = items.map((x) => choose((f.options ?? []).map((o) => ({ id: o.id, name: o.label })), String(idIn(x)), tr('Варианта «{name}» нет', { name: String(idIn(x)) })).id);
      return f.type === 'multi' ? chosen : chosen[0];
    }
    case 'user': return (await findUser(ctx, String(idIn(v)))).id;
    case 'team': return (await findTeam(ctx, String(idIn(v)))).id;
    case 'link': return linkIds(ctx, f, v);
    case 'file': return (Array.isArray(v) ? v : [v]).map((x) => String(idIn(x)));
    default: {
      if (!f.pick) return v as Json;
      return choose((await directory(ctx))[DIRECTORY[f.pick]] ?? [], String(idIn(v)), tr('Значения «{name}» нет в справочнике', { name: String(idIn(v)) })).id;
    }
  }
}

export function fieldErrors(errors: Record<string, string>): AppError {
  return new AppError(400, 'bad', tr('Проверьте значения: {names}', { names: Object.entries(errors).slice(0, 10).map(([k, v]) => tr('«{n}»: {n2}', { n: k, n2: v })).join('; ') }), errors);
}
/** Маршруты называют поля по id. Внешней программе нужны те названия, которыми пишет она. */
export async function named<T>(fields: FieldDef[], fn: () => Promise<T>, prefix = ''): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (!(e instanceof AppError)) throw e;
    const own = Object.entries(e.fields ?? {}).map(([id, text]) => [`${prefix}${fields.find((f) => f.id === id)?.name ?? id}`, text]);
    if (!own.length) throw prefix ? new AppError(e.status, e.code, `${prefix.replace(/\.$/, '')}: ${tr(e.message)}`) : e;
    const found = fieldErrors(Object.fromEntries(own));
    throw new AppError(e.status, e.code, found.message, found.fields);
  }
}

// ——— Значения наружу ———

/** Имена людей и команд для ответа одним запросом. */
export async function whoIs(ctx: { sql: Db }, ids: (string | null | undefined)[]): Promise<Map<string, string>> {
  const list = [...new Set(ids.filter(isUuid))];
  if (!list.length) return new Map();
  return new Map((await ctx.sql<Named[]>`select id, name from users where id = any(${list}::uuid[]) union all select id, name from teams where id = any(${list}::uuid[])`).map((x) => [x.id, x.name]));
}
export const refSchema = z.object({ id: z.string().describe('id'), name: z.string().describe('Имя или название') });
export const ref = (names: Map<string, string>, id: string | null | undefined): Named | null => (id ? { id, name: names.get(id) ?? '' } : null);

export const valuesOutput = z.record(z.string(), z.unknown()).describe(
  'Значения по названиям полей (или по id, если так попросили). Деньги: { amount, currency }; список подписью; сотрудник, команда, связь и файл: { id, name }. Пустых полей в ответе нет',
);
export interface Labels {
  /** Названия связанных строк и файлов из ответа маршрута. */
  labels?: Record<string, string>;
  byId?: boolean;
}
/** Значения нескольких наборов сразу: имена людей и справочников читаются один раз. */
export async function toOutput(ctx: OperationContext, fields: FieldDef[], list: RowData[], o: Labels = {}): Promise<Record<string, unknown>[]> {
  const shown = fields.filter((f) => !f.personal || ctx.rights.extras.includes('personal'));
  const names = await whoIs(ctx, shown.filter((f) => kindOf(f) === 'user' || kindOf(f) === 'team').flatMap((f) => list.map((d) => d[f.id] as string)));
  const picked = shown.some((f) => f.pick && list.some((d) => !isEmpty(d[f.id]))) ? await directory(ctx) : {};
  const nameOf = (id: string, f: FieldDef) => (f.pick ? picked[DIRECTORY[f.pick]]?.find((x) => x.id === id)?.name : (names.get(id) ?? o.labels?.[id])) ?? '';
  return list.map((data) => humanValues(shown, data, nameOf, !!o.byId));
}
/** nameOf: название того, на что ссылается значение. */
export function humanValues(fields: FieldDef[], data: RowData, nameOf: (id: string, f: FieldDef) => string, byId = false): Record<string, unknown> {
  const one = (f: FieldDef): unknown => {
    const v = coverValue(f, data[f.id]) as Json;
    if (isFilledMark(v)) return v;
    const type = kindOf(f);
    const linked = (id: Json) => ({ id, name: nameOf(String(id), f) });
    switch (type) {
      case 'money': return typeof v === 'number' ? { amount: toMajor(v, currencyOf(f, data)), currency: currencyOf(f, data) } : v;
      case 'list': return toHuman(f, v, data);
      case 'multi': return Array.isArray(v) ? v.map((id) => f.options?.find((x) => x.id === id)?.label ?? id) : v;
      case 'user': case 'team': return linked(v);
      case 'link': case 'file': return (Array.isArray(v) ? v : [v]).map(linked);
      case 'text': return f.pick ? linked(v) : v;
      case 'long': case 'number': case 'date': case 'datetime': case 'bool': case 'phone': case 'email': case 'url': case 'currency': return v;
      // Новый вид поля, про который API ещё не знает, не должен отдать лишнего: видно только, что он заполнен.
      default: return { filled: true };
    }
  };
  return Object.fromEntries(fields.filter((f) => !isEmpty(data[f.id])).map((f) => [keyOf(f, fields, byId), one(f)]));
}

// ——— Условия ———

const OPS = ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'has', 'in', 'soon', 'empty', 'filled'] as const;
const condition = z.strictObject({
  field: z.string().max(200).describe('Название поля, его id или системное: @no номер, @created создана, @updated изменена, @owner ответственный, @team команда'),
  op: z.enum(OPS).default('eq').describe('Сравнение: eq равно, ne не равно, gt больше, gte не меньше, lt меньше, lte не больше, has содержит, in одно из, soon дата в ближайшие дни начиная с сегодняшнего, empty пусто, filled заполнено'),
  value: z.unknown().optional().describe('Значение, как в поле. Для in массив, для soon число дней. { "ref": "today" | "now" | "me" | "my.team" } подставится само'),
});
const group = <T extends z.ZodType>(item: T) => z.strictObject({ match: z.enum(['all', 'any']).default('all').describe('all: подходят все условия, any: хотя бы одно'), items: z.array(item).max(50).describe('Условия') });
export const filterInput = z.union([z.array(condition).max(50), group(z.union([condition, group(condition)]))]).describe(
  'Условие отбора: список условий, которые должны выполняться вместе, или { match: "all" | "any", items: [...] }, где внутри может быть ещё одна группа',
);
type FilterInput = z.output<typeof filterInput>;

export async function toFilter(ctx: OperationContext, fields: FieldDef[], raw: FilterInput | undefined): Promise<Filter | null> {
  if (!raw) return null;
  const all = [...fields, ...SYSTEM_FIELDS];
  const one = async (c: z.output<typeof condition>): Promise<Condition> => {
    const f = findField(all, c.field);
    const base = { id: '', field: f.id, op: c.op as Op };
    if (c.op === 'empty' || c.op === 'filled') return base;
    if (c.value === undefined || c.value === null) throw missing(tr('В условии по полю «{name}» нет значения', { name: f.name }));
    if (typeof c.value === 'object' && !Array.isArray(c.value) && 'ref' in c.value) return { ...base, value: { ref: String(c.value.ref) } };
    if (c.op === 'soon') {
      const days = soonDays(c.value);
      if (days === null) throw missing(tr('Поле «{name}»: напишите, сколько дней считать ближайшими, от 0 до {n}', { name: f.name, n: MAX_SOON }));
      return { ...base, value: days };
    }
    const value = async (v: unknown): Promise<Json> => {
      const plain: FieldDef = { ...f, type: kindOf(f), currencyField: undefined };
      if (plain.type === 'text' || plain.type === 'long' || c.op === 'has' && !['list', 'multi', 'link', 'user', 'team'].includes(plain.type)) return f.pick ? storedValue(ctx, plain, v, [], {}, new Set()) : String(v);
      const s = await storedValue(ctx, plain, v, [], {}, new Set());
      const r = parseValue(plain, s);
      if (!r.ok) throw missing(tr('Условие по полю «{name}»: {error}', { name: f.name, error: r.error }));
      return Array.isArray(r.value) && c.op !== 'in' && r.value.length === 1 && plain.type !== 'link' ? r.value[0] : (r.value ?? null);
    };
    return { ...base, value: c.op === 'in' ? (await Promise.all((Array.isArray(c.value) ? c.value : [c.value]).map(value))).flat() : await value(c.value) };
  };
  if (Array.isArray(raw)) return raw.length ? { match: 'all', items: await Promise.all(raw.map(one)) } : null;
  const items = await Promise.all(raw.items.map(async (x) => ('items' in x ? { match: x.match, items: await Promise.all(x.items.map(one)) } : one(x))));
  return items.length ? { match: raw.match, items } : null;
}

// ——— Страницы ———

export const paging = (max: number, usual: number) => ({
  limit: z.number().int().min(1).max(max).default(usual).describe(later(() => tr('Сколько вернуть, до {max}', { max }))),
  offset: z.number().int().min(0).default(0).describe('Сколько пропустить. Для следующей страницы возьмите next из ответа'),
});
export const pageOutput = {
  total: z.number().describe('Сколько всего подходит'),
  next: z.number().nullable().describe('offset следующей страницы. null: это последняя'),
};
/** Предел просмотров действует и на ключ, и на агента: неполный список нельзя выдать за полный. */
export const limitOutput = z.string().nullable().describe('Предел просмотров базы кончился: часть строк не показана, здесь написано, когда продолжить. null: показано всё');
export const nextOf = (offset: number, got: number, total: number): number | null => (got && offset + got < total ? offset + got : null);
export const keysInput = z.enum(['name', 'id']).default('name').describe('Чем назвать поля в ответе: названиями или id. id не меняются, если поле переименуют');
export const time = z.string().describe('Время в UTC, ISO 8601');
