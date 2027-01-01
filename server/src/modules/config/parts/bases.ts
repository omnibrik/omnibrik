// Базы: поля и общие виды. Строки и личные виды сотрудников в документ не входят.
import { z } from 'zod';
import { formulaDeps, usesRate } from '@crm/shared/formula';
import { HIDDEN, isObj, same, type Obj } from '@crm/shared/config/doc';
import { COLORS } from '@crm/shared/directory';
import { mayInitial, MINE, renameRefs } from '@crm/shared/choose';
import { FIELD_TYPES, filterFields, isComputed, isGathered, isGroup, isMasked, MASK_TYPES, MAX_MASK, mayLead, OPS, ROLLUPS, SYSTEM_FIELDS, urlFieldOf, type FieldDef, type FieldType, type Filter, type Json, type Op, type PeopleRule, type RollupOp } from '@crm/shared/fields';
import { later, mark, tr } from '@crm/shared/i18n';
import type { SlotRules, StayRules } from '@crm/shared/slots';
import { bad } from '../../../core/errors.ts';
import { toField } from '../../../core/rows.ts';
import type { Db } from '../../../db.ts';
import { describeProps, diffItems, items, keepKey } from '../describe.ts';
import { loadRules } from '../../health/rules.ts';
import { tellSeen } from '../lead.ts';
import { typed } from '../def-map.ts';
import type { Following } from '../../bases/owner.ts';
import { initialSchema, peopleShape } from '../../bases/pick-schema.ts';
import { slotShape, stayShape } from '../../portal/slot-schema.ts';
import type { Names } from '../names.ts';
import { registerConfigPart, type ApplyContext, type ReadContext } from '../registry.ts';

const option = z.object({ id: z.string().regex(/^[\w-]{1,60}$/).describe('Ключ варианта. Постоянный: по нему вариант находят процессы'), label: z.string().trim().min(1).max(100).describe('Название'), color: z.enum(COLORS).optional().describe('Цвет') });
/** Свойство, которого может не быть. Документ дополняет систему, поэтому убирают его пустой строкой. */
const erasable = (max: number) => z.string().max(max).nullable().transform((v) => v || undefined).optional();
const when: z.ZodType<Filter> = z.lazy(() => z.strictObject({
  match: z.enum(['all', 'any']).default('all').describe('all: верны все условия, any: хотя бы одно'),
  items: z.array(z.union([when, z.strictObject({
    id: z.string().max(60).describe('Любая неповторимая пометка'), field: z.string().max(60).describe('Ключ соседнего поля этой же базы'),
    op: z.enum(Object.keys(OPS) as [Op, ...Op[]]).describe('eq равно, ne не равно, gt больше, gte не меньше, lt меньше, lte не больше, has содержит, in одно из, soon дата в ближайшие дни начиная с сегодняшнего (value это число дней), empty пусто, filled заполнено'),
    value: z.json().optional().describe('С чем сравнить: вариант списка его ключом, сумма в основных единицах'),
  })])).max(30),
}) as unknown as z.ZodType<Filter>);
const condition = z.union([when, z.null()]).transform((v) => v ?? undefined).optional();
/** Документ дополняет систему, поэтому необязательное правило внутри поля убирают словом null. */
const erased = <S extends Record<string, z.ZodType>>(shape: S): S => Object.fromEntries(Object.entries(shape).map(([k, s]) =>
  [k, s instanceof z.ZodOptional ? (s.unwrap() as z.ZodType).nullable().transform((v) => v ?? undefined).optional().describe(s.description ?? '') : s])) as S;
