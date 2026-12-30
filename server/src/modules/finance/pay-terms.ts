// Схемы оплаты: оклад из карточки, за час или вместе. Человеку схему назначают с выбранного дня, поэтому ставка может смениться посреди месяца.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { byAlphabet } from '../../core/lang.ts';
import { read } from '../../core/read.ts';
import { mark, tr } from '@crm/shared/i18n';
import { mainCurrency } from '@crm/shared/money';
import { companiesOf } from '@crm/shared/rights';
import { need, needCompany } from '../../core/access.ts';
import { dayNow } from '../../core/day.ts';
import { bad, conflict, missing } from '../../core/errors.ts';
import { audit } from '../../core/events.ts';
import { hoursSource, levelPricesOf } from '../../core/ledger.ts';
import type { Db } from '../../db.ts';
import { nextDate } from '../engine/time.ts';
import { amountText, changed, code, day, firstDay, idParam, inCompanies, minor, monthName, needMain, title } from './common.ts';
import { payerOf, payerSql } from './companies.ts';

/** Что действует с дня from. */
export interface Term {
  from: string;
  monthly: boolean;
  hourly: boolean;
  price: number;
  currency: string;
}
export async function loadTerms(db: Db, userId?: string): Promise<Map<string, Term[]>> {
  const list = await db`select t.user_id, t.from_day, t.hour_rate, t.currency, s.monthly, s.hourly from pay_terms t join pay_schemes s on s.id = t.scheme_id ${userId ? db`where t.user_id = ${userId}` : db``} order by t.user_id, t.from_day`;
  const byLevel = (t: (typeof list)[number]) => t.hourly && t.hour_rate === null;
  const levels = await levelPricesOf(db, [...new Set(list.filter(byLevel).map((t) => t.user_id as string))]);
  const out = new Map<string, Term[]>();
  list.forEach((t, i) => {
    const main = mainCurrency() ?? '';
    const term = (from: string, price: number | null, currency: string | null): Term => ({ from, monthly: t.monthly, hourly: t.hourly, price: price ?? 0, currency: currency ?? main });
    let own = [term(t.from_day, t.hour_rate, t.currency)];
    if (byLevel(t)) {
      // Уровень сменился посреди срока схемы: с этого дня другая ставка.
      const until = list[i + 1]?.user_id === t.user_id ? list[i + 1].from_day : null;
      const steps = levels.get(t.user_id) ?? [];
      const now = steps.findLast((s) => s.from <= t.from_day);
      own = [term(t.from_day, now?.price ?? null, now?.currency ?? null), ...steps.filter((s) => s.from > t.from_day && (!until || s.from < until)).map((s) => term(s.from, s.price, s.currency))];
    }
    out.set(t.user_id, [...(out.get(t.user_id) ?? []), ...own]);
  });
  return out;
}

/** Делит дни с from по to на отрезки с одной схемой. До первой назначенной схемы действует оклад из карточки. */
export function stretches(terms: Term[], from: string, to: string): (Term & { to: string })[] {
  const plan: Term[] = [{ from, monthly: true, hourly: false, price: 0, currency: '' }, ...terms];
  return plan.flatMap((t, i) => {
    const [a, b] = [i && t.from > from ? t.from : from, i + 1 < plan.length && plan[i + 1].from <= to ? nextDate(plan[i + 1].from, -1) : to];
    return a > b ? [] : [{ ...t, from: a, to: b }];
  });
}

const NO_HOURS = mark('Оплата за час пока недоступна: в системе нет учёта времени, из которого берутся одобренные часы');
const schemeBody = z.object({
  name: title(60), monthly: z.boolean(), hourly: z.boolean(),
  /** Ставка часа по умолчанию: подставляется, когда схему назначают. */
  rate: amountText.nullable(), currency: code.nullable(),
});

