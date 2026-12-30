import { Route, Switch } from 'wouter';
import { CalculatorList } from './List';
import { part } from '../../ui/part';

const CalculatorEdit = part(() => import('./Edit'), 'CalculatorEdit');
const CalculatorPage = part(() => import('./View'), 'CalculatorPage');

export default function Calculators() {
  return (
    <Switch>
      <Route path="/calculators/new">{() => <CalculatorEdit key="new" id={null} />}</Route>
      <Route path="/calculators/:id/edit">{({ id }) => <CalculatorEdit key={id} id={id} />}</Route>
      <Route path="/calculators/:id">{({ id }) => <CalculatorPage key={id} id={id} />}</Route>
      <Route><CalculatorList /></Route>
    </Switch>
  );
}
