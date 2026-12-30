// Главная: что делать сегодня, что ждёт решения, что запустить и свои показатели.
import { ArrowRight, Play } from 'lucide-react';
import { Suspense, useState } from 'react';
import { Link } from 'wouter';
import { locale, tr } from '@crm/shared/i18n';
import type { Home } from '@crm/shared/report';
import { isAdmin } from '@crm/shared/rights';
import type { TaskCard } from '@crm/shared/runtime';
import { useGet } from '../../app/api';
import { useDirectory, useMe } from '../../app/session';
import { Empty, Icon, Loading, PageHead } from '../../ui/kit';
import { HomeNews } from '../company/HomeNews';
import { Duties } from '../knowledge/Duties';

import { Result, type Pick } from '../reports/Result';
import '../reports/reports.css';
import { TaskCards } from '../tasks/Cards';
import { useNow } from '../tasks/parts';
import { part } from '../../ui/part';
import './home.css';

const Drill = part(() => import('../reports/Drill'), 'Drill');
const SectionView = part(() => import('../sections'), 'SectionView');
const StartDialog = part(() => import('../tasks/StartDialog'), 'StartDialog');
const SHOWN = 6;
function List({ title, late, list, more, now }: { title: string; late?: boolean; list: TaskCard[]; more: string; now: number }) {
  if (!list.length) return null;
  return (
    <section className="hm-group">
      <h2 data-late={late || undefined}>{title} <span>{list.length}</span></h2>
      <div className="panel hm-tasks"><TaskCards list={list.slice(0, SHOWN)} now={now} /></div>
      {list.length > SHOWN && <Link className="link" href={more}>{tr('Показать все: {n}', { n: list.length })}</Link>}
    </section>
  );
}

function Numbers({ list }: { list: Home['numbers'] }) {
  const [pick, setPick] = useState<{ id: string; pick: Pick } | null>(null);
  if (!list.length) return null;
  return (
    <section className="hm-group" aria-label={tr('Показатели')}>
      <div className="hm-numbers">
        {list.map((n) => (
          <div key={n.id} className="panel">
            <h3>{n.link ? <Link href={n.link}>{n.name}</Link> : n.name}</h3>
            <Result r={n.result} small onPick={(p) => setPick({ id: n.id, pick: { ...p, title: n.name } })} />
          </div>
        ))}
      </div>
      {pick && <Suspense><Drill place={{ url: `/data/home/${pick.id}`, fixed: true }} pick={pick.pick} onClose={() => setPick(null)} /></Suspense>}
    </section>
  );
}

function Common() {
  const me = useMe();
  const d = useDirectory();
  const now = useNow();
  const tasks = useGet<TaskCard[]>('/tasks');
  const home = useGet<Home>('/home', { refetchInterval: 180_000 });
  const [starting, setStarting] = useState<string | null>(null);
  if (tasks.error) return <Empty title={tr('Главная не загрузилась')} text={tasks.error.message}><button type="button" className="btn" onClick={() => void tasks.refetch()}>{tr('Повторить')}</button></Empty>;
  if (!tasks.data) return <Loading />;
  const mine = tasks.data.filter((c) => c.kind === 'task' && c.assigneeId === me.id);
  const approvals = tasks.data.filter((c) => c.kind === 'approval');
  const free = tasks.data.filter((c) => c.kind === 'task' && !c.assigneeId);
  const midnight = new Date(now).setHours(24, 0, 0, 0);
  const due = (c: TaskCard) => (c.dueAt ? new Date(c.dueAt).getTime() : Infinity);
  const [late, today, later] = [mine.filter((c) => due(c) < now), mine.filter((c) => due(c) >= now && due(c) < midnight), mine.filter((c) => due(c) >= midnight)];
  const starts = d.processes.filter((p) => p.published && !p.isBlock && p.startKind === 'button' && p.grant.start);
  const nothing = !tasks.data.length;
  const newcomer = !me.access.roles.length || me.access.roles.every((r) => !r.roleId);
  const date = new Date(now).toLocaleDateString(locale(), { weekday: 'long', day: 'numeric', month: 'long' });
  return (
    <div className="page vw hm">
      <PageHead title={tr('Здравствуйте, {name}', { name: me.name })} about={`${date[0].toUpperCase()}${date.slice(1)}`} />
      <div className="hm-columns">
        <div>
          <List title={tr('Просрочено')} late list={late} more="/tasks" now={now} />
          <List title={tr('Ждёт вашего решения')} list={approvals} more="/tasks?tab=approvals" now={now} />
          <Duties className="hm-group" />
          <List title={tr('На сегодня')} list={today} more="/tasks" now={now} />
          <List title={tr('Позже')} list={later} more="/tasks" now={now} />
          {nothing && (
            <section className="hm-group hm-calm">
              {newcomer ? (
                <><h2>{tr('С чего начать')}</h2>
                  <p>{tr('Вам ещё не назначили роль, поэтому здесь пока пусто. Роль решает, какие задачи, базы и разделы вы увидите.')}</p>
                  <p>{tr('Напишите руководителю или администратору, что вы вошли: роль назначают в разделе «Сотрудники», и всё появится сразу, без повторного входа.')}</p>
                  <Link href="/me" className="btn">{tr('Открыть личный кабинет')}</Link></>
              ) : (
                <><h2>{tr('Всё сделано')}</h2>
                  <p>{starts.length ? tr('Новая задача появится здесь сама. А пока можно запустить процесс из списка на этой странице.') : tr('Новая задача появится здесь сама, когда до вас дойдёт заявка.')}</p>
                  {isAdmin(me.access) && <Link href="/processes" className="btn">{tr('Открыть процессы')}</Link>}</>
              )}
            </section>
          )}
          {free.length > 0 && <Link href="/tasks?tab=free" className="panel hm-free"><span><b>{tr('Свободные задачи: {n}', { n: free.length })}</b><small>{tr('Их может взять любой, у кого ваша роль')}</small></span><ArrowRight size={17} aria-hidden="true" /></Link>}
          {home.data && !newcomer && <Numbers list={home.data.numbers} />}
        </div>
        <aside>
          <HomeNews className="hm-group" />
          {starts.length > 0 && (
            <section className="hm-group">
              <h2>{tr('Запустить')}</h2>
              <ul className="panel hm-starts">{starts.map((p) => <li key={p.id}><button type="button" onClick={() => setStarting(p.id)}><Icon name={p.icon} size={17} /><span>{p.name}</span><Play size={14} aria-hidden="true" /></button></li>)}</ul>
            </section>
          )}
          <Link href="/finance/mine" className="panel hm-free"><span><b>{tr('Мои начисления')}</b><small>{tr('Комиссии, премии и расчётные листы')}</small></span><ArrowRight size={17} aria-hidden="true" /></Link>
        </aside>
      </div>
      {starting && <Suspense><StartDialog processId={starting} open onOpenChange={() => setStarting(null)} /></Suspense>}
    </div>
  );
}

export default function Page() {
  const { home } = useMe();
  return home ? <SectionView key={home} id={home} /> : <Common />;
}
