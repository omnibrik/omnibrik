// Кто станет отвечать за строку, которую пишет процесс.
import { limitsPeople } from '@crm/shared/choose';
import type { FieldDef, Json } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import type { Executor } from '@crm/shared/process';
import { doerStep } from '@crm/shared/values';
import { strangers } from '../../core/choose.ts';
import type { Db, Fragment } from '../../db.ts';
import { nextInTurn } from './people.ts';
import type { Run } from './run.ts';
import { undone } from './steps.ts';

export interface Heir {
  id: string | null;
  teamId: string | null;
  /** turn: подошла его очередь, given: строку ему отдали. Нет значения: завёл или забрал её сам, и очередь от этого не сдвигается. */
  way?: 'turn' | 'given';
  /** Почему отвечать некому. */
  why?: string;
}
/** Замок очереди держится до конца записи, иначе две заявки в одну секунду отдали бы строки одному и тому же. Берётся раньше замков самих строк. */
export const holdTurn = async (db: Db, baseId: string): Promise<void> => void (await db`select pg_advisory_xact_lock(hashtextextended(${`rows_turn:${baseId}`}, 0))`);
export const tookTurn = async (db: Db, baseId: string, userId: string): Promise<void> =>
  void (await db`insert into row_turns (base_id, user_id, at) values (${baseId}, ${userId}, clock_timestamp()) on conflict (base_id, user_id) do update set at = excluded.at`);
/**
 * Роль: следующий по очереди. Замену на руководителя или администратора здесь делать нельзя: строка останется за человеком надолго.
 * lead: поле «Он и отвечает за строку». Кого оно выбирать не разрешает, того нет и в очереди. now: кто записан в нём сейчас.
 */
export async function heirOf(run: Run, db: Db, baseId: string, whom: Executor, lead?: FieldDef, now?: Json): Promise<Heir> {
  const people = await run.people();
  const who = run.actual(whom);
  const none = (why: string): Heir => ({ id: null, teamId: null, why });
  const rule = lead?.people;
  const barred = async (ids: string[]): Promise<string[]> => (limitsPeople(rule) && ids.length ? (await strangers(db, [{ rule, ids, who: { id: run.actorId ?? run.starterId } }]))[0] : []);
  if (who?.kind === 'role') {
    if (who.shift) await people.loadShift(db);
    const no = await barred(people.holders(who.roleId, null).map((p) => p.id));
    const ids = people.inTurn(who, run.teamId, no);
    if (!ids.length) return none(no.length && people.inTurn(who, run.teamId).length ? tr('поле «{name}» не разрешает выбрать никого из этой роли', { name: lead!.name }) : tr('сейчас нет сотрудника с этой ролью'));
    await holdTurn(db, baseId);
    const id = await nextInTurn(db, ids, db`select at from row_turns where base_id = ${baseId} and user_id = x.id` as unknown as Fragment);
    return { id, teamId: people.list.get(id!)?.teamId ?? null, way: 'turn' };
  }
  const raw = who?.kind === 'user' ? who.userId : who?.kind === 'starter' ? run.starterId : who?.kind === 'lead' ? people.leadOf(await run.teamBy(who)) : who?.kind === 'ref' ? [run.values.look(who.ref).value].flat()[0] : null;
  const p = typeof raw === 'string' ? people.list.get(raw) : undefined;
  const took = who?.kind === 'starter' || (who?.kind === 'ref' && !!doerStep(who.ref));
  if (p?.active && p.id !== now && (await barred([p.id])).length) return none(tr('поле «{name}» не разрешает выбрать сотрудника {who}', { name: lead!.name, who: p.name }));
  if (p?.active) return { id: p.id, teamId: p.teamId, ...(took ? {} : { way: 'given' as const }) };
  if (p) return none(tr('{name} больше не работает', { name: p.name }));
  if (who?.kind === 'ref' && doerStep(who.ref)) return none(undone(run.def, who.ref));
  return none(who?.kind === 'lead' ? tr('у этой команды нет руководителя') : who?.kind === 'starter' ? tr('заявку начал не сотрудник') : tr('сотрудник не указан'));
}
