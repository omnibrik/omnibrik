// Календарь в телефоне: личная секретная ссылка .ics с моими задачами и датами из баз. Читают её чужие серверы, поэтому в ней только названия и даты,
// а права владельца проверяются при каждом обращении: заблокированному сотруднику ссылка не отвечает.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { kindOf, type FieldDef, type Filter } from '@crm/shared/fields';
import { toIcs, type IcsEvent } from '@crm/shared/ics';
import { mark, tr } from '@crm/shared/i18n';
import { stayFree } from '@crm/shared/slots';
import { isAdmin } from '@crm/shared/rights';
import type { RoleRule } from '@crm/shared/signin';
import { config } from '../../config.ts';
import { loadUser, me, type SessionUser } from '../../core/access.ts';
import { coverRoutes } from '../../core/coverage.ts';
import { AppError, bad, forbidden, missing } from '../../core/errors.ts';
import { audit } from '../../core/events.ts';
import { inLang } from '../../core/lang.ts';
import { read } from '../../core/read.ts';
import { newToken, openSecret, sealSecret, secretPrint } from '../../core/security.ts';
import type { Db, Sql } from '../../db.ts';
import { guard } from '../engine/public.ts';
import { loadBrand } from '../brand.ts';
import { takeViews } from '../guard/views.ts';
import { shiftEvents } from '../shifts/calendar.ts';
import { auditPersonal, openBase, rowsOrder, rowsWhere, titleField, titleOf, type Sight } from './common.ts';

const LINK = mark('Ссылку на свой календарь человек создаёт, меняет и убирает только сам: по ней без пароля видны его дела.');
coverRoutes([{ human: LINK }, 'PUT /calendar', 'POST /calendar/link', 'DELETE /calendar/link']);

/** Прошлое за два месяца и будущее на два года. Старее календарь в телефоне не нужен. */
const PAST = 60;
const FUTURE = 730;
const MOST = 2000;
const day = (shift: number) => new Date(Date.now() + shift * 86_400_000).toISOString().slice(0, 10);

interface CalendarView {
  id: string;
  name: string;
  sight: Sight;
  field: FieldDef;
  filter: Filter | null;
}
/** Виды-календари, которые человек сейчас видит: сам вид, база и поле с датой. */
async function viewsOf(db: Db, u: SessionUser, only?: string[]): Promise<CalendarView[]> {
  const list = await db`select v.id, v.name, v.base_id, v.config from views v join bases b on b.id = v.base_id and b.archived_at is null
    where v.type = 'calendar' and (v.owner_id is null or v.owner_id = ${u.id}) ${only ? db`and v.id = any(${only}::uuid[])` : db``} order by b.position, b.name, v.position, v.created_at`;
  const sights = new Map<string, Sight | null>();
  const out: CalendarView[] = [];
  for (const v of list) {
    if (!sights.has(v.base_id)) sights.set(v.base_id, await openBase(db, u, v.base_id, 'view').catch(() => null));
    const sight = sights.get(v.base_id);
    const field = sight?.fields.find((f) => f.id === v.config.dateField && ['date', 'datetime'].includes(kindOf(f)));
    if (sight && field) out.push({ id: v.id, name: v.name, sight, field, filter: v.config.filter ?? null });
  }
  return out;
}
/** Вход этой роли разрешён только из своей сети, а календарь читает ссылку откуда угодно. */
async function outside(db: Db, u: SessionUser): Promise<boolean> {
  if (isAdmin(u.access)) return false;
  const [s] = await db<{ rules: Partial<Record<string, Partial<RoleRule>>> | null }[]>`select value -> 'rules' as rules from settings where key = 'signin'`;
  return u.roleIds.some((r) => s?.rules?.[r]?.ips?.length);
}
const address = (token: string) => `${config.publicUrl}/api/calendar/${token}.ics`;

