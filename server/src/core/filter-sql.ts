import { coinBeside, isDyn, isEmpty, isGroup, isSecretRef, kindOf, parseValue, soonDays, soonRange, SYSTEM_FIELDS, type Condition, type FieldDef, type Filter, type Json } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { currencyList, currencyOf, digitsOf, toMajor } from '@crm/shared/money';
import { instant, isoDay } from '@crm/shared/zone';
import type { Db, Fragment } from '../db.ts';
import { bad } from './errors.ts';
import { companyZone } from './lang.ts';
import { rateNow } from './rates.ts';
import { secretPrint } from './security.ts';

const COLUMNS: Record<string, string> = {
  '@no': 'no', '@created': 'created_at', '@updated': 'updated_at', '@owner': 'owner_id', '@team': 'team_id', '@author': 'created_by',
};
/** Список фрагментов подряд. Пустой массив драйвер принял бы за параметр. */
const all = (db: Db, parts: unknown[]) => (parts.length ? parts : db``) as Fragment;
const nextDay = (d: string) => isoDay(Date.parse(`${d}T00:00:00Z`) + 86_400_000);
const like = (s: string) => `%${s.replace(/[\\%_]/g, '\\$&')}%`;

function find(fields: FieldDef[], id: string): FieldDef {
  const f = SYSTEM_FIELDS.find((x) => x.id === id) ?? fields.find((x) => x.id === id);
  if (!f) throw bad('В условии указано поле, которого уже нет');
  return f;
}

/** Значение поля строки как SQL-выражение нужного типа. */
export function valueSql(db: Db, t: Fragment, f: FieldDef): Fragment {
  const col = COLUMNS[f.id];
  if (col) return db`${t}.${db(col)}` as Fragment;
  const kind = kindOf(f);
  if (kind === 'number' || kind === 'money') {
    return db`(case when jsonb_typeof(${t}.data -> ${f.id}) = 'number' then (${t}.data ->> ${f.id})::numeric end)` as Fragment;
  }
  return db`(${t}.data ->> ${f.id})` as Fragment;
}

/** Сумма строки в валюте порога, в основных единицах. Валюту выбирают в каждой строке: сравнивать нужно деньги, а не их запись. Нет курса: пусто, строка не подходит. */
export function inCurrency(db: Db, v: Fragment, own: Fragment, code: string | null): Fragment {
  // Имя таблицы редкое: own приходит из чужого запроса, и там c это уже что-то своё.
  const digits = db`coalesce((select coin_of.digits from currencies coin_of where coin_of.code = ${own}), ${digitsOf(code)})`;
  if (!code) return db`${v} / power(10::numeric, ${digits})` as unknown as Fragment;
  const rates = Object.fromEntries(currencyList().flatMap((c) => { const rate = rateNow(c.code, code); return rate ? [[c.code, rate]] : []; }));
  return db`round(${v} / power(10::numeric, ${digits}) * (${db.json({ ...rates, [code]: 1 })}::jsonb ->> ${own})::numeric, ${digitsOf(code)})` as unknown as Fragment;
}

