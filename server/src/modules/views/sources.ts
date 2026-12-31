// Откуда отчёт берёт данные. Источник описывает поля и то, какие записи видны этому человеку. Больше о нём ничего знать не нужно:
// группировка, показатели, периоды, просмотр записей и выгрузка у всех общие (run.ts). Новый источник: ещё один registerSource.
import { coinBeside, isCovered, isDyn, isEmpty, soonDays, soonRange, SYSTEM_FIELDS, type Condition, type FieldDef, type Filter, type Json, type RowData } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import type { ProcessDef } from '@crm/shared/process';
import { currencyOf, digitsOf, mainCurrency, toMajor } from '@crm/shared/money';
import { addDays, kindOf, type SourceField, type SourceInfo, type SourceItem } from '@crm/shared/report';
import { baseGrant, can, companiesOf, isAdmin, ledFor, processGrant, reachOf, type Cap } from '@crm/shared/rights';
import { ruled, seeOf } from '@crm/shared/sight';
import { allSteps, startBaseId } from '@crm/shared/tree';
import { instant } from '@crm/shared/zone';
import { companySql, scopeSql, type SessionUser } from '../../core/access.ts';
import { choiceOf } from '../../core/choices.ts';
import { bad, forbidden, missing } from '../../core/errors.ts';
import { inCurrency, valueSql, whereSql } from '../../core/filter-sql.ts';
import { companyZone } from '../../core/lang.ts';
import { accrualNote } from '../../core/ledger.ts';
import type { Db, Fragment } from '../../db.ts';
import { openBase, resolver, rowsWhere, titleOf, type Sight } from '../bases/common.ts';
import { published } from '../engine/defs.ts';
import { seesSql } from '../engine/read.ts';
import { neverSeen, sightSql, type SightSql } from '../engine/sight.ts';
import { stepName } from '../engine/steps.ts';
import { MONEY, seesPay } from '../finance/common.ts';
import { countGuesses } from '../guard/guess.ts';

export interface Column {
  field: SourceField;
  /** Значение своего типа: число, текст, дата, время, да или нет; у many это массив текстов. */
  sql: Fragment;
  /** coin: условие той же группы, которое выбрало валюту этой суммы. */
  test: (c: Condition, coin?: Condition) => Fragment;
  /** Та же сумма в основной валюте по курсу на день операции. */
  main?: Fragment;
}
export interface OpenSource {
  info: SourceInfo;
  columns: Map<string, Column>;
  from: Fragment;
  /** Только то, что видно этому человеку. */
  where: Fragment;
  /** Для сравнения людей и команд: чьи имена и цифры открыты. Участие в чужой заявке показать имена её команды не разрешает. */
  apart?: Fragment;
  /** Видны записи всех людей и команд, поэтому и имена всех. */
  everyone?: boolean;
  id: Fragment;
  order: Fragment;
  /** Название и адрес записей, из которых сложилось число. */
  present: (db: Db, ids: string[]) => Promise<Map<string, { title: string; link: string | null }>>;
  /** Подписи ключей группы, которых нет в справочниках. */
  labels?: (db: Db, field: string, keys: string[]) => Promise<Record<string, string>>;
  /** Воронка: до какого по счёту этапа запись доходила и на каком стоит сейчас. */
  funnel?: (field: string, stages: string[]) => { reach: Fragment; now: Fragment };
  mayExport: boolean;
  /** База, если источник это база: просмотр личных полей пишется в журнал. */
  sight?: Sight;
}
export interface Source {
  id: string;
  list: (db: Db, user: SessionUser) => Promise<SourceItem[]>;
  open: (db: Db, user: SessionUser, of: string | null) => Promise<OpenSource>;
}
const sources = new Map<string, Source>();
export const registerSource = (s: Source): void => void sources.set(s.id, s);
export const getSource = (id: string): Source => {
  const s = sources.get(id);
  if (!s) throw bad(tr('Источника данных «{name}» в системе нет', { name: id }));
  return s;
};
export async function listSources(db: Db, user: SessionUser): Promise<SourceItem[]> {
  const out: SourceItem[] = [];
  for (const s of sources.values()) out.push(...(await s.list(db, user)));
  return out;
}

const f = (x: unknown) => x as Fragment;
const like = (s: string) => `%${s.replace(/[\\%_]/g, '\\$&')}%`;

// ——— Условия по обычным колонкам. По полям баз и заявок условия пишет core/filter-sql.ts ———

