// «Настройки → API»: ключи, веб-хуки с журналом отправок и описание операций.
import { Redirect, Route, Switch, useLocation } from 'wouter';
import { tr } from '@crm/shared/i18n';
import { useCan } from '../../../app/session';
import { Segmented } from '../../../ui/kit';
import './api.css';
import { Hooks } from './Hooks';
import { Keys } from './Keys';
import { Operations } from './Operations';

export default function Api() {
  const [path, go] = useLocation();
  const [agents, settings] = [useCan('agents'), useCan('settings')];
  const tabs = [
    ...(agents ? [{ value: '/settings/api', label: tr('Ключи') }] : []), ...(settings ? [{ value: '/settings/api/hooks', label: tr('Веб-хуки') }] : []), ...(agents ? [{ value: '/settings/api/operations', label: tr('Операции⟨API⟩') }] : []),
  ];
  return (
    <div className="api">
      {tabs.length > 1 && <Segmented label={tr('API')} value={path} onChange={go} options={tabs} />}
      <Switch>
        {agents && <Route path="/settings/api"><Keys /></Route>}
        {settings && <Route path="/settings/api/hooks"><Hooks /></Route>}
        {agents && <Route path="/settings/api/operations"><Operations /></Route>}
        <Route><Redirect to={tabs[0].value} replace /></Route>
      </Switch>
    </div>
  );
}
