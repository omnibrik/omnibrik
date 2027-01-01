// График из базы: смены с моментами, люди, чей график открыт, и кто его ведёт.
import { can, leadsFor, ledFor, reachOf } from '@crm/shared/rights';
import type { BoardPerson, Placed, ShiftBody, ShiftKind, ShiftNeed, ShiftSetup, ShiftSight, ShiftView, Worker } from '@crm/shared/shifts';
import type { SessionUser } from '../../core/access.ts';
import { awayOf, moreAway, type AwayRow } from '../../core/away.ts';
import { byAlphabet } from '../../core/lang.ts';
import type { Db, Fragment } from '../../db.ts';
import { endSql, loadRules, startSql } from './duty.ts';

const f = (x: unknown) => x as Fragment;
/** Правки графика, публикация и обмены идут по очереди: они редкие и короткие, а две сразу могли бы отдать одну смену двоим. */
export const holdShifts = (tx: Db) => tx`select pg_advisory_xact_lock(hashtextextended('shifts', 0))`;

// ——— Права ———

/** Ведёт график всех. */
export const plansAll = (u: SessionUser): boolean => can(u.access, 'schedule');
/** Чей график ведёт человек: всех, своих команд и команд внутри них или ничей. Себя руководитель тоже ставит сам. */
export const plansFor = (u: SessionUser, p: { id: string; teamId: string | null }): boolean => plansAll(u) || leadsFor(u.access, p.teamId, 'schedule') || (p.id === u.id && !!ledFor(u.access, 'schedule').length);
/** Свободная смена без команды открыта всем командам, поэтому ставит её только тот, кто ведёт график всех. */
export const plansTeam = (u: SessionUser, teamId: string | null): boolean => plansAll(u) || leadsFor(u.access, teamId, 'schedule');
export function planner(u: SessionUser): 'all' | string[] | null {
  const led = ledFor(u.access, 'schedule');
  return plansAll(u) ? 'all' : led.length ? led : null;
}
/** Чей график виден. Руководителю всегда открыты его команды, остальное решает настройка компании «Что видят сотрудники». */
export function seesSql(db: Db, u: SessionUser, see: ShiftSight): Fragment {
  const led = ledFor(u.access, 'schedule');
  return f(plansAll(u) || see === 'all' ? db`true` : db`(u.id = ${u.id} or u.team_id = any(${see === 'team' ? reachOf(u.access) : led}::uuid[]) or u.id in (select lead_id from teams where id = any(${led}::uuid[])))`);
}
/** Команда и все команды внутри неё. */
export const teamTree = async (db: Db, teamId: string): Promise<Set<string>> =>
  new Set((await db<{ id: string }[]>`with recursive t as (select id from teams where id = ${teamId} union select c.id from teams c join t on c.parent_id = t.id) select id from t`).map((t) => t.id));

// ——— Смены ———

const cut = (t: string) => t.slice(0, 5);
export interface Stored extends ShiftBody {
  id: string;
  rev: number;
  start: Date;
  end: Date;
}
const toBody = (r: any): ShiftBody => ({ userId: r.user_id, teamId: r.team_id, roleId: r.role_id, kindId: r.kind_id, day: r.day, from: cut(r.from_at), to: cut(r.to_at), rest: r.rest, note: r.note });
/** Поля смены в базу. */
export const toRow = (b: ShiftBody) => ({ user_id: b.userId, team_id: b.teamId, role_id: b.roleId, kind_id: b.kindId, day: b.day, from_at: b.from, to_at: b.to, rest: b.rest, note: b.note });
export const sameBody = (a: ShiftBody, b: ShiftBody): boolean => (['userId', 'teamId', 'roleId', 'kindId', 'day', 'from', 'to', 'rest', 'note'] as const).every((k) => a[k] === b[k]);
export const bodyOf = ({ userId, teamId, roleId, kindId, day, from, to, rest, note }: ShiftBody): ShiftBody => ({ userId, teamId, roleId, kindId, day, from, to, rest, note });

