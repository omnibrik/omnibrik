import { useState } from 'react';
import { Bar, BarChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Link } from 'wouter';
import { tr } from '@crm/shared/i18n';
import { useGet } from '../../app/api';
import { Empty, Loading, Segmented, Select } from '../../ui/kit';
import { addMonths, capital, lastDay, monthName, monthShort, query, thisMonth, useAccounts, type Cashflow } from './data';
import { useCompany } from './company';
import { compact, ExportLink, Head, Note, Round, Sum } from './parts';

const BY = { category: tr('По статьям'), team: tr('По командам'), project: tr('По проектам') } as const;
const PARAM = { category: 'categoryId', team: 'teamId', project: 'projectId' } as const;

function Tip({ active, payload, label, currency }: { active?: boolean; payload?: readonly { dataKey?: unknown; value?: unknown }[]; label?: unknown; currency: string | null }) {
  if (!active || !payload?.length) return null;
  const get = (k: string) => Number(payload.find((p) => p.dataKey === k)?.value ?? 0);
  return (
    <div className="chart-tip">
      <p>{capital(monthName(String(label)))}</p>
      <p><i data-key="in" /><b><Sum v={get('income')} c={currency} /></b> {tr('доходы')}</p>
      <p><i data-key="out" /><b><Sum v={get('expense')} c={currency} /></b> {tr('расходы')}</p>
      <p><i /><b><Sum v={get('income') - get('expense')} c={currency} sign /></b> {tr('разница')}</p>
    </div>
  );
}

