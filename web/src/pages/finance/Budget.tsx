import { Copy } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'wouter';
import { locale, tr } from '@crm/shared/i18n';
import { toMajor } from '@crm/shared/money';
import { api, useGet, useSend } from '../../app/api';
import { Empty, Loading } from '../../ui/kit';
import { say } from '../../ui/toast';
import { addMonths, FIN, lastDay, monthName, query, thisMonth, useRights, type BudgetItem } from './data';
import { useCompany } from './company';
import { AmountInput, Head, MonthNav, Note, Sum } from './parts';

function PlanInput({ item, month, currency, company }: { item: BudgetItem; month: string; currency: string | null; company: string | null }) {
  const shown = item.plan === null ? '' : toMajor(item.plan, currency).toLocaleString(locale(), { maximumFractionDigits: 8 });
  const [text, setText] = useState(shown);
  useEffect(() => setText(shown), [shown]);
  const save = useSend(() => api.put('/finance/budget', { month, categoryId: item.id, amount: text.trim() || null, company: company ?? undefined }), { refresh: FIN });
  const commit = () => text.replace(/\s/g, '') !== shown.replace(/\s/g, '') && save.mutate();
  return (
    <span className="plan-input" onBlur={commit} onKeyDown={(e) => {
      if (e.key === 'Escape') setText(shown);
      if (e.key !== 'Enter' && e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      // Enter записывает и ведёт к следующей статье: месяц заполняется без мыши.
      e.preventDefault();
      const all = [...document.querySelectorAll<HTMLInputElement>('.plan-input input')];
      const next = all[all.indexOf(e.target as HTMLInputElement) + (e.key === 'ArrowUp' ? -1 : 1)];
      if (next) next.focus();
      else (e.target as HTMLInputElement).blur();
    }}>
      <AmountInput label={tr('План: {name}', { name: item.name })} value={text} onChange={setText} code={currency} invalid={save.isError} />
      {save.error?.fields.amount && <small className="form-error" role="alert">{save.error.fields.amount}</small>}
    </span>
  );
}

export function Budget() {
  const { settings } = useRights();
  const { many, company } = useCompany();
  // План всегда чей-то: у всех компаний вместе его только смотрят.
  const may = settings && (!many || !!company);
  const [month, setMonth] = useState(thisMonth());
  const { data, error } = useGet<{ currency: string | null; items: BudgetItem[] }>(`/finance/budget${query({ month, company })}`, { placeholderData: (old) => old });
  const copy = useSend(() => api.post<{ copied: number }>('/finance/budget/copy', { month, company: company ?? undefined }), { refresh: FIN, onDone: (r) => say(r.copied ? tr('Скопировано: {n} {n|статья|статьи|статей}', { n: r.copied }) : tr('Все статьи уже заполнены')) });
  if (error) return <Empty title={tr('Бюджет не загрузился')} text={error.message} />;
  if (!data) return <Loading />;
  const missing = data.items.reduce((s, c) => s + c.missing, 0);
  const tree = (kind: BudgetItem['kind']) => {
    const list = data.items.filter((c) => c.kind === kind);
    const top = list.filter((c) => !list.some((p) => p.id === c.parentId));
    return top.flatMap((c) => [{ ...c, level: 0 }, ...list.filter((x) => x.parentId === c.id).map((x) => ({ ...x, level: 1 }))]);
  };
  return (
    <div className="page fin">
      <Head byCompany title={tr('Бюджет')} about={data.currency ? tr('План и факт по статьям, в {currency}', { currency: data.currency }) : undefined} actions={<>
        <MonthNav value={month} onChange={setMonth} future={12} />
        {settings && data.currency && <button type="button" className="btn" disabled={copy.isPending} onClick={() => copy.mutate()}><Copy size={16} /> {tr('Взять план за {month}', { month: monthName(addMonths(month, -1)) })}</button>}
      </>} />
      {!data.currency && <Note>{tr('Бюджет считается в основной валюте, а её пока не выбрали.')} <Link className="link" href="/finance">{tr('Выбрать')}</Link></Note>}
      {settings && !may && data.currency && <Note tone="plain">{tr('Это общий план всех компаний. Чтобы изменить его, выберите компанию.')}</Note>}
      {missing > 0 && <Note>{tr('В факт не вошло операций без курса: {missing}.', { missing })} <Link className="link" href={`/finance/operations${query({ from: `${month}-01`, to: lastDay(month), unrated: 1 })}`}>{tr('Показать')}</Link></Note>}
      {(['income', 'expense'] as const).map((kind) => {
        const list = tree(kind);
        const plan = list.reduce((s, c) => s + (c.plan ?? 0), 0);
        const fact = list.reduce((s, c) => s + c.fact, 0);
        return (
          <section key={kind} className="fin-section">
            <h2>{kind === 'income' ? tr('Доходы') : tr('Расходы')}</h2>
            <div className="table-wrap">
              <table className="fin-table budget">
                <thead><tr><th>{tr('Статья')}</th><th className="r">{tr('План')}</th><th className="r">{tr('Факт')}</th><th className="r">{tr('Осталось')}</th><th className="wide-only">{tr('Выполнение')}</th></tr></thead>
                <tbody>
                  {list.map((c) => {
                    const share = c.plan ? c.fact / c.plan : null;
                    const over = kind === 'expense' && c.plan !== null && c.fact > c.plan;
                    return (
                      <tr key={c.id}>
                        <th scope="row" data-level={c.level || undefined}><Link href={`/finance/operations${query({ from: `${month}-01`, to: lastDay(month), categoryId: c.id })}`}>{c.name}</Link>{c.archived && <small> {tr('в архиве')}</small>}</th>
                        <td className="r">{may && data.currency && !c.archived ? <PlanInput key={company} item={c} month={month} currency={data.currency} company={company} /> : c.plan === null ? <span className="hint">–</span> : <Sum v={c.plan} c={data.currency} />}</td>
                        <td className="r"><Sum v={c.fact} c={data.currency} /></td>
                        <td className="r">{c.plan === null ? <span className="hint">–</span> : <span className={over ? 'over' : ''}><Sum v={c.plan - c.fact} c={data.currency} /></span>}</td>
                        <td className="wide-only">{share !== null && <span className="meter-cell"><span className="meter" data-over={over || undefined}><i style={{ width: `${Math.min(100, share * 100)}%` }} /></span><small>{Math.round(share * 100)} %</small></span>}</td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot><tr><th>{tr('Всего')}</th><td className="r"><Sum v={plan} c={data.currency} /></td><td className="r"><Sum v={fact} c={data.currency} /></td><td className="r"><Sum v={plan - fact} c={data.currency} /></td><td className="wide-only" /></tr></tfoot>
              </table>
            </div>
          </section>
        );
      })}
    </div>
  );
}
