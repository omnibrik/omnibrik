// Объединение двух строк базы и его отмена. Вторая строка уходит в корзину нетронутой, а всё, что на неё указывало, переходит к главной.
// Каждое переехавшее записано в row_merges, поэтому пока вторая строка в корзине, объединение можно вернуть.
import { isComputed, isEmpty, isGathered, type FieldDef, type Json, type RowData } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { JOIN_TYPES } from '@crm/shared/match';
import { currencyOf } from '@crm/shared/money';
import type { Db } from '../db.ts';
import { bad, conflict, missing } from './errors.ts';
import { emit } from './events.ts';
import { ROLLUP_BATCH, touched, type Change, type RollupEvent } from './rollup.ts';
import { joinSlots, splitSlots, type MovedSlots } from './slots.ts';
import { causeOf, deleteRow, holdBase, loadFields, restoreRow, toRow, updateRow, type RowRecord, type Source } from './rows.ts';

/** Откуда взять значение поля: из главной строки, из второй или из обеих сразу. */
export type Take = 'main' | 'other' | 'both';
type Path = (string | number)[];
const PLACES = [['requests', 'data'], ['requests', 'steps'], ['tasks', 'result'], ['drafts', 'data'], ['each_rows', 'data'], ['each_rows', 'steps']] as const;
interface Place {
  table: string;
  column: string;
  id: string;
  paths: Path[];
}
interface Moved {
  /** Ссылки из строк. both: строка уже ссылалась и на главную. */
  links: { row: string; field: string; both: boolean }[];
  requests: string[];
  issued: number[];
  scopes: number[];
  timers: number[];
  talk: string[];
  follows: string[];
  dialogs: string[];
  operations: string[];
  drafts: string[];
  dates: [string, string][];
  history: number[];
  places: Place[];
  /** Занятость по записи на время. Нет значения: объединили прошлой версией. */
  slots?: MovedSlots;
}
const same = (a: Json | undefined, b: Json | undefined) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const list = (v: Json | undefined): string[] => (Array.isArray(v) ? v.map(String) : []);

/** Обе строки под замком и в одном порядке: два объединения не ждут друг друга по кругу. */
export async function lockPair(db: Db, a: string, b: string): Promise<[RowRecord, RowRecord]> {
  const [one] = await db<{ base_id: string }[]>`select base_id from rows where id = ${a}`;
  if (one) await holdBase(db, one.base_id);
  const rows = (await db`select * from rows where id = any(${[a, b]}::uuid[]) order by id for update`).map(toRow);
  const [x, y] = [rows.find((r) => r.id === a), rows.find((r) => r.id === b)];
  if (!x || !y) throw missing('Такой строки нет');
  if (x.baseId !== y.baseId) throw bad('Объединить можно только строки одной базы');
  return [x, y];
}

/**
 * Что станет со значениями главной строки. По умолчанию её значение остаётся, а пустое дополняется из второй; списки, связи и файлы складываются.
 * Сумма и её валюта всегда берутся из одной строки: иначе 1500 долларов стали бы 1500 евро.
 */
export function mergedValues(fields: FieldDef[], main: RowRecord, other: RowRecord, take: Record<string, Take>): RowData {
  const plain = fields.filter((f) => !isComputed(f));
  const way = new Map<string, Take>();
  for (const f of plain) {
    const [a, b] = [main.data[f.id], other.data[f.id]];
    way.set(f.id, take[f.id] ?? (JOIN_TYPES.includes(f.type) ? 'both' : isEmpty(a) && !isEmpty(b) ? 'other' : 'main'));
  }
  for (const coin of plain.filter((f) => f.type === 'currency')) {
    const sums = plain.filter((f) => f.type === 'money' && f.currencyField === coin.id);
    if (!sums.length || currencyOf(sums[0], main.data) === currencyOf(sums[0], other.data)) continue;
    const wishes = new Set([coin, ...sums].flatMap((f) => take[f.id] ?? []));
    if (wishes.size > 1) throw bad(tr('Сумму «{name}» и её валюту нужно взять из одной строки: валюты разные', { name: sums[0].name }), { [coin.id]: 'Выберите ту же строку, что и у суммы' });
    const from = [...wishes][0] ?? (sums.some((f) => !isEmpty(main.data[f.id])) || !sums.some((f) => !isEmpty(other.data[f.id])) ? 'main' : 'other');
    for (const f of [coin, ...sums]) way.set(f.id, from);
  }
  const patch: RowData = {};
  for (const f of plain) {
    const [a, b] = [main.data[f.id], other.data[f.id]];
    const how = way.get(f.id)!;
    if (how === 'both' && !JOIN_TYPES.includes(f.type)) throw bad(tr('У поля «{name}» может быть только одно значение', { name: f.name }), { [f.id]: 'Выберите одну из строк' });
    let v = how === 'both' ? [...new Set([...list(a), ...list(b)])] : how === 'other' ? (b ?? null) : (a ?? null);
    // Ссылка строки на саму себя смысла не имеет: так бывает, когда одна из них ссылалась на другую.
    if (f.type === 'link' && f.linkBaseId === main.baseId) v = list(v).filter((id) => id !== main.id && id !== other.id);
    if (isEmpty(v)) v = null;
    if (!same(v, a)) patch[f.id] = v;
  }
  return patch;
}

