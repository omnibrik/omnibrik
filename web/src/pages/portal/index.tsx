// Кабинет клиента. Свой вход и свой каркас: ни профиля сотрудника, ни справочников здесь нет, поэтому useMe и useDirectory вызывать нельзя.
import './portal.css';
import { ChevronDown, Eye, FileText, LayoutList, LogOut, MessageCircle, UserRound } from 'lucide-react';
import { DropdownMenu } from 'radix-ui';
import { useEffect, useMemo, type ReactNode } from 'react';
import { Link, Redirect, Route, Switch, useLocation } from 'wouter';
import { tr } from '@crm/shared/i18n';
import { setCurrencies } from '@crm/shared/money';
import type { PortalLook, PortalMe } from '@crm/shared/portal';
import { api, queryClient, useGet, useSend } from '../../app/api';
import { BrandMark, useBrand } from '../../app/brand';
import { Loading } from '../../ui/kit';
import { Message, useSystemTheme } from '../tasks/External';
import { DocumentsPage } from './Documents';
import { Home, NewRequest } from './Home';
import { Profile } from './Profile';
import { RequestPage } from './Request';
import { SignIn } from './SignIn';
import { Chat } from './Talk';

export default function Portal() {
  useSystemTheme();
  const look = useGet<PortalLook>('/portal/look', { staleTime: 60_000 });
  const me = useGet<PortalMe>(look.data ? '/portal/me' : null, { refetchInterval: 30_000 });
  const title = look.data?.title;
  useEffect(() => { if (title) document.title = title; }, [title]);
  // До первой отрисовки: от списка валют зависит точность каждой суммы.
  useMemo(() => look.data && setCurrencies(look.data.currencies, look.data.currency), [look.data]);
  if (look.error && !look.data) {
    return look.error.status === 404 ? <Out title={tr('Кабинет закрыт')} text={tr('Сейчас он не работает. Напишите или позвоните нам.')} />
      : <Out title={tr('Страница не открылась')} text={look.error.message}><button type="button" className="btn" onClick={() => void look.refetch()}>{tr('Повторить')}</button></Out>;
  }
  if (!look.data) return <Loading />;
  if (me.error?.status === 401) return <SignIn look={look.data} />;
  if (me.error && !me.data) return <Out title={tr('Страница не открылась')} text={me.error.message}><button type="button" className="btn" onClick={() => void me.refetch()}>{tr('Повторить')}</button></Out>;
  if (!me.data) return <Loading />;
  return <Frame me={me.data} />;
}
const Out = ({ title, text, children }: { title: string; text: string; children?: ReactNode }) => <main className="gate"><Message title={title} text={text}>{children}</Message></main>;

function Frame({ me }: { me: PortalMe }) {
  const [path] = useLocation();
  const brand = useBrand();
  // Данные прежнего человека следующему на этом компьютере не показываем даже на миг.
  const leave = useSend(() => api.post('/portal/logout'), { onDone: () => (me.preview ? location.assign('/settings/portal/clients') : void queryClient.resetQueries()) });
  const pages = [
    { path: '/portal', name: tr('Заявки'), icon: LayoutList, show: true },
    { path: '/portal/documents', name: tr('Документы'), icon: FileText, show: me.documents },
    { path: '/portal/messages', name: tr('Переписка'), icon: MessageCircle, show: me.talk, count: me.unread },
    { path: '/portal/profile', name: tr('Мои данные'), icon: UserRound, show: me.profile },
  ].filter((p) => p.show);
  const open = pages.findLast((p) => path === p.path || path.startsWith(`${p.path}/`));
  return (
    <div className="portal" data-tabs={pages.length > 1 || undefined}>
      {me.preview && (
        <aside className="portal-preview">
          <Eye size={18} aria-hidden="true" />
          <p>{tr('Так кабинет видит «{name}». Менять здесь ничего нельзя.', { name: me.name })}</p>
          <button type="button" className="btn small" disabled={leave.isPending} onClick={() => leave.mutate()}>{tr('Закончить просмотр')}</button>
        </aside>
      )}
      <header className="portal-head">
        <div>
          <Link href="/portal" className="portal-home" aria-label={tr('{name}, на главную', { name: brand.name })}><BrandMark /></Link>
          {pages.length > 1 && (
            <nav className="portal-nav" aria-label={tr('Разделы кабинета')}>
              {pages.map(({ path: to, name, icon: I, count }) => (
                <Link key={to} href={to} aria-current={open?.path === to ? 'page' : undefined}>
                  <I size={18} aria-hidden="true" /> <span>{name}</span>
                  {!!count && <b className="nav-count" aria-label={tr('Новых: {n}', { n: count })}>{count}</b>}
                </Link>
              ))}
            </nav>
          )}
          <DropdownMenu.Root>
            <DropdownMenu.Trigger className="portal-who"><span>{me.name}</span> <ChevronDown size={15} /></DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content className="menu portal-menu" align="end" sideOffset={4} collisionPadding={8}>
                <DropdownMenu.Item className="menu-item" onSelect={() => leave.mutate()}><LogOut size={16} /> {me.preview ? tr('Закончить просмотр') : tr('Выйти')}</DropdownMenu.Item>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        </div>
      </header>
      <main className="portal-main">
        <Switch>
          <Route path="/portal"><Home me={me} /></Route>
          <Route path="/portal/new/:id">{({ id }) => <NewRequest key={id} id={id} />}</Route>
          <Route path="/portal/requests/:id">{({ id }) => <RequestPage key={id} id={id} me={me} />}</Route>
          {me.documents && <Route path="/portal/documents"><DocumentsPage /></Route>}
          {me.talk && <Route path="/portal/messages"><section className="portal-talk-page"><h1>{tr('Переписка')}</h1><Chat write={!me.preview} files={me.files} /></section></Route>}
          {me.profile && <Route path="/portal/profile"><Profile preview={me.preview} /></Route>}
          <Route><Redirect to="/portal" replace /></Route>
        </Switch>
      </main>
    </div>
  );
}
