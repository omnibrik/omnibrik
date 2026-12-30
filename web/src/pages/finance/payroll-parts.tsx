// Общее для ведомости и страницы «Мои начисления».
import { X } from 'lucide-react';
import { Link } from 'wouter';
import { locale, tr } from '@crm/shared/i18n';
import { formatMoney } from '@crm/shared/money';
import { DEDUCTION_BASES, rateVaried, sumOf } from '@crm/shared/payroll';
import { count } from '@crm/shared/plural';
import { IconButton } from '../../ui/kit';
import type { Slip } from '@crm/shared/payroll';
import { dayText, LINES, rateText, type Accrual, type Line, type LineKind, type PayItem } from './data';
import { Sum } from './parts';

/** Строка расчёта, которая раскрывается до отдельных начислений и заявок. */
export function Breakdown({ item, accruals, paid, onRemove }: { item: PayItem; accruals: Accrual[]; paid?: boolean; onRemove?: (a: Accrual) => void }) {
  const of = (l: Line) => accruals.filter((a) => a.kind === l.kind && a.currency === l.currency);
  const about = (l: Line) => (l.kind === 'advance' ? (item.manual ? tr('Сумма исправлена вручную') : tr('По правилу компании')) : l.kind === 'hours' ? tr('{n} ч по {price}', { n: l.hours ?? 0, price: formatMoney(l.price ?? 0, l.currency) }) : l.kind === 'salary' ? (rateVaried(item) ? tr('Ставка менялась, посчитано по дням: {days} из {n} {n|рабочего дня|рабочих дней|рабочих дней}', { days: item.days ?? '', n: item.daysTotal ?? 0 }) : item.days !== item.daysTotal && item.baseFull !== null ? tr('{days} из {n} {n|рабочего дня|рабочих дней|рабочих дней}, полная ставка {sum}', { days: item.days ?? '', n: item.daysTotal ?? 0, sum: formatMoney(item.baseFull, item.baseCurrency) }) : tr('За полный месяц')) : count(l.count, ['начисление', 'начисления', 'начислений']));
  return (
    <div className="breakdown">
      {item.lines.map((l, i) => {
        const list = of(l);
        const head = (
          <>
            <span><b>{LINES[l.kind]}</b><small>{about(l)}{l.currency !== item.currency && `, ${l.rate ? tr('{sum} по курсу {rate}', { sum: formatMoney(l.amount, l.currency), rate: rateText(l.rate) }) : formatMoney(l.amount, l.currency)}`}</small></span>
            <Sum v={l.paid} c={item.currency} />
          </>
        );
        if (!list.length) return <div key={i} className="break-line">{head}</div>;
        return (
          <details key={i} open={list.length <= 5 && l.kind !== 'percent' ? true : undefined}>
            <summary className="break-line">{head}</summary>
            <ul>{list.map((a) => <AccrualRow key={a.id} a={a} onRemove={onRemove} />)}</ul>
          </details>
        );
      })}
      {item.slip && <Cuts slip={item.slip} currency={item.currency} />}
      {item.slip?.over && <p className="hint contributions">{item.slip.over.next ? tr('Штрафы больше заработка на {sum}. Остаток вычтут из следующей зарплаты', { sum: formatMoney(item.slip.over.amount, item.currency) }) : tr('Штрафы больше заработка на {sum}. Остаток простили', { sum: formatMoney(item.slip.over.amount, item.currency) })}</p>}
      {item.total !== null || item.baseFull !== null ? <div className="break-line total"><b>{paid ? tr('Выплачено') : tr('К выплате')}</b><Sum v={item.total} c={item.currency} strong /></div> : null}
    </div>
  );
}
const percentText = (n: number) => `${n.toLocaleString(locale(), { maximumFractionDigits: 4 })}%`;
/** Между начисленным и суммой к выплате: удержания и уже выплаченный аванс. Нет ни того, ни другого: листок остаётся коротким. */
function Cuts({ slip, currency }: { slip: Slip; currency: string }) {
  if (!slip.withheld.length && !slip.advances.length && !slip.contributions.length) return null;
  const cut = slip.withheld.length > 0 || slip.advances.length > 0;
  return (
    <>
      {cut && <div className="break-line strong"><b>{tr('Начислено')}</b><Sum v={slip.accrued} c={currency} /></div>}
      {slip.withheld.map((x) => <div key={x.id} className="break-line"><span><b>{x.name}</b><small>{x.percent === null ? tr('Удержание') : tr('Удержано {percent}, {base}', { percent: percentText(x.percent), base: tr(DEDUCTION_BASES[x.base]).toLowerCase() })}</small></span><Sum v={-x.amount} c={currency} /></div>)}
      {slip.advances.map((x) => <div key={x.id} className="break-line"><span><b>{tr('Уже выплачено авансом')}</b><small>{dayText(x.date)}{x.ownCurrency !== currency && `, ${formatMoney(x.own, x.ownCurrency)}`}{x.left > 0 && `. ${tr('Останется вычесть {sum}', { sum: formatMoney(x.left, x.ownCurrency) })}`}</small></span><Sum v={-x.amount} c={currency} /></div>)}
      {slip.contributions.length > 0 && <p className="hint contributions">{tr('Сверх зарплаты компания платит {sum}: {list}. На сумму к выплате это не влияет', { sum: formatMoney(sumOf(slip.contributions), currency), list: slip.contributions.map((x) => x.name).join(', ') })}</p>}
    </>
  );
}
export function AccrualRow({ a, onRemove, kind }: { a: Accrual; onRemove?: (a: Accrual) => void; kind?: boolean }) {
  return (
    <li className="accrual">
      <span>
        {kind && `${LINES[a.kind]}: `}{a.request ? <Link href={`/requests/${a.request.id}`}>{tr('Заявка № {no}', { no: a.request.no })}{a.request.title && `, ${a.request.title}`}</Link> : a.comment || LINES[a.kind]}
        <small>{[dayText(a.date), a.request && a.comment, a.author].filter(Boolean).join(' · ')}</small>
      </span>
      <Sum v={a.amount} c={a.currency} />
      {a.mayRemove && onRemove && <IconButton label={tr('Убрать начисление')} side="left" onClick={() => onRemove(a)}><X size={15} /></IconButton>}
    </li>
  );
}
export const ADDABLE: { value: Extract<LineKind, 'bonus' | 'penalty' | 'percent' | 'task'>; label: string }[] = [{ value: 'bonus', label: tr('Премия') }, { value: 'penalty', label: tr('Штраф') }, { value: 'percent', label: tr('Процент') }, { value: 'task', label: tr('За задачу') }];
