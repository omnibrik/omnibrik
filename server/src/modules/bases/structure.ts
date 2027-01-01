// Базы и поля: создание, правка, смена типа, архив.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { formulaDeps, formulaProblem, usesRate } from '@crm/shared/formula';
import { initialRef, inTotals, limitsPeople, mayInitial, MINE, refsIn, renameRefs, rowRefs, siblingsIn, veiled } from '@crm/shared/choose';
import {
  cleanFilter, COMPUTED, FIELD_TYPES, filterFields, isComputed, isEmpty, isGathered, isMasked, kindOf, MASK_TYPES, MAX_MASK, mayLead, OPS, ownerFieldOf, parseValue, renameFields, ROLLUPS, showLoop, type FieldDef, type FieldType, type Filter, type Json, type Op, type PeopleRule, type RollupOp, type RowData,
} from '@crm/shared/fields';
import { MATCH_TYPES } from '@crm/shared/match';
import { bookedWith, byShift, isBooked, serviceProblem, slotProblem, stayProblem, type SlotRules, type StayRules } from '@crm/shared/slots';
import { tr } from '@crm/shared/i18n';
import { COLORS } from '@crm/shared/directory';
import { baseGrant, can } from '@crm/shared/rights';
import { currencyOf, isCurrency, rescale, toMajor } from '@crm/shared/money';
import { read } from '../../core/read.ts';
import { me, need, scopeSql, type SessionUser } from '../../core/access.ts';
import { randomUUID } from 'node:crypto';
import { AppError, bad, conflict, forbidden, missing } from '../../core/errors.ts';
import { audit, emit } from '../../core/events.ts';
import { stays } from '../../core/base-fields.ts';
import { inside, leaving } from '../../core/inside.ts';
import { loadBase, loadFields, toField, withFormulas } from '../../core/rows.ts';
import { secretPrint, shortId } from '../../core/security.ts';
import { dropSlots, holding, rebuildSlots } from '../../core/slots.ts';
import { keepSecrets, type Pending } from '../../core/vault.ts';
import type { Db } from '../../db.ts';
import { loadLabels } from '../../core/rows.ts';
import { lockBase, openBase, titleable, visibleFields } from './common.ts';
import { sharesViews } from './views.ts';
import { needFresh } from '../auth/session.ts';
import { loadRules } from '../health/rules.ts';
import { slotSchema, staySchema } from '../portal/slot-schema.ts';
import { peopleNames, recalc, rewriteRows, textParser, toText } from './convert.ts';
import { saveCopy } from './copies.ts';
import { buildGathered, fieldsChanged, gatherAgain, holdSources, needNoGathered, needNoLoop, readWhere, refill } from './gathered.ts';
import { followField, following, type Following } from './owner.ts';
import { initialSchema, peopleSchema } from './pick-schema.ts';
import { forgetFormulas, forgetGathered, forgetText, needNoSecretValue, needRevealAll, secretTexts } from './secrets.ts';

const id = z.object({ id: z.guid() });
const fieldId = z.object({ id: z.string().min(1).max(60) });
const name = z.string().trim().min(1, 'Напишите название').max(80, 'Слишком длинное название');
/** Фигурные скобки заняты формулами: {Название}. */
const fieldName = name.refine((s) => !/[{}]/.test(s), 'В названии поля нельзя использовать фигурные скобки');
const option = z.object({ id: z.string().max(60).optional(), label: z.string().trim().min(1, 'Напишите вариант').max(100), color: z.enum(COLORS).optional() });
/** Условие на соседние поля. Значение постоянное: строка ничего, кроме своих полей, не знает. */
const when: z.ZodType<Filter> = z.lazy(() => z.object({
  match: z.enum(['all', 'any']),
  items: z.array(z.union([when, z.object({ id: z.string().max(60), field: z.string().max(60), op: z.enum(Object.keys(OPS) as [Op, ...Op[]]), value: z.union([z.string().max(1000), z.number(), z.boolean(), z.null(), z.array(z.string().max(200)).max(300)]).optional() })])).max(30),
}));
/** То же, но сравнить можно и с соседним полем: какие строки разрешено выбрать. */
const whichRows: z.ZodType<Filter> = z.lazy(() => z.object({
  match: z.enum(['all', 'any']),
  items: z.array(z.union([whichRows, z.object({ id: z.string().max(60), field: z.string().max(60), op: z.enum(Object.keys(OPS) as [Op, ...Op[]]), value: z.union([z.strictObject({ ref: z.string().max(200) }), z.string().max(1000), z.number(), z.boolean(), z.null(), z.array(z.string().max(200)).max(300)]).optional() })])).max(30),
}));
const fieldBody = z.object({
  /** Только из документа настройки: на id полей ссылаются процессы и кадры. */
  id: z.string().regex(/^[\w-]{1,60}$/).optional(),
  name: fieldName,
  type: z.enum(Object.keys(FIELD_TYPES) as [FieldType, ...FieldType[]]),
  required: z.boolean().optional(),
  unique: z.boolean().optional(),
  personal: z.boolean().optional(),
  hint: z.string().trim().max(300).optional(),
  options: z.array(option).max(300).optional(),
  linkBaseId: z.guid().optional(),
  expr: z.string().max(2000).optional(),
  /** Формулу с курсом пересчитывать ещё и раз в сутки. */
  daily: z.boolean().nullish(),
  /** Валюта суммы: постоянная или выбранная в соседнем поле. Без обеих: основная. */
  currency: z.string().max(10).nullish(),
  currencyField: z.string().max(60).nullish(),
  /** Нажатие на значение открывает ссылку из этого соседнего поля. null: ничего не открывает. */
  urlField: z.string().max(60).nullish(),
  resultType: z.enum(['number', 'money', 'text', 'date']).optional(),
  /** Сколько знаков телефона, почты или текста видно. null: видно всё. */
  mask: z.number().int().min(0).max(MAX_MASK).nullish(),
  /** Показывать и требовать поле только при таких значениях соседних. null убирает условие. */
  showWhen: when.nullish(),
  requiredWhen: when.nullish(),
  /** Сводное поле и поле из связанной строки: см. FieldDef. */
  via: z.string().max(60).nullish(),
  back: z.boolean().nullish(),
  op: z.enum(Object.keys(ROLLUPS) as [RollupOp, ...RollupOp[]]).nullish(),
  of: z.string().max(60).nullish(),
  /** У связи: какие строки можно выбрать. null: любые. */
  where: whichRows.nullish(),
  by: z.string().max(60).nullish(),
  partial: z.boolean().nullish(),
  into: z.string().max(10).nullish(),
  /** Для «Дата и время»: выбирать только свободное время. null: обычные дата и время. */
  slot: slotSchema(when).nullish(),
  /** Для «Дата»: бронь по дням до соседней даты. null: обычная дата. */
  stay: staySchema(when).nullish(),
  /** Для «Сотрудник»: кого можно выбрать. null: всех. */
  people: peopleSchema.nullish(),
  /** Для «Сотрудник»: он и отвечает за строку. Такое поле в базе одно. */
  owner: z.boolean().nullish(),
  /** Для обязательного «Да или нет»: подходит только «Да». */
  onlyYes: z.boolean().nullish(),
  /** Что стоит в новой строке, если поле не прислали. null: ничего. */
  initial: initialSchema.nullish(),
  /** Складывать ли в итогах таблицы. null: решает система по названию поля. */
  total: z.boolean().nullish(),
});
type FieldBody = z.infer<typeof fieldBody>;
const baseBody = z.object({ name, icon: z.string().max(40).optional(), about: z.string().trim().max(500).optional(), /** По каким полям искать похожую строку при добавлении. null: по телефонам и почте. */ doubles: z.array(z.string().max(60)).max(10).nullish() });

/** На эти поля опираются кадры и зарплаты: их можно переименовать, но не удалить и не сменить тип. */
const SYSTEM: Record<string, string[]> = { staff: ['st_name', 'st_status', 'st_user', 'st_team', 'st_hired', 'st_rate'] };
/**
 * Чьё поле не даёт убрать базу. Ссылки баз и полей, которые уходят этим же документом, не мешают, но базы только если уйдут они все:
 * на кого опирается хоть одна из остающихся, тот тоже остаётся, и так по цепочке.
 */