export default async function payTerms(app: FastifyInstance) {
  const { sql } = app;

  /** Назначенные ставки видят те, кто собирает и утверждает зарплату, сами схемы ещё и тот, кто настраивает финансы. */
  app.get('/finance/pay-schemes', async (req) => {
    need(req, 'finance_settings', 'payroll_prepare', 'payroll_approve');
    const list = await sql`select s.*, (select count(*) from (select distinct on (user_id) user_id, scheme_id from pay_terms where from_day <= ${await dayNow(sql)} order by user_id, from_day desc) t where t.scheme_id = s.id) as people
      from pay_schemes s order by s.archived_at nulls first, s.created_at, s.name`;
    return {
      hours: !!hoursSource(),
      /** У уровней есть ставки часа, и схему можно назначить по ним. */
      levels: (await sql`select 1 from grade_hours where rate is not null limit 1`).length > 0,
      schemes: list.map((s) => ({ id: s.id, name: s.name, monthly: s.monthly, hourly: s.hourly, rate: s.hour_rate, currency: s.currency, people: Number(s.people), archived: !!s.archived_at })),
    };
  });

  /** Учёт времени могли включить этой же транзакцией, документом настройки: память сервера узнает об этом только после неё. */
  const countsHours = async (db: Db): Promise<boolean> => !!hoursSource() || (await db`select 1 from settings where key = 'time' and ((value ->> 'activity')::boolean or (value ->> 'shifts')::boolean)`).length > 0;
  const check = async (db: Db, b: { monthly: boolean; hourly: boolean; rate: string | number | null; currency: string | null }, was = false) => {
    if (!b.monthly && !b.hourly) throw bad('Выберите, за что платить: оклад, часы или вместе', { monthly: 'Выберите хотя бы одно' });
    if (b.hourly && !was && !(await countsHours(db))) throw conflict(NO_HOURS);
    const empty = b.rate === null || b.rate === '';
    if (!b.hourly || empty) return { hour_rate: null, currency: null };
    const currency = b.currency ?? needMain();
    return { hour_rate: minor(b.rate!, currency, 'rate'), currency };
  };
  const unique = async (tx: Db, name: string, id: string | null) => {
    const [same] = await tx`select 1 from pay_schemes where archived_at is null and lower(name) = lower(${name}) and id is distinct from ${id}`;
    if (same) throw conflict(tr('Схема «{name}» уже есть', { name }));
  };
  app.post('/finance/pay-schemes', async (req) => {
    const u = need(req, 'finance_settings');
    const b = read(schemeBody.partial({ rate: true, currency: true }), req.body);
    const next = { name: b.name, monthly: b.monthly, hourly: b.hourly, ...(await check(sql, { ...b, rate: b.rate ?? null, currency: b.currency ?? null })) };
    return sql.begin(async (tx) => {
      await unique(tx, b.name, null);
      const [r] = await tx<{ id: string }[]>`insert into pay_schemes ${tx(next)} returning id`;
      await audit(tx, { userId: u.id, action: 'create', entity: 'pay_scheme', entityId: r.id, title: b.name, data: next });
      await changed(tx);
      return { id: r.id };
    });
  });
  app.patch('/finance/pay-schemes/:id', async (req) => {
    const u = need(req, 'finance_settings');
    const { id } = read(idParam, req.params);
    const b = read(schemeBody.partial(), req.body);
    await sql.begin(async (tx) => {
      const [old] = await tx`select name, monthly, hourly, hour_rate, currency from pay_schemes where id = ${id} and archived_at is null for update`;
      if (!old) throw missing('Такой схемы оплаты нет');
      const kind = { monthly: b.monthly ?? old.monthly, hourly: b.hourly ?? old.hourly };
      if (kind.monthly !== old.monthly || kind.hourly !== old.hourly) {
        // Иначе у людей задним числом поменялась бы оплата за месяцы, которые ещё не утверждены.
        const [used] = await tx`select 1 from pay_terms where scheme_id = ${id} limit 1`;
        if (used) throw conflict('По этой схеме уже платят людям, поэтому вид оплаты в ней не меняется. Создайте новую схему и назначьте её с нужного дня');
      }
      const money = b.rate === undefined && b.currency === undefined && kind.hourly ? { hour_rate: old.hour_rate, currency: old.currency } : null;
      const sums = await check(tx, { ...kind, rate: b.rate ?? null, currency: b.currency ?? old.currency }, old.hourly);
      const next = { name: b.name ?? old.name, ...kind, ...(money ?? sums) };
      await unique(tx, next.name, id);
      await tx`update pay_schemes set ${tx(next)} where id = ${id}`;
      await audit(tx, { userId: u.id, action: 'change', entity: 'pay_scheme', entityId: id, title: next.name, data: { before: old, after: next } });
      await changed(tx);
    });
    return { ok: true };
  });
  for (const act of ['archive', 'restore'] as const) {
    app.post(`/finance/pay-schemes/:id/${act}`, async (req) => {
      const u = need(req, 'finance_settings');
      const { id } = read(idParam, req.params);
      await sql.begin(async (tx) => {
        const [s] = await tx`select name from pay_schemes where id = ${id} for update`;
        if (!s) throw missing('Такой схемы оплаты нет');
        if (act === 'restore') await unique(tx, s.name, id);
        await tx`update pay_schemes set archived_at = ${act === 'archive' ? tx`now()` : null} where id = ${id}`;
        await audit(tx, { userId: u.id, action: act, entity: 'pay_scheme', entityId: id, title: s.name });
        await changed(tx);
      });
      return { ok: true };
    });
  }

  // ——— Кому какая схема ———

  app.get('/finance/pay-terms', async (req) => {
    const u = need(req, 'payroll_prepare', 'payroll_approve');
    const list = await sql`select t.id, t.user_id, u.name, t.from_day, t.hour_rate, t.currency, s.id as scheme_id, s.name as scheme, s.monthly, s.hourly from pay_terms t join pay_schemes s on s.id = t.scheme_id join users u on u.id = t.user_id
      where ${inCompanies(sql, companiesOf(u.access, ['payroll_prepare', 'payroll_approve']), payerSql(sql, sql`t.user_id`, sql`${await dayNow(sql)}::date`))} order by u.name ${byAlphabet(sql)}, t.user_id, t.from_day desc`;
    return list.map((t) => ({ id: t.id, userId: t.user_id, name: t.name, from: t.from_day, schemeId: t.scheme_id, scheme: t.scheme, monthly: t.monthly, hourly: t.hourly, rate: t.hour_rate, currency: t.currency ?? mainCurrency() }));
  });
  /** Утверждённая ведомость уже посчитана по прежней схеме, поэтому меняют только дни после неё. */
  const needFree = async (tx: Db, userId: string, from: string) => {
    const [p] = await tx<{ month: string }[]>`select p.month from payrolls p where p.kind = 'salary' and p.status in ('approved', 'paid') and p.month >= ${firstDay(from.slice(0, 7))} and p.company_id = ${payerSql(tx, tx`${userId}::uuid`, tx`p.month`)} order by p.month desc limit 1`;
    if (p) throw conflict(tr('Ведомость за {month} уже утверждена. Выберите день после этого месяца', { month: monthName(p.month) }));
  };
  app.post('/finance/pay-terms', async (req) => {
    const u = need(req, 'payroll_prepare');
    const b = read(z.object({ userId: z.guid('Выберите сотрудника'), schemeId: z.guid('Выберите схему'), from: day, rate: amountText.nullish(), currency: code.nullish(), byLevel: z.boolean().default(false) }), req.body);
    return sql.begin(async (tx) => {
      const [person] = await tx`select name from users where id = ${b.userId} for no key update`;
      if (!person) throw missing('Такого сотрудника нет');
      needCompany(u, await payerOf(tx, b.userId, b.from), 'payroll_prepare');
      const [s] = await tx`select name, hourly, hour_rate, currency from pay_schemes where id = ${b.schemeId} and archived_at is null for share`;
      if (!s) throw missing('Такой схемы оплаты нет');
      if (s.hourly && !(await countsHours(tx))) throw conflict(NO_HOURS);
      await needFree(tx, b.userId, b.from);
      const own = b.rate !== null && b.rate !== undefined && b.rate !== '';
      const currency = !s.hourly ? null : own ? (b.currency ?? s.currency ?? needMain()) : (s.currency ?? needMain());
      const rate = !s.hourly || b.byLevel ? null : own ? minor(b.rate!, currency, 'rate') : s.hour_rate;
      if (s.hourly && !rate && !b.byLevel) throw bad('Напишите ставку за час', { rate: 'Сколько стоит час' });
      if (s.hourly && b.byLevel && !(await levelPricesOf(tx, [b.userId])).get(b.userId)?.some((x) => x.price)) throw bad('У этого сотрудника нет уровня со ставкой часа. Впишите ставку или задайте её уровню в разделе «Мотивация»', { rate: 'Ставки по уровню нет' });
      const [r] = await tx<{ id: string }[]>`insert into pay_terms ${tx({ user_id: b.userId, scheme_id: b.schemeId, from_day: b.from, hour_rate: rate, currency, created_by: u.id })}
        on conflict (user_id, from_day) do update set scheme_id = excluded.scheme_id, hour_rate = excluded.hour_rate, currency = excluded.currency, created_by = excluded.created_by returning id`;
      await audit(tx, { userId: u.id, action: 'change', entity: 'pay_term', entityId: b.userId, title: `${person.name}: ${s.name}`, data: { from: b.from, rate, currency } });
      await changed(tx);
      return { id: r.id };
    });
  });
  app.delete('/finance/pay-terms/:id', async (req) => {
    const u = need(req, 'payroll_prepare');
    const { id } = read(idParam, req.params);
    await sql.begin(async (tx) => {
      const [t] = await tx`select t.user_id, t.from_day, t.hour_rate, t.currency, u.name, s.name as scheme from pay_terms t join users u on u.id = t.user_id join pay_schemes s on s.id = t.scheme_id where t.id = ${id} for update of t`;
      if (!t) throw missing('Такой записи нет');
      needCompany(u, await payerOf(tx, t.user_id, t.from_day), 'payroll_prepare');
      await needFree(tx, t.user_id, t.from_day);
      await tx`delete from pay_terms where id = ${id}`;
      await audit(tx, { userId: u.id, action: 'delete', entity: 'pay_term', entityId: t.user_id, title: `${t.name}: ${t.scheme}`, data: { from: t.from_day, rate: t.hour_rate, currency: t.currency } });
      await changed(tx);
    });
    return { ok: true };
  });
}
