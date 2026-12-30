// Маршруты зарплаты: ведомости зарплаты и аванса, начисления, расчётный листок.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { read } from '../../core/read.ts';
import { live, tr } from '@crm/shared/i18n';
import { mainCurrency, formatMoney } from '@crm/shared/money';
import { sumOf } from '@crm/shared/payroll';
import { can, companiesOf, isAdmin, leadMay, leads, leadsFor, ledFor, type Access, type Cap } from '@crm/shared/rights';
import { me, need, needCompany, type SessionUser } from '../../core/access.ts';
import { choiceOf, ruleSays } from '../../core/choices.ts';
import { bad, conflict, forbidden, missing } from '../../core/errors.ts';
import { audit } from '../../core/events.ts';
import { dayNow } from '../../core/day.ts';
import { accrualNote, addAccrual, removeAccrual } from '../../core/ledger.ts';
import type { Db } from '../../db.ts';
import { myDebts } from './advances.ts';
import { amountText, changed, code, day, firstDay, idParam, inCompanies, lastDay, minor, month, monthName, narrow, needEvery, needMain, PAY, pickCompanies, seesPay, sendSheets, type Column } from './common.ts';
import { payerOf } from './companies.ts';
import { settlementsOf } from './dismissal.ts';
import { approvePayroll, attach, buildPayroll, companiesToPay, dropEmpty, findPayroll, freeCount, holdPayroll, isOpen, lateAdvance, loadItems, mayReturn, missingRates, payPayroll, previousMonth, payQueue, payRules, setPayout, sheetName, sumMain, toDraft, toReview, type Item, type Line, type Payroll, type PayRules } from './payroll.ts';
import { sendSlip } from './slip.ts';
import { dateText, nextDate } from '../engine/time.ts';

export const KINDS: Record<Line['kind'], string> = live({ salary: 'Ставка', hours: 'По часам', advance: 'Аванс', base: 'Доплата к ставке', task: 'За задачи', percent: 'Комиссии', bonus: 'Премии', penalty: 'Штрафы' });

/** Правило компании «За какой месяц можно назначить премию или штраф?». */
async function monthOpen(db: Db, m: string): Promise<boolean> {
  const rule = await choiceOf(db, 'bonusMonths');
  return rule === 'open' || m >= (rule === 'last' ? await previousMonth(db) : (await dayNow(db)).slice(0, 7));
}

/** Что человеку видно в ведомости: всё, только итог для выплаты или премии и штрафы своих команд. */
type View = 'all' | 'total' | 'team';
const DETAILS: Cap[] = ['payroll_prepare', 'payroll_approve', 'personal'];
const within = (list: string[] | null, companyId: string) => !list || list.includes(companyId);
/** Право действует в этой компании. */
const has = (u: SessionUser, companyId: string, ...caps: Cap[]) => within(companiesOf(u.access, caps), companyId);
function viewOf(u: SessionUser): View {
  if (seesPay(u)) return 'all';
  if (can(u.access, 'finance_operate')) return 'total';
  if (ledFor(u.access, 'accruals', 'pay').length) return 'team';
  throw forbidden(u.access.ledIds?.length ? 'Ваша роль не открывает начисления команды' : 'Чужие начисления видят финансисты, а руководитель команды только начисления своих людей');
}
/** В одной компании человек готовит зарплату, в другой только платит, а в третьей у него команда. */
const viewIn = (u: SessionUser, companyId: string): View => (has(u, companyId, ...DETAILS) ? 'all' : has(u, companyId, 'finance_operate') ? 'total' : 'team');
const sheetFilter = z.object({ company: z.guid().optional(), kind: z.enum(['salary', 'advance']).default('salary') });
/** Строки ведомости, из которых складывается ставка. */
const WAGE: Line['kind'][] = ['salary', 'hours', 'base'];
/** Руководителю уходит то, что открыла роль. Без окладов нет и итога: по нему легко вычислить ставку. */
const forLead = (a: Access) => (i: Item) => {
  const [pay, accruals] = [leadMay(a, 'pay'), leadMay(a, 'accruals')];
  const lines = i.lines.filter((l) => (WAGE.includes(l.kind) ? pay : accruals));
  return pay ? { ...i, lines } : { ...i, baseFull: null, base: null, days: null, daysTotal: null, slip: null, total: null, main: null, lines };
};

