// Рядом с перепиской, но не для клиента: заметки при передаче диалога, другие диалоги этого же человека и строки, которые на него ссылаются.
import type { RowData } from '@crm/shared/fields';
import type { DialogDetail, DialogNote, LinkedBase } from '@crm/shared/talk';
import { scopeSql, type SessionUser } from '../../core/access.ts';
import type { Db } from '../../db.ts';
import { openBase, openRow, titleOf } from '../bases/common.ts';
import type { AddressCover } from '../guard/address.ts';
import { dialogsSql, doorNames, waysOf, waysSql } from './dialogs.ts';

// ——— Заметки ———

/** Заметка остаётся в ленте на том месте, где диалог передали. Второе нажатие той же кнопки её не повторяет. */
export async function addNote(tx: Db, n: { dialogId: string; userId: string; toUserId: string | null; toTeamId: string | null; text: string }): Promise<void> {
  await tx`insert into dialog_notes (dialog_id, user_id, to_user, to_team, text) select ${n.dialogId}, ${n.userId}, ${n.toUserId}, ${n.toTeamId}, ${n.text}
    where not exists (select 1 from dialog_notes where dialog_id = ${n.dialogId} and user_id = ${n.userId} and text = ${n.text} and to_user is not distinct from ${n.toUserId}::uuid and to_team is not distinct from ${n.toTeamId}::uuid and created_at > now() - interval '1 minute')`;
}
export const notesOf = async (db: Db, dialogId: string): Promise<DialogNote[]> =>
  (await db<{ id: string; user_id: string; to_user: string | null; to_team: string | null; text: string; created_at: Date }[]>`select * from (select * from dialog_notes where dialog_id = ${dialogId} order by created_at desc limit 100) x order by created_at, id`)
    .map((n) => ({ id: n.id, userId: n.user_id, toUserId: n.to_user, toTeamId: n.to_team, text: n.text, at: n.created_at.toISOString() }));

// ——— Тот же клиент ———

/** Другие диалоги этого клиента: связаны с той же строкой, или канал назвал тот же телефон или почту. Разведённые вручную и из закрытых подключений объединять не предлагаем. */
export async function twinsOf(db: Db, u: SessionUser, d: { id: string; row_id: string | null }, cover: AddressCover): Promise<DialogDetail['twins']> {
  const list = await db<{ id: string; no: number; name: string; ways: { channel: string; account: string }[]; last_at: Date; joins: boolean }[]>`select d.id, d.no, d.name, ${waysSql(db).column}, d.last_at,
      not exists (select 1 from contacts x where x.dialog_id in (d.id, ${d.id}) and x.apart) as joins
    from dialogs d where d.id <> ${d.id} and ${dialogsSql(db, u).where} and (d.row_id = ${d.row_id} or d.id in (select b.dialog_id from contacts a join contacts b on b.phone = a.phone or b.email = a.email where a.dialog_id = ${d.id} and not a.apart and not b.apart))
    order by d.last_at desc limit 5`;
  const names = list.length ? await doorNames(db) : new Map<string, string>();
  return list.map((x) => ({ id: x.id, name: cover.dialog(x), ...waysOf(x.ways, names), lastAt: x.last_at.toISOString(), joins: x.joins }));
}

const ROWS = 5;
/** Сделки, заказы, договоры клиента: строки других баз, где он выбран в поле-связи. Только базы, поля и строки, открытые сотруднику. */
export async function linkedOf(db: Db, u: SessionUser, rowId: string): Promise<LinkedBase[]> {
  const client = await openRow(db, u, rowId, 'view').catch(() => null);
  if (!client) return [];
  const fields = await db<{ id: string; base_id: string; icon: string }[]>`select f.id, f.base_id, b.icon from fields f join bases b on b.id = f.base_id and b.archived_at is null
    where f.type = 'link' and f.config ->> 'linkBaseId' = ${client.base.id} and f.archived_at is null order by b.name, f.position, f.id limit 30`;
  const out: LinkedBase[] = [];
  for (const f of fields) {
    const s = await openBase(db, u, f.base_id, 'view').catch(() => null);
    if (!s || s.grant.view === 'none' || !s.fields.some((x) => x.id === f.id)) continue;
    const create = s.grant.create && s.writable.has(f.id);
    const rows = await db<{ id: string; no: number; data: RowData }[]>`select r.id, r.no, r.data from rows r where r.base_id = ${s.base.id} and r.deleted_at is null and r.data @> ${db.json({ [f.id]: [rowId] })} and ${scopeSql(db, u.access, s.grant.view)} order by r.created_at desc, r.id limit ${ROWS + 1}`;
    if (!rows.length && !create) continue;
    // Первый список в базе это почти всегда этап сделки или состояние заказа.
    const stage = s.fields.find((x) => x.type === 'list');
    out.push({
      baseId: s.base.id, name: s.base.name, icon: f.icon, field: f.id, create, more: rows.length > ROWS,
      rows: rows.slice(0, ROWS).map((r) => {
        const o = stage && stage.options?.find((x) => x.id === r.data[stage.id]);
        return { id: r.id, title: titleOf(s, r), status: o ? { text: o.label, color: o.color ?? 'slate' } : null };
      }),
    });
  }
  return out;
}