/** main: та же сумма в основной валюте по курсу её дня. Порог сравнивается с ней: это число человек видит в отчёте. */
function plainTest(db: Db, user: SessionUser, v: Fragment, field: SourceField, currency?: Fragment, main?: Fragment): Column['test'] {
  const resolve = resolver(user);
  const kind = kindOf(field);
  const test = (c: Condition, coin?: Condition): Fragment => {
    if (c.op === 'empty') return field.many ? f(db`cardinality(${v}) = 0`) : f(db`${v} is null`);
    if (c.op === 'filled') return f(db`not (${test({ ...c, op: 'empty' })})`);
    const e = (isDyn(c.value) ? resolve(c.value.ref) : c.value) as Json | undefined;
    if (kind === 'bool') return f(db`coalesce(${v}, false) = ${e === true}`);
    if (c.op === 'ne') return isEmpty(e) ? test({ ...c, op: 'filled' }) : f(db`not coalesce(${test({ ...c, op: 'eq', value: e }, coin)}, false)`);
    if (isEmpty(e)) return f(db`false`);
    if (c.op === 'in' || field.many) {
      const list = (Array.isArray(e) ? e : [e]).map(String);
      return field.many ? f(db`${v} && ${list}::text[]`) : f(db`${v}::text = any(${list})`);
    }
    if (c.op === 'has') return f(db`${v}::text ilike ${like(String(e))}`);
    if (c.op === 'soon') {
      const days = soonDays(e);
      if (days === null || (kind !== 'date' && kind !== 'datetime')) throw bad(tr('Поле «{name}»: ближайшие дни пишут целым числом, а само поле должно быть датой', { name: field.name }));
      const { from, to } = soonRange(days, companyZone());
      return kind === 'date' ? f(db`(${v} >= ${from}::date and ${v} <= ${to}::date)`) : f(db`(${v} >= ${instant(from, '00:00', companyZone())} and ${v} < ${instant(addDays(to, 1), '00:00', companyZone())})`);
    }
    const cmp = { eq: db`=`, gt: db`>`, gte: db`>=`, lt: db`<`, lte: db`<=` }[c.op];
    if (kind === 'number' || kind === 'money') {
      const n = Number(e);
      if (!Number.isFinite(n)) throw bad(tr('Поле «{name}» сравнивается с числом', { name: field.name }));
      if (kind === 'number') return f(db`${v} ${cmp} ${n}::numeric`);
      // Порог написан в валюте поля, а без неё в основной. Рядом выбрали валюту: порог в ней.
      const code = currencyOf({ currency: field.currency });
      const plain = f(db`${v} / power(10::numeric, ${digitsOf(field.currency)}::int)`);
      const own = currency && inCurrency(db, v, f(db`coalesce(${currency}, ${code})`), coin ? null : code);
      const sum = !own ? plain : main && !coin && code && code === mainCurrency() ? db`coalesce(${main} / power(10::numeric, ${digitsOf(code)}::int), ${own})` : own;
      return f(db`${sum} ${cmp} ${toMajor(n, field.currency)}::numeric`);
    }
    if (kind === 'date' || kind === 'datetime') {
      const at = new Date(String(e));
      if (Number.isNaN(at.getTime())) throw bad(tr('Поле «{name}» сравнивается с датой', { name: field.name }));
      return kind === 'date' ? f(db`${v} ${cmp} ${at.toISOString().slice(0, 10)}::date`) : f(db`${v} ${cmp} ${at}`);
    }
    return f(db`${v}::text = ${String(e)}`);
  };
  return test;
}

/**
 * Поле заявки, у которого есть правило «кому видно»: у каждой заявки ответ свой. Закрытое значение не попадает ни в число, ни в группу, ни в порядок,
 * а условие по нему находит только пустые и заполненные, и то если человеку видно, что поле заполнено.
 */
