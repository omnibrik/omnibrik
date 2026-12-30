// Кому открыты объявления и статьи: одно правило для людей, поиска, файлов и ИИ-агента.
import { z } from 'zod';
import type { Audience, Who } from '@crm/shared/company';
import { tr } from '@crm/shared/i18n';
import { upOf } from '@crm/shared/rights';
import type { SessionUser } from '../../core/access.ts';
import { bad } from '../../core/errors.ts';
import { byAlphabet } from '../../core/lang.ts';
import type { Db, Fragment } from '../../db.ts';

export const audienceSchema = z.object({ everyone: z.boolean().default(false), roles: z.array(z.guid()).max(200).default([]), teams: z.array(z.guid()).max(500).default([]) })
  // Когда открыто всем, перечислять нечего: лишние роли потом удивили бы того, кто снимет «всем».
  .transform((a): Audience => (a.everyone ? { everyone: true, roles: [], teams: [] } : { everyone: false, roles: [...new Set(a.roles)], teams: [...new Set(a.teams)] }));

export const whoOf = (u: SessionUser): Who => ({ roleIds: u.roleIds, teamIds: [...new Set([...upOf(u.access), ...(u.access.ledIds ?? [])])] });

export interface Person extends Who {
  id: string;
  name: string;
  /** Есть ли роль администратора. */
  admin: boolean;
  caps: string[];
}
/** Все, кто сейчас работает, с ролями и командами: считать отдельно на каждого было бы запросом на человека. */
export async function everyone(db: Db): Promise<Person[]> {
  const teams = await db<{ id: string; parent_id: string | null; lead_id: string | null }[]>`select id, parent_id, lead_id from teams where archived_at is null`;
  const parent = new Map(teams.map((t) => [t.id, t.parent_id]));
  const above = (id: string | null): string[] => {
    const out: string[] = [];
    for (let x = id; x && parent.has(x) && !out.includes(x); x = parent.get(x) ?? null) out.push(x);
    return out;
  };
  const chains = teams.map((t) => ({ id: t.id, up: above(t.id) }));
  const led = new Map<string, string[]>();
  for (const t of teams) if (t.lead_id) led.set(t.lead_id, [...(led.get(t.lead_id) ?? []), ...chains.filter((c) => c.up.includes(t.id)).map((c) => c.id)]);
  const people = await db`select u.id, u.name, u.team_id, coalesce(array_agg(r.id) filter (where r.id is not null), '{}') as roles, coalesce(bool_or(r.is_admin), false) as admin,
      array(select distinct g.object_id from grants g join user_roles x on x.role_id = g.role_id where x.user_id = u.id and g.object = 'cap') as caps
    from users u left join user_roles ur on ur.user_id = u.id left join roles r on r.id = ur.role_id where u.status = 'active' and u.kind = 'person' group by u.id order by u.name ${byAlphabet(db)}`;
  return people.map((p) => ({ id: p.id, name: p.name, admin: p.admin, caps: p.caps, roleIds: p.roles, teamIds: [...new Set([...above(p.team_id), ...(led.get(p.id) ?? [])])] }));
}

/** Условие для SQL: открыта ли аудитория из этой колонки человеку. */
export const audienceSql = (db: Db, w: Who, column: Fragment): Fragment =>
  db`(${column} -> 'everyone' = 'true' or ${column} -> 'roles' ?| ${w.roleIds} or ${column} -> 'teams' ?| ${w.teamIds})` as unknown as Fragment;

/** Команда в архиве в списке остаётся: людей в ней нет, а выбрать её заново экран не предложит. */
export async function checkAudience(db: Db, a: Audience): Promise<void> {
  const [{ roles, teams }] = await db<{ roles: number; teams: number }[]>`select (select count(*) from roles where id = any(${a.roles}::uuid[])) as roles, (select count(*) from teams where id = any(${a.teams}::uuid[])) as teams`;
  if (roles < a.roles.length) throw bad(tr('Одной из ролей больше нет. Обновите страницу'));
  if (teams < a.teams.length) throw bad(tr('Одной из команд больше нет. Обновите страницу'));
}
