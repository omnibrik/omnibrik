// Отметка о том, что покупатель получил секрет: на странице заказа или в сообщении.
import type { Db } from '../../db.ts';

/** Строки, которые заявка выдала и назад не забрала, по шагам: и вторая выдача того же шага, и добавленные руководителем. */
export async function handedRows(db: Db, requestId: string): Promise<Map<string, string[]>> {
  const list = await db<{ step_id: string; rows: string[] }[]>`select step_id, array_agg(row_id::text order by first) as rows from (select step_id, row_id, min(id) as first from issued_rows where request_id = ${requestId} and status <> 'returned' group by 1, 2) x group by 1`;
  return new Map(list.map((x) => [x.step_id, x.rows]));
}

export async function handOut(db: Db, requestId: string, o: { sealedId: string; field: string; way: 'page' | 'message'; messageId?: string }): Promise<boolean> {
  const made = await db`insert into secret_handouts (request_id, sealed_id, field, way, message_id) values (${requestId}, ${o.sealedId}, ${o.field}, ${o.way}, ${o.messageId ?? null})
    on conflict (request_id, sealed_id) do nothing returning 1`;
  return made.length > 0;
}