async function holdsBase(tx: Db, baseId: string): Promise<{ type: string; name: string; base: string } | null> {
  const all = [...new Set([baseId, ...leaving()])];
  const refs = await tx<{ type: string; name: string; from: string; base: string; to: string }[]>`select f.type, f.name, f.base_id as from, b.name as base, x.to from fields f join bases b on b.id = f.base_id,
    lateral (select f.config ->> 'linkBaseId' as to where f.type = 'link' union select n ->> 'base' from jsonb_array_elements(coalesce(f.config -> 'needs', '[]'::jsonb)) n where f.type in ('rollup', 'lookup')) x
    where x.to = any(${all}) and x.to <> f.base_id::text and f.id <> all(${all}) and f.archived_at is null and b.archived_at is null order by f.type = 'link' desc, f.id`;
  const go = new Set(all);
  for (const b of await tx<{ id: string; key: string | null }[]>`select id, key from bases where id::text = any(${all})`) if (b.key && SYSTEM[b.key]) go.delete(b.id);
  for (let was = -1; was !== go.size;) {
    was = go.size;
    for (const r of refs) if (go.has(r.to) && !go.has(r.from)) go.delete(r.to);
  }
  return go.has(baseId) ? null : (refs.find((r) => r.to === baseId && !go.has(r.from)) ?? null);
}
const needFree = (base: { key: string | null }, id: string) => {
  if (base.key && SYSTEM[base.key]?.includes(id)) throw bad('На это поле опираются кадры и зарплаты. Его можно переименовать, но не удалить и не сменить тип');
};
/** Поля, которые останутся и после этого документа: остальные уйти соседу не мешают. */
const live = (fields: FieldDef[]): FieldDef[] => { const gone = new Set(leaving()); return gone.size ? fields.filter((f) => !gone.has(f.id)) : fields; };
/** Поле, из которого суммы берут валюту, держит их точность. */
const needNoMoney = (fields: FieldDef[], f: FieldDef) => {
  const user = fields.find((x) => x.currencyField === f.id);
  if (user) throw bad(tr('Из этого поля берёт валюту поле «{name}». Сначала выберите ему другую валюту', { name: user.name }));
};
/** Поле, к которому записывают на время, держит чужую занятость. */
const needNoSlot = (fields: FieldDef[], f: FieldDef) => {
  const user = fields.find((x) => bookedWith(x).includes(f.id));
  if (!user) return;
  if (user.slot?.service === f.id) throw bad(tr('Из этого поля берёт услугу поле «{name}». Сначала измените там, сколько длится запись', { name: user.name }));
  if (user.stay?.until === f.id) throw bad(tr('Этим полем заканчивается бронь, которую начинает поле «{name}». Сначала измените её там', { name: user.name }));
  throw bad(tr('К этому полю записывает на время поле «{name}». Сначала измените там, к кому запись', { name: user.name }));
};
/** По этому полю услуги в другой базе считают длительность записи или тех, кто принимает. */
async function needNoService(db: Db, f: FieldDef): Promise<void> {
  const [user] = await db`select f.name, b.name as base from fields f join bases b on b.id = f.base_id
    where ${stays(db)} and f.type = 'datetime' and (f.config -> 'slot' ->> 'serviceMinutes' = ${f.id} or f.config -> 'slot' -> 'serviceWho' ? ${f.id}) limit 1`;
  if (user) throw bad(tr('По этому полю считает длительность записи или тех, кто принимает, поле «{name}» базы «{base}». Сначала измените его там', { name: user.name, base: user.base }));
  // У формы процесса бывают свои правила. Ссылка на неё уже у клиентов, и без поля она остановилась бы.
  const [form] = await db`select p.name from processes p join process_versions v on v.process_id = p.id and v.version = p.published
    where p.archived_at is null and jsonb_path_exists(v.def, '$.**.slot ? (!exists(@.same) && (@.serviceMinutes == $id || @.serviceWho[*] == $id))', jsonb_build_object('id', ${f.id}::text)) order by p.name limit 1`;
  if (form) throw bad(tr('По этому полю считает длительность записи или тех, кто принимает, форма процесса «{name}». Сначала измените правила там и опубликуйте процесс', { name: form.name }));
}
/** Правила записи на время: соседнее поле, роли и строки должны существовать. */
async function readSlot(db: Db, fields: FieldDef[], f: FieldDef, wanted: SlotRules): Promise<SlotRules> {
  const { same: _, by, roles, where, team, crowd, service, serviceMinutes, serviceWho, ...rules } = wanted;
  const near = fields.find((x) => x.id === by);
  const shifts = byShift(rules);
  const slot: SlotRules = { ...rules, ...(by ? { by } : {}), ...(service && (serviceMinutes || serviceWho?.length) ? { service, ...(serviceMinutes ? { serviceMinutes } : {}), ...(serviceWho?.length ? { serviceWho: [...new Set(serviceWho)] } : {}) } : {}), ...(shifts && team && near?.type !== 'user' ? { team } : {}), ...(shifts && crowd && near?.type === 'link' ? { crowd } : {}) };
  const problem = slotProblem({ ...f, slot: { ...slot, roles } }, fields.filter((x) => x.id !== f.id));
  if (problem) throw bad(problem, { slot: problem });
  if (slot.service) {
    const there = new Map<string, FieldDef[]>();
    const load = async (id: string | undefined) => void (id && !there.has(id) && there.set(id, await loadFields(db, id)));
    const from = fields.find((x) => x.id === slot.service)!.linkBaseId!;
    await load(from);
    for (const x of there.get(from)!) if (slot.serviceWho?.includes(x.id)) await load(x.linkBaseId);
    const wrong = serviceProblem({ ...f, slot }, fields, (id) => there.get(id));
    if (wrong) throw bad(wrong, { slot: wrong });
  }
  if (slot.team && !(await db`select 1 from teams where id::text = ${slot.team}`).length) throw bad(tr('Поле «{name}»: выбранной команды больше нет', { name: f.name }), { slot: 'Выберите команду из списка' });
  if ((near?.type === 'user' || shifts) && roles?.length) {
    const known = await db<{ id: string }[]>`select id from roles where id::text = any(${roles})`;
    if (known.length < new Set(roles).size) throw bad(tr('Поле «{name}»: выбранной роли больше нет', { name: f.name }), { slot: 'Выберите роль из списка' });
    slot.roles = known.map((r) => r.id);
  }
  if (near?.type === 'link' && where?.items.length) {
    const target = await loadFields(db, near.linkBaseId!);
    const ready = cleanFilter(where, target);
    if (filterFields(ready).length < filterFields(where).length) throw bad(tr('Поле «{name}»: условие на строки для записи заполнено не до конца', { name: f.name }), { slot: 'Заполните условие' });
    needNoSecretValue(target, ready);
    slot.where = ready;
  }
  return slot;
}
/** Правила брони по дням: соседние поля и условие на места. */
async function readStay(db: Db, fields: FieldDef[], f: FieldDef, wanted: StayRules): Promise<StayRules> {
  const { same: _, by, where, ...rules } = wanted;
  const stay: StayRules = { ...rules, ...(by ? { by } : {}) };
  const problem = stayProblem({ ...f, stay }, fields.filter((x) => x.id !== f.id));
  if (problem) throw bad(problem, { stay: problem });
  if (by && where?.items.length) {
    const target = await loadFields(db, fields.find((x) => x.id === by)!.linkBaseId!);
    const ready = cleanFilter(where, target);
    if (filterFields(ready).length < filterFields(where).length) throw bad(tr('Поле «{name}»: условие на места заполнено не до конца', { name: f.name }), { stay: 'Заполните условие' });
    needNoSecretValue(target, ready);
    stay.where = ready;
  }
  return stay;
}
/** Какие строки можно выбрать: поля связанной базы на месте, а сравнить можно с соседним полем, полем связанной с ним строки и тем, кто заполняет. */
async function readPick(db: Db, baseId: string, fields: FieldDef[], f: FieldDef, wanted: Filter): Promise<Filter> {
  const others = fields.filter((x) => x.id !== f.id);
  const there = f.linkBaseId === baseId ? [...others, f] : await loadFields(db, f.linkBaseId!);
  const bases = new Map<string, FieldDef[]>();
  for (const id of siblingsIn(wanted, 'row')) {
    const to = others.find((x) => x.id === id)?.linkBaseId;
    if (to && !bases.has(to)) bases.set(to, await loadFields(db, to));
  }
  const known = new Set(rowRefs(others, f, (id) => bases.get(id)).map((x) => x.id));
  if (refsIn(wanted).some((r) => !known.has(r))) throw bad(tr('Поле «{name}»: условие сравнивает с полем, которого нет в этой базе', { name: f.name }), { where: 'Выберите другое поле' });
  return readWhere(there, wanted, f.name, true);
}
async function readPeople(db: Db, f: FieldDef, wanted: PeopleRule): Promise<PeopleRule> {
  const roles = [...new Set(wanted.roles ?? [])];
  const known = roles.length ? (await db<{ id: string }[]>`select id from roles where id::text = any(${roles})`).map((r) => r.id) : [];
  if (known.length < roles.length) throw bad(tr('Поле «{name}»: выбранной роли больше нет', { name: f.name }), { people: 'Выберите роль из списка' });
  if (wanted.team && wanted.team !== MINE && !(await db`select 1 from teams where id::text = ${wanted.team} and archived_at is null`).length) throw bad(tr('Поле «{name}»: выбранной команды больше нет', { name: f.name }), { people: 'Выберите команду из списка' });
  return { ...(known.length ? { roles: known } : {}), ...(wanted.team ? { team: wanted.team } : {}) };
}
/** Начальное значение хранится готовым к записи: разбирать его при создании каждой строки незачем. */
async function readInitial(db: Db, f: FieldDef, wanted: NonNullable<FieldDef['initial']>): Promise<FieldDef['initial']> {
  const fail = (text: string) => bad(tr('Поле «{name}», начальное значение: {error}', { name: f.name, error: text.toLowerCase() }), { initial: text });
  if ('ref' in wanted) {
    if (initialRef(f.type) !== wanted.ref) throw fail(tr('Для этого типа поля оно не подходит'));
    return { ref: wanted.ref };
  }
  if (isEmpty(wanted.value)) return undefined;
  const r = parseValue({ ...f, currencyField: undefined }, wanted.value);
  if (!r.ok) throw fail(r.error);
  if ((f.type === 'user' || f.type === 'team') && !(await db`select 1 from ${db(f.type === 'user' ? 'users' : 'teams')} where id::text = ${String(r.value)}`).length) throw fail(tr('Выберите из списка'));
  if (f.unique) throw fail(tr('У поля без повторов оно встало бы только в одну строку'));
  return r.value === undefined ? undefined : { value: r.value };
}
/** Поле, по которому отбирают строки для выбора, просто так не убрать: выбирать стало бы нечего. */
async function needNoPick(db: Db, field: FieldDef): Promise<void> {
  const list = await db`select f.id, f.name, f.config -> 'where' as rule, b.name as base from fields f join bases b on b.id = f.base_id
    where ${stays(db)} and f.type = 'link' and f.id <> ${field.id} and f.config ? 'where'`;
  const user = list.find((x) => filterFields(x.rule).includes(field.id) || refsIn(x.rule).some((r) => r.split('.').slice(1).includes(field.id)));
  if (user) throw bad(tr('По этому полю отбирает строки поле «{name}» базы «{base}». Сначала измените там, какие строки можно выбрать', { name: user.name, base: user.base }));
}
const NOT_UNIQUE = ['long', 'multi', 'bool', 'file', 'link', ...COMPUTED];
/** Поле, от которого зависит показ или обязательность другого, просто так не убрать. */
const needNoWhen = (fields: FieldDef[], f: FieldDef) => {
  const user = fields.find((x) => x.id !== f.id && [x.showWhen, x.requiredWhen].some((w) => filterFields(w).includes(f.id)));
  if (user) throw bad(tr('От этого поля зависит, когда показывать или требовать поле «{name}». Сначала измените там условие', { name: user.name }));
};
/** Условия поля: проверяет, что все соседние поля на месте, и приводит значения к виду для хранения. */
function readWhen(fields: FieldDef[], f: FieldDef, b: FieldBody): Pick<FieldDef, 'showWhen' | 'requiredWhen'> {
  const out: Pick<FieldDef, 'showWhen' | 'requiredWhen'> = {};
  const others = fields.filter((x) => x.id !== f.id);
  for (const key of ['showWhen', 'requiredWhen'] as const) {
    const wanted = b[key];
    if (!wanted?.items.length || (key === 'requiredWhen' && isComputed(f))) continue;
    const used = filterFields(wanted);
    if (used.includes(f.id)) throw bad(tr('Условие поля «{name}» не может зависеть от него самого', { name: f.name }), { [key]: 'Выберите другое поле' });
    if (used.some((x) => !others.some((y) => y.id === x))) throw bad(tr('В условии поля «{name}» указано поле, которого нет в этой базе', { name: f.name }), { [key]: 'Выберите другое поле' });
    const ready = cleanFilter(wanted, others);
    if (filterFields(ready).length < used.length) throw bad(tr('Условие поля «{name}» заполнено не до конца', { name: f.name }), { [key]: 'Заполните условие' });
    needNoSecretValue(others, ready);
    out[key] = ready;
  }
  if (out.showWhen && showLoop([...others, { ...f, ...out }])) throw bad(tr('Поле «{name}» и поля из его условия показывались бы по кругу: каждое ждёт другое', { name: f.name }), { showWhen: 'Выберите другое поле' });
  return out;
}

