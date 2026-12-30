import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { phrase, tr } from '@crm/shared/i18n';
import { isAdmin, leads } from '@crm/shared/rights';
import { byAlphabet } from '../../core/lang.ts';
import { read } from '../../core/read.ts';
import { need } from '../../core/access.ts';
import { choiceOf, ruleSays } from '../../core/choices.ts';
import { bad, conflict, forbidden, missing } from '../../core/errors.ts';
import { audit, emit, notify } from '../../core/events.ts';
import type { Db } from '../../db.ts';
import { needFresh } from '../auth/session.ts';
import { atomic } from '../engine/run.ts';
import type { Actor } from './limits.ts';
import { teamPlaces } from './places.ts';
import { changeUser } from './staff.ts';

const one = z.object({ id: z.guid('Не найдено') });
const parentId = z.guid('Выберите отдел').nullable();
const name = z.string().trim().min(1, 'Напишите название').max(100, 'Слишком длинное название');
/** Кого перевести вместе с сохранением команды. */
const people = z.array(z.guid('Выберите сотрудника')).max(500, 'За один раз можно перевести до 500 человек').default([]);

interface TeamLine { id: string; name: string; lead_id: string | null; parent_id: string | null; archived_at: Date | null }
export async function lockTeam(tx: Db, id: string): Promise<TeamLine> {
  const [t] = await tx<TeamLine[]>`select id, name, lead_id, parent_id, archived_at from teams where id = ${id} for update`;
  if (!t) throw missing('Такой команды нет');
  return t;
}
/** Сменить руководителя команды. Правила одни и для окна команды, и для нового сотрудника, которого сразу ставят руководить. */
export async function appoint(tx: Db, u: Actor, t: TeamLine, leadId: string | null): Promise<void> {
  if (leadId === t.lead_id) return;
  if (!isAdmin(u.access) && (await choiceOf(tx, 'teamLeads')) === 'admin') throw ruleSays(u.access, 'teamLeads', 'Руководителя команды назначает только администратор');
  if (leadId) {
    // Руководитель видит заявки и строки команды, поэтому назначить себя значило бы расширить себе права.
    if (leadId === u.id && !isAdmin(u.access)) throw forbidden('Назначить себя руководителем команды нельзя, это делает администратор');
    // Замок на человека: пока его назначают, его не уволят.
    const [lead] = await tx`select status from users where id = ${leadId} for no key update`;
    if (lead?.status !== 'active') throw bad('Этот сотрудник не работает', { leadId: 'Выберите другого' });
  }
  await tx`update teams set lead_id = ${leadId} where id = ${t.id}`;
  const team = { team: t.name };
  await notify(tx, [leadId].filter((x): x is string => !!x && x !== u.id), phrase('Вы теперь руководите командой «{team}»: её заявки и решения приходят вам', team));
  await notify(tx, [t.lead_id].filter((x): x is string => !!x && x !== u.id), phrase('Вы больше не руководите командой «{team}»', team));
}

