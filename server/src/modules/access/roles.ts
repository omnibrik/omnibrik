import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { COLORS } from '@crm/shared/directory';
import { tr } from '@crm/shared/i18n';
import { isAdmin } from '@crm/shared/rights';
import { byAlphabet } from '../../core/lang.ts';
import { read } from '../../core/read.ts';
import { need, type SessionUser } from '../../core/access.ts';
import { bad, conflict, forbidden, missing } from '../../core/errors.ts';
import { audit, emit } from '../../core/events.ts';
import type { Db } from '../../db.ts';
import { needFresh } from '../auth/session.ts';
import { atomic } from '../engine/run.ts';
import { Limits } from './limits.ts';
import { forgetRole, placesOf } from './places.ts';

const uuid = z.guid('Не найдено');
const one = z.object({ id: uuid });
const look = z.object({
  name: z.string().trim().min(1, 'Напишите название').max(60, 'Слишком длинное название'),
  color: z.enum(COLORS),
  about: z.string().trim().max(500, 'Слишком длинное описание'),
});

export default async function roles(app: FastifyInstance) {
  const { sql } = app;
  const lock = async (tx: Db, id: string, u: SessionUser) => {
    const [r] = await tx<{ id: string; name: string; color: string; about: string; is_admin: boolean }[]>`select id, name, color, about, is_admin from roles where id = ${id} for update`;
    if (!r) throw missing('Такой роли нет');
    if (r.is_admin && !isAdmin(u.access)) throw forbidden('Роль администратора меняет только администратор');
    return r;
  };
  const changed = (tx: Db) => emit(tx, 'push', { userIds: 'all', topic: 'processes' });
  /** Опубликованные процессы и незакрытые заявки, шаги которых поручены этой роли. */
  const usedIn = async (db: Db, id: string) =>
    (await db<{ name: string }[]>`select distinct p.name from processes p join process_versions v on v.process_id = p.id
      where strpos(v.def::text, ${id}) > 0 and ((v.version = p.published and p.archived_at is null)
        or exists (select 1 from requests r where r.process_id = p.id and r.version = v.version and r.status in ('active', 'error'))) order by p.name`).map((p) => p.name);

  app.get('/roles', async (req) => {
    const u = need(req, 'roles', 'users', 'teams');
    const limits = await Limits.load(sql, u);
    const list = await sql`select r.id, r.name, r.color, r.about, r.is_admin, r.watermark, count(u.id) filter (where u.status <> 'dismissed') as people
      from roles r left join user_roles ur on ur.role_id = r.id left join users u on u.id = ur.user_id group by r.id order by r.position, r.name`;
    return list.map((r) => ({ id: r.id, name: r.name, color: r.color, about: r.about, admin: r.is_admin, people: r.people, watermark: r.watermark, hireable: limits.hireable(r.id) }));
  });
  /** Всё, на что можно дать права: конструктору ролей нужны и те объекты, которых сам управляющий ролями не видит. */
  app.get('/roles/objects', async (req) => {
    need(req, 'roles');
    const fields = await sql`select id, base_id, name, type, personal, coalesce((config ->> 'owner')::boolean, false) as owner from fields where archived_at is null order by position, created_at`;
    const [bases, kinds, processes, sections, reports, calculators] = await Promise.all([
      sql`select id, name, icon from bases where archived_at is null order by position, name`,
      sql`select id, name, icon, color from process_kinds where archived_at is null order by position, name`,
      sql`select id, name, icon, kind_id from processes where archived_at is null and not is_block order by name`,
      sql`select id, name, icon from sections where archived_at is null order by position, name`,
      sql`select id, name from reports where archived_at is null order by name`,
      sql`select id, name from calculators where archived_at is null order by position, name`,
    ]);
    return {
      bases: bases.map((b) => ({ id: b.id, name: b.name, icon: b.icon, fields: fields.filter((f) => f.base_id === b.id).map((f) => ({ id: f.id, name: f.name, type: f.type, personal: f.personal, ...(f.owner ? { owner: true } : {}) })) })),
      kinds: [...kinds], processes: processes.map((p) => ({ id: p.id, name: p.name, icon: p.icon, kindId: p.kind_id })), sections: [...sections], reports: [...reports], calculators: [...calculators],
    };
  });
  app.get('/roles/:id', async (req) => {
    const u = need(req, 'roles');
    const { id } = read(one, req.params);
    const limits = await Limits.load(sql, u);
    const [r] = await sql`select id, name, color, about, is_admin, watermark from roles where id = ${id}`;
    if (!r) throw missing('Такой роли нет');
    const grants = await sql`select object, object_id, rights from grants where role_id = ${id}`;
    const people = await sql`select u.id, u.name from users u join user_roles ur on ur.user_id = u.id where ur.role_id = ${id} and u.status <> 'dismissed' order by u.name ${byAlphabet(sql)}`;
    return {
      id: r.id, name: r.name, color: r.color, about: r.about, admin: r.is_admin, watermark: r.watermark, people: [...people], usedIn: await usedIn(sql, id), places: r.is_admin ? [] : await placesOf(sql, id),
      hireable: limits.hireable(id), markable: limits.markable(id),
      grants: grants.map((g) => ({ object: g.object, objectId: g.object_id, rights: g.rights })),
    };
  });

  app.post('/roles', async (req) => {
    const u = need(req, 'roles');
    const b = read(look.partial({ color: true, about: true }).extend({ copyFrom: uuid.nullish() }), req.body);
    return sql.begin(async (tx) => {
      if (b.copyFrom) {
        const [from] = await tx`select is_admin from roles where id = ${b.copyFrom} for share`;
        if (!from) throw missing('Роли, с которой нужно сделать копию, нет');
        if (from.is_admin) throw bad('У администратора полный доступ без списка прав, копировать нечего. Выберите другую роль', { copyFrom: 'Выберите другую роль' });
        if (!(await Limits.load(tx, u)).fits(b.copyFrom)) throw forbidden('У этой роли есть права, которых нет у вас. Скопировать её может администратор');
      }
      const [r] = await tx<{ id: string }[]>`insert into roles (name, color, about, position) values (${b.name}, ${b.color ?? 'slate'}, ${b.about ?? ''}, (select coalesce(max(position), 0) + 1 from roles)) returning id`;
      if (b.copyFrom) await tx`insert into grants (role_id, object, object_id, rights) select ${r.id}, object, object_id, rights from grants where role_id = ${b.copyFrom}`;
      await audit(tx, { userId: u.id, action: 'create', entity: 'role', entityId: r.id, title: b.name, data: b.copyFrom ? { copyFrom: b.copyFrom } : undefined });
      await changed(tx);
      return { id: r.id };
    });
  });
  app.patch('/roles/:id', async (req) => {
    const u = need(req, 'roles');
    const { id } = read(one, req.params);
    const { hireable, watermark, ...b } = read(look.partial().extend({ hireable: z.boolean().optional(), watermark: z.boolean().optional() }), req.body);
    await sql.begin(async (tx) => {
      const { id: _id, is_admin: _admin, ...before } = await lock(tx, id, u);
      if (hireable !== undefined) {
        if (hireable) needFresh(req);
        if (!isAdmin(u.access)) throw forbidden('Разрешить выдачу роли при приёме может только администратор');
        if (hireable && !(await Limits.load(tx, u)).markable(id)) throw bad('Эта роль даёт слишком много: её выдаёт только администратор');
        await tx`update roles set hireable = ${hireable} where id = ${id}`;
      }
      if (watermark !== undefined) await tx`update roles set watermark = ${watermark} where id = ${id}`;
      const next = { ...before, ...b };
      await tx`update roles set name = ${next.name}, color = ${next.color}, about = ${next.about} where id = ${id}`;
      await audit(tx, { userId: u.id, action: 'change', entity: 'role', entityId: id, title: next.name, data: { before, after: { ...b, ...(hireable === undefined ? {} : { hireable }), ...(watermark === undefined ? {} : { watermark }) } } });
      await changed(tx);
    });
    return { ok: true };
  });
  app.put('/roles/order', async (req) => {
    const u = need(req, 'roles');
    const { ids } = read(z.object({ ids: z.array(uuid).max(500) }), req.body);
    await sql.begin(async (tx) => {
      await tx`update roles r set position = x.i from unnest(${ids}::uuid[]) with ordinality x(id, i) where r.id = x.id`;
      await audit(tx, { userId: u.id, action: 'change', entity: 'role', title: tr('Порядок ролей') });
      await changed(tx);
    });
    return { ok: true };
  });
  app.post('/roles/:id/delete', { config: { fresh: true } }, async (req) => {
    const u = need(req, 'roles');
    const { id } = read(one, req.params);
    const { moveTo } = read(z.object({ moveTo: uuid.nullish() }), req.body);
    await atomic(sql, async (tx) => {
      const r = await lock(tx, id, u);
      if (r.is_admin) throw bad('Роль администратора удалить нельзя');
      const used = await usedIn(tx, id);
      // Иначе решения этой роли молча перешли бы к руководителю: например, согласование платежей.
      if (used.length) throw conflict(tr('Роль выполняет шаги в процессах: {list}. Сначала выберите там другую роль и дождитесь начатых заявок', { list: used.map((n) => tr('«{n}»', { n })).join(', ') }));
      const places = await placesOf(tx, id);
      if (places.length) throw conflict(tr('Роль ещё указана здесь: {list}. Сначала выберите там другую роль', { list: places.join(', ') }));
      const [{ n }] = await tx<{ n: number }[]>`select count(*) as n from user_roles ur join users x on x.id = ur.user_id where ur.role_id = ${id} and x.status <> 'dismissed'`;
      if (n && !moveTo) throw bad('Выберите роль, на которую перевести сотрудников', { moveTo: 'Выберите роль' });
      if (moveTo === id) throw bad('Выберите другую роль', { moveTo: 'Выберите другую роль' });
      if (!isAdmin(u.access)) {
        const [mine] = await tx`select 1 from user_roles where role_id = ${id} and user_id = ${u.id}`;
        if (mine) throw forbidden('Это ваша роль. Удалить её может администратор');
        if (moveTo && !(await Limits.load(tx, u)).fits(moveTo)) throw forbidden('У выбранной роли есть права, которых нет у вас. Перевести на неё может администратор');
      }
      if (moveTo) {
        await tx`insert into user_roles (user_id, role_id) select user_id, ${moveTo} from user_roles where role_id = ${id} on conflict do nothing`;
      }
      await tx`delete from user_roles where role_id = ${id}`;
      await tx`update tasks set role_id = ${moveTo ?? null} where role_id = ${id}`;
      await forgetRole(tx, id);
      await tx`delete from roles where id = ${id}`;
      await audit(tx, { userId: u.id, action: 'delete', entity: 'role', entityId: id, title: r.name, data: { moveTo: moveTo ?? null, people: n } });
      await changed(tx);
    });
    return { ok: true };
  });
}