/** Собирает поле из запроса: лишние для типа настройки отбрасывает, вариантам даёт id. */
async function buildField(db: Db, baseId: string, fields: FieldDef[], b: FieldBody, old?: FieldDef): Promise<FieldDef> {
  const wanted = !old && inside() && b.id && !(await db`select 1 from fields where id = ${b.id}`).length ? b.id : null;
  const id = old?.id ?? wanted ?? shortId();
  if (fields.some((f) => f.id !== id && f.name.toLowerCase() === b.name.toLowerCase())) throw bad(tr('Поле «{name}» в этой базе уже есть', { name: b.name }), { name: 'Уже есть в этой базе' });
  /** Ключи вариантов из запроса и те, под которыми варианты сохранятся. */
  const keys = new Map<string, string>();
  const f: FieldDef = { id, name: b.name, type: b.type, required: !isComputed(b) && !!b.required, unique: !!b.unique && !NOT_UNIQUE.includes(b.type), personal: !!b.personal };
  if (b.hint) f.hint = b.hint;
  if (isGathered(b)) {
    const g = await buildGathered(db, baseId, fields, {
      ...f, via: b.via ?? undefined, back: b.back ?? undefined, op: b.op ?? undefined, of: b.of ?? undefined, where: b.where ?? undefined, by: b.by ?? undefined, partial: b.partial ?? undefined, into: b.into ?? undefined,
    });
    Object.assign(g, readWhen(fields, g, b), totalOf(g, b), leadsTo(fields, g, b, old));
    await needNoLoop(db, g);
    return g;
  }
  if (typeof b.mask === 'number' && MASK_TYPES.includes(b.type)) f.mask = b.mask;
  if (b.type === 'list' || b.type === 'multi') {
    const labels = new Set<string>();
    const ids = new Set<string>();
    f.options = (b.options ?? []).map((o) => {
      // Документ настройки приносит свои ключи. С одинаковыми все эти варианты стали бы одним.
      if (o.id && ids.has(o.id)) throw bad(tr('У варианта «{label}» тот же ключ, что у другого: {id}', { label: o.label, id: o.id }), { options: 'Варианты не должны повторяться' });
      if (o.id) ids.add(o.id);
      if (labels.has(o.label.toLowerCase())) throw bad(tr('Вариант «{label}» указан дважды', { label: o.label }), { options: 'Варианты не должны повторяться' });
      labels.add(o.label.toLowerCase());
      const known = inside() ? !!o.id : old?.options?.some((x) => x.id === o.id);
      const own = known ? o.id! : shortId();
      if (o.id) keys.set(o.id, own);
      return { id: own, label: o.label, ...(o.color ? { color: o.color } : {}) };
    });
  }
  if (b.type === 'link') {
    const [target] = await db`select 1 from bases where id = ${b.linkBaseId ?? null} and archived_at is null`;
    if (!target) throw bad('Выберите, с какой базой связать', { linkBaseId: 'Выберите базу' });
    f.linkBaseId = b.linkBaseId;
    if (b.where?.items.length) f.where = await readPick(db, baseId, fields, f, b.where);
  }
  if (b.type === 'user' && limitsPeople(b.people)) f.people = await readPeople(db, f, b.people);
  if (b.type === 'user' && b.owner) {
    const other = fields.find((x) => x.id !== id && x.type === 'user' && x.owner);
    if (other) throw bad(tr('За строку уже отвечает тот, кто выбран в поле «{name}». Сначала снимите отметку там', { name: other.name }), { owner: 'Такое поле в базе одно' });
    f.owner = true;
  }
  if (b.type === 'bool' && b.onlyYes && (b.required || b.requiredWhen?.items.length)) f.onlyYes = true;
  if (b.type === 'formula') {
    const others = [...fields.filter((x) => x.id !== id), { ...f, expr: b.expr ?? '' }];
    const problem = formulaProblem(b.expr ?? '', others, id);
    if (problem) throw bad(problem, { expr: problem });
    const secret = fields.find((x) => x.type === 'secret' && formulaDeps(b.expr ?? '', others).has(x.id));
    if (secret) throw bad(tr('Формула не может брать секрет «{name}»: его значение стало бы видно всем', { name: secret.name }), { expr: 'Уберите из формулы секрет' });
    f.expr = b.expr;
    if (b.daily && usesRate(f.expr!)) f.daily = true;
    f.resultType = b.resultType ?? 'number';
    // Формула по личному полю сама становится личной, иначе она раскроет его значение.
    if ([...formulaDeps(f.expr!, others)].some((x) => fields.find((y) => y.id === x)?.personal)) f.personal = true;
    await needNoLoop(db, f);
  }
  if (b.type === 'datetime' && b.slot) f.slot = await readSlot(db, fields, f, b.slot as SlotRules);
  if (b.type === 'date' && b.stay) f.stay = await readStay(db, fields, f, b.stay as StayRules);
  if (b.type === 'money' || (b.type === 'formula' && f.resultType === 'money')) {
    if (b.currencyField) {
      if (fields.find((x) => x.id === b.currencyField)?.type !== 'currency') throw bad('Выберите поле с валютой', { currencyField: 'Нужно поле типа «Валюта»' });
      f.currencyField = b.currencyField;
    } else if (b.currency) {
      if (!isCurrency(b.currency)) throw bad(tr('Валюты «{currency}» нет в списке', { currency: b.currency }), { currency: 'Выберите из списка' });
      f.currency = b.currency;
    }
  }
  // Вариант, который добавили этим же сохранением, получил новый ключ.
  const renamed = (v: Json): Json => (Array.isArray(v) ? v.map(renamed) : typeof v === 'string' ? (keys.get(v) ?? v) : v);
  if (b.initial && mayInitial(f)) f.initial = await readInitial(db, f, 'value' in b.initial ? { value: renamed(b.initial.value) } : b.initial);
  if (!f.initial) delete f.initial;
  return Object.assign(f, readWhen(fields, f, b), totalOf(f, b), leadsTo(fields, f, b, old));
}
/** Поле со ссылкой, которую открывает нажатие. Прежнее могли удалить или сменить ему вид: это не мешает менять остальное. */
function leadsTo(fields: FieldDef[], f: FieldDef, b: FieldBody, old?: FieldDef): Pick<FieldDef, 'urlField'> {
  if (!b.urlField || !mayLead(f)) return {};
  const near = fields.find((x) => x.id === b.urlField && x.id !== f.id);
  if (near && kindOf(near) === 'url') return { urlField: near.id };
  if (b.urlField === old?.urlField) return {};
  throw bad(tr('Поле «{name}»: ссылку для нажатия берут из поля вида «Ссылка» этой же базы', { name: f.name }), { urlField: 'Выберите поле со ссылкой' });
}
/** Ответ, который система дала бы и сама, не хранится: иначе переименованный «Номер» складывался бы по старому ответу. */
const totalOf = (f: FieldDef, b: FieldBody): Pick<FieldDef, 'total'> => (['number', 'money'].includes(kindOf(f)) && typeof b.total === 'boolean' && b.total !== inTotals({ ...f, total: undefined }) ? { total: b.total } : {});

