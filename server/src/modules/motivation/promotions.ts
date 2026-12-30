// Маршруты повышений: условия перехода между уровнями и готовый процесс «Повышение».
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { tr } from '@crm/shared/i18n';
import { mainCurrency } from '@crm/shared/money';
import { conditionText, GROWTH_PERIODS, isShare, METRICS, type GrowthPeriod, type Metric, type PromotionItem, type PromotionRow, type RuleOptions } from '@crm/shared/motivation';
import { can } from '@crm/shared/rights';
import { read } from '../../core/read.ts';
import { need, type SessionUser } from '../../core/access.ts';
import { bad, conflict, missing } from '../../core/errors.ts';
import { audit, emit } from '../../core/events.ts';
import type { Db } from '../../db.ts';
import { addSeed } from '../../seed/processes.ts';
import { toRule } from './growth.ts';
import { changed, id, isMoney, keys, loadGrades, loadOptions, namesOf, number, one, processesOf, title, type Grades } from './rules.ts';

const item = z.object({
  metric: z.enum(keys<Metric>(METRICS)), value: number, as: z.enum(['doer', 'starter']).default('doer'), processes: z.array(id).max(200).default([]), kinds: z.array(id).max(50).default([]), of: z.array(z.string().max(200)).max(50).default([]),
});
const body = z.object({
  /** Не задано: «Джун 1 → Джун 2». */
  name: title(150).optional(), fromId: id, toId: id, match: z.enum(['all', 'any']).default('all'), period: z.enum(keys<GrowthPeriod>(GROWTH_PERIODS)).default('month'), items: z.array(item).max(20),
  /** null: готовый процесс «Повышение». */
  processId: id.nullable().default(null), waitDays: z.coerce.number().int().min(0).max(3650).default(30),
});
type Body = z.infer<typeof body>;

/** Что в условиях не так. Пусто: их можно включать. off: условия пока выключены, и их процесс может быть черновиком. */
export function promotionTroubles(r: Pick<Body, 'fromId' | 'toId' | 'items' | 'processId'>, o: RuleOptions, g: Grades, off = false): Record<string, string> {
  const out: Record<string, string> = {};
  const [from, to] = [r.fromId, r.toId].map((x) => g.grades.find((y) => y.id === x));
  if (!from) out.fromId = tr('Такого уровня больше нет');
  if (!to) out.toId = tr('Такого уровня больше нет');
  else if (from && (from.lineId !== to.lineId || from.id === to.id)) out.toId = tr('Выберите другой уровень этой же линейки');
  if (!r.items.length) out.items = tr('Добавьте хотя бы одно условие');
  for (const x of r.items) {
    const list = processesOf(o, x);
    if (x.processes.some((p) => !o.processes.some((y) => y.id === p)) || x.kinds.some((k) => !o.kinds.some((y) => y.id === k))) out.items = tr('Одного из процессов в условиях больше нет');
    else if (x.of.some((ref) => !(list.length ? list : o.processes).some((p) => p.fields.some((f) => f.id === ref && isMoney(f))))) out.items = tr('Поля с суммой больше нет в процессе');
    else if (isShare(x.metric) ? x.value < 0 || x.value > 100 : x.value <= 0) out.items = isShare(x.metric) ? tr('Доля бывает от 0 до 100 процентов') : tr('Число в условии должно быть больше нуля');
    else if (x.metric !== 'sum' && !isShare(x.metric) && !Number.isInteger(x.value)) out.items = tr('Количество и дни пишут целым числом');
  }
  if (!r.processId) out.processId = tr('Выберите процесс, который решит, повысить ли сотрудника');
  else if (!o.processes.some((p) => p.id === r.processId && (p.promotes || (off && p.promotesLater)))) out.processId = tr('Этот процесс не подходит: он должен быть опубликован, спрашивать в форме сотрудника и уровень и назначать уровень действием «Назначить уровень»');
  return out;
}
const tidy = (x: PromotionItem): PromotionItem => {
  const work = x.metric === 'closed' || x.metric === 'sum';
  return { ...x, as: work ? x.as : 'doer', of: x.metric === 'sum' ? [...new Set(x.of)] : [], processes: x.metric === 'days' ? [] : [...new Set(x.processes)], kinds: x.metric === 'days' ? [] : [...new Set(x.kinds)] };
};

export async function promotionRows(db: Db): Promise<PromotionRow[]> {
  const [options, grades] = await Promise.all([loadOptions(db, true), loadGrades(db)]);
  const names = namesOf(options, grades);
  const main = mainCurrency();
  const rows = await db`select r.*, f.line_id from promotion_rules r join grades f on f.id = r.from_id join grade_lines l on l.id = f.line_id order by r.archived_at nulls first, l.position, f.position, r.created_at`;
  return rows.map((x) => {
    const r = toRule(x);
    const list = r.items.map((i) => conditionText(i, names, main));
    return { ...r, lineId: x.line_id, active: x.active, archived: !!x.archived_at, text: r.match === 'all' ? list.join(tr(' и ')) : list.join(tr(' или ')), broken: Object.values(promotionTroubles(r, options, grades))[0] ?? null };
  });
}