const { same: _same, ...slotRules } = erased(slotShape(when));
const { same: _sameStay, ...stayRules } = erased(stayShape(when));
const field = z.object({
  name: z.string().trim().min(1).max(80).describe('Название'),
  type: z.enum(Object.keys(FIELD_TYPES) as [FieldType, ...FieldType[]]).describe(later(() => tr('Тип. {list}', { list: Object.entries(FIELD_TYPES).map(([k, v]) => `${k}: ${v.toLowerCase()}`).join(', ') }))),
  required: z.boolean().default(false).describe('Обязательное'),
  unique: z.boolean().default(false).describe('Без повторов'),
  personal: z.boolean().default(false).describe('Личные данные. Видно только ролям с правом personal'),
  mask: z.number().int().min(0).max(MAX_MASK).nullable().transform((v) => v ?? undefined).optional().describe('Скрытая часть. Для phone, email и text: сколько знаков видно, остальное точками; null: видно всё. Целиком открывает право reveal. Чтобы скрыть всё, есть тип secret'),
  hint: erasable(300).describe('Подсказка. Пустая строка убирает её'),
  options: z.array(option).max(300).optional().describe('Варианты. Для типов list и multi'),
  base: z.string().optional().describe('С какой базой связано. Для типа link: адрес, например bases.clients. Для типа rollup: база, строки которой ссылаются на эту полем via; без него считаются строки, выбранные в поле via этой базы'),
  currency: erasable(10).describe('Валюта. Для типа money: код; пустая строка или без неё: основная'),
  currencyField: erasable(60).describe('Валюта из поля. Для типа money: ключ соседнего поля типа currency; пустая строка убирает'),
  urlField: erasable(60).describe('Что открывает нажатие. Ключ соседнего поля типа url: значение видно как обычно, а нажатие на него открывает эту ссылку. Не для типов phone, email, url, file, link и secret; пустая строка убирает'),
  expr: z.string().max(2000).optional().describe('Формула. Для типа formula: соседние поля пишутся ключами в фигурных скобках, например {amount} * 0.05'),
  resultType: z.enum(['number', 'money', 'text', 'date']).optional().describe('Что получается. Для типа formula'),
  daily: z.boolean().optional().describe('Пересчитывать раз в сутки. Для типа formula, где есть курс() или конвертация(): true пересчитывает ещё и раз в сутки по новому курсу, без записи в историю строк; без этого только при правке строки'),
  via: z.string().max(60).optional().describe('По какой связи искать строки. Для типов rollup и lookup: ключ поля типа link. У rollup со свойством base это поле той базы, иначе поле этой'),
  op: z.enum(Object.keys(ROLLUPS) as [RollupOp, ...RollupOp[]]).optional().describe('Что посчитать. Для типа rollup: count количество, sum сумма, avg среднее, min наименьшее, max наибольшее, last последнее значение'),
  of: z.string().max(60).optional().describe('Какое поле найденных строк взять. Для типов rollup и lookup: ключ поля связанной базы или @created, @updated, @owner, @team, @no. Для count не нужно'),
  where: condition.describe('Какие строки. Условие на поля связанной базы, например «Статус» равно «Свободен». Для типа link: какие строки можно выбрать; сравнить можно и с соседним полем { ref: "row.city" }, и с полем выбранной в нём строки { ref: "row.client.city" }, и с { ref: "me" | "my.team" | "today" | "now" }. Проверяет сервер. Для типа rollup: какие строки считать. null: все'),
  by: erasable(60).describe('Как найти последнюю строку. Для op last: ключ поля с датой или числом; без него последняя созданная'),
  into: erasable(10).describe('В какой валюте считать. Для типа rollup по деньгам: код. Разные валюты складываются по текущему курсу, а если курса нет, значения не будет'),
  partial: z.boolean().optional().describe('Показывать и тем, кому в связанной базе открыта только часть строк. Для типов rollup и lookup. Без этого они видят прочерк: значение рассказало бы о чужих строках'),
  showWhen: condition.describe('Когда показывать. Условие на соседние поля; скрытое поле не требуется, а присланное в него значение отбрасывается. null: показывать всегда'),
  requiredWhen: condition.describe('Когда обязательно. Условие на соседние поля. null: только если стоит required'),
  slot: z.union([z.strictObject(slotRules), z.null()]).transform((v) => (v ? tidy(v) : undefined)).optional().describe('Время для записи. Для типа datetime: выбирают только свободное время, двое одно не займут. by: ключ соседнего поля user или link, к кому запись; roles: адреса ролей; where: условие на строки связанной базы; service: ключ соседнего поля link, в котором выбирают услугу, а serviceMinutes и serviceWho ключи полей базы услуг. null: обычные дата и время'),
  stay: z.union([z.strictObject(stayRules), z.null()]).transform((v) => (v ? tidy(v) : undefined)).optional().describe('Бронь по дням. Для типа date: это первый день брони, until: ключ соседнего поля date с последним; by: ключ поля link, какое место занимают; where: условие на места. Занятые дни второй раз не займут. null: обычная дата'),
  people: z.union([z.strictObject(peopleShape()), z.null()]).transform((v) => v ?? undefined).optional().describe('Кого можно выбрать. Для типа user: { roles: ["roles.master"] }, { team: "teams.sales" }, { team: "mine" } команда того, кто заполняет, или роли и команда вместе. null: всех'),
  owner: z.boolean().optional().describe('Он и отвечает за строку. Для типа user, одно такое поле в базе: ответственный и команда строки всегда следуют за тем, кто выбран, как бы поле ни поменяли. Пустое поле у новой строки: отвечает тот, кто её создал. В базе со строками ответственные сменятся сразу, кроме строк, где записан уволенный. Скрыть такое поле от роли мало: ответственного видит каждый, кому открыта строка'),
  onlyYes: z.boolean().optional().describe('Подходит только «Да». Для обязательного поля типа bool, например согласия с условиями. Без этого «Нет» тоже ответ'),
  initial: z.union([initialSchema, z.null()]).transform((v) => v ?? undefined).optional().describe('Начальное значение. Его получает новая строка, если поле не прислали: { value: "new" } постоянное (вариант ключом, сумма в основных единицах), { ref: "today" } для date, { ref: "now" } для datetime, { ref: "me" } кто создаёт для user, { ref: "my.team" } его команда для team. Старые строки не меняются. null: пусто'),
  total: z.boolean().nullable().transform((v) => v ?? undefined).optional().describe('Складывать в итогах. Для чисел и денег: false убирает сумму внизу таблицы, true возвращает. null: решает система: складывает всё, кроме полей с названием вроде «Номер» или «Код»'),
});
type FieldDoc = z.infer<typeof field>;
const view = z.object({
  name: z.string().trim().min(1).max(60).describe('Название'),
  type: z.enum(['table', 'board', 'calendar']).default('table').describe('Вид. table: таблица, board: доска, calendar: календарь'),
  config: z.looseObject({}).default({}).describe('Фильтр, порядок, группировка, колонки, поле доски или календаря. Поля пишутся ключами. Каким открывать календарь, пишется в calendar: month, week, day или plan'),
});
const base = z.object({
  name: z.string().trim().min(1).max(80).describe('Название'),
  icon: z.string().max(40).default('table-2').describe('Значок. Имя из набора lucide'),
  about: z.string().trim().max(500).default('').describe('Описание'),
  title: z.string().nullable().default(null).describe('Чем называть строку. Ключ поля; null: первое подходящее'),
  doubles: z.array(z.string().max(60)).max(10).nullable().default(null).describe('По каким полям искать похожую строку, когда добавляют новую. Ключи полей; null: по телефонам и почте, пустой список: не искать'),
  fields: items(field).default({}).describe('Поля. Порядок полей в документе это порядок колонок'),
  views: items(view).default({}).describe('Общие виды'),
});
type BaseDoc = z.infer<typeof base>;

const fieldsOf = (baseId: string) => `bases/${baseId}/fields`;
const viewsOf = (baseId: string) => `bases/${baseId}/views`;
/** Поля из начального наполнения уже названы понятно (ord_amount), остальным id придумала программа. */
const ownKey = (id: string) => (/^[a-z]+_[a-z0-9_]+$/.test(id) ? id : null);

const swapRefs = (expr: string, fn: (id: string) => string) => expr.replace(/\{([^{}]+)\}/g, (_, x: string) => `{${fn(x.trim())}}`);
const tidy = <T extends Obj>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

type Objects = (part: string, v: string) => string | null;
/** Ссылки условия на соседние поля и поля выбранных в них строк: id ↔ ключи. link: поля базы, на которую ссылается соседнее поле. */
const swapRow = (f: Filter, swap: (id: string) => string, there: (near: string) => (id: string) => string): Filter =>
  renameRefs(f, (r) => { const [root, a, b] = r.split('.'); return root === 'row' && a ? ['row', swap(a), ...(b ? [there(a)(b)] : [])].join('.') : r; });
/** Роль или команда, которых в документе нет, ограничения не снимают: на их месте HIDDEN. */
const swapPeople = (p: PeopleRule, object: Objects): PeopleRule => ({ ...(p.roles ? { roles: p.roles.map((r) => object('roles', r) ?? HIDDEN) } : {}), ...(p.team ? { team: p.team === MINE ? MINE : (object('teams', p.team) ?? HIDDEN) } : {}) });
/** Условие по полям базы: id полей ↔ ключи, суммы в основных единицах. */
const swapFilter = (f: Filter, side: 'doc' | 'system', fields: FieldDef[], swap: (id: string) => string, object: Objects): Filter => ({
  ...f,
  items: f.items.map((x) => {
    if (isGroup(x)) return swapFilter(x, side, fields, swap, object);
    const id = side === 'doc' ? x.field : swap(x.field);
    const def = [...SYSTEM_FIELDS, ...fields].find((y) => y.id === id);
    return { ...x, field: swap(x.field), ...(x.value === undefined || isObj(x.value) || !def ? {} : { value: typed(def, x.value as Json, side, object) }) };
  }),
});

