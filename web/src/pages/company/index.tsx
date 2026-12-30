// «Компания»: объявления, чаты, кто есть кто и схема. График смен сюда добавит своя часть системы.
import '../talk/talk.css';
import '../people/people.css';
import '../knowledge/knowledge.css';
import './company.css';
import type { ReactNode } from 'react';
import { Route, Switch } from 'wouter';
import { tr } from '@crm/shared/i18n';
import { Empty, PageHead } from '../../ui/kit';
import { SubNav } from '../people/SubNav';
import { Feed, NewsOne } from './News';
import { part } from '../../ui/part';

const Chats = part(() => import('./Chats'), 'Chats');
const People = part(() => import('./People'), 'People');
const Structure = part(() => import('./Structure'), 'Structure');

export default function Company() {
  const tabs = [
    { path: '/company', name: tr('Объявления'), show: true },
    { path: '/company/chats', name: tr('Чаты'), show: true },
    { path: '/company/people', name: tr('Кто есть кто'), show: true },
    { path: '/company/structure', name: tr('Схема'), show: true },
  ];
  const nav = <SubNav label={tr('Компания')} tabs={tabs} />;
  const page = (body: ReactNode) => <div className="page co"><PageHead title={tr('Компания')} />{nav}{body}</div>;
  return (
    <Switch>
      <Route path="/company">{page(<Feed />)}</Route>
      <Route path="/company/news/:id">{({ id }) => page(<NewsOne key={id} id={id} />)}</Route>
      <Route path="/company/chats/:id?">{({ id }) => <div className="co-full" data-chat={id ? '' : undefined}><header><h1>{tr('Компания')}</h1>{nav}</header><Chats id={id} /></div>}</Route>
      <Route path="/company/people/:id?">{({ id }) => page(<People id={id} />)}</Route>
      <Route path="/company/structure">{page(<Structure />)}</Route>
      <Route><Empty title={tr('Такой страницы нет')} text={tr('Возможно, ссылка неполная.')} /></Route>
    </Switch>
  );
}
