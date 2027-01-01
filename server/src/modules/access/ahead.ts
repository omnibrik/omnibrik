// Записи и занятия, которые ждут человека впереди. Сам он их уже не проведёт: об этом говорят до увольнения и напоминают тем, кто может их передать.
import { ownerFieldOf } from '@crm/shared/fields';
import { phrase } from '@crm/shared/i18n';
import { baseGrant, isAdmin } from '@crm/shared/rights';
import { isSlot } from '@crm/shared/slots';
import { loadAccess } from '../../core/access.ts';
import { notify } from '../../core/events.ts';
import { loadFields } from '../../core/rows.ts';
import type { Db } from '../../db.ts';
import { loadWorkdays, momentText } from '../engine/time.ts';

export interface Ahead {
  baseId: string;
  name: string;
  n: number;
  /** Ближайшая. */
  first: string;
}
/** Строки, за которые человек отвечает по полю «Сотрудник», с датой и временем позже этой минуты. Отменённая запись время отпускает, поэтому её здесь нет. */
export async function aheadOf(db: Db, userId: string, now = new Date()): Promise<Ahead[]> {
  const bases = await db<{ id: string; name: string }[]>`select distinct b.id, b.name from bases b join rows r on r.base_id = b.id and r.owner_id = ${userId} and r.deleted_at is null where b.archived_at is null order by b.name`;
  const out: Ahead[] = [];
  for (const b of bases) {
    const fields = await loadFields(db, b.id);
    const at = ownerFieldOf(fields) && (fields.find(isSlot) ?? fields.find((f) => f.type === 'datetime'));
    if (!at) continue;
    const [x] = await db<{ n: number; first: string | null }[]>`select count(*)::int as n, min(data ->> ${at.id}) as first from rows where base_id = ${b.id} and owner_id = ${userId} and deleted_at is null and (data ->> ${at.id}) collate "C" > ${now.toISOString()}`;
    if (x.first) out.push({ baseId: b.id, name: b.name, n: x.n, first: x.first });
  }
  return out;
}
/** Сотрудник больше не работает, а люди к нему записаны: об этом узнают те, кто правит все строки такой базы, а если таких нет, администраторы. */
export async function tellAhead(tx: Db, p: { id: string; name: string }, by: string): Promise<void> {
  const list = await aheadOf(tx, p.id);
  if (!list.length) return;
  const { timezone } = await loadWorkdays(tx);
  const people = await tx<{ id: string; team_id: string | null }[]>`select id, team_id from users where status = 'active' and kind = 'person' and id <> ${p.id}`;
  const all = await Promise.all(people.map(async (x) => ({ id: x.id, access: await loadAccess(tx, x.id, x.team_id) })));
  for (const a of list) {
    const may = all.filter((x) => !isAdmin(x.access) && baseGrant(x.access, a.baseId).edit === 'all');
    const to = may.length ? may : all.filter((x) => isAdmin(x.access));
    await notify(tx, to.map((x) => x.id).filter((id) => id !== by), phrase('{name}: вход закрыт, а в базе «{base}» впереди остались записи: {n}. Ближайшая {at}. Передайте их другому сотруднику', { name: p.name, base: a.name, n: a.n, at: momentText(new Date(a.first), timezone) }), `/bases/${a.baseId}`, 'rows');
  }
}
