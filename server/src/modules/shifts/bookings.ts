// Записи, которые держатся на графике смен: смену отменили, и о записи узнаёт тот, кто за неё отвечает.
import { phrase, told, type Phrase } from '@crm/shared/i18n';
import { requestFields } from '@crm/shared/tree';
import { emit, notify } from '../../core/events.ts';
import { loadBase, loadRow, rowTitle } from '../../core/rows.ts';
import { recheckSlots, type LostSlot } from '../../core/slots.ts';
import type { Db } from '../../db.ts';
import { loadDef } from '../engine/defs.ts';
import { People } from '../engine/people.ts';
import { loadWorkdays, momentText, zoned } from '../engine/time.ts';

/** Чем занята запись и кто за неё отвечает: ответственный за строку, те, у кого по заявке открыты задачи, и её автор. */
async function aboutSlot(db: Db, x: LostSlot): Promise<{ what: Phrase; link: string; who: string[]; teamId: string | null; owners: string[] }> {
  const row = x.rowId ? await loadRow(db, x.rowId) : null;
  if (!x.requestId) {
    const base = await loadBase(db, row!.baseId);
    return { what: phrase('База «{base}», строка «{row}»', { base: base.name, row: rowTitle(base, row!) }), link: `/bases/${base.id}?row=${row!.id}`, who: row!.ownerId ? [row!.ownerId] : [], teamId: row!.teamId, owners: [] };
  }
  const [r] = await db`select r.no, r.title, r.starter_id, r.team_id, array_remove(coalesce(p.owner_ids, array[p.created_by]), null) as owners,
      array(select distinct assignee_id::text from tasks t where t.request_id = r.id and t.status = 'open' and t.assignee_id is not null) as doers from requests r join processes p on p.id = r.process_id where r.id = ${x.requestId}`;
  return { what: phrase('Заявка № {no} «{title}»', { no: r.no, title: r.title }), link: `/requests/${x.requestId}`, who: [row?.ownerId, ...r.doers, r.starter_id].filter((id): id is string => !!id), teamId: r.team_id, owners: r.owners };
}

/** Сверяет записи с графиком и сообщает об оставшихся без сотрудника. Возвращает, сколько их. */
export async function checkBookings(tx: Db): Promise<number> {
  const lost = await recheckSlots(tx, async (id, version) => requestFields(await loadDef(tx, id, version)));
  if (!lost.length) return 0;
  const { timezone } = await loadWorkdays(tx);
  const people = await People.load(tx, zoned(new Date(), timezone).date);
  for (const x of lost) {
    const { what, link, who, teamId, owners } = await aboutSlot(tx, x);
    const time = momentText(x.at, timezone);
    const name = people.name(x.userId);
    // Никого из них сейчас нет: запись всё равно не должна остаться без хозяина.
    const here = [who, owners].map((list) => [...new Set(list)].filter(people.here)).find((list) => list.length) ?? [people.chief(teamId)].filter((id): id is string => !!id);
    await notify(tx, here, name ? phrase('Запись на {time} осталась без сотрудника: {name} в это время больше не на смене. {what}', { time, name, what }) : phrase('Запись на {time} осталась без сотрудника: людей на смене в это время не хватает. {what}', { time, what }), link, 'time');
    if (!x.requestId) continue;
    const text = name ? phrase('{name} больше не на смене в {time}. Запись осталась, но к кому прийти, нужно решить', { name, time }) : phrase('На {time} на смене не хватает людей. Запись осталась, но к кому прийти, нужно решить', { time });
    await tx`insert into request_log (request_id, kind, text, phrase) values (${x.requestId}, 'note', ${told(text)}, ${tx.json(text as never)})`;
    await emit(tx, 'push', { userIds: 'all', topic: `request:${x.requestId}` });
  }
  return lost.length;
}
