// Наши компании: названия, реквизиты своими полями, основная компания и кто кому платит зарплату.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { byAlphabet } from '../../core/lang.ts';
import { read } from '../../core/read.ts';
import type { FieldDef, RowData } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { can, companiesOf } from '@crm/shared/rights';
import { need, needCompany } from '../../core/access.ts';
import { companyFields } from '../../core/companies.ts';
import { dayNow } from '../../core/day.ts';
import { bad, conflict, missing } from '../../core/errors.ts';
import { audit } from '../../core/events.ts';
import { cleanData } from '../../core/rows.ts';
import type { Db } from '../../db.ts';
import { loadAccounts } from './books.ts';
import { changed, firstDay, idParam, inCompanies, LOOK, month, monthName, needEvery, title } from './common.ts';
import { payQueue, refill } from './payroll.ts';

/** Реквизит это простое значение: его печатают в документе. */
export const COMPANY_FIELD_TYPES = ['text', 'long', 'number', 'date', 'phone', 'email', 'url'] as const;
const field = z.object({ id: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, 'Латинские буквы, цифры и подчёркивание'), name: title(60), type: z.enum(COMPANY_FIELD_TYPES) });

/** Кто платит человеку в этом месяце. user и date: выражения запроса. */
export const payerSql = (db: Db, user: ReturnType<typeof db>, date: ReturnType<typeof db>) =>
  db`coalesce((select pc.company_id from pay_companies pc where pc.user_id = ${user} and pc.from_month <= ${date} order by pc.from_month desc limit 1), main_company())`;
export async function payerOf(db: Db, userId: string, monthOrDay: string): Promise<string> {
  const [r] = await db<{ id: string }[]>`select ${payerSql(db, db`${userId}::uuid`, db`${firstDay(monthOrDay.slice(0, 7))}::date`)} as id`;
  return r.id;
}

