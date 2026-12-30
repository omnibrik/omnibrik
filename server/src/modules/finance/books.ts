// Счета, статьи, проекты и закрытие месяца.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { byAlphabet } from '../../core/lang.ts';
import { read } from '../../core/read.ts';
import { tr } from '@crm/shared/i18n';
import { convertMinor, isCurrency, mainCurrency } from '@crm/shared/money';
import { can, companiesOf } from '@crm/shared/rights';
import { need, needCompany, type SessionUser } from '../../core/access.ts';
import { bad, conflict, missing } from '../../core/errors.ts';
import { audit } from '../../core/events.ts';
import { dayNow } from '../../core/day.ts';
import { rateNow } from '../../core/rates.ts';
import type { Db } from '../../db.ts';
import { amountText, changed, code, companyFilter, firstDay, idParam, inCompanies, minor, MONEY, month, monthName, needEvery, pickCompanies, title } from './common.ts';

export interface Account {
  id: string;
  companyId: string;
  name: string;
  kind: 'bank' | 'cash' | 'wallet';
  currency: string;
  opening: number;
  archived: boolean;
  balance: number;
  /** Остаток в основной валюте по сегодняшнему курсу; null, если курса нет. */
  main: number | null;
  /** Сколько операций у счёта, вместе с отменёнными. */
  operations: number;
  /** Курсовая разница; null: счёт в основной валюте или её нельзя посчитать точно. */
  difference: number | null;
  /** Почему разницу не посчитать: операций без курса. */
  missing: number;
}

/** Остатки всегда считаются из операций. before: на начало этого дня. companies: счета только этих компаний, null: всех. */
export async function loadAccounts(db: Db, { before, companies = null }: { before?: string; companies?: string[] | null } = {}): Promise<Account[]> {
  const main = mainCurrency();
  const list = await db`
    with moves as (
      select account_id as id, case kind when 'income' then amount else -amount end as amount, case kind when 'income' then main_amount else -main_amount end as main, cancelled_at, date from operations
      union all select to_account_id, to_amount, main_amount, cancelled_at, date from operations where kind = 'transfer')
    select a.*, coalesce(m.amount, 0) as moved, coalesce(m.main, 0) as moved_main, coalesce(m.missing, 0) as missing, coalesce(m.total, 0) as total
    from accounts a left join (select id, sum(amount) filter (where cancelled_at is null) as amount, sum(main) filter (where cancelled_at is null) as main,
        count(*) filter (where cancelled_at is null and main is null) as missing, count(*) as total from moves ${before ? db`where date < ${before}` : db``} group by id) m on m.id = a.id
    where ${inCompanies(db, companies, db`a.company_id`)} order by a.archived_at nulls first, a.name ${byAlphabet(db)}`;
  return list.map((a) => {
    const balance = Number(a.opening) + Number(a.moved);
    const rate = main && rateNow(a.currency, main);
    const inMain = main && rate ? convertMinor(balance, a.currency, main, rate) : null;
    const gaps = Number(a.missing) + (a.opening !== 0 && a.opening_main === null ? 1 : 0);
    return {
      id: a.id, companyId: a.company_id, name: a.name, kind: a.kind, currency: a.currency, opening: a.opening, archived: !!a.archived_at, balance, main: inMain, operations: Number(a.total), missing: gaps,
      difference: a.currency === main || inMain === null || gaps ? null : inMain - (Number(a.opening_main ?? 0) + Number(a.moved_main)),
    };
  });
}

const openingLock = (tx: Db) => tx`select pg_advisory_xact_lock(715050)`;
const openingMain = (amount: number, currency: string): number | null => {
  const main = mainCurrency();
  const rate = main && rateNow(currency, main);
  return amount === 0 ? 0 : main && rate ? convertMinor(amount, currency, main, rate) : null;
};

