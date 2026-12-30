// Секреты: само значение лежит зашифрованным в sealed_values, а в строках, заявках, истории и очереди событий ходит только ссылка на него.
import { randomUUID } from 'node:crypto';
import { isEmpty, isSecretRef, type FieldDef, type RowData, type SecretRef } from '@crm/shared/fields';
import type { Db } from '../db.ts';
import { missing } from './errors.ts';
import { openSecret, sealSecret, secretPrint } from './security.ts';

/** Значение, которое ждёт записи: ссылка на него уже стоит в данных. */
export interface Pending {
  id: string;
  fieldId: string;
  text: string;
  print: Buffer;
}
const secretFields = (fields: FieldDef[]) => fields.filter((f) => f.type === 'secret');

/** Ссылки, записанные раньше, вместе с отпечатками. */
export async function printsOf(db: Db, ids: string[]): Promise<Map<string, Buffer>> {
  if (!ids.length) return new Map();
  return new Map((await db<{ id: string; print: Buffer }[]>`select id, print from sealed_values where id = any(${ids}::uuid[])`).map((x) => [x.id, x.print]));
}
export async function openRefs(db: Db, ids: string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  return new Map((await db<{ id: string; value: Buffer }[]>`select id, value from sealed_values where id = any(${ids}::uuid[])`).map((x) => [x.id, openSecret(x.value)]));
}
export async function openRef(db: Db, ref: SecretRef): Promise<string> {
  const text = (await openRefs(db, [ref.secret])).get(ref.secret);
  if (text === undefined) throw missing('Этого секрета больше нет: его заменили или удалили');
  return text;
}

/**
 * Заменяет введённые секреты ссылками. То же значение, что уже стоит в before, остаётся прежней ссылкой: правкой это не считается.
 * Чужую ссылку принимает только с foreign: её приносит движок, и у новой строки появляется своя копия значения.
 */
export async function hideSecrets(db: Db, fields: FieldDef[], before: RowData, data: RowData, foreign = false): Promise<{ data: RowData; pending: Pending[] }> {
  const list = secretFields(fields).filter((f) => !isEmpty(data[f.id]) && JSON.stringify(data[f.id]) !== JSON.stringify(before[f.id] ?? null));
  if (!list.length) return { data, pending: [] };
  const refs = list.flatMap((f) => (isSecretRef(data[f.id]) ? [(data[f.id] as unknown as SecretRef).secret] : []));
  if (refs.length && !foreign) throw new Error('Ссылка на секрет пришла не из процесса');
  const texts = await openRefs(db, refs);
  const old = await printsOf(db, list.flatMap((f) => (isSecretRef(before[f.id]) ? [(before[f.id] as unknown as SecretRef).secret] : [])));
  const out = { ...data };
  const pending: Pending[] = [];
  for (const f of list) {
    const v = data[f.id];
    const text = isSecretRef(v) ? texts.get(v.secret) : String(v);
    if (text === undefined) throw missing('Этого секрета больше нет: его заменили или удалили');
    const print = secretPrint(text);
    const was = before[f.id];
    if (isSecretRef(was) && old.get(was.secret)?.equals(print)) {
      out[f.id] = was as never;
      continue;
    }
    const id = randomUUID();
    out[f.id] = { secret: id };
    pending.push({ id, fieldId: f.id, text, print });
  }
  return { data: out, pending };
}

export async function keepSecrets(db: Db, list: (Pending & { rowId?: string; requestId?: string })[]): Promise<void> {
  if (!list.length) return;
  await db`insert into sealed_values (id, field_id, row_id, request_id, value, print)
    select * from unnest(${list.map((x) => x.id)}::uuid[], ${list.map((x) => x.fieldId)}::text[], ${list.map((x) => x.rowId ?? null)}::uuid[], ${list.map((x) => x.requestId ?? null)}::uuid[],
      ${list.map((x) => sealSecret(x.text))}::bytea[], ${list.map((x) => x.print)}::bytea[])`;
}
/** Прежние значения строки, которых в ней больше нет. */
export async function dropSecrets(db: Db, fields: FieldDef[], before: RowData, after: RowData): Promise<void> {
  const ids = secretFields(fields).flatMap((f) => (isSecretRef(before[f.id]) && JSON.stringify(before[f.id]) !== JSON.stringify(after[f.id] ?? null) ? [(before[f.id] as unknown as SecretRef).secret] : []));
  if (ids.length) await db`update sealed_values set dropped_at = now() where id = any(${ids}::uuid[]) and dropped_at is null`;
}

/** Секреты заявки: всё, что движок собрался записать текстом, превращается в ссылки. */
export async function hideInRequest(db: Db, requestId: string, fields: FieldDef[], data: RowData, before: RowData = {}): Promise<RowData> {
  // Готовые ссылки заявка только передаёт дальше: у неё они остаются теми же.
  const typed = secretFields(fields).filter((f) => !isEmpty(data[f.id]) && !isSecretRef(data[f.id]));
  if (!typed.length) return data;
  const hidden = await hideSecrets(db, typed, before, data);
  await keepSecrets(db, hidden.pending.map((x) => ({ ...x, requestId })));
  return hidden.data;
}
