// Пункты бокового меню. Порядок, группы и права приходят готовыми в GET /me. Этот же список показывает просмотр глазами роли.
import { ChevronDown, ExternalLink, Play, Plus } from 'lucide-react';
import { DropdownMenu } from 'radix-ui';
import { Suspense, useEffect, useState } from 'react';
import { Link, useLocation, useSearch } from 'wouter';
import { tr } from '@crm/shared/i18n';
import type { MenuEntry } from '@crm/shared/menu';
import { useCompanyUnread } from '../pages/company/data';
import { useInboxUnread } from '../pages/talk/unread';
import { Icon } from '../ui/kit';
import { part } from '../ui/part';
import { visitProcess } from './visit';
import './nav.css';

const StartDialog = part(() => import('../pages/tasks/StartDialog'), 'StartDialog');
const NewProcess = part(() => import('../pages/processes/List'), 'NewProcess');
const KEY = 'crm-menu-groups';
/** Что человек сам свернул и раскрыл. Остальное как решил администратор. */
const saved = (): Record<string, boolean> => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, boolean>;
  } catch {
    return {};
  }
};
const Fresh = () => <i className="nav-new" role="img" aria-label={tr('Новый процесс')} title={tr('Новый процесс, вы его ещё не открывали')} />;

export function Nav({ menu, compact, still }: { menu: MenuEntry[]; compact?: boolean; /** Только показать: ничего не открывается и не запоминается. */ still?: boolean }) {
  const [path] = useLocation();
  const search = useSearch();
  const [starting, setStarting] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [folded, setFolded] = useState<Record<string, boolean>>(() => (still ? {} : saved()));
  const flat = menu.flatMap((e) => e.items ?? [e]);
  const counts: Record<string, number> = { '/company': useCompanyUnread(!still && flat.some((e) => e.path === '/company')), '/inbox': useInboxUnread(!still && flat.some((e) => e.path === '/inbox')) };
  const at = (p: string) => (p === '/' ? path === '/' : path === p || path.startsWith(`${p}/`) || (!!search && `${path}?${search}` === p));
  // Подсвечивается самый точный пункт: «Заказы», а не «Базы» над ним.
  const best = flat.filter((e) => e.path && at(e.path)).sort((a, b) => b.path!.length - a.path!.length)[0];
  // В длинном меню открытый раздел не остаётся за краем.
  useEffect(() => { if (!still) document.querySelector('.nav-list [aria-current]')?.scrollIntoView({ block: 'nearest' }); }, [best?.path, still]);
  const fold = (e: MenuEntry, closed: boolean) => {
    const next = { ...folded, [e.id]: closed };
    setFolded(next);
    if (!still) localStorage.setItem(KEY, JSON.stringify(next));
  };
  const start = (e: MenuEntry) => {
    if (still) return;
    if (e.fresh) visitProcess(e.start!);
    setStarting(e.start!);
  };
  const one = (e: MenuEntry) => {
    const unread = (e.path && counts[e.path]) || 0;
    const inside = <><Icon name={e.icon} size={18} /><span>{e.name}</span>{e.fresh && <Fresh />}{unread > 0 && <b className="nav-count">{unread > 99 ? '99+' : unread}</b>}</>;
    // Названия процессов длинные и в строке обрезаются.
    const title = compact || e.path?.includes('?') ? e.name : undefined;
    if (e.external) return <a key={e.id} className="nav-item" href={e.external} target="_blank" rel="noopener noreferrer" title={title}>{inside}<ExternalLink size={13} className="nav-out" aria-hidden="true" /></a>;
    if (!e.path) return <button key={e.id} type="button" className="nav-item" title={title} onClick={() => start(e)}>{inside}</button>;
    const link = <Link key={e.id} href={e.path} className="nav-item" aria-current={!still && e === best ? 'page' : undefined} title={title}>{inside}</Link>;
    if (!e.start || compact) return link;
    return <div key={e.id} className="nav-pair">{link}<button type="button" className="nav-start" aria-label={tr('Запустить: {name}', { name: e.name })} title={tr('Запустить')} onClick={() => start(e)}><Play size={14} /></button></div>;
  };
  /** В узком меню вся группа это один значок, а список открывается рядом. */
  const folder = (e: MenuEntry) => (
    <DropdownMenu.Root key={e.id}>
      <DropdownMenu.Trigger asChild><button type="button" className="nav-item" aria-label={e.name} title={e.name}><Icon name={e.icon} size={18} />{e.items!.some((x) => x.fresh) && <Fresh />}</button></DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="menu nav-folder" side="right" align="start" sideOffset={8} collisionPadding={12}>
          <DropdownMenu.Label className="menu-title">{e.name}</DropdownMenu.Label>
          {e.items!.map((x) => <DropdownMenu.Item key={x.id} asChild><Link href={x.path!} className="menu-item"><Icon name={x.icon} size={16} /><span>{x.name}</span>{x.fresh && <Fresh />}</Link></DropdownMenu.Item>)}
          {e.mine?.add && <DropdownMenu.Item className="menu-item" onSelect={() => setCreating(true)}><Plus size={16} /> {tr('Новый процесс')}</DropdownMenu.Item>}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
  return (
    <>
      {menu.map((e) => {
        if (!e.items) return one(e);
        if (compact && e.mine) return folder(e);
        const closed = !compact && (folded[e.id] ?? e.closed ?? false);
        return (
          <div key={e.id} className="nav-group" role="group" aria-label={e.name}>
            {!compact && (
              <div className="nav-head">
                <button type="button" className="nav-fold" aria-expanded={!closed} onClick={() => fold(e, !closed)}><span>{e.name}</span>{closed && e.items.some((x) => x.fresh && x !== best) && <Fresh />}<ChevronDown size={14} aria-hidden="true" /></button>
                {e.mine?.add && <button type="button" className="nav-add" aria-label={tr('Новый процесс')} title={tr('Новый процесс')} onClick={() => !still && setCreating(true)}><Plus size={16} /></button>}
              </div>
            )}
            {!closed ? e.items.map(one) : e.items.filter((x) => x === best).map(one)}
          </div>
        );
      })}
      {starting && <Suspense><StartDialog processId={starting} open onOpenChange={() => setStarting(null)} /></Suspense>}
      {creating && <Suspense><NewProcess onClose={() => setCreating(false)} /></Suspense>}
    </>
  );
}
