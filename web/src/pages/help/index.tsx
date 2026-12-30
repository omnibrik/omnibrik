// Справка: те же страницы, что в папке docs. Разметку рисует общий Markdown элементами React, HTML в неё не вставляется.
import { ArrowLeft, ArrowRight, Download, ExternalLink, Search } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation, useSearch } from 'wouter';
import { tr } from '@crm/shared/i18n';
import { PROJECT_URL } from '@crm/shared/project';
import { PageHead, Loading } from '../../ui/kit';
import { usePhone } from '../../ui/media';
import { Markdown, type Ways } from '../talk/Markdown';
import { loadHelp } from './load';
import { around, search, slug, target, type Help, type Topic } from './pages';
import { topicOf } from './topics';
import './help.css';

const images = import.meta.glob<string>('../../../../docs/img/*.png', { eager: true, query: '?url', import: 'default' });
const files = import.meta.glob<string>('../../../../docs/files/*/*.json', { eager: true, query: '?url&no-inline', import: 'default' });
const asset = (all: Record<string, string>, path: string) => Object.entries(all).find(([key]) => key.endsWith(`/${path}`))?.[1];

function useHelp(): Help | null {
  const [help, setHelp] = useState<Help | null>(null);
  const [failed, setFailed] = useState<unknown>();
  useEffect(() => void loadHelp().then(setHelp, setFailed), []);
  // Не загрузилось: эту ошибку показывает общая страница раздела.
  if (failed) throw failed;
  return help;
}

const Marked = ({ text, q }: { text: string; q: string }) => <>{around(text, q).map((x, i) => (i % 2 ? <mark key={i}>{x}</mark> : x))}</>;

function Results({ help, q }: { help: Help; q: string }) {
  const found = useMemo(() => search(help, q), [help, q]);
  if (!found.length) return <p className="hint">{tr('Ничего не нашлось. Попробуйте другое слово.')}</p>;
  return (
    <ul className="help-found">
      {found.map((f) => (
        <li key={f.topic.id}>
          <Link href={`/help/${f.topic.id}${f.at ? `?at=${encodeURIComponent(slug(f.at))}` : ''}`}>
            <b>{f.topic.title}{f.at && <small> · {f.at}</small>}</b>
            {f.text && <span><Marked text={f.text} q={q} /></span>}
          </Link>
        </li>
      ))}
    </ul>
  );
}

function SearchField({ q, onChange }: { q: string; onChange: (q: string) => void }) {
  const [, go] = useLocation();
  return (
    <form role="search" className="help-search" onSubmit={(e) => { e.preventDefault(); if (q.trim()) go(`/help?q=${encodeURIComponent(q.trim())}`); }}>
      <Search size={16} aria-hidden="true" />
      <input type="search" className="input" value={q} placeholder={tr('Найти в справке')} aria-label={tr('Найти в справке')} onChange={(e) => onChange(e.target.value)} />
    </form>
  );
}

