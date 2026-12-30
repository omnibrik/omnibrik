// Сводные поля и поля из связанной строки: откуда взять значение и кого пересчитать, когда изменилась строка, из которой оно посчитано.
// Значение хранится в самой строке, как у формулы. Поэтому фильтры, порядок, отчёты, выгрузка и процессы ничего особенного о нём не знают,
// а таблица на сто тысяч строк открывается так же быстро. Пересчёт идёт событием 'rollup' сразу после записи, обработчик в rows.ts.
import { coverValue, filterFields, isEmpty, isGathered, isMasked, kindOf, SYSTEM_FIELDS, type FieldDef, type Json, type RowData } from '@crm/shared/fields';
import { convertMinor, currencyOf, mainCurrency } from '@crm/shared/money';
import type { Db, Fragment } from '../db.ts';
import { loadFields, toField } from './base-fields.ts';
import { emit } from './events.ts';
import { valueSql, whereSql } from './filter-sql.ts';
import { rateNow } from './rates.ts';

/** Строка, для которой считают. id null: её ещё нет в базе, на неё никто не ссылается. */
export interface Target {
  id: string | null;
  data: RowData;
}
/** Поле вместе с полями базы, из строк которой оно считается. */
interface Place {
  f: FieldDef;
  via: string;
  baseId: string;
  fields: FieldDef[];
  of?: FieldDef;
}
/** Посчитано заранее для всей базы: поле → строка → значение. */
export type Whole = Map<string, Map<string, Json>>;

const linked = (data: RowData, via: string): string[] => (Array.isArray(data[via]) ? [...new Set((data[via] as Json[]).map(String))] : []);
const sourceField = (fields: FieldDef[], id: string | undefined) => (id ? (SYSTEM_FIELDS.find((x) => x.id === id) ?? fields.find((x) => x.id === id)) : undefined);
/** Строк нет: складывать нечего, и это ноль. А у среднего или последнего значения тогда просто нет. */
const nothing = (f: FieldDef): Json => (f.op === 'count' || f.op === 'sum' ? 0 : null);

async function placesOf(db: Db, list: FieldDef[]): Promise<Place[]> {
  const known = new Map<string, FieldDef[]>();
  const out: Place[] = [];
  for (const f of list) {
    if (!f.via || !f.from) continue;
    if (!known.has(f.from)) known.set(f.from, await loadFields(db, f.from));
    const fields = known.get(f.from)!;
    out.push({ f, via: f.via, baseId: f.from, fields, of: sourceField(fields, f.of) });
  }
  return out;
}

/** rows: пары «ключ, строка r», из которых складывается ответ. Возвращает значение по каждому ключу, у которого нашлись строки. */
async function measure(db: Db, p: Place, pairs: { from: Fragment; key: Fragment }): Promise<Map<string, Json>> {
  const { f, of, fields } = p;
  const out = new Map<string, Json>();
  const from = db`${pairs.from} where r.base_id = ${p.baseId} and r.deleted_at is null and ${whereSql(db, fields, f.where)}`;
  const key = db`${pairs.key}::text`;
  if (f.op === 'count') {
    for (const x of await db<{ k: string; n: number }[]>`select ${key} as k, count(*) as n from ${from} group by 1`) out.set(x.k, x.n);
    return out;
  }
  if (!of) return out;
  const t = db('r') as unknown as Fragment;
  const [v, kind, system] = [valueSql(db, t, of), kindOf(of), of.id.startsWith('@')];
  const money = kind === 'money';
  const to = money ? currencyOf(f) : null;
  const code = money ? db`coalesce(${of.currencyField ? db`nullif(r.data ->> ${of.currencyField}, '')` : db`null`}, ${of.currency ?? mainCurrency()})` : db`null::text`;
  /** null: у этой пары валют нет курса, и складывать их нельзя. */
  const exchange = (amount: number, own: string | null): number | null => {
    if (!money || own === to) return amount;
    const rate = own && to && rateNow(own, to);
    return rate ? convertMinor(amount, own!, to!, rate) : null;
  };

  if (f.op === 'last') {
    const by = valueSql(db, t, sourceField(fields, f.by) ?? SYSTEM_FIELDS.find((x) => x.id === '@created')!);
    const list = await db<{ k: string; v: Json; code: string | null }[]>`select distinct on (1) ${key} as k, ${system ? db`to_jsonb(${v})` : db`r.data -> ${of.id}`} as v, ${code} as code
      from ${from} and ${v} is not null order by 1, ${by} desc nulls last, r.created_at desc, r.id desc`;
    for (const x of list) {
      const value = money && typeof x.v === 'number' ? exchange(x.v, x.code) : system && kind === 'datetime' ? new Date(String(x.v)).toISOString() : (coverValue(of, x.v) ?? null);
      if (value !== null) out.set(x.k, value);
    }
    return out;
  }
  if (kind === 'date' || kind === 'datetime') {
    const best = system ? db`${f.op === 'min' ? db`min` : db`max`}(${v})` : db`${f.op === 'min' ? db`min` : db`max`}(${v} collate "C")`;
    for (const x of await db<{ k: string; v: string | Date | null }[]>`select ${key} as k, ${best} as v from ${from} group by 1`) if (x.v) out.set(x.k, x.v instanceof Date ? x.v.toISOString() : x.v);
    return out;
  }
  const list = await db<{ k: string; code: string | null; n: number; sum: number; min: number; max: number }[]>`select ${key} as k, ${code} as code, count(${v}) as n, sum(${v}) as sum, min(${v}) as min, max(${v}) as max
    from ${from} and ${v} is not null group by 1, 2`;
  for (const [k, groups] of Map.groupBy(list, (x) => x.k)) {
    const parts = groups.map((g) => exchange(f.op === 'min' ? g.min : f.op === 'max' ? g.max : g.sum, g.code));
    if (parts.some((x) => x === null)) {
      out.set(k, null);
      continue;
    }
    const numbers = parts as number[];
    const sum = numbers.reduce((a, b) => a + b, 0);
    const value = f.op === 'min' ? Math.min(...numbers) : f.op === 'max' ? Math.max(...numbers) : f.op === 'avg' ? sum / groups.reduce((n, g) => n + g.n, 0) : sum;
    out.set(k, money ? Math.round(value) : Number(value.toPrecision(15)));
  }
  return out;
}

