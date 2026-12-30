// Аванс: по какому правилу его считать и кто ещё не вернул.
import { useEffect, useState } from 'react';
import { Link } from 'wouter';
import { locale, tr } from '@crm/shared/i18n';
import { formatMoney, mainCurrency, toMajor } from '@crm/shared/money';
import { api, useGet, useSend } from '../../app/api';
import { Dialog, Radios } from '../../ui/kit';
import { useCompany } from './company';
import { dayText, FIN, monthName, query, useRights, type PayRules } from './data';
import { AmountInput, CurrencyPick, Labeled, Sum } from './parts';

type Rule = PayRules['advance'];
const toForm = (r: Rule) => ({ mode: r.mode, percent: String(r.percent), amount: r.amount ? toMajor(r.amount, r.currency).toLocaleString(locale(), { maximumFractionDigits: 8, useGrouping: false }) : '', currency: r.currency ?? mainCurrency(), day: String(r.day) });

export function AdvanceRule() {
  const { data } = useGet<PayRules>('/finance/payroll-settings');
  const [v, setV] = useState<ReturnType<typeof toForm> | null>(null);
  useEffect(() => { if (data) setV(toForm(data.advance)); }, [data]);
  const save = useSend((x: NonNullable<typeof v>) => api.put('/finance/payroll-settings', { advance: { mode: x.mode, percent: Number(x.percent), day: Number(x.day), ...(x.mode === 'fixed' ? { amount: x.amount, currency: x.currency } : {}) } }), { refresh: FIN, done: tr('Сохранено') });
  if (!data || !v) return null;
  const e = save.error?.fields ?? {};
  const same = JSON.stringify(v) === JSON.stringify(toForm(data.advance));
  const half = <Labeled name={tr('Первая половина месяца: по какое число')} error={e['advance.day']}><input className="input short" inputMode="numeric" aria-label={tr('По какое число')} value={v.day} onChange={(x) => setV({ ...v, day: x.target.value.replace(/\D/g, '').slice(0, 2) })} /></Labeled>;
  return (
    <section className="fin-section">
      <h2>{tr('Аванс за месяц')}</h2>
      <p className="hint">{tr('Для аванса своя ведомость с проверкой и утверждением. Зарплата за месяц вычитает только то, что действительно выплатили.')}</p>
      <form className="final-pay form" onSubmit={(x) => { x.preventDefault(); save.mutate(v); }}>
        <Radios label={tr('Аванс за месяц')} value={v.mode} onChange={(mode) => setV({ ...v, mode })} options={[
          { value: 'off', label: tr('Не платим') }, { value: 'percent', label: tr('Процент от ставки'), hint: tr('Одинаковая доля месячной ставки каждому') },
          { value: 'fixed', label: tr('Всем одна сумма'), hint: tr('Но не больше, чем человек заработает за месяц') }, { value: 'days', label: tr('За отработанные дни первой половины'), hint: tr('Ставка за рабочие дни и одобренные часы') },
        ]} extra={{
          percent: <><Labeled name={tr('Процент')} error={e['advance.percent']}><input className="input short" inputMode="numeric" aria-label={tr('Процент')} value={v.percent} onChange={(x) => setV({ ...v, percent: x.target.value.replace(/\D/g, '').slice(0, 3) })} /></Labeled>{half}</>,
          fixed: <><Labeled name={tr('Сумма')} error={e.amount ?? e['advance.amount']}><div className="quick-sum"><AmountInput label={tr('Сумма аванса')} value={v.amount} onChange={(amount) => setV({ ...v, amount })} code={null} /><CurrencyPick value={v.currency} onChange={(currency) => setV({ ...v, currency })} /></div></Labeled>{half}</>,
          days: half,
        }} />
        {!same && <button className="btn primary" disabled={save.isPending || (v.mode === 'percent' && !Number(v.percent)) || (v.mode === 'fixed' && !v.amount.trim()) || !Number(v.day)}>{tr('Сохранить')}</button>}
      </form>
    </section>
  );
}

interface Outstanding { id: string; userId: string; name: string; companyId: string; date: string; month: string | null; amount: number; left: number; currency: string; comment: string; request: { id: string; no: number } | null }
export function Outstanding() {
  const { has } = useRights();
  const { company, many, name } = useCompany();
  const { data } = useGet<Outstanding[]>('/finance/advances');
  const [closing, setClosing] = useState<Outstanding | null>(null);
  const [reason, setReason] = useState('');
  const close = useSend((id: string) => api.post(`/finance/advances/${id}/close`, { reason }), { refresh: FIN, done: tr('Остаток больше не вычитаем'), onDone: () => setClosing(null) });
  const list = (data ?? []).filter((a) => !company || a.companyId === company);
  if (!list.length) return null;
  return (
    <section className="fin-section">
      <h2>{tr('Авансы, которые ещё не вернули')}</h2>
      <p className="hint">{tr('Ближайшая ведомость вычтет остаток сама.')}</p>
      <div className="panel">
        {list.map((a) => (
          <div key={a.id} className="plain-row">
            <span><b>{a.name}</b><small>{[a.month ? tr('за {month}', { month: monthName(a.month) }) : a.request && <Link key="r" href={`/requests/${a.request.id}`}>{tr('заявка № {no}', { no: String(a.request.no) })}</Link>, tr('выплачено {sum} {day}', { sum: formatMoney(a.amount, a.currency), day: dayText(a.date) }), many && !company && name(a.companyId)].filter(Boolean).map((x, i) => <span key={i}>{i > 0 && ' · '}{x}</span>)}</small></span>
            <Sum v={a.left} c={a.currency} strong />
            {has('payroll_approve') && <button type="button" className="btn small" onClick={() => { setReason(''); setClosing(a); }}>{tr('Не вычитать')}</button>}
          </div>
        ))}
      </div>
      {closing && (
        <Dialog open onOpenChange={(o) => !o && setClosing(null)} title={tr('Не вычитать остаток')} about={tr('Остаток аванса {sum} больше не вычтут из выплат: {name}. Отменить это решение нельзя.', { name: closing.name, sum: formatMoney(closing.left, closing.currency) })}>
          <form className="fin-dialog" onSubmit={(e) => { e.preventDefault(); close.mutate(closing.id); }}>
            <Labeled name={tr('Почему')} error={close.error?.fields.reason} hint={tr('Например, вернули наличными')}><input className="input" autoFocus aria-label={tr('Почему')} value={reason} onChange={(e) => setReason(e.target.value)} /></Labeled>
            <div className="dialog-actions"><button className="btn primary" disabled={!reason.trim() || close.isPending}>{tr('Не вычитать')}</button></div>
          </form>
        </Dialog>
      )}
    </section>
  );
}
export const payrollLink = (month: string, kind: 'salary' | 'advance', company?: string | null) => `/finance/payroll/${month}${query({ kind: kind === 'advance' ? kind : undefined, company })}`;
