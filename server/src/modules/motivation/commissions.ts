// Маршруты комиссий: правила с версиями, проверка на прошлом месяце, начисленное, отмена и повторный расчёт.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { same } from '@crm/shared/config/doc';
import { tr } from '@crm/shared/i18n';
import { mainCurrency } from '@crm/shared/money';
import { commissionPhrase, paidRefusals, rateless, refusalText, type CommissionDef, type CommissionsReply, type RuleOptions, type RuleRow } from '@crm/shared/motivation';
import { can } from '@crm/shared/rights';
import { read } from '../../core/read.ts';
import { companySql, need } from '../../core/access.ts';
import { bad, conflict, missing } from '../../core/errors.ts';
import { audit } from '../../core/events.ts';
import type { Db } from '../../db.ts';
import { loadWorkdays, zoned } from '../engine/time.ts';
import { addMonths, month, needEvery } from '../finance/common.ts';
import { checkMonth } from './check.ts';
import { commissionRows } from './list.ts';
import { reverseCommission, retryCommission } from './pay.ts';
import { changed, checkRule, commissionBody, id, loadGrades, loadOptions, namesOf, one, title, troubles, twice } from './rules.ts';

const PAGE = 100;
const name = title(120);
/** ready: правило включено или его сейчас включат, поэтому проверяется всё. Выключенное сохраняется и без ставки: её впишет тот, кто решает, сколько платить. */
const body = z.object({ name, def: commissionBody, ready: z.boolean().default(false) });

/** Нынешняя версия каждого правила словами и с тем, что в нём сломалось. */
export async function ruleRows(db: Db): Promise<RuleRow[]> {
  const [options, grades, { timezone }] = await Promise.all([loadOptions(db, true), loadGrades(db), loadWorkdays(db)]);
  const names = namesOf(options, grades);
  const today = zoned(new Date(), timezone).date;
  const rows = await db`select r.id, r.name, r.active, r.archived_at, r.version, v.def, s.accrued, s.problems from commission_rules r join commission_rule_versions v on v.rule_id = r.id and v.version = r.version
    left join lateral (select coalesce(sum(c.main_amount) filter (where c.reversed_at is null and date_trunc('month', c.day) = date_trunc('month', ${today}::date)), 0) as accrued, count(*) filter (where c.problem is not null) as problems from commissions c where c.rule_id = r.id) s on true
    order by r.archived_at nulls first, r.position, r.created_at`;
  return rows.map((r) => ({
    id: r.id, name: r.name, active: r.active, archived: !!r.archived_at, version: r.version, def: r.def, text: commissionPhrase(r.def, names, mainCurrency()),
    broken: Object.values(troubles(r.def, options, grades, r.active))[0] ?? null, warn: twice(r.def, options)[0] ?? paidRefusals(r.def, options).map(refusalText)[0] ?? null, rateless: rateless(r.def), accrued: Number(r.accrued), problems: Number(r.problems),
  }));
}

