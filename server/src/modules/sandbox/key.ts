// Подключение ИИ-агента, которому открыта только копия. Токен проверяет рабочая система, а отвечает и работает копия.
import type { FastifyReply, FastifyRequest } from 'fastify';
import { can } from '@crm/shared/rights';
import { tr } from '@crm/shared/i18n';
import type { KeyRights } from '@crm/shared/operations';
import { loadUser } from '../../core/access.ts';
import { AppError, conflict, forbidden } from '../../core/errors.ts';
import type { Sql } from '../../db.ts';
import type { KeyRow, Opened } from '../api/keys.ts';
import { sameSecret } from './inside.ts';
import { forward } from './proxy.ts';
import { INNER } from './runner.ts';
import { loadCopy } from './store.ts';

const CARD = `${INNER}-key`;
type Card = Pick<KeyRow, 'id' | 'name' | 'hint' | 'user_id' | 'owner_id' | 'rights'>;

/** Рабочая система: ключ проверен, дальше отвечает копия. */
export async function agentToCopy(sql: Sql, { key }: Opened, req: FastifyRequest, reply: FastifyReply): Promise<void> {
  const owner = await loadUser(sql, key.owner_id);
  if (!owner || !can(owner.access, 'sandbox')) throw forbidden(tr('Этому подключению открыта только пробная копия, а у сотрудника, который за него отвечает, больше нет права на неё'));
  const copy = await loadCopy(sql);
  if (copy?.status !== 'ready') throw conflict(tr('Этому подключению открыта только пробная копия, а её сейчас нет. Попросите человека создать её: «Настройки», «Пробная копия»'));
  const { full, ...usual } = key.rights;
  // Срок считается по настоящим часам, а не по ускоренным.
  const rights: KeyRights = full && (!full.until || new Date(full.until) > new Date()) ? { ...usual, full: { ...full, until: null } } : usual;
  const card: Card = { id: key.id, name: key.name, hint: key.hint, user_id: key.user_id, owner_id: key.owner_id, rights };
  await forward(sql, copy.db, req, reply, { inner: { [CARD]: Buffer.from(JSON.stringify(card)).toString('base64') }, ...(req.method === 'POST' ? { body: Buffer.from(JSON.stringify(req.body ?? null)) } : {}) });
}

/** Копия: подключение, за которое поручилась рабочая система. Своя строка ключа нужна журналу и просьбам к человеку. */
export async function keyFromLive(sql: Sql, req: FastifyRequest): Promise<KeyRow> {
  const raw = req.headers[CARD];
  if (!sameSecret(req.headers[INNER]) || typeof raw !== 'string') throw new AppError(404, 'missing', 'Такого адреса нет');
  const c = JSON.parse(Buffer.from(raw, 'base64').toString('utf8')) as Card;
  const known = await sql`select 1 from users where id = any(${[c.user_id, c.owner_id]}::uuid[])`;
  if (known.length < new Set([c.user_id, c.owner_id]).size) throw conflict(tr('Сотрудника, от чьего имени работает подключение, в пробной копии нет: он появился позже неё. Попросите человека начать копию заново'));
  const [key] = await sql<KeyRow[]>`insert into api_keys (id, name, hint, source, user_id, owner_id, rights, rate) values (${c.id}, ${c.name}, ${c.hint}, 'agent', ${c.user_id}, ${c.owner_id}, ${sql.json(c.rights as never)}, 100000)
    on conflict (id) do update set name = excluded.name, user_id = excluded.user_id, owner_id = excluded.owner_id, rights = excluded.rights returning *`;
  return key;
}