export async function insertField(db: Db, baseId: string, f: FieldDef): Promise<void> {
  const { id, name, type, required, unique, personal, ...config } = f;
  await db`insert into fields (id, base_id, name, type, config, required, is_unique, personal, position)
    values (${id}, ${baseId}, ${name}, ${type}, ${db.json(config as never)}, ${!!required}, ${!!unique}, ${!!personal}, (select coalesce(max(position), -1) + 1 from fields where base_id = ${baseId}))`;
}
async function saveField(db: Db, f: FieldDef): Promise<void> {
  const { id, name, type, required, unique, personal, ...config } = f;
  await db`update fields set name = ${name}, type = ${type}, config = ${db.json(config as never)}, required = ${!!required}, is_unique = ${!!unique}, personal = ${!!personal} where id = ${id}`;
}
/** Создаёт поле внутри своей транзакции: нужно импорту. */
export async function addField(db: Db, user: SessionUser, baseId: string, body: FieldBody): Promise<FieldDef> {
  const base = await lockBase(db, baseId);
  const fields = await loadFields(db, baseId);
  if (fields.length >= 200) throw bad('В базе уже 200 полей, это предел');
  const f = await buildField(db, baseId, fields, body);
  await insertField(db, baseId, f);
  if (isGathered(f)) await holdSources(db, [f.from!]);
  if (isComputed(f)) await recalc(db, baseId, [...fields, f], isGathered(f) ? new Set([f.id]) : undefined, f.id);
  await audit(db, { userId: user.id, action: 'create', entity: 'field', entityId: f.id, title: `${base.name}: ${f.name}` });
  await changed(db, baseId);
  return f;
}
/** Нажатие на значение поля будет открывать ссылку из соседнего. Свою настройку человека не меняет: нужно импорту. */
export async function leadTo(db: Db, user: SessionUser, baseId: string, fieldId: string, urlField: string): Promise<void> {
  const base = await lockBase(db, baseId);
  const fields = await loadFields(db, baseId);
  const old = fields.find((f) => f.id === fieldId);
  const to = fields.find((f) => f.id === urlField);
  if (!old || !mayLead(old) || fields.some((f) => f.id === old.urlField) || !to || kindOf(to) !== 'url') return;
  const f = { ...old, urlField };
  await saveField(db, f);
  await audit(db, { userId: user.id, action: 'change', entity: 'field', entityId: f.id, title: `${base.name}: ${f.name}`, data: { before: old, after: f } });
  await changed(db, baseId);
}
/** Право «Базы» не открывает личное: иначе хватило бы снять отметку. */
function needPersonal(user: SessionUser, f: FieldDef): void {
  if (f.personal && !can(user.access, 'personal')) throw forbidden(tr('Поле «{name}» личное. Открыть его другим может только тот, кто сам видит личные данные', { name: f.name }));
}
/** Видит ли он это поле во всех строках: тогда ему можно показать примеры значений. */
function seesColumn(user: SessionUser, baseId: string, fields: FieldDef[], f: FieldDef): boolean {
  const grant = baseGrant(user.access, baseId);
  return grant.view === 'all' && visibleFields(user, fields, grant).some((x) => x.id === f.id);
}
/** Личное поле делает личными и формулы, которые на него ссылаются. */
async function spreadPersonal(db: Db, fields: FieldDef[]): Promise<void> {
  const personal = new Set(fields.filter((f) => f.personal).map((f) => f.id));
  const ids = fields.filter((f) => f.type === 'formula' && !f.personal && [...formulaDeps(f.expr ?? '', fields)].some((x) => personal.has(x))).map((f) => f.id);
  if (ids.length) await db`update fields set personal = true where id = any(${ids})`;
}
async function changed(db: Db, baseId: string): Promise<void> {
  await emit(db, 'push', { userIds: 'all', topic: 'processes' }); // обновляет справочники
  await emit(db, 'push', { userIds: 'all', topic: `rows:${baseId}` });
}
async function lockField(db: Db, id: string, archived = false) {
  const [r] = await db`select base_id from fields where id = ${id}`;
  if (!r) throw missing('Такого поля нет');
  const base = await lockBase(db, r.base_id);
  const [f] = await db`select * from fields where id = ${id} and archived_at is ${archived ? db`not null` : db`null`}`;
  if (!f) throw missing('Такого поля нет');
  return { base, field: toField(f), fields: await loadFields(db, base.id) };
}

/** Сколько строк стоит на каждом варианте списка. */
async function optionUsage(db: Db, baseId: string, f: FieldDef): Promise<Record<string, number>> {
  const list = f.type === 'multi'
    ? await db`select v as id, count(*) as n from rows r, jsonb_array_elements_text(case when jsonb_typeof(r.data -> ${f.id}) = 'array' then r.data -> ${f.id} else '[]' end) v where r.base_id = ${baseId} group by v`
    : await db`select r.data ->> ${f.id} as id, count(*) as n from rows r where r.base_id = ${baseId} and r.data ? ${f.id} group by 1`;
  return Object.fromEntries(list.map((x) => [x.id, x.n]));
}
async function replaceOptions(db: Db, baseId: string, f: FieldDef, map: Record<string, string | null>): Promise<void> {
  await rewriteRows(db, baseId, (rows) =>
    rows.map((r) => {
      const v = r.data[f.id];
      const old = Array.isArray(v) ? v.map(String) : typeof v === 'string' ? [v] : [];
      if (!old.some((x) => x in map)) return null;
      const next = [...new Set(old.map((x) => (x in map ? map[x] : x)).filter((x) => x !== null))];
      const { [f.id]: _, ...rest } = r.data;
      return next.length ? { ...rest, [f.id]: f.type === 'multi' ? next : next[0] } : rest;
    }),
  );
  // Сохранённые виды фильтруют по id варианта: переводим их на замену.
  const views = await db<{ id: string; config: Json }[]>`select id, config from views where base_id = ${baseId}`;
  const walk = (x: any): any => {
    if (Array.isArray(x)) return x.map(walk);
    if (!x || typeof x !== 'object') return x;
    if (x.field === f.id && 'value' in x) return { ...x, value: Array.isArray(x.value) ? x.value.map((v: string) => map[v] ?? v) : (map[x.value] ?? x.value) };
    return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, walk(v)]));
  };
  for (const v of views) {
    const next = walk(v.config);
    if (JSON.stringify(next) !== JSON.stringify(v.config)) await db`update views set config = ${db.json(next)} where id = ${v.id}`;
  }
}

