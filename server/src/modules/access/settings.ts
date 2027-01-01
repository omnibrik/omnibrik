// Журнал, рабочее время и секреты.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { lang, told, tr } from '@crm/shared/i18n';
import type { HookSign } from '@crm/shared/process';
import { zoneName } from '@crm/shared/zone';
import { companiesOf } from '@crm/shared/rights';
import { read } from '../../core/read.ts';
import { need } from '../../core/access.ts';
import { bad, conflict, missing } from '../../core/errors.ts';
import { audit, emit } from '../../core/events.ts';
import { refreshLang } from '../../core/lang.ts';
import { sealSecret } from '../../core/security.ts';
import { asJson, type Db } from '../../db.ts';
import { badKey } from '../engine/hook/sign.ts';
import { instant, loadWorkdays, nextDate } from '../engine/time.ts';
import { auditSql } from '../finance/journal.ts';
import { addressCover, HIDDEN_NAME } from '../guard/address.ts';

const day = z.iso.date('Укажите дату');
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Укажите время');
const zone = z.string().max(60).transform((tz, ctx) => {
  try {
    return zoneName(tz);
  } catch {
    ctx.addIssue({ code: 'custom', message: 'Такого часового пояса нет' });
    return z.NEVER;
  }
});
const workdays = z.object({
  days: z.array(z.number().int().min(1).max(7)).min(1, 'Выберите хотя бы один рабочий день').transform((d) => [...new Set(d)].sort()),
  from: time, to: time, holidays: z.array(day).max(1000).transform((d) => [...new Set(d)].sort()), timezone: zone,
});