function ruledColumn(db: Db, user: SessionUser, x: FieldDef, siblings: FieldDef[], rules: SightSql[]): Column {
  const both = (of: 'full' | 'some') => f(db`(${rules.map((r, i) => db`${i ? db` and ` : db``}coalesce(${r[of]}, false)`)})`);
  const [full, some] = [both('full'), both('some')];
  const plain = (y: FieldDef): FieldDef => ({ ...y, mask: undefined, see: undefined }) as FieldDef;
  const open = jsonColumn(db, user, 'r', plain(x), siblings.map((y) => (y.id === x.id ? plain(y) : y)), 'data.');
  const words = ['text', 'long', 'phone', 'email'].includes(kindOf(x)) && !x.pick;
  const secret = x.type === 'secret';
  return {
    field: { ...open.field, ...(rules.every((r) => r.always) ? {} : { name: tr('{name}, открытое вам', { name: x.name }) }) },
    sql: secret ? f(db`(case when ${some} and r.data ? ${x.id} then '•••' end)`) : open.field.many ? f(db`(case when ${full} then ${open.sql} else '{}'::text[] end)`) : f(db`(case when ${full} then ${open.sql} ${words ? db`when ${some} and r.data ? ${x.id} then '•••'` : db``} end)`),
    test(c, coin) {
      const only = c.op === 'empty' || c.op === 'filled';
      return secret ? f(db`(${c.op === 'filled'} = (${some} and r.data ? ${x.id}) and ${only})`)
        : f(db`(case when ${full} then ${open.test(c, coin)} when ${some} then ${only ? open.test(c) : db`false`} else ${c.op === 'empty'} end)`);
    },
  };
}
/** Поле из jsonb: строка базы или данные заявки. prefix отличает его от полей самой заявки. */
function jsonColumn(db: Db, user: SessionUser, alias: string, field: FieldDef, siblings: FieldDef[], prefix = ''): Column {
  const t = f(db(alias));
  const kind = kindOf(field);
  const raw = valueSql(db, t, field);
  const system = field.id.startsWith('@');
  const many = kind === 'multi' || kind === 'link';
  // Скрытое в отчёте видно только как «заполнено»: ни группа, ни список записей не покажут самого значения и не упорядочат по нему.
  const covered = isCovered(field);
  const sql = covered ? f(db`(case when ${t}.data ? ${field.id} then '•••' end)`)
    : system ? raw
    : kind === 'date' ? f(db`(case when ${raw} ~ '^\\d{4}-\\d\\d-\\d\\d' then left(${raw}, 10)::date end)`)
    : kind === 'datetime' ? f(db`(case when ${raw} ~ '^\\d{4}-\\d\\d-\\d\\dT' then (${raw})::timestamptz end)`)
    : kind === 'bool' ? f(db`(coalesce(${raw}, 'false') = 'true')`)
    : many ? f(db`array(select jsonb_array_elements_text(case when jsonb_typeof(${t}.data -> ${field.id}) = 'array' then ${t}.data -> ${field.id} else '[]' end))`)
    : kind === 'number' || kind === 'money' ? raw : f(db`nullif(btrim(${raw}), '')`);
  return {
    field: { ...field, id: prefix + field.id, ...(field.currencyField ? { currencyField: prefix + field.currencyField } : {}), ...(many ? { many } : {}) }, sql,
    test: (c, coin) => {
      if (covered && !(field.type === 'secret' ? ['empty', 'filled'] : ['eq', 'ne', 'in', 'empty', 'filled']).includes(c.op)) throw bad(tr('Значение поля «{name}» скрыто: в отчёте по нему можно отобрать только пустые и заполненные', { name: field.name }));
      if (covered && !['empty', 'filled'].includes(c.op)) countGuesses(user.id, [c.value ?? null].flat().map((v) => `${field.id} ${String(v).trim().toLowerCase()}`));
      return whereSql(db, siblings, { match: 'all', items: [{ ...c, field: field.id }, ...(coin ? [{ ...coin, field: field.currencyField! }] : [])] }, resolver(user), alias);
    },
  };
}

/** Собирает источник из обычных колонок. */
export function columnsOf(db: Db, user: SessionUser, list: { field: SourceField; sql: Fragment; main?: Fragment }[]): Map<string, Column> {
  return new Map(list.map((c) => {
    const currency = c.field.currencyField ? list.find((x) => x.field.id === c.field.currencyField)?.sql : undefined;
    return [c.field.id, { ...c, test: plainTest(db, user, c.sql, c.field, currency, c.main) }];
  }));
}
/** Поля, закрытые человеку, и суммы без своей валюты. byRule: личное поле, которое открывает правило процесса, решает оно. */
const openFields = (user: SessionUser, fields: FieldDef[], byRule: boolean): FieldDef[] => {
  if (can(user.access, 'personal')) return fields;
  const shut = (x: FieldDef) => !!x.personal && !(byRule && seeOf(x));
  const closed = new Set(fields.filter(shut).map((x) => x.id));
  return fields.filter((x) => !shut(x) && !(x.currencyField && closed.has(x.currencyField)));
};

const option = (id: string, label: string, color: string) => ({ id, label: tr(label), color });
export const REQUEST_STATUS = () => [option('active', tr('В работе'), 'blue'), option('done', tr('Закончена'), 'green'), option('failed', tr('Закрыта с отказом'), 'red'), option('cancelled', tr('Отменена'), 'slate'), option('error', tr('Остановлена ошибкой'), 'orange')];
export const text = (id: string, name: string, more: Partial<SourceField> = {}): SourceField => ({ id, name: tr(name), type: 'text', ...more });
export const info = (item: SourceItem, columns: Map<string, Column>, dateField: string, stages: SourceInfo['stages'] = []): SourceInfo => ({ ...item, fields: [...columns.values()].map((c) => c.field), dateField, stages });

// ——— Базы ———

