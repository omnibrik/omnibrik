// Телефон: полоса снизу и строка сверху с кнопкой «Назад». Что стоит в полосе, решает администратор на странице «Меню».
import { ChevronLeft, Menu } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useLocation } from 'wouter';
import { tr } from '@crm/shared/i18n';
import type { MenuEntry } from '@crm/shared/menu';
import { useInboxUnread } from '../pages/talk/unread';
import { canGoBack } from '../ui/back';
import { Icon } from '../ui/kit';
import { BrandMark } from './brand';
import { openSearch } from './Search';

/** «Мои задачи» под значком не помещаются. */
const short = (e: MenuEntry): string => (e.id === 'page:tasks' && e.name === tr('Мои задачи') ? tr('Задачи') : e.name);

export function TabBar({ bar, unread, open, onMenu, onNotices }: { bar: MenuEntry[]; unread: number; open: 'menu' | 'notices' | null; onMenu: () => void; onNotices: () => void }) {
  const [path] = useLocation();
  const at = (p: string) => (p === '/' ? path === '/' : path === p || path.startsWith(`${p}/`));
  const best = open ? null : bar.filter((e) => e.path && at(e.path.split('?')[0])).sort((a, b) => b.path!.length - a.path!.length)[0];
  const dialogs = useInboxUnread(bar.some((e) => e.path === '/inbox'));
  const inside = (e: MenuEntry) => { const n = e.id === 'notices' ? unread : e.path === '/inbox' ? dialogs : 0; return <><span className="tab-icon"><Icon name={e.icon} size={22} />{n > 0 && <b>{n > 99 ? '99+' : n}</b>}</span><small>{short(e)}</small></>; };
  return (
    <nav className="tabbar" aria-label={tr('Главные разделы')}>
      {bar.map((e) => (e.path
        ? <Link key={e.id} href={e.path} aria-current={e === best ? 'page' : undefined}>{inside(e)}</Link>
        : <button key={e.id} type="button" aria-expanded={e.id === 'notices' ? open === 'notices' : undefined} onClick={e.id === 'search' ? openSearch : onNotices}>{inside(e)}</button>
      ))}
      <button type="button" aria-expanded={open === 'menu'} onClick={onMenu}><span className="tab-icon"><Menu size={22} />{unread > 0 && !bar.some((e) => e.id === 'notices') && <i role="img" aria-label={tr('Есть новые уведомления')} />}</span><small>{tr('Меню')}</small></button>
    </nav>
  );
}

/** Куда ведёт «Назад», если страницу открыли по ссылке и возвращаться некуда. */
function above(path: string): string {
  if (/^\/requests\//.test(path)) return '/tasks';
  if (/^\/s\//.test(path)) return '/';
  return path.replace(/\/[^/]+\/?$/, '') || '/';
}
export function TopBar({ roots }: { roots: string[] }) {
  const [path, go] = useLocation();
  const [deep, setDeep] = useState(false);
  useEffect(() => setDeep(canGoBack()), [path]);
  const root = roots.includes(path);
  const back = () => (canGoBack() ? history.back() : go(above(path)));
  return (
    <div className="topbar">
      {!root && (deep || path !== '/') ? <button type="button" className="topbar-back" onClick={back}><ChevronLeft size={22} aria-hidden="true" /> {tr('Назад')}</button> : null}
      <BrandMark />
    </div>
  );
}
