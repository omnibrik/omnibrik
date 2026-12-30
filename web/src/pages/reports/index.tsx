import { Route, Switch } from 'wouter';
import { ReportList } from './List';
import './reports.css';
import { part } from '../../ui/part';

const Builder = part(() => import('./Builder'), 'Builder');
const ReportPage = part(() => import('./View'), 'ReportPage');

export default function Reports() {
  return (
    <Switch>
      <Route path="/reports/new"><Builder id={null} /></Route>
      <Route path="/reports/:id/edit">{({ id }) => <Builder key={id} id={id} />}</Route>
      <Route path="/reports/:id">{({ id }) => <ReportPage key={id} id={id} />}</Route>
      <Route><ReportList /></Route>
    </Switch>
  );
}
