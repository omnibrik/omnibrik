// Объявления на главной и блоком на странице раздела: коротко, с переходом к полному тексту.
import './company.css';
import { Pin } from 'lucide-react';
import { Link } from 'wouter';
import type { NewsItem, NewsPage } from '@crm/shared/company';
import { tr } from '@crm/shared/i18n';
import { mapLinks, plainText } from '@crm/shared/knowledge';
import { useGet } from '../../app/api';
import { useDirectory, useMe } from '../../app/session';
import { Loading } from '../../ui/kit';
import { clock } from '../talk/parts';

function Short({ n }: { n: NewsItem }) {
  const d = useDirectory();
  const me = useMe();
  const asks = n.must && !n.confirmed && n.authorId !== me.id;
  return (
    <li>
      <Link href={`/company/news/${n.id}`}>
        <b>{n.pinned && <Pin size={13} aria-label={tr('Закреплено')} />}{n.title}</b>
        <span>{plainText(mapLinks(n.text, (l) => (l.image ? '' : null))).replace(/([^.!?:;,])\n/g, '$1. ').slice(0, 180)}</span>
        <small data-must={asks || undefined}>{asks ? tr('Важное: откройте и подтвердите') : `${d.user(n.authorId)?.name ?? ''}, ${clock(n.publishedAt!)}`}</small>
      </Link>
    </li>
  );
}
export function HomeNews({ className }: { className?: string }) {
  const { data } = useGet<NewsItem[]>('/news/home');
  if (!data?.length) return null;
  return <section className={className}><h2>{tr('Объявления')}</h2><ul className="panel co-short">{data.map((n) => <Short key={n.id} n={n} />)}</ul></section>;
}
export function NewsList({ limit }: { limit: number }) {
  const { data, error } = useGet<NewsPage>(`/news?limit=${limit}`);
  if (error) return <p className="hint">{error.message}</p>;
  if (!data) return <Loading />;
  return data.items.length ? <ul className="co-short">{data.items.slice(0, limit).map((n) => <Short key={n.id} n={n} />)}</ul> : <p className="hint sb-none">{tr('Объявлений пока нет')}</p>;
}
