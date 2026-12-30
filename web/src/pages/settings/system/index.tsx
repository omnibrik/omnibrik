// «Обновления и копии»: какая версия стоит, что нового, обновить и вернуть, резервные копии. Рядом пожелания сотрудников.
import './system.css';
import { Redirect, Route, Switch, useLocation } from 'wouter';
import { tr } from '@crm/shared/i18n';
import { Segmented } from '../../../ui/kit';
import { Updates } from './Updates';
import { Wishes } from './Wishes';

export default function SystemPage() {
  const [path, go] = useLocation();
  return (
    <div className="sys">
      <Segmented label={tr('Обновления и копии')} value={path} onChange={go} options={[{ value: '/settings/system', label: tr('Обновления и копии') }, { value: '/settings/system/wishes', label: tr('Пожелания⟨от сотрудников⟩') }]} />
      <Switch>
        <Route path="/settings/system"><Updates /></Route>
        <Route path="/settings/system/wishes"><Wishes /></Route>
        <Route><Redirect to="/settings/system" replace /></Route>
      </Switch>
    </div>
  );
}
