// «Присмотр»: где застряло и кто где остановился. Что именно видно, решает сервер по правам смотрящего.
import { Route, Switch } from 'wouter';
import { tr } from '@crm/shared/i18n';
import type { WatchProcesses } from '@crm/shared/watch';
import { useGet } from '../../app/api';
import { Empty, PageHead } from '../../ui/kit';
import { SubNav } from '../people/SubNav';
import { Processes } from './Processes';
import './watch.css';
import { part } from '../../ui/part';

const People = part(() => import('./People'), 'People');
const Requests = part(() => import('./Requests'), 'Requests');

export default function Page() {
  // Кому открыта вкладка «Люди», выбирает администратор.
  const people = useGet<WatchProcesses>('/watch/processes').data?.people ?? false;
  return (
    <div className="page wt">
      <PageHead title={tr('Присмотр')} about={tr('Где работа остановилась и что с этим можно сделать прямо сейчас')} />
      <SubNav label={tr('Присмотр')} tabs={[
        { path: '/watch', name: tr('Процессы'), show: true }, { path: '/watch/requests', name: tr('Заявки'), show: true }, { path: '/watch/people', name: tr('Люди'), show: people },
      ]} />
      <Switch>
        <Route path="/watch" component={Processes} />
        <Route path="/watch/requests" component={Requests} />
        <Route path="/watch/people" component={People} />
        <Route><Empty title={tr('Такой страницы нет')} text={tr('Возможно, её удалили или ссылка неполная.')} /></Route>
      </Switch>
    </div>
  );
}
