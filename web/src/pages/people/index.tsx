// Раздел «Сотрудники»: люди, команды, роли. /people/password открывается и без прав на раздел.
import { Redirect, Route, Switch } from 'wouter';
import { useMe } from '../../app/session';
import { tr } from '@crm/shared/i18n';
import { can } from '@crm/shared/rights';
import { Empty } from '../../ui/kit';
import { People } from './People';
import './people.css';
import { part } from '../../ui/part';

const SlipPage = part(() => import('./Password'), 'SlipPage');
const RoleEditor = part(() => import('./RoleEditor'), 'RoleEditor');
const Roles = part(() => import('./Roles'), 'Roles');
const Teams = part(() => import('./Teams'), 'Teams');

export default function Page() {
  const { access } = useMe();
  const inside = (['users', 'teams', 'roles'] as const).some((c) => can(access, c));
  return (
    <Switch>
      <Route path="/people/me"><Redirect to="/me/away" replace /></Route>
      <Route path="/people/password/:id">{({ id }) => <SlipPage key={id} id={id} />}</Route>
      {!inside && <Route><Empty title={tr('Раздел закрыт')} text={tr('Сотрудниками управляют отдел кадров и администратор.')} /></Route>}
      <Route path="/people"><People /></Route>
      <Route path="/people/teams"><Teams /></Route>
      {can(access, 'roles') && <Route path="/people/roles"><Roles /></Route>}
      {can(access, 'roles') && <Route path="/people/roles/:id">{({ id }) => <RoleEditor key={id} id={id} />}</Route>}
      <Route><Empty title={tr('Такой страницы нет')} text={tr('Возможно, ссылка неполная.')} /></Route>
    </Switch>
  );
}