function Difference({ main }: { main: string | null }) {
  const { company } = useCompany();
  const list = (useAccounts().data ?? []).filter((a) => (!company || a.companyId === company) && a.currency !== main && (a.balance || a.difference));
  if (!list.length) return null;
  return (
    <section className="fin-section">
      <h2>{tr('Курсовая разница')}</h2>
      <p className="hint">{tr('Сколько остаток валютного счёта стоит сегодня против того, во сколько его учли в день операций.')}</p>
      <div className="table-wrap">
        <table className="fin-table">
          <thead><tr><th>{tr('Счёт')}</th><th className="r">{tr('Остаток')}</th><th className="r">{tr('Сегодня в {main}', { main: main ?? '' })}</th><th className="r">{tr('Разница')}</th></tr></thead>
          <tbody>
            {list.map((a) => (
              <tr key={a.id}>
                <th scope="row">{a.name}</th><td className="r"><Sum v={a.balance} c={a.currency} /></td><td className="r"><Sum v={a.main} c={main} /></td>
                <td className="r">{a.difference === null ? <span className="hint">{a.main === null ? tr('нет курса') : tr('не посчитать: {n} {n|сумма|суммы|сумм} без курса', { n: a.missing })}</span> : <Sum v={a.difference} c={main} sign strong />}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export function CashflowPage() {
  const [to, setTo] = useState(thisMonth());
  const [span, setSpan] = useState('6');
  const [by, setBy] = useState<keyof typeof BY>('category');
  const from = addMonths(to, 1 - Number(span));
  const { company } = useCompany();
  const q = query({ from, to, by, company });
  const { data, error, isPlaceholderData } = useGet<Cashflow>(`/finance/cashflow${q}`, { placeholderData: (old) => old });
  const total = (v: number[]) => v.reduce((a, b) => a + b, 0);
  const link = (id: string | null, kind: string, m?: string) => `/finance/operations${query({ from: `${m ?? data!.months[0]}-01`, to: lastDay(m ?? data!.months.at(-1)!), kind, [PARAM[by]]: id ?? 'none' })}`;
  return (
    <div className="page fin">
      <Head byCompany title={tr('Движение денег')} about={data?.currency ? tr('Общий итог в {currency} по курсу на день операции. Переводы между счетами в него не входят', { currency: data.currency }) : undefined} actions={<ExportLink url={`/finance/cashflow/export${q}`} />} />
      <div className="fin-filters flow">
        <Select label={tr('Последний месяц')} value={to} onChange={setTo} options={Array.from({ length: 36 }, (_, i) => addMonths(thisMonth(), -i)).map((m) => ({ value: m, label: tr('По {month}', { month: monthName(m) }) }))} />
        <Select label={tr('Сколько месяцев')} value={span} onChange={setSpan} options={[{ value: '1', label: tr('Один месяц') }, { value: '3', label: tr('3 месяца') }, { value: '6', label: tr('6 месяцев') }, { value: '12', label: tr('12 месяцев') }, { value: '24', label: tr('24 месяца') }]} />
        <Segmented label={tr('Разрез')} value={by} onChange={setBy} options={Object.entries(BY).map(([value, label]) => ({ value: value as keyof typeof BY, label }))} />
      </div>
      {error && <Empty title={tr('Отчёт не загрузился')} text={error.message} />}
      {!data && !error && <Loading />}
      {data && (
        <div data-old={isPlaceholderData || undefined} className="fin-list">
          {data.missing > 0 && <Note>{tr('В общий итог не вошло: {n} {n|операция|операции|операций} без курса.', { n: data.missing })} <Link className="link" href={`/finance/operations${query({ from: `${data.months[0]}-01`, to: lastDay(data.months.at(-1)!), unrated: 1 })}`}>{tr('Показать их')}</Link></Note>}
          {!data.rows.length && !data.between ? <Empty title={tr('За это время операций не было')} text={tr('Выберите другой период или внесите операции.')} /> : (
            <>
              <div className="panel chart" aria-hidden="true">
                <div className="legend"><span><i data-key="in" /> {tr('Доходы')}</span><span><i data-key="out" /> {tr('Расходы')}</span></div>
                <ResponsiveContainer width="100%" height={250}>
                  <BarChart data={data.months.map((month, i) => ({ month, income: data.income[i], expense: data.expense[i] }))} barGap={2} barCategoryGap="28%" margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
                    <CartesianGrid vertical={false} stroke="var(--line)" />
                    <XAxis dataKey="month" tickFormatter={monthShort} tickLine={false} axisLine={false} tick={{ fill: 'var(--ink-2)', fontSize: 12.5 }} minTickGap={12} />
                    <YAxis tickFormatter={(v) => compact(v, data.currency)} tickLine={false} axisLine={false} width={64} tick={{ fill: 'var(--ink-2)', fontSize: 12.5 }} />
                    <ReferenceLine y={0} stroke="var(--line-2)" />
                    <Tooltip cursor={{ fill: 'color-mix(in srgb, var(--ink) 5%, transparent)' }} content={(p) => <Tip active={p.active} payload={p.payload as never} label={p.label} currency={data.currency} />} />
                    <Bar dataKey="income" fill="var(--chart-in)" maxBarSize={24} radius={[4, 4, 0, 0]} isAnimationActive={false} />
                    <Bar dataKey="expense" fill="var(--chart-out)" maxBarSize={24} radius={[4, 4, 0, 0]} isAnimationActive={false} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
              <div className="table-wrap">
                <table className="fin-table flow-table">
                  <thead><tr><th>{BY[by]}, {data.currency}</th>{data.months.map((m) => <th key={m} className="r">{monthShort(m)}</th>)}<th className="r">{tr('Всего')}</th></tr></thead>
                  {(['income', 'expense'] as const).map((kind) => (
                    <tbody key={kind}>
                      <tr className="flow-head"><th scope="row">{kind === 'income' ? tr('Доходы') : tr('Расходы')}</th>{data[kind].map((v, i) => <td key={i} className="r"><Round v={v} c={data.currency} /></td>)}<td className="r"><Round v={total(data[kind])} c={data.currency} /></td></tr>
                      {data.rows.filter((r) => r.kind === kind).map((r) => (
                        <tr key={r.id ?? 'none'}>
                          <th scope="row" data-level={1}><Link href={link(r.id, kind)}>{r.name}</Link>{r.missing > 0 && <small> {tr('без курса: {missing}', { missing: r.missing })}</small>}</th>
                          {r.values.map((v, i) => <td key={i} className="r">{v ? <Link href={link(r.id, kind, data.months[i])}><Round v={v} c={data.currency} /></Link> : <span className="hint">–</span>}</td>)}
                          <td className="r"><Round v={r.total} c={data.currency} /></td>
                        </tr>
                      ))}
                    </tbody>
                  ))}
                  {data.between && (
                    <tbody>
                      <tr className="flow-head"><th scope="row">{tr('Между своими компаниями')}</th><td colSpan={data.months.length + 1}><small>{tr('В доходы и расходы не входит')}</small></td></tr>
                      {([['arrived', tr('Пришло')], ['sent', tr('Ушло')]] as const).map(([key, title]) => <tr key={key}><th scope="row" data-level={1}>{title}</th>{data.between![key].map((v, i) => <td key={i} className="r">{v ? <Round v={v} c={data.currency} /> : <span className="hint">–</span>}</td>)}<td className="r"><Round v={total(data.between![key])} c={data.currency} /></td></tr>)}
                    </tbody>
                  )}
                  <tfoot><tr><th>{tr('Разница')}</th>{data.net.map((v, i) => <td key={i} className="r"><Round v={v} c={data.currency} sign /></td>)}<td className="r"><Round v={total(data.net)} c={data.currency} sign /></td></tr></tfoot>
                </table>
              </div>
            </>
          )}
          {data.currencies.length > 0 && (
            <section className="fin-section">
              <h2>{tr('По каждой валюте отдельно')}</h2>
              <div className="table-wrap">
                <table className="fin-table flow-table">
                  <thead><tr><th>{tr('За весь период')}</th><th className="r">{tr('Было')}</th><th className="r">{tr('Доходы')}</th><th className="r">{tr('Расходы')}</th><th className="r">{tr('Переводы')}</th><th className="r">{tr('Стало')}</th></tr></thead>
                  <tbody>{data.currencies.map((c) => (
                    <tr key={c.currency}><th scope="row">{c.currency}</th><td className="r"><Sum v={c.opening} c={c.currency} /></td><td className="r"><Sum v={total(c.income)} c={c.currency} /></td><td className="r"><Sum v={total(c.expense)} c={c.currency} /></td><td className="r"><Sum v={total(c.transfers)} c={c.currency} sign /></td><td className="r"><Sum v={c.closing.at(-1)} c={c.currency} strong /></td></tr>
                  ))}</tbody>
                </table>
              </div>
            </section>
          )}
          <Difference main={data.currency} />
        </div>
      )}
    </div>
  );
}
