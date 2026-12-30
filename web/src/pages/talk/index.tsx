import './talk.css';
import { Route, Switch } from 'wouter';
import { tr } from '@crm/shared/i18n';
import { inboxScope } from '@crm/shared/rights';
import { useMe } from '../../app/session';
import { Empty } from '../../ui/kit';
import { Inbox } from './Inbox';
import { part } from '../../ui/part';

const InboxSettingsPage = part(() => import('./Settings'), 'InboxSettingsPage');

export default function InboxPages() {
  const open = inboxScope(useMe().access) !== 'none';
  return (
    <Switch>
      <Route path="/inbox/settings"><InboxSettingsPage /></Route>
      <Route path="/inbox/:id?">{({ id }) => (open ? <Inbox id={id} /> : <Empty title={tr('«Входящие» вам не открыты')} text={tr('Право отвечать клиентам даёт администратор в настройках роли.')} />)}</Route>
    </Switch>
  );
}
