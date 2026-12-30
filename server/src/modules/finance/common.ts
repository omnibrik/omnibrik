// Общее для маршрутов финансов: схемы, курсы в SQL, выгрузка в Excel.
import { PassThrough } from 'node:stream';
import ExcelJS from 'exceljs';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { parseNumber } from '@crm/shared/fields';
import { dateText, tr } from '@crm/shared/i18n';
import { digitsOf, excelDate, excelMoney, isCurrency, mainCurrency, toMajor, toMinor } from '@crm/shared/money';
import { can, companiesOf, type Cap } from '@crm/shared/rights';
import { isoDay } from '@crm/shared/zone';
import { need, needCompany, type SessionUser } from '../../core/access.ts';
import { bad, forbidden } from '../../core/errors.ts';
import { emit } from '../../core/events.ts';
import type { Db, Fragment } from '../../db.ts';

/** Кто видит операции и остатки. */
export const MONEY: Cap[] = ['finance_view', 'finance_operate'];
/** Кто видит курсы и сводку. */
export const LOOK: Cap[] = ['finance_view', 'finance_operate', 'finance_settings', 'finance_close', 'payroll_prepare', 'payroll_approve'];
export const needMoney = (req: FastifyRequest): SessionUser => need(req, ...MONEY);
export const seesPay = (u: SessionUser): boolean => (['payroll_prepare', 'payroll_approve', 'personal'] as const).some((c) => can(u.access, c));

/** Кто готовит, утверждает и видит зарплату. */
export const PAY: Cap[] = ['payroll_prepare', 'payroll_approve', 'personal', 'finance_operate'];

/** Чьи деньги войдут в ответ: выбранной компании или всех, что открыты по этим правам. null: без ограничений. */
export function pickCompanies(u: SessionUser, caps: Cap[], companyId?: string | null): string[] | null {
  if (!companyId) return companiesOf(u.access, caps);
  needCompany(u, companyId, ...caps);
  return [companyId];
}
/** То же без отказа: страница собрана из частей с разными правами, и закрытая часть просто пуста. */
export const narrow = (list: string[] | null, companyId?: string | null): string[] | null => (!companyId ? list : !list || list.includes(companyId) ? [companyId] : []);
export const inCompanies = (db: Db, list: string[] | null, column: Fragment): Fragment => (list ? db`${column} = any(${list}::uuid[])` : db`true`);
/** Общее для всех компаний меняет только тот, кому открыты все. */
export function needEvery(u: SessionUser, ...caps: Cap[]): void {
  if (companiesOf(u.access, caps)) throw forbidden('Это касается всех компаний сразу, а вам открыты не все');
}
export const companyFilter = z.object({ company: z.guid().optional() });

export const idParam = z.object({ id: z.guid() });
export const day = z.iso.date('Укажите дату');
/** 'ГГГГ-ММ'. */
export const month = z.string().regex(/^20\d\d-(0[1-9]|1[0-2])$/, 'Укажите месяц');
export const code = z.string().trim().toUpperCase().refine(isCurrency, 'Такой валюты нет в списке');
export const title = (max = 100) => z.string().trim().min(1, 'Напишите название').max(max, 'Слишком длинное название');
/** Сумма как её набирает человек, в основных единицах: «1 500,50». */
export const amountText = z.union([z.string().max(40), z.number()]);