async function events(sql: Sql, u: SessionUser, link: { tasks: boolean; shifts: boolean; views: string[] }): Promise<IcsEvent[]> {
  const out: IcsEvent[] = [];
  if (link.shifts) out.push(...(await shiftEvents(sql, u.id, day(-PAST), day(FUTURE), MOST)));
  if (link.tasks) {
    const list = await sql`select t.id, t.title, t.due_at, t.created_at, r.no, p.name from tasks t join requests r on r.id = t.request_id join processes p on p.id = r.process_id
      where t.assignee_id = ${u.id} and t.status = 'open' and t.due_at is not null and r.status in ('active', 'error') order by t.due_at limit ${MOST}`;
    // Срок это момент, к которому нужно успеть, поэтому событие заканчивается вместе с ним.
    for (const t of list) out.push({ uid: `task-${t.id}@crm`, title: t.title, about: tr('Срок задачи. {process}, заявка № {no}', { process: t.name, no: String(t.no) }), url: `${config.publicUrl}/tasks/${t.id}`, at: new Date(t.due_at.getTime() - 30 * 60_000), changed: t.created_at });
  }
  for (const v of await viewsOf(sql, u, link.views)) {
    const { sight: s, field } = v;
    const moment = kindOf(field) === 'datetime';
    const near = (op: 'gte' | 'lt', shift: number) => ({ id: op, field: field.id, op, value: moment ? `${day(shift)}T00:00:00.000Z` : day(shift) }) as const;
    // Бронь на несколько дней видна, пока не кончилась, а не пока не началась.
    const until = field.stay && s.fields.find((f) => f.id === field.stay!.until);
    const lives = until ? { match: 'any' as const, items: [near('gte', -PAST), { id: 'until', field: until.id, op: 'gte' as const, value: day(-PAST) }] } : near('gte', -PAST);
    const filter: Filter = { match: 'all', items: [lives, near('lt', FUTURE), ...(v.filter?.items.length ? [v.filter] : [])] };
    let rows: Record<string, any>[];
    try {
      const { sql: order } = await rowsOrder(sql, s.fields, [{ field: field.id }], undefined, s.open);
      rows = await sql`select r.id, r.no, r.data, r.updated_at from rows r where ${rowsWhere(sql, u, s, { filter })} order by ${order} limit ${MOST}`;
    } catch (e) {
      // В условии вида поле, которое человеку закрыли: такой вид он и в системе не откроет.
      if (e instanceof AppError) continue;
      throw e;
    }
    const { ids } = await takeViews(sql, u, s.base, s.grant, 'list', rows.map((r) => r.id));
    const name = titleField(s.base.titleField, s.fields);
    if (ids.size) await auditPersonal(sql, u, { ...s, fields: [field, ...(until ? [until] : []), ...(name ? [name] : [])] }, 'base', s.base.id, s.base.name);
    for (const r of rows) {
      const value = String(r.data[field.id]);
      if (!ids.has(r.id) || Number.isNaN(Date.parse(value))) continue;
      out.push({ uid: `row-${r.id}-${field.id}@crm`, title: titleOf(s, r as never), about: `${s.base.name}. ${field.name}`, url: `${config.publicUrl}/bases/${s.base.id}?row=${r.id}`, at: moment ? new Date(value) : value.slice(0, 10), ...(until && typeof r.data[until.id] === 'string' ? { free: stayFree(field.stay!.turn, r.data[until.id]) } : {}), changed: r.updated_at });
    }
  }
  return out;
}

