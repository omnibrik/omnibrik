// Раздел «Финансы». /finance/mine открыт каждому, /finance/payroll ещё и руководителю.
import { Redirect, Route, Switch } from 'wouter';
import { tr } from '@crm/shared/i18n';
import { Empty } from '../../ui/kit';
import { useRights } from './data';
import './finance.css';
import { part } from '../../ui/part';

const Budget = part(() => import('./Budget'), 'Budget');
const CashflowPage = part(() => import('./Cashflow'), 'CashflowPage');
const MinePage = part(() => import('./Mine'), 'MinePage');
const Operations = part(() => import('./Operations'), 'Operations');
const OverviewPage = part(() => import('./Overview'), 'OverviewPage');
const PayrollList = part(() => import('./PayrollList'), 'PayrollList');
const PayrollMonth = part(() => import('./PayrollMonth'), 'PayrollMonth');
const Rates = part(() => import('./Rates'), 'Rates');
const FinanceSettings = part(() => import('./Settings'), 'FinanceSettings');

export default function Page() {
  const r = useRights();
  return (
    <Switch>
      <Route path="/finance/mine"><MinePage /></Route>
      {r.pay && <Route path="/finance/payroll"><PayrollList /></Route>}
      {r.pay && <Route path="/finance/payroll/:month">{({ month }) => <PayrollMonth key={month} month={month} />}</Route>}
      {!r.inside && <Route path="/finance"><Redirect to="/finance/mine" replace /></Route>}
      {!r.inside && <Route><Empty title={tr('Раздел закрыт')} text={tr('Финансы видят финансисты и руководство. Свои начисления смотрите на странице «Мои начисления».')} /></Route>}
      <Route path="/finance"><OverviewPage /></Route>
      {r.money && <Route path="/finance/operations"><Operations /></Route>}
      {r.money && <Route path="/finance/budget"><Budget /></Route>}
      {r.money && <Route path="/finance/cashflow"><CashflowPage /></Route>}
      <Route path="/finance/rates"><Rates /></Route>
      {(r.settings || r.close) && <Route path="/finance/settings"><FinanceSettings /></Route>}
      <Route><Empty title={tr('Такой страницы нет')} text={tr('Возможно, ссылка неполная или у вашей роли нет к ней доступа.')} /></Route>
    </Switch>
  );
}
