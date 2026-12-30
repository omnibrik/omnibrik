import { ArrowRight, Download } from 'lucide-react';
import { Link } from 'wouter';
import { tr } from '@crm/shared/i18n';
import { formatMoney } from '@crm/shared/money';
import { useGet } from '../../app/api';
import { Empty, Loading, PageHead, Pill } from '../../ui/kit';
import { capital, dayText, monthName, STATUS, type Mine } from './data';
import { Sum } from './parts';
import { AccrualRow, Breakdown } from './payroll-parts';

export function MinePage() {
  const { data, error } = useGet<Mine>('/finance/mine');
  if (error) return <Empty title={tr('Начисления не загрузились')} text={error.message} />;
  if (!data) return <Loading />;
  const sums = new Map<string, number>();
  for (const a of data.open) sums.set(a.currency, (sums.get(a.currency) ?? 0) + a.amount);
  return (
    <div className="page fin narrow-page">
      <PageHead title={tr('Мои начисления')} about={tr('Эту страницу видите только вы и те, кто готовит зарплату')} />
      {data.leads && <Link href="/finance/payroll" className="panel plain-row lead-link"><span><b>{tr('Премии и штрафы команды')}</b><small>{tr('Вы руководите командой и можете начислять её людям')}</small></span><ArrowRight size={16} aria-hidden="true" /></Link>}
      {data.open.length > 0 && (
        <section className="fin-section">
          <h2 className="team-head"><span>{tr('Ещё не утверждено')}</span><span className="num-text">{[...sums].map(([c, v]) => formatMoney(v, c)).join(' + ')}</span></h2>
          <div className="panel"><ul className="mine-open">{data.open.map((a) => <AccrualRow key={a.id} a={a} kind />)}</ul></div>
          <p className="hint">{tr('Ставка добавится, когда ведомость утвердят.')}</p>
        </section>
      )}
      {data.debts.length > 0 && (
        <section className="fin-section">
          <h2>{tr('Аванс, который ещё вычтут')}</h2>
          <div className="panel">{data.debts.map((x) => <div key={x.id} className="plain-row"><span><b>{tr('Аванс от {day}', { day: dayText(x.date) })}</b></span><Sum v={x.left} c={x.currency} /></div>)}</div>
          <p className="hint">{tr('Остаток вычтут из ближайшей зарплаты. Если её не хватит, остальное перейдёт на следующий месяц.')}</p>
        </section>
      )}
      {!data.open.length && !data.slips.length && !data.debts.length && <Empty title={tr('Начислений пока нет')} text={tr('Здесь появятся комиссии, премии и расчётный лист за каждый месяц.')} />}
      {data.slips.map((s, i) => (
        <details key={s.id} className="panel slip" open={i === 0}>
          <summary><b>{capital(monthName(s.month))}{s.kind === 'advance' && `, ${tr('аванс')}`}</b><Pill color={STATUS[s.status].color}>{s.status === 'paid' ? tr('Выплачена') : tr('Утверждена, ждёт выплаты')}</Pill><Sum v={s.item.total} c={s.item.currency} strong /></summary>
          <Breakdown item={s.item} accruals={s.accruals} paid={s.status === 'paid'} />
          <p className="slip-file"><a className="btn small as-link" href={`/api/finance/mine/${s.id}/slip`} download><Download size={15} /> {tr('Скачать листок')}</a></p>
        </details>
      ))}
    </div>
  );
}
