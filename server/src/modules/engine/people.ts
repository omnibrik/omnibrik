// Кто выполняет шаг и кто его заменяет, если человека нет.
import { mark, tr } from '@crm/shared/i18n';
import type { Executor } from '@crm/shared/process';
import { processGrant, reachOf } from '@crm/shared/rights';
import { loadAccess } from '../../core/access.ts';
import type { Db, Fragment } from '../../db.ts';
import { onShift, type Duty } from '../shifts/duty.ts';

export interface Person {
  id: string;
  name: string;
  active: boolean;
  away: boolean;
  teamId: string | null;
  substituteId: string | null;
  roleIds: string[];
  admin: boolean;
}
export type Assigned = { id: string; /** Почему не тот, кто назначен. */ why: string | null };

export class People {
  list: Map<string, Person>;
  private teams: Map<string, { lead: string | null; parent: string | null }>;
  /** Кто сейчас на смене. Читается, только когда это важно шагу. */
  private duty: Duty | null = null;
  /** Кому достаётся задача, если исполнителя нет: правило компании taskGone. owners: ответственные за процесс заявки. */
  gone: { rule: 'lead' | 'owner' | 'admin'; owners: string[] } = { rule: 'lead', owners: [] };

  constructor(list: Person[], teams: Map<string, { lead: string | null; parent: string | null }>) {
    this.list = new Map(list.map((p) => [p.id, p]));
    this.teams = teams;
  }
  static async load(db: Db, today: string): Promise<People> {
    const users = await db`select u.id, u.name, u.status = 'active' as active, u.team_id, u.substitute_id,
        coalesce(u.away_from <= ${today} and coalesce(u.away_until, 'infinity') >= ${today}, false) as away,
        coalesce(array_agg(r.id) filter (where r.id is not null), '{}') as roles, coalesce(bool_or(r.is_admin), false) as admin
      from users u left join user_roles ur on ur.user_id = u.id left join roles r on r.id = ur.role_id group by u.id order by u.name, u.id`;
    const teams = await db`select id, lead_id, parent_id from teams`;
    return new People(
      users.map((u) => ({ id: u.id, name: u.name, active: u.active, away: u.away, teamId: u.team_id, substituteId: u.substitute_id, roleIds: u.roles, admin: u.admin })),
      new Map(teams.map((t) => [t.id, { lead: t.lead_id, parent: t.parent_id }])),
    );
  }

  async loadShift(db: Db): Promise<void> {
    this.duty ??= await onShift(db);
  }
  onShift = (id: string): boolean => !!this.duty?.on.has(id);
  /** Смена кончилась только что: начатую задачу человек ещё может доделать. */
  finishing = (id: string): boolean => !!this.duty?.finishing.has(id);

  name = (id: string | null | undefined): string | null => (id ? (this.list.get(id)?.name ?? null) : null);
  here = (id: string | null | undefined): boolean => !!id && !!this.list.get(id)?.active && !this.list.get(id)!.away;
  leadOf = (teamId: string | null): string | null => (teamId ? (this.teams.get(teamId)?.lead ?? null) : null);
  /** Команда и все отделы над ней, снизу вверх. */
  up(teamId: string | null): string[] {
    const out: string[] = [];
    for (let id = teamId; id && !out.includes(id); id = this.teams.get(id)?.parent ?? null) out.push(id);
    return out;
  }