export default async function commissions(app: FastifyInstance) {
  const { sql } = app;
  const fresh = { config: { fresh: true } };

  app.get('/motivation/options', async (req): Promise<RuleOptions> => {
    const u = need(req, 'motivation');
    const options = await loadOptions(sql, can(u.access, 'personal'));
    return { ...options, canAddProcess: can(u.access, 'processes') && !options.processes.some((p) => p.promotes || p.key === 'promotion') };
  });

  // ——— Правила ———

  app.get('/motivation/rules', async (req) => {
    need(req, 'motivation');
    return ruleRows(sql);
  });
  const unique = async (tx: Db, text: string, self: string | null) => {
    const [taken] = await tx`select 1 from commission_rules where archived_at is null and lower(name) = lower(${text}) and id is distinct from ${self}`;
    if (taken) throw bad(tr('Название «{name}» уже занято', { name: text }), { name: tr('Такое название уже есть') });
  };
  const saveVersion = (tx: Db, ruleId: string, version: number, def: CommissionDef, by: string) => tx`insert into commission_rule_versions (rule_id, version, def, created_by) values (${ruleId}, ${version}, ${tx.json(def as never)}, ${by})`;
  const hold = async (tx: Db, ruleId: string, archived = false) => {
    const [r] = await tx`select r.*, v.def from commission_rules r join commission_rule_versions v on v.rule_id = r.id and v.version = r.version where r.id = ${ruleId} for update of r`;
    if (!r || (!archived && r.archived_at)) throw missing(tr('Такого правила нет'));
    return r;
  };

  app.post('/motivation/rules', fresh, async (req) => {
    const u = need(req, 'motivation');
    needEvery(u, 'motivation');
    const b = read(body, req.body);
    return sql.begin(async (tx) => {
      const def = await checkRule(tx, u, b.def, b.ready);
      await unique(tx, b.name, null);
      const [r] = await tx<{ id: string }[]>`insert into commission_rules (name, position) values (${b.name}, (select coalesce(max(position), -1) + 1 from commission_rules)) returning id`;
      await saveVersion(tx, r.id, 1, def, u.id);
      await audit(tx, { userId: u.id, action: 'create', entity: 'commission_rule', entityId: r.id, title: b.name, data: { after: def } });
      await changed(tx);
      return { id: r.id };
    });
  });
  /** Правка включённого правила действует на заявки, начатые после неё: у остальных условия уже известны людям. */
  app.patch('/motivation/rules/:id', fresh, async (req) => {
    const u = need(req, 'motivation');
    needEvery(u, 'motivation');
    const { id: ruleId } = read(one, req.params);
    const b = read(body.partial(), req.body);
    await sql.begin(async (tx) => {
      const old = await hold(tx, ruleId);
      if (b.name) await unique(tx, b.name, ruleId);
      const def = b.def ? await checkRule(tx, u, b.def, b.ready || old.active) : old.def;
      const version = same(def, old.def) ? old.version : old.version + 1;
      if (version > old.version) await saveVersion(tx, ruleId, version, def, u.id);
      await tx`update commission_rules set name = ${b.name ?? old.name}, version = ${version} where id = ${ruleId}`;
      await audit(tx, { userId: u.id, action: 'change', entity: 'commission_rule', entityId: ruleId, title: b.name ?? old.name, data: { version, ...(version > old.version ? { before: old.def, after: def } : { before: old.name, after: b.name }) } });
      await changed(tx);
    });
    return { ok: true };
  });
  for (const act of ['on', 'off', 'archive', 'restore'] as const)
    app.post(`/motivation/rules/:id/${act}`, fresh, async (req) => {
      const u = need(req, 'motivation');
      needEvery(u, 'motivation');
      const { id: ruleId } = read(one, req.params);
      await sql.begin(async (tx) => {
        const r = await hold(tx, ruleId, act === 'restore');
        if (act === 'on') {
          if (r.active) return;
          await checkRule(tx, u, r.def);
          await tx`update commission_rules set active = true, enabled_at = now(), base_version = version where id = ${ruleId}`;
        }
        if (act === 'off') await tx`update commission_rules set active = false where id = ${ruleId}`;
        if (act === 'archive') await tx`update commission_rules set active = false, archived_at = now() where id = ${ruleId}`;
        if (act === 'restore') {
          await unique(tx, r.name, ruleId);
          await tx`update commission_rules set archived_at = null where id = ${ruleId}`;
        }
        await audit(tx, { userId: u.id, action: act === 'on' ? 'enable' : act === 'off' ? 'disable' : act, entity: 'commission_rule', entityId: ruleId, title: r.name });
        await changed(tx);
      });
      return { ok: true };
    });

  /** Порядок решает, по какому правилу платить, если компания выбрала «только по первому в списке». */
  app.put('/motivation/rules/order', fresh, async (req) => {
    const u = need(req, 'motivation');
    needEvery(u, 'motivation');
    const { ids } = read(z.object({ ids: z.array(id).min(1).max(1000) }), req.body);
    await sql.begin(async (tx) => {
      const rows = await tx<{ id: string }[]>`select id from commission_rules order by position, created_at, id for update`;
      const now = rows.map((r) => r.id);
      const moved = [...new Set(ids)];
      if (moved.some((x) => !now.includes(x))) throw missing(tr('Такого правила нет'));
      // Названные занимают те же места, что и были, остальные не двигаются.
      let i = 0;
      const next = now.map((x) => (moved.includes(x) ? moved[i++] : x));
      if (next.every((x, n) => x === now[n])) return;
      await tx`update commission_rules r set position = x.n from (select * from unnest(${next}::uuid[]) with ordinality t(id, n)) x where r.id = x.id`;
      await audit(tx, { userId: u.id, action: 'change', entity: 'commission_rule', title: tr('Порядок правил комиссии') });
      await changed(tx);
    });
    return { ok: true };
  });

  /** Адрес не под /motivation/rules: проверка ничего не меняет, и в истории настройки ей не место. */
  app.post('/motivation/check', async (req) => {
    const u = need(req, 'motivation');
    const b = read(z.object({ def: commissionBody, month: month.optional() }), req.body);
    const def = await checkRule(sql, u, b.def);
    const { timezone } = await loadWorkdays(sql);
    return checkMonth(sql, u, def, b.month ?? addMonths(zoned(new Date(), timezone).date.slice(0, 7), -1));
  });

  // ——— Начисленное ———

  app.get('/motivation/commissions', async (req): Promise<CommissionsReply> => {
    const u = need(req, 'motivation');
    const q = read(z.object({ month: month.optional(), ruleId: id.optional(), userId: id.optional(), problem: z.stringbool().default(false), page: z.coerce.number().int().min(0).max(100_000).default(0) }), req.query);
    const rows = await commissionRows(sql, u, sql`${companySql(sql, u.access, ['motivation'], sql`c.company_id`)} ${q.month ? sql`and date_trunc('month', c.day) = ${`${q.month}-01`}::date` : sql``}
      ${q.ruleId ? sql`and c.rule_id = ${q.ruleId}` : sql``} ${q.userId ? sql`and c.user_id = ${q.userId}` : sql``} ${q.problem ? sql`and c.problem is not null` : sql``}`, { how: true, limit: PAGE + 1, offset: q.page * PAGE });
    return { rows: rows.slice(0, PAGE), more: rows.length > PAGE };
  });
  app.post('/motivation/commissions/:id/reverse', fresh, async (req) => {
    const u = need(req, 'motivation');
    const { id: rowId } = read(one, req.params);
    const { reason } = read(z.object({ reason: z.string().trim().min(1, 'Напишите причину').max(1000) }), req.body);
    await sql.begin((tx) => reverseCommission(tx, u, rowId, reason));
    return { ok: true };
  });
  app.post('/motivation/commissions/:id/retry', fresh, async (req) => {
    const u = need(req, 'motivation');
    const { id: rowId } = read(one, req.params);
    const out = await sql.begin((tx) => retryCommission(tx, u, rowId));
    if (out.problem) throw conflict(tr('Опять не посчиталось: {problem}', { problem: out.problem }));
    return { ok: true };
  });
}