/** Поля всех баз: условие сводного поля написано на поля связанной базы. */
type AllFields = (baseId: string) => FieldDef[];
function fieldDoc(names: Names, baseId: string, f: FieldDef, fields: FieldDef[], object: Objects, all: AllFields): FieldDoc {
  const key = (id: string) => names.key(fieldsOf(baseId), id) ?? id;
  const near = urlFieldOf(f, fields);
  const urlField = near && key(near.id);
  if (isGathered(f)) {
    const there = (id: string) => names.key(fieldsOf(f.from!), id) ?? id;
    return tidy({
      name: f.name, type: f.type, required: false, unique: false, personal: !!f.personal, hint: f.hint || undefined, showWhen: f.showWhen && swapFilter(f.showWhen, 'doc', fields, key, object),
      base: f.back ? `bases.${names.key('bases', f.from!)}` : undefined, via: f.back ? there(f.via!) : key(f.via!), op: f.op, of: f.of && there(f.of), where: f.where && swapFilter(f.where, 'doc', all(f.from!), there, object),
      by: f.by && there(f.by), into: f.into, partial: f.partial || undefined, total: f.total, urlField,
    });
  }
  const rule = (w: Filter | undefined) => w && swapFilter(w, 'doc', fields, key, object);
  const linked = f.linkBaseId && names.key('bases', f.linkBaseId);
  const inBase = (id: string | undefined) => (x: string) => (id && names.key(fieldsOf(id), x)) || x;
  return tidy({
    name: f.name, type: f.type, required: !!f.required, unique: !!f.unique, personal: !!f.personal, hint: f.hint || undefined,
    options: f.type === 'list' || f.type === 'multi' ? (f.options ?? []).map((o) => tidy({ id: o.id, label: o.label, color: o.color as never })) : undefined,
    base: f.type === 'link' && linked ? `bases.${linked}` : undefined,
    mask: isMasked(f) ? f.mask : undefined, currency: f.currency || undefined, currencyField: f.currencyField ? key(f.currencyField) : undefined,
    expr: f.type === 'formula' && f.expr !== undefined ? swapRefs(f.expr, key) : undefined, resultType: f.type === 'formula' ? (f.resultType as FieldDoc['resultType']) : undefined, daily: f.daily || undefined,
    showWhen: rule(f.showWhen), requiredWhen: rule(f.requiredWhen), slot: f.slot && slotDoc(names, f.slot, fields, key, object, all), stay: f.stay && stayDoc(names, f.stay, fields, key, object, all),
    where: f.type === 'link' && f.where && linked ? swapRow(swapFilter(f.where, 'doc', all(f.linkBaseId!), inBase(f.linkBaseId), object), key, (near) => inBase(fields.find((x) => x.id === near)?.linkBaseId)) : undefined,
    people: f.people && swapPeople(f.people, object), owner: f.owner || undefined, onlyYes: f.onlyYes || undefined, total: f.total, urlField,
    initial: f.initial && ('value' in f.initial ? { value: typed(f, f.initial.value, 'doc', object) } : f.initial),
  });
}
function slotDoc(names: Names, s: SlotRules, fields: FieldDef[], key: (id: string) => string, object: Objects, all: AllFields): FieldDoc['slot'] {
  const { same: _, by, roles, team, where, service, serviceMinutes, serviceWho, ...rest } = s;
  const from = fields.find((x) => x.id === by)?.linkBaseId;
  const offers = fields.find((x) => x.id === service)?.linkBaseId;
  const there = (id: string) => (offers && names.key(fieldsOf(offers), id)) || id;
  return tidy({
    ...rest, by: by && key(by), service: service && key(service), serviceMinutes: serviceMinutes && there(serviceMinutes), serviceWho: serviceWho?.map(there), roles: roles?.flatMap((r) => object('roles', r) ?? []), team: (team && object('teams', team)) || undefined,
    where: where && from ? swapFilter(where, 'doc', all(from), (id) => names.key(fieldsOf(from), id) ?? id, object) : undefined,
  });
}
function stayDoc(names: Names, s: StayRules, fields: FieldDef[], key: (id: string) => string, object: Objects, all: AllFields): FieldDoc['stay'] {
  const { same: _, by, until, where, ...rest } = s;
  const from = fields.find((x) => x.id === by)?.linkBaseId;
  return tidy({ ...rest, until: key(until), by: by && key(by), where: where && from ? swapFilter(where, 'doc', all(from), (id) => names.key(fieldsOf(from), id) ?? id, object) : undefined });
}

/** Настройки вида: id полей ↔ ключи, суммы в основных единицах, людей и строк наружу не отдаём. */
function viewConfig(config: Obj, side: 'doc' | 'system', fields: FieldDef[], swap: (id: string) => string, object: Objects): Obj {
  const out: Obj = { ...config };
  if (isObj(out.filter)) out.filter = swapFilter(out.filter as unknown as Filter, side, fields, swap, object);
  for (const k of ['group', 'boardField', 'dateField']) if (typeof out[k] === 'string') out[k] = swap(out[k] as string);
  if (Array.isArray(out.sort)) out.sort = out.sort.map((s) => ({ ...s, field: swap(s.field) }));
  if (Array.isArray(out.columns)) out.columns = out.columns.map((c) => ({ ...c, id: swap(c.id) }));
  return tidy(out);
}

async function read(ctx: ReadContext): Promise<Record<string, BaseDoc>> {
  const { db, names } = ctx;
  const list = await db`select id, name, icon, about, title_field, doubles from bases where archived_at is null order by position, name`;
  const all = await db`select * from fields where archived_at is null order by position, created_at`;
  const every: AllFields = (id) => all.filter((f) => f.base_id === id).map(toField);
  const views = await db`select id, base_id, name, type, config from views where owner_id is null order by position, created_at`;
  return Object.fromEntries(list.map((b) => {
    const own = all.filter((f) => f.base_id === b.id).map(toField);
    const key = (id: string) => names.key(fieldsOf(b.id), id) ?? id;
    return [names.key('bases', b.id)!, {
      name: b.name, icon: b.icon, about: b.about, title: b.title_field ? key(b.title_field) : null, doubles: (b.doubles as string[] | null)?.filter((id) => own.some((f) => f.id === id)).map(key) ?? null,
      fields: Object.fromEntries(own.map((f) => [key(f.id), fieldDoc(names, b.id, f, own, (part, id) => ctx.ref(part, id), every)])),
      views: Object.fromEntries(views.filter((v) => v.base_id === b.id).map((v) => [names.key(viewsOf(b.id), v.id)!, { name: v.name, type: v.type, config: viewConfig(v.config, 'doc', own, key, (part, id) => ctx.ref(part, id)) }])),
    }];
  }));
}

const baseObjects = async (db: Db) => (await db`select id, key, name, archived_at from bases order by position, name`).map((b) => ({ id: b.id, key: b.key, name: b.name, archived: !!b.archived_at }));
async function nested(db: Db, names: Names): Promise<void> {
  const fields = await db`select f.id, f.name, f.base_id, f.archived_at from fields f order by f.archived_at nulls first, f.position, f.created_at`;
  const views = await db`select id, name, base_id from views where owner_id is null order by position, created_at`;
  for (const { id } of await db`select id from bases`) {
    await names.load(fieldsOf(id), fields.filter((f) => f.base_id === id).map((f) => ({ id: f.id, key: ownKey(f.id), name: f.name, archived: !!f.archived_at })));
    await names.load(viewsOf(id), views.filter((v) => v.base_id === id).map((v) => ({ id: v.id, name: v.name })));
  }
}

// ——— Сравнение ———

