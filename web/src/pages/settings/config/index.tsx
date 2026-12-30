// «Настройки → Перенос и история»: выгрузка, загрузка со сравнением, шаблоны, откат.
import { ArrowRight } from 'lucide-react';
import { Link, Redirect, Route, Switch, useLocation } from 'wouter';
import type { Setup } from '@crm/shared/config/doc';
import { tr } from '@crm/shared/i18n';
import { useGet } from '../../../app/api';
import { useIsAdmin } from '../../../app/session';
import { Segmented } from '../../../ui/kit';
import './config.css';
import { History } from './History';
import { Templates } from './Templates';
import { Transfer } from './Transfer';

export default function Config() {
  const admin = useIsAdmin();
  const [path, go] = useLocation();
  const { data: setup } = useGet<Setup>(admin ? '/config/setup' : null);
  const left = setup && (setup.fresh || setup.skipped.length > 0);
  return (
    <div className="cfg">
      {left && <Link href="/welcome" className="settings-link cfg-continue"><span><b>{tr('Продолжить первую настройку')}</b><small>{tr('Некоторые шаги вы отложили')}</small></span><ArrowRight size={17} /></Link>}
      <Segmented label={tr('Перенос и история')} value={path} onChange={go} options={[
        { value: '/settings/config', label: tr('Перенос') }, { value: '/settings/config/templates', label: tr('Шаблоны') }, { value: '/settings/config/history', label: tr('История') },
      ]} />
      <Switch>
        <Route path="/settings/config"><Transfer /></Route>
        <Route path="/settings/config/templates"><Templates /></Route>
        <Route path="/settings/config/history"><History /></Route>
        <Route><Redirect to="/settings/config" replace /></Route>
      </Switch>
    </div>
  );
}
