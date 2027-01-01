// Судьба сообщения из нескольких частей. Meta рассказывает о каждой части отдельно и в любом порядке, а в переписке сообщение одно:
// дошло, когда дошли все части, и не дошло, если не дошла хоть одна, пусть даже остальные клиент уже прочитал.
//   Лежит в client_messages.meta.parts: { n: сколько частей, fates: { номер части у Meta: { s: 'delivered' } или { s: 'failed', why } } }
import type { Db } from '../../db.ts';

type State = 'sent' | 'delivered' | 'read' | 'failed';
interface Fate {
  s: State;
  why?: string;
}
interface Known {
  n?: number;
  fates?: Record<string, Fate>;
}
export interface Whole {
  status: State;
  error?: string;
}
const RANK: State[] = ['sent', 'delivered', 'read', 'failed'];

/** Перед отправкой: сколько частей должно дойти. */
export async function expectParts(db: Db, messageId: string, n: number): Promise<void> {
  await db`update client_messages set meta = meta || jsonb_build_object('parts', coalesce(meta -> 'parts', '{}'::jsonb) || jsonb_build_object('n', ${n}::int)) where id = ${messageId}`;
}
/** Сколько частей у сообщения. null: такого нашего сообщения нет. Строка блокируется: статусы двух частей приходят одновременно. */
export async function partsIn(tx: Db, channel: string, account: string, messageId: string): Promise<number | null> {
  const [m] = await tx<{ meta: { parts?: Known } }[]>`select m.meta from client_messages m join contacts c on c.id = m.contact_id where m.id = ${messageId} and c.channel = ${channel} and c.account = ${account} and not m.incoming for update of m`;
  return m ? (m.meta.parts?.n ?? 1) : null;
}
/** Что стало со всем сообщением. null: ушли ещё не все части. Недошедшая часть забывается, и «Повторить» отправит только её. */
export async function wholeState(tx: Db, messageId: string): Promise<Whole | null> {
  const [m] = await tx<{ meta: { parts?: Known } }[]>`select meta from client_messages where id = ${messageId} for update`;
  const { n = 1, fates = {} } = m?.meta.parts ?? {};
  const rows = await tx<{ part: number; external_id: string }[]>`select part, external_id from channel_parts where message_id = ${messageId} order by part`;
  const lost = rows.filter((r) => fates[r.external_id]?.s === 'failed');
  if (lost.length) {
    await tx`delete from channel_parts where message_id = ${messageId} and part = any(${lost.map((r) => r.part)}::int[])`;
    return { status: 'failed', error: fates[lost[0].external_id].why };
  }
  if (rows.length < n) return null;
  return { status: RANK[Math.min(...rows.map((r) => RANK.indexOf(fates[r.external_id]?.s ?? 'sent')))] };
}
/** Meta рассказала об одной части. Ответ: что теперь со всем сообщением, null: ничего нового. */
export async function takeFate(tx: Db, x: { messageId: string; part: number; externalId: string; status: State; why?: string }): Promise<Whole | null> {
  const [m] = await tx<{ meta: { parts?: Known } }[]>`select meta from client_messages where id = ${x.messageId} for update`;
  if (!m) return null;
  const { fates = {} } = m.meta.parts ?? {};
  const old = fates[x.externalId]?.s;
  const [row] = await tx<{ external_id: string }[]>`select external_id from channel_parts where message_id = ${x.messageId} and part = ${x.part}`;
  // Отказ окончательный, а «прочитано» не станет «доставлено».
  if (old !== 'failed' && (!old || RANK.indexOf(x.status) > RANK.indexOf(old))) {
    const next = { ...fates, [x.externalId]: { s: x.status, ...(x.why ? { why: x.why } : {}) } };
    await tx`update client_messages set meta = meta || jsonb_build_object('parts', coalesce(meta -> 'parts', '{}'::jsonb) || jsonb_build_object('fates', ${tx.json(next as never)}::jsonb)) where id = ${x.messageId}`;
  }
  // Ответ Meta на эту часть до нас не дошёл, а сама она ушла: второй раз отправлять её не нужно.
  if (!row && !old && x.status !== 'failed') await tx`insert into channel_parts (message_id, part, external_id) values (${x.messageId}, ${x.part}, ${x.externalId}) on conflict do nothing`;
  // Часть уже отправили снова: прежняя попытка ничего не значит. Или ответа на неё ещё нет: судьбу учтёт сама отправка.
  else if (row?.external_id !== x.externalId) return null;
  return wholeState(tx, x.messageId);
}
