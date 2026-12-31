// Поле «Он и отвечает за строку»: как за ним пошли прежние строки и как новый ответственный узнаёт о своих.
import { phrase, tr } from '@crm/shared/i18n';
import { loadUser } from '../../core/access.ts';
import { AppError } from '../../core/errors.ts';
import { notify, on } from '../../core/events.ts';
import { touchedBase } from '../../core/rollup.ts';
import { toRow, type OwnerEvent } from '../../core/rows.ts';
import type { Db } from '../../db.ts';
import { openBase, titleOf } from './common.ts';

/** Отметку поставили в базе, где строки уже есть. Пустое поле прежнего ответственного не снимает: кто это, известно только из самой строки. Уволенному строка не уходит: тот, кто её вёл, потерял бы к ней доступ. */
export async function followField(db: Db, userId: string, baseId: string, field: string): Promise<number> {
  const { count } = await db`with who as (
      select r.id, r.owner_id as was, r.team_id as was_team, u.id as owner, coalesce(u.team_id, r.team_id) as team
      from rows r join users u on u.id::text = r.data ->> ${field} and u.status = 'active' where r.base_id = ${baseId} and r.owner_id is distinct from u.id
    ), put as (update rows r set owner_id = w.owner, team_id = w.team, version = r.version + 1 from who w where r.id = w.id)
    insert into row_history (row_id, user_id, event, changes)
    select id, ${userId}, 'change', jsonb_build_object('@owner', jsonb_build_array(was, owner)) || case when was_team is distinct from team then jsonb_build_object('@team', jsonb_build_array(was_team, team)) else '{}'::jsonb end from who`;
  if (count) await touchedBase(db, baseId);
  return count;
}

export interface Following {
  /** Сколько строк сменит ответственного, если отметку поставить сейчас. */
  rows: number;
  /** Сколько строк останется у прежних: в поле записан тот, кто уже не работает. */
  gone: number;
  /** От кого поле скрыто. Ответственного эти люди всё равно видят вместе со строкой. */
  closed: string[];
}
/** Что станет, если за этим полем пойдёт ответственный. Прежних ответственных снятая отметка не вернёт, поэтому сказать об этом нужно до неё. */
export async function following(db: Db, baseId: string, field: { id: string; personal?: boolean }): Promise<Following> {
  const [n] = await db<{ rows: number; gone: number }[]>`select count(*) filter (where u.status = 'active') as rows, count(*) filter (where u.status <> 'active') as gone
    from rows r join users u on u.id::text = r.data ->> ${field.id} where r.base_id = ${baseId} and r.deleted_at is null and r.owner_id is distinct from u.id`;
  const roles = await db<{ name: string }[]>`select r.name from roles r join grants g on g.role_id = r.id and g.object = 'base' and g.object_id = ${baseId} where not r.is_admin and g.rights ->> 'view' <> 'none' and g.rights -> 'hidden' ? ${field.id} order by r.position, r.name`;
  return { ...n, closed: [...roles.map((r) => tr('«{name}»', { name: r.name })), ...(field.personal ? [tr('всех, у кого нет права на личные данные')] : [])] };
}

/**
 * Одно уведомление, сколько бы строк ни досталось: соседние события о том же сотруднике и той же базе берутся вместе с этим.
 * Строка, которую сотруднику не открыть, только сбила бы его с толку, а её название выдало бы лишнее.
 */
on('row_owner', async (tx, e: OwnerEvent) => {
  const near = await tx<{ payload: OwnerEvent }[]>`update outbox set done_at = now() where id in (select id from outbox where done_at is null and run_at <= now() and kind = 'row_owner'
    and payload ->> 'baseId' = ${e.baseId} and payload ->> 'ownerId' = ${e.ownerId} for update skip locked) returning payload`;
  const u = await loadUser(tx, e.ownerId);
  const s = u && (await openBase(tx, u, e.baseId, 'view').catch((x) => {
    if (x instanceof AppError) return null;
    throw x;
  }));
  if (!s) return;
  const ids = [...new Set([e, ...near.map((x) => x.payload)].flatMap((x) => x.rowIds))];
  // Свою строку видит любой, кому база открыта. Пока событие ждало, строку могли удалить или отдать дальше.
  const [row] = await tx`select r.*, count(*) over () as n from rows r where r.id = any(${ids}::uuid[]) and r.base_id = ${e.baseId} and r.owner_id = ${u!.id} and r.deleted_at is null limit 1`;
  if (!row) return;
  const { id, name } = s.base;
  if (row.n === 1) await notify(tx, [u!.id], phrase('Теперь вы отвечаете за строку «{row}» базы «{base}»', { row: titleOf(s, toRow(row)), base: name }), `/bases/${id}?row=${row.id}`, 'rows');
  else await notify(tx, [u!.id], phrase('Теперь вы отвечаете за новые строки базы «{base}»: {n}', { base: name, n: row.n }), `/bases/${id}`, 'rows');
});
