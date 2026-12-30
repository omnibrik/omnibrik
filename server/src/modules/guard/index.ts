// Защита данных от своих: пределы просмотров, сигналы и отчёт «Кто что открывал». Файл миграции: 220.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Choices } from '@crm/shared/choices';
import { phrase, tr } from '@crm/shared/i18n';
import { baseGrant, can, isAdmin, leads, SEEN_KINDS, VIEW_KINDS, type SeenKind, type ViewKind } from '@crm/shared/rights';
import { read } from '../../core/read.ts';
import { loadUser, me, need, type SessionUser } from '../../core/access.ts';
import { choiceOf, ruleSays } from '../../core/choices.ts';
import { bad, conflict, forbidden, missing } from '../../core/errors.ts';
import { audit, everySecond, notify } from '../../core/events.ts';
import { companyToday, companyZone } from '../../core/lang.ts';
import type { Db } from '../../db.ts';
import { momentText } from '../engine/time.ts';
import { sendSheets, type Column } from '../finance/common.ts';
import { guardTick } from './alerts.ts';
import { sightTick } from './erase.ts';
import newFields from './fields.ts';
import { clock, logView } from './views.ts';

const uuid = z.guid();
const KINDS = Object.keys(SEEN_KINDS) as [SeenKind, ...SeenKind[]];
/** Сколько записей журнала помещается в один файл. */
const FILE = 50_000;
const look = z.object({
  userId: uuid.optional(), baseId: uuid.optional(), rowId: uuid.optional(), kind: z.enum(KINDS).optional(), from: z.iso.datetime().optional(), to: z.iso.datetime().optional(),
  /** Чем открыто. none: сам человек, any: любой его агент или программа, иначе id подключения. */
  key: z.union([z.enum(['none', 'any']), uuid]).optional(),
});
interface SeenRow {
  at: Date;
  user_id: string;
  person: string;
  kind: SeenKind;
  base_id: string | null;
  base: string | null;
  row_id: string | null;
  no: number | null;
  owner_id: string | null;
  request_id: string | null;
  request_no: number | null;
  field: string | null;
  n: number | null;
  key_id: string | null;
  key_name: string | null;
  key_source: string | null;
}
const viaOf = (x: SeenRow) => (x.key_id ? { id: x.key_id, name: x.key_name ?? tr('удалённое подключение'), agent: x.key_source === 'agent' } : null);

/** Журнал просмотров, свежее сверху. before: at последней полученной записи. */
function seenRows(sql: Db, q: z.infer<typeof look> & { before?: string }, limit: number): Promise<SeenRow[]> {
  const where = sql`${q.userId ? sql`and x.user_id = ${q.userId}` : sql``} ${q.baseId ? sql`and x.base_id = ${q.baseId}` : sql``} ${q.from ? sql`and x.at >= ${q.from}::timestamptz` : sql``}
    ${q.to ? sql`and x.at < ${q.to}::timestamptz` : sql``} ${q.before ? sql`and x.at < ${q.before}::timestamptz` : sql``}
    ${!q.key ? sql`` : q.key === 'none' ? sql`and x.key_id is null` : q.key === 'any' ? sql`and x.key_id is not null` : sql`and x.key_id = ${q.key}`}`;
  // Списки посчитаны по часам, отдельных строк в них не видно: для одной строки они ничего не скажут.
  const lists = q.rowId || (q.kind && q.kind !== 'list') ? sql`` : sql`union all (select x.at, x.user_id, 'list' as kind, x.base_id, null::uuid, null::uuid, null, x.n, x.key_id from view_lists x where true ${where} order by x.at desc limit ${limit})`;
  return sql<SeenRow[]>`with v as (
      (select x.at, x.user_id, x.kind, x.base_id, x.row_id, x.request_id, x.field, x.n, x.key_id from view_log x where ${q.kind === 'list' ? sql`false` : q.kind ? sql`x.kind = ${q.kind}` : sql`true`} ${q.rowId ? sql`and x.row_id = ${q.rowId}` : sql``} ${where} order by x.at desc limit ${limit})
      ${lists})
    select v.*, u.name as person, b.name as base, r.no, r.owner_id, q.no as request_no, k.name as key_name, k.source as key_source
    from v join users u on u.id = v.user_id left join bases b on b.id = v.base_id left join rows r on r.id = v.row_id left join requests q on q.id = v.request_id left join api_keys k on k.id = v.key_id
    order by v.at desc limit ${limit}`;
}

