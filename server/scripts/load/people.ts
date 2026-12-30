// Сотрудники для нагрузки и их сеансы. Сеанс пишется прямо в базу: вход паролем нарочно медленный и занял бы весь замер.
import { randomUUID } from 'node:crypto';
import { newToken, tokenHash } from '../../src/core/security.ts';
import type { Sql } from '../../src/db.ts';

/** Доля каждой роли среди сотрудников. */
export const PEOPLE: Record<string, number> = { junior: 0.64, lead: 0.1, tester: 0.08, sales: 0.12, finance: 0.03, findir: 0.01, hr: 0.02 };

export interface Visitor {
  id: string;
  role: string;
  cookie: string;
}
export async function enter(sql: Sql, role: string, limit: number): Promise<Visitor[]> {
  const list = await sql<{ id: string }[]>`select u.id from users u join user_roles ur on ur.user_id = u.id join roles r on r.id = ur.role_id and r.key = ${role} where u.login like 'load%' order by u.created_at, u.id limit ${limit}`;
  const out = list.map((u) => ({ id: u.id, role, token: newToken(), session: randomUUID() }));
  await sql`insert into sessions (id, token_hash, user_id, second_at, expires_at, ip, agent)
    select id, decode(hash, 'hex'), who, now(), now() + interval '1 day', '127.0.0.1', 'load' from unnest(${out.map((x) => x.session)}::uuid[], ${out.map((x) => tokenHash(x.token).toString('hex'))}::text[], ${out.map((x) => x.id)}::uuid[]) x(id, hash, who)`;
  return out.map((x) => ({ id: x.id, role, cookie: `crm_session=${x.token}` }));
}

/** Нагрузка портит данные, поэтому работает только с базой, которую для неё и создали. */
export function needLoadBase(): void {
  if (!/^crm_load/.test(process.env.CRM_DB ?? '') || process.env.DATABASE_URL) throw new Error('Задайте CRM_DB: имя базы должно начинаться с crm_load. DATABASE_URL при этом не нужен');
}
