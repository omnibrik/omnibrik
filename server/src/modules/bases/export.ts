// Выгрузка в Excel и CSV: те же строки и поля, что сотрудник видит на экране.
import { PassThrough, Readable } from 'node:stream';
import ExcelJS from 'exceljs';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { decimalText, hrefOf, isCovered, isGroup, kindOf, toHuman, urlFieldOf, type FieldDef, type Filter, type RowData } from '@crm/shared/fields';
import { currencyOf, excelDate, excelMoney } from '@crm/shared/money';
import { read } from '../../core/read.ts';
import { lang, locale, tr } from '@crm/shared/i18n';
import { me, needBase } from '../../core/access.ts';
import { AppError } from '../../core/errors.ts';
import { companyToday, inWords } from '../../core/lang.ts';
import { audit } from '../../core/events.ts';
import { afterExport } from '../guard/alerts.ts';
import { logView, needViews } from '../guard/views.ts';
import { auditPersonal, labelsFor, openBase, pick, rowsOrder, rowsWhere } from './common.ts';
import { peopleNames, plain, toText } from './convert.ts';
import { excelUrl } from './read-table.ts';
import { lookSchema } from './rows.ts';
import { knownZone } from './structure.ts';
import { dateText } from '../engine/time.ts';

type Cell = string | number | Date | null;
const BATCH = 1000;
const LINKED: Partial<ExcelJS.Font> = { name: 'Calibri', size: 11, family: 2, scheme: 'minor', color: { argb: 'FF1F4FD8' }, underline: true };
/** Больше ссылок на одном листе Excel не открывает: он сочтёт файл повреждённым. */
const MAX_LINKS = 65_000;
/** Длиннее адрес тоже портит файл: такое слово останется просто словом. */
const MAX_LINK = 2000;

