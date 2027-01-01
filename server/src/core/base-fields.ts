// Поля базы из таблицы fields и значения её строк. Отдельно от rows.ts, чтобы сводные поля и запись строк не ссылались друг на друга по кругу.
import type { Found } from '@crm/shared/cast';
import { SYSTEM_FIELDS, type FieldDef, type Json, type RowData } from '@crm/shared/fields';
import type { Db } from '../db.ts';
import { leaving } from './inside.ts';

export interface RowRecord {
  id: string;
  baseId: string;
  no: number;
  data: RowData;
  ownerId: string | null;
  teamId: string | null;
  authorId: string | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
}
export const toRow = (r: any): RowRecord => ({
  id: r.id, baseId: r.base_id, no: r.no, data: r.data, ownerId: r.owner_id, teamId: r.team_id, authorId: r.created_by,
  version: r.version, createdAt: r.created_at, updatedAt: r.updated_at, deletedAt: r.deleted_at,
});

export const toField = (r: any): FieldDef => ({
  id: r.id, name: r.name, type: r.type, ...r.config, required: r.required, unique: r.is_unique, personal: r.personal,
});
/** Поле f базы b, которое живёт и после этого документа. То, что уходит вместе с удаляемым, ему не помеха. */
export const stays = (db: Db) => db`f.archived_at is null and b.archived_at is null and f.id <> all(${leaving()}) and b.id::text <> all(${leaving()})`;
export async function loadFields(db: Db, baseId: string): Promise<FieldDef[]> {
  const list = await db`select * from fields where base_id = ${baseId} and archived_at is null order by position, created_at`;
  return list.map(toField);
}

export function rowValue(row: RowRecord, id: string): Json | undefined {
  switch (id) {
    case '@no': return row.no;
    case '@created': return row.createdAt.toISOString();
    case '@updated': return row.updatedAt.toISOString();
    case '@owner': return row.ownerId;
    case '@team': return row.teamId;
    case '@author': return row.authorId;
    default: return row.data[id];
  }
}
export const rowTyped = (fields: FieldDef[], row: RowRecord, id: string): Found => ({
  value: rowValue(row, id), data: row.data, field: SYSTEM_FIELDS.find((f) => f.id === id) ?? fields.find((f) => f.id === id),
});
