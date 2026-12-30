// Линейки и уровни, история уровней человека, ставка часа по уровню.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { read } from '../../core/read.ts';
import { COLORS } from '@crm/shared/directory';
import { phrase, tr } from '@crm/shared/i18n';
import { mainCurrency, toMajor, toMinor } from '@crm/shared/money';
import type { LinesReply } from '@crm/shared/motivation';
import { isAdmin } from '@crm/shared/rights';
import { need } from '../../core/access.ts';
import { choiceOf } from '../../core/choices.ts';
import { bad, conflict, forbidden, missing } from '../../core/errors.ts';
import { audit, notify } from '../../core/events.ts';
import { hoursSource, type LevelPrice } from '../../core/ledger.ts';
import type { Db } from '../../db.ts';
import { Run } from '../engine/run.ts';
import { loadWorkdays, zoned } from '../engine/time.ts';
import { changed, code, id, number, one, title } from './rules.ts';

/** Всё, что решает судьбу уровня одного человека, идёт по очереди. */
export const holdPerson = (tx: Db, userId: string) => tx`select pg_advisory_xact_lock(hashtextextended(${`growth:${userId}`}, 0))`;

export interface NewGrade {
  userId: string;
  lineId: string;
  /** null: убрать из линейки. */
  gradeId: string | null;
  how: 'hand' | 'process';
  reason: string;
  by: string | null;
  requestId?: string | null;
}
/** Записывает новый уровень в историю. false: он уже такой. */
export async function setGrade(tx: Db, o: NewGrade): Promise<boolean> {
  await holdPerson(tx, o.userId);
  const [person] = await tx<{ name: string }[]>`select name from users where id = ${o.userId} and kind = 'person' and status <> 'dismissed'`;
  if (!person) throw missing(tr('Такого сотрудника нет, или он уже не работает'));
  const [line] = await tx<{ name: string }[]>`select name from grade_lines where id = ${o.lineId} and archived_at is null for share`;
  if (!line) throw missing(tr('Такой линейки уровней нет'));
  const [grade] = o.gradeId ? await tx<{ name: string }[]>`select name from grades where id = ${o.gradeId} and line_id = ${o.lineId} and archived_at is null for share` : [];
  if (o.gradeId && !grade) throw missing(tr('Такого уровня в этой линейке нет'));
  const [now] = await tx<{ grade_id: string | null; name: string | null }[]>`select c.grade_id, g.name from current_grades c left join grades g on g.id = c.grade_id where c.user_id = ${o.userId} and c.line_id = ${o.lineId}`;
  // Процесс владельца мог назначить и не тот уровень, что предлагали: решение всё равно принято.
  await tx`update promotions set status = 'accepted', decided_by = ${o.by}, closed_at = now() where request_id = ${o.requestId ?? null} and line_id = ${o.lineId} and status = 'open'`;
  if ((now?.grade_id ?? null) === o.gradeId) return false;
  // Уровень сменили мимо предложения: решать его больше незачем.
  for (const p of await tx<{ id: string; request_id: string | null }[]>`update promotions set status = 'declined', reason = ${tr('Уровень изменили вручную')}, decided_by = ${o.by}, closed_at = now()
    where user_id = ${o.userId} and line_id = ${o.lineId} and status = 'open' returning id, request_id`) {
    if (!p.request_id) continue;
    const run = await Run.load(tx, p.request_id, o.by);
    if (run.open) await run.close('cancelled', tr('Уровень изменили вручную'));
  }
  await tx`insert into user_grades ${tx({ user_id: o.userId, line_id: o.lineId, grade_id: o.gradeId, how: o.how, reason: o.reason, set_by: o.by, request_id: o.requestId ?? null })}`;
  await audit(tx, { userId: o.by, action: 'change', entity: 'grade', entityId: o.userId, title: person.name, data: { line: line.name, before: now?.name ?? null, after: grade?.name ?? null, reason: o.reason, ...(o.requestId ? { requestId: o.requestId } : {}) } });
  await notify(tx, [o.userId].filter((x) => x !== o.by), grade ? phrase('Ваш новый уровень: «{grade}», {line}', { grade: grade.name, line: line.name }) : phrase('Вы больше не в линейке уровней «{line}»', { line: line.name }), '/motivation', 'growth');
  await changed(tx);
  return true;
}

