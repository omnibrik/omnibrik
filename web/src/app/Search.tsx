// Быстрый поиск: Ctrl+K или кнопка в меню. Ищет сервер, только по тому, что человеку открыто.
import { useQuery } from '@tanstack/react-query';
import { Search, X } from 'lucide-react';
import { Dialog } from 'radix-ui';
import { Suspense, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useLocation } from 'wouter';
import { tr } from '@crm/shared/i18n';
import type { Cabinet } from '@crm/shared/cabinet';
import type { SearchGroup, SearchHit } from '@crm/shared/report';
import { useBackCloses } from '../ui/back';
import { Icon } from '../ui/kit';
import { part } from '../ui/part';
import { api, type ApiFail, useGet } from './api';
import { pageWords, searchWords } from './lang';
import { useMe } from './session';
import './nav.css';

const StartDialog = part(() => import('../pages/tasks/StartDialog'), 'StartDialog');

type FindPages = typeof import('./find-pages').findPages;
/** Вкладки внутри разделов сайт знает сам, поэтому они появляются раньше ответа сервера. */
function useOwnPages(words: string[]): SearchHit[] {
  const { access } = useMe();
  const { data } = useGet<Cabinet>('/cabinet', { staleTime: 60_000 });
  const [find, setFind] = useState<FindPages | null>(null);
  useEffect(() => {
    searchWords();
    pageWords().then(() => import('./find-pages')).then((m) => setFind(() => m.findPages), () => {});
  }, []);
  return find ? find(access, data, words) : [];
}

/** Найденное выделяется в названии. */
function Marked({ text, words }: { text: string; words: string[] }): ReactNode {
  const safe = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).filter(Boolean);
  if (!safe.length) return text;
  return text.split(new RegExp(`(${safe.join('|')})`, 'gi')).map((x, i) => (i % 2 ? <mark key={i}>{x}</mark> : x));
}

function Finder({ onClose, onStart }: { onClose: () => void; onStart: (id: string) => void }) {
  const [, go] = useLocation();
  const [text, setText] = useState('');
  const [late, setLate] = useState('');
  const [cursor, setCursor] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const timer = setTimeout(() => setLate(text.trim()), 120);
    return () => clearTimeout(timer);
  }, [text]);
  // Прошлый ответ отменяется: медленный запрос не должен затереть свежий.
  const q = useQuery<SearchGroup[], ApiFail>({ queryKey: ['/search', late], queryFn: () => api.get(`/search?q=${encodeURIComponent(late)}`), enabled: !!late, placeholderData: (old) => (late ? old : undefined), staleTime: 5000, gcTime: 30_000 });
  // «№ 2» ищется как «2»: выделяется номер, а не каждый знак «№» в списке.
  const words = late.replace(/(^|\s)[№#]\s*(?=\d)/g, '$1').split(/\s+/);
  const found = late ? (q.data ?? []) : [];
  // Раздел целиком находит сервер, его вкладки встают следом в ту же группу.
  const top = found.find((g) => g.kind === 'pages')?.items ?? [];
  const pages = [...top, ...useOwnPages(words).filter((p) => !top.some((h) => h.link === p.link))];
  const groups = [...(pages.length ? [{ kind: 'pages', title: tr('Разделы'), items: pages }] : []), ...found.filter((g) => g.kind !== 'pages')];
  const flat = groups.flatMap((g) => g.items);
  const at = Math.min(cursor, Math.max(0, flat.length - 1));
  useEffect(() => setCursor(0), [late]);
  useEffect(() => { void list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }); }, [at, flat.length]);
  const open = (h: SearchHit | undefined) => {
    if (!h) return;
    onClose();
    if (h.start) onStart(h.start);
    else go(h.link);
  };
  const keys = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown') setCursor(flat.length ? (at + 1) % flat.length : 0);
    else if (e.key === 'ArrowUp') setCursor(flat.length ? (at - 1 + flat.length) % flat.length : 0);
    else if (e.key === 'Enter' && !e.nativeEvent.isComposing) open(flat[at]);
    else return;
    e.preventDefault();
  };
  return (
    <Dialog.Content className="find" aria-describedby={undefined} onKeyDown={keys}>
      <Dialog.Title className="skip">{tr('Поиск')}</Dialog.Title>
      <div className="find-box">
        <Search size={18} aria-hidden="true" />
        <input autoFocus role="combobox" aria-expanded={flat.length > 0} aria-controls="find-list" aria-activedescendant={flat[at] ? `find-${at}` : undefined} aria-label={tr('Поиск')} placeholder={tr('Строка, заявка, сотрудник, процесс или раздел')} value={text} onChange={(e) => setText(e.target.value)} />
        <Dialog.Close asChild><button type="button" className="icon-btn" aria-label={tr('Закрыть')}><X size={18} /></button></Dialog.Close>
      </div>
      <div className="find-list" id="find-list" role="listbox" aria-label={tr('Найдено')} ref={list}>
        {groups.map((g) => (
          <section key={g.kind} role="group" aria-label={g.title}>
            <h3>{g.title}</h3>
            {g.items.map((h) => {
              const i = flat.indexOf(h);
              return (
                <button key={h.id} id={`find-${i}`} type="button" role="option" aria-selected={i === at} tabIndex={-1} className="find-item" onMouseMove={() => setCursor(i)} onClick={() => open(h)}>
                  <Icon name={h.icon} /><span><b><Marked text={h.title} words={words} /></b>{h.about && <small><Marked text={h.about} words={words} /></small>}</span>
                </button>
              );
            })}
          </section>
        ))}
        {!late && <p className="find-none">{tr('Ищет по всему, что вам открыто: телефон, имя, номер заявки, название раздела')}</p>}
        {late && q.error && <p className="find-none">{q.error.message}</p>}
        {late && q.data && !flat.length && !q.isFetching && <p className="find-none">{late.length < 3 && !/\d/.test(late) ? tr('Напишите хотя бы три буквы: тогда найдутся и строки баз') : tr('Ничего не нашлось. Попробуйте другое слово или номер')}</p>}
      </div>
      <footer className="find-foot"><span>{tr('↑ ↓ выбрать')}</span><span>{tr('Enter открыть')}</span><span>{tr('Esc закрыть')}</span></footer>
    </Dialog.Content>
  );
}

const OPEN = 'crm-search';
/** Поиск открывают и с нижней полосы телефона. */
export const openSearch = (): void => void window.dispatchEvent(new Event(OPEN));

export function SearchButton() {
  const [open, setOpen] = useState(false);
  const [starting, setStarting] = useState<string | null>(null);
  useBackCloses(open, () => setOpen(false));
  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener(OPEN, show);
    return () => window.removeEventListener(OPEN, show);
  }, []);
  useEffect(() => {
    // По коду клавиши: в русской раскладке на этом месте буква «Л».
    const on = (e: globalThis.KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.code === 'KeyK') {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, []);
  return (
    <>
      <Dialog.Root open={open} onOpenChange={setOpen}>
        <Dialog.Trigger asChild><button type="button" className="nav-search" aria-keyshortcuts="Control+K"><Search size={17} /><span>{tr('Найти')}</span><kbd>Ctrl K</kbd></button></Dialog.Trigger>
        <Dialog.Portal><Dialog.Overlay className="find-shade" /><Finder onClose={() => setOpen(false)} onStart={setStarting} /></Dialog.Portal>
      </Dialog.Root>
      {starting && <Suspense><StartDialog processId={starting} open onOpenChange={() => setStarting(null)} /></Suspense>}
    </>
  );
}