const typeName = (t: FieldType) => FIELD_TYPES[t].toLowerCase();
function fieldLines(a: FieldDoc, b: FieldDoc, name: (ref: string) => string): string[] {
  const out = describeProps(field.shape, a, b, name, ['type', 'options']);
  if (a.type !== b.type) out.unshift(tr('Тип: {type} → {type2}', { type: typeName(a.type), type2: typeName(b.type) }));
  const [x, y] = [a.options ?? [], b.options ?? []];
  const added = y.filter((o) => !x.some((z) => z.id === o.id)).map((o) => tr('«{label}»', { label: o.label }));
  const gone = x.filter((o) => !y.some((z) => z.id === o.id)).map((o) => tr('«{label}»', { label: o.label }));
  if (added.length) out.push(tr('Новые варианты: {list}', { list: added.join(', ') }));
  if (gone.length) out.push(tr('Исчезнут варианты: {list}', { list: gone.join(', ') }));
  for (const o of y) {
    const old = x.find((z) => z.id === o.id);
    if (old && old.label !== o.label) out.push(tr('Вариант «{label}» станет «{label2}»', { label: old.label, label2: o.label }));
    else if (old && old.color !== o.color) out.push(tr('Вариант «{label}»: другой цвет', { label: o.label }));
  }
  if (!added.length && !gone.length && x.map((o) => o.id).join() !== y.map((o) => o.id).join()) out.push(tr('Другой порядок вариантов'));
  return out;
}
function baseLines(a: BaseDoc, b: BaseDoc, name: (ref: string) => string): string[] {
  const out = describeProps(base.shape, a, b, name, ['title', 'fields', 'views', 'doubles']);
  if (a.title !== b.title && b.title) out.push(tr('Строки будут называться по полю «{name}»', { name: b.fields[b.title]?.name ?? b.title }));
  if (!same(a.doubles, b.doubles)) {
    out.push(!b.doubles ? tr('Похожие строки будут искаться по телефонам и почте') : !b.doubles.length ? tr('Похожие строки при добавлении искаться не будут') : tr('Похожие строки будут искаться по полям: {names}', { names: b.doubles.map((k) => b.fields[k]?.name ?? k).join(', ') }));
  }
  for (const [k, f] of Object.entries(b.fields)) {
    const old = a.fields[k];
    if (!old) out.push(tr('Новое поле «{name}»: {type}', { name: f.name, type: typeName(f.type) }));
    else for (const line of fieldLines(old, f, name)) out.push(tr('Поле «{name}». {line}', { name: old.name, line }));
  }
  for (const [k, f] of Object.entries(a.fields)) if (!(k in b.fields)) out.push(tr('Исчезнет поле «{name}»', { name: f.name }));
  const [was, now] = [Object.keys(a.fields).filter((k) => k in b.fields), Object.keys(b.fields).filter((k) => k in a.fields)];
  if (was.join() !== now.join()) out.push(tr('Порядок полей: {list}', { list: now.map((k) => b.fields[k].name).join(', ') }));
  for (const [k, v] of Object.entries(b.views)) {
    if (!a.views[k]) out.push(tr('Новый вид «{name}»', { name: v.name }));
    else if (!same(a.views[k], v)) out.push(tr('Изменится вид «{name}»', { name: a.views[k].name }));
  }
  for (const [k, v] of Object.entries(a.views)) if (!(k in b.views)) out.push(tr('Исчезнет вид «{name}»', { name: v.name }));
  return out;
}

// ——— Применение ———

const SYSTEM_BASE = ['st_name', 'st_status', 'st_user', 'st_team', 'st_hired', 'st_rate'];

/**
 * Поля, от которых зависят другие, создаются раньше: валюта, потом суммы, потом формулы. Сводное поле ждёт и поля другой базы,
 * поэтому порядок один на все базы документа.
 */
function inOrder(bases: Record<string, BaseDoc>, list: string[]): [string, string][] {
  const defs = new Map(Object.entries(bases).map(([k, b]) => [k, Object.entries(b.fields).map(([id, f]) => ({ ...f, id }) as unknown as FieldDef)]));
  const out: [string, string][] = [];
  const done = new Set<string>();
  const visit = (base: string, k: string, path: string[]) => {
    const f = bases[base]?.fields[k];
    const mark = `${base}.${k}`;
    if (!f || !list.includes(base) || done.has(mark) || path.includes(mark)) return;
    const next = [...path, mark];
    if (f.currencyField) visit(base, f.currencyField, next);
    if (f.urlField) visit(base, f.urlField, next);
    if (f.expr) for (const d of formulaDeps(f.expr, defs.get(base)!)) visit(base, d, next);
    if (f.type === 'rollup' || f.type === 'lookup') {
      const own = f.base?.replace(/^bases\./, '');
      const from = own ?? bases[base].fields[f.via ?? '']?.base?.replace(/^bases\./, '') ?? '';
      if (f.via) visit(own ?? base, f.via, next);
      for (const d of [f.of, f.by, ...filterFields(f.where)]) if (d) visit(from, d, next);
      // Валюта суммы из связанной строки берётся соседним полем, которое должно появиться раньше.
      const coin = f.type === 'lookup' ? bases[from]?.fields[f.of ?? '']?.currencyField : undefined;
      for (const [x, y] of Object.entries(bases[base].fields)) if (coin && y.type === 'lookup' && y.via === f.via && y.of === coin) visit(base, x, next);
    }
    done.add(mark);
    out.push([base, k]);
  };
  for (const base of list) for (const k of Object.keys(bases[base].fields)) visit(base, k, []);
  return out;
}

async function currentFields(ctx: ApplyContext, baseId: string): Promise<FieldDef[]> {
  return (await ctx.tx`select * from fields where base_id = ${baseId} and archived_at is null order by position, created_at`).map(toField);
}

/** Свойства, которые есть не у всякого типа. Остальным сервер их не сохранит: без предупреждения автор думал бы, что они подействовали. */
const ONLY: { [K in keyof FieldDoc]?: FieldType[] } = {
  options: ['list', 'multi'], base: ['link', 'rollup', 'lookup'], currency: ['money', 'formula'], currencyField: ['money', 'formula'], expr: ['formula'], resultType: ['formula'], daily: ['formula'],
  via: ['rollup', 'lookup'], op: ['rollup'], of: ['rollup', 'lookup'], where: ['rollup', 'link'], by: ['rollup'], into: ['rollup'], partial: ['rollup', 'lookup'], slot: ['datetime'], stay: ['date'], mask: MASK_TYPES,
  people: ['user'], owner: ['user'], onlyYes: ['bool'], total: ['number', 'money', 'formula', 'rollup', 'lookup'], urlField: (Object.keys(FIELD_TYPES) as FieldType[]).filter((type) => mayLead({ type })), initial: (Object.keys(FIELD_TYPES) as FieldType[]).filter((type) => mayInitial({ type })),
};
function warnIdle(ctx: ApplyContext, baseId: string, baseName: string, key: string, f: FieldDoc, old: Partial<FieldDoc>): void {
  const idle = (Object.keys(ONLY) as (keyof FieldDoc)[]).filter((k) => f[k] !== undefined && f[k] !== '' && f[k] !== false && !same(f[k], old[k]) && !ONLY[k]!.includes(f.type));
  if (f.daily && f.type === 'formula' && !usesRate(f.expr ?? '')) ctx.warn('note', tr('База «{baseName}», поле «{name}»: в формуле нет курса, поэтому daily не действует и не сохранится', { baseName, name: f.name }), `bases.${ctx.names.key('bases', baseId)}.fields.${key}`);
  if (idle.length) ctx.warn('note', tr('База «{baseName}», поле «{name}»: у типа «{type}» не действует и не сохранится {list}', { baseName, name: f.name, type: FIELD_TYPES[f.type], list: idle.join(', ') }), `bases.${ctx.names.key('bases', baseId)}.fields.${key}`);
}

