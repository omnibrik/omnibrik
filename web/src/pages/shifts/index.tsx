// «График смен». Кто ведёт график, начинает с таблицы, остальные со своих смен.
import '../me/me.css';
import './shifts.css';
import type { ReactNode } from 'react';
import { Route, Switch } from 'wouter';
import { tr } from '@crm/shared/i18n';
import { Empty, PageHead } from '../../ui/kit';
import { SubNav } from '../people/SubNav';
import { usePlans } from './data';
import { Mine } from './Mine';
import { part } from '../../ui/part';

const BoardPage = part(() => import('./Board'), 'BoardPage');
const Setup = part(() => import('./Setup'), 'Setup');

export default function Shifts() {
  const plans = usePlans();
  const tabs = plans.any
    ? [{ path: '/shifts', name: tr('График'), show: true }, { path: '/shifts/mine', name: tr('Мои смены'), show: true }, { path: '/shifts/setup', name: tr('Виды смен и правила'), show: true }]
    : [{ path: '/shifts', name: tr('Мои смены'), show: true }, { path: '/shifts/team', name: tr('График команды'), show: true }];
  const page = (body: ReactNode, wide = false) => <div className="page sh" data-wide={wide || undefined}><PageHead title={tr('График смен')} /><SubNav label={tr('График смен')} tabs={tabs} />{body}</div>;
  return (
    <Switch>
      <Route path="/shifts">{plans.any ? page(<BoardPage />, true) : page(<Mine />)}</Route>
      <Route path="/shifts/mine">{page(<Mine />)}</Route>
      <Route path="/shifts/team">{page(<BoardPage />, true)}</Route>
      {plans.any && <Route path="/shifts/setup">{page(<Setup />)}</Route>}
      <Route><Empty title={tr('Такой страницы нет')} text={tr('Возможно, ссылка неполная.')} /></Route>
    </Switch>
  );
}