export default async function promotions(app: FastifyInstance) {
  const { sql } = app;
  const fresh = { config: { fresh: true } };

  app.get('/motivation/promotions', async (req) => {
    need(req, 'motivation');
    return promotionRows(sql);
  });

  const check = async (tx: Db, u: SessionUser, b: Body, self: string | null, off = false): Promise<Record<string, unknown>> => {
    const [options, grades] = await Promise.all([loadOptions(tx, can(u.access, 'personal')), loadGrades(tx)]);
    const processId = b.processId ?? options.processes.find((p) => p.key === 'promotion' && p.promotes)?.id ?? null;
    const items = b.items.map(tidy);
    const wrong = promotionTroubles({ ...b, processId, items }, options, grades, off);
    if (Object.keys(wrong).length) throw bad(tr('Проверьте условия: {text}', { text: Object.values(wrong)[0] }), wrong);
    const nameOf = (x: string) => grades.grades.find((g) => g.id === x)!.name;
    const [taken] = await tx`select 1 from promotion_rules where from_id = ${b.fromId} and archived_at is null and id is distinct from ${self}`;
    if (taken) throw bad(tr('Для уровня «{name}» условия уже есть', { name: nameOf(b.fromId) }), { fromId: tr('Поправьте те, что есть') });
    return { name: b.name ?? `${nameOf(b.fromId)} → ${nameOf(b.toId)}`, from_id: b.fromId, to_id: b.toId, match: b.match, period: b.period, items: tx.json(items as never), process_id: processId, wait_days: b.waitDays };
  };
  /** Условия поменялись: кому-то их уже хватает. */
  const recheck = async (tx: Db, fromId: string) => {
    for (const { user_id } of await tx<{ user_id: string }[]>`select c.user_id from current_grades c join users u on u.id = c.user_id and u.status = 'active' where c.grade_id = ${fromId}`) await emit(tx, 'growth_check', { userId: user_id });
  };

  app.post('/motivation/promotions', fresh, async (req) => {
    const u = need(req, 'motivation');
    const b = read(body, req.body);
    return sql.begin(async (tx) => {
      const [r] = await tx<{ id: string; name: string }[]>`insert into promotion_rules ${tx(await check(tx, u, b, null, true))} returning id, name`;
      await audit(tx, { userId: u.id, action: 'create', entity: 'promotion_rule', entityId: r.id, title: r.name, data: { after: b } });
      await changed(tx);
      return { id: r.id };
    });
  });
  app.patch('/motivation/promotions/:id', fresh, async (req) => {
    const u = need(req, 'motivation');
    const { id: ruleId } = read(one, req.params);
    const b = read(body, req.body);
    await sql.begin(async (tx) => {
      const [old] = await tx`select * from promotion_rules where id = ${ruleId} and archived_at is null for update`;
      if (!old) throw missing(tr('Таких условий нет'));
      const [now] = await tx`update promotion_rules set ${tx(await check(tx, u, b, ruleId, !old.active))} where id = ${ruleId} returning name, from_id`;
      await audit(tx, { userId: u.id, action: 'change', entity: 'promotion_rule', entityId: ruleId, title: now.name, data: { before: toRule(old), after: b } });
      if (old.active) await recheck(tx, now.from_id);
      await changed(tx);
    });
    return { ok: true };
  });
  for (const act of ['on', 'off', 'archive', 'restore'] as const)
    app.post(`/motivation/promotions/:id/${act}`, fresh, async (req) => {
      const u = need(req, 'motivation');
      const { id: ruleId } = read(one, req.params);
      await sql.begin(async (tx) => {
        const [r] = await tx`select * from promotion_rules where id = ${ruleId} for update`;
        if (!r || (act !== 'restore' && r.archived_at)) throw missing(tr('Таких условий нет'));
        if (act === 'on' && r.active) return;
        if (act === 'on' || act === 'restore') await check(tx, u, toRule(r), ruleId);
        await tx`update promotion_rules set active = ${act === 'on'}, archived_at = ${act === 'archive' ? tx`now()` : null} where id = ${ruleId}`;
        if (act === 'on') await recheck(tx, r.from_id);
        await audit(tx, { userId: u.id, action: act === 'on' ? 'enable' : act === 'off' ? 'disable' : act, entity: 'promotion_rule', entityId: ruleId, title: r.name });
        await changed(tx);
      });
      return { ok: true };
    });

  /** Систему собрали до появления раздела или из шаблона без кадров: заводит готовый процесс «Повышение». */
  app.post('/motivation/process', async (req) => {
    const u = need(req, 'processes');
    need(req, 'motivation');
    return sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtextextended('motivation:process', 0))`;
      if ((await tx`select 1 from processes where key = 'promotion'`).length) throw conflict(tr('Процесс «Повышение» уже есть. Если он в архиве или не опубликован, верните его в разделе «Процессы»'));
      const processId = await addSeed(tx, 'promotion', u.id);
      await audit(tx, { userId: u.id, action: 'create', entity: 'process', entityId: processId, title: tr('Повышение') });
      await changed(tx, true);
      return { id: processId };
    });
  });
}
