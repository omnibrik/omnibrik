// Объявления: лента, одно объявление с комментариями, кто прочитал.
import { ArrowLeft, Check, MessageCircle, MoreHorizontal, Pin, Plus } from 'lucide-react';
import { DropdownMenu } from 'radix-ui';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'wouter';
import type { NewsItem, NewsPage, NewsReaders } from '@crm/shared/company';
import { tr } from '@crm/shared/i18n';
import { api, refresh, useGet, useOne, useSend } from '../../app/api';
import { useDirectory, useMe } from '../../app/session';
import { Avatar, Dialog, Empty, Loading, Segmented } from '../../ui/kit';
import { say } from '../../ui/toast';
import { SendBack } from '../knowledge/SendBack';
import { PageText } from '../knowledge/Text';
import { Discussion } from '../talk/Discussion';
import { clock } from '../talk/parts';
import { ReactButton, ReactionList } from '../talk/Reactions';
import { audienceText } from './Audience';
import { useNewsScope, writesNews } from './data';
import { NewsForm } from './NewsForm';

const REFRESH = ['/news', '/company/unread'];
const seen = new Set<string>();

function Readers({ n, onClose }: { n: NewsItem; onClose: () => void }) {
  const d = useDirectory();
  const { data, error } = useGet<NewsReaders>(`/news/${n.id}/readers`);
  const state = (p: NewsReaders['people'][number]) => (p.confirmedAt ? 2 : p.seenAt ? 1 : 0);
  const list = [...(data?.people ?? [])].sort((a, b) => state(a) - state(b));
  const done = list.filter((p) => (n.must ? p.confirmedAt : p.seenAt)).length;
  return (
    <Dialog open side onOpenChange={(o) => !o && onClose()} title={n.must ? tr('Кто подтвердил') : tr('Кто видел')}>
      {error && <p className="hint">{error.message}</p>}
      {!data && !error && <Loading />}
      {data && !list.length && <p className="hint">{tr('Среди адресатов пока никого нет.')}</p>}
      {list.length > 0 && (
        <section className="kb-readers">
          <h3>{n.must ? tr('Подтвердили {n} из {all}', { n: done, all: list.length }) : tr('Видели {n} из {all}', { n: done, all: list.length })}</h3>
          <ul>{list.map((p) => <li key={p.userId}><Avatar name={d.user(p.userId)?.name ?? '?'} photo={d.user(p.userId)?.photo} /><span>{d.user(p.userId)?.name}</span><small data-state={state(p) === 2 || (state(p) === 1 && !n.must) ? 'read' : undefined}>{p.confirmedAt ? tr('Подтверждено {date}', { date: clock(p.confirmedAt) }) : p.seenAt ? tr('Открыто {date}', { date: clock(p.seenAt) }) : tr('Ещё не открыто')}</small></li>)}</ul>
        </section>
      )}
    </Dialog>
  );
}