export default async function companies(app: FastifyInstance) {
  const { sql } = app;

  app.get('/finance/companies', async (req) => {
    const u = need(req, ...LOOK, 'personal');
    const only = companiesOf(u.access, [...LOOK, 'personal']);
    const today = await dayNow(sql);
    const list = await sql`select c.*, (select count(*) from accounts a where a.company_id = c.id and a.archived_at is null) as accounts,
        (select count(*) from users u where u.status = 'active' and ${payerSql(sql, sql`u.id`, sql`${today}::date`)} = c.id) as people
      from companies c where ${inCompanies(sql, only, sql`c.id`)} order by c.archived_at nulls first, c.main desc, c.position, c.name`;
    return {
      fields: await companyFields(sql), mayAdd: can(u.access, 'finance_settings') && !companiesOf(u.access, ['finance_settings']),
      companies: list.map((c) => ({ id: c.id, name: c.name, main: c.main, data: c.data, payAccountId: c.pay_account_id, accounts: Number(c.accounts), people: Number(c.people), archived: !!c.archived_at })),
    };
  });

  const body = z.object({ name: title(), data: z.record(z.string(), z.unknown()), main: z.literal(true), payAccountId: z.guid().nullable() }).partial();
  const checkAccount = async (tx: Db, companyId: string, accountId: string | null | undefined) => {
    if (accountId && !(await tx`select 1 from accounts where id = ${accountId} and company_id = ${companyId} and archived_at is null`).length) throw bad('Счёт для зарплаты должен быть счётом этой же компании', { payAccountId: 'Выберите счёт этой компании' });
  };
  /** Прежняя основная компания остаётся работодателем тех, у кого он не был указан: смена не перебрасывает людей молча. */
  const makeMain = async (tx: Db, id: string, userId: string) => {
    await tx`insert into pay_companies (user_id, from_month, company_id, created_by) select u.id, '2000-01-01', main_company(), ${userId} from users u where not exists (select 1 from pay_companies p where p.user_id = u.id and p.from_month = '2000-01-01')`;
    await tx`update companies set main = false where main`;
    await tx`update companies set main = true where id = ${id}`;
  };
  app.post('/finance/companies', async (req) => {
    const u = need(req, 'finance_settings');
    needEvery(u, 'finance_settings');
    const b = read(body.required({ name: true }), req.body);
    return sql.begin(async (tx) => {
      const data = cleanData(await companyFields(tx), (b.data ?? {}) as RowData);
      const [r] = await tx<{ id: string }[]>`insert into companies (name, data, position) select ${b.name}, ${tx.json(data as never)}, coalesce(max(position), 0) + 1 from companies returning id`;
      if (b.main) await makeMain(tx, r.id, u.id);
      await audit(tx, { userId: u.id, action: 'create', entity: 'company', entityId: r.id, title: b.name, data: b });
      await changed(tx, true);
      return { id: r.id };
    });
  });
  app.patch('/finance/companies/:id', async (req) => {
    const u = need(req, 'finance_settings');
    const { id } = read(idParam, req.params);
    needCompany(u, id, 'finance_settings');
    const b = read(body, req.body);
    if (b.main) needEvery(u, 'finance_settings');
    await sql.begin(async (tx) => {
      const [old] = await tx`select name, data, main, pay_account_id, archived_at from companies where id = ${id} for update`;
      if (!old) throw missing('Такой компании нет');
      if (b.main && old.archived_at) throw conflict('Компания в архиве. Сначала верните её');
      await checkAccount(tx, id, b.payAccountId);
      const data = b.data ? { ...old.data, ...cleanData(await companyFields(tx), b.data as RowData) } : old.data;
      await tx`update companies set name = ${b.name ?? old.name}, data = ${tx.json(data)}, pay_account_id = ${b.payAccountId === undefined ? old.pay_account_id : b.payAccountId} where id = ${id}`;
      if (b.main && !old.main) await makeMain(tx, id, u.id);
      await audit(tx, { userId: u.id, action: 'change', entity: 'company', entityId: id, title: b.name ?? old.name, data: { before: { name: old.name, data: old.data, main: old.main }, after: b } });
      await changed(tx, true);
    });
    return { ok: true };
  });
  for (const act of ['archive', 'restore'] as const) {
    app.post(`/finance/companies/:id/${act}`, async (req) => {
      const u = need(req, 'finance_settings');
      const { id } = read(idParam, req.params);
      needEvery(u, 'finance_settings');
      await sql.begin(async (tx) => {
        const [c] = await tx`select name, main from companies where id = ${id} for update`;
        if (!c) throw missing('Такой компании нет');
        if (act === 'archive') {
          if (c.main) throw conflict('Это основная компания. Сначала сделайте основной другую');
          const open = (await loadAccounts(tx, { companies: [id] })).find((a) => !a.archived);
          if (open) throw conflict(tr('У компании есть счёт «{name}». Сначала уберите его в архив', { name: open.name }));
          const [person] = await tx`select u.name from users u where u.status = 'active' and ${payerSql(tx, tx`u.id`, tx`${await dayNow(tx)}::date`)} = ${id} limit 1`;
          if (person) throw conflict(tr('Эта компания платит зарплату: {name}. Сначала переведите людей в другую компанию', { name: person.name }));
          const [pay] = await tx`select 1 from payrolls where company_id = ${id} and status <> 'paid' limit 1`;
          if (pay) throw conflict('У компании есть ведомость, которую ещё не выплатили');
        }
        await tx`update companies set archived_at = ${act === 'archive' ? tx`now()` : null} where id = ${id}`;
        await audit(tx, { userId: u.id, action: act, entity: 'company', entityId: id, title: c.name });
        await changed(tx, true);
      });
      return { ok: true };
    });
  }
  /** Какие реквизиты ведём. Убранное поле не печатается, но его значения остаются: вернули поле, вернулись и они. */
  app.put('/finance/company-fields', async (req) => {
    const u = need(req, 'finance_settings');
    needEvery(u, 'finance_settings');
    const b = read(z.object({ fields: z.array(field).max(40, 'Не больше 40 полей') }), req.body);
    if (new Set(b.fields.map((f) => f.id)).size < b.fields.length || b.fields.some((f) => f.id === 'name')) throw bad('Коды полей не повторяются, а код name занят названием компании');
    await sql.begin(async (tx) => {
      const before = await companyFields(tx);
      await tx`insert into settings (key, value) values ('company_fields', ${tx.json(b.fields as FieldDef[] as never)}) on conflict (key) do update set value = excluded.value`;
      await audit(tx, { userId: u.id, action: 'change', entity: 'settings', title: tr('Реквизиты компаний'), data: { before, after: b.fields } });
      await changed(tx, true);
    });
    return { ok: true };
  });

  // ——— Кто платит сотруднику ———

  app.get('/finance/pay-companies', async (req) => {
    const u = need(req, 'payroll_prepare', 'payroll_approve');
    const only = companiesOf(u.access, ['payroll_prepare', 'payroll_approve']);
    const today = await dayNow(sql);
    const list = await sql`select u.id as user_id, u.name, ${payerSql(sql, sql`u.id`, sql`${today}::date`)} as company_id, n.company_id as next_id, n.from_month as next_from
      from users u left join lateral (select company_id, from_month from pay_companies p where p.user_id = u.id and p.from_month > ${today} order by from_month limit 1) n on true
      where u.status = 'active' and ${inCompanies(sql, only, payerSql(sql, sql`u.id`, sql`${today}::date`))} order by u.name ${byAlphabet(sql)}`;
    // Куда человека переводят, роль одной компании не узнаёт.
    return list.map((p) => ({ userId: p.user_id, name: p.name, companyId: p.company_id, next: p.next_id && (!only || only.includes(p.next_id)) ? { companyId: p.next_id, from: String(p.next_from).slice(0, 7) } : null }));
  });
  app.post('/finance/pay-companies', async (req) => {
    const u = need(req, 'payroll_prepare');
    const b = read(z.object({ userId: z.guid('Выберите сотрудника'), companyId: z.guid('Выберите компанию'), from: month }), req.body);
    needCompany(u, b.companyId, 'payroll_prepare');
    await sql.begin(async (tx) => {
      await payQueue(tx);
      const [person] = await tx`select name from users where id = ${b.userId} for update`;
      if (!person) throw missing('Такого сотрудника нет');
      const [c] = await tx`select name from companies where id = ${b.companyId} and archived_at is null for share`;
      if (!c) throw missing('Такой компании нет');
      const was = await payerOf(tx, b.userId, b.from);
      needCompany(u, was, 'payroll_prepare');
      const [done] = await tx<{ month: string }[]>`select p.month from payrolls p join payroll_items i on i.payroll_id = p.id where i.user_id = ${b.userId} and p.status in ('approved', 'paid') and p.month >= ${firstDay(b.from)} order by p.month desc limit 1`;
      if (done) throw conflict(tr('Ведомость за {month} с этим сотрудником уже утверждена. Выберите месяц после неё', { month: monthName(done.month) }));
      await tx`delete from pay_companies where user_id = ${b.userId} and from_month >= ${firstDay(b.from)}`;
      await tx`insert into pay_companies (user_id, from_month, company_id, created_by) values (${b.userId}, ${firstDay(b.from)}, ${b.companyId}, ${u.id})`;
      // Открытые ведомости обеих компаний сразу пересчитываются: иначе человек остался бы и там, и там.
      await refill(tx, b.from);
      await audit(tx, { userId: u.id, action: 'change', entity: 'pay_company', entityId: b.userId, title: `${person.name}: ${c.name}`, data: { from: b.from, before: was, after: b.companyId } });
      await changed(tx);
    });
    return { ok: true };
  });
}