async function applyField(ctx: ApplyContext, baseId: string, baseName: string, key: string, f: FieldDoc): Promise<void> {
  const scope = fieldsOf(baseId);
  const fieldId = (k: string): string => {
    const known = ctx.names.byKey(scope, k);
    if (!known || known.archived) throw bad(tr('База «{baseName}», поле «{name}»: нет поля «{n}»', { baseName, name: f.name, n: k }));
    return known.id;
  };
  const gathered = f.type === 'rollup' || f.type === 'lookup';
  const own = gathered && f.base ? ctx.id(f.base) : baseId;
  const link = gathered ? ctx.names.byKey(fieldsOf(own), f.via ?? '') : undefined;
  const from = gathered ? (f.base ? own : ((await currentFields(ctx, baseId)).find((x) => x.id === link?.id)?.linkBaseId ?? '')) : '';
  const there = (k: string): string => {
    if (k.startsWith('@')) return k;
    const found = ctx.names.byKey(fieldsOf(from), k);
    if (!found || found.archived) throw bad(tr('База «{base}», поле «{field}»: в связанной базе нет поля «{key}»', { base: baseName, field: f.name, key: k }));
    return found.id;
  };
  if (gathered && (!link || link.archived)) throw bad(tr('База «{base}», поле «{field}»: в via нужен ключ поля типа link', { base: baseName, field: f.name }));
  const rule = gathered && f.where ? swapFilter(f.where, 'system', await currentFields(ctx, from), there, (_, ref) => ctx.id(ref)) : null;
  const body = gathered ? {
    name: f.name, personal: f.personal, hint: f.hint ?? '', via: link!.id, back: !!f.base, op: f.op ?? null, of: f.of ? there(f.of) : null, where: rule, by: f.by ? there(f.by) : null, into: f.into ?? null, partial: !!f.partial, total: f.total ?? null, urlField: f.urlField ? fieldId(f.urlField) : null,
  } : {
    total: f.total ?? null, ...startOf(ctx, f, baseName, `bases.${ctx.names.key('bases', baseId)}.fields.${key}`),
    name: f.name, required: f.required, unique: f.unique, personal: f.personal, hint: f.hint ?? '', mask: f.mask ?? null, ...(f.options ? { options: f.options } : {}),
    ...(f.type === 'link' ? { linkBaseId: ctx.id(f.base ?? '') } : {}), currency: f.currency ?? null, currencyField: f.currencyField ? fieldId(f.currencyField) : null, urlField: f.urlField ? fieldId(f.urlField) : null,
    ...(f.type === 'formula' ? { expr: swapRefs(f.expr ?? '', fieldId), daily: !!f.daily, ...(f.resultType ? { resultType: f.resultType } : {}) } : {}),
  };
  const known = ctx.names.byKey(scope, key);
  // Условия ставятся вторым проходом: они смотрят на соседние поля, которых ещё может не быть.
  if (!known) {
    warnIdle(ctx, baseId, baseName, key, f, {});
    const made = await ctx.call<FieldDef>('POST', `/bases/${baseId}/fields`, { ...body, type: f.type, id: key });
    return ctx.names.add(scope, key, made.id, f.name);
  }
  if (known.archived) {
    await ctx.call('POST', `/fields/${known.id}/restore`);
    await ctx.names.add(scope, key, known.id, f.name);
  }
  const list = await currentFields(ctx, baseId);
  const address: Objects = (part, id) => {
    const found = ctx.names.key(part, id);
    return found ? `${part}.${found}` : null;
  };
  const old = list.find((x) => x.id === known.id)!;
  const linked = (id: string | undefined) => list.find((x) => x.id === id)?.linkBaseId;
  const near = new Map<string, FieldDef[]>();
  for (const id of new Set([old.from, linked(old.slot?.by), linked(old.slot?.service), linked(old.stay?.by)])) if (id) near.set(id, await currentFields(ctx, id));
  /** Свойства второго прохода: они смотрят на соседние поля, другие базы и роли. У сводного поля условие ставится сразу. */
  const split = ({ showWhen, requiredWhen, slot, stay, people, owner, onlyYes, where, ...rest }: FieldDoc) => ({ late: { showWhen, requiredWhen, slot, stay, people, owner, onlyYes, where: gathered ? undefined : where }, rest: gathered ? tidy({ ...rest, where }) : rest });
  const { late: was, rest: now } = split(fieldDoc(ctx.names, baseId, old, list, address, (id) => near.get(id) ?? []));
  const { late: will, rest: next } = split(f);
  warnIdle(ctx, baseId, baseName, key, f, { ...now, slot: was.slot, stay: was.stay, where: was.where, people: was.people, owner: was.owner, onlyYes: was.onlyYes });
  // Старое условие, которое документ меняет, не должно мешать менять соседние поля.
  const moved = <T>(a: T | undefined, b: T | undefined, props: (keyof T)[]) => !!a && props.some((p) => !same(a[p], b?.[p]));
  const cleared = {
    ...(was.showWhen && !same(was.showWhen, will.showWhen) ? { showWhen: null } : {}), ...(was.requiredWhen && !same(was.requiredWhen, will.requiredWhen) ? { requiredWhen: null } : {}), ...(moved(was.slot, will.slot, ['by', 'service', 'serviceMinutes', 'serviceWho']) ? { slot: null, soon: !!will.slot } : {}), ...(moved(was.stay, will.stay, ['by', 'until']) ? { stay: null, soon: !!will.stay } : {}),
    ...(was.where && !same(was.where, will.where) ? { where: null } : {}), ...(was.people && !will.people ? { people: null } : {}), ...(was.owner && !will.owner ? { owner: false } : {}), ...(was.onlyYes && !will.onlyYes ? { onlyYes: false } : {}),
  };
  if (same(now, next)) return void (Object.keys(cleared).length && (await ctx.call('PATCH', `/fields/${known.id}`, cleared)));
  const where = tr('База «{baseName}», поле «{name}»', { baseName, name: f.name });
  const path = `bases.${ctx.names.key('bases', baseId)}.fields.${key}`;
  if (now.type !== f.type && gathered) throw bad(tr('{where}: обычное поле не превратить в сводное. Добавьте для него новое поле с другим ключом', { where }));
  const opens = (now.type === 'secret' && f.type !== 'secret') || (now.mask !== undefined && f.type !== 'secret' && (f.mask === undefined || f.mask > now.mask));
  if (opens) ctx.warn('rights', tr('{where}: скрытые значения увидят все, кому видно это поле', { where }), path);
  if (now.type !== f.type || (f.type === 'money' && (now.currency !== f.currency || now.currencyField !== f.currencyField))) {
    const { name: _, ...rest } = body;
    const url = `/fields/${known.id}/convert`;
    const seen = await ctx.call<{ total: number; lost: number; rounded: number }>('POST', url, { ...rest, type: f.type });
    if (seen.lost) ctx.warn('loss', tr('{where}: не перенесётся {n} {n|значение|значения|значений} из {total}', { where, n: seen.lost, total: seen.total }), path);
    if (seen.rounded) ctx.warn('loss', tr('{where}: в новой валюте округлится {n} {n|сумма|суммы|сумм}', { where, n: seen.rounded }), path);
    await ctx.call('POST', url, { ...rest, type: f.type, apply: true, lost: seen.lost });
  }
  const gone = (now.type === f.type ? (now.options ?? []) : []).filter((o) => !f.options?.some((x) => x.id === o.id));
  const usage = gone.length ? await ctx.call<Record<string, number>>('GET', `/fields/${known.id}/usage`) : {};
  for (const o of gone) if (usage[o.id]) ctx.warn('loss', tr('{where}: вариант «{label}» стоит в {n} {n|строке|строках|строках}, там поле станет пустым', { where, label: o.label, n: usage[o.id] }), path);
  await ctx.call('PATCH', `/fields/${known.id}`, { ...body, ...cleared, replace: Object.fromEntries(gone.map((o) => [o.id, null])) });
}
async function applyConditions(ctx: ApplyContext, baseId: string, baseName: string, docs: Record<string, FieldDoc>): Promise<void> {
  const scope = fieldsOf(baseId);
  const fields = await currentFields(ctx, baseId);
  for (const [key, f] of Object.entries(docs)) {
    const id = ctx.names.byKey(scope, key)!.id;
    const old = fields.find((x) => x.id === id)!;
    const body: Obj = {};
    for (const part of ['showWhen', 'requiredWhen'] as const) {
      const wanted = f[part];
      if (!wanted) continue;
      const rule = swapFilter(wanted, 'system', fields, (k) => {
        const near = ctx.names.byKey(scope, k);
        if (!near || near.archived) throw bad(tr('База «{base}», поле «{field}»: в условии указано поле «{key}», которого нет', { base: baseName, field: f.name, key: k }));
        return near.id;
      }, (_, ref) => ctx.id(ref));
      if (JSON.stringify(rule).includes(HIDDEN)) ctx.warn('note', tr('База «{base}», поле «{field}»: условие по сотруднику или строке пропадёт, люди и строки в документ не входят', { base: baseName, field: f.name }), `bases.${ctx.names.key('bases', baseId)}.fields.${key}`);
      else if (!same(rule, old[part])) body[part] = rule;
    }
    if (f.owner && f.type === 'user' && !old.owner) {
      body.owner = true;
      const { rows, gone } = await ctx.call<Following>('GET', `/fields/${id}/follow`);
      const [where, path] = [tr('База «{baseName}», поле «{name}»', { baseName, name: f.name }), `bases.${ctx.names.key('bases', baseId)}.fields.${key}`];
      if (rows) ctx.warn('rights', tr('{where}: ответственный сменится в {n} {n|строке|строках|строках}. Прежний ответственный с доступом «Свои» перестанет их видеть, и снятая отметка его не вернёт', { where, n: rows }), path);
      if (gone) ctx.warn('note', tr('{where}: в {n} {n|строке|строках|строках} записан тот, кто уже не работает. Там ответственный останется прежним', { where, n: gone }), path);
    }
    if (f.onlyYes && f.type === 'bool' && !old.onlyYes) {
      if (!f.required && !f.requiredWhen) ctx.warn('note', tr('База «{base}», поле «{field}»: onlyYes действует только у обязательного поля. Добавьте required или requiredWhen', { base: baseName, field: f.name }), `bases.${ctx.names.key('bases', baseId)}.fields.${key}`);
      else body.onlyYes = true;
    }
    if (f.where && f.type === 'link') {
      const keys = (id: string | undefined, whose: string) => (k: string): string => {
        if (k.startsWith('@')) return k;
        const known = id ? ctx.names.byKey(fieldsOf(id), k) : undefined;
        if (!known || known.archived) throw bad(tr('База «{base}», поле «{field}»: в условии указано поле «{key}», а {whose} его нет', { base: baseName, field: f.name, key: k, whose }));
        return known.id;
      };
      const there = await currentFields(ctx, old.linkBaseId!);
      const nearBase = (k: string) => fields.find((x) => x.id === ctx.names.byKey(scope, k)?.id)?.linkBaseId;
      const rule = swapRow(swapFilter(f.where, 'system', there, keys(old.linkBaseId, tr('в связанной базе')), (_, ref) => ctx.id(ref)), keys(baseId, tr('в этой базе')), (k) => keys(nearBase(k), tr('в базе этой связи')));
      if (JSON.stringify(rule).includes(HIDDEN)) { if (!old.where) ctx.warn('note', tr('База «{base}», поле «{field}»: условие по сотруднику или строке пропадёт, люди и строки в документ не входят', { base: baseName, field: f.name }), `bases.${ctx.names.key('bases', baseId)}.fields.${key}`); }
      else if (!same(rule, old.where)) body.where = rule;
    }
    if (Object.keys(body).length) await ctx.call('PATCH', `/fields/${id}`, body);
  }
}

