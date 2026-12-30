// Текст статьи или объявления. Разметку рисует общий Markdown, здесь только то, что знает система: свои страницы, файлы и видео.
import '../talk/talk.css';
import './knowledge.css';
import { FileText } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { Link } from 'wouter';
import { tr } from '@crm/shared/i18n';
import { articleOf, fileOf, pageLink } from '@crm/shared/knowledge';
import { videoEmbed } from '@crm/shared/talk';
import { Video } from '../talk/HowTo';
import { Markdown, type Ways } from '../talk/Markdown';

/** Полный адрес этой же системы это тоже своя страница. */
const inside = (href: string): string => (typeof location !== 'undefined' && href.startsWith(`${location.origin}/`) ? href.slice(location.origin.length) : href);
/** Картинки из документа настройки остаются в той системе, откуда приехала статья. */
const left = (href: string): string | null => { const m = /^files\/(?:\d+\/)?([^/]+)$/.exec(href); try { return m && decodeURIComponent(m[1]); } catch { return m && m[1]; } };

function Picture({ id, label }: { id: string; label: string }) {
  const [failed, setFailed] = useState(false);
  const url = `/api/files/${id}`;
  if (failed) return <a href={url} target="_blank" rel="noreferrer" className="file"><FileText size={15} /><span>{label || tr('Файл')}</span></a>;
  return <span className="kb-figure"><a href={url} target="_blank" rel="noreferrer"><img src={url} alt={label} loading="lazy" onError={() => setFailed(true)} /></a>{label && <small>{label}</small>}</span>;
}
export const waysFor = (links: Record<string, string> = {}): Ways => ({
  link(href, children, alone) {
    const path = inside(href);
    const article = articleOf(path);
    if (article) return Object.hasOwn(links, article) ? <Link href={path}>{children}</Link> : <span className="kb-closed" title={tr('Эта статья вам не открыта')}>{children}</span>;
    const file = fileOf(path);
    if (file) return <a href={`/api/files/${file}`} target="_blank" rel="noreferrer" className="file"><FileText size={15} /><span>{children}</span></a>;
    const page = pageLink(path);
    if (page) return <Link href={page}>{children}</Link>;
    if (left(href)) return <span className="kb-closed">{children}</span>;
    return alone && videoEmbed(href) ? <Video url={href} /> : undefined;
  },
  image(href, label): ReactNode | undefined {
    const file = fileOf(inside(href));
    if (file) return href.endsWith('#video') ? <span className="kb-figure"><video controls preload="metadata" src={`/api/files/${file}`} aria-label={label || tr('Видео')} />{label && <small>{label}</small>}</span> : <Picture id={file} label={label} />;
    const name = left(href);
    if (name) return <span className="kb-closed">{tr('Файл «{name}» остался в другой системе. Загрузите его заново', { name })}</span>;
    return videoEmbed(href) ? <Video url={href} /> : undefined;
  },
});
export function PageText({ text, links }: { text: string; links?: Record<string, string> }) {
  const ways = useMemo(() => waysFor(links), [links]);
  return <div className="kb-text"><Markdown text={text} ways={ways} /></div>;
}
