import './knowledge.css';
import { ArrowRight } from 'lucide-react';
import { Link, Route, Switch } from 'wouter';
import { tr } from '@crm/shared/i18n';
import { articleUrl, type KbTree, type KbWaiting } from '@crm/shared/knowledge';
import { useGet } from '../../app/api';
import { useDirectory } from '../../app/session';
import { Empty, Loading } from '../../ui/kit';
import { ChoiceGroupList } from '../settings/Choices';
import { Article } from './Article';
import { useTree } from './data';
import { Duties } from './Duties';
import { Tree } from './Tree';
import { part } from '../../ui/part';

const Edit = part(() => import('./Edit'), 'Edit');

/** Что прислали на проверку, и само правило: проверять ли статьи. */
function Manage({ tree }: { tree: KbTree }) {
  const d = useDirectory();
  const { data } = useGet<KbWaiting[]>('/knowledge/waiting');
  return (
    <>
      {!!data?.length && (
        <section className="kb-duties">
          <h2>{tr('Ждут вашей проверки')} <span>{data.length}</span></h2>
          <ul className="panel kb-duty-list">{data.map((a) => <li key={a.articleId}><Link href={articleUrl(a.articleId)}><span><b>{a.title}</b>{a.by && <small>{d.user(a.by)?.name}</small>}</span><ArrowRight size={16} aria-hidden="true" /></Link></li>)}</ul>
        </section>
      )}
      {tree.sections.length > 0 && <div className="settings-parts kb-rules"><ChoiceGroupList group="talk" only={(id) => id === 'kbCheck'} title={tr('Как публикуют статьи')} /></div>}
    </>
  );
}

export default function Knowledge() {
  const { data: tree, error } = useTree();
  if (error && !tree) return <Empty title={tr('База знаний не загрузилась')} text={error.message} />;
  if (!tree) return <Loading />;
  const writes = tree.sections.some((s) => s.write);
  const text = !tree.sections.length
    ? tree.manages ? tr('Начните с раздела: нажмите «Добавить». Для каждого раздела решите, кто его читает и кто в нём пишет.') : tr('Когда администратор откроет вам раздел, статьи появятся здесь.')
    : !tree.articles.length ? (writes ? tr('Разделы готовы. Напишите первую статью или загрузите готовые файлы Markdown папкой.') : tr('Статей пока нет.')) : tr('Выберите статью в списке или найдите её по словам из текста.');
  return (
    <Switch>
      <Route path="/knowledge/a/:id/edit">{({ id }) => <Edit id={id} tree={tree} />}</Route>
      <Route path="/knowledge/a/:id">{({ id }) => <div className="kb" data-open=""><Tree tree={tree} open={id} /><div className="kb-main"><Article key={id} id={id} tree={tree} /></div></div>}</Route>
      <Route path="/knowledge">
        <div className="kb">
          <Tree tree={tree} />
          <div className="kb-main"><div className="kb-start"><Duties /><div className="kb-hello"><h2>{tree.articles.length ? tr('Инструкции, правила и ответы компании') : tr('Здесь будут статьи компании')}</h2><p className="hint">{text}</p></div>{tree.manages && <Manage tree={tree} />}</div></div>
        </div>
      </Route>
      <Route><Empty title={tr('Такой страницы нет')} text={tr('Возможно, ссылка неполная.')} /></Route>
    </Switch>
  );
}