export default async function teams(app: FastifyInstance) {
  const { sql } = app;
  /** Структура меняется по очереди: два одновременных переноса не создадут круг. */
  const queue = (tx: Db) => tx`select pg_advisory_xact_lock(715012)`;
  const needParent = async (tx: Db, id: string, selfId: string | null) => {
    const above = await tx<{ id: string; archived_at: Date | null }[]>`with recursive above as (select id, parent_id, archived_at from teams where id = ${id} union select t.id, t.parent_id, t.archived_at from teams t join above on t.id = above.parent_id)
      select id, archived_at from above`;
    if (!above.some((t) => t.id === id && !t.archived_at)) throw bad('Такого отдела нет или он в архиве', { parentId: 'Выберите другой' });
    if (above.some((t) => t.id === selfId)) throw bad('Отдел нельзя вложить в самого себя или в команду внутри него', { parentId: 'Выберите другой' });
  };
  const changed = (tx: Db) => emit(tx, 'push', { userIds: 'all', topic: 'processes' });
  /** Правила те же, что при переводе из карточки сотрудника. По порядку номеров: два таких перевода сразу не ждут друг друга по кругу. */
  const movePeople = async (tx: Db, u: Actor, id: string, add: string[], remove: string[]) => {
    for (const p of [...new Set([...add, ...remove])].sort()) {
      const to = add.includes(p) ? id : null;
      // Пока окно было открыто, человека могли перевести дальше: из чужой команды его не убираем.
      if (to || (await tx`select 1 from users where id = ${p} and team_id = ${id}`).length) await changeUser(tx, u, p, { teamId: to });
    }
  };

  app.get('/teams', async (req) => {
    need(req, 'teams', 'users', 'roles');
    const list = await sql`select t.id, t.name, t.lead_id, t.parent_id, t.archived_at, count(u.id) filter (where u.status <> 'dismissed') as people from teams t left join users u on u.team_id = t.id
      group by t.id order by t.name ${byAlphabet(sql)}`;
    // «Команда 2» идёт перед «Команда 10».
    return list.map((t) => ({ id: t.id, name: t.name, leadId: t.lead_id, parentId: t.parent_id, archivedAt: t.archived_at, people: t.people })).sort((a, b) => a.name.localeCompare(b.name, 'ru', { numeric: true }));
  });
  app.post('/teams', async (req) => {
    const u = need(req, 'teams');
    const b = read(z.object({ name, parentId: parentId.default(null), add: people }), req.body);
    if (b.add.length) need(req, 'users');
    return atomic(sql, async (tx) => {
      await queue(tx);
      if (b.parentId) await needParent(tx, b.parentId, null);
      const [t] = await tx<{ id: string }[]>`insert into teams (name, parent_id) values (${b.name}, ${b.parentId}) returning id`;
      await audit(tx, { userId: u.id, action: 'create', entity: 'team', entityId: t.id, title: b.name });
      await movePeople(tx, u, t.id, b.add, []);
      await changed(tx);
      return { id: t.id };
    });
  });
  app.patch('/teams/:id', async (req) => {
    const u = need(req, 'teams');
    const { id } = read(one, req.params);
    const { add, remove, ...b } = read(z.object({ name: name.optional(), leadId: z.guid('Выберите сотрудника').nullable().optional(), parentId: parentId.optional(), add: people, remove: people }), req.body);
    if (add.length || remove.length) need(req, 'users');
    // Руководителю открываются заявки, строки и время команды: это выдача прав.
    if (b.leadId !== undefined && (await sql`select 1 from teams where id = ${id} and lead_id is distinct from ${b.leadId}`).length) needFresh(req);
    await atomic(sql, async (tx) => {
      await queue(tx);
      await movePeople(tx, u, id, add, remove);
      const t = await lockTeam(tx, id);
      if (t.archived_at) throw conflict('Команда в архиве. Сначала верните её');
      if (b.parentId) await needParent(tx, b.parentId, id);
      if (b.parentId && !isAdmin(u.access) && leads(u.access, b.parentId) && !leads(u.access, id)) throw forbidden('Взять команду в свой отдел нельзя, это делает администратор');
      const title = b.name ?? t.name;
      await tx`update teams set name = ${title}, parent_id = ${b.parentId === undefined ? t.parent_id : b.parentId} where id = ${id}`;
      if (b.leadId !== undefined) await appoint(tx, u, { ...t, name: title }, b.leadId);
      await audit(tx, { userId: u.id, action: 'change', entity: 'team', entityId: id, title, data: { before: { name: t.name, leadId: t.lead_id, parentId: t.parent_id }, after: b } });
      await changed(tx);
    });
    return { ok: true };
  });
  /** Где команда ещё указана: пока это так, в архив её не убрать. */
  app.get('/teams/:id/places', async (req) => {
    need(req, 'teams');
    const { id } = read(one, req.params);
    if (!(await sql`select 1 from teams where id = ${id}`).length) throw missing('Такой команды нет');
    return { places: await teamPlaces(sql, id) };
  });
  app.post('/teams/:id/archive', async (req) => {
    const u = need(req, 'teams');
    const { id } = read(one, req.params);
    await atomic(sql, async (tx) => {
      await queue(tx);
      const t = await lockTeam(tx, id);
      const inside = await tx<{ name: string }[]>`select name from teams where parent_id = ${id} and archived_at is null order by name`;
      if (inside.length) throw conflict(tr('В отдел входят команды: {list}. Сначала перенесите их', { list: inside.map((x) => x.name).join(', ') }));
      const [{ n }] = await tx<{ n: number }[]>`select count(*) as n from users where team_id = ${id} and status <> 'dismissed'`;
      if (n) throw conflict(tr('В команде ещё {n} {n|человек|человека|человек}. Сначала переведите их в другие команды', { n }));
      const places = await teamPlaces(tx, id);
      if (places.length) throw conflict(tr('Команда ещё указана здесь: {list}. Сначала выберите там другую команду', { list: places.join(', ') }));
      await tx`update teams set archived_at = coalesce(archived_at, now()), lead_id = null where id = ${id}`;
      await audit(tx, { userId: u.id, action: 'archive', entity: 'team', entityId: id, title: t.name });
      await changed(tx);
    });
    return { ok: true };
  });
  app.post('/teams/:id/restore', async (req) => {
    const u = need(req, 'teams');
    const { id } = read(one, req.params);
    await atomic(sql, async (tx) => {
      await queue(tx);
      const t = await lockTeam(tx, id);
      await tx`update teams t set archived_at = null, parent_id = (select p.id from teams p where p.id = t.parent_id and p.archived_at is null) where id = ${id}`;
      await audit(tx, { userId: u.id, action: 'restore', entity: 'team', entityId: id, title: t.name });
      await changed(tx);
    });
    return { ok: true };
  });
}