function one(db: Db, t: Fragment, fields: FieldDef[], c: Condition, resolve: (ref: string) => Json | undefined, filter: Filter): Fragment {
  const f = find(fields, c.field);
  const kind = kindOf(f);
  const column = COLUMNS[f.id];
  const v = valueSql(db, t, f);
  const q = (x: unknown) => x as Fragment;
  const filled = column ? q(db`${v} is not null`) : q(db`${t}.data ? ${f.id}`);
  if (c.op === 'empty') return q(db`not (${filled})`);
  if (c.op === 'filled') return filled;

  let expected = isDyn(c.value) ? resolve(c.value.ref) : (c.value as Json | undefined);
  // «Сегодня» для времени это полночь по часам компании.
  if (kind === 'datetime' && isDyn(c.value) && /^\d{4}-\d\d-\d\d$/.test(String(expected))) expected = instant(String(expected), '00:00', companyZone()).toISOString();
  if (kind === 'bool' && c.op === 'eq' && expected === false) return q(db`coalesce(${t}.data -> ${f.id}, 'false') = 'false'`);
  // «Не равно» включает и пустые поля, как в holds().
  if (c.op === 'ne') return isEmpty(expected) ? filled : q(db`not coalesce(${one(db, t, fields, { ...c, op: 'eq', value: expected as Json }, resolve, filter)}, false)`);
  // Сравнение с пустым значением не подходит ничему: так пустая ссылка не откроет всю базу.
  if (isEmpty(expected)) return q(db`false`);
  const e = expected as Json;
  // Секрет сравнивается по отпечатку: расшифровывать строки не нужно, а искать по части нельзя.
  if (kind === 'secret') {
    if (c.op !== 'eq' && c.op !== 'in') throw bad(tr('Секрет «{name}» можно сравнить только целиком', { name: f.name }));
    const print = (x: Json) => (isSecretRef(x) ? db`(select s.print from sealed_values s where s.id = ${x.secret})` : db`${secretPrint(String(x).trim())}`);
    const list = (Array.isArray(e) ? e : [e]).map(print);
    return q(db`${t}.id in (select v.row_id from sealed_values v where v.field_id = ${f.id} and v.dropped_at is null and v.print in (${list.map((x, i) => (i ? db`, ${x}` : x))}))`);
  }
  const contains = (value: Json) => q(db`${t}.data @> ${db.json({ [f.id]: value } as never)}`);

  // Эти значения хранятся списком: подходит любое общее, как в holds().
  if (kind === 'multi' || kind === 'link' || kind === 'file') {
    const list = Array.isArray(e) ? e : [e];
    return q(db`(${list.map((x, i) => (i ? db`or ${contains([x])}` : contains([x])))})`);
  }
  if (c.op === 'in') {
    const list = (Array.isArray(e) ? e : [e]).map(String);
    return column ? q(db`${v}::text = any(${list})`) : q(db`(${t}.data ->> ${f.id}) = any(${list})`);
  }
  if (c.op === 'has') return q(db`${v}::text ilike ${like(String(e))}`);
  if (c.op === 'soon') {
    const days = soonDays(e);
    if (days === null || (kind !== 'date' && kind !== 'datetime')) throw bad(tr('Поле «{name}»: ближайшие дни пишут целым числом, а само поле должно быть датой', { name: f.name }));
    const { from, to } = soonRange(days, companyZone());
    if (kind === 'date') return q(db`(${v} collate "C" >= ${from} and ${v} collate "C" <= ${to})`);
    const [start, end] = [instant(from, '00:00', companyZone()), instant(nextDay(to), '00:00', companyZone())];
    return column ? q(db`(${v} >= ${start} and ${v} < ${end})`) : q(db`(${v} collate "C" >= ${start.toISOString()} and ${v} collate "C" < ${end.toISOString()})`);
  }

  const cmp = { eq: db`=`, gt: db`>`, gte: db`>=`, lt: db`<`, lte: db`<=` }[c.op as 'eq'];
  if (kind === 'number' || kind === 'money') {
    const n = Number(e);
    if (!Number.isFinite(n)) throw bad(tr('Поле «{name}» сравнивается с числом', { name: f.name }));
    if (kind === 'money' && f.currencyField) {
      const code = currencyOf({ currency: f.currency });
      const own = q(db`coalesce(nullif(${t}.data ->> ${f.currencyField}, ''), ${code})`);
      return q(db`${inCurrency(db, v, own, coinBeside(filter, c, f) ? null : code)} ${cmp} ${toMajor(n, f.currency)}::numeric`);
    }
    return column ? q(db`${v} ${cmp} ${n}`) : q(db`${v} ${cmp} ${n}::numeric`);
  }
  if (kind === 'date' || kind === 'datetime') {
    return column ? q(db`${v} ${cmp} ${new Date(String(e))}`) : q(db`${v} collate "C" ${cmp} ${String(e)}`);
  }
  if (kind === 'list' || kind === 'user' || kind === 'team' || kind === 'bool') {
    return column ? q(db`${v}::text = ${String(e)}`) : contains(e);
  }
  return c.op === 'eq' ? q(db`lower(btrim(${v})) = lower(btrim(${String(e)}))`) : q(db`lower(${v}) ${cmp} lower(${String(e)})`);
}