/** Оглавление. Пришли с экрана, у которого есть своя страница: она стоит первой. */
function Start({ help }: { help: Help }) {
  const params = new URLSearchParams(useSearch());
  const [q, setQ] = useState(params.get('q') ?? '');
  const from = params.get('from');
  const near = from && help.topics.find((t) => t.id === topicOf(from));
  return (
    <div className="page help-start">
      <PageHead title={tr('Справка')} about={tr('Как работать в системе и настроить её под себя')} />
      <SearchField q={q} onChange={setQ} />
      {q.trim() ? <Results help={help} q={q} /> : (
        <>
          {near && <Link href={`/help/${near.id}`} className="help-near"><span><small>{tr('Про экран, с которого вы пришли')}</small><b>{near.title}</b></span><ArrowRight size={18} aria-hidden="true" /></Link>}
          <div className="help-groups">
            {help.groups.map((g) => (
              <section key={g} aria-label={g}>
                <h2>{g}</h2>
                <ul>{help.topics.filter((t) => t.group === g).map((t) => <li key={t.id}><Link href={`/help/${t.id}`}><b>{t.title}</b>{t.about && <small>{t.about}</small>}</Link></li>)}</ul>
              </section>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function Side({ help, now }: { help: Help; now: string }) {
  const here = useRef<HTMLAnchorElement>(null);
  // Скобки нужны: новый Chrome возвращает отсюда обещание, а React принял бы его за функцию уборки.
  useEffect(() => { here.current?.scrollIntoView({ block: 'nearest' }); }, [now]);
  return (
    <nav className="help-side" aria-label={tr('Страницы справки')}>
      {help.groups.map((g) => (
        <section key={g} aria-label={g}>
          <h2>{g}</h2>
          {help.topics.filter((t) => t.group === g).map((t) => <Link key={t.id} ref={t.id === now ? here : undefined} href={`/help/${t.id}`} aria-current={t.id === now ? 'page' : undefined}>{t.title}</Link>)}
        </section>
      ))}
    </nav>
  );
}

/** Ссылки на страницы справки остаются внутри, готовые файлы скачиваются, остальное открывается на странице проекта. */
const waysOf = (id: string): Ways => ({
  link: (href, children) => {
    const to = target(id, href);
    if (!to) return undefined;
    if ('page' in to) return <Link href={`/help/${to.page}${to.at ? `?at=${encodeURIComponent(to.at)}` : ''}`}>{children}</Link>;
    const file = asset(files, to.file.replace(/^docs\//, ''));
    if (file) return <a href={file} download={to.file.split('/').pop()}><Download size={14} aria-hidden="true" /> {children}</a>;
    return <a href={`${PROJECT_URL}/blob/main/${to.file}`} target="_blank" rel="noopener noreferrer">{children} <ExternalLink size={13} aria-hidden="true" /></a>;
  },
  image: (href, label) => {
    const src = asset(images, href.split('/').pop()!);
    return src ? <img src={src} alt={label} loading="lazy" /> : label;
  },
});

function Page({ help, topic }: { help: Help; topic: Topic }) {
  const at = new URLSearchParams(useSearch()).get('at');
  const text = useRef<HTMLElement>(null);
  const phone = usePhone();
  const ways = useMemo(() => waysOf(topic.id), [topic.id]);
  const i = help.topics.indexOf(topic);
  const next = help.topics[i + 1]?.group === topic.group ? help.topics[i + 1] : null;
  useEffect(() => {
    const head = at && [...(text.current?.querySelectorAll('h4') ?? [])].find((h) => slug(h.textContent ?? '') === at);
    if (head) head.scrollIntoView({ block: 'start' });
    else text.current?.closest('.help-main')?.scrollTo(0, 0);
  }, [topic, at]);
  return (
    <div className="help">
      {!phone && <Side help={help} now={topic.id} />}
      <div className="help-main">
        <article className="help-page" ref={text}>
          <Link href="/help" className="help-all"><ArrowLeft size={15} aria-hidden="true" /> {tr('Вся справка')}</Link>
          <PageHead title={topic.title} />
          <div className="help-text"><Markdown text={help.text(topic.id) ?? ''} ways={ways} /></div>
          {next && <Link href={`/help/${next.id}`} className="help-near"><span><small>{tr('Дальше')}</small><b>{next.title}</b></span><ArrowRight size={18} aria-hidden="true" /></Link>}
        </article>
      </div>
    </div>
  );
}

export default function HelpPage(): ReactNode {
  const [path] = useLocation();
  const help = useHelp();
  if (!help) return <Loading />;
  const id = decodeURI(path).replace(/^\/help\/?/, '').replace(/\/$/, '');
  const topic = help.topics.find((t) => t.id === id);
  // Страницу переименовали, а ссылка старая: показываем оглавление, а не пустой экран.
  return topic ? <Page key={topic.id} help={help} topic={topic} /> : <Start help={help} />;
}