interface Hit {
  id: string;
  user_id: string;
  base_id: string;
  kind: ViewKind;
  day: string;
  hit_at: Date;
  extra: number;
  raised_by: string | null;
  user_name: string;
  base_name: string;
  team_id: string | null;
  used: number;
}
const hits = (db: Db, where: ReturnType<Db>) => db<Hit[]>`select l.*, to_char(l.day, 'YYYY-MM-DD') as day, u.name as user_name, u.team_id, b.name as base_name,
    (select coalesce(sum(c.n), 0)::int from view_counts c where c.user_id = l.user_id and c.base_id = l.base_id and c.kind = l.kind and c.day = l.day) as used
  from view_limits l join users u on u.id = l.user_id join bases b on b.id = l.base_id where ${where} order by l.hit_at desc limit 200`;

export default async function guard(app: FastifyInstance) {
  const { sql } = app;
  everySecond(guardTick);
  everySecond(sightTick);
  await app.register(newFields);

  /** Предел поднимает администратор, а если компания не решила иначе, то и руководитель этого человека. Себе его не поднимает никто. */
  const manages = (u: SessionUser, h: Hit, who: Choices['limitRaise']) => h.user_id !== u.id && (isAdmin(u.access) || (who === 'lead' && leads(u.access, h.team_id)));
  const showHit = async (u: SessionUser, h: Hit, day: string) => {
    const person = await loadUser(sql, h.user_id);
    const max = person ? baseGrant(person.access, h.base_id).limits?.[h.kind] : null;
    return {
      id: h.id, userId: h.user_id, user: h.user_name, baseId: h.base_id, base: h.base_name, kind: h.kind, day: h.day, at: h.hit_at, used: h.used, hour: max?.hour ?? null, dayLimit: max?.day ?? null, extra: h.extra,
      raisedBy: h.raised_by, today: h.day === day, mayRaise: h.day === day && manages(u, h, await choiceOf(sql, 'limitRaise')),
    };
  };
  const openHit = async (u: SessionUser, id: string) => {
    const [h] = await hits(sql, sql`l.id = ${id}`);
    // Руководитель видит запись о своём человеке, даже если поднять предел может только администратор.
    if (!h || !(manages(u, h, 'lead') || can(u.access, 'audit'))) throw missing('Такой записи нет, или она вам не открыта');
    return h;
  };

  app.get('/guard/limits/:id', async (req) => {
    const u = me(req);
    return showHit(u, await openHit(u, read(z.object({ id: uuid }), req.params).id), (await clock(sql)).day);
  });
  app.post('/guard/limits/:id/raise', { config: { fresh: true } }, async (req) => {
    const u = me(req);
    const { extra } = read(z.object({ extra: z.number().int().min(1, 'Напишите, сколько добавить').max(1_000_000) }), req.body);
    const h = await openHit(u, read(z.object({ id: uuid }), req.params).id);
    const who = await choiceOf(sql, 'limitRaise');
    if (!manages(u, h, who)) throw h.user_id === u.id ? forbidden('Свой предел поднять нельзя. Попросите администратора') : ruleSays(u.access, 'limitRaise', who === 'admin' ? 'Предел поднимает только администратор' : 'Предел поднимает руководитель сотрудника или администратор');
    if (h.day !== (await clock(sql)).day) throw conflict('Этот день уже закончился, предел и так начался заново');
    await sql.begin(async (tx) => {
      await tx`update view_limits set extra = extra + ${extra}, raised_by = ${u.id}, raised_at = now() where id = ${h.id}`;
      await audit(tx, { userId: u.id, action: 'raise_limit', entity: 'user', entityId: h.user_id, title: h.user_name, data: { base: h.base_name, kind: h.kind, extra } });
      await notify(tx, [h.user_id], phrase('Предел просмотров базы «{base}» подняли на сегодня. {what}: ещё {n}', { base: h.base_name, what: VIEW_KINDS[h.kind], n: extra }), `/bases/${h.base_id}`, 'guard');
    });
    return { ok: true };
  });

  // ——— «Кто что открывал» ———

  app.get('/guard/log', async (req) => {
    const u = need(req, 'audit');
    /** before: at последней полученной записи, по нему берётся следующая страница. */
    const q = read(look.extend({ before: z.iso.datetime().optional(), limit: z.coerce.number().int().min(1).max(200).default(100) }), req.query);
    await logView(sql, u.id, { kind: 'log' });
    const [recent] = await sql`select 1 from audit_log where user_id = ${u.id} and entity = 'guard' and at > now() - interval '10 minutes' limit 1`;
    if (!recent) await audit(sql, { userId: u.id, action: 'view_log', entity: 'guard', title: tr('Кто что открывал') });
    const list = await seenRows(sql, q, q.limit + 1);
    return {
      more: list.length > q.limit,
      items: list.slice(0, q.limit).map((x) => ({
        at: x.at, userId: x.user_id, person: x.person, kind: x.kind, baseId: x.base_id, base: x.base, rowId: x.row_id, no: x.no, ownerId: x.owner_id, requestId: x.request_id, requestNo: x.request_no, field: x.field, n: x.n, via: viaOf(x),
      })),
    };
  });
  /** Подключения, которые что-то открывали: для отбора. */
  app.get('/guard/keys', async (req) => {
    need(req, 'audit');
    return (await sql`select k.id, k.name, k.source, u.name as owner from api_keys k join users u on u.id = k.user_id
      where exists (select 1 from view_log x where x.key_id = k.id) or exists (select 1 from view_lists x where x.key_id = k.id) order by k.name, k.id limit 500`)
      .map((k) => ({ id: k.id as string, name: k.name as string, agent: k.source === 'agent', owner: k.owner as string }));
  });
  /** Тот же журнал с теми же отборами файлом Excel. Самих значений нет и здесь. */
  app.get('/guard/log/export', async (req, reply) => {
    const u = need(req, 'audit');
    const list = await seenRows(sql, read(look, req.query), FILE);
    await audit(sql, { userId: u.id, action: 'export', entity: 'guard', title: tr('Кто что открывал'), data: { rows: list.length } });
    const owners = new Map((await sql`select id, name from users`).map((x) => [x.id as string, x.name as string]));
    const through = (x: SeenRow) => {
      const via = viaOf(x);
      return via && (via.agent ? tr('ИИ-агент «{name}»', { name: via.name }) : tr('Ключ «{name}»', { name: via.name }));
    };
    const columns: Column<SeenRow>[] = [
      { name: tr('Когда'), width: 20, get: (x) => momentText(x.at, companyZone()) }, { name: tr('Кто'), get: (x) => x.person }, { name: tr('Через что'), width: 28, get: through }, { name: tr('Что делал'), width: 22, get: (x) => SEEN_KINDS[x.kind] },
      { name: tr('База'), get: (x) => x.base }, { name: tr('Строка'), width: 9, get: (x) => x.no }, { name: tr('Заявка'), width: 9, get: (x) => x.request_no }, { name: tr('Поле'), get: (x) => x.field }, { name: tr('Сколько строк'), width: 14, get: (x) => x.n },
      { name: tr('Ответственный'), get: (x) => x.owner_id && owners.get(x.owner_id) },
    ];
    return sendSheets(reply, tr('Кто что открывал {day}', { day: companyToday() }), [{ name: tr('Кто что открывал'), columns, rows: list }]);
  });

  /** Сегодняшний день, сигналы за месяц и пределы, в которые сегодня упёрлись. */
  app.get('/guard/summary', async (req) => {
    const u = need(req, 'audit');
    const { day } = await clock(sql);
    const today = await sql`select c.user_id, u.name, coalesce(sum(c.n) filter (where c.kind = 'list'), 0)::int as list, coalesce(sum(c.n) filter (where c.kind = 'card'), 0)::int as card, coalesce(sum(c.n) filter (where c.kind = 'reveal'), 0)::int as reveal
      from view_counts c join users u on u.id = c.user_id where c.day = ${day}::date group by 1, 2 order by reveal desc, card desc, list desc limit 100`;
    const alerts = await sql`select a.id, a.user_id, u.name, a.reasons, a.at, a.seen_by from view_alerts a join users u on u.id = a.user_id where a.at > now() - interval '30 days' order by a.at desc limit 100`;
    const limits = await hits(sql, sql`l.day = ${day}::date`);
    return {
      today: today.map((x) => ({ userId: x.user_id, person: x.name, list: x.list, card: x.card, reveal: x.reveal })),
      alerts: alerts.map((a) => ({ id: a.id, userId: a.user_id, person: a.name, reasons: a.reasons, at: a.at, seenBy: a.seen_by })),
      limits: await Promise.all(limits.map((h) => showHit(u, h, day))),
    };
  });
  app.post('/guard/alerts/:id/seen', async (req) => {
    const u = need(req, 'audit');
    const [a] = await sql`update view_alerts set seen_by = ${u.id}, seen_at = now() where id = ${read(z.object({ id: uuid }), req.params).id} and user_id <> ${u.id} returning id`;
    if (!a) throw bad('Отметить этот сигнал не вышло: его нет, или он о вас');
    return { ok: true };
  });
}
