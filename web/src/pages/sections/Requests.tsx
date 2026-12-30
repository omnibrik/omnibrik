// Список заявок процесса: сюда ведут пункт меню, поиск и блок раздела.
import { useInfiniteQuery } from '@tanstack/react-query';
import { Play } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useSearch } from 'wouter';
import { tr } from '@crm/shared/i18n';
import { api, steady, type ApiFail } from '../../app/api';
import { useDirectory } from '../../app/session';
import { visitProcess } from '../../app/visit';
import { Empty, Loading, PageHead, Segmented } from '../../ui/kit';
import { StartDialog } from '../tasks/StartDialog';
import { RequestCards } from './blocks';
import './sections.css';

const PAGE = 50;
interface Reply { total: number; items: Parameters<typeof RequestCards>[0]['list'] }
export default function Requests() {
  const processId = new URLSearchParams(useSearch()).get('process');
  const d = useDirectory();
  useEffect(() => { if (processId) visitProcess(processId); }, [processId]);
  const process = d.process(processId);
  const [show, setShow] = useState<'open' | 'all'>('open');
  const [text, setText] = useState('');
  const [search, setSearch] = useState('');
  const [starting, setStarting] = useState(false);
  useEffect(() => { const timer = setTimeout(() => setSearch(text.trim()), 250); return () => clearTimeout(timer); }, [text]);
  const url = `/requests?limit=${PAGE}${processId ? `&processId=${processId}` : ''}${show === 'open' ? '&status=open' : ''}${search ? `&search=${encodeURIComponent(search)}` : ''}`;
  const q = steady(useInfiniteQuery<Reply, ApiFail, { pages: Reply[] }, string[], number>({ queryKey: [url], queryFn: ({ pageParam }) => api.get(`${url}&offset=${pageParam}`), initialPageParam: 0, getNextPageParam: (last, _, offset) => (offset + PAGE < last.total ? offset + PAGE : undefined) }));
  const list = q.data?.pages.flatMap((p) => p.items) ?? [];
  const starts = process?.grant.start && process.startKind === 'button';
  return (
    <div className="page vw">
      <PageHead title={process?.name ?? tr('Заявки')} about={process ? tr('Заявки процесса, которые вам открыты') : tr('Все заявки, которые вам открыты')} actions={starts && <button type="button" className="btn primary" onClick={() => setStarting(true)}><Play size={15} /> {tr('Запустить')}</button>} />
      <div className="sb-filters">
        <Segmented label={tr('Какие заявки')} value={show} onChange={setShow} options={[{ value: 'open', label: tr('В работе') }, { value: 'all', label: tr('Все') }]} />
        <input className="input" type="search" placeholder={tr('Номер или название')} aria-label={tr('Найти заявку')} value={text} onChange={(e) => setText(e.target.value)} />
      </div>
      {q.error ? <Empty title={tr('Заявки не загрузились')} text={q.error.message} /> : q.isLoading ? <Loading /> : list.length ? (
        <><div className="panel sb-requests"><RequestCards list={list} /></div>{q.hasNextPage && <button type="button" className="btn sb-add" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>{q.isFetchingNextPage ? tr('Загружаем…') : tr('Показать ещё')}</button>}</>
      ) : <Empty title={search ? tr('Ничего не нашлось') : show === 'open' ? tr('Заявок в работе нет') : tr('Заявок пока нет')} text={search ? tr('Проверьте номер или попробуйте другое слово.') : undefined} />}
      {starting && <StartDialog processId={processId!} open onOpenChange={setStarting} />}
    </div>
  );
}