  private substitute(id: string): string | null {
    const seen = new Set<string>();
    for (let p = this.list.get(id); p && !seen.has(p.id); p = p.substituteId ? this.list.get(p.substituteId) : undefined) {
      if (this.here(p.id)) return p.id;
      if (!p.active) return null;
      seen.add(p.id);
    }
    return null;
  }
  /** Руководитель команды, потом руководители отделов над ней, потом администратор. Один активный администратор есть всегда. */
  chief(teamId: string | null, except: string[] = []): string | null {
    const free = (id: string | null) => !!id && !except.includes(id) && this.here(id);
    for (const team of this.up(teamId)) {
      const lead = this.leadOf(team);
      if (free(lead)) return lead;
      const second = lead && this.substitute(lead);
      if (second && free(second)) return second;
    }
    return this.admin(except);
  }
  private admin(except: string[]): string | null {
    const admins = [...this.list.values()].filter((p) => p.admin && p.active && !except.includes(p.id));
    return (admins.find((p) => !p.away) ?? admins[0])?.id ?? null;
  }
  /** Кому передать задачу, если нет ни исполнителя, ни заместителя. */
  heir(teamId: string | null, except: string[] = []): string | null {
    if (this.gone.rule === 'owner') {
      const seen = this.gone.owners.map((id) => this.substitute(id)).find((id) => id && !except.includes(id));
      if (seen) return seen;
    }
    return this.gone.rule === 'admin' ? this.admin(except) : this.chief(teamId, except);
  }
  /** Конкретный сотрудник или его замена. */
  stand(id: string | null, teamId: string | null, except: string[] = []): Assigned | null {
    const p = id ? this.list.get(id) : undefined;
    if (p && this.here(p.id) && !except.includes(p.id)) return { id: p.id, why: null };
    if (p?.active && p.away) {
      const second = this.substitute(p.id);
      if (second && !except.includes(second)) return { id: second, why: tr('{name} в отпуске', { name: p.name }) };
    }
    const chief = this.heir(teamId ?? p?.teamId ?? null, except);
    return chief ? { id: chief, why: !p ? tr('исполнитель не указан') : p.active ? tr('{name} в отпуске, заместителя нет', { name: p.name }) : tr('{name} больше не работает', { name: p.name }) } : null;
  }
  /** Среди кого идёт очередь: люди роли, которые сейчас работают, кроме except. Нужна смена: те, кто на смене, а если там никого, то все они. */
  inTurn(who: Extract<Executor, { kind: 'role' }>, teamId: string | null, except: string[] = []): string[] {
    const free = (team: string | null) => this.holders(who.roleId, team).filter((p) => !p.away && !except.includes(p.id));
    const near = who.team === 'request' ? this.up(teamId).find((id) => free(id).length) : undefined;
    const list = free(who.team === 'any' ? null : who.team === 'request' ? (near ?? teamId) : who.team);
    const here = who.shift ? list.filter((p) => this.onShift(p.id)) : [];
    return (here.length ? here : list).map((p) => p.id);
  }
  /** Сотрудники с ролью в команде и во всех командах внутри неё. */
  holders = (roleId: string, teamId: string | null): Person[] =>
    [...this.list.values()].filter((p) => p.active && p.roleIds.includes(roleId) && (!teamId || this.up(p.teamId).includes(teamId)));
}

/** По кругу: тот из ids, кто дольше всех ничего не получал. last: запрос, который отвечает на вопрос, когда сотрудник x.id получил последнее. */
export async function nextInTurn(tx: Db, ids: string[], last: Fragment): Promise<string | null> {
  const [next] = await tx<{ id: string }[]>`select x.id from unnest(${ids}::uuid[]) x(id) left join lateral (${last}) d(at) on true order by d.at nulls first, x.id limit 1`;
  return next?.id ?? null;
}

export type Crew =
  | { kind: 'external'; label: string }
  | {
      kind: 'people'; /** Кто может взять шаг. */ ids: string[]; roleId: string | null; teamId: string | null; why: string | null;
      /** duty: ids это те, кто сейчас на смене; wait: на смене никого, шаг ждёт. Нет значения: смена ни при чём. */
      shift?: 'duty' | 'wait';
    };

/** Почему задача ушла не тому, кому назначена. */
export const NOBODY = mark('на смене никого нет');