export default async function books(app: FastifyInstance) {
  const { sql } = app;
  /** Чей новый счёт: указанной компании, единственной открытой или основной. */
  const ownerOf = async (tx: Db, u: SessionUser, companyId?: string): Promise<string> => {
    const only = companiesOf(u.access, ['finance_settings']);
    const [c] = await tx<{ id: string }[]>`select id from companies where archived_at is null and ${companyId ? tx`id = ${companyId}` : only?.length === 1 ? tx`id = ${only[0]}` : tx`main`} for share`;
    needCompany(u, c?.id ?? companyId ?? '', 'finance_settings');
    if (!c) throw missing('Такой компании нет');
    return c.id;
  };

  // ——— Счета ———

  app.get('/finance/accounts', async (req) => {
    const u = need(req, ...MONEY, 'finance_settings');
    const { company } = read(companyFilter, req.query);
    const list = await loadAccounts(sql, { companies: pickCompanies(u, [...MONEY, 'finance_settings'], company) });
    // Настройщик без права смотреть операции видит счета, но не деньги на них.
    const money = MONEY.some((c) => can(u.access, c)) ? companiesOf(u.access, MONEY) : [];
    return list.map((a) => (!money || money.includes(a.companyId) ? a : { ...a, balance: null, main: null, opening: null, difference: null }));
  });
  const kind = z.enum(['bank', 'cash', 'wallet']);
  app.post('/finance/accounts', async (req) => {
    const u = need(req, 'finance_settings');
    // currency null: в основной, а пока её не выбрали, счёт ждёт этого выбора.
    const b = read(z.object({ name: title(), kind: kind.default('bank'), currency: code.nullable(), opening: amountText.default(0), companyId: z.guid().optional() }), req.body);
    const currency = b.currency ?? mainCurrency() ?? 'USD';
    const opening = minor(b.opening, currency, 'opening', { sign: true, zero: true });
    return sql.begin(async (tx) => {
      const companyId = await ownerOf(tx, u, b.companyId);
      const [r] = await tx<{ id: string }[]>`insert into accounts (name, kind, currency, opening, opening_main, company_id) values (${b.name}, ${b.kind}, ${currency}, ${opening}, ${openingMain(opening, currency)}, ${companyId}) returning id`;
      await audit(tx, { userId: u.id, action: 'create', entity: 'account', entityId: r.id, title: b.name, data: { ...b, opening } });
      await changed(tx, true);
      return { id: r.id };
    });
  });
  app.patch('/finance/accounts/:id', async (req) => {
    const u = need(req, 'finance_settings');
    const { id } = read(idParam, req.params);
    const b = read(z.object({ name: title().optional(), kind: kind.optional(), currency: code.optional(), opening: amountText.optional(), companyId: z.guid().optional() }), req.body);
    await sql.begin(async (tx) => {
      await openingLock(tx);
      const [old] = await tx`select name, kind, currency, opening, opening_main, company_id from accounts where id = ${id} for update`;
      if (!old) throw missing('Такого счёта нет');
      needCompany(u, old.company_id, 'finance_settings');
      const currency = b.currency ?? old.currency;
      const companyId = b.companyId && b.companyId !== old.company_id ? await ownerOf(tx, u, b.companyId) : old.company_id;
      if (companyId !== old.company_id) {
        const [any] = await tx`select 1 from operations where ${id} in (account_id, to_account_id) limit 1`;
        if (any) throw conflict('У счёта уже есть операции, поэтому его компания не меняется: сменились бы отчёты за прошлое. Создайте новый счёт');
        await tx`update companies set pay_account_id = null where pay_account_id = ${id}`;
      }
      if (currency !== old.currency) {
        const [any] = await tx`select 1 from operations where ${id} in (account_id, to_account_id) limit 1`;
        if (any) throw conflict('У счёта уже есть операции, поэтому валюта не меняется. Создайте новый счёт');
        if (old.opening !== 0 && b.opening === undefined) throw bad('Вместе с валютой укажите начальный остаток', { opening: tr('Сколько было на счёте, в {currency}', { currency }) });
      }
      const opening = b.opening === undefined ? old.opening : minor(b.opening, currency, 'opening', { sign: true, zero: true });
      const moved = opening !== old.opening || currency !== old.currency;
      if (moved) {
        const [closed] = await tx`select 1 from closed_months limit 1`;
        if (closed) throw conflict('Есть закрытые месяцы, поэтому начальный остаток не меняется. Поправьте остаток операцией');
      }
      await tx`update accounts set name = ${b.name ?? old.name}, kind = ${b.kind ?? old.kind}, currency = ${currency}, opening = ${opening}, opening_main = ${moved ? openingMain(opening, currency) : old.opening_main}, company_id = ${companyId} where id = ${id}`;
      await audit(tx, { userId: u.id, action: 'change', entity: 'account', entityId: id, title: b.name ?? old.name, data: { before: old, after: { ...b, opening } } });
      await changed(tx, true);
    });
    return { ok: true };
  });

  // ——— Статьи ———

  app.get('/finance/categories', async (req) => {
    need(req, ...MONEY, 'finance_settings');
    const list = await sql`select id, key, name, kind, parent_id, archived_at from categories order by kind desc, name ${byAlphabet(sql)}`;
    return list.map((c) => ({ id: c.id, key: c.key, name: c.name, kind: c.kind, parentId: c.parent_id, archived: !!c.archived_at }));
  });
  const checkParent = async (tx: Db, kind: string, parentId: string | null | undefined, id: string | null) => {
    if (!parentId) return;
    const [p] = await tx`select kind, parent_id from categories where id = ${parentId} and archived_at is null for share`;
    if (!p) throw missing('Старшей статьи нет');
    if (p.kind !== kind) throw bad('Доходы и расходы не смешиваются', { parentId: 'Выберите статью того же вида' });
    if (p.parent_id || parentId === id) throw bad('Статьи вкладываются только на один уровень', { parentId: 'Выберите статью верхнего уровня' });
    const [child] = id ? await tx`select 1 from categories where parent_id = ${id} limit 1` : [];
    if (child) throw bad('Внутри этой статьи уже есть другие, вложить её нельзя');
  };
  app.post('/finance/categories', async (req) => {
    const u = need(req, 'finance_settings');
    const b = read(z.object({ name: title(), kind: z.enum(['income', 'expense']), parentId: z.guid().nullish() }), req.body);
    return sql.begin(async (tx) => {
      await checkParent(tx, b.kind, b.parentId, null);
      const [r] = await tx<{ id: string }[]>`insert into categories (name, kind, parent_id) values (${b.name}, ${b.kind}, ${b.parentId ?? null}) returning id`;
      await audit(tx, { userId: u.id, action: 'create', entity: 'category', entityId: r.id, title: b.name });
      await changed(tx, true);
      return { id: r.id };
    });
  });
  app.patch('/finance/categories/:id', async (req) => {
    const u = need(req, 'finance_settings');
    const { id } = read(idParam, req.params);
    const b = read(z.object({ name: title().optional(), parentId: z.guid().nullable().optional() }), req.body);
    await sql.begin(async (tx) => {
      const [old] = await tx`select name, kind, parent_id from categories where id = ${id} for update`;
      if (!old) throw missing('Такой статьи нет');
      await checkParent(tx, old.kind, b.parentId, id);
      await tx`update categories set name = ${b.name ?? old.name}, parent_id = ${b.parentId === undefined ? old.parent_id : b.parentId} where id = ${id}`;
      await audit(tx, { userId: u.id, action: 'change', entity: 'category', entityId: id, title: b.name ?? old.name, data: { before: old, after: b } });
      await changed(tx, true);
    });
    return { ok: true };
  });

  // ——— Проекты ———

  app.get('/finance/projects', async (req) => {
    need(req, ...MONEY, 'finance_settings');
    return (await sql`select id, name, archived_at from projects order by name ${byAlphabet(sql)}`).map((p) => ({ id: p.id, name: p.name, archived: !!p.archived_at }));
  });
  app.post('/finance/projects', async (req) => {
    const u = need(req, 'finance_settings');
    const b = read(z.object({ name: title() }), req.body);
    return sql.begin(async (tx) => {
      const [r] = await tx<{ id: string }[]>`insert into projects (name) values (${b.name}) returning id`;
      await audit(tx, { userId: u.id, action: 'create', entity: 'project', entityId: r.id, title: b.name });
      await changed(tx, true);
      return { id: r.id };
    });
  });
  app.patch('/finance/projects/:id', async (req) => {
    const u = need(req, 'finance_settings');
    const { id } = read(idParam, req.params);
    const b = read(z.object({ name: title() }), req.body);
    await sql.begin(async (tx) => {
      const [r] = await tx`update projects set name = ${b.name} where id = ${id} returning id`;
      if (!r) throw missing('Такого проекта нет');
      await audit(tx, { userId: u.id, action: 'change', entity: 'project', entityId: id, title: b.name });
      await changed(tx, true);
    });
    return { ok: true };
  });

  // ——— Архив: одинаково для счетов, статей и проектов ———

  for (const table of ['accounts', 'categories', 'projects'] as const) {
    for (const act of ['archive', 'restore'] as const) {
      app.post(`/finance/${table}/:id/${act}`, async (req) => {
        const u = need(req, 'finance_settings');
        const { id } = read(idParam, req.params);
        await sql.begin(async (tx) => {
          const [r] = await tx`select * from ${tx(table)} where id = ${id} for update`;
          if (!r) throw missing();
          if (table === 'accounts') needCompany(u, r.company_id, 'finance_settings');
          if (act === 'archive') {
            if (table === 'accounts' && (await loadAccounts(tx, { companies: [r.company_id] })).find((a) => a.id === id)?.balance !== 0) throw conflict('На счёте есть деньги. Сначала переведите остаток на другой счёт');
            if (r.key === 'salary') throw conflict('По этой статье проводится зарплата, в архив её не убрать');
            const [child] = table === 'categories' ? await tx`select 1 from categories where parent_id = ${id} and archived_at is null limit 1` : [];
            if (child) throw conflict('Внутри этой статьи есть другие. Сначала уберите их');
            const [p] = await tx`select p.name from processes p left join process_versions v on v.process_id = p.id and v.version = p.published
              where p.archived_at is null and p.published is not null and v.def::text like ${`%${id}%`} limit 1`;
            if (p) throw conflict(tr('Это используется в процессе «{name}». Сначала измените процесс', { name: p.name }));
          } else if (table === 'accounts' && !isCurrency(r.currency)) throw conflict(tr('Валюта {currency} в архиве. Сначала верните её', { currency: r.currency }));
          await tx`update ${tx(table)} set archived_at = ${act === 'archive' ? tx`now()` : null} where id = ${id}`;
          await audit(tx, { userId: u.id, action: act, entity: { accounts: 'account', categories: 'category', projects: 'project' }[table], entityId: id, title: r.name });
          await changed(tx, true);
        });
        return { ok: true };
      });
    }
  }

  // ——— Закрытие месяца ———

  app.get('/finance/months', async (req) => {
    const u = need(req, ...MONEY, 'finance_settings', 'finance_close');
    const only = companiesOf(u.access, [...MONEY, 'finance_settings', 'finance_close']);
    const mine = sql`select o.date, o.cancelled_at from operations o join accounts a on a.id = o.account_id left join accounts b on b.id = o.to_account_id where ${inCompanies(sql, only, sql`a.company_id`)} or ${inCompanies(sql, only, sql`b.company_id`)}`;
    const list = await sql`
      select to_char(x.month, 'YYYY-MM') as month, coalesce(o.n, 0) as operations, c.closed_at, u.name as author
      from (select date_trunc('month', date)::date as month from (${mine}) m union select month from closed_months union select date_trunc('month', now())::date) x
      left join (select date_trunc('month', date)::date as month, count(*) as n from (${mine}) m where cancelled_at is null group by 1) o on o.month = x.month
      left join closed_months c on c.month = x.month left join users u on u.id = c.closed_by order by x.month desc limit 60`;
    return list.map((m) => ({ month: m.month, operations: Number(m.operations), closedAt: m.closed_at, closedBy: m.author }));
  });
  const monthParam = z.object({ month });
  for (const act of ['close', 'open'] as const) {
    app.post(`/finance/months/:month/${act}`, async (req) => {
      const u = need(req, 'finance_close');
      // Месяц закрывается сразу для всех компаний.
      needEvery(u, 'finance_close');
      const { month: m } = read(monthParam, req.params);
      if (act === 'close' && firstDay(m) > (await dayNow(sql))) throw bad('Этот месяц ещё не начался');
      await sql.begin(async (tx) => {
        await openingLock(tx);
        // Тот же ключ, что в needOpenMonth: ждём начатые операции, а новые ждут нас.
        await tx`select pg_advisory_xact_lock(hashtextextended(${`month:${firstDay(m)}`}, 0))`;
        const done = act === 'close'
          ? await tx`insert into closed_months (month, closed_by) values (${firstDay(m)}, ${u.id}) on conflict do nothing returning month`
          : await tx`delete from closed_months where month = ${firstDay(m)} returning month`;
        if (!done.length) throw conflict(act === 'close' ? 'Этот месяц уже закрыт' : 'Этот месяц и так открыт');
        await audit(tx, { userId: u.id, action: act === 'close' ? 'close_month' : 'open_month', entity: 'month', entityId: m, title: monthName(m) });
        await changed(tx);
      });
      return { ok: true };
    });
  }
}