export function NewsCard({ n, full }: { n: NewsItem; /** Отдельная страница: текст целиком. */ full?: boolean }) {
  const d = useDirectory();
  const me = useMe();
  const [, go] = useLocation();
  const scope = useNewsScope().data;
  const [win, setWin] = useState<'edit' | 'readers' | 'back' | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const [cut, setCut] = useState(false);
  const author = d.user(n.authorId);
  const out = n.state === 'published';
  // Автору подтверждать своё не нужно.
  const asked = n.must && out && n.authorId !== me.id;
  const confirm = useSend(() => api.post(`/news/${n.id}/read`, { confirm: true, rev: n.rev }), { refresh: REFRESH, done: tr('Подтверждено') });
  const back = () => void api.post(`/news/${n.id}/restore`).then(() => refresh(...REFRESH), (e: Error) => say(e.message));
  const drop = useSend(() => api.del(`/news/${n.id}`), { refresh: REFRESH, onDone: () => { if (full) go('/company'); say(tr('Объявление удалено'), back); } });
  // Картинка меняет высоту, когда загрузится: без повторного замера конец текста пропал бы, а подтвердить его уже можно было бы.
  useLayoutEffect(() => {
    const el = box.current;
    if (full || !el?.firstElementChild) return setCut(false);
    const look = () => setCut(el.scrollHeight > el.clientHeight + 8);
    look();
    const size = new ResizeObserver(look);
    size.observe(el.firstElementChild);
    return () => size.disconnect();
  }, [n.text, full]);
  // «Видел» ставится, когда весь текст побывал на экране, а не когда страница загрузилась.
  useEffect(() => {
    if (!out || n.seen || cut || seen.has(`${n.id}:${n.rev}`) || !box.current) return;
    const eye = new IntersectionObserver(([e]) => {
      if (!e.isIntersecting || document.visibilityState !== 'visible') return;
      eye.disconnect();
      seen.add(`${n.id}:${n.rev}`);
      void api.post(`/news/${n.id}/read`, {}).catch(() => undefined);
    }, { threshold: 0.1 });
    eye.observe(box.current);
    return () => eye.disconnect();
  }, [n.id, n.rev, n.seen, out, cut]);
  const reactions = { url: `/news/${n.id}/reactions`, list: n.reactions, refresh: ['/news'] };
  const item = (name: string, run: () => void) => <DropdownMenu.Item className="menu-item" onSelect={run}>{name}</DropdownMenu.Item>;
  return (
    <article className="panel co-news" data-must={(asked && !n.confirmed) || undefined}>
      <header>
        <Avatar name={author?.name ?? '?'} photo={author?.photo} />
        <div>
          <b>{author?.name}</b>
          <small>{out ? clock(n.publishedAt!) : n.state === 'planned' ? tr('Выйдет {date}', { date: clock(n.publishAt!) }) : n.asked ? tr('Ждёт проверки') : tr('Черновик')}{n.editedAt && `, ${tr('изменено')}`}{(n.edit || !n.audience.everyone) && `. ${tr('Кому: {list}', { list: audienceText(n.audience, d) })}`}</small>
        </div>
        {n.pinned && <span className="co-pin" title={tr('Закреплено')}><Pin size={15} aria-label={tr('Закреплено')} /></span>}
        {n.edit && scope && (
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild><button type="button" className="icon-btn" aria-label={tr('Объявление «{title}»: действия', { title: n.title })}><MoreHorizontal size={17} /></button></DropdownMenu.Trigger>
            <DropdownMenu.Portal><DropdownMenu.Content className="menu" align="end" sideOffset={4}>{out && item(n.must ? tr('Кто подтвердил') : tr('Кто видел'), () => setWin('readers'))}{item(tr('Изменить'), () => setWin('edit'))}{item(tr('Удалить'), () => drop.mutate())}</DropdownMenu.Content></DropdownMenu.Portal>
          </DropdownMenu.Root>
        )}
      </header>
      {n.asked && scope && (
        <div className="kb-note">
          <p>{scope.all ? (n.asked.at ? tr('Автор просит выпустить объявление {date}.', { date: clock(n.asked.at) }) : tr('Автор просит опубликовать объявление.')) : tr('Объявление прочитает тот, кто ведёт объявления, и опубликует его.')}</p>
          {scope.all && <span className="co-acts"><button type="button" className="btn small" onClick={() => setWin('back')}>{tr('Вернуть автору')}</button><button type="button" className="btn small primary" onClick={() => setWin('edit')}>{tr('Проверить и опубликовать')}</button></span>}
        </div>
      )}
      {full ? <h1>{n.title}</h1> : <h2><Link href={`/company/news/${n.id}`}>{n.title}</Link></h2>}
      <div ref={box} className="co-text" data-full={full || undefined} data-cut={cut || undefined}>{n.text.trim() && <PageText text={n.text} />}</div>
      {cut && <Link href={`/company/news/${n.id}`} className="link">{tr('Читать дальше')}</Link>}
      {asked && (n.confirmed ? <p className="co-done"><Check size={16} /> {tr('Вы подтвердили, что прочитали')}</p> : cut ? null : <button type="button" className="btn primary" disabled={confirm.isPending} onClick={() => confirm.mutate(undefined, { onError: (e) => { if (e.status === 409) void refresh('/news'); } })}><Check size={16} /> {tr('Подтверждаю, прочитано')}</button>)}
      {out && (n.reactionsOn || n.commentsOn) && (
        <footer>
          {n.reactionsOn && <ReactionList {...reactions} />}
          {n.reactionsOn && <ReactButton {...reactions} wide />}
          {n.commentsOn && !full && <Link href={`/company/news/${n.id}`} className="talk-follow"><MessageCircle size={16} /> {n.comments ? tr('Комментарии: {n}', { n: n.comments }) : tr('Комментировать')}</Link>}
        </footer>
      )}
      {win === 'edit' && scope && <NewsForm item={n} scope={scope} onClose={() => setWin(null)} />}
      {win === 'readers' && <Readers n={n} onClose={() => setWin(null)} />}
      {win === 'back' && <SendBack url={`/news/${n.id}/return`} about={n.title} refresh={REFRESH} onClose={() => setWin(null)} />}
    </article>
  );
}