export const firstDay = (m: string) => `${m}-01`;
export const lastDay = (m: string) => isoDay(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0));
export { addMonths } from '@crm/shared/zone';
/** «31.12.2026», а по-английски в том виде, который выбрала компания. */
export const dayText = (d: string) => dateText(`${d.slice(0, 10)}T00:00:00Z`, { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' });
export const monthName = (m: string) => dateText(`${m.slice(0, 7)}-01T00:00:00Z`, { month: 'long', year: 'numeric', timeZone: 'UTC' });

export function minor(raw: string | number, currency: string | null, field = 'amount', o: { sign?: boolean; zero?: boolean } = {}): number {
  const n = typeof raw === 'number' ? raw : parseNumber(raw);
  if (n === null || !Number.isFinite(n)) throw bad('Проверьте сумму', { [field]: 'Напишите число, например 1500,50' });
  const v = toMinor(n, currency);
  if (!Number.isSafeInteger(v)) throw bad('Проверьте сумму', { [field]: 'Слишком большая сумма' });
  if (Math.abs(toMajor(v, currency) - n) > Math.max(1e-12, Math.abs(n) * 1e-15)) throw bad('Проверьте сумму', { [field]: currency ? tr('У {currency} {n} {n|знак|знака|знаков} после запятой', { currency, n: digitsOf(currency) }) : tr('У этой валюты {n} {n|знак|знака|знаков} после запятой', { n: digitsOf(currency) }) });
  if (!o.sign && v < 0) throw bad('Проверьте сумму', { [field]: 'Сумма не может быть меньше нуля' });
  if (!o.zero && v === 0) throw bad('Проверьте сумму', { [field]: 'Сумма должна быть больше нуля' });
  return v;
}
/** Работающие сотрудники с общим правом. companyId: и с доступом к этой компании. */
export async function holders(db: Db, cap: Cap, companyId?: string): Promise<string[]> {
  return (await db<{ id: string }[]>`select distinct u.id from users u join user_roles ur on ur.user_id = u.id join roles r on r.id = ur.role_id
    left join grants lim on lim.role_id = r.id and lim.object = 'companies'
    where u.status = 'active' and (r.is_admin or (exists (select 1 from grants g where g.role_id = r.id and g.object = 'cap' and g.object_id = ${cap})
      ${companyId ? db`and (lim.role_id is null or lim.rights->'only' ? ${companyId})` : db``}))`).map((r) => r.id);
}
export function needMain(): string {
  const main = mainCurrency();
  if (!main) throw bad('Сначала выберите основную валюту: «Финансы», «Настройки»');
  return main;
}

/** Экраны финансов и справочники у всех перечитают данные. */
export async function changed(tx: Db, directory = false): Promise<void> {
  await emit(tx, 'push', { userIds: 'all', topic: 'finance' });
  if (directory) await emit(tx, 'push', { userIds: 'all', topic: 'processes' });
}

// ——— Excel ———

export interface Column<T> {
  name: string;
  width?: number;
  get: (row: T) => string | number | null | undefined;
  /** Валюта числа: сумма приходит в минимальных единицах. */
  money?: (row: T) => string | null;
  date?: boolean;
}
export interface Sheet<T = any> {
  name: string;
  columns: Column<T>[];
  rows: T[];
}
export function sendSheets(reply: FastifyReply, file: string, sheets: Sheet[]) {
  const out = new PassThrough();
  const book = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: out, useStyles: true });
  const write = async () => {
    for (const s of sheets) {
      const sheet = book.addWorksheet(s.name.replace(/[\\/:*?[\]]/g, ' ').slice(0, 31), { views: [{ state: 'frozen', ySplit: 1 }] });
      sheet.columns = s.columns.map((c) => ({ width: c.width ?? 18 }));
      const head = sheet.addRow(s.columns.map((c) => c.name));
      head.font = { bold: true };
      head.commit();
      for (const [i, r] of s.rows.entries()) {
        const line = sheet.addRow(
          s.columns.map((c) => {
            const v = c.get(r) ?? null;
            if (v === null) return null;
            if (c.money) return toMajor(v as number, c.money(r));
            return c.date ? new Date(`${v}T00:00:00Z`) : v;
          }),
        );
        s.columns.forEach((c, k) => {
          if (c.money) line.getCell(k + 1).numFmt = excelMoney(c.money(r));
          if (c.date) line.getCell(k + 1).numFmt = excelDate();
        });
        line.commit();
        // Даём серверу ответить другим людям между пачками.
        if (i % 1000 === 999) await new Promise((done) => setImmediate(done));
      }
      sheet.commit();
    }
    await book.commit();
  };
  write().catch((e) => out.destroy(e as Error));
  return reply
    .header('content-disposition', `attachment; filename="export.xlsx"; filename*=UTF-8''${encodeURIComponent(`${file}.xlsx`)}`)
    .header('x-content-type-options', 'nosniff').header('cache-control', 'no-store')
    .type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').send(out);
}
