// Каркас настроек: слева страницы по группам, справа открытая. На телефоне сначала список, потом страница.
import { ArrowLeft, ChevronRight, Search } from 'lucide-react';
import { Suspense, useEffect, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'wouter';
import { inEvery, tr } from '@crm/shared/i18n';
import { searchWords } from '../../app/lang';
import { useMe } from '../../app/session';
import { Loading } from '../../ui/kit';
import { GROUPS, settingsTabs } from './tabs';
import './frame.css';
import { opens, plain } from '../../app/find-pages';

const PHONE = '(max-width: 860px)';
function usePhone(): boolean {
  const [phone, setPhone] = useState(() => matchMedia(PHONE).matches);
  useEffect(() => {
    const m = matchMedia(PHONE);
    const on = () => setPhone(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return phone;
}

export default function Frame({ children }: { children: ReactNode }) {
  const [path, go] = useLocation();
  const phone = usePhone();
  const [text, setText] = useState('');
  useEffect(searchWords, []);
  const tabs = settingsTabs(useMe().access).filter((t) => t.show);
  const words = plain(text).split(/\s+/).filter(Boolean);
  const saysOf = (t: (typeof tabs)[number]) => plain(inEvery(() => `${tr(t.name)} ${tr(GROUPS[t.group])} ${tr(t.words ?? '')}`).join(' '));
  const groups = (Object.keys(GROUPS) as (keyof typeof GROUPS)[])
    .map((id) => ({ id, name: tr(GROUPS[id]), list: tabs.filter((t) => t.group === id && words.every((w) => saysOf(t).includes(w))) }))
    .filter((g) => g.list.length);
  // «Тема» это «Оформление», а не «Система»: Enter открывает ту страницу, где с набранного начинается слово.
  const found = groups.flatMap((g) => g.list);
  const first = found.find((t) => words.every((w) => opens(saysOf(t), w))) ?? found[0];
  const best = tabs.filter((t) => path === t.path || path.startsWith(`${t.path}/`)).sort((a, b) => b.path.length - a.path.length)[0];
  // На телефоне по адресу /settings открывается список, поэтому у самой «Системы» там второй адрес.
  const link = (p: string) => (phone && p === '/settings' ? '/settings/general' : p);
  // Конструктору раздела нужна вся ширина. Одна страница списком не считается.
  const bare = /^\/settings\/sections\/./.test(path) || tabs.length < 2;
  const list = !bare && (!phone || path === '/settings');
  const Title = phone ? 'h1' : 'p';
  return (
    <div className={bare ? undefined : 'st'}>
      {list && (
        <nav className="st-nav" aria-label={tr('Настройки')}>
          <Title className="st-title">{tr('Настройки')}</Title>
          <label className="st-search">
            <Search size={15} aria-hidden="true" />
            <input type="search" className="input" value={text} placeholder={tr('Найти настройку')} aria-label={tr('Найти настройку')} onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && words.length && first) go(link(first.path)); else if (e.key === 'Escape') setText(''); }} />
          </label>
          {groups.map((g) => (
            <section key={g.id} aria-label={g.name}>
              <h2>{g.name}</h2>
              {g.list.map((t) => <Link key={t.path} href={link(t.path)} aria-current={!phone && t === best ? 'page' : undefined}><span>{tr(t.name)}</span><ChevronRight size={16} aria-hidden="true" /></Link>)}
            </section>
          ))}
          {!groups.length && <p className="hint">{tr('Ничего не нашлось. Попробуйте другое слово.')}</p>}
        </nav>
      )}
      {!(phone && list) && (
        <div className="st-page">
          {phone && !bare && <Link href="/settings" className="st-back"><ArrowLeft size={17} aria-hidden="true" /> {tr('Все настройки')}</Link>}
          <Suspense fallback={<Loading />}>{children}</Suspense>
        </div>
      )}
    </div>
  );
}