export default async function settings(app: FastifyInstance) {
  const { sql } = app;

  // ——— Рабочее время. Название и логотип: modules/brand.ts ———

  app.get('/settings', async (req) => {
    need(req, 'settings');
    return { workdays: await loadWorkdays(sql) };
  });
  app.put('/settings', async (req) => {
    const u = need(req, 'settings');
    const b = read(z.object({ workdays }), req.body);
    if (b.workdays.from >= b.workdays.to) throw bad('Рабочий день заканчивается раньше, чем начинается', { 'workdays.to': 'Позже начала дня' });
    await sql.begin(async (tx) => {
      const before = await loadWorkdays(tx);
      await tx`insert into settings (key, value) values ('workdays', ${tx.json(b.workdays as never)}) on conflict (key) do update set value = excluded.value`;
      await audit(tx, { userId: u.id, action: 'change', entity: 'settings', title: tr('Рабочее время'), data: { before, after: b.workdays } });
      await emit(tx, 'workdays_changed', {});
      // Обработчик у события один, поэтому расписания модулей и рассылка отчётов узнают о новых часах своими.
      await emit(tx, 'module_hours', {});
      await emit(tx, 'report_hours', {});
    });
    await refreshLang(sql);
    return { ok: true };
  });

  // ——— Секреты: значение сервер не отдаёт никогда ———

  const secretName = z.object({ name: z.string().trim().min(1, 'Напишите имя').max(60, 'Слишком длинное имя') });
  const usedIn = async (db: Db, name: string) =>
    (await db<{ name: string }[]>`select distinct p.name from processes p join process_versions v on v.process_id = p.id
      where v.def @? ${`$.**.secret ? (@ == ${asJson(name)})`}::jsonpath and ((v.version = p.published and p.archived_at is null)
        or exists (select 1 from requests r where r.process_id = p.id and r.version = v.version and r.status in ('active', 'error')))
      union select s.name from rate_sources s where s.secret = ${name} and s.archived_at is null
      union select 'SMS для входа' from settings where key = 'signin' and value -> 'sms' ->> 'secret' = ${name} order by name`).map((p) => p.name);
  app.get('/secrets', async (req) => {
    need(req, 'settings');
    const list = await sql`select s.name, s.created_at, u.name as author from secrets s left join users u on u.id = s.created_by order by s.name`;
    return Promise.all(list.map(async (s) => ({ name: s.name, createdAt: s.created_at, author: s.author, usedIn: await usedIn(sql, s.name) })));
  });
  /** Новый секрет или новое значение старого (replace). */
  app.post('/secrets', async (req) => {
    const u = need(req, 'settings');
    const b = read(secretName.extend({ value: z.string().min(1, 'Вставьте значение').max(10_000, 'Слишком длинное значение'), replace: z.boolean().default(false) }), req.body);
    await sql.begin(async (tx) => {
      const sealed = sealSecret(b.value);
      const [old] = await tx`select 1 from secrets where name = ${b.name} for update`;
      if (old && !b.replace) throw conflict('Секрет с таким именем уже есть. Откройте его и замените значение');
      if (!old && b.replace) throw missing('Такого секрета нет');
      // Процесс уже проверяет этим секретом подпись, и неверно скопированный секрет превратился бы в короткий ключ, который легко подобрать.
      const ways = await tx<{ way: HookSign['way'] }[]>`select distinct d.start -> 'sign' ->> 'way' as way from processes p left join process_versions v on v.process_id = p.id and v.version = p.published, lateral (values (p.draft -> 'start'), (v.def -> 'start')) d(start)
        where p.archived_at is null and d.start ->> 'kind' = 'webhook' and d.start -> 'sign' ->> 'secret' = ${b.name}`;
      const wrong = ways.map((x) => badKey(x.way, b.value)).find((x) => x !== null);
      if (wrong) throw bad(told(wrong), { value: told(wrong) });
      await tx`insert into secrets (name, value, created_by) values (${b.name}, ${sealed}, ${u.id}) on conflict (name) do update set value = excluded.value, created_by = excluded.created_by, created_at = now()`;
      await audit(tx, { userId: u.id, action: old ? 'change' : 'create', entity: 'secret', entityId: b.name, title: b.name });
      await emit(tx, 'push', { userIds: 'all', topic: 'processes' });
    });
    return { ok: true };
  });
  app.post('/secrets/delete', async (req) => {
    const u = need(req, 'settings');
    const { name } = read(secretName, req.body);
    await sql.begin(async (tx) => {
      const used = await usedIn(tx, name);
      if (used.length) throw conflict(tr('Секрет используют: {list}. Сначала уберите его оттуда', { list: used.map((n) => tr('«{n}»', { n })).join(', ') }));
      const gone = await tx`delete from secrets where name = ${name} returning name`;
      if (!gone.length) throw missing('Такого секрета нет');
      await audit(tx, { userId: u.id, action: 'delete', entity: 'secret', entityId: name, title: name });
      await emit(tx, 'push', { userIds: 'all', topic: 'processes' });
    });
    return { ok: true };
  });

  // ——— Журнал ———

  /** before: id последней показанной записи, чтобы новые записи не сдвигали страницы. */
  app.get('/audit', async (req) => {
    const u = need(req, 'audit');
    const q = read(z.object({
      userId: z.guid('Выберите сотрудника').optional(), action: z.string().max(60).optional(), entity: z.string().max(60).optional(), entityId: z.string().max(100).optional(), search: z.string().trim().max(200).optional(),
      from: day.optional(), to: day.optional(), before: z.coerce.number().int().positive().optional(), limit: z.coerce.number().int().min(1).max(200).default(50),
    }), req.query);
    const { timezone } = await loadWorkdays(sql);
    const words = q.search && `%${q.search.replace(/[\\%_]/g, '\\$&')}%`;
    // Диалог безымянного клиента назван его телефоном. Закрытый телефон не открывают ни сама запись, ни поиск по его части.
    const cover = await addressCover(sql, u);
    const veil = <T>(a: { entity: string }, x: T): T => (a.entity === 'dialog' && typeof x === 'string' ? (cover.name(x) as T) : x);
    const list = await sql`select a.id, a.at, a.user_id, a.action, a.entity, a.entity_id, a.title, a.phrase, a.data from audit_log a where ${auditSql(sql, companiesOf(u.access, ['audit']))}
      ${q.userId ? sql`and a.user_id = ${q.userId}` : sql``} ${q.action ? sql`and a.action = ${q.action}` : sql``}
      ${q.entity ? sql`and a.entity = ${q.entity}` : sql``} ${q.entityId ? sql`and a.entity_id = ${q.entityId}` : sql``}
      ${words ? sql`and (a.titles ->> ${lang()} ilike ${words} or a.title ilike ${words}) ${cover.any ? sql`and (a.entity <> 'dialog' or a.title !~ ${HIDDEN_NAME})` : sql``}` : sql``}
      ${q.from ? sql`and a.at >= ${instant(q.from, '00:00', timezone)}` : sql``} ${q.to ? sql`and a.at < ${instant(nextDate(q.to), '00:00', timezone)}` : sql``}
      ${q.before ? sql`and a.id < ${q.before}` : sql``} order by a.id desc limit ${q.limit + 1}`;
    return {
      items: list.slice(0, q.limit).map((a) => ({ id: a.id, at: a.at, userId: a.user_id, action: a.action, entity: a.entity, entityId: a.entity_id, title: veil(a as never, a.phrase ? told(a.phrase) : a.title), data: a.entity === 'dialog' && a.data ? Object.fromEntries(Object.entries(a.data).map(([k, v]) => [k, k === 'from' ? veil(a as never, v) : v])) : a.data })),
      more: list.length > q.limit,
    };
  });
  /** Что встречается в журнале: для списков в фильтре. */
  app.get('/audit/values', async (req) => {
    need(req, 'audit');
    const recent = sql`(select action, entity from audit_log order by id desc limit 20000) a`;
    const [actions, entities] = await Promise.all([sql`select distinct action from ${recent}`, sql`select distinct entity from ${recent}`]);
    return { actions: actions.map((a) => a.action), entities: entities.map((e) => e.entity) };
  });
}