/** Файлы и адреса в отчёте ни посчитать, ни сгруппировать, а длинный текст только в показе записей. */
const useful = (x: FieldDef) => !['file', 'url'].includes(kindOf(x));
registerSource({
  id: 'base',
  async list(db, user) {
    const list = await db`select id, name, icon from bases where archived_at is null order by position, name`;
    return list.filter((b) => baseGrant(user.access, b.id).view !== 'none').map((b) => ({ source: 'base', of: b.id, name: b.name, group: tr('Базы'), icon: b.icon }));
  },
  async open(db, user, of) {
    if (!of) throw bad(tr('Выберите базу для отчёта'));
    const s = await openBase(db, user, of, 'view');
    const fields = [...SYSTEM_FIELDS, ...s.fields.filter(useful)];
    const columns = new Map(fields.map((x) => [x.id, jsonColumn(db, user, 'r', x, s.fields)]));
    const lists = s.fields.filter((x) => x.type === 'list' && (x.options?.length ?? 0) > 1);
    return {
      info: info({ source: 'base', of: s.base.id, name: s.base.name, group: tr('Базы'), icon: s.base.icon }, columns, '@created', lists.map((x) => ({ field: x.id, name: x.name, list: x.options!.map((o) => ({ id: o.id, label: o.label })) }))),
      columns, from: f(db`rows r`), where: rowsWhere(db, user, s, {}), id: f(db`r.id`), order: f(db`r.created_at desc, r.id`), mayExport: s.grant.export, sight: s, everyone: s.grant.view === 'all',
      present: async (d, ids) => new Map((await d`select id, no, data from rows where id = any(${ids}::uuid[])`).map((r) => [r.id, { title: titleOf(s, r as unknown as { no: number; data: RowData }), link: `/bases/${s.base.id}?row=${r.id}` }])),
      funnel(field, stages) {
        // История знает и те этапы, с которых строка уже ушла.
        const step = (v: unknown) => db`array_position(${stages}::text[], ${v as string})`;
        const now = f(step(db`r.data ->> ${field}`));
        return {
          now, reach: f(db`greatest(${now}, (select max(greatest(${step(db`h.changes -> ${field} ->> 0`)}, ${step(db`h.changes -> ${field} ->> 1`)})) from row_history h where h.row_id = r.id and h.changes ? ${field}))`),
        };
      },
    };
  },
});

// ——— Заявки, задачи, выдача ———

/** Чьи имена и цифры открыты по праву следить за процессом, а не потому, что человек участвовал в заявке. */
async function apartSql(db: Db, user: SessionUser, self: Fragment, of?: string | null): Promise<{ apart: Fragment; everyone: boolean }> {
  if (isAdmin(user.access)) return { apart: f(db`true`), everyone: true };
  const list = await db<{ id: string; kind_id: string }[]>`select id, kind_id from processes`;
  const all = list.filter((p) => processGrant(user.access, p.id, p.kind_id).watch === 'all').map((p) => p.id);
  return { apart: f(db`(r.process_id = any(${all}::uuid[]) or r.team_id = any(${reachOf(user.access)}::uuid[]) or ${self})`), everyone: of ? all.includes(of) : all.length === list.length };
}
/** Работающая версия процесса, а у ещё не опубликованного черновик: отчёт можно собрать заранее. */
export async function workingDef(db: Db, id: string): Promise<{ id: string; name: string; kindId: string; def: ProcessDef } | null> {
  const p = await published(db, id);
  if (p) return p;
  const [d] = await db`select id, name, kind_id, draft from processes where id = ${id} and archived_at is null`;
  return d ? { id: d.id, name: d.name, kindId: d.kind_id, def: d.draft } : null;
}
const watchable = async (db: Db, user: SessionUser) =>
  (await db<{ id: string; name: string; icon: string; kind_id: string }[]>`select id, name, icon, kind_id from processes where archived_at is null and not is_block and published is not null order by name`)
    .filter((p) => { const g = processGrant(user.access, p.id, p.kind_id); return g.watch !== 'none' || g.start || g.edit; });
/** «Название. № 12» и ссылка на заявку. */
const requestTitles = async (db: Db, ids: string[], link: 'request' | 'task') =>
  link === 'request'
    ? new Map((await db`select r.id, r.no, r.title, p.name from requests r join processes p on p.id = r.process_id where r.id = any(${ids}::uuid[])`).map((r) => [r.id as string, { title: tr('№ {no}. {title}', { no: r.no, title: r.title || r.name }), link: `/requests/${r.id}` }]))
    : new Map((await db`select t.id, t.title, r.no from tasks t join requests r on r.id = t.request_id where t.id = any(${ids}::uuid[])`).map((t) => [t.id as string, { title: tr('{title}. № {no}', { title: t.title, no: t.no }), link: `/tasks/${t.id}` }]));