const back = (db: Db, p: Place, ids: string[]) => ({
  from: db`unnest(${ids}::uuid[]) x(id) join rows r on r.data @> jsonb_build_object(${p.via}::text, jsonb_build_array(x.id::text))` as unknown as Fragment, key: db`x.id` as unknown as Fragment,
});
const ahead = (db: Db, pairs: [string, string][]) => ({
  from: db`unnest(${pairs.map((x) => x[0])}::text[], ${pairs.map((x) => x[1])}::uuid[]) x(k, id) join rows r on r.id = x.id` as unknown as Fragment, key: db`x.k` as unknown as Fragment,
});

/** Поля, которые считаются по строкам, ссылающимся на эту: для всей базы их дешевле собрать одним проходом. */
export async function gatherWhole(db: Db, fields: FieldDef[], only?: Set<string>): Promise<Whole> {
  const out: Whole = new Map();
  for (const p of await placesOf(db, fields.filter((f) => isGathered(f) && f.back && (!only || only.has(f.id))))) {
    out.set(p.f.id, await measure(db, p, {
      from: db`rows r cross join lateral (select distinct l.id from jsonb_array_elements_text(case when jsonb_typeof(r.data -> ${p.via}) = 'array' then r.data -> ${p.via} else '[]' end) l(id)) x` as unknown as Fragment,
      key: db`x.id` as unknown as Fragment,
    }));
  }
  return out;
}

/** Значения сводных полей для каждой строки. null: значения нет. only: считать только эти поля. */
export async function gather(db: Db, fields: FieldDef[], rows: Target[], only?: Set<string>, whole?: Whole): Promise<RowData[]> {
  const out: RowData[] = rows.map(() => ({}));
  const list = fields.filter((f) => isGathered(f) && (!only || only.has(f.id)));
  if (!list.length || !rows.length) return out;
  // Без связей и без ссылок считать нечего: новая строка и пустое поле не стоят ни одного запроса.
  const busy = list.filter((f) => (f.back ? whole?.has(f.id) || rows.some((r) => r.id) : rows.some((r) => linked(r.data, f.via ?? '').length)));
  for (const f of list) for (const x of out) x[f.id] = nothing(f);
  /** Связанные строки: их значения берут сразу несколько полей. */
  const seen = new Map<string, any>();
  for (const p of await placesOf(db, busy)) {
    const { f } = p;
    if (f.type === 'lookup') {
      const ids = [...new Set(rows.flatMap((r) => linked(r.data, p.via)))].filter((id) => !seen.has(id));
      for (const id of ids) seen.set(id, null);
      if (ids.length) for (const r of await db`select * from rows where id = any(${ids}::uuid[]) and deleted_at is null`) seen.set(r.id, r);
      rows.forEach((r, i) => {
        const row = linked(r.data, p.via).map((id) => seen.get(id)).find((x) => x?.base_id === p.baseId);
        out[i][f.id] = row && p.of ? valueOf(row, p.of) : null;
      });
      continue;
    }
    const ready = f.back ? whole?.get(f.id) : undefined;
    const pairs = f.back ? [] : rows.flatMap((r, i) => linked(r.data, p.via).map((id): [string, string] => [String(i), id]));
    const ids = f.back && !ready ? rows.flatMap((r) => r.id ?? []) : [];
    const found = ready ?? (ids.length ? await measure(db, p, back(db, p, ids)) : pairs.length ? await measure(db, p, ahead(db, pairs)) : new Map<string, Json>());
    rows.forEach((r, i) => {
      const key = f.back ? r.id : String(i);
      out[i][f.id] = key !== null && found.has(key) ? found.get(key)! : nothing(f);
    });
  }
  return out;
}
function valueOf(row: any, of: FieldDef): Json {
  switch (of.id) {
    case '@no': return Number(row.no);
    case '@created': return row.created_at.toISOString();
    case '@updated': return row.updated_at.toISOString();
    case '@owner': return row.owner_id;
    case '@team': return row.team_id;
    case '@author': return row.created_by;
    // Скрытая часть остаётся за точками: из чужой базы её открывать негде и некому.
    default: return (isMasked(of) ? coverValue(of, row.data[of.id]) : row.data[of.id]) ?? null;
  }
}