/** Начальное значение для запроса. Сотрудника в документе нет: стоявший остаётся, а в новой системе поле будет пустым. */
function startOf(ctx: ApplyContext, f: FieldDoc, base: string, path: string): Obj {
  if (!f.initial) return { initial: null };
  if (!('value' in f.initial)) return { initial: f.initial };
  const value = typed({ id: '', name: f.name, type: f.type, currency: f.currency, options: f.options }, f.initial.value, 'system', (_, ref) => ctx.id(ref));
  if (value !== HIDDEN) return { initial: { value } };
  ctx.warn('note', tr('База «{base}», поле «{name}»: сотрудник в начальном значении в документ не входит. Если его там ещё нет, выберите в настройках поля', { base, name: f.name }), path);
  return {};
}
/** Кого можно выбрать: роли появляются после баз. */
async function applyPeople(ctx: ApplyContext, base: { id: string; name: string }, key: string, f: FieldDoc): Promise<void> {
  if (f.type !== 'user' || !f.people) return;
  const old = (await currentFields(ctx, base.id)).find((x) => x.id === ctx.names.byKey(fieldsOf(base.id), key)?.id);
  if (JSON.stringify(f.people).includes(HIDDEN)) throw bad(tr('База «{base}», поле «{name}»: роли или команды, из которых можно выбрать сотрудника, в этой системе нет', { base: base.name, name: f.name }));
  const people = swapPeople(f.people, (_, ref) => ctx.id(ref));
  if (old && !same(people, old.people)) await ctx.call('PATCH', `/fields/${old.id}`, { people });
}