async function needNoDoubles(db: Db, baseId: string, f: FieldDef): Promise<void> {
  if (f.type === 'secret') {
    const [twins] = await db`select (array_agg(r.no order by r.no))[1:3] as nos from sealed_values v join rows r on r.id = v.row_id and r.deleted_at is null where v.field_id = ${f.id} and v.dropped_at is null group by v.print having count(*) > 1 limit 1`;
    if (twins) throw bad(tr('Поле «{name}» нельзя сделать без повторов: одинаковые значения в строках {list}', { name: f.name, list: twins.nos.map((n: number) => tr('№ {no}', { no: n })).join(', ') }), { unique: 'Есть повторы' });
    return;
  }
  const [d] = await db`select count(*) as n, (array_agg(no order by no))[1:3] as nos from rows where base_id = ${baseId} and deleted_at is null and data ? ${f.id} group by data -> ${f.id} having count(*) > 1 limit 1`;
  if (d) throw bad(tr('Поле «{name}» нельзя сделать без повторов: одинаковые значения в строках {list}', { name: f.name, list: d.nos.map((n: number) => tr('№ {no}', { no: n })).join(', ') }), { unique: 'Есть повторы' });
}

/** Изменилось то, от чего зависит значение сводного поля. */
const recounts = (a: FieldDef, b: FieldDef) => (['via', 'back', 'op', 'of', 'where', 'by', 'into', 'currency', 'currencyField', 'resultType'] as const).some((k) => JSON.stringify(a[k] ?? null) !== JSON.stringify(b[k] ?? null));
const sameCurrency = (a: FieldDef, b: FieldDef) => (a.currency ?? null) === (b.currency ?? null) && (a.currencyField ?? null) === (b.currencyField ?? null);

interface Conversion {
  total: number;
  ok: number;
  lost: number;
  samples: { no: number; from: string; error: string }[];
  /** Суммы, которые округлятся: в новой валюте меньше знаков после запятой. */
  rounded: number;
  /** Варианты, которые появятся в списке из самих значений. */
  newOptions: string[];
  /** Что изменится для тех, кто видит это поле: показывается перед переносом. */
  warnings: string[];
  /** Скольким будущим записям по правилам нового поля не хватило места. */
  tight?: number;
}
/** Что переезд меняет в видимости значений. */
function secrecy(from: FieldDef, to: FieldDef): string[] {
  if (to.type === 'secret' && from.type !== 'secret') {
    return [
      tr('Значения зашифруются. В списках, поиске, формулах, отчётах и выгрузке останется только «заполнено», а прежний текст исчезнет из истории строк'),
      tr('То, что уже скопировали в заявки, сообщения и выгруженные файлы, не изменится. Если это пароли, смените их'),
    ];
  }
  if (from.type === 'secret' && to.type !== 'secret') return [tr('Значения снова станут обычным текстом: их увидят все, кому открыто это поле, и они попадут в поиск, отчёты и выгрузку')];
  if (isMasked(from) && !isMasked(to)) return [tr('Скрытая часть откроется: значение целиком увидят все, кому открыто это поле')];
  return [];
}
/** Переводит значения поля в новый тип. apply: false только считает. */
async function convert(db: Db, user: SessionUser, baseId: string, from: FieldDef, to: FieldDef, autoOptions: boolean, apply: boolean, tz: string): Promise<Conversion> {
  const parse = await textParser(db, user, [to], tz);
  const people = await peopleNames(db);
  const out: Conversion = { total: 0, ok: 0, lost: 0, samples: [], rounded: 0, newOptions: [], warnings: secrecy(from, to) };
  const isList = to.type === 'list' || to.type === 'multi';
  const all = apply ? [...(await loadFields(db, baseId)).filter((f) => f.id !== to.id), to] : [];
  await rewriteRows(db, baseId, async (rows) => {
    const labels = await loadLabels(db, [from], rows.map((r) => r.data));
    const opened = from.type === 'secret' ? await secretTexts(db, from, rows) : null;
    const sealed: (Pending & { rowId: string })[] = [];
    const next = rows.map((r) => {
      const value = r.data[from.id];
      const rest: RowData = { ...r.data };
      delete rest[from.id];
      if (!isEmpty(value)) {
        out.total++;
        // Переносится само значение, а не то, что видно на экране.
        const text = opened ? (opened.get((value as { secret?: string }).secret ?? '') ?? '') : toText({ ...from, mask: undefined }, value, (x) => labels[x] ?? people.get(x), r.data);
        if (from.type === 'money' && to.type === 'money' && typeof value === 'number') {
          // Меняется только запись суммы: 1500,50 остаётся 1500,50, валюта другая.
          const [a, b] = [currencyOf(from, r.data), currencyOf(to, r.data)];
          rest[to.id] = rescale(value, a, b);
          out.ok++;
          if (toMajor(rest[to.id] as number, b) !== toMajor(value, a)) out.rounded++;
          return apply ? withFormulas(all, rest) : null;
        }
        if (isList && autoOptions) {
          for (const label of to.type === 'multi' ? text.split(/[;,]/).map((x) => x.trim()) : [text.trim()]) {
            if (label && label.length <= 100 && (to.options ??= []).length < 100 && !to.options.some((o) => o.label.toLowerCase() === label.toLowerCase())) {
              to.options.push({ id: shortId(), label });
              out.newOptions.push(label);
            }
          }
        }
        const next = parse(to, from.type === 'datetime' && to.type === 'date' ? text.slice(0, 10) : text, { ...r.data, [to.id]: null });
        if (next.ok && !isEmpty(next.value)) {
          out.ok++;
          if (to.type === 'secret') {
            const plain = String(next.value);
            const ref = randomUUID();
            rest[to.id] = { secret: ref };
            if (apply) sealed.push({ id: ref, fieldId: to.id, text: plain, print: secretPrint(plain), rowId: r.id });
          } else rest[to.id] = next.value!;
        } else {
          out.lost++;
          if (out.samples.length < 10) out.samples.push({ no: r.no, from: opened || isMasked(from) ? '•••' : text.slice(0, 100) || '…', error: next.ok ? tr('Пустое значение') : opened || isMasked(from) ? tr('Значение не подходит новому типу') : next.error });
        }
      }
      return apply ? withFormulas(all, rest) : null;
    });
    await keepSecrets(db, sealed);
    return next;
  });
  return out;
}