registerSource({
  id: 'requests',
  async list(db, user) {
    const group = tr('Процессы');
    return [{ source: 'requests', of: null, name: tr('Заявки всех процессов'), group, icon: 'workflow' }, ...(await watchable(db, user)).map((p) => ({ source: 'requests', of: p.id, name: tr('Заявки: {name}', { name: p.name }), group, icon: p.icon }))];
  },
  async open(db, user, of) {
    const sees = (await seesSql(db, user)).where;
    const p = of ? await workingDef(db, of) : null;
    if (of && !p) throw missing(tr('Процесса, по которому построен отчёт, больше нет'));
    if (p) {
      const g = processGrant(user.access, p.id, p.kindId);
      const known = g.watch !== 'none' || g.start || g.edit || (await db`select 1 from requests r where r.process_id = ${p.id} and ${sees} limit 1`).length > 0;
      if (!known) throw forbidden(tr('Отчёт построен по процессу, который вам не открыт'));
    }
    const columns = columnsOf(db, user, [
      { field: { id: 'created', name: tr('Создана'), type: 'datetime' }, sql: f(db`r.created_at`) },
      { field: { id: 'finished', name: tr('Закрыта'), type: 'datetime' }, sql: f(db`r.finished_at`) },
      ...(p ? [] : [{ field: text('process', tr('Процесс'), { pick: 'process' }), sql: f(db`r.process_id`) }, { field: text('kind', tr('Вид процесса'), { pick: 'kind' }), sql: f(db`p.kind_id`) }]),
      { field: { id: 'status', name: tr('Состояние'), type: 'list', options: REQUEST_STATUS() }, sql: f(db`r.status`) },
      { field: text('result', tr('Чем закончилась')), sql: f(db`nullif(r.result, '')`) },
      { field: { id: 'starter', name: tr('Кто запустил'), type: 'user' }, sql: f(db`r.starter_id`) },
      { field: { id: 'doers', name: tr('Кто выполнял'), type: 'user', many: true }, sql: f(db`array(select distinct t.done_by::text from tasks t where t.request_id = r.id and t.done_by is not null)`) },
      { field: { id: 'team', name: tr('Команда'), type: 'team' }, sql: f(db`r.team_id`) },
      { field: { id: 'hours', name: tr('Сколько длилась'), type: 'number', unit: 'hours' }, sql: f(db`(extract(epoch from r.finished_at - r.created_at) / 3600)::numeric`) },
      { field: { id: 'late', name: tr('Была просрочка'), type: 'bool' }, sql: f(db`exists (select 1 from tasks t where t.request_id = r.id and t.due_at < coalesce(t.done_at, case when t.status = 'open' then now() end))`) },
    ]);
    let from = f(db`requests r join processes p on p.id = r.process_id`);
    if (p) {
      const own = openFields(user, ruled(p.def).fields, (await choiceOf(db, 'sightPersonal')) === 'process').filter((x) => useful(x) && x.type !== 'formula');
      const rule = await sightSql(db, user, p);
      const closed = neverSeen(user, p, p.def);
      for (const x of own) {
        if (closed.has(x.id)) continue;
        const rules = [x.id, x.currencyField].flatMap((id) => (id && rule(id)) || []);
        columns.set(`data.${x.id}`, rules.length ? ruledColumn(db, user, x, own, rules) : jsonColumn(db, user, 'r', x, own, 'data.'));
      }
      const base = startBaseId(p.def);
      const s = base ? await openBase(db, user, base, 'view').catch(() => null) : null;
      if (s) {
        // Заявку человек может видеть, а строку нет: тогда её полей в отчёте не будет.
        from = f(db`${from} left join rows rw on rw.id = r.row_id and rw.base_id = ${s.base.id} and rw.deleted_at is null and ${scopeSql(db, user.access, s.grant.view, 'rw')}`);
        for (const x of s.fields.filter(useful)) {
          const c = jsonColumn(db, user, 'rw', x, s.fields, 'row.');
          columns.set(c.field.id, { ...c, field: { ...c.field, name: own.some((o) => o.name === x.name) ? tr('{name}, из строки', { name: x.name }) : x.name } });
        }
      }
    }
    const steps = p ? allSteps(p.def.steps).filter((s) => s.kind === 'task' || s.kind === 'approval' || s.kind === 'calculator') : [];
    const stages = p && steps.length > 0 ? [{ field: 'step', name: tr('Шаги процесса'), list: [...steps.map((s) => ({ id: s.id, label: stepName(s) })), { id: '@done', label: tr('Закончена') }] }] : [];
    return {
      info: info({ source: 'requests', of: p?.id ?? null, name: p ? tr('Заявки: {name}', { name: p.name }) : tr('Заявки всех процессов'), group: tr('Процессы'), icon: 'workflow' }, columns, 'created', stages),
      columns, from, where: f(db`${sees} ${p ? db`and r.process_id = ${p.id}` : db``}`), id: f(db`r.id`), order: f(db`r.created_at desc, r.id`), mayExport: true,
      ...(await apartSql(db, user, f(db`r.starter_id = ${user.id}`), p?.id)),
      present: (d, ids) => requestTitles(d, ids, 'request'),
      funnel(_field, list) {
        const done = db`case when r.status = 'done' then array_position(${list}::text[], '@done') end`;
        return {
          reach: f(db`greatest(${done}, (select max(array_position(${list}::text[], t.step_id)) from tasks t where t.request_id = r.id))`),
          now: f(db`coalesce(${done}, (select min(array_position(${list}::text[], t.step_id)) from tasks t where t.request_id = r.id and t.status = 'open' and r.status in ('active', 'error')))`),
        };
      },
    };
  },
});