/** rates: показывать ли, по какой ставке посчитана комиссия. */
async function accrualsOf(db: Db, where: { payrollId?: string; userId?: string; free?: boolean }, rates = true) {
  const main = mainCurrency();
  const list = await db`select c.*, ${accrualNote(db, rates)} as note, u.name as author, r.no as request_no, r.title as request_title, p.name as process from accruals c left join users u on u.id = c.created_by left join requests r on r.id = c.request_id left join processes p on p.id = r.process_id
    where true ${where.payrollId ? db`and c.payroll_id = ${where.payrollId}` : db``} ${where.userId ? db`and c.user_id = ${where.userId}` : db``} ${where.free ? db`and c.payroll_id is null` : db``} order by c.date, c.created_at limit 5000`;
  return list.map((a) => ({
    id: a.id as string, userId: a.user_id as string, kind: a.kind as Line['kind'], amount: a.amount as number, currency: (a.currency ?? main) as string, date: a.date as string, comment: a.note as string, author: a.author as string | null, authorId: a.created_by as string | null,
    request: a.request_id ? { id: a.request_id as string, no: Number(a.request_no), title: (a.request_title || a.process) as string } : null,
  }));
}

export default async function payrollRoutes(app: FastifyInstance) {
  const { sql } = app;
  /** caps: право, которое нужно в компании этой ведомости. */
  const act = async (req: FastifyRequest, u: SessionUser, caps: Cap[], fn: (tx: Db, p: Payroll) => Promise<unknown>) => {
    const { id } = read(idParam, req.params);
    return sql.begin(async (tx) => {
      const p = await holdPayroll(tx, id);
      needCompany(u, p.companyId, ...caps);
      return (await fn(tx, p)) ?? { ok: true };
    });
  };
  /** Компании, чьи ведомости человек видит. Руководителю компании не важны: он видит только свою команду. */
  const companiesFor = (u: SessionUser, view: View, companyId?: string): string[] | null => (view === 'team' ? (companyId ? [companyId] : null) : pickCompanies(u, PAY, companyId));

  app.get('/finance/payrolls', async (req) => {
    const u = me(req);
    const view = viewOf(u);
    const q = read(z.object({ company: z.guid().optional() }), req.query);
    const list = await sql<{ id: string; people: number }[]>`select p.id, (select count(*) from payroll_items i where i.payroll_id = p.id ${view === 'team' ? sql`and i.team_id = any(${u.access.ledIds!}::uuid[])` : sql``}) as people from payrolls p
      where ${inCompanies(sql, companiesFor(u, view, q.company), sql`p.company_id`)} order by p.month desc, p.kind desc, p.company_id limit 240`;
    return Promise.all(list.map(async (r) => {
      const p = (await findPayroll(sql, { id: r.id }))!;
      return { id: p.id, month: p.month, kind: p.kind, companyId: p.companyId, status: p.status, people: Number(r.people), total: view === 'team' ? null : sumMain(await loadItems(sql, p)), approvedAt: p.approvedAt, paidAt: p.paidAt };
    }));
  });

  const headOf = (p: Payroll, view: View, names: Map<string, string>) => ({
    id: p.id, status: p.status, rev: p.rev, builders: p.builders.map((id) => names.get(id) ?? ''), approvedBy: p.approvedBy && names.get(p.approvedBy), approvedAt: p.approvedAt, paidAt: p.paidAt, warnings: view === 'all' ? p.warnings : [], rates: view === 'all' ? p.rates : null, requestId: p.requestId,
    operationId: view === 'team' ? null : p.operationId, contributionOps: view === 'team' ? [] : p.contributionOps,
  });
  /** Ведомость одной компании. */
  const sheetOf = async (u: SessionUser, companyId: string, m: string, kind: Payroll['kind'], advance: boolean) => {
    const view = viewIn(u, companyId);
    const p = await findPayroll(sql, { month: m, kind, companyId });
    const may = (c: Cap) => has(u, companyId, c);
    const salary = kind === 'salary';
    const base = {
      month: m, kind, companyId, advance, view, currency: mainCurrency(), payroll: null, people: [], settled: view === 'all' && salary ? await settlementsOf(sql, m, [companyId]) : [], total: null, gaps: [], free: view === 'all' && salary ? await freeCount(sql, m, companyId) : 0,
      can: { build: may('payroll_prepare'), add: salary && (view === 'all' ? may('payroll_prepare') : view === 'team' && leadMay(u.access, 'bonus')) && (await monthOpen(sql, m)), review: false, back: false, approve: false, pay: false }, why: null as string | null,
    };
    if (!p) return base;
    const all = await loadItems(sql, p);
    const team = ledFor(u.access, 'accruals', 'pay');
    const items = view === 'all' ? all : view === 'team' ? all.filter((i) => i.teamId && team.includes(i.teamId)).map(forLead(u.access)) : [];
    const names = new Map((await sql`select id, name from users where id = any(${[...p.builders, ...(p.approvedBy ? [p.approvedBy] : [])]}::uuid[])`).map((x) => [x.id as string, x.name as string]));
    const open = isOpen(p);
    const built = p.builders.includes(u.id) && !(await choiceOf(sql, 'payrollSelf'));
    const [late] = salary ? [] : await sql`select 1 from payrolls p where p.id = ${p.id} and ${lateAdvance(sql)}`;
    if (late) return { ...base, payroll: headOf(p, view, names), people: items, total: view === 'team' ? null : sumMain(all), can: { ...base.can, build: false }, why: tr('Зарплата за этот месяц уже утверждена полностью, поэтому аванс за него не выплатят') };
    return {
      ...base,
      payroll: headOf(p, view, names),
      people: items, total: view === 'team' ? null : sumMain(all), gaps: view === 'all' ? missingRates(all) : [],
      can: { build: open && base.can.build, add: open && base.can.add, review: p.status === 'draft' && may('payroll_prepare'), back: (p.status === 'review' && (may('payroll_prepare') || may('payroll_approve'))) || (p.status === 'approved' && (await mayReturn(sql, u.access, companyId))), approve: p.status === 'review' && may('payroll_approve') && !built, pay: p.status === 'approved' && may('finance_operate') },
      why: p.status === 'review' && may('payroll_approve') && built ? tr('Вы собирали эту ведомость, поэтому утвердить её должен другой сотрудник') : null,
    };
  };
  /** Без company ведомость одна, пока компания одна. Когда их несколько, приходят ведомости каждой и общий итог в основной валюте. */
  app.get('/finance/payrolls/:month', async (req) => {
    const u = me(req);
    const view = viewOf(u);
    const { month: m } = read(z.object({ month }), req.params);
    const q = read(sheetFilter, req.query);
    const only = companiesFor(u, view, q.company);
    const companies = await sql<{ id: string }[]>`select id from companies c where ${inCompanies(sql, only, sql`c.id`)} and (c.archived_at is null or ${!!q.company} or exists (select 1 from payrolls p where p.company_id = c.id and p.month = ${firstDay(m)} and p.kind = ${q.kind})) order by c.main desc, c.position, c.name`;
    if (!companies.length) throw missing('Такой компании нет');
    const advance = (await payRules(sql)).advance.mode !== 'off';
    const sheets = await Promise.all(companies.map((c) => sheetOf(u, c.id, m, q.kind, advance)));
    if (sheets.length === 1) return { ...sheets[0], sheets: null };
    const totals = sheets.filter((s) => s.payroll && s.view !== 'team').map((s) => s.total);
    return { month: m, kind: q.kind, companyId: null, advance, view, currency: mainCurrency(), sheets, total: !totals.length || totals.includes(null) ? null : totals.reduce<number>((a, b) => a + b!, 0), gaps: [...new Set(sheets.flatMap((s) => s.gaps))] };
  });

  /** Отдельные начисления человека. Своё сотрудник видит, когда ведомость утверждена. */
  app.get('/finance/payrolls/:id/people/:userId', async (req) => {
    const u = me(req);
    const q = read(z.object({ id: z.guid(), userId: z.guid() }), req.params);
    const p = await findPayroll(sql, { id: q.id });
    const item = p && (await loadItems(sql, p)).find((i) => i.userId === q.userId);
    const all = !!p && has(u, p.companyId, ...DETAILS);
    const mine = q.userId === u.id && !!p && !isOpen(p);
    const lead = !!item?.teamId && ledFor(u.access, 'accruals', 'pay').includes(item.teamId);
    const pay = lead && leadMay(u.access, 'pay');
    // Одинаковый ответ: по нему не узнать, есть ли человек в ведомости.
    if (!all && !mine && !lead) throw p || !seesPay(u) ? forbidden('Чужой расчётный лист посмотреть нельзя') : missing('Этого сотрудника в ведомости нет');
    if (!p || !item) throw missing('Этого сотрудника в ведомости нет');
    const accruals = (await accrualsOf(sql, { payrollId: p.id, userId: q.userId }, all || mine || leadMay(u.access, 'rates'))).filter((a) => all || mine || (a.kind === 'base' ? pay : leadMay(u.access, 'accruals')));
    if (all || pay) await auditView(sql, u, q.userId);
    return { month: p.month, kind: p.kind, companyId: p.companyId, status: p.status, item: all || mine ? item : forLead(u.access)(item), accruals: accruals.map((a) => ({ ...a, mayRemove: isOpen(p) && !a.request && mayRemove(u, a, item.teamId, p.companyId) })) };
  });
  const mayRemove = (u: SessionUser, a: { authorId: string | null; userId: string }, teamId: string | null, companyId: string) => has(u, companyId, 'payroll_prepare') || (a.authorId === u.id && a.userId !== u.id && leadsFor(u.access, teamId, 'bonus'));

  /** Листок в PDF. Своё сотрудник скачивает, когда ведомость утверждена. */
  app.get('/finance/mine/:id/slip', async (req, reply) => {
    const u = me(req);
    const { id } = read(idParam, req.params);
    const p = await findPayroll(sql, { id });
    if (!p || isOpen(p)) throw missing('Такого расчётного листка нет');
    return sendSlip(sql, reply, p, u.id);
  });
  app.get('/finance/payrolls/:id/people/:userId/slip', async (req, reply) => {
    const u = need(req, ...DETAILS);
    const q = read(z.object({ id: z.guid(), userId: z.guid() }), req.params);
    const p = await findPayroll(sql, { id: q.id });
    if (!p) throw missing('Такой ведомости нет');
    needCompany(u, p.companyId, ...DETAILS);
    await auditView(sql, u, q.userId);
    return sendSlip(sql, reply, p, q.userId);
  });
  /** Просмотр чужой зарплаты попадает в журнал, не чаще раза в 10 минут на человека. */
  const auditView = async (db: Db, u: SessionUser, userId: string) => {
    if (userId === u.id) return;
    const [seen] = await db`select 1 from audit_log where user_id = ${u.id} and action = 'view_personal' and entity = 'payroll' and entity_id = ${userId} and at > now() - interval '10 minutes'`;
    if (!seen) await audit(db, { userId: u.id, action: 'view_personal', entity: 'payroll', entityId: userId, title: (await db`select name from users where id = ${userId}`)[0]?.name ?? '' });
  };

  // ——— Правила зарплаты ———

  app.get('/finance/payroll-settings', async (req) => {
    need(req, 'finance_settings', 'payroll_prepare', 'payroll_approve');
    return payRules(sql);
  });
  app.put('/finance/payroll-settings', async (req) => {
    const u = need(req, 'finance_settings');
    needEvery(u, 'finance_settings');
    const b = read(z.object({
      finalPay: z.enum(['separate', 'payroll']),
      advance: z.object({ mode: z.enum(['off', 'percent', 'fixed', 'days']), percent: z.number('Напишите процент').min(1, 'От 1 до 100').max(100, 'От 1 до 100'), amount: amountText, currency: code.nullable(), day: z.number('Напишите число месяца').int().min(1, 'От 1 до 27').max(27, 'От 1 до 27') }).partial(),
    }).partial(), req.body);
    await sql.begin(async (tx) => {
      await payQueue(tx);
      const before = await payRules(tx);
      const next: PayRules = { finalPay: b.finalPay ?? before.finalPay, advance: before.advance };
      if (b.advance) {
        const { amount, ...rest } = b.advance;
        const currency = rest.currency === undefined ? before.advance.currency : rest.currency;
        if (amount === undefined && currency !== before.advance.currency && before.advance.amount) throw bad('Вместе с валютой укажите сумму заново', { amount: 'Сумма была в другой валюте' });
        next.advance = { ...before.advance, ...rest, currency, amount: amount === undefined ? before.advance.amount : minor(amount, currency ?? needMain(), 'amount', { zero: true }) };
        if (next.advance.mode === 'fixed' && !next.advance.amount) throw bad('Напишите сумму аванса', { amount: 'Сколько платить каждому' });
        if (next.advance.mode === 'fixed') next.advance.currency = currency ?? needMain();
      }
      await tx`insert into settings (key, value) values ('payroll', ${tx.json(next as never)}) on conflict (key) do update set value = settings.value || excluded.value`;
      await audit(tx, { userId: u.id, action: 'change', entity: 'settings', title: tr('Правила зарплаты'), data: { before, after: next } });
      await changed(tx);
    });
    return { ok: true };
  });

  // ——— Сборка и переходы ———

  /** Без company собирает ведомости всех компаний, где есть кому платить и ведомости ещё нет. */
  app.post('/finance/payrolls', async (req) => {
    const u = need(req, 'payroll_prepare');
    const b = read(sheetFilter.extend({ month }), req.body);
    const only = pickCompanies(u, ['payroll_prepare'], b.company);
    return sql.begin(async (tx) => {
      let list = only?.length === 1 ? only : [];
      if (!list.length) {
        const paid = await companiesToPay(tx, b.month, only);
        const have = new Set((await tx<{ company_id: string }[]>`select company_id from payrolls where month = ${firstDay(b.month)} and kind = ${b.kind}`).map((p) => p.company_id));
        const [main] = await tx<{ id: string }[]>`select id from companies where ${inCompanies(tx, only, tx`id`)} order by main desc limit 1`;
        const left = paid.filter((id) => !have.has(id));
        list = left.length ? left : [main.id];
      }
      const ids: string[] = [];
      for (const companyId of list) ids.push((await buildPayroll(tx, b.month, u.id, { kind: b.kind, companyId })).id);
      return { id: ids[0], ids };
    });
  });
  app.post('/finance/payrolls/:id/rebuild', async (req) => {
    const u = need(req, 'payroll_prepare');
    return act(req, u, ['payroll_prepare'], async (tx, p) => void (await buildPayroll(tx, p.month, u.id, { existing: 'rebuild', kind: p.kind, companyId: p.companyId })));
  });
  app.post('/finance/payrolls/:id/review', async (req) => {
    const u = need(req, 'payroll_prepare');
    return act(req, u, ['payroll_prepare'], (tx, p) => toReview(tx, p, u.id));
  });
  app.post('/finance/payrolls/:id/back', async (req) => {
    const u = need(req, 'payroll_prepare', 'payroll_approve');
    const b = read(z.object({ comment: z.string().trim().min(1, 'Напишите, что поправить').max(1000) }), req.body);
    return act(req, u, ['payroll_prepare', 'payroll_approve'], (tx, p) => toDraft(tx, p, u.id, b.comment));
  });
  app.post('/finance/payrolls/:id/approve', { config: { fresh: true } }, async (req) => {
    const u = need(req, 'payroll_approve');
    const b = read(z.object({ rev: z.number().int() }), req.body);
    return act(req, u, ['payroll_approve'], async (tx, p) => {
      if (p.status === 'review' && p.rev !== b.rev) throw conflict('Ведомость изменилась, пока вы её смотрели. Проверьте суммы ещё раз');
      await approvePayroll(tx, p, u.id);
    });
  });
  app.post('/finance/payrolls/:id/pay', { config: { fresh: true } }, async (req) => {
    const u = need(req, 'finance_operate');
    const b = read(z.object({ accountId: z.guid('Выберите счёт'), date: day.optional() }), req.body);
    // У бухгалтера на часах может быть уже завтра, если он далеко от компании.
    if (b.date && b.date > nextDate(await dayNow(sql))) throw bad('Дата ещё не наступила', { date: 'Дата ещё не наступила' });
    return act(req, u, ['finance_operate'], async (tx, p) => ({ operationId: await payPayroll(tx, p, { ...b, userId: u.id }) }));
  });
  /** Валюта выплаты человеку. У аванса ещё сумма: null возвращает её к правилу. */
  app.put('/finance/payrolls/:id/people/:userId', async (req) => {
    const u = need(req, 'payroll_prepare');
    const q = read(z.object({ id: z.guid(), userId: z.guid() }), req.params);
    const b = read(z.object({ currency: code.optional(), amount: amountText.nullable().optional() }).refine((x) => x.currency !== undefined || x.amount !== undefined, 'Выберите, что изменить'), req.body);
    return act(req, u, ['payroll_prepare'], async (tx, p) => {
      const [item] = await tx<{ currency: string }[]>`select currency from payroll_items where payroll_id = ${p.id} and user_id = ${q.userId}`;
      const manual = b.amount === undefined || b.amount === null ? b.amount : minor(b.amount, b.currency ?? item?.currency ?? null, 'amount', { zero: true });
      await setPayout(tx, p, q.userId, { currency: b.currency, manual });
      await audit(tx, { userId: u.id, action: 'change', entity: 'payroll', entityId: p.id, title: sheetName(p), data: { userId: q.userId, ...b } });
      await changed(tx);
    });
  });

  // ——— Премии, штрафы, проценты ———

  app.post('/finance/accruals', async (req) => {
    const u = me(req);
    const b = read(z.object({ userId: z.guid(), kind: z.enum(['bonus', 'penalty', 'percent', 'task']), amount: amountText, currency: code.nullish(), month, comment: z.string().trim().min(1, 'Напишите, за что').max(500) }), req.body);
    const currency = b.currency ?? needMain();
    const amount = minor(b.amount, currency);
    const today = await dayNow(sql);
    if (firstDay(b.month) > today) throw bad('Этот месяц ещё не начался');
    return sql.begin(async (tx) => {
      await payQueue(tx);
      const [person] = await tx`select name, team_id from users where id = ${b.userId}`;
      const companyId = person ? await payerOf(tx, b.userId, b.month) : null;
      const prepare = companyId ? has(u, companyId, 'payroll_prepare') : can(u.access, 'payroll_prepare');
      if (!prepare && !(person && leads(u.access, person.team_id))) throw forbidden('Начислять можно только своей команде');
      if (!prepare && !leadMay(u.access, 'bonus')) throw forbidden('Ваша роль не разрешает назначать премии и штрафы');
      if (b.userId === u.id) {
        const who = await choiceOf(tx, 'bonusSelf');
        if (prepare ? who === 'nobody' : who !== 'lead') throw ruleSays(u.access, 'bonusSelf', prepare ? 'Себе начислить нельзя, это делает другой человек' : 'Себе начислить нельзя, это делает финансист');
      }
      if (!(await monthOpen(tx, b.month))) throw ruleSays(u.access, 'bonusMonths', (await choiceOf(tx, 'bonusMonths')) === 'last' ? 'Премии и штрафы назначают только за этот и за прошлый месяц' : 'Премии и штрафы назначают только за этот месяц');
      if (!person) throw missing('Такого сотрудника нет');
      const p = await findPayroll(tx, { month: b.month, companyId: companyId! }, true);
      const date = today < lastDay(b.month) ? today : lastDay(b.month);
      if (p && !isOpen(p)) throw conflict(tr('Ведомость за {month} уже утверждена. Начислите в следующем месяце', { month: monthName(b.month) }));
      const id = await addAccrual(tx, { userId: b.userId, kind: b.kind, amount: b.kind === 'penalty' ? -amount : amount, currency, date, comment: b.comment, createdBy: u.id });
      if (p) await attach(tx, p, id, b.userId);
      await audit(tx, { userId: u.id, action: 'create', entity: 'accrual', entityId: id, title: `${KINDS[b.kind]}: ${person.name}`, data: { amount: formatMoney(amount, currency), comment: b.comment, month: b.month } });
      await changed(tx);
      return { id };
    });
  });
  app.delete('/finance/accruals/:id', async (req) => {
    const u = me(req);
    const { id } = read(idParam, req.params);
    await sql.begin(async (tx) => {
      await payQueue(tx);
      const [a] = await tx`select a.*, x.name, x.team_id from accruals a join users x on x.id = a.user_id where a.id = ${id}`;
      if (!a && isAdmin(u.access)) throw missing('Такого начисления нет');
      if (!a || !mayRemove(u, { authorId: a.created_by, userId: a.user_id }, a.team_id, await payerOf(tx, a.user_id, a.date))) throw forbidden('Убрать начисление может тот, кто его внёс, или финансист');
      if (a.payroll_id) {
        const p = await holdPayroll(tx, a.payroll_id);
        await tx`update payrolls set rev = rev + 1 where id = ${p.id}`;
      }
      await removeAccrual(tx, id);
      await dropEmpty(tx, [{ payroll_id: a.payroll_id, user_id: a.user_id }]);
      await audit(tx, { userId: u.id, action: 'delete', entity: 'accrual', entityId: id, title: `${KINDS[a.kind as Line['kind']]}: ${a.name}`, data: { amount: formatMoney(Number(a.amount), a.currency), comment: a.comment } });
      await changed(tx);
    });
    return { ok: true };
  });

  // ——— Сотрудник о себе ———

  app.get('/finance/mine', async (req) => {
    const u = me(req);
    const list = await sql<{ id: string }[]>`select p.id from payrolls p join payroll_items i on i.payroll_id = p.id where i.user_id = ${u.id} and p.status in ('approved', 'paid') order by p.month desc, p.kind desc limit 48`;
    const slips = await Promise.all(list.map(async ({ id }) => {
      const p = (await findPayroll(sql, { id }))!;
      return { id, month: p.month, kind: p.kind, companyId: p.companyId, status: p.status, approvedAt: p.approvedAt, paidAt: p.paidAt, item: (await loadItems(sql, p)).find((i) => i.userId === u.id)!, accruals: await accrualsOf(sql, { payrollId: id, userId: u.id }) };
    }));
    // Ещё не утверждённое: свободные начисления и те, что лежат в открытой ведомости.
    const done = new Set(slips.flatMap((s) => s.accruals.map((a) => a.id)));
    const open = (await accrualsOf(sql, { userId: u.id })).filter((a) => !done.has(a.id));
    return { slips, open, debts: await myDebts(sql, u.id), leads: ledFor(u.access, 'accruals', 'pay').length > 0 };
  });

  // ——— Excel ———

  app.get('/finance/payrolls/:month/export', async (req, reply) => {
    const u = need(req, ...DETAILS);
    const { month: m } = read(z.object({ month }), req.params);
    const q = read(sheetFilter, req.query);
    const only = pickCompanies(u, DETAILS, q.company);
    const found = await sql<{ id: string }[]>`select p.id from payrolls p join companies c on c.id = p.company_id where p.month = ${firstDay(m)} and p.kind = ${q.kind} and ${inCompanies(sql, only, sql`p.company_id`)} order by c.main desc, c.position, c.name`;
    if (!found.length) throw missing(q.kind === 'advance' ? tr('Аванса за {month} нет', { month: monthName(m) }) : tr('Ведомости за {month} нет', { month: monthName(m) }));
    const list = await Promise.all(found.map(async (x) => (await findPayroll(sql, { id: x.id }))!));
    const companies = new Map((await sql`select id, name from companies`).map((c) => [c.id as string, c.name as string]));
    const items = (await Promise.all(list.map(async (p) => (await loadItems(sql, p)).map((i) => ({ ...i, company: companies.get(p.companyId)! }))))).flat();
    type Row = (typeof items)[number];
    const people = new Map((await sql`select u.id, u.name, t.name as team from users u left join teams t on t.id = u.team_id`).map((x) => [x.id as string, x]));
    const teams = new Map((await sql`select id, name from teams`).map((t) => [t.id as string, t.name as string]));
    await audit(sql, { userId: u.id, action: 'export', entity: 'payroll', entityId: list[0].id, title: sheetName(list[0]), data: { people: items.length, companies: list.map((p) => p.companyId) } });
    const main = mainCurrency();
    const sum = (i: Item, ...kinds: Line['kind'][]) => i.lines.filter((l) => kinds.includes(l.kind)).reduce<number | null>((s, l) => (s === null || l.paid === null ? null : s + l.paid), 0);
    const paid = (name: string, ...kinds: Line['kind'][]): Column<Row> => ({ name, money: (i) => i.currency, get: (i) => sum(i, ...kinds) });
    const minus = (n: number | undefined) => (n ? -n : (n ?? null));
    const who: Column<Row>[] = [...(companies.size > 1 ? [{ name: tr('Компания'), get: (i: Row) => i.company }] : []), { name: tr('Сотрудник'), width: 28, get: (i) => people.get(i.userId)?.name }, { name: tr('Команда'), get: (i) => (i.teamId ? teams.get(i.teamId) : null) }];
    const columns: Column<Row>[] = [
      ...who, { name: tr('Дней'), width: 9, get: (i) => (i.daysTotal ? tr('{days} из {daysTotal}', { days: i.days, daysTotal: i.daysTotal }) : null) },
      ...(q.kind === 'advance' ? [] : [
        paid(tr('Ставка'), 'salary', 'base'), paid(tr('По часам'), 'hours'), paid(tr('За задачи'), 'task'), paid(tr('Комиссии'), 'percent'), paid(tr('Премии'), 'bonus'), paid(tr('Штрафы'), 'penalty'),
        { name: tr('Начислено'), money: (i: Row) => i.currency, get: (i: Row) => i.slip?.accrued }, { name: tr('Удержано'), money: (i: Row) => i.currency, get: (i: Row) => minus(i.slip ? sumOf(i.slip.withheld) : undefined) },
        { name: tr('Уже выплачено'), money: (i: Row) => i.currency, get: (i: Row) => minus(i.slip ? sumOf(i.slip.advances) : undefined) },
      ]),
      { name: tr('К выплате'), money: (i) => i.currency, get: (i) => i.total }, { name: tr('Валюта'), width: 9, get: (i) => i.currency }, { name: main ? tr('В {currency}', { currency: main }) : tr('В основной валюте'), money: () => main, get: (i) => i.main },
      ...(q.kind === 'advance' ? [] : [{ name: tr('Взносы компании'), money: (i: Row) => i.currency, get: (i: Row) => (i.slip ? sumOf(i.slip.contributions) : null) }]),
    ];
    const cuts = items.flatMap((i) => [
      ...(i.slip?.withheld ?? []).map((x) => ({ i, what: tr('Удержание'), name: x.name, percent: x.percent, amount: -x.amount })),
      ...(i.slip?.advances ?? []).map((x) => ({ i, what: tr('Выплаченный аванс'), name: dateText(x.date), percent: null, amount: -x.amount })),
      ...(i.slip?.contributions ?? []).map((x) => ({ i, what: tr('Взнос компании'), name: x.name, percent: x.percent, amount: x.amount })),
    ]);
    const lines = items.flatMap((i) => i.lines.map((l) => ({ i, l })));
    const accruals = (await Promise.all(list.map((p) => accrualsOf(sql, { payrollId: p.id })))).flat();
    const settled = q.kind === 'salary' ? await settlementsOf(sql, m, narrow(only, q.company)) : [];
    if (q.kind === 'advance') return sendSheets(reply, tr('Аванс {n}', { n: m }), [{ name: tr('Аванс'), columns, rows: items }]);
    return sendSheets(reply, tr('Ведомость {n}', { n: m }), [
      { name: tr('Ведомость'), columns, rows: items },
      {
        name: tr('Из чего сложилось'), rows: lines,
        columns: [{ name: tr('Сотрудник'), width: 28, get: (x: any) => people.get(x.i.userId)?.name }, { name: tr('Основание'), get: (x: any) => KINDS[x.l.kind as Line['kind']] }, { name: tr('Часы'), width: 9, get: (x: any) => x.l.hours }, { name: tr('За час'), money: (x: any) => x.l.currency, get: (x: any) => x.l.price }, { name: tr('Сумма'), money: (x: any) => x.l.currency, get: (x: any) => x.l.amount }, { name: tr('Курс'), width: 14, get: (x: any) => x.l.rate }, { name: tr('К выплате'), money: (x: any) => x.i.currency, get: (x: any) => x.l.paid }],
      },
      ...(cuts.length ? [{
        name: tr('Удержания и аванс'), rows: cuts,
        columns: [{ name: tr('Сотрудник'), width: 28, get: (x: any) => people.get(x.i.userId)?.name }, { name: tr('Вид'), get: (x: any) => x.what }, { name: tr('Название'), width: 28, get: (x: any) => x.name }, { name: tr('Процент'), width: 10, get: (x: any) => x.percent }, { name: tr('Сумма'), money: (x: any) => x.i.currency, get: (x: any) => x.amount }],
      }] : []),
      {
        name: tr('Начисления'), rows: accruals,
        columns: [{ name: tr('Сотрудник'), width: 28, get: (a: any) => people.get(a.userId)?.name }, { name: tr('Дата'), width: 12, date: true, get: (a: any) => a.date }, { name: tr('Основание'), get: (a: any) => KINDS[a.kind as Line['kind']] }, { name: tr('Сумма'), money: (a: any) => a.currency, get: (a: any) => a.amount }, { name: tr('Заявка'), width: 9, get: (a: any) => a.request?.no }, { name: tr('Комментарий'), width: 44, get: (a: any) => a.comment }, { name: tr('Кто внёс'), get: (a: any) => a.author }],
      },
      ...(settled.length ? [{
        name: tr('Рассчитаны при увольнении'), rows: settled,
        columns: [{ name: tr('Сотрудник'), width: 28, get: (x: any) => people.get(x.userId)?.name }, { name: tr('Последний день'), width: 14, date: true, get: (x: any) => x.lastDay }, { name: tr('Выплачено'), money: (x: any) => x.currency, get: (x: any) => x.amount }, { name: tr('Заявка'), width: 9, get: (x: any) => x.request.no }],
      }] : []),
    ]);
  });
}
