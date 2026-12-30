// «Настройки → Кабинет клиента и сайт»: что видит клиент, чат и формы на сайте, кому открыт доступ.
import { useEffect, useMemo, useState } from 'react';
import { Route, Switch } from 'wouter';
import { tr } from '@crm/shared/i18n';
import type { PortalSettings, PortalWorld } from '@crm/shared/portal';
import { api, useGet, useSend } from '../../../app/api';
import { useUnsaved } from '../../../app/leave';
import { Empty, Loading } from '../../../ui/kit';
import { SubNav } from '../../people/SubNav';
import { Cabinet } from './Cabinet';
import { Clients } from './Clients';
import './portal.css';
import { Site } from './Site';

const HOME = '/settings/portal';
export interface PartProps {
  world: PortalWorld;
  s: PortalSettings;
  set: (patch: Partial<PortalSettings>) => void;
  errors: Record<string, string>;
}

export default function PortalSettingsPage() {
  const { data, error } = useGet<PortalWorld>('/settings/portal');
  if (error && !data) return <Empty title={tr('Настройка не открылась')} text={error.message} />;
  return data ? <Page world={data} /> : <Loading />;
}
function Page({ world }: { world: PortalWorld }) {
  const saved = useMemo(() => JSON.stringify(world.settings), [world.settings]);
  const [s, setS] = useState(world.settings);
  useEffect(() => setS(JSON.parse(saved)), [saved]);
  const save = useSend(() => api.put('/settings/portal', s), { refresh: ['/settings/portal', '/portal-clients', '/inbox/channels'], done: tr('Сохранено') });
  const changed = JSON.stringify(s) !== saved;
  useUnsaved(changed);
  const part: PartProps = { world, s, set: (patch) => { save.reset(); setS((old) => ({ ...old, ...patch })); }, errors: save.error?.fields ?? {} };
  return (
    <div className="ps">
      <SubNav label={tr('Кабинет клиента и сайт')} tabs={[{ path: HOME, name: tr('Кабинет⟨клиента⟩'), show: true }, { path: `${HOME}/site`, name: tr('Чат и формы на сайте'), show: true }, { path: `${HOME}/clients`, name: tr('Клиенты'), show: true }]} />
      <Switch>
        <Route path={`${HOME}/clients`}><Clients world={world} /></Route>
        <Route path={`${HOME}/site`}><Site {...part} saved={world.settings} /></Route>
        <Route><Cabinet {...part} /></Route>
      </Switch>
      {(changed || save.error) && (
        <footer className="ps-save">
          {save.error && <p className="form-error" role="alert">{save.error.message}</p>}
          <button type="button" className="btn primary" disabled={!changed || save.isPending} onClick={() => save.mutate()}>{save.isPending ? tr('Сохраняем…') : tr('Сохранить')}</button>
          {changed && <button type="button" className="btn" onClick={() => { save.reset(); setS(world.settings); }}>{tr('Вернуть как было')}</button>}
        </footer>
      )}
    </div>
  );
}
