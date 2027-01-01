// Место, которое держит запись на время или бронь по дням: сотрудник, строка базы или общая очередь поля. Общее для slots.ts и stays.ts.
import { coverValue, isDyn, isEmpty, isGroup, toHuman, type Condition, type FieldDef, type Filter, type Json, type RowData } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import type { Spot } from '@crm/shared/slots';
import type { Db } from '../db.ts';
import { loadFields } from './base-fields.ts';
import { boundWhere, rowLooks } from './choose.ts';
import { AppError, bad } from './errors.ts';
import { whereSql } from './filter-sql.ts';

export const MINUTE = 60_000;
export const MAX_SPOTS = 500;

export interface Place {
  /** id сотрудника или строки. '': общая очередь. */
  id: string;
  spot: Spot;
  name: string;
  /** Отпуска сотрудника: с какого по какой день включительно. */
  away: [string, string][] | null;
}
export interface Busy {
  starts_at: Date;
  ends_at: Date;
}
/** О чём спрашивают, когда ищут свободное. */
export interface FreeAsk {
  /** Только у этого человека или строки. */
  who?: string | null;
  /** Выбранные услуги: от них зависит длительность и кто принимает. */
  service?: Json;
  /** С какого дня, ГГГГ-ММ-ДД. */
  from?: string | null;
  /** Спрашивает человек без входа в CRM: действуют сроки записи и настройка «выбирает сам». */
  outside: boolean;
  /** Имена сотрудников этому человеку не показывают. */
  nameless?: boolean;
  /** К кому запись, уже решили раньше: сотрудник на прошлом шаге, начальное значение или соседнее поле формы. */
  fixed?: string | null;
  /** Запись, которую переносят: её прежнее время тоже свободно. */
  rowId?: string | null;
  requestId?: string | null;
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export const idsOf = (v: unknown): string[] => [...new Set((Array.isArray(v) ? v : [v]).filter((x): x is string => typeof x === 'string' && UUID.test(x)))];
export const idOf = (v: unknown): string | null => (Array.isArray(v) ? (v.length ? String(v[0]) : null) : typeof v === 'string' && v ? v : null);
/** Форма показывает ошибку у поля, поэтому там стоит весь текст: какое время занято и что делать. */
export const taken = (f: FieldDef, text: string) => new AppError(400, 'taken', text, { [f.id]: text });

/** Та часть отбора, которую можно проверить сразу. Условие, которое смотрит на другие ответы, проверит сохранение: здесь их ещё нет. */
export function sureOf(filter: Filter | null | undefined): Filter | null {
  if (!filter) return null;
  const items = filter.items.flatMap<Condition | Filter>((x) => (isGroup(x) ? (sureOf(x) ?? []) : isDyn(x.value) && !['today', 'now'].includes(x.value.ref) ? [] : [x]));
  return filter.match === 'all' || items.length === filter.items.length ? { ...filter, items } : null;
}
/** Строки базы, к которым записывают. where: какие подходят по правилам записи, а у самого поля «к чему» бывает и свой отбор. */
export async function rowPlaces(db: Db, by: FieldDef, where: Filter | undefined): Promise<Place[]> {
  const baseId = by.linkBaseId!;
  const [base] = await db<{ title_field: string | null }[]>`select title_field from bases where id = ${baseId} and archived_at is null`;
  if (!base) throw bad(tr('Поле «{name}»: базы, к строкам которой записывают, больше нет', { name: by.name }));
  const fields = await loadFields(db, baseId);
  const title = fields.find((f) => f.id === base.title_field) ?? fields[0];
  const [look] = await rowLooks(db, [], [{ data: {} }], { id: null });
  const own = boundWhere({ ...by, where: sureOf(by.where) ?? undefined }, fields, look);
  const list = await db<{ id: string; no: number; data: RowData }[]>`select r.id, r.no, r.data from rows r where r.base_id = ${baseId} and r.deleted_at is null and ${whereSql(db, fields, where)} and ${whereSql(db, fields, own)} order by r.no limit ${MAX_SPOTS}`;
  return list.map((x) => {
    const name = title && toHuman(title, coverValue(title, x.data[title.id]), x.data);
    return { id: x.id, spot: `row:${x.id}`, name: isEmpty(name ?? undefined) ? tr('№ {no}', { no: x.no }) : String(name), away: null };
  });
}
/** Занятость мест за промежуток. Своя прежняя запись при переносе не мешает. */
export async function busyAt(db: Db, spots: Spot[], from: Date, to: Date, ask: Pick<FreeAsk, 'rowId' | 'requestId'> = {}): Promise<Map<string, (Busy & { row_id: string | null; row_field: string | null })[]>> {
  return Map.groupBy(await db<({ spot: string; row_id: string | null; row_field: string | null } & Busy)[]>`select spot, starts_at, ends_at, row_id, row_field from slot_bookings where spot = any(${[...new Set(spots)]}) and starts_at < ${to} and ends_at > ${from}
    and not (${ask.rowId ?? null}::uuid is not null and row_id is not distinct from ${ask.rowId ?? null}::uuid) and not (${ask.requestId ?? null}::uuid is not null and request_id is not distinct from ${ask.requestId ?? null}::uuid)`, (b) => b.spot);
}