/** Ставка часа по дням: она меняется и вместе с уровнем человека, и когда её поменяли самому уровню. */
export async function levelPrices(db: Db, userIds: string[]): Promise<Map<string, LevelPrice[]>> {
  const out = new Map<string, LevelPrice[]>();
  if (!userIds.length) return out;
  const { timezone } = await loadWorkdays(db);
  const steps = (await db`select g.user_id, g.line_id, g.grade_id, g.since, l.position from user_grades g join grade_lines l on l.id = g.line_id and l.archived_at is null where g.user_id = any(${userIds}::uuid[]) order by g.since, g.id`)
    .map((s) => ({ userId: s.user_id as string, lineId: s.line_id as string, gradeId: s.grade_id as string | null, day: zoned(s.since, timezone).date, position: s.position as number }));
  const prices = await db<{ grade_id: string; from_day: string; rate: number | null; currency: string | null }[]>`select grade_id, from_day, rate, currency from grade_hours where grade_id = any(${steps.flatMap((s) => s.gradeId ?? [])}::uuid[]) order by from_day`;
  for (const userId of userIds) {
    const own = steps.filter((s) => s.userId === userId);
    const days = [...new Set([...own.map((s) => s.day), ...prices.filter((p) => own.some((s) => s.gradeId === p.grade_id)).map((p) => p.from_day)])].sort();
    const list: LevelPrice[] = [];
    for (const day of days) {
      // Уровней со ставкой часа может быть несколько, по одному в линейке: действует первая линейка по порядку.
      const now = [...Map.groupBy(own.filter((s) => s.day <= day), (s) => s.lineId).values()].map((x) => x.at(-1)!).sort((a, b) => a.position - b.position)
        .map((s) => prices.findLast((p) => p.grade_id === s.gradeId && p.from_day <= day)).find((p) => p?.rate);
      const next = { from: day, price: now?.rate ?? null, currency: now?.rate ? (now.currency ?? mainCurrency()) : null };
      const last = list.at(-1);
      if (last ? last.price !== next.price || last.currency !== next.currency : next.price !== null) list.push(next);
    }
    if (list.length) out.set(userId, list);
  }
  return out;
}

const about = z.string().trim().max(2000).default('');
const lineBody = z.object({ name: title(80), about, roleId: id.nullable().default(null) });
const gradeBody = z.object({ lineId: id, name: title(60), color: z.enum(COLORS).default('slate'), about, hourRate: number.nullable().optional(), hourCurrency: code.nullable().optional() });

export async function linesReply(db: Db): Promise<LinesReply> {
  const { timezone } = await loadWorkdays(db);
  const today = zoned(new Date(), timezone).date;
  const [lines, grades] = await Promise.all([
    db`select l.*, (select count(*) from users u join user_roles ur on ur.user_id = u.id and ur.role_id = l.role_id where u.status = 'active' and u.kind = 'person'
        and not exists (select 1 from current_grades c where c.user_id = u.id and c.line_id = l.id and c.grade_id is not null)) as waiting from grade_lines l order by l.archived_at nulls first, l.position, l.created_at`,
    db`select g.*, h.rate, h.currency, (select count(*) from current_grades c join users u on u.id = c.user_id and u.status <> 'dismissed' where c.grade_id = g.id) as people from grades g
      left join lateral (select rate, currency from grade_hours where grade_id = g.id and from_day <= ${today} order by from_day desc limit 1) h on true order by g.archived_at nulls first, g.position, g.created_at`,
  ]);
  return {
    hours: !!hoursSource(),
    lines: lines.map((l) => ({
      id: l.id, name: l.name, about: l.about, roleId: l.role_id, archived: !!l.archived_at, waiting: Number(l.waiting),
      grades: grades.filter((g) => g.line_id === l.id).map((g) => ({ id: g.id, name: g.name, color: g.color, about: g.about, people: Number(g.people), archived: !!g.archived_at, hourRate: g.rate, hourCurrency: g.rate === null ? null : g.currency })),
    })),
  };
}