/** Excel делит колонки точкой с запятой там, где запятая стоит в дробях. */
const between = () => (lang() === 'en' ? ',' : ';');
/** Значение, похожее на формулу, Excel выполнил бы при открытии. Апостроф делает его обычным текстом. */
const csvCell = (v: Cell): string => {
  if (typeof v === 'number') return decimalText(plain(v));
  const s = v === null ? '' : String(v);
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /["\r\n]/.test(safe) || safe.includes(between()) ? `"${safe.replaceAll('"', '""')}"` : safe;
};

/** Условие для журнала: искомый телефон или секрет остаётся за точками. */
const quiet = (filter: Filter, fields: FieldDef[]): Filter => ({
  ...filter, items: filter.items.map((x) => (isGroup(x) ? quiet(x, fields) : x.value !== undefined && isCovered(fields.find((f) => f.id === x.field)) ? { ...x, value: '•••' } : x)),
});

export default async function exporting(app: FastifyInstance) {
  const { sql } = app;

  app.post('/bases/:id/export', async (req, reply) => {
    const u = me(req);
    const q = read(
      lookSchema.extend({
        format: z.enum(['xlsx', 'csv']),
        /** Какие поля и в каком порядке; без списка все видимые. */
        columns: z.array(z.string().max(60)).max(250).optional(),
        tz: z.string().max(60).refine(knownZone, 'Неизвестный часовой пояс').default('UTC'),
      }),
      req.body,
    );
    const s = await openBase(sql, u, read(z.object({ id: z.guid() }), req.params).id, 'view');
    needBase(u, s.base.id, 'export');
    const fields = q.columns ? q.columns.flatMap((x) => s.fields.filter((f) => f.id === x)) : s.fields;
    const where = rowsWhere(sql, u, s, q);
    const { sql: order } = await rowsOrder(sql, s.fields, q.sort, undefined, s.open);
    const people = await peopleNames(sql);
    const [{ total }] = await sql<{ total: number }[]>`select count(*) as total from rows r where ${where}`;
    if (s.grant.limits?.list) {
      const all = (await sql<{ id: string }[]>`select r.id from rows r where ${where}`).map((r) => r.id);
      await needViews(sql, u, s.base, s.grant, 'list', all).catch((e) => {
        if (!(e instanceof AppError) || e.code !== 'limit') throw e;
        throw new AppError(429, 'limit', tr('Не выгружено: в файле {n} {n|строка|строки|строк}, а это больше вашего предела просмотров базы «{base}». Уменьшите выборку фильтром или попросите руководителя поднять предел на сегодня', { n: total, base: s.base.name }));
      });
    }
    // Ссылка под словом уходит в файл, даже если колонку с ней не выбрали: журнал называет и её.
    const under = q.format === 'xlsx' ? fields.flatMap((f) => urlFieldOf(f, s.fields) ?? []) : [];
    await audit(sql, { userId: u.id, action: 'export', entity: 'base', entityId: s.base.id, title: s.base.name, data: { format: q.format, rows: total, fields: [...new Set([...fields, ...under])].map((f) => f.name), filter: q.filter ? quiet(q.filter, s.fields) : null, search: q.search } });
    await logView(sql, u.id, { kind: 'export', baseId: s.base.id, n: total });
    await afterExport(sql, u, s.base, total);
    await auditPersonal(sql, u, s, 'base', s.base.id, s.base.name);

    const when = new Intl.DateTimeFormat(locale(), { timeZone: q.tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
    const moment = (iso: string | Date) => when.format(new Date(iso)).replace(',', '');
    interface Column { name: string; money?: FieldDef; field?: FieldDef; width: number; get: (r: { no: number; created_at: Date; owner_id: string | null; data: RowData }, names: (id: string) => string | undefined) => Cell }
    const columns: Column[] = [
      { name: tr('№'), width: 8, get: (r) => r.no },
      ...fields.flatMap((f): Column[] => {
        const k = kindOf(f);
        const main: Column = {
          name: f.name, field: f, width: k === 'long' ? 50 : k === 'date' ? 12 : 22,
          get: (r, names) => {
            const v = r.data[f.id];
            if (v === undefined) return null;
            if (k === 'number' || k === 'money') return toHuman(f, v, r.data) as number;
            if (k === 'date' && q.format === 'xlsx') return new Date(`${String(v).slice(0, 10)}T00:00:00Z`);
            if (k === 'date') return dateText(String(v));
            if (k === 'datetime') return moment(String(v));
            return toText(f, v, names, r.data);
          },
        };
        if (k !== 'money') return [main];
        // Сумма числом, валюта рядом. Если валюта и так выгружается своим полем, вторая колонка не нужна.
        if (f.currencyField && fields.some((x) => x.id === f.currencyField)) return [{ ...main, money: f }];
        return [{ ...main, money: f }, { name: tr('{name}, валюта', { name: f.name }), width: 10, get: (r) => (r.data[f.id] === undefined ? null : currencyOf(f, r.data)) }];
      }),
      { name: tr('Ответственный'), width: 22, get: (r) => (r.owner_id ? (people.get(r.owner_id) ?? null) : null) },
      { name: tr('Создана'), width: 17, get: (r) => moment(r.created_at) },
    ];

    async function* batches() {
      // Порядок считается один раз, дальше строки читаются пачками по готовому списку.
      const ids = (await sql<{ id: string }[]>`select r.id from rows r where ${where} order by ${order}`).map((r) => r.id);
      for (let i = 0; i < ids.length; i += BATCH) {
        const part = ids.slice(i, i + BATCH);
        const found = new Map((await sql`select id, no, created_at, owner_id, data from rows where id = any(${part}::uuid[]) and deleted_at is null`).map((r) => [r.id as string, r]));
        const rows = part.flatMap((id) => (found.has(id) ? [{ ...(found.get(id) as any), data: pick(found.get(id)!.data, s.fields) }] : []));
        const labels = await labelsFor(sql, u, fields, rows.map((r) => r.data));
        yield rows.map((r) => ({ data: r.data as RowData, cells: columns.map((c) => c.get(r, (id) => labels[id] ?? people.get(id))) }));
      }
    }

    const file = `${s.base.name.replace(/[\\/:*?"<>|]/g, ' ')} ${companyToday()}.${q.format}`;
    reply.header('content-disposition', `attachment; filename="export.${q.format}"; filename*=UTF-8''${encodeURIComponent(file)}`).header('x-content-type-options', 'nosniff').header('cache-control', 'no-store');

    if (q.format === 'csv') {
      const comma = between();
      const lines = async function* () {
        yield `\ufeff${columns.map((c) => csvCell(c.name)).join(comma)}\r\n`;
        for await (const rows of batches()) yield `${rows.map((r) => r.cells.map(csvCell).join(comma)).join('\r\n')}\r\n`;
      };
      return reply.type('text/csv; charset=utf-8').send(Readable.from(inWords(lines())));
    }

    const out = new PassThrough();
    const book = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: out, useStyles: true });
    const write = async () => {
      const sheet = book.addWorksheet(s.base.name.replace(/[\\/:*?[\]]/g, ' ').slice(0, 31) || tr('Строки'), { views: [{ state: 'frozen', ySplit: 1 }] });
      sheet.columns = columns.map((c) => ({ width: c.width }));
      const head = sheet.addRow(columns.map((c) => c.name));
      head.font = { bold: true };
      head.commit();
      let links = 0;
      for await (const rows of batches()) {
        for (const r of rows) {
          const line = sheet.addRow(r.cells);
          columns.forEach((c, i) => {
            const cell = line.getCell(i + 1);
            const href = c.field && links < MAX_LINKS ? excelUrl(hrefOf(c.field, r.data[c.field.id], r.data) ?? '') : null;
            // Слово в таблице остаётся словом, а ссылка под ним нажимается, как и в системе.
            if (href && href.length < MAX_LINK && typeof r.cells[i] === 'string') {
              Object.assign(cell, { value: { text: r.cells[i], hyperlink: href }, font: LINKED });
              links++;
            }
            if (r.cells[i] instanceof Date) cell.numFmt = excelDate();
            if (c.money && r.cells[i] !== null) {
              cell.numFmt = excelMoney(currencyOf(c.money, r.data));
            }
          });
          line.commit();
        }
        // Даём серверу ответить другим людям между пачками.
        await new Promise((done) => setImmediate(done));
      }
      sheet.commit();
      await book.commit();
    };
    write().catch((e) => out.destroy(e as Error));
    return reply.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').send(out);
  });
}