export default async function calendar(app: FastifyInstance) {
  const { sql } = app;

  app.get('/calendar', async (req) => {
    const u = me(req);
    const [l] = await sql`select tasks, shifts, views, made_at, read_at from calendar_links where user_id = ${u.id}`;
    const views = await viewsOf(sql, u);
    return {
      on: !!l, madeAt: l?.made_at ?? null, readAt: l?.read_at ?? null, tasks: l?.tasks ?? true, shifts: l?.shifts ?? true, views: ((l?.views ?? []) as string[]).filter((x) => views.some((v) => v.id === x)), closed: await outside(sql, u),
      options: views.map((v) => ({ id: v.id, name: v.name, baseId: v.sight.base.id, base: v.sight.base.name })),
    };
  });
  app.put('/calendar', async (req) => {
    const u = me(req);
    // Без shifts прежний выбор остаётся: так спрашивает вкладка, открытая до обновления.
    const b = read(z.object({ tasks: z.boolean(), shifts: z.boolean().optional(), views: z.array(z.guid()).max(50, 'Не больше 50 календарей') }), req.body);
    const open = await viewsOf(sql, u, b.views);
    if (open.length < new Set(b.views).size) throw bad('Одного из этих календарей больше нет, либо он вам недоступен');
    const [l] = await sql`update calendar_links set tasks = ${b.tasks}, shifts = coalesce(${b.shifts ?? null}::boolean, shifts), views = ${b.views} where user_id = ${u.id} returning 1`;
    if (!l) throw missing('Сначала создайте ссылку');
    return { ok: true };
  });
  /** Показать адрес, а если его ещё нет, создать. fresh: прежний адрес перестаёт работать. */
  app.post('/calendar/link', { config: { fresh: true } }, async (req, reply) => {
    const u = me(req);
    const b = read(z.object({ fresh: z.boolean().default(false), tasks: z.boolean().default(true), shifts: z.boolean().default(true), views: z.array(z.guid()).max(50).default([]) }), req.body ?? {});
    if (await outside(sql, u)) throw forbidden('Вашей роли вход разрешён только из сети компании, а календарь читает ссылку с чужих серверов. Поэтому её нельзя создать');
    reply.header('cache-control', 'no-store');
    return sql.begin(async (tx) => {
      const [old] = await tx<{ value: Buffer }[]>`select value from calendar_links where user_id = ${u.id} for update`;
      if (old && !b.fresh) return { url: address(openSecret(old.value)) };
      const token = newToken();
      const views = (await viewsOf(tx, u, b.views)).map((v) => v.id);
      await tx`insert into calendar_links (user_id, print, value, tasks, shifts, views) values (${u.id}, ${secretPrint(token)}, ${sealSecret(token)}, ${b.tasks}, ${b.shifts}, ${views})
        on conflict (user_id) do update set print = excluded.print, value = excluded.value, made_at = now(), read_at = null`;
      await audit(tx, { userId: u.id, action: old ? 'change' : 'create', entity: 'calendar_link', entityId: u.id, title: u.name });
      return { url: address(token) };
    });
  });
  app.delete('/calendar/link', async (req) => {
    const u = me(req);
    const [l] = await sql`delete from calendar_links where user_id = ${u.id} returning 1`;
    if (l) await audit(sql, { userId: u.id, action: 'delete', entity: 'calendar_link', entityId: u.id, title: u.name });
    return { ok: true };
  });

  /** Без входа: сюда приходит календарь. Неизвестная, заменённая ссылка и ссылка уволенного отвечают одинаково. */
  app.get('/calendar/:token', { config: { public: true }, preHandler: guard('calendar', 300, 30) }, async (req, reply) => {
    const gone = () => missing('Такой ссылки нет');
    const token = /^([\w-]{43})\.ics$/.exec((req.params as { token: string }).token)?.[1];
    if (!token) throw gone();
    const [l] = await sql<{ user_id: string; tasks: boolean; shifts: boolean; views: string[] }[]>`select user_id, tasks, shifts, views from calendar_links where print = ${secretPrint(token)}`;
    const u = l && (await loadUser(sql, l.user_id));
    if (!u || (await outside(sql, u))) throw gone();
    await sql`update calendar_links set read_at = now() where user_id = ${u.id} and (read_at is null or read_at < now() - interval '1 minute')`;
    const brand = await loadBrand(sql);
    const body = await inLang(u.lang, async () => toIcs(brand.name || 'CRM', await events(sql, u, l)));
    return reply.type('text/calendar; charset=utf-8').header('content-disposition', 'inline; filename="calendar.ics"').header('x-content-type-options', 'nosniff').send(body);
  });
}