/** Поля-связи, которые ведут в эту базу. Удалённые тоже: их могут вернуть. */
const linksTo = (db: Db, baseId: string) => db<{ id: string; base_id: string }[]>`select id, base_id from fields where type = 'link' and config ->> 'linkBaseId' = ${baseId} order by base_id, id`;

/** Меняет ссылки в строках других баз. next: новый список вместо старого. */
async function relink(db: Db, baseId: string, field: string, rows: { id: string; data: RowData }[], next: (now: string[]) => string[], source: Source): Promise<void> {
  const edits = rows.map((r) => ({ id: r.id, before: r.data, after: { ...r.data, [field]: next(list(r.data[field])) } as RowData }));
  for (const e of edits) if (isEmpty(e.after[field])) delete e.after[field];
  if (!edits.length) return;
  await db`update rows r set data = v.data::jsonb, version = version + 1 from unnest(${edits.map((e) => e.id)}::uuid[], ${edits.map((e) => JSON.stringify(e.after))}::text[]) v(id, data) where r.id = v.id`;
  await db`insert into row_history (row_id, user_id, request_id, event, changes) select id, ${source.userId}, ${source.requestId ?? null}, 'change', c::jsonb
    from unnest(${edits.map((e) => e.id)}::uuid[], ${edits.map((e) => JSON.stringify({ [field]: [e.before[field] ?? null, e.after[field] ?? null] }))}::text[]) v(id, c)`;
  const cause = { ...causeOf(source), silent: true };
  await touched(db, baseId, edits as Change[], cause);
  // Поля самих этих строк, взятые по той же связи: телефон клиента в заказе теперь должен быть телефоном главной строки.
  const own = (await loadFields(db, baseId)).filter((f) => isGathered(f) && !f.back && f.via === field).map((f) => f.id);
  if (own.length) for (let i = 0; i < edits.length; i += ROLLUP_BATCH) await emit(db, 'rollup', { base: baseId, fields: own, rows: edits.slice(i, i + ROLLUP_BATCH).map((e) => e.id), ...cause } satisfies RollupEvent);
  await emit(db, 'push', { userIds: 'all', topic: `rows:${baseId}` });
}