registerSource({
  id: 'tasks',
  list: async () => [{ source: 'tasks', of: null, name: tr('Задачи и решения'), group: tr('Процессы'), icon: 'list-checks' }],
  async open(db, user) {
    const columns = columnsOf(db, user, [
      { field: { id: 'created', name: tr('Появилась'), type: 'datetime' }, sql: f(db`t.created_at`) },
      { field: { id: 'done', name: tr('Сделана'), type: 'datetime' }, sql: f(db`t.done_at`) },
      { field: { id: 'due', name: tr('Срок'), type: 'datetime' }, sql: f(db`t.due_at`) },
      { field: { id: 'doer', name: tr('Исполнитель'), type: 'user' }, sql: f(db`coalesce(t.done_by, t.assignee_id)`) },
      { field: { id: 'team', name: tr('Команда заявки'), type: 'team' }, sql: f(db`r.team_id`) },
      { field: { id: 'type', name: tr('Что это'), type: 'list', options: [option('task', tr('Задача'), 'blue'), option('approval', tr('Решение'), 'violet')] }, sql: f(db`t.kind`) },
      { field: { id: 'status', name: tr('Состояние'), type: 'list', options: [option('open', tr('Ждёт'), 'blue'), option('done', tr('Сделана'), 'green'), option('rejected', tr('Отказано'), 'red'), option('cancelled', tr('Снята'), 'slate')] }, sql: f(db`t.status`) },
      { field: text('process', tr('Процесс'), { pick: 'process' }), sql: f(db`r.process_id`) },
      { field: text('kind', tr('Вид процесса'), { pick: 'kind' }), sql: f(db`p.kind_id`) },
      { field: text('step', tr('Шаг')), sql: f(db`(r.process_id::text || ':' || t.step_id)`) },
      { field: { id: 'hours', name: tr('Сколько заняла'), type: 'number', unit: 'hours' }, sql: f(db`(extract(epoch from t.done_at - t.created_at) / 3600)::numeric`) },
      { field: { id: 'late', name: tr('Просрочена'), type: 'bool' }, sql: f(db`coalesce(t.status <> 'cancelled' and t.due_at < coalesce(t.done_at, now()), false)`) },
      { field: { id: 'again', name: tr('Вернули на доработку'), type: 'bool' }, sql: f(db`(t.returned_with is not null)`) },
    ]);
    return {
      info: info({ source: 'tasks', of: null, name: tr('Задачи и решения'), group: tr('Процессы'), icon: 'list-checks' }, columns, 'created'),
      columns, from: f(db`tasks t join requests r on r.id = t.request_id join processes p on p.id = r.process_id`), where: (await seesSql(db, user)).where, id: f(db`t.id`), order: f(db`t.created_at desc, t.id`), mayExport: true,
      ...(await apartSql(db, user, f(db`coalesce(t.done_by, t.assignee_id) = ${user.id}`))),
      present: (d, ids) => requestTitles(d, ids, 'task'),
      labels: async (d, field, keys) => (field === 'step' ? stepLabels(d, keys) : {}),
    };
  },
});
/** Ключ шага: «процесс:шаг». Название берётся из работающей версии, а у исчезнувшего шага из последней, где он был. */
async function stepLabels(db: Db, keys: string[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const byProcess = Map.groupBy(keys, (k) => k.split(':')[0]);
  const list = await db`select v.process_id, v.def, p.name from process_versions v join processes p on p.id = v.process_id where v.process_id = any(${[...byProcess.keys()]}::uuid[]) order by v.version = p.published desc, v.version desc`;
  for (const v of list) {
    for (const s of allSteps(v.def.steps)) {
      const key = `${v.process_id}:${s.id}`;
      if (keys.includes(key)) out[key] ??= `${stepName(s)}${byProcess.size > 1 ? ` · ${v.name}` : ''}`;
    }
  }
  return out;
}

registerSource({
  id: 'issued',
  list: async () => [{ source: 'issued', of: null, name: tr('Выдача строк'), group: tr('Процессы'), icon: 'package-open' }],
  async open(db, user) {
    const columns = columnsOf(db, user, [
      { field: { id: 'issued', name: tr('Выдана'), type: 'datetime' }, sql: f(db`i.issued_at`) },
      { field: { id: 'closed', name: tr('Обработана или возвращена'), type: 'datetime' }, sql: f(db`i.closed_at`) },
      { field: { id: 'user', name: tr('Кому выдана'), type: 'user' }, sql: f(db`i.user_id`) },
      { field: { id: 'team', name: tr('Команда'), type: 'team' }, sql: f(db`i.team_id`) },
      { field: text('base', tr('База'), { pick: 'base' }), sql: f(db`i.base_id`) },
      { field: text('process', tr('Процесс'), { pick: 'process' }), sql: f(db`i.process_id`) },
      { field: { id: 'status', name: tr('Состояние'), type: 'list', options: [option('active', tr('В работе'), 'blue'), option('done', tr('Обработана'), 'green'), option('returned', tr('Возвращена'), 'gold')] }, sql: f(db`i.status`) },
      { field: { id: 'hours', name: tr('Сколько была в работе'), type: 'number', unit: 'hours' }, sql: f(db`(extract(epoch from i.closed_at - i.issued_at) / 3600)::numeric`) },
    ]);
    return {
      info: info({ source: 'issued', of: null, name: tr('Выдача строк'), group: tr('Процессы'), icon: 'package-open' }, columns, 'issued'),
      columns, from: f(db`issued_rows i join requests r on r.id = i.request_id`), where: (await seesSql(db, user)).where, id: f(db`i.id`), order: f(db`i.issued_at desc, i.id`), mayExport: true,
      ...(await apartSql(db, user, f(db`i.user_id = ${user.id}`))),
      // Строка видна по номеру: её содержимое открывает только право на базу.
      present: async (d, ids) => new Map((await d`select i.id, i.request_id, i.base_id, x.no, b.name, r.no as request_no from issued_rows i join rows x on x.id = i.row_id join bases b on b.id = i.base_id join requests r on r.id = i.request_id where i.id = any(${ids}::bigint[])`)
        .map((r) => [String(r.id), { title: tr('{base}, строка № {no}. Заявка № {request}', { base: baseGrant(user.access, r.base_id).view === 'none' ? tr('Закрытая база') : r.name, no: String(r.no), request: String(r.request_no) }), link: `/requests/${r.request_id}` }])),
    };
  },
});

// ——— Деньги ———

registerSource({
  id: 'operations',
  list: async (_db, user) => (MONEY.some((c) => can(user.access, c)) ? [{ source: 'operations', of: null, name: tr('Операции'), group: tr('Финансы'), icon: 'wallet' }] : []),
  async open(db, user) {
    if (!MONEY.some((c) => can(user.access, c))) throw forbidden(tr('Операции видят те, кому открыты финансы'));
    const signed = (v: Fragment) => f(db`(case o.kind when 'income' then ${v} when 'expense' then -${v} end)`);
    const columns = columnsOf(db, user, [
      { field: { id: 'date', name: tr('Дата'), type: 'date' }, sql: f(db`o.date`) },
      { field: { id: 'type', name: tr('Вид'), type: 'list', options: [option('income', tr('Доход'), 'green'), option('expense', tr('Расход'), 'orange'), option('transfer', tr('Перевод'), 'slate')] }, sql: f(db`o.kind`) },
      { field: { id: 'amount', name: tr('Сумма'), type: 'money', currencyField: 'currency' }, sql: f(db`o.amount`), main: f(db`o.main_amount`) },
      { field: { id: 'flow', name: tr('Доходы минус расходы'), type: 'money', currencyField: 'currency' }, sql: signed(f(db`o.amount`)), main: signed(f(db`o.main_amount`)) },
      { field: { id: 'currency', name: tr('Валюта'), type: 'currency' }, sql: f(db`a.currency`) },
      { field: text('category', tr('Статья'), { pick: 'category' }), sql: f(db`o.category_id`) },
      { field: text('account', tr('Счёт'), { pick: 'account' }), sql: f(db`o.account_id`) },
      { field: text('company', tr('Наша компания'), { pick: 'company' }), sql: f(db`a.company_id`) },
      { field: { id: 'team', name: tr('Команда'), type: 'team' }, sql: f(db`o.team_id`) },
      { field: text('project', tr('Проект'), { pick: 'project' }), sql: f(db`o.project_id`) },
      { field: { id: 'author', name: tr('Кто внёс'), type: 'user' }, sql: f(db`o.created_by`) },
    ]);
    return {
      info: info({ source: 'operations', of: null, name: tr('Операции'), group: tr('Финансы'), icon: 'wallet' }, columns, 'date'),
      columns, from: f(db`operations o join accounts a on a.id = o.account_id`), where: f(db`o.cancelled_at is null and ${companySql(db, user.access, MONEY, f(db`a.company_id`))}`), id: f(db`o.id`), order: f(db`o.date desc, o.no desc`), mayExport: true,
      present: async (d, ids) => new Map((await d`select o.id, o.no, o.comment, c.name from operations o left join categories c on c.id = o.category_id where o.id = any(${ids}::uuid[])`)
        .map((o) => [o.id, { title: tr('№ {no}. {comment}', { no: o.no, comment: o.comment || o.name || tr('Без комментария') }), link: `/finance/operations?text=${o.no}` }])),
    };
  },
});

const PAY: Cap[] = ['payroll_prepare', 'payroll_approve', 'personal'];
registerSource({
  id: 'accruals',
  list: async () => [{ source: 'accruals', of: null, name: tr('Начисления'), group: tr('Финансы'), icon: 'coins' }],
  async open(db, user) {
    const columns = columnsOf(db, user, [
      { field: { id: 'date', name: tr('Дата'), type: 'date' }, sql: f(db`c.date`) },
      { field: { id: 'user', name: tr('Кому'), type: 'user' }, sql: f(db`c.user_id`) },
      { field: { id: 'team', name: tr('Команда'), type: 'team' }, sql: f(db`u.team_id`) },
      { field: { id: 'type', name: tr('За что'), type: 'list', options: [option('base', tr('Доплата к ставке'), 'slate'), option('task', tr('За задачи'), 'blue'), option('percent', tr('Комиссии'), 'violet'), option('bonus', tr('Премии'), 'green'), option('penalty', tr('Штрафы'), 'red')] }, sql: f(db`c.kind`) },
      { field: { id: 'amount', name: tr('Сумма'), type: 'money', currencyField: 'currency' }, sql: f(db`c.amount`) },
      { field: { id: 'currency', name: tr('Валюта'), type: 'currency' }, sql: f(db`coalesce(c.currency, ${mainCurrency()})`) },
      { field: text('process', tr('Процесс'), { pick: 'process' }), sql: f(db`r.process_id`) },
    ]);
    // Свои видит каждый, начисления команды её руководитель, если это даёт роль, а все только тот, кто работает с зарплатой.
    const only = companiesOf(user.access, PAY);
    const payer = db`coalesce((select k.company_id from pay_companies k where k.user_id = c.user_id and k.from_month <= c.date order by k.from_month desc limit 1), (select id from companies where main))`;
    const all = !seesPay(user) ? db`false` : only ? db`${payer} = any(${only}::uuid[])` : db`true`;
    return {
      info: info({ source: 'accruals', of: null, name: tr('Начисления'), group: tr('Финансы'), icon: 'coins' }, columns, 'date'),
      columns, from: f(db`accruals c join users u on u.id = c.user_id left join requests r on r.id = c.request_id`),
      where: f(db`(${all} or c.user_id = ${user.id} or (c.kind <> 'base' and u.team_id = any(${ledFor(user.access, 'accruals')}::uuid[])) or (c.kind = 'base' and u.team_id = any(${ledFor(user.access, 'pay')}::uuid[])))`), id: f(db`c.id`), order: f(db`c.date desc, c.id`), mayExport: true,
      present: async (d, ids) => new Map((await d`select c.id, ${accrualNote(d, f(d`(${all} or c.user_id = ${user.id} or u.team_id = any(${ledFor(user.access, 'rates')}::uuid[]))`))} as comment, c.date, u.name, r.no from accruals c join users u on u.id = c.user_id left join requests r on r.id = c.request_id where c.id = any(${ids}::uuid[])`)
        .map((c) => [c.id, { title: `${c.name}. ${c.comment || (c.no ? tr('Заявка № {no}', { no: String(c.no) }) : tr('Без комментария'))}`, link: null }])),
    };
  },
});

// ——— Общее ———

/** Условие отчёта. Скрытое поле неотличимо от удалённого: без условия числа были бы другими, поэтому отчёт не считается вовсе. */
export function filterSql(db: Db, s: OpenSource, filter: Filter | null | undefined): Fragment {
  if (!filter?.items.length) return f(db`true`);
  const joiner = filter.match === 'all' ? db` and ` : db` or `;
  const parts = filter.items.map((x) => {
    if ('items' in x) return filterSql(db, s, x);
    const c = s.columns.get(x.field);
    if (!c) throw closed();
    return c.test(x, coinBeside(filter, x, c.field));
  });
  return f(db`(${parts.map((p, i) => (i ? db`${joiner}${p}` : p))})`);
}
export const closed = () => forbidden(tr('Одного из полей отчёта больше нет, либо оно вам недоступно'));
export const fieldsInFilter = (filter: Filter | null | undefined): string[] => filter?.items.flatMap((x) => ('items' in x ? fieldsInFilter(x) : [x.field])) ?? [];