async function apply(ctx: ApplyContext<Record<string, BaseDoc>>): Promise<void> {
  const list = ctx.changed.filter((k) => ctx.after[k]);
  // Из корзины базы возвращаются разом: поодиночке им не из чего было бы считать. Поле, которому и теперь не из чего, уходит в корзину, поэтому ключи читаются заново.
  const trash = list.flatMap((k) => { const own = ctx.names.byKey('bases', k); return own?.archived ? [{ id: own.id, doc: ctx.after[k] }] : []; });
  if (trash.length) {
    const ids = (scope: string, keys: object) => Object.keys(keys).flatMap((k) => ctx.names.byKey(scope, k)?.id ?? []);
    await ctx.call('POST', `/bases/${trash[0].id}/restore`, { also: trash.slice(1).map((b) => b.id), known: Object.fromEntries(trash.map(({ id, doc }) => [id, [...ids(fieldsOf(id), doc.fields), ...ids(viewsOf(id), doc.views)]])) });
    await ctx.names.load('bases', await baseObjects(ctx.tx));
    await nested(ctx.tx, ctx.names);
  }
  // Сначала все новые базы: они могут ссылаться друг на друга.
  for (const key of list) {
    const b = ctx.after[key];
    const known = ctx.names.byKey('bases', key);
    if (known) continue;
    if (!Object.keys(b.fields).length) throw bad(tr('База «{name}»: нужно хотя бы одно поле', { name: b.name }));
    if (key === 'staff' && SYSTEM_BASE.some((id) => !b.fields[id])) throw bad('Ключ staff занят базой «Сотрудники», на неё опираются кадры и зарплаты. Возьмите её из шаблона «Пустая система» или выберите другой ключ');
    const { id } = await ctx.call('POST', '/bases', { name: b.name, icon: b.icon, about: b.about, empty: true });
    await ctx.names.add('bases', key, id, b.name);
    await keepKey(ctx.tx, 'bases', key, id);
  }
  for (const [key, k] of inOrder(ctx.after, list)) {
    const b = ctx.after[key];
    if (!same(ctx.before[key]?.fields[k], b.fields[k])) await applyField(ctx, ctx.id(`bases.${key}`), b.name, k, b.fields[k]);
  }
  for (const key of list) {
    const b = ctx.after[key];
    const id = ctx.id(`bases.${key}`);
    await applyConditions(ctx, id, b.name, b.fields);
    const live = (await currentFields(ctx, id)).map((f) => f.id);
    const wanted = Object.keys(b.fields).map((k) => ctx.names.byKey(fieldsOf(id), k)!.id);
    const order = [...wanted, ...live.filter((x) => !wanted.includes(x))];
    if (order.join() !== live.join()) await ctx.call('PUT', `/bases/${id}/fields/order`, { ids: order });
    const title = b.title ? ctx.names.byKey(fieldsOf(id), b.title)?.id : undefined;
    if (b.title && !title) throw bad(tr('База «{name}»: нет поля «{title}», которым назвать строку', { name: b.name, title: b.title }));
    const doubles = b.doubles?.map((k) => {
      const f = ctx.names.byKey(fieldsOf(id), k);
      if (!f || f.archived) throw bad(tr('База «{base}»: похожие строки нельзя искать по полю «{key}», его нет', { base: b.name, key: k }));
      return f.id;
    }) ?? null;
    const [now] = await ctx.tx`select name, icon, about, title_field, doubles from bases where id = ${id}`;
    if (now.name !== b.name || now.icon !== b.icon || now.about !== b.about || (title && now.title_field !== title) || !same(now.doubles, doubles)) {
      await ctx.call('PATCH', `/bases/${id}`, { name: b.name, icon: b.icon, about: b.about, doubles, ...(title ? { titleField: title } : {}) });
    }
  }
}

/** Правила записи на время и брони: они смотрят на соседние поля, строки другой базы и роли, а роли появляются после баз. */
async function applyBooking(ctx: ApplyContext, base: { id: string; name: string }, key: string, f: FieldDoc): Promise<void> {
  const list = await currentFields(ctx, base.id);
  const old = list.find((x) => x.id === ctx.names.byKey(fieldsOf(base.id), key)?.id);
  if (!old || (f.type !== 'datetime' && f.type !== 'date')) return;
  const part = f.type === 'date' ? 'stay' : 'slot';
  if (!f[part]) return void (old[part] && (await ctx.call('PATCH', `/fields/${old.id}`, { [part]: null })));
  const tell = ({ tight }: { tight?: number }) => {
    if (tight) ctx.warn('note', tr('База «{base}», поле «{field}»: по новым правилам {n} {n|записи|записям|записям} не хватает времени, рядом уже кто-то записан. Проверьте их в календаре', { base: base.name, field: f.name, n: tight }), `bases.${ctx.names.key('bases', base.id)}.fields.${key}`);
  };
  const idOf = (baseId: string) => (k: string): string => {
    const known = ctx.names.byKey(fieldsOf(baseId), k);
    if (!known || known.archived) throw bad(tr('База «{base}», поле «{field}»: в правилах записи указано поле «{key}», которого нет', { base: base.name, field: f.name, key: k }));
    return known.id;
  };
  const own = (k: string) => list.find((x) => x.id === idOf(base.id)(k));
  const near = f[part].by ? own(f[part].by) : undefined;
  const from = near?.linkBaseId;
  if (part === 'stay') {
    const { by: _, until, where, ...rest } = f.stay!;
    const stay = { ...rest, until: idOf(base.id)(until), ...(near ? { by: near.id } : {}), ...(where && from ? { where: swapFilter(where, 'system', await currentFields(ctx, from), idOf(from), (_, ref) => ctx.id(ref)) } : {}) };
    if (!same(stay, old.stay)) tell(await ctx.call('PATCH', `/fields/${old.id}`, { stay }));
    return;
  }
  const { by: _, roles, team, where, service, serviceMinutes, serviceWho, ...rest } = f.slot!;
  const offer = service ? own(service) : undefined;
  const there = idOf(offer?.linkBaseId ?? '');
  const slot = {
    ...rest, ...(near ? { by: near.id } : {}), ...(offer ? { service: offer.id } : {}), ...(serviceMinutes ? { serviceMinutes: there(serviceMinutes) } : {}), ...(serviceWho?.length ? { serviceWho: serviceWho.map(there) } : {}), ...(roles?.length ? { roles: roles.map((r) => ctx.id(r)) } : {}), ...(team ? { team: ctx.id(team) } : {}),
    ...(where && from ? { where: swapFilter(where, 'system', await currentFields(ctx, from), idOf(from), (_, ref) => ctx.id(ref)) } : {}),
  };
  if (!same(slot, old.slot)) tell(await ctx.call('PATCH', `/fields/${old.id}`, { slot }));
}