/** Объединяет вторую строку с главной. Обе уже под замком, права и значения проверены. Возвращает главную и номер записи об объединении. */
export async function mergeRows(db: Db, main: RowRecord, other: RowRecord, take: Record<string, Take>, source: Source, extra: { ownerId?: string | null; teamId?: string | null } = {}): Promise<{ row: RowRecord; merge: string }> {
  if (main.id === other.id) throw bad('Это одна и та же строка');
  const fields = await loadFields(db, main.baseId);
  const patch = mergedValues(fields, main, other, take);
  const [clash] = await db`select 1 from issued_rows a join issued_rows b on b.scope_key = a.scope_key and b.status = 'active' and b.row_id = ${main.id} where a.row_id = ${other.id} and a.status = 'active' limit 1`;
  if (clash) throw conflict(tr('Строки № {a} и № {b} сейчас выданы в одной и той же работе. Дождитесь, пока одну из них вернут или закончат', { a: String(main.no), b: String(other.no) }));

  const moved: Moved = { links: [], requests: [], issued: [], scopes: [], timers: [], talk: [], follows: [], dialogs: [], operations: [], drafts: [], dates: [], history: [], places: [] };
  for (const f of await linksTo(db, main.baseId)) {
    if (f.base_id !== main.baseId) await holdBase(db, f.base_id);
    const mark = db.json({ [f.id]: [other.id] });
    // У строк в корзине своего указателя по значениям нет, поэтому они ищутся отдельно.
    const rows = await db<{ id: string; data: RowData }[]>`select id, data from rows where id in (
        select id from rows where base_id = ${f.base_id} and deleted_at is null and data @> ${mark} union select id from rows where deleted_at is not null and base_id = ${f.base_id} and data @> ${mark})
      and id <> all(${[main.id, other.id]}::uuid[]) order by id for update`;
    await relink(db, f.base_id, f.id, rows, (now) => [...new Set(now.map((id) => (id === other.id ? main.id : id)))], source);
    for (const r of rows) moved.links.push({ row: r.id, field: f.id, both: list(r.data[f.id]).includes(main.id) });
  }

  const ids = async (q: PromiseLike<readonly { id: any }[]>) => (await q).map((x) => x.id);
  const [from, to] = [other.id, main.id];
  moved.requests = await ids(db`update requests set row_id = ${to} where row_id = ${from} returning id`);
  moved.issued = await ids(db`update issued_rows set row_id = ${to} where row_id = ${from} returning id`);
  moved.timers = await ids(db`update timers set payload = payload || jsonb_build_object('rowId', ${to}::text) where done_at is null and payload ->> 'rowId' = ${from} returning id`);
  moved.talk = await ids(db`update talk_messages set row_id = ${to} where row_id = ${from} returning id`);
  moved.follows = await ids(db`update talk_state s set row_id = ${to} where row_id = ${from} and not exists (select 1 from talk_state x where x.user_id = s.user_id and x.row_id = ${to}) returning user_id as id`);
  moved.dialogs = await ids(db`update dialogs set row_id = ${to} where row_id = ${from} returning id`);
  moved.operations = await ids(db`update operations set partner_row_id = ${to} where partner_row_id = ${from} returning id`);
  moved.drafts = await ids(db`update drafts d set row_id = ${to} where row_id = ${from} and not exists (select 1 from drafts x where x.user_id = d.user_id and x.process_id = d.process_id and x.row_id = ${to}) returning id`);
  // Процесс, который уже сработал по дате второй строки, не должен сработать по той же дате у главной.
  moved.dates = (await db<{ process_id: string; moment: string }[]>`insert into date_runs (process_id, row_id, moment) select process_id, ${to}, moment from date_runs where row_id = ${from} on conflict do nothing returning process_id, moment`).map((x) => [x.process_id, x.moment]);
  moved.history = await ids(db`update row_history set row_id = ${to}, from_row = coalesce(from_row, ${from}), from_no = coalesce(from_no, ${other.no}) where row_id = ${from} returning id`);

  moved.slots = await joinSlots(db, other, main);

  // Сначала вторая строка уходит: её неповторимое значение должно освободиться для главной.
  await deleteRow(db, other.id, source);
  const row = await updateRow(db, main.id, patch, { ...source, secrets: true, moved: true }, { ...extra, note: { '@merged': [null, other.no] } });
  const changes = Object.fromEntries(fields.filter((f) => !isComputed(f) && !same(main.data[f.id], row.data[f.id])).map((f) => [f.id, [main.data[f.id] ?? null, row.data[f.id] ?? null]]));
  if (row.ownerId !== main.ownerId) changes['@owner'] = [main.ownerId, row.ownerId];
  if (row.teamId !== main.teamId) changes['@team'] = [main.teamId, row.teamId];
  const [m] = await db<{ id: string }[]>`insert into row_merges (row_id, into_id, user_id, changes, moved) values (${from}, ${to}, ${source.userId}, ${db.json(changes as never)}, ${db.json(moved as never)}) returning id`;
  return { row, merge: m.id };
}

