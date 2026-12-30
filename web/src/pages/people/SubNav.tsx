import { useLayoutEffect, useRef } from 'react';
import { Link, useLocation } from 'wouter';
import './people.css';

export interface Tab {
  path: string;
  name: string;
  show: boolean;
}
/** Вкладки внутри раздела. Одна вкладка вкладкой не считается. */
export function SubNav({ label, tabs }: { label: string; tabs: Tab[] }) {
  const [path] = useLocation();
  const shown = tabs.filter((t) => t.show);
  const nav = useRef<HTMLElement>(null);
  // На узком экране вкладки не помещаются: открытая не должна остаться за краем.
  useLayoutEffect(() => {
    const [el, tab] = [nav.current, nav.current?.querySelector<HTMLElement>('[aria-current]')];
    if (el && tab) el.scrollLeft = tab.offsetLeft - el.offsetLeft - (el.clientWidth - tab.offsetWidth) / 2;
  }, [path, shown.length]);
  if (shown.length < 2) return null;
  const best = shown.filter((t) => path === t.path || path.startsWith(`${t.path}/`)).sort((a, b) => b.path.length - a.path.length)[0];
  return (
    <nav ref={nav} className="subnav" aria-label={label}>
      {shown.map((t) => (
        <Link key={t.path} href={t.path} aria-current={t === best ? 'page' : undefined}>{t.name}</Link>
      ))}
    </nav>
  );
}
