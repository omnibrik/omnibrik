// Раздел «Базы»: список, сама база, её настройки.
import { Route, Switch } from 'wouter';
import './bases.css';
import { BaseList } from './List';
import { Watermark } from './Watermark';
import { part } from '../../ui/part';

const BasePage = part(() => import('./BasePage'), 'BasePage');
const Doubles = part(() => import('./Doubles'), 'Doubles');
const Settings = part(() => import('./Settings'), 'Settings');

export default function Page() {
  return (
    <>
      <Switch>
        <Route path="/bases"><BaseList /></Route>
        <Route path="/bases/:id/settings">{({ id }) => <Settings key={id} id={id} />}</Route>
        <Route path="/bases/:id/doubles">{({ id }) => <Doubles key={id} id={id} />}</Route>
        <Route path="/bases/:id">{({ id }) => <BasePage key={id} id={id} />}</Route>
      </Switch>
      <Watermark />
    </>
  );
}