export default async function structure(app: FastifyInstance) {
  const { sql } = app;

  app.get('/bases', async (req) => {
    const u = me(req);
    const manages = can(u.access, 'bases');
    const list = await sql`select * from bases where archived_at is null order by position, name`;
    const out = [];
    for (const b of list) {
      const g = baseGrant(u.access, b.id);
      if (g.view === 'none' && !g.create && !manages) continue;
      const count = g.view === 'none' ? null : (await sql`select count(*) as n from rows r where r.base_id = ${b.id} and r.deleted_at is null and ${scopeSql(sql, u.access, g.view)}`)[0].n;
      out.push({ id: b.id, key: b.key, name: b.name, icon: b.icon, about: b.about, count });
    }
    const archived = manages ? await sql`select id, name, icon, archived_at from bases where archived_at is not null order by archived_at desc` : [];
    return { bases: out, archived: archived.map((b) => ({ id: b.id, name: b.name, icon: b.icon, archivedAt: b.archived_at })), trashDays: (await loadRules(sql)).keep.trash };
  });

  app.get('/bases/:id', async (req) => {
    const u = me(req);
    const base = await loadBase(sql, read(id, req.params).id);
    const manages = can(u.access, 'bases');
    const g = baseGrant(u.access, base.id);
    const s = await openBase(sql, u, base.id, g.view !== 'none' ? 'view' : 'create').catch((e) => {
      if (manages) return { fields: [] as FieldDef[], dashed: [] as FieldDef[], writable: new Set<string>() };
      throw e;
    });
    return {
      id: base.id, key: base.key, name: base.name, icon: base.icon, about: base.about, titleField: base.titleField,
      fields: manages ? s.fields : veiled(s.fields), dashed: s.dashed.map((f) => ({ id: f.id, name: f.name, type: f.type, after: base.fields[base.fields.findIndex((x) => x.id === f.id) - 1]?.id ?? null })), writable: [...s.writable], grant: g, manages, sharesViews: await sharesViews(sql, u, base.id),
      doubles: base.doubles?.filter((x) => s.fields.some((f) => f.id === x)) ?? null,
    };
  });

  /** Для конструктора: все поля, даже скрытые от самого сотрудника. */
  app.get('/bases/:id/structure', async (req) => {
    need(req, 'bases');
    const base = await loadBase(sql, read(id, req.params).id);
    // Поля других баз, которые ссылаются на эту: по ним считает сводное поле.
    const linked = await sql`select f.id, f.name, b.id as base_id, b.name as base from fields f join bases b on b.id = f.base_id and b.archived_at is null
      where f.type = 'link' and f.config ->> 'linkBaseId' = ${base.id} and f.archived_at is null order by b.position, b.name, f.position`;
    return { ...base, systemFields: base.key ? (SYSTEM[base.key] ?? []) : [], linked: linked.map((f) => ({ id: f.id, name: f.name, baseId: f.base_id, base: f.base })) };
  });

  app.post('/bases', async (req) => {
    const u = need(req, 'bases');
    // empty: база без единого поля. Только из документа настройки: он сразу добавит свои.
    const b = read(baseBody.extend({ copyFrom: z.guid().optional(), empty: z.boolean().optional() }), req.body);
    return sql.begin(async (tx) => {
      const [{ id: baseId }] = await tx`insert into bases (name, icon, about, position) values (${b.name}, ${b.icon ?? 'table-2'}, ${b.about ?? ''}, (select coalesce(max(position), -1) + 1 from bases)) returning id`;
      let titleId: string | null = null;
      if (b.empty && inside()) {
        // Поля придут следом в той же транзакции.
      } else if (b.copyFrom) {
        const from = await loadBase(tx, b.copyFrom);
        // На копию ещё никто не ссылается, поэтому сводным полям по чужим связям и формулам от них в ней считать нечего.
        const lost = new Set(from.fields.filter((f) => isGathered(f) && f.back && f.from !== from.id).map((f) => f.id));
        const list = from.fields.filter((f) => !lost.has(f.id) && !(f.type === 'formula' && [...formulaDeps(f.expr ?? '', from.fields)].some((x) => lost.has(x))));
        const ids = new Map(list.map((f) => [f.id, shortId()]));
        const known = (w?: Filter) => w && filterFields(w).every((x) => ids.has(x)) && renameFields(w, (x) => ids.get(x)!);
        /** Какие строки можно выбрать: ссылки ведут на поля копии, а если связь на саму базу, то и поля условия оттуда же. */
        const which = (f: FieldDef): Filter | undefined => {
          if (f.type !== 'link' || !f.where) return undefined;
          const own = f.linkBaseId === from.id;
          if (siblingsIn(f.where, 'row').some((x) => !x.startsWith('@') && !ids.has(x)) || (own && filterFields(f.where).some((x) => lost.has(x)))) return undefined;
          const near = (id: string | undefined) => ids.get(id ?? '') ?? id;
          const same = (id: string) => from.fields.find((x) => x.id === id)?.linkBaseId === from.id;
          const refs = renameRefs(f.where, (r) => { const [root, a, b] = r.split('.'); return root === 'row' ? ['row', near(a), ...(b ? [same(a) ? near(b) : b] : [])].join('.') : r; });
          return own ? renameFields(refs, (x) => near(x)!) : refs;
        };
        for (const { showWhen, requiredWhen, ...f } of list) {
          await insertField(tx, baseId, {
            ...f, id: ids.get(f.id)!,
            ...(f.expr ? { expr: f.expr.replace(/\{([^{}]+)\}/g, (_, x: string) => `{${ids.get(x.trim()) ?? x}}`) } : {}),
            ...(f.currencyField ? { currencyField: ids.get(f.currencyField) } : {}), ...(f.urlField ? { urlField: ids.get(f.urlField) } : {}),
            ...(known(showWhen) ? { showWhen: known(showWhen) as Filter } : {}), ...(known(requiredWhen) ? { requiredWhen: known(requiredWhen) as Filter } : {}),
            ...(f.linkBaseId === from.id ? { linkBaseId: baseId } : {}),
            ...(f.type === 'link' ? { where: which(f) } : {}),
            ...(f.slot && bookedWith(f).length ? { slot: { ...f.slot, ...(f.slot.by ? { by: ids.get(f.slot.by) } : {}), ...(f.slot.service ? { service: ids.get(f.slot.service) } : {}) } } : {}),
            ...(f.stay ? { stay: { ...f.stay, until: ids.get(f.stay.until)!, ...(f.stay.by ? { by: ids.get(f.stay.by) } : {}) } } : {}),
            ...(f.via ? { via: ids.get(f.via) ?? f.via } : {}),
            // Связь базы с самой собой в копии ведёт на копию, и поля там уже с новыми id.
            ...(isGathered(f) && f.from === from.id ? { of: ids.get(f.of ?? '') ?? f.of, by: ids.get(f.by ?? '') ?? f.by, ...(f.where ? { where: renameFields(f.where, (x) => ids.get(x) ?? x) } : {}) } : {}),
          });
        }
        for (const f of (await loadFields(tx, baseId)).filter(isGathered)) await saveField(tx, await buildGathered(tx, baseId, await loadFields(tx, baseId), f));
        titleId = ids.get(from.titleField ?? '') ?? ids.values().next().value!;
      } else {
        titleId = shortId();
        await insertField(tx, baseId, { id: titleId, name: tr('Название'), type: 'text', required: true });
      }
      await tx`update bases set title_field = ${titleId ?? null} where id = ${baseId}`;
      await audit(tx, { userId: u.id, action: 'create', entity: 'base', entityId: baseId, title: b.name });
      await changed(tx, baseId);
      return { id: baseId as string };
    });
  });

  app.patch('/bases/:id', async (req) => {
    const u = need(req, 'bases');
    const b = read(baseBody.partial().extend({ titleField: z.string().max(60).optional() }), req.body);
    const baseId = read(id, req.params).id;
    await sql.begin(async (tx) => {
      const base = await lockBase(tx, baseId);
      const fields = await loadFields(tx, baseId);
      if (b.titleField) {
        const f = fields.find((x) => x.id === b.titleField);
        if (!f || !titleable(f, fields)) throw bad('Этим полем нельзя назвать строку', { titleField: 'Выберите текст, число, дату или список' });
        if (base.title_field !== f.id) needPersonal(u, f);
      }
      const alike = b.doubles?.map((x) => fields.find((f) => f.id === x));
      if (alike?.some((f) => !f || !MATCH_TYPES.includes(f.type))) throw bad('По одному из этих полей похожие строки искать нельзя', { doubles: 'Подойдёт текст, телефон, почта, ссылка, число, дата или список' });
      await tx`update bases set name = coalesce(${b.name ?? null}, name), icon = coalesce(${b.icon ?? null}, icon), about = coalesce(${b.about ?? null}, about), title_field = coalesce(${b.titleField ?? null}, title_field)
        ${b.doubles === undefined ? tx`` : tx`, doubles = ${b.doubles}`} where id = ${baseId}`;
      await audit(tx, { userId: u.id, action: 'change', entity: 'base', entityId: baseId, title: b.name ?? base.name, data: b });
      await changed(tx, baseId);
    });
    return { ok: true };
  });

  app.delete('/bases/:id', async (req) => {
    const u = need(req, 'bases');
    const baseId = read(id, req.params).id;
    await sql.begin(async (tx) => {
      const base = await lockBase(tx, baseId);
      if (base.key && SYSTEM[base.key]) throw bad('На эту базу опираются кадры и зарплаты, её нельзя удалить');
      const held = await holdsBase(tx, baseId);
      if (held?.type === 'link') throw bad(tr('На эту базу ссылается поле «{name}» в базе «{base}». Сначала удалите его', { name: held.name, base: held.base }));
      if (held) throw bad(tr('Из этой базы берёт значение поле «{name}» базы «{base}». Сначала удалите его', { name: held.name, base: held.base }));
      await tx`update bases set archived_at = now() where id = ${baseId}`;
      await dropSlots(tx, { baseId });
      await audit(tx, { userId: u.id, action: 'archive', entity: 'base', entityId: baseId, title: base.name });
      await changed(tx, baseId);
    });
    return { ok: true };
  });
  app.post('/bases/:id/restore', async (req) => {
    const u = need(req, 'bases');
    const baseId = read(id, req.params).id;
    // Документ настройки возвращает базы разом: они считают значения друг из друга. known: какие поля и виды он в них знает.
    const { also, known } = inside() ? read(z.object({ also: z.array(z.guid()).default([]), known: z.record(z.string(), z.array(z.string())).default({}) }), req.body ?? {}) : { also: [], known: {} };
    return sql.begin(async (tx) => {
      const back = await tx<{ id: string; name: string }[]>`update bases set archived_at = null where id = any(${[baseId, ...also]}::uuid[]) and archived_at is not null returning id, name`;
      if (!back.some((b) => b.id === baseId)) throw missing('Базы нет в корзине');
      for (const b of back) {
        // В базе ни одной строки: это след другого шаблона. Его поля новому документу не нужны и только заняли бы названия. Где строки есть, остаётся всё.
        if (!known[b.id] || (await tx`select 1 from rows where base_id = ${b.id} limit 1`).length) continue;
        await tx`update fields set archived_at = now() where base_id = ${b.id} and archived_at is null and id <> all(${known[b.id]})`;
        await tx`delete from views where base_id = ${b.id} and owner_id is null and id::text <> all(${known[b.id]})`;
        await tx`update bases set title_field = null, doubles = null where id = ${b.id} and title_field <> all(${known[b.id]})`;
      }
      const lost = await gatherAgain(tx, back.map((b) => b.id), (f) => saveField(tx, f));
      for (const b of back) {
        // Пока база лежала в корзине, связанные строки могли измениться.
        await refill(tx, b.id, new Set((await loadFields(tx, b.id)).filter(isGathered).map((f) => f.id)));
        for (const f of (await loadFields(tx, b.id)).filter(isBooked)) await rebuildSlots(tx, b.id, f.id);
        await audit(tx, { userId: u.id, action: 'restore', entity: 'base', entityId: b.id, title: b.name });
        await changed(tx, b.id);
      }
      for (const f of lost) await audit(tx, { userId: u.id, action: 'archive', entity: 'field', entityId: f.id, title: f.name });
      // Полей, которым больше не из чего считать, в базе уже нет: они в корзине.
      return { ok: true, lost: lost.map((f) => f.name) };
    });
  });

  // ——— Поля ———

  app.post('/bases/:id/fields', async (req) => {
    const u = need(req, 'bases');
    const b = read(fieldBody, req.body);
    return sql.begin((tx) => addField(tx, u, read(id, req.params).id, b));
  });

  app.put('/bases/:id/fields/order', async (req) => {
    need(req, 'bases');
    const { ids } = read(z.object({ ids: z.array(z.string().max(60)).max(200) }), req.body);
    const baseId = read(id, req.params).id;
    await sql.begin(async (tx) => {
      await lockBase(tx, baseId);
      await tx`update fields f set position = x.i from unnest(${ids}::text[]) with ordinality x(id, i) where f.id = x.id and f.base_id = ${baseId}`;
      await changed(tx, baseId);
    });
    return { ok: true };
  });

  /** Тип здесь не меняется: для этого есть convert с предпросмотром. replace: на что заменить удалённые варианты списка. */
  app.patch('/fields/:id', async (req) => {
    const u = need(req, 'bases');
    const b = read(fieldBody.omit({ type: true }).partial().extend({ replace: z.record(z.string(), z.string().nullable()).optional(), /** Только из документа настройки: правила записи снимают на минуту и вернут этим же документом. Стоящие записи пока держат своё время. */ soon: z.boolean().optional() }), req.body);
    return sql.begin(async (tx) => {
      const { base, field: old, fields } = await lockField(tx, read(fieldId, req.params).id);
      const { replace = {}, soon, ...patch } = b;
      const f = await buildField(tx, base.id, fields, { ...(old as FieldBody), ...patch, type: old.type }, old);
      if (base.title_field === f.id && !titleable(f, [...fields.filter((x) => x.id !== f.id), f])) throw bad(tr('Этим полем называются строки базы, а значение из другой базы в названии увидели бы все. Сначала выберите для названия другое поле'));
      const gone = isGathered(f) ? [] : (old.options ?? []).filter((o) => !f.options?.some((x) => x.id === o.id));
      let replaced = false;
      if (gone.length) {
        for (const o of gone) {
          const user = live(fields).find((x) => x.id !== f.id && JSON.stringify([x.showWhen, x.requiredWhen]).includes(`"${o.id}"`));
          if (old.initial && 'value' in old.initial && [old.initial.value].flat().includes(o.id) && JSON.stringify(f.initial) === JSON.stringify(old.initial)) throw bad(tr('Вариант «{option}» стоит начальным значением этого поля. Сначала выберите другой', { option: o.label }), { initial: 'Выберите другой вариант' });
          if (user) throw bad(tr('От варианта «{option}» зависит, когда показывать или требовать поле «{name}». Сначала измените там условие', { option: o.label, name: user.name }));
          const [sum] = await tx`select f.name, b.name as base from fields f join bases b on b.id = f.base_id where f.type in ('rollup', 'link') and ${stays(tx)} and (f.config -> 'where')::text like ${`%"${o.id}"%`} limit 1`;
          if (sum) throw bad(tr('По варианту «{option}» отбирает строки поле «{name}» базы «{base}». Сначала измените там условие', { option: o.label, name: sum.name, base: sum.base }));
        }
        const usage = await optionUsage(tx, base.id, old);
        const map: Record<string, string | null> = {};
        for (const o of gone.filter((x) => usage[x.id])) {
          const to = replace[o.id];
          if (to === undefined) throw new AppError(409, 'option_used', tr('Вариант «{label}» стоит в строках ({usage}). Выберите, на что его заменить', { label: o.label, usage: usage[o.id] }));
          if (to !== null && !f.options?.some((x) => x.id === to)) throw bad('Для замены выберите вариант из этого же списка');
          map[o.id] = to;
        }
        replaced = Object.keys(map).length > 0;
        if (replaced) {
          await saveCopy(tx, base.id, old, f);
          await replaceOptions(tx, base.id, old, map);
        }
      }
      if (f.type === 'money' && !sameCurrency(f, old)) throw bad('Валюту поля меняют вместе с суммами: сначала посмотрите, что изменится');
      if (f.unique && !old.unique) await needNoDoubles(tx, base.id, f);
      if (isMasked(old) && (!isMasked(f) || f.mask! > old.mask!)) needRevealAll(u, base.id, old);
      if (!f.personal) needPersonal(u, old);
      await saveField(tx, f);
      const next = fields.map((x) => (x.id === f.id ? f : x));
      const tight = holding(f) === holding(old) || (soon && inside()) ? 0 : await rebuildSlots(tx, base.id, f.id);
      if (f.owner && !old.owner) await followField(tx, u.id, base.id, f.id);
      if (f.personal) await spreadPersonal(tx, next);
      if (f.mask !== old.mask) await forgetFormulas(tx, base.id, next.filter((x) => x.type === 'formula' && formulaDeps(x.expr ?? '', next).has(f.id)).map((x) => x.id));
      if (isMasked(f) && f.mask !== old.mask) await forgetGathered(tx, f.id);
      const redo = isGathered(f) && recounts(f, old);
      const recount = redo || f.mask !== old.mask || f.expr !== old.expr || (f.daily && !old.daily) || f.resultType !== old.resultType || !sameCurrency(f, old) || JSON.stringify(f.options) !== JSON.stringify(old.options);
      if (redo) await holdSources(tx, [f.from!]);
      if (recount) await recalc(tx, base.id, next, redo ? new Set([f.id]) : undefined, f.id);
      await fieldsChanged(tx, base.id, (x) => saveField(tx, x), recount || replaced);
      await audit(tx, { userId: u.id, action: 'change', entity: 'field', entityId: f.id, title: `${base.name}: ${f.name}`, data: { before: old, after: f } });
      await changed(tx, base.id);
      // Скольким будущим записям по новым правилам не хватило места: их разберёт человек.
      return tight ? { ...f, tight } : f;
    });
  });

  app.get('/fields/:id/usage', async (req) => {
    need(req, 'bases');
    const [r] = await sql`select * from fields where id = ${read(fieldId, req.params).id}`;
    if (!r) throw missing('Такого поля нет');
    // Считаются варианты списка. У остальных полей «варианты» это сами значения, и ответ выдал бы скрытое и личное.
    return ['list', 'multi'].includes(r.type) ? optionUsage(sql, r.base_id, toField(r)) : {};
  });

  /** Кого коснётся отметка «Он и отвечает за строку». */
  app.get('/fields/:id/follow', async (req): Promise<Following> => {
    need(req, 'bases');
    const [r] = await sql`select * from fields where id = ${read(fieldId, req.params).id} and archived_at is null`;
    if (!r) throw missing('Такого поля нет');
    return following(sql, r.base_id, toField(r));
  });

  /** Где поле стоит, кроме своей базы. Его удаление, другой тип или вариант списка остановят там шаг или опустошат отчёт, и узнать об этом лучше сразу. */
  app.get('/fields/:id/used', async (req): Promise<string[]> => {
    need(req, 'bases');
    const { id } = read(fieldId, req.params);
    if (!(await sql`select 1 from fields where id = ${id}`).length) throw missing('Такого поля нет');
    const like = `%${id}%`;
    const list = await sql<{ what: 'process' | 'report' | 'paper'; name: string }[]>`
      select 'process' as what, p.name from processes p join process_versions v on v.process_id = p.id and v.version = p.published where p.archived_at is null and v.def::text like ${like}
      union all select 'report', r.name from reports r where r.archived_at is null and r.config::text like ${like}
      union all select 'paper', p.name from papers p join paper_versions v on v.paper_id = p.id and v.version = p.version where p.archived_at is null and v.def::text like ${like} order by 1, 2 limit 50`;
    return list.map(({ what, name }) => (what === 'process' ? tr('процесс «{name}»', { name }) : what === 'report' ? tr('отчёт «{name}»', { name }) : tr('документ «{name}»', { name })));
  });

  /** apply: false показывает, что перенесётся. С apply нужно передать lost из предпросмотра: если данные успели измениться, перенос не начнётся. */
  app.post('/fields/:id/convert', async (req) => {
    const u = need(req, 'bases');
    const b = read(fieldBody.omit({ name: true }).extend({ autoOptions: z.boolean().default(false), apply: z.boolean().default(false), lost: z.number().int().optional(), tz: z.string().max(60).refine(knownZone, 'Неизвестный часовой пояс').default('UTC') }), req.body);
    const run = async (tx: Db) => {
      const { base, field: old, fields } = await lockField(tx, read(fieldId, req.params).id);
      needFree(base, old.id);
      if (b.type === old.type && b.type !== 'money') throw bad('У поля уже такой тип');
      needNoMoney(fields, old);
      if (b.type !== old.type) needNoWhen(fields, old);
      if (b.type !== old.type) await needNoPick(tx, old);
      if (b.type !== old.type) await needNoService(tx, old);
      needNoSlot(fields, old);
      if (b.type === 'formula') throw bad('Формула считается сама. Создайте для неё новое поле');
      if (isGathered(b)) throw bad('Такое поле считается само. Создайте для него новое');
      if (old.type === 'secret' || (isMasked(old) && b.type !== 'secret')) {
        needRevealAll(u, base.id, old);
        needFresh(req);
      }
      if (b.personal === false) needPersonal(u, old);
      const open = seesColumn(u, base.id, fields, old);
      if (!open && b.autoOptions) throw forbidden(tr('Собрать варианты из значений поля «{name}» может тот, кто видит его во всех строках', { name: old.name }));
      if (b.type === 'secret') {
        const formula = fields.find((x) => x.type === 'formula' && formulaDeps(x.expr ?? '', fields).has(old.id));
        if (formula) throw bad(tr('Это поле берёт формула «{name}», а секрет в формулах не участвует. Сначала измените её', { name: formula.name }));
      }
      // id вариантов сохраняются, чтобы список превращался в «Несколько вариантов» без потерь.
      const f = await buildField(tx, base.id, fields, { ...b, name: old.name, personal: b.personal ?? old.personal, required: b.required ?? old.required, unique: b.unique ?? old.unique, hint: b.hint ?? old.hint, showWhen: b.showWhen === undefined ? old.showWhen : b.showWhen, requiredWhen: b.requiredWhen === undefined ? old.requiredWhen : b.requiredWhen, mask: b.mask === undefined ? old.mask : b.mask, urlField: b.urlField === undefined ? old.urlField : b.urlField }, { ...old, options: old.options ?? [] });
      if (b.apply) await saveCopy(tx, base.id, old, f);
      const result = await convert(tx, u, base.id, old, f, b.autoOptions, b.apply, b.tz);
      if (!open) result.samples = result.samples.map((x) => ({ ...x, from: '•••', error: tr('Значение не подходит') }));
      if (!b.apply) return result;
      if (result.lost > (b.lost ?? 0)) throw conflict('Пока вы смотрели, данные изменились. Проверьте перенос ещё раз');
      if (f.unique) await needNoDoubles(tx, base.id, f);
      await saveField(tx, f);
      if (isBooked(old) || isBooked(f)) result.tight = await rebuildSlots(tx, base.id, f.id);
      if (f.owner && !old.owner) await followField(tx, u.id, base.id, f.id);
      if (f.type === 'secret') await forgetText(tx, base.id, old);
      if (f.type === 'secret') await forgetGathered(tx, f.id);
      await fieldsChanged(tx, base.id, (x) => saveField(tx, x), true);
      // Начатые заявки ещё могут ссылаться на прежние значения: их сотрёт уборка.
      if (old.type === 'secret') await tx`update sealed_values set dropped_at = now() where field_id = ${old.id} and row_id is not null and dropped_at is null`;
      const b2 = await loadBase(tx, base.id);
      if (b2.titleField === f.id && !titleable(f, b2.fields)) {
        await tx`update bases set title_field = ${b2.fields.find((x) => titleable(x, b2.fields))?.id ?? null} where id = ${base.id}`;
      }
      await audit(tx, { userId: u.id, action: 'change', entity: 'field', entityId: f.id, title: `${base.name}: ${f.name}`, data: { before: old, after: f, lost: result.lost } });
      await changed(tx, base.id);
      return result;
    };
    return sql.begin(run);
  });

  app.delete('/fields/:id', async (req) => {
    const u = need(req, 'bases');
    await sql.begin(async (tx) => {
      const { base, field, fields } = await lockField(tx, read(fieldId, req.params).id);
      needFree(base, field.id);
      const near = live(fields);
      const user = near.find((f) => f.type === 'formula' && f.id !== field.id && (f.expr ?? '').includes(`{${field.id}}`));
      if (user) throw bad(tr('Поле нужно формуле «{name}». Сначала измените её', { name: user.name }));
      needNoMoney(near, field);
      needNoWhen(near, field);
      needNoSlot(near, field);
      await needNoService(tx, field);
      await needNoGathered(tx, field.id);
      await needNoPick(tx, field);
      if (fields.length === 1) throw bad('В базе должно остаться хотя бы одно поле');
      await tx`update fields set archived_at = now() where id = ${field.id}`;
      if (isBooked(field)) await rebuildSlots(tx, base.id, field.id);
      if (base.title_field === field.id) await tx`update bases set title_field = ${fields.find((x) => x.id !== field.id && titleable(x, fields))?.id ?? null} where id = ${base.id}`;
      await audit(tx, { userId: u.id, action: 'archive', entity: 'field', entityId: field.id, title: `${base.name}: ${field.name}` });
      await changed(tx, base.id);
    });
    return { ok: true };
  });
  app.post('/fields/:id/restore', async (req) => {
    const u = need(req, 'bases');
    await sql.begin(async (tx) => {
      const { base, field, fields } = await lockField(tx, read(fieldId, req.params).id, true);
      if (fields.some((f) => f.name.toLowerCase() === field.name.toLowerCase())) throw bad(tr('Поле с названием «{name}» уже есть. Сначала переименуйте его', { name: field.name }));
      if (field.type === 'formula') {
        const problem = formulaProblem(field.expr ?? '', [...fields, field], field.id);
        if (problem) throw bad(tr('Формула больше не работает: {problem}', { problem }));
        await needNoLoop(tx, field);
      }
      if (isGathered(field)) {
        const next = { ...(await buildGathered(tx, base.id, fields, field)), ...(field.showWhen ? { showWhen: field.showWhen } : {}) };
        await needNoLoop(tx, next);
        await saveField(tx, next);
        for (const k of Object.keys(field)) delete (field as unknown as Record<string, unknown>)[k];
        Object.assign(field, next);
        await holdSources(tx, [next.from!]);
      }
      if (field.unique) await needNoDoubles(tx, base.id, field);
      // Пока поле лежало в корзине, соседние могли удалить: условие на них больше ничего не значит.
      const known = (w?: Filter) => w && filterFields(w).every((x) => fields.some((f) => f.id === x));
      // Без поля «к кому» запись стала бы общей очередью, поэтому остаются обычные дата и время.
      const { showWhen, requiredWhen, slot, stay, owner, ...rest } = field;
      const lost = !!(slotProblem(field, fields) ?? stayProblem(field, fields));
      // Пока поле лежало в корзине, отвечать за строки стало другое.
      const leads = !!owner && !ownerFieldOf(fields);
      if (lost || (owner && !leads) || (showWhen && !known(showWhen)) || (requiredWhen && !known(requiredWhen))) await saveField(tx, { ...rest, ...(leads ? { owner } : {}), ...(slot && !lost ? { slot } : {}), ...(stay && !lost ? { stay } : {}), ...(known(showWhen) ? { showWhen } : {}), ...(known(requiredWhen) ? { requiredWhen } : {}) });
      await tx`update fields set archived_at = null where id = ${field.id}`;
      if (isBooked(field)) await rebuildSlots(tx, base.id, field.id);
      if (leads) await followField(tx, u.id, base.id, field.id);
      await recalc(tx, base.id, await loadFields(tx, base.id), isGathered(field) ? new Set([field.id]) : undefined, field.id);
      await audit(tx, { userId: u.id, action: 'restore', entity: 'field', entityId: field.id, title: `${base.name}: ${field.name}` });
      await changed(tx, base.id);
    });
    return { ok: true };
  });
}

export function knownZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}
