// Расчётный листок: начислено, удержано, уже выплачено, к выплате. Файл PDF, который человек скачивает себе.
import type { FastifyReply } from 'fastify';
import type { Content, TableCell } from 'pdfmake/interfaces.js';
import { locale, tr } from '@crm/shared/i18n';
import { digitsOf, toMajor } from '@crm/shared/money';
import { rateVaried, sumOf } from '@crm/shared/payroll';
import { ourCompany } from '../../core/companies.ts';
import { conflict, missing } from '../../core/errors.ts';
import { makePdf } from '../../core/pdf.ts';
import { companyZone } from '../../core/lang.ts';
import type { Db } from '../../db.ts';
import { zoned } from '../engine/time.ts';
import { dayText, monthName } from './common.ts';
import { KINDS } from './payroll-http.ts';
import { isOpen, loadItems, sheetName, type Payroll } from './payroll.ts';

const sum = (amount: number, currency: string) => `${toMajor(amount, currency).toLocaleString(locale(), { minimumFractionDigits: Math.min(2, digitsOf(currency)), maximumFractionDigits: digitsOf(currency) })} ${currency}`;
/** Файл живёт отдельно от системы, поэтому сам говорит, окончательные ли в нём суммы. */
/** on: каким числом провели выплату. Вся зарплата ушла на вычеты, операции нет: день, когда закрыли ведомость. */
export const slipState = (p: Pick<Payroll, 'status' | 'paidAt'>, on?: string) => (p.paidAt ? tr('Выплачено {day}', { day: dayText(on ?? zoned(p.paidAt, companyZone()).date) }) : isOpen(p) ? tr('Черновик: суммы ещё не утверждены и могут измениться') : tr('Утверждено, ещё не выплачено'));

export async function sendSlip(db: Db, reply: FastifyReply, p: Payroll, userId: string) {
  const item = (await loadItems(db, p)).find((i) => i.userId === userId);
  if (!item) throw missing('Этого сотрудника в ведомости нет');
  if (!item.slip || item.total === null) throw conflict('Для части сумм нет курса, поэтому листок не посчитать');
  const { slip, currency } = item;
  const [person] = await db<{ name: string }[]>`select name from users where id = ${userId}`;
  const [paid] = p.operationId ? await db<{ date: string }[]>`select date from operations where id = ${p.operationId}` : [];
  const our = await ourCompany(db, p.companyId);
  const taxId = our.data.tax_id && our.fields.find((f) => f.id === 'tax_id');

  const right = (text: string, bold = false): TableCell => ({ text, bold, alignment: 'right', noWrap: true });
  const head = (name: string, value: string): TableCell[] => [{ text: name, bold: true, colSpan: 2, margin: [0, 6, 0, 0] }, {}, { ...(right(value, true) as object), margin: [0, 6, 0, 0] } as TableCell];
  const row = (name: string, note: string, value: string): TableCell[] => [{ text: name }, { text: note, color: '#555555' }, right(value)];
  const rows: TableCell[][] = [head(tr('Начислено'), sum(slip.accrued, currency))];
  for (const l of item.lines) {
    const note = [
      l.kind === 'salary' && item.daysTotal ? tr('{days} из {total} {total|рабочего дня|рабочих дней|рабочих дней}', { days: item.days, total: item.daysTotal }) : '',
      l.kind === 'salary' && rateVaried(item) ? tr('ставка менялась') : '',
      l.kind === 'hours' ? tr('{n} ч по {price}', { n: l.hours ?? 0, price: sum(l.price ?? 0, l.currency) }) : '',
      l.currency !== currency ? tr('{sum} по курсу {rate}', { sum: sum(l.amount, l.currency), rate: Number((l.rate ?? 0).toPrecision(8)) }) : '',
    ].filter(Boolean).join(', ');
    rows.push(row(tr(KINDS[l.kind]), note, sum(l.paid ?? 0, currency)));
  }
  if (slip.withheld.length) {
    rows.push(head(tr('Удержано'), sum(-sumOf(slip.withheld), currency)));
    for (const x of slip.withheld) rows.push(row(x.name, x.percent === null ? '' : tr('{n}%', { n: x.percent }), sum(-x.amount, currency)));
  }
  if (slip.advances.length) {
    rows.push(head(tr('Уже выплачено'), sum(-sumOf(slip.advances), currency)));
    for (const x of slip.advances) rows.push(row(tr('Аванс от {day}', { day: dayText(x.date) }), x.left ? tr('останется вернуть {sum}', { sum: sum(x.left, x.ownCurrency) }) : '', sum(-x.amount, currency)));
  }
  if (slip.over) rows.push(row(tr('Штрафы больше заработка'), slip.over.next ? tr('вычтут из следующей зарплаты') : tr('остаток простили'), sum(slip.over.amount, currency)));
  rows.push(head(tr('К выплате'), sum(item.total, currency)));
  const content: Content[] = [
    { text: our.name, fontSize: 11, bold: true }, ...(taxId ? [{ text: `${taxId.name}: ${our.data.tax_id}`, color: '#555555' }] : []),
    { text: p.kind === 'advance' ? tr('Расчётный листок: аванс за {month}', { month: monthName(p.month) }) : tr('Расчётный листок за {month}', { month: monthName(p.month) }), fontSize: 16, bold: true, margin: [0, 14, 0, 2] },
    { text: person.name, fontSize: 12, margin: [0, 0, 0, 8] },
    { table: { widths: ['auto', '*', 'auto'], body: rows }, layout: { hLineWidth: (i, node) => (i === 0 || i === node.table.body.length || i === node.table.body.length - 1 ? 0.7 : 0.3), vLineWidth: () => 0, hLineColor: () => '#bbbbbb', paddingTop: () => 4, paddingBottom: () => 4 } },
    ...(slip.contributions.length ? [{ text: tr('Сверх зарплаты компания платит взносы: {list}. На сумму к выплате они не влияют', { list: slip.contributions.map((x) => `${x.name} ${sum(x.amount, currency)}`).join(', ') }), margin: [0, 10, 0, 0] as [number, number, number, number], color: '#555555' }] : []),
    { text: slipState(p, paid?.date), margin: [0, 10, 0, 0], color: '#555555' },
  ];
  const file = await makePdf({ content, info: { title: sheetName(p) } });
  return reply.header('content-disposition', `attachment; filename="slip.pdf"; filename*=UTF-8''${encodeURIComponent(`${tr('Расчётный листок')} ${p.month}.pdf`)}`)
    .header('x-content-type-options', 'nosniff').header('cache-control', 'no-store').type('application/pdf').send(file);
}