/** Значения накладываются на строку. Пустое не хранится. */
export function putGathered(data: RowData, values: RowData): RowData {
  const out = { ...data, ...values };
  for (const k of Object.keys(values)) if (isEmpty(out[k])) delete out[k];
  return out;
}

// ——— Кого пересчитать ———

export interface Change {
  id: string;
  /** null: строка появилась или вернулась из корзины. */
  before: RowData | null;
  /** null: строку удалили. */
  after: RowData | null;
  /** Системные поля, которые изменились вместе с данными. */
  system?: string[];
  /** Строка только что создана: на неё ещё никто не ссылается. */
  fresh?: boolean;
}
/** Чья это правка: по ней запускаются процессы, которые ждут изменения сводного поля. */
export interface Cause {
  userId: string | null;
  requestId: string | null;
  depth: number;
  silent: boolean;
  ai?: boolean;
}
/** Событие 'rollup'. rows: строки базы, которые пора пересчитать. links: пересчитать те, что ссылаются на эти строки полем via. */
export interface RollupEvent extends Cause {
  base: string;
  fields: string[];
  rows?: string[];
  links?: { via: string; ids: string[]; after?: string };
}
export const ROLLUP_BATCH = 500;

export async function dependents(db: Db, baseId: string): Promise<(FieldDef & { baseId: string })[]> {
  const list = await db`select f.* from fields f join bases b on b.id = f.base_id and b.archived_at is null where f.archived_at is null and f.type in ('rollup', 'lookup') and f.config ->> 'from' = ${baseId}`;
  return list.map((r) => ({ ...toField(r), baseId: r.base_id }));
}

/** Вызывается вместе с записью строк базы и ставит в очередь пересчёт всего, что из них посчитано. */
export async function touched(db: Db, baseId: string, changes: Change[], cause: Cause, runAt?: Date, known?: Awaited<ReturnType<typeof dependents>>): Promise<void> {
  if (!changes.length) return;
  const list = known ?? (await dependents(db, baseId));
  if (!list.length) return;
  const same = (a: Json | undefined, b: Json | undefined) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  /** Одни и те же строки пересчитываются разом по всем полям. */
  const jobs = new Map<string, { base: string; fields: Set<string>; via?: string; ids: Set<string> }>();
  for (const f of list) {
    const watch = new Set([...(f.needs?.find((n) => n.base === baseId)?.fields ?? []), ...[f.of, f.by ?? (f.op === 'last' ? '@created' : undefined), ...filterFields(f.where)].filter((x) => x !== undefined)]);
    const ids = new Set<string>();
    for (const c of changes) {
      const moved = !c.before || !c.after || [...watch].some((x) => (x === '@updated' ? true : x.startsWith('@') ? c.system?.includes(x) : !same(c.before![x], c.after![x])));
      if (!f.back) {
        if (moved && !c.fresh) ids.add(c.id);
        continue;
      }
      const [was, now] = [linked(c.before ?? {}, f.via!), linked(c.after ?? {}, f.via!)];
      for (const id of moved ? [...was, ...now] : [...was.filter((x) => !now.includes(x)), ...now.filter((x) => !was.includes(x))]) ids.add(id);
    }
    if (!ids.size) continue;
    const key = `${f.baseId} ${f.back ? '' : f.via} ${[...ids].sort().join()}`;
    const job = jobs.get(key) ?? { base: f.baseId, fields: new Set(), ...(f.back ? {} : { via: f.via }), ids };
    job.fields.add(f.id);
    jobs.set(key, job);
  }
  for (const j of jobs.values()) {
    const ids = [...j.ids].sort();
    for (let i = 0; i < ids.length; i += ROLLUP_BATCH) {
      const part = ids.slice(i, i + ROLLUP_BATCH);
      await emit(db, 'rollup', { base: j.base, fields: [...j.fields], ...(j.via ? { links: { via: j.via, ids: part } } : { rows: part }), ...cause } satisfies RollupEvent, runAt);
    }
  }
}
/** Поля базы изменились целиком: всё, что из них посчитано в других базах, пересчитывается заново. */
export async function touchedBase(db: Db, baseId: string): Promise<void> {
  if ((await dependents(db, baseId)).length) await emit(db, 'rollup_base', { base: baseId });
}
