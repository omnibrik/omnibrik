import { useInfiniteQuery } from '@tanstack/react-query';
import { ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'wouter';
import { locale, tr } from '@crm/shared/i18n';
import { LAST_DAY } from '@crm/shared/zone';
import { api, useGet, type ApiFail } from '../../app/api';
import { useDirectory } from '../../app/session';
import { Empty, Loading, Picker, Select } from '../../ui/kit';
import { ACTIONS, details, ENTITIES, linkOf } from './words';

interface Entry {
  id: number;
  at: string;
  userId: string | null;
  action: string;
  entity: string;
  entityId: string | null;
  title: string;
  data: unknown;
}
const EMPTY = { userId: '', action: '', entity: '', search: '', from: '', to: '' };

function Row({ entry }: { entry: Entry }) {
  const d = useDirectory();
  const [open, setOpen] = useState(false);
  const lines = details(entry.data, d);
  const link = linkOf(entry.entity, entry.entityId);
  return (
    <li className="audit-item">
      <div className="audit-row">
        <time dateTime={entry.at}>{new Date(entry.at).toLocaleString(locale(), { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' })}</time>
        <span className="audit-who">{entry.userId ? (d.user(entry.userId)?.name ?? '…') : tr('Система')}</span>
        <span><b>{ACTIONS[entry.action] ?? entry.action}</b>{entry.action !== 'login' && <> · {ENTITIES[entry.entity] ?? entry.entity}{entry.title && <>: {link ? <Link href={link}>{entry.title}</Link> : entry.title}</>}</>}</span>
        {lines.length > 0 && <button type="button" className="icon-btn" aria-expanded={open} aria-label={tr('Подробности')} onClick={() => setOpen(!open)}><ChevronRight size={16} /></button>}
      </div>
      {open && (
        <dl className="audit-data">
          {lines.map((l, i) => <div key={i}><dt>{l.name}</dt><dd>{l.was !== undefined && <><s>{l.was}</s> → </>}{l.now}</dd></div>)}
        </dl>
      )}
    </li>
  );
}

export function Audit() {
  const d = useDirectory();
  const [f, setF] = useState(EMPTY);
  const set = (patch: Partial<typeof EMPTY>) => setF({ ...f, ...patch });
  const known = useGet<{ actions: string[]; entities: string[] }>('/audit/values');
  const query = new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString();
  const list = useInfiniteQuery<{ items: Entry[]; more: boolean }, ApiFail, { pages: { items: Entry[]; more: boolean }[] }, string[], number>({
    queryKey: [`/audit?${query}`, 'pages'],
    queryFn: ({ pageParam }) => api.get(`/audit?${query}${pageParam ? `&before=${pageParam}` : ''}`),
    initialPageParam: 0,
    getNextPageParam: (last) => (last.more ? last.items.at(-1)!.id : undefined),
    placeholderData: (old) => old,
  });
  const options = (words: Record<string, string>, values: string[] = []) => [{ value: 'all', label: tr('Все') }, ...values.map((v) => ({ value: v, label: words[v] ?? v })).sort((a, b) => a.label.localeCompare(b.label, 'ru'))];
  const items = list.data?.pages.flatMap((p) => p.items);
  return (
    <>
      <div className="audit-filters">
        <div className="input-field"><span>{tr('Кто')}</span><Picker label={tr('Кто')} placeholder={tr('Все')} value={f.userId ? [f.userId] : []} onChange={([v]) => set({ userId: v ?? '' })} options={d.users.map((u) => ({ value: u.id, label: u.name, hint: u.active ? undefined : tr('Не работает') }))} /></div>
        <div className="input-field"><span>{tr('Действие')}</span><Select label={tr('Действие')} value={f.action || 'all'} onChange={(v) => set({ action: v === 'all' ? '' : v })} options={options(ACTIONS, known.data?.actions)} /></div>
        <div className="input-field"><span>{tr('С чем')}</span><Select label={tr('С чем')} value={f.entity || 'all'} onChange={(v) => set({ entity: v === 'all' ? '' : v })} options={options(ENTITIES, known.data?.entities)} /></div>
        <label className="input-field"><span>{tr('С')}</span><input type="date" className="input" value={f.from} max={f.to || LAST_DAY} onChange={(e) => set({ from: e.target.value })} /></label>
        <label className="input-field"><span>{tr('По')}</span><input type="date" max={LAST_DAY} className="input" value={f.to} min={f.from || undefined} onChange={(e) => set({ to: e.target.value })} /></label>
        <label className="input-field"><span>{tr('Название')}</span><input type="search" className="input" value={f.search} onChange={(e) => set({ search: e.target.value })} placeholder={tr('Имя, база, номер заявки')} /></label>
      </div>
      {list.error && !items ? <Empty title={tr('Журнал не загрузился')} text={list.error.message} /> : !items ? <Loading /> : items.length ? (
        <>
          <ul className="panel" aria-busy={list.isFetching}>{items.map((e) => <Row key={e.id} entry={e} />)}</ul>
          {list.hasNextPage && <div className="below"><button type="button" className="btn" disabled={list.isFetchingNextPage} onClick={() => list.fetchNextPage()}>{tr('Показать ещё')}</button></div>}
        </>
      ) : <Empty title={tr('Таких записей нет')} text={tr('Измените даты или фильтры.')}><button type="button" className="btn" onClick={() => setF(EMPTY)}>{tr('Сбросить фильтры')}</button></Empty>}
    </>
  );
}