/** Виды создаются последними: чтобы сохранить вид, базу нужно видеть, а права на новую базу только что выдали. */
async function finish(ctx: ApplyContext<Record<string, BaseDoc>>): Promise<void> {
  for (const key of ctx.changed.filter((k) => ctx.after[k])) {
    const id = ctx.id(`bases.${key}`);
    for (const [k, f] of Object.entries(ctx.after[key].fields)) {
      if (!same(ctx.before[key]?.fields[k]?.slot, f.slot) || !same(ctx.before[key]?.fields[k]?.stay, f.stay)) await applyBooking(ctx, { id, name: ctx.after[key].name }, k, f);
      if (!same(ctx.before[key]?.fields[k]?.people, f.people)) await applyPeople(ctx, { id, name: ctx.after[key].name }, k, f);
      if (f.owner && !ctx.before[key]?.fields[k]?.owner) await tellSeen(ctx, id);
    }
    const fields = await currentFields(ctx, id);
    for (const [k, v] of Object.entries(ctx.after[key].views)) {
      if (same(ctx.before[key]?.views[k], v)) continue;
      const known = ctx.names.byKey(viewsOf(id), k);
      const swap = (x: string) => (SYSTEM_FIELDS.some((f) => f.id === x) ? x : (ctx.names.byKey(fieldsOf(id), x)?.id ?? x));
      const config = dropHidden(viewConfig(v.config, 'system', fields, swap, (_, ref) => ctx.id(ref)), (known && (await ctx.tx`select config from views where id = ${known.id}`)[0]?.config) as Obj | undefined,
        () => ctx.warn('note', tr('База «{name}», вид «{name2}»: условие по сотруднику или строке пропадёт, люди и строки в документ не входят', { name: ctx.after[key].name, name2: v.name }), `bases.${key}.views.${k}`));
      const body = { name: v.name, type: v.type, config, shared: true };
      if (known) await ctx.call('PATCH', `/views/${known.id}`, body);
      else await ctx.names.add(viewsOf(id), k, (await ctx.call('POST', `/bases/${id}/views`, body)).id, v.name);
    }
  }
}
/** Условие по сотруднику или строке остаётся прежним, а в новой системе пропадает: там этих людей нет. */
function dropHidden(config: Obj, old: Obj | undefined, lost: () => void): Obj {
  if (!JSON.stringify(config).includes(HIDDEN)) return config;
  const walk = (f: Filter, was: Filter | undefined): Filter => ({
    ...f,
    items: f.items.flatMap((x, i): Filter['items'] => {
      const prev = was?.items[i];
      if (isGroup(x)) return [walk(x, prev && isGroup(prev) ? prev : undefined)];
      if (!JSON.stringify(x.value ?? null).includes(HIDDEN)) return [x];
      if (prev && !isGroup(prev) && prev.field === x.field) return [{ ...x, value: prev.value }];
      lost();
      return [];
    }),
  });
  return { ...config, filter: walk(config.filter as unknown as Filter, old?.filter as unknown as Filter | undefined) };
}

registerConfigPart<Record<string, BaseDoc>>({
  tables: ['fields', 'views'], key: 'bases', title: mark('Базы'), cap: 'bases', needs: ['currencies', 'teams'], watch: ['/bases', '/fields', '/views'], removable: ['*', '*.fields.*', '*.views.*'],
  about: mark('Таблицы компании: поля, их порядок и общие виды. Ключ поля потом используется в процессах, правах и формулах. База staff («Сотрудники») и её поля нужны кадрам и зарплатам. Удалённые базы и поля лежат в корзине обычно 30 дней (настройка server.keep.trash).'),
  schema: items(base) as unknown as z.ZodType<Record<string, BaseDoc>>,
  objects: baseObjects,
  nested, read, apply, finish,
  irreversible(a: BaseDoc | undefined, b: BaseDoc | undefined, kept) {
    const changed = Object.entries(a?.fields ?? {}).filter(([k, f]) => b?.fields[k] && (b.fields[k].type !== f.type || (f.options ?? []).some((o) => !b.fields[k].options?.some((x) => x.id === o.id))));
    const lead = Object.entries(a?.fields ?? {}).find(([k, f]) => !f.owner && b?.fields[k]?.owner)?.[1];
    const led = lead ? [tr('База «{name}»: отметка у поля «{field}» снимется, а ответственные за строки останутся нынешние. Прежние записаны в истории строк', { name: a!.name, field: lead.name })] : [];
    if (!changed.length) return led[0] ?? null;
    const names = (list: typeof changed) => list.map(([, f]) => tr('«{name}»', { name: f.name })).join(', ');
    if (!kept) return [...led, tr('База «{name}»: настройки полей {changed} вернутся, но значения строк, которые изменились или пропали вместе с типом или вариантом, останутся такими, какие сейчас', { name: a!.name, changed: names(changed) })].join('. ');
    // Открытый текст будущего секрета не копируют.
    const secret = changed.filter(([k, f]) => f.type === 'secret' || b!.fields[k].type === 'secret');
    return [
      ...led,
      tr('База «{name}»: вместе с полями {changed} вернутся и прежние значения. Строки, которые с тех пор меняли, останутся как сейчас', { name: a!.name, changed: names(changed) }),
      ...(secret.length ? [tr('Значения полей {secret} не вернутся: секреты не копируются', { secret: names(secret) })] : []),
    ].join('. ');
  },
  diff: ({ before, after, name }) => diffItems<BaseDoc & Obj>('bases', before, after, (b) => tr('База «{name}»', { name: b.name }),
    (b) => [tr('Поля: {list}', { list: Object.values(b.fields).map((f) => f.name).join(', ') }), ...(Object.keys(b.views).length ? [tr('Виды: {list}', { list: Object.values(b.views).map((v) => v.name).join(', ') })] : [])],
    (a, b) => baseLines(a, b, name)),
  async remove(ctx, [key, group, item]) {
    const id = ctx.id(`bases.${key}`);
    const name = ctx.before[key]?.name ?? key;
    if (!group) {
      const [{ n }] = await ctx.tx<{ n: number }[]>`select count(*) as n from rows where base_id = ${id} and deleted_at is null`;
      if (n) ctx.warn('loss', tr('База «{name}» уйдёт в корзину вместе со строками: {n}. Через {days} {days|день|дня|дней} она сотрётся', { name, n, days: (await loadRules(ctx.tx)).keep.trash }), `bases.${key}`);
      await ctx.call('DELETE', `/bases/${id}`);
    } else if (group === 'fields') {
      const f = ctx.names.byKey(fieldsOf(id), item);
      if (!f) throw bad(tr('Поля «{item}» нет', { item }));
      const [{ n }] = await ctx.tx<{ n: number }[]>`select count(*) as n from rows where base_id = ${id} and deleted_at is null and data ? ${f.id}`;
      // То, что система посчитала сама, не потеря: она посчитает это снова.
      if (n && !isComputed(ctx.before[key]?.fields[item])) ctx.warn('loss', tr('Поле «{name}» базы «{name2}» заполнено в {n} {n|строке|строках|строках}. Значения {days} {days|день|дня|дней} лежат в корзине, потом сотрутся', { name: f.name, name2: name, n, days: (await loadRules(ctx.tx)).keep.trash }), `bases.${key}.fields.${item}`);
      await ctx.call('DELETE', `/fields/${f.id}`);
    } else await ctx.call('DELETE', `/views/${ctx.names.byKey(viewsOf(id), item)!.id}`);
  },
});
