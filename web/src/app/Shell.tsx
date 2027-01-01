import { Bell, CircleHelp, CircleUser, LogOut, MessageSquarePlus, Moon, Palette, Smartphone, Sun, type LucideIcon } from 'lucide-react';
import { DropdownMenu } from 'radix-ui';
import { Suspense, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'wouter';
import type { Me } from '@crm/shared/directory';
import { locale, tr } from '@crm/shared/i18n';
import { PAGES } from '@crm/shared/menu';
import { inboxScope } from '@crm/shared/rights';
import { ShiftItem } from '../pages/me/Shift';
import { ClientAlerts } from '../pages/talk/Alerts';
import { CallPopup } from '../pages/talk/CallPopup';
import { dropAllKept } from '../pages/tasks/kept';
import { afterClose, useBackCloses, wentAhead } from '../ui/back';
import { iconOf } from '../ui/icon-set';
import { Avatar, Dialog, Loading } from '../ui/kit';
import { usePhone } from '../ui/media';
import { part } from '../ui/part';
import { api, refresh, useGet, useSend } from './api';
import { BrandMark, useBrand, useOwnLook } from './brand';
import { canInstall, InstallDialog, InstallHint } from './Install';
import { lookFor } from './look';
import { Nav } from './Nav';
import { OfflineBar } from './Offline';
import { SearchButton } from './Search';
import { inCopy, leaveCopy } from './place';
import { useDirectory, useMe } from './session';
import { TabBar, TopBar } from './TabBar';
import { paintBar, pickLight, setLook, useTheme } from './theme';
import { UpdateItem } from './Update';
import { UpdatedBar } from './Updated';
import './phone.css';

interface Item {
  path: string;
  name: string;
  icon: LucideIcon;
  show: (me: Me) => boolean;
}
/** Встроенные разделы, которые открыла бы роль. Само меню каждому собирает сервер: Me.menu. */
export const MENU: Item[] = PAGES.map((p) => ({ path: p.path, name: p.name, icon: iconOf(p.icon), show: (me) => p.show(me.access) }));

interface Notice { id: string; text: string; link: string | null; createdAt: string; read: boolean }
const noticeTime = (at: string) => new Date(at).toLocaleString(locale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
/** Открыл список, значит прочитал. */
function useNotices(open: boolean, unread: number) {
  const { data } = useGet<Notice[]>(open ? '/notifications' : null);
  useEffect(() => {
    if (open && unread) void api.post('/notifications/read').then(() => refresh('/me'), () => {});
  }, [open, unread]);
  return data;
}
const NoNotices = () => <p className="hint pad">{tr('Здесь появятся новые задачи, решения и напоминания.')}</p>;

/** На телефоне уведомления открываются на весь экран. */
function NoticesPage({ unread, onClose }: { unread: number; onClose: () => void }) {
  const data = useNotices(true, unread);
  const [, go] = useLocation();
  return (
    <Dialog open onOpenChange={(on) => !on && onClose()} title={tr('Уведомления')}>
      {!data && <Loading />}
      {data?.length === 0 && <NoNotices />}
      <ul className="notices">
        {data?.map((n) => (
          <li key={n.id}>
            <button type="button" className="note" data-new={!n.read || undefined} disabled={!n.link} onClick={() => { onClose(); afterClose(() => go(n.link!)); }}><span>{n.text}</span><time>{noticeTime(n.createdAt)}</time></button>
          </li>
        ))}
      </ul>
    </Dialog>
  );
}

function Notifications({ unread }: { unread: number }) {
  const [open, setOpen] = useState(false);
  const data = useNotices(open, unread);
  const [, go] = useLocation();
  return (
    <DropdownMenu.Root open={open} onOpenChange={setOpen}>
      <DropdownMenu.Trigger asChild>
        <button type="button" className="nav-item">
          <Bell size={18} />
          <span>{tr('Уведомления')}</span>
          {unread > 0 && <b className="nav-count">{unread > 99 ? '99+' : unread}</b>}
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="menu notes" side="right" align="end" sideOffset={8} collisionPadding={12}>
          {!data && <Loading />}
          {data?.length === 0 && <NoNotices />}
          {data?.map((n) => (
            <DropdownMenu.Item key={n.id} className="menu-item note" data-new={!n.read || undefined} onSelect={() => n.link && go(n.link)}>
              <span>{n.text}</span>
              <time>{noticeTime(n.createdAt)}</time>
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

const WishDialog = part(() => import('../pages/settings/system/WishDialog'), 'WishDialog');
/** Есть, пока компания не выключила её в «Правилах». */
function WishItem({ onOpen }: { onOpen: () => void }) {
  const { data } = useGet<{ may: boolean }>(inCopy ? null : '/wishes/mine', { staleTime: 5 * 60_000 });
  if (!data?.may) return null;
  return <DropdownMenu.Item className="menu-item" onSelect={onOpen}><MessageSquarePlus size={16} /> {tr('Предложить или сообщить об ошибке')}</DropdownMenu.Item>;
}

/** Своя тема и цвет. Администратор спрятал этот блок кабинета: нет и пункта. */
function LookItem() {
  const [, go] = useLocation();
  if (!useOwnLook()) return null;
  return <DropdownMenu.Item className="menu-item" onSelect={() => go('/me/look')}><Palette size={16} /> {tr('Оформление')}</DropdownMenu.Item>;
}

function Profile() {
  const [wish, setWish] = useState<string | null>(null);
  const [path, go] = useLocation();
  const me = useMe();
  const d = useDirectory();
  const brand = useBrand();
  // Страница открывается заново: в памяти не остаётся ничего от вышедшего человека. Его темы тоже: экран входа сразу в теме компании.
  const leave = useSend(() => api.post('/logout'), { onDone: () => { dropAllKept(); setLook('inside', lookFor('inside', brand)); location.replace('/'); } });
  const roles = me.access.roles.map((r) => d.role(r.roleId)?.name).filter(Boolean).join(', ');
  return (
    <>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          <button type="button" className="nav-item profile">
            <Avatar name={me.name} photo={me.photo} />
            <span>
              {me.name}
              <small>{roles || tr('Роль не назначена')}</small>
            </span>
          </button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content className="menu" side="top" align="start" sideOffset={6}>
            <DropdownMenu.Item className="menu-item" onSelect={() => go('/me')}>
              <CircleUser size={16} /> {tr('Личный кабинет')}
            </DropdownMenu.Item>
            <LookItem />
            <DropdownMenu.Item className="menu-item" onSelect={() => go(path.startsWith('/help') ? '/help' : `/help?from=${encodeURIComponent(path)}`)}>
              <CircleHelp size={16} /> {tr('Справка')}
            </DropdownMenu.Item>
            <WishItem onOpen={() => setWish(location.pathname + location.search)} />
            <DropdownMenu.Item className="menu-item" onSelect={() => (inCopy ? void leaveCopy() : leave.mutate())}>
              <LogOut size={16} /> {inCopy ? tr('Выйти из копии') : tr('Выйти')}
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      {wish !== null && <Suspense fallback={null}><WishDialog page={wish} onClose={() => setWish(null)} /></Suspense>}
    </>
  );
}

/** Куда страница была прокручена. «Назад» из карточки возвращает к той же строке списка, а новая страница открывается сверху. */
function useScroll(path: string) {
  const main = useRef<HTMLElement>(null);
  const places = useRef(new Map<string, number>());
  useLayoutEffect(() => {
    const box = main.current!;
    // Адрес с «#look» ведёт к месту на странице: прежняя прокрутка увела бы от него.
    const top = wentAhead(path) || location.hash === '#look' ? 0 : (places.current.get(path) ?? 0);
    box.scrollTop = top;
    // Список может дорисоваться чуть позже: ждём его недолго и не спорим с человеком, если он уже листает сам.
    let left = top ? 20 : 0;
    const stop = () => { left = 0; };
    const wait = () => {
      if (!left || Math.abs(box.scrollTop - top) < 2) return stop();
      left--;
      box.scrollTop = top;
      timer = window.setTimeout(wait, 60);
    };
    let timer = window.setTimeout(wait, 30);
    const keep = () => { if (!left) places.current.set(path, box.scrollTop); };
    box.addEventListener('touchstart', stop, { passive: true });
    box.addEventListener('wheel', stop, { passive: true });
    box.addEventListener('scroll', keep, { passive: true });
    // Медленный телефон сообщает о прокрутке с опозданием, а нажатие на строку уже уводит со страницы.
    box.addEventListener('click', keep, true);
    return () => {
      clearTimeout(timer);
      box.removeEventListener('touchstart', stop);
      box.removeEventListener('wheel', stop);
      box.removeEventListener('scroll', keep);
      box.removeEventListener('click', keep, true);
    };
  }, [path]);
  return main;
}

/** Каркас страницы. На адресах из compact меню сворачивается до значков, чтобы дать место конструктору. На телефоне меню всегда с подписями. */
export function Shell({ children, compact: tight }: { children: ReactNode; compact: boolean }) {
  const me = useMe();
  const [path] = useLocation();
  const phone = usePhone();
  const compact = tight && !phone;
  const [open, setOpen] = useState<'menu' | 'notices' | null>(null);
  const [installing, setInstalling] = useState(false);
  const { dark } = useTheme();
  const main = useScroll(path);
  const menu = open === 'menu' && phone;
  useEffect(() => setOpen(null), [path]);
  // Верхняя строка появляется вместе с каркасом: полоса браузера берёт цвет у неё.
  useEffect(paintBar, [phone]);
  useBackCloses(menu, () => setOpen(null));
  const pinned = me.menu.length > 1 && me.menu.at(-1)!.path === '/settings' ? me.menu.at(-1) : undefined;
  return (
    <div className="shell" data-compact={compact || undefined} data-open={menu || undefined} data-builder={tight || undefined}>
      <a className="skip" href="#main">{tr('К содержимому')}</a>
      {phone && <TopBar roots={me.bar.flatMap((e) => e.path ?? [])} />}
      {/* На телефоне меню закрывается по любому переходу и запуску, даже если адрес страницы тот же. */}
      <nav className="nav" aria-label={tr('Разделы')} inert={phone && !menu} onClick={(e) => { if ((e.target as Element).closest('a, .nav-list button:not(.nav-fold, [aria-haspopup])')) setOpen(null); }}>
        <Link href="/" className="brand-link" aria-label={tr('На главную')}>
          <BrandMark compact={compact} />
        </Link>
        <SearchButton />
        <div className="nav-list">
          <Nav menu={pinned ? me.menu.slice(0, -1) : me.menu} compact={compact} />
        </div>
        {/* Настройки под рукой, даже когда меню длинное и прокручивается. */}
        {pinned && <Nav menu={[pinned]} compact={compact} />}
        <UpdateItem />
        <ShiftItem />
        {phone ? (
          <button type="button" className="nav-item" onClick={() => setOpen('notices')}>
            <Bell size={18} /><span>{tr('Уведомления')}</span>{me.unread > 0 && <b className="nav-count">{me.unread > 99 ? '99+' : me.unread}</b>}
          </button>
        ) : <Notifications unread={me.unread} />}
        <button type="button" className="nav-item" onClick={() => pickLight(dark ? 'light' : 'dark')}>
          {dark ? <Sun size={18} /> : <Moon size={18} />}
          <span>{dark ? tr('Светлая тема') : tr('Тёмная тема')}</span>
        </button>
        {phone && canInstall() && <button type="button" className="nav-item" onClick={() => { setOpen(null); setInstalling(true); }}><Smartphone size={18} /><span>{tr('Добавить на экран телефона')}</span></button>}
        <Profile />
      </nav>
      <main id="main" className="main" ref={main}>
        <OfflineBar />
        <UpdatedBar />
        <Suspense fallback={<Loading />}>{children}</Suspense>
      </main>
      {phone && (
        <div className="phone-foot">
          <InstallHint onOpen={() => setInstalling(true)} />
          <TabBar bar={me.bar} unread={me.unread} open={menu ? 'menu' : open === 'notices' ? 'notices' : null} onMenu={() => setOpen(open === 'menu' ? null : 'menu')} onNotices={() => setOpen('notices')} />
        </div>
      )}
      {phone && open === 'notices' && <NoticesPage unread={me.unread} onClose={() => setOpen(null)} />}
      {installing && <InstallDialog onClose={() => setInstalling(false)} />}
      <CallPopup />
      {inboxScope(me.access) !== 'none' && <ClientAlerts />}
    </div>
  );
}