/** Все, кто подходит шагу. Пустым список бывает, только когда шаг ждёт смены: иначе в крайнем случае это администратор. */
export function crewOf(people: People, who: Executor | null, o: { starterId: string | null; teamId: string | null; refUser: string | null; /** Команда, которую шаг взял из поля. */ of?: string | null }): Crew {
  if (who?.kind === 'external') return who;
  const one = (a: Assigned | null): Crew => ({ kind: 'people', ids: a ? [a.id] : [], roleId: null, teamId: null, why: a?.why ?? null });
  if (who?.kind === 'role') {
    // В команде заявки такой роли нет: ищем в отделе над ней. Например, один финансист на весь отдел продаж.
    const near = who.team === 'request' ? people.up(o.teamId).find((id) => people.holders(who.roleId, id).length) : undefined;
    const teamId = who.team === 'any' ? null : who.team === 'request' ? (near ?? o.teamId) : who.team;
    const all = people.holders(who.roleId, teamId);
    const free = all.filter((p) => !p.away);
    // Когда роль не у кого даже после смены, ждать нечего: дальше всё как обычно.
    if (who.shift && free.length) {
      const here = free.filter((p) => people.onShift(p.id));
      if (here.length) return { kind: 'people', ids: here.map((p) => p.id), roleId: who.roleId, teamId, why: null, shift: 'duty' };
      if (who.shift === 'wait') return { kind: 'people', ids: [], roleId: who.roleId, teamId, why: null, shift: 'wait' };
      if (who.shift === 'lead') {
        const chief = people.chief(o.teamId ?? teamId);
        return { kind: 'people', ids: chief ? [chief] : [], roleId: who.roleId, teamId, why: NOBODY };
      }
    }
    if (free.length) return { kind: 'people', ids: free.map((p) => p.id), roleId: who.roleId, teamId, why: null };
    for (const p of all) {
      const s = people.stand(p.id, o.teamId);
      if (s?.why === tr('{name} в отпуске', { name: p.name })) return { ...one(s), roleId: who.roleId, teamId } as Crew;
    }
    const chief = people.heir(o.teamId ?? teamId);
    return { kind: 'people', ids: chief ? [chief] : [], roleId: who.roleId, teamId, why: all.length ? tr('все сотрудники с этой ролью в отпуске') : tr('нет сотрудника с этой ролью') };
  }
  if (who?.kind === 'lead') {
    const team = who.of === undefined ? o.teamId : (o.of ?? null);
    const lead = people.leadOf(team);
    return one(lead ? people.stand(lead, team) : { id: people.heir(team ?? o.teamId) ?? '', why: who.of === undefined ? tr('у команды заявки нет руководителя') : team ? tr('у этой команды нет руководителя') : tr('команда не указана') });
  }
  return one(people.stand(who?.kind === 'user' ? who.userId : who?.kind === 'starter' ? o.starterId : o.refUser, o.teamId));
}

/** Кто может менять процесс: им сообщают об ошибках. */
export async function editorsOf(db: Db, process: { id: string; kindId: string }): Promise<string[]> {
  const rights = (object: 'process' | 'kind', id: string) => db`(select (g.rights ->> 'edit')::boolean from grants g where g.role_id = r.id and g.object = ${object} and g.object_id = ${id})`;
  const list = await db<{ id: string }[]>`select distinct u.id from users u join user_roles ur on ur.user_id = u.id join roles r on r.id = ur.role_id
    where u.status = 'active' and (r.is_admin or coalesce(${rights('process', process.id)}, ${rights('kind', process.kindId)}, ${rights('kind', '*')}, false))`;
  return list.map((u) => u.id);
}

/** Кому из списка открыта заявка: ссылку в уведомлении получают только они. */
export async function mayWatch(db: Db, userId: string, teamId: string | null, r: { processId: string; kindId: string; teamId: string | null }): Promise<boolean> {
  const access = await loadAccess(db, userId, teamId);
  const { watch } = processGrant(access, r.processId, r.kindId);
  return watch === 'all' || (watch === 'team' && !!r.teamId && reachOf(access).includes(r.teamId));
}
