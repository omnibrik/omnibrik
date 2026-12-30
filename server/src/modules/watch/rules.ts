// За чем человек следит и какие правила у процесса.
import { rulesOf, limitOf, type WatchRules, type WatchSettings } from '@crm/shared/watch';
import { tr } from '@crm/shared/i18n';
import { isAdmin, owns, processGrant, reachOf } from '@crm/shared/rights';
import type { SessionUser } from '../../core/access.ts';
import { audit } from '../../core/events.ts';
import type { Db, Fragment } from '../../db.ts';
import { loadWorkdays } from '../engine/time.ts';
import { changedCases } from './follow.ts';
import { clockOf } from './clock.ts';
import { loadSettings, plain } from './settings.ts';

const f = (x: unknown) => x as Fragment;

/** Процессы, где видны все заявки, и процессы, где видны только заявки своей команды. Руководитель видит заявки своих команд в любом процессе. */
export interface Sight {
  everything: boolean;
  all: string[];
  team: string[];
}
export async function sightOf(db: Db, u: SessionUser): Promise<Sight> {
  const out: Sight = { everything: isAdmin(u.access), all: [], team: [] };
  if (out.everything) return out;
  for (const p of await db<{ id: string; kind_id: string }[]>`select id, kind_id from processes`) {
    const { watch } = processGrant(u.access, p.id, p.kind_id);
    if (watch === 'all') out.all.push(p.id);
    if (watch === 'team') out.team.push(p.id);
  }
  return out;
}
/** Условие на заявку r. «Свои заявки» сюда не входят: видеть их ещё не значит следить за процессом. */
export function seenSql(db: Db, u: SessionUser, s: Sight): Fragment {
  const mine = s.everything ? db`true` : db`(r.process_id = any(${s.all}::uuid[]) or (r.process_id = any(${s.team}::uuid[]) and r.team_id = any(${reachOf(u.access)}::uuid[])) or r.team_id = any(${u.access.ledIds ?? []}::uuid[]))`;
  return f(db`(${mine} ${u.onlyProcesses ? db`and r.process_id = any(${u.onlyProcesses}::uuid[])` : db``})`);
}
/** Видны ли все заявки процесса. Только тогда можно судить о самом шаге: иначе доля рассказала бы о чужих командах. */
export const seesAll = (s: Sight, processId: string): boolean => s.everything || s.all.includes(processId);

/** Менять правила может тот, кто правит процесс или отвечает за него. */
export const maySet = (u: SessionUser, p: { id: string; kindId: string }): boolean => owns(u.access, p.id) || processGrant(u.access, p.id, p.kindId).edit;

/** Новые правила действуют и на то, что уже стоит: лишние случаи закрываются, недостающие поднимет ближайшая проверка. Без процесса пересматриваются все. */
export async function refit(tx: Db, s: WatchSettings, processId?: string): Promise<void> {
  const clock = clockOf(await loadWorkdays(tx));
  const only = processId ? tx`and c.process_id = ${processId}` : tx``;
  const steps = await tx<{ process_id: string; step_id: string; usual: number | null; watch: Partial<WatchRules> | null }[]>`select distinct c.process_id, c.step_id, w.usual, p.watch from watch_cases c join processes p on p.id = c.process_id
    left join watch_steps w on w.process_id = c.process_id and w.step_id = c.step_id where c.kind = 'slow' and c.closed_at is null ${only}`;
  for (const x of steps) {
    const cut = clock.before(new Date(), limitOf(rulesOf(x.watch, s.rules), x.usual, clock.day, s));
    const back = await tx<{ request_id: string; token: number }[]>`update request_stays set slow_at = null where process_id = ${x.process_id} and step_id = ${x.step_id} and left_at is null and slow_at is not null and from_at >= ${cut} returning request_id, token`;
    if (back.length) await tx`update watch_cases c set closed_at = now() from unnest(${back.map((b) => b.request_id)}::uuid[], ${back.map((b) => b.token)}::int[]) as b(request_id, token) where c.request_id = b.request_id and c.token = b.token and c.kind = 'slow' and c.closed_at is null`;
  }
  await tx`update watch_cases c set closed_at = now() from processes p where p.id = c.process_id and c.kind = 'returns' and c.closed_at is null and (c.data ->> 'n')::int <= coalesce((p.watch ->> 'returns')::int, ${s.rules.returns}) ${only}`;
  await changedCases(tx);
}
/** own: только то, чем процесс отличается от общих правил. */
export async function saveRules(tx: Db, processId: string, own: Partial<WatchRules> | null): Promise<void> {
  await tx`update processes set watch = ${own && Object.keys(own).length ? tx.json(own as never) : null} where id = ${processId}`;
  await refit(tx, await loadSettings(tx), processId);
}
export async function saveSettings(tx: Db, u: SessionUser, next: WatchSettings): Promise<void> {
  await tx`select pg_advisory_xact_lock(hashtextextended('settings:watch', 0))`;
  const old = await loadSettings(tx);
  const draftsSince = next.drafts === 'text' ? (old.draftsSince ?? new Date()).toISOString() : undefined;
  await tx`insert into settings (key, value) values ('watch', ${tx.json({ ...next, ...(draftsSince ? { draftsSince } : {}) } as never)}) on conflict (key) do update set value = excluded.value`;
  await refit(tx, next);
  await audit(tx, { userId: u.id, action: 'change', entity: 'settings', title: tr('Присмотр'), data: { before: plain(old), after: next } });
}