/** Все места внутри значения, где стоит один из этих id. */
function find(value: unknown, wanted: Map<string, string>, path: Path = [], out: { path: Path; from: string }[] = []): { path: Path; from: string }[] {
  if (typeof value === 'string' && wanted.has(value)) out.push({ path, from: value });
  else if (Array.isArray(value)) value.forEach((x, i) => find(x, wanted, [...path, i], out));
  else if (value && typeof value === 'object') for (const [k, x] of Object.entries(value)) find(x, wanted, [...path, k], out);
  return out;
}
function put(value: any, path: Path, next: (old: unknown) => unknown): void {
  const last = path.at(-1)!;
  const at = path.slice(0, -1).reduce((x, k) => x?.[k], value);
  if (at && typeof at === 'object' && last in at) at[last] = next(at[last]);
}
/**
 * Меняет id второй строки внутри значений заявок и задач. Отдельно от mergeRows, потому что найти их можно только просмотром:
 * массовое объединение делает его один раз на всю пачку.
 */
export async function movePlaces(db: Db, pairs: { merge: string; from: string; to: string }[]): Promise<void> {
  if (!pairs.length) return;
  const wanted = new Map(pairs.map((p) => [p.from, p.to]));
  const any = pairs.map((p) => p.from).join('|');
  const places = new Map<string, Place[]>();
  for (const [table, column] of PLACES) {
    for (const r of await db<{ id: string; v: unknown }[]>`select id::text as id, ${db(column)} as v from ${db(table)} where ${db(column)}::text ~ ${any} order by id for update`) {
      const found = find(r.v, wanted);
      if (!found.length) continue;
      for (const x of found) put(r.v, x.path, () => wanted.get(x.from));
      await db`update ${db(table)} set ${db(column)} = ${db.json(r.v as never)} where id::text = ${r.id}`;
      for (const [from, list] of Map.groupBy(found, (x) => x.from)) places.set(from, [...(places.get(from) ?? []), { table, column, id: r.id, paths: list.map((x) => x.path) }]);
    }
  }
  // «Не повторять в пределах сервиса»: ключ выдачи тоже называет строку по id.
  const scopes = new Map<string, number[]>();
  for (const r of await db<{ id: number; scope_key: string }[]>`select id, scope_key from issued_rows where scope_key ~ ${any} order by id for update`) {
    const from = pairs.filter((p) => r.scope_key.includes(p.from)).map((p) => p.from);
    const key = from.reduce((s, x) => s.replaceAll(x, wanted.get(x)!), r.scope_key);
    const [moved] = await db`update issued_rows i set scope_key = ${key} where id = ${r.id} and (status <> 'active' or not exists (select 1 from issued_rows x where x.row_id = i.row_id and x.scope_key = ${key} and x.status = 'active')) returning id`;
    if (moved) for (const x of from) scopes.set(x, [...(scopes.get(x) ?? []), r.id]);
  }
  for (const p of pairs) {
    if (places.has(p.from) || scopes.has(p.from)) await db`update row_merges set moved = moved || ${db.json({ places: places.get(p.from) ?? [], scopes: scopes.get(p.from) ?? [] } as never)} where id = ${p.merge}`;
  }
}

/** Строка, с которой объединили эту. null: её просто удалили. */
export async function mergedInto(db: Db, rowId: string): Promise<{ id: string; baseId: string; no: number; ownerId: string | null; teamId: string | null } | null> {
  const [r] = await db`select r.id, r.base_id, r.no, r.owner_id, r.team_id from row_merges m join rows r on r.id = m.into_id where m.row_id = ${rowId} and m.undone_at is null`;
  return r ? { id: r.id, baseId: r.base_id, no: r.no, ownerId: r.owner_id, teamId: r.team_id } : null;
}