/** Фильтр как условие SQL для таблицы rows. Значения уходят параметрами. */
export function whereSql(db: Db, fields: FieldDef[], filter: Filter | null | undefined, resolve: (ref: string) => Json | undefined = () => undefined, alias = 'r'): Fragment {
  if (!filter?.items.length) return db`true` as unknown as Fragment;
  const t = db(alias) as unknown as Fragment;
  const joiner = filter.match === 'all' ? db` and ` : db` or `;
  const parts = filter.items.map((x) => (isGroup(x) ? whereSql(db, fields, x, resolve, alias) : one(db, t, fields, x, resolve, filter)));
  return db`(${parts.map((p, i) => (i ? db`${joiner}${p}` : p))})` as unknown as Fragment;
}

export interface Sort {
  field: string;
  desc?: boolean;
}
/** Порядок строк. В конце всегда id, чтобы постраничная выдача не дублировала строки. */
export function orderSql(db: Db, fields: FieldDef[], sort: Sort[], alias = 'r'): Fragment {
  const t = db(alias) as unknown as Fragment;
  const parts = sort.map((s) => db`${valueSql(db, t, find(fields, s.field))} ${s.desc ? db`desc nulls last` : db`asc nulls last`}, `);
  return db`${all(db, parts)} ${t}.created_at desc, ${t}.id` as unknown as Fragment;
}

/** Порядок списка для выбора, если условие говорит о дате: «занятие впереди» начинается с ближайшего, «уже прошло» с последнего. null: даты в условии нет. */
export function nearSql(db: Db, fields: FieldDef[], filter: Filter | null | undefined, alias = 'r'): Fragment | null {
  const c = filter?.match === 'any' ? undefined : filter?.items.find((x): x is Condition => !isGroup(x) && ['gt', 'gte', 'lt', 'lte', 'soon'].includes(x.op) && ['date', 'datetime'].includes(kindOf(fields.find((f) => f.id === x.field) ?? { type: 'text' })));
  return c ? db`${valueSql(db, db(alias) as unknown as Fragment, find(fields, c.field))} ${c.op === 'lt' || c.op === 'lte' ? db`desc nulls last` : db`asc nulls last`}, ` as unknown as Fragment : null;
}

/** Поиск по всем видимым текстовым полям и номеру. whole: поля, которые совпадают только целиком, потому что часть их значения сотруднику не видна. */
export function searchSql(db: Db, fields: FieldDef[], text: string, alias = 'r', whole: FieldDef[] = []): Fragment {
  const words = text.trim().split(/\s+/).filter(Boolean).slice(0, 5);
  if (!words.length) return db`true` as unknown as Fragment;
  const t = db(alias) as unknown as Fragment;
  const ids = fields.filter((f) => ['text', 'long', 'phone', 'email', 'url', 'number'].includes(f.type === 'lookup' || (f.type === 'formula' && kindOf(f) === 'text') ? kindOf(f) : f.type)).map((f) => f.id);
  const word = (w: string) => {
    const options = fields.flatMap((f) => (f.options ?? []).filter((o) => o.label.toLowerCase().includes(w.toLowerCase())).map((o) => db`or ${t}.data @> ${db.json({ [f.id]: kindOf(f) === 'multi' ? [o.id] : o.id } as never)}`));
    return db`(${ids.length ? db`x.t like lower(${like(w)} collate pg_c_utf8)` : db`false`} ${/^\d{1,15}$/.test(w) ? db`or ${t}.no = ${Number(w)}` : db``} ${all(db, options)})`;
  };
  const exact = whole.flatMap((f) => {
    const v = parseValue({ ...f, mask: undefined }, text);
    return v.ok && !isEmpty(v.value) ? [db` or ${t}.data @> ${db.json({ [f.id]: v.value } as never)}`] : [];
  });
  // Текст строки собирается один раз на все слова. offset 0 не даёт базе собирать его заново для каждого..
  const joined = ids.length ? db`lower(concat_ws(chr(10), ${ids.map((id, i) => (i ? db`, ${t}.data ->> ${id}` : db`${t}.data ->> ${id}`))}) collate pg_c_utf8)` : db`''`;
  return db`((select ${words.map((w, i) => (i ? db` and ${word(w)}` : word(w)))} from (select ${joined} as t offset 0) x)${all(db, exact)})` as unknown as Fragment;
}