/** Опубликованные смены. */
export async function published(db: Db, tz: string, where: Fragment, lock = false): Promise<Stored[]> {
  const rows = await db`select s.*, ${startSql(db, tz)} as start, ${endSql(db, tz)} as end_at from shifts s where ${where} order by s.day, s.from_at, s.id ${lock ? db`for update of s` : db``}`;
  return rows.map((r) => ({ ...toBody(r), id: r.id, rev: r.rev, start: r.start, end: r.end_at }));
}
export interface Draft extends Stored {
  gone: boolean;
}
export async function drafts(db: Db, tz: string, where: Fragment): Promise<Draft[]> {
  const rows = await db`select s.*, ${startSql(db, tz)} as start, ${endSql(db, tz)} as end_at from shift_drafts s where ${where} order by s.day, s.from_at, s.id`;
  return rows.map((r) => ({ ...toBody(r), id: r.id, rev: 0, gone: r.gone, start: r.start, end: r.end_at }));
}
export const minutesOf = (s: Pick<Stored, 'start' | 'end' | 'rest'>): number => Math.max(0, Math.round((s.end.getTime() - s.start.getTime()) / 60_000) - s.rest);
export const viewOf = (s: Stored, draft: ShiftView['draft'] = null, was: ShiftBody | null = null): ShiftView => ({ id: s.id, ...bodyOf(s), startsAt: s.start.toISOString(), endsAt: s.end.toISOString(), minutes: minutesOf(s), draft, was });
export const placedOf = (s: ShiftView | Stored): Placed =>
  ({ id: s.id, userId: s.userId, roleId: s.roleId, day: s.day, start: 'start' in s ? s.start.getTime() : Date.parse(s.startsAt), end: 'end' in s ? s.end.getTime() : Date.parse(s.endsAt) });

/** График таким, каким он станет после публикации. Убранная смена остаётся с пометкой gone. own: чьи черновики показать; остальное остаётся таким, каким его видят люди. */
export async function planned(db: Db, tz: string, from: string, to: string, own: (s: ShiftBody) => boolean = () => true): Promise<ShiftView[]> {
  const list = await drafts(db, tz, f(db`(s.day between ${from}::date and ${to}::date or s.id in (select id from shifts where day between ${from}::date and ${to}::date))`));
  const live = new Map((await published(db, tz, f(db`(s.day between ${from}::date and ${to}::date or s.id = any(${list.map((d) => d.id)}::uuid[]))`))).map((s) => [s.id, s]));
  const out = list.flatMap((d) => {
    const old = live.get(d.id);
    if (!own(d) || (old && !own(old))) return [];
    live.delete(d.id);
    return viewOf(d, d.gone ? 'gone' : old ? 'changed' : 'new', old && !d.gone ? bodyOf(old) : null);
  });
  // Смена, которую черновик перенёс на другой день, стоит уже там.
  return [...[...live.values()].map((s) => viewOf(s)), ...out].filter((s) => s.day >= from && s.day <= to).sort((a, b) => (a.startsAt < b.startsAt ? -1 : a.startsAt > b.startsAt ? 1 : a.id < b.id ? -1 : 1));
}

// ——— Люди и настройка ———