export function Feed() {
  const scope = useNewsScope().data;
  const writes = writesNews(scope);
  const [tab, setTab] = useState<'feed' | 'own'>('feed');
  const [adding, setAdding] = useState(false);
  const [old, setOld] = useState<NewsPage | null>(null);
  const { data, error } = useGet<NewsPage>(`/news?tab=${tab}`);
  const items = [...(data?.items ?? []), ...(tab === 'feed' ? (old?.items ?? []) : []).filter((x) => !data?.items.some((y) => y.id === x.id))];
  const last = items.filter((n) => !n.pinned).at(-1);
  const more = useSend(() => api.get<NewsPage>(`/news?tab=feed&before=${last!.id}`), { onDone: (r) => setOld((o) => ({ items: [...(o?.items ?? []), ...r.items], more: r.more })) });
  return (
    <div className="co-feed">
      {writes && (
        <div className="co-bar">
          <Segmented label={tr('Какие объявления')} value={tab} onChange={setTab} options={[{ value: 'feed', label: tr('Лента') }, { value: 'own', label: tr('Черновики и ожидающие') }]} />
          <button type="button" className="btn primary" onClick={() => setAdding(true)}><Plus size={16} /> {tr('Написать объявление')}</button>
        </div>
      )}
      {error && <p className="hint">{error.message}</p>}
      {!data && !error && <Loading />}
      {data && !items.length && <Empty title={tab === 'own' ? tr('Черновиков нет') : tr('Объявлений пока нет')} text={tab === 'own' ? tr('Здесь лежат черновики и объявления, которые ещё не вышли.') : writes ? tr('Напишите первое: его увидят все, кому вы его адресуете.') : tr('Новости компании и вашей команды появятся здесь.')} />}
      {items.map((n) => <NewsCard key={n.id} n={n} />)}
      {tab === 'feed' && last && (old ? old.more : data?.more) && <button type="button" className="btn co-more" disabled={more.isPending} onClick={() => more.mutate()}>{tr('Показать ещё')}</button>}
      {adding && scope && <NewsForm scope={scope} onClose={() => setAdding(false)} />}
    </div>
  );
}

export function NewsOne({ id }: { id: string }) {
  const { data: n, error } = useOne<NewsItem>(`/news/${id}`);
  if (error && !n) return <Empty title={tr('Объявление недоступно')} text={error.message}><Link href="/company" className="btn">{tr('Ко всем объявлениям')}</Link></Empty>;
  if (!n) return <Loading />;
  return (
    <div className="co-feed">
      <Link href="/company" className="link co-backlink"><ArrowLeft size={15} /> {tr('Все объявления')}</Link>
      <NewsCard n={n} full />
      {n.commentsOn && n.state === 'published' && <section className="panel co-comments"><h2>{tr('Комментарии')}</h2><Discussion kind="news" id={id} label={tr('Комментарии')} /></section>}
    </div>
  );
}