export default async function grades(app: FastifyInstance) {
  const { sql } = app;
  const fresh = { config: { fresh: true } };

  app.get('/motivation/lines', async (req) => {
    need(req, 'motivation');
    return linesReply(sql);
  });

  const unique = async (tx: Db, table: 'grade_lines' | 'grades', name: string, self: string | null, lineId?: string) => {
    const [same] = await tx`select 1 from ${tx(table)} where archived_at is null and lower(name) = lower(${name}) and id is distinct from ${self} ${lineId ? tx`and line_id = ${lineId}` : tx``}`;
    if (same) throw bad(tr('Название «{name}» уже занято', { name }), { name: tr('Такое название уже есть') });
  };
  const needRole = async (tx: Db, roleId: string | null | undefined) => {
    if (roleId && !(await tx`select 1 from roles where id = ${roleId}`).length) throw bad(tr('Такой роли нет'), { roleId: tr('Выберите роль') });
  };
  app.post('/motivation/lines', async (req) => {
    const u = need(req, 'motivation');
    const b = read(lineBody, req.body);
    return sql.begin(async (tx) => {
      await unique(tx, 'grade_lines', b.name, null);
      await needRole(tx, b.roleId);
      const [l] = await tx<{ id: string }[]>`insert into grade_lines (name, about, role_id, position) values (${b.name}, ${b.about}, ${b.roleId}, (select coalesce(max(position), -1) + 1 from grade_lines)) returning id`;
      await audit(tx, { userId: u.id, action: 'create', entity: 'grade_line', entityId: l.id, title: b.name });
      await changed(tx, true);
      return { id: l.id };
    });
  });
  app.patch('/motivation/lines/:id', async (req) => {
    const u = need(req, 'motivation');
    const { id: lineId } = read(one, req.params);
    const b = read(lineBody.partial(), req.body);
    await sql.begin(async (tx) => {
      const [old] = await tx`select name, about, role_id from grade_lines where id = ${lineId} and archived_at is null for update`;
      if (!old) throw missing(tr('Такой линейки уровней нет'));
      if (b.name) await unique(tx, 'grade_lines', b.name, lineId);
      await needRole(tx, b.roleId);
      const next = { name: b.name ?? old.name, about: b.about ?? old.about, role_id: b.roleId === undefined ? old.role_id : b.roleId };
      await tx`update grade_lines set ${tx(next)} where id = ${lineId}`;
      await audit(tx, { userId: u.id, action: 'change', entity: 'grade_line', entityId: lineId, title: next.name, data: { before: old, after: next } });
      await changed(tx, true);
    });
    return { ok: true };
  });
  /** Что держится за линейку или уровень: без них правило молча перешло бы на общую ставку. */
  const needUnused = async (tx: Db, gradeIds: string[], lineId: string | null) => {
    const rules = await tx<{ name: string }[]>`select r.name from commission_rules r join commission_rule_versions v on v.rule_id = r.id and v.version = r.version where r.archived_at is null and v.def ->> 'lineId' = ${lineId}`;
    if (rules.length) throw conflict(tr('От этой линейки зависит ставка в правилах: {list}. Сначала поправьте их', { list: rules.map((r) => tr('«{name}»', { name: r.name })).join(', ') }));
    const steps = await tx`select 1 from promotion_rules where archived_at is null and (from_id = any(${gradeIds}::uuid[]) or to_id = any(${gradeIds}::uuid[])) limit 1`;
    if (steps.length) throw conflict(tr('Уровень стоит в условиях повышения. Сначала уберите эти условия'));
  };
  for (const act of ['archive', 'restore'] as const) {
    app.post(`/motivation/lines/:id/${act}`, async (req) => {
      const u = need(req, 'motivation');
      const { id: lineId } = read(one, req.params);
      await sql.begin(async (tx) => {
        const [l] = await tx`select name from grade_lines where id = ${lineId} for update`;
        if (!l) throw missing(tr('Такой линейки уровней нет'));
        if (act === 'restore') await unique(tx, 'grade_lines', l.name, lineId);
        else await needUnused(tx, (await tx<{ id: string }[]>`select id from grades where line_id = ${lineId}`).map((g) => g.id), lineId);
        await tx`update grade_lines set archived_at = ${act === 'archive' ? tx`now()` : null} where id = ${lineId}`;
        await audit(tx, { userId: u.id, action: act, entity: 'grade_line', entityId: lineId, title: l.name });
        await changed(tx, true);
      });
      return { ok: true };
    });
    app.post(`/motivation/grades/:id/${act}`, async (req) => {
      const u = need(req, 'motivation');
      const { id: gradeId } = read(one, req.params);
      await sql.begin(async (tx) => {
        const [g] = await tx`select name, line_id from grades where id = ${gradeId} for update`;
        if (!g) throw missing(tr('Такого уровня нет'));
        if (act === 'restore') await unique(tx, 'grades', g.name, gradeId, g.line_id);
        else {
          const [{ n }] = await tx<{ n: number }[]>`select count(*) as n from current_grades c join users u on u.id = c.user_id and u.status <> 'dismissed' where c.grade_id = ${gradeId}`;
          if (n) throw conflict(tr('На этом уровне {n} {n|человек|человека|человек}. Сначала переведите их на другой', { n: Number(n) }));
          await needUnused(tx, [gradeId], null);
        }
        await tx`update grades set archived_at = ${act === 'archive' ? tx`now()` : null} where id = ${gradeId}`;
        await audit(tx, { userId: u.id, action: act, entity: 'grade', entityId: gradeId, title: g.name });
        await changed(tx, true);
      });
      return { ok: true };
    });
  }
  /** Линейку привязали к роли, когда люди уже работали: ставит их на первый уровень. */
  app.post('/motivation/lines/:id/fill', fresh, async (req) => {
    const u = need(req, 'motivation');
    const { id: lineId } = read(one, req.params);
    return sql.begin(async (tx) => {
      const [first] = await tx<{ id: string; role_id: string | null }[]>`select g.id, l.role_id from grade_lines l join grades g on g.line_id = l.id and g.archived_at is null where l.id = ${lineId} and l.archived_at is null order by g.position, g.created_at limit 1`;
      if (!first) throw missing(tr('В линейке ещё нет уровней'));
      if (!first.role_id) throw conflict(tr('Линейка не привязана к роли'));
      const list = await tx<{ id: string }[]>`select u.id from users u join user_roles ur on ur.user_id = u.id and ur.role_id = ${first.role_id} where u.status = 'active' and u.kind = 'person'
        and not exists (select 1 from current_grades c where c.user_id = u.id and c.line_id = ${lineId} and c.grade_id is not null) order by u.id`;
      for (const x of list) await setGrade(tx, { userId: x.id, lineId, gradeId: first.id, how: 'hand', reason: tr('Первый уровень для всех с этой ролью'), by: u.id });
      return { people: list.length };
    });
  });

  // ——— Уровни ———

  const saveHours = async (tx: Db, gradeId: string, rate: number | null, currency: string | null | undefined) => {
    const own = rate === null ? null : (currency ?? null);
    const cur = own ?? mainCurrency();
    if (rate !== null && !cur) throw bad(tr('Сначала выберите основную валюту: «Финансы», «Настройки»'));
    const minor = rate === null ? null : toMinor(rate, cur);
    if (rate !== null && (rate <= 0 || Math.abs(toMajor(minor!, cur) - rate) > 1e-9)) throw bad(tr('Проверьте ставку часа'), { hourRate: rate <= 0 ? tr('Ставка должна быть больше нуля') : tr('Слишком много знаков после запятой') });
    const { timezone } = await loadWorkdays(tx);
    const today = zoned(new Date(), timezone).date;
    const [now] = await tx`select rate, currency from grade_hours where grade_id = ${gradeId} and from_day <= ${today} order by from_day desc limit 1`;
    if ((now?.rate ?? null) === minor && (now?.currency ?? null) === own) return;
    // Ставка новая с сегодняшнего дня: вчерашние часы стоят столько, сколько стоили.
    await tx`insert into grade_hours (grade_id, from_day, rate, currency) values (${gradeId}, ${today}, ${minor}, ${own}) on conflict (grade_id, from_day) do update set rate = excluded.rate, currency = excluded.currency`;
  };
  app.post('/motivation/grades', fresh, async (req) => {
    const u = need(req, 'motivation');
    const b = read(gradeBody, req.body);
    return sql.begin(async (tx) => {
      if (!(await tx`select 1 from grade_lines where id = ${b.lineId} and archived_at is null for share`).length) throw missing(tr('Такой линейки уровней нет'));
      await unique(tx, 'grades', b.name, null, b.lineId);
      const [g] = await tx<{ id: string }[]>`insert into grades (line_id, name, color, about, position) values (${b.lineId}, ${b.name}, ${b.color}, ${b.about}, (select coalesce(max(position), -1) + 1 from grades)) returning id`;
      if (b.hourRate !== undefined) await saveHours(tx, g.id, b.hourRate, b.hourCurrency);
      await audit(tx, { userId: u.id, action: 'create', entity: 'grade', entityId: g.id, title: b.name });
      await changed(tx, true);
      return { id: g.id };
    });
  });
  app.patch('/motivation/grades/:id', fresh, async (req) => {
    const u = need(req, 'motivation');
    const { id: gradeId } = read(one, req.params);
    const b = read(gradeBody.partial().omit({ lineId: true }), req.body);
    await sql.begin(async (tx) => {
      const [old] = await tx`select name, color, about, line_id from grades where id = ${gradeId} and archived_at is null for update`;
      if (!old) throw missing(tr('Такого уровня нет'));
      if (b.name) await unique(tx, 'grades', b.name, gradeId, old.line_id);
      const next = { name: b.name ?? old.name, color: b.color ?? old.color, about: b.about ?? old.about };
      await tx`update grades set ${tx(next)} where id = ${gradeId}`;
      if (b.hourRate !== undefined) await saveHours(tx, gradeId, b.hourRate, b.hourCurrency);
      await audit(tx, { userId: u.id, action: 'change', entity: 'grade', entityId: gradeId, title: next.name, data: { before: old, after: { ...next, ...(b.hourRate !== undefined ? { hourRate: b.hourRate, hourCurrency: b.hourCurrency } : {}) } } });
      await changed(tx, true);
    });
    return { ok: true };
  });
  /** Порядок уровней: от первого к старшему. Чужие уровни остаются на своих местах. */
  app.put('/motivation/grades/order', async (req) => {
    const u = need(req, 'motivation');
    const { ids } = read(z.object({ ids: z.array(id).min(1).max(500) }), req.body);
    await sql.begin(async (tx) => {
      const rows = await tx<{ id: string; position: number }[]>`select id, position from grades where id = any(${ids}::uuid[]) for update`;
      if (rows.length !== new Set(ids).size) throw missing(tr('Такого уровня нет'));
      const places = rows.map((r) => r.position).sort((a, b) => a - b);
      for (const [i, x] of ids.entries()) await tx`update grades set position = ${places[i]} where id = ${x}`;
      await audit(tx, { userId: u.id, action: 'change', entity: 'grade', title: tr('Порядок уровней') });
      await changed(tx, true);
    });
    return { ok: true };
  });

  /** Уровень вручную: с причиной, она останется в истории. */
  app.post('/motivation/users/:id/grade', fresh, async (req) => {
    const u = need(req, 'motivation');
    const { id: userId } = read(one, req.params);
    const b = read(z.object({ lineId: id, gradeId: id.nullable(), reason: z.string().trim().min(1, 'Напишите причину').max(1000) }), req.body);
    if (userId === u.id && !isAdmin(u.access) && !(await choiceOf(sql, 'gradeSelf'))) throw forbidden(tr('Свой уровень меняет другой человек'));
    await sql.begin((tx) => setGrade(tx, { userId, lineId: b.lineId, gradeId: b.gradeId, how: 'hand', reason: b.reason, by: u.id }));
    return { ok: true };
  });
}