const PERSON = (db: Db) => f(db`u.id, u.name, u.photo_id, u.team_id, u.status = 'active' as active, u.away_from, u.away_until, ${moreAway(db)}, array(select ur.role_id::text from user_roles ur join roles r on r.id = ur.role_id where ur.user_id = u.id order by r.position) as roles`);
/** Люди, чей график виден. Уволенный остаётся в списке, пока за ним в этом периоде стоят смены. */
export async function peopleOf(db: Db, u: SessionUser, range: { from: string; to: string }, teamId: string | null, only: string[] | null = null): Promise<BoardPerson[]> {
  const { see } = await loadRules(db);
  const rows = await db`select ${PERSON(db)} from users u where u.kind = 'person' and ${seesSql(db, u, see)} ${only ? db`and u.id = any(${only}::uuid[])` : db``}
    ${teamId ? db`and (u.team_id in (with recursive t as (select id from teams where id = ${teamId} union select c.id from teams c join t on c.parent_id = t.id) select id from t) or u.id = (select lead_id from teams where id = ${teamId}))` : db``}
    and (u.status = 'active' or exists (select 1 from shifts s where s.user_id = u.id and s.day between ${range.from}::date and ${range.to}::date) or exists (select 1 from shift_drafts s where s.user_id = u.id and not s.gone and s.day between ${range.from}::date and ${range.to}::date))
    order by u.name ${byAlphabet(db)}, u.id`;
  const cant = Map.groupBy(await db<{ user_id: string; day: string; note: string }[]>`select user_id, day, note from shift_wishes where user_id = any(${rows.map((r) => r.id)}::uuid[]) and day between ${range.from}::date and ${range.to}::date`, (w) => w.user_id);
  return rows.map((r) => {
    const manage = plansFor(u, { id: r.id, teamId: r.team_id });
    return {
      id: r.id, name: r.name, photo: r.photo_id, teamId: r.team_id, roleIds: r.roles, active: r.active, away: awayOf(r as unknown as AwayRow), manage,
      cant: manage || r.id === u.id ? Object.fromEntries((cant.get(r.id) ?? []).map((w) => [w.day, w.note])) : {},
    };
  });
}
/** Те же люди для подсчётов: у каждого своя команда и все отделы над ней. */
export async function workersOf(db: Db, people: Pick<BoardPerson, 'id' | 'active' | 'roleIds' | 'teamId' | 'away' | 'cant'>[]): Promise<Map<string, Worker>> {
  const parents = new Map((await db<{ id: string; parent_id: string | null }[]>`select id, parent_id from teams`).map((t) => [t.id, t.parent_id]));
  const up = (teamId: string | null) => {
    const out: string[] = [];
    for (let id = teamId; id && !out.includes(id); id = parents.get(id) ?? null) out.push(id);
    return out;
  };
  return new Map(people.map((p) => [p.id, { id: p.id, active: p.active, roleIds: p.roleIds, teams: up(p.teamId), away: p.away, cant: p.cant }]));
}
/** Все работающие люди без оглядки на права: чтобы проверить обмен и свободную смену. */
export async function allWorkers(db: Db, range: { from: string; to: string }, ids: string[]): Promise<(BoardPerson & { teams: string[] })[]> {
  const rows = await db`select ${PERSON(db)} from users u where u.id = any(${ids}::uuid[])`;
  const people: BoardPerson[] = rows.map((r) => ({ id: r.id, name: r.name, photo: r.photo_id, teamId: r.team_id, roleIds: r.roles, active: r.active, away: awayOf(r as unknown as AwayRow), cant: {}, manage: false }));
  for (const w of await db<{ user_id: string; day: string; note: string }[]>`select user_id, day, note from shift_wishes where user_id = any(${ids}::uuid[]) and day between ${range.from}::date and ${range.to}::date`) people.find((p) => p.id === w.user_id)!.cant[w.day] = w.note;
  const workers = await workersOf(db, people);
  return people.map((p) => ({ ...p, teams: workers.get(p.id)!.teams }));
}

export const toKind = (k: any): ShiftKind => ({ id: k.id, name: k.name, color: k.color, from: cut(k.from_at), to: cut(k.to_at), rest: k.rest });
export const toNeed = (n: any): ShiftNeed => ({ id: n.id, name: n.name, teamId: n.team_id, roleId: n.role_id, days: n.days, from: cut(n.from_at), to: cut(n.to_at), people: n.people });
export async function loadSetup(db: Db): Promise<ShiftSetup> {
  return {
    kinds: (await db`select * from shift_kinds where archived_at is null order by position, created_at, id`).map(toKind),
    needs: (await db`select * from shift_needs where archived_at is null order by position, created_at, id`).map(toNeed),
    rules: await loadRules(db),
  };
}