/** Возвращает вторую строку и всё, что переехало. То, что с тех пор изменили люди, остаётся как есть. */
export async function unmergeRows(db: Db, rowId: string, source: Source): Promise<RowRecord> {
  const into = await mergedInto(db, rowId);
  if (!into) throw missing('Эту строку ни с чем не объединяли');
  const [main] = await lockPair(db, into.id, rowId);
  const [m] = await db<{ id: string; changes: Record<string, [Json, Json]>; moved: Moved }[]>`select id, changes, moved from row_merges where row_id = ${rowId} and undone_at is null for update`;
  if (!m) throw conflict('Это объединение уже отменили');
  if (main.deletedAt) throw conflict(tr('Сначала верните из корзины строку № {no}: с ней была объединена эта', { no: String(main.no) }));
  const { moved } = m;
  const [from, to] = [rowId, main.id];

  for (const [field, all] of Map.groupBy(moved.links, (x) => x.field)) {
    const [f] = await db<{ base_id: string }[]>`select base_id from fields where id = ${field}`;
    if (!f) continue;
    if (f.base_id !== main.baseId) await holdBase(db, f.base_id);
    const both = new Set(all.filter((x) => x.both).map((x) => x.row));
    const rows = await db<{ id: string; data: RowData }[]>`select id, data from rows where id = any(${all.map((x) => x.row)}::uuid[]) and data @> ${db.json({ [field]: [to] })} order by id for update`;
    await relink(db, f.base_id, field, rows.filter((r) => !both.has(r.id)), (now) => [...new Set(now.map((id) => (id === to ? from : id)))], source);
    await relink(db, f.base_id, field, rows.filter((r) => both.has(r.id)), (now) => [...new Set([...now, from])], source);
  }
  await db`update requests set row_id = ${from} where id = any(${moved.requests}::uuid[]) and row_id = ${to}`;
  await db`update issued_rows set row_id = ${from} where id = any(${moved.issued}::bigint[]) and row_id = ${to}`;
  await db`update issued_rows set scope_key = replace(scope_key, ${to}, ${from}) where id = any(${moved.scopes}::bigint[])`;
  await db`update timers set payload = payload || jsonb_build_object('rowId', ${from}::text) where id = any(${moved.timers}::bigint[]) and done_at is null and payload ->> 'rowId' = ${to}`;
  await db`update talk_messages set row_id = ${from} where id = any(${moved.talk}::uuid[]) and row_id = ${to}`;
  await db`update talk_state set row_id = ${from} where user_id = any(${moved.follows}::uuid[]) and row_id = ${to}`;
  await db`update dialogs set row_id = ${from} where id = any(${moved.dialogs}::uuid[]) and row_id = ${to}`;
  await db`update operations set partner_row_id = ${from} where id = any(${moved.operations}::uuid[]) and partner_row_id = ${to}`;
  await db`update drafts set row_id = ${from} where id = any(${moved.drafts}::uuid[]) and row_id = ${to}`;
  for (const [process, moment] of moved.dates) await db`delete from date_runs where process_id = ${process} and row_id = ${to} and moment = ${moment}`;
  await db`update row_history set row_id = ${from}, from_no = case when from_row = ${from} then null else from_no end, from_row = nullif(from_row, ${from}) where id = any(${moved.history}::bigint[]) and row_id = ${to}`;
  for (const p of moved.places) {
    if (!PLACES.some(([t, c]) => t === p.table && c === p.column)) continue;
    const [r] = await db<{ v: unknown }[]>`select ${db(p.column)} as v from ${db(p.table)} where id::text = ${p.id} for update`;
    if (!r) continue;
    for (const path of p.paths) put(r.v, path, (old) => (old === to ? from : old));
    await db`update ${db(p.table)} set ${db(p.column)} = ${db.json(r.v as never)} where id::text = ${p.id}`;
  }

  await splitSlots(db, from, to, moved.slots);

  const [other] = await db<{ no: number }[]>`select no from rows where id = ${rowId}`;
  const mine = Object.entries(m.changes).filter(([k]) => !k.startsWith('@')).filter(([k, [, after]]) => same(main.data[k], after));
  const fields = await loadFields(db, main.baseId);
  const patch = Object.fromEntries(mine.filter(([k, [before]]) => fields.some((f) => f.id === k && !(f.required && isEmpty(before)))).map(([k, [before]]) => [k, before]));
  const who = (k: '@owner' | '@team', now: string | null) => (m.changes[k] && same(m.changes[k][1], now) ? { [k === '@owner' ? 'ownerId' : 'teamId']: m.changes[k][0] as string | null } : {});
  await updateRow(db, to, patch, { ...source, secrets: true, moved: true }, { ...who('@owner', main.ownerId), ...who('@team', main.teamId), note: { '@merged': [other.no, null] } });
  await db`update row_merges set undone_at = now() where id = ${m.id}`;
  return restoreRow(db, rowId, source);
}
