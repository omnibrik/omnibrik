import { ArrowRight } from 'lucide-react';
import { Link } from 'wouter';
import { useGet } from '../../app/api';
import { Empty, Loading, Pill } from '../../ui/kit';
import { tr } from '@crm/shared/i18n';
import { count } from '@crm/shared/plural';
import { mainCurrency } from '@crm/shared/money';
import { Outstanding, payrollLink } from './Advances';
import { PayCompanies, useCompany } from './company';
import { addMonths, capital, monthName, query, STATUS, thisMonth, useRights, type PayRules, type PayStatus, type SheetKind } from './data';
import { Deductions } from './Deductions';
import { Head, Sum } from './parts';
import { PayTerms } from './PaySchemes';

export function PayrollList() {
  const { has } = useRights();
  const { company, many, name } = useCompany();
  const pay = has('payroll_prepare', 'payroll_approve');
  const rules = useGet<PayRules>(pay ? '/finance/payroll-settings' : null).data;
  const { data, error } = useGet<{ id: string; month: string; kind: SheetKind; companyId: string; status: PayStatus; people: number; total: number | null }[]>(`/finance/payrolls${query({ company })}`);
  if (error) return <Empty title={tr('Ведомости не загрузились')} text={error.message} />;
  if (!data) return <Loading />;
  const missing = [addMonths(thisMonth(), -1), thisMonth()].filter((m) => !data.some((p) => p.month === m && p.kind === 'salary'));
  const advance = has('payroll_prepare') && rules && rules.advance.mode !== 'off' && !data.some((p) => p.month === thisMonth() && p.kind === 'advance');
  const full = has('payroll_prepare', 'payroll_approve', 'personal', 'finance_operate');
  return (
    <div className="page fin">
      <Head byCompany title={tr('Зарплата')} about={full ? tr('Ведомости по месяцам: ставки, комиссии, премии, штрафы и удержания') : tr('Премии и штрафы вашей команды. Ставки и итоги видят только финансисты')} />
      <div className="panel sheet-list">
        {advance && (
          <Link href={payrollLink(thisMonth(), 'advance')} className="plain-row">
            <span><b>{tr('Аванс за {month}', { month: monthName(thisMonth()) })}</b><small>{tr('Ведомость ещё не собрана')}</small></span>
            <ArrowRight size={16} aria-hidden="true" />
          </Link>
        )}
        {missing.reverse().map((m) => (
          <Link key={m} href={`/finance/payroll/${m}`} className="plain-row">
            <span><b>{capital(monthName(m))}</b><small>{has('payroll_prepare') ? tr('Ведомость ещё не собрана') : tr('Ведомости пока нет, премии и штрафы можно внести заранее')}</small></span>
            <ArrowRight size={16} aria-hidden="true" />
          </Link>
        ))}
        {data.map((p) => (
          <Link key={p.id} href={payrollLink(p.month, p.kind, many ? p.companyId : null)} className="plain-row">
            <span><b>{capital(monthName(p.month))}{p.kind === 'advance' && `, ${tr('аванс')}`}</b><small>{many && !company && `${name(p.companyId) ?? ''}, `}{count(p.people, ['человек', 'человека', 'человек'])}</small></span>
            {full && <Sum v={p.total} c={mainCurrency()} />}
            <Pill color={STATUS[p.status].color}>{STATUS[p.status].name}</Pill>
            <ArrowRight size={16} aria-hidden="true" />
          </Link>
        ))}
      </div>
      {has('payroll_prepare', 'payroll_approve', 'personal') && <Outstanding />}
      {pay && <Deductions personal />}
      {pay && <PayCompanies />}
      {pay && <PayTerms />}
    </div>
  );
}
