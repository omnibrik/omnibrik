import { Route, Switch } from 'wouter';
import { tr } from '@crm/shared/i18n';
import { useCan } from '../../app/session';
import { Empty } from '../../ui/kit';
import { PaperList } from './List';
import { part } from '../../ui/part';

const PaperEdit = part(() => import('./Edit'), 'PaperEdit');

export default function Papers() {
  if (!useCan('processes')) return <Empty title={tr('Шаблоны документов вам не открыты')} text={tr('Их настраивает тот, кто создаёт процессы. Готовые документы лежат в карточках строк и в заявках.')} />;
  return (
    <Switch>
      <Route path="/papers/new">{() => <PaperEdit key="new" id={null} />}</Route>
      <Route path="/papers/:id">{({ id }) => <PaperEdit key={id} id={id} />}</Route>
      <Route><PaperList /></Route>
    </Switch>
  );
}
