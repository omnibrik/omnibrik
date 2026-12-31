import { QueryClientProvider } from '@tanstack/react-query';
import { Tooltip } from 'radix-ui';
import { Component, Suspense, useEffect, useMemo, useReducer, useRef, type ReactNode } from 'react';
import { Redirect, Route, Router, Switch, useLocation } from 'wouter';
import type { Setup } from '@crm/shared/config/doc';
import type { Directory, Me } from '@crm/shared/directory';
import { tr } from '@crm/shared/i18n';
import { setCurrencies, unpackCurrencies } from '@crm/shared/money';
import { setZone } from '@crm/shared/zone';
import { Empty, Loading } from '../ui/kit';
import { ToastZone } from '../ui/toast';
import { useIdle } from '../pages/settings/signin/idle';
import { TimeNotice } from '../pages/me/Shift';
import { useTracker } from '../pages/me/track';
import { usePassKept } from '../pages/tasks/kept';
import { SigninReminder } from '../pages/settings/signin/Reminder';
import { useCodes, useProof } from '../pages/settings/signin/ask';
import { first, part } from '../ui/part';
import { forget, unsaved } from '../ui/unsaved';
import { api, listen, queryClient, useGet } from './api';
import { useBrand, useBrandOnPage, useLookOnPage } from './brand';
import { followCompanyLang, followHabits, followLang, takePicked } from './lang';
import { LeaveDialog, useGuardedLocation } from './leave';
import { OfflinePage, reloadOnce } from './Offline';
import { inCopy } from './place';
import { useIsAdmin, useMe } from './session';
import { Shell } from './Shell';
// Строки списков, карточка и вкладки из «Людей» нужны почти всем разделам: по прямой ссылке раздел «Люди» не загружен.
import '../pages/people/people.css';

// Каждый раздел живёт в своей папке и сам разбирает адреса внутри себя.
const Login = first(() => import('./Login'), 'Login');
const LoginOver = first(() => import('./Login'), 'LoginOver');
const PasswordForm = first(() => import('./Login'), 'PasswordForm');
const OutsideGate = part(() => import('../pages/settings/signin/Gates'), 'OutsideGate');
const SecondGate = part(() => import('../pages/settings/signin/Gates'), 'SecondGate');
const SetupGate = part(() => import('../pages/settings/signin/Gates'), 'SetupGate');
const SigninWindows = part(() => import('../pages/settings/signin/Gates'), 'SigninWindows');
const CopyStrip = part(() => import('../pages/settings/sandbox/Strip'), 'CopyStrip');
const Home = first(() => import('../pages/home'), 'default');
const Tasks = part(() => import('../pages/tasks'), 'default');
const Request = part(() => import('../pages/tasks/Request'), 'default');
const External = part(() => import('../pages/tasks/External'), 'default');
const Bases = part(() => import('../pages/bases'), 'default');
const Inbox = part(() => import('../pages/talk'), 'default');
const Processes = part(() => import('../pages/processes'), 'default');
const Watch = part(() => import('../pages/watch'), 'default');
const Calculators = part(() => import('../pages/calculators'), 'default');
const Papers = part(() => import('../pages/papers'), 'default');
const Agree = part(() => import('../pages/papers/Agree'), 'default');
const Portal = part(() => import('../pages/portal'), 'default');
const Embed = part(() => import('../pages/portal/Embed'), 'default');
const People = part(() => import('../pages/people'), 'default');
const Finance = part(() => import('../pages/finance'), 'default');
const Motivation = part(() => import('../pages/motivation'), 'default');
const Reports = part(() => import('../pages/reports'), 'default');
const Section = part(() => import('../pages/sections'), 'default');
const SectionsManage = part(() => import('../pages/sections/Manage'), 'default');
const MenuEditor = part(() => import('../pages/sections/MenuEditor'), 'default');
const Requests = part(() => import('../pages/sections/Requests'), 'default');
const SettingsFrame = part(() => import('../pages/settings/Frame'), 'default');
const SettingsPage = part(() => import('../pages/settings'), 'default');
const Cabinet = part(() => import('../pages/me'), 'default');
const Company = part(() => import('../pages/company'), 'default');
const Shifts = part(() => import('../pages/shifts'), 'default');
const Knowledge = part(() => import('../pages/knowledge'), 'default');
const Help = part(() => import('../pages/help'), 'default');
const GuardLimit = part(() => import('../pages/settings/guard/Limit'), 'default');
const Welcome = part(() => import('../pages/welcome'), 'default');
const Authorize = part(() => import('../pages/authorize'), 'default');
const Unsubscribe = part(() => import('../pages/settings/mail/Unsubscribe'), 'default');

/** Раздел не загрузился: нет связи, или сервер обновили и прежних файлов на нём больше нет. */
const notLoaded = (e: unknown): boolean => /dynamically imported module|module script failed|Failed to fetch|error loading|Load failed/i.test(String((e as Error)?.message));
/** Ошибка на одной странице не должна ронять меню и остальные разделы. */
class Guard extends Component<{ children: ReactNode; path: string }, { failed: 'broken' | 'missing' | null }> {
  state = { failed: null };
  static getDerivedStateFromError = (e: unknown) => ({ failed: notLoaded(e) ? 'missing' : 'broken' });
  componentDidCatch(e: Error) {
    // Вкладка на телефоне живёт неделями. После обновления сервера она открывается заново сама.
    if (notLoaded(e) && navigator.onLine) reloadOnce();
  }
  componentDidUpdate(prev: { path: string }) {
    if (prev.path !== this.props.path && this.state.failed) this.setState({ failed: null });
  }
  render() {
    if (!this.state.failed) return this.props.children;
    if (this.state.failed === 'missing') return <OfflinePage whole />;
    return (
      <Empty title={tr('Страница сломалась')} text={tr('Обновите её. Если не поможет, сообщите администратору.')}>
        <button type="button" className="btn" onClick={() => location.reload()}>{tr('Обновить')}</button>
      </Empty>
    );
  }
}

/** Новую систему сначала настраивает администратор. Закрытый мастер сам больше не появляется. */
function FirstRun({ children }: { children: ReactNode }) {
  const admin = useIsAdmin();
  const { data, isLoading } = useGet<Setup>(admin ? '/config/setup' : null);
  if (isLoading) return <Loading />;
  return data?.fresh ? <Redirect to="/welcome" replace /> : children;
}

/** Отметки активной работы. Ничего не рисует. */
function Tracker() {
  useTracker();
  usePassKept(useMe().id);
  return null;
}

const checkMe = () => void queryClient.invalidateQueries({ queryKey: ['/me'] });

function Inside() {
  const [path] = useLocation();
  const me = useGet<Me>('/me');
  const ready = !!me.data && !me.data.mustChangePassword;
  const directory = useGet<Directory>(ready ? '/directory' : null);
  useEffect(() => (ready ? listen() : undefined), [ready]);
  const lang = me.data?.lang;
  useEffect(() => {
    const picked = lang ? takePicked() : null;
    if (!picked || picked === lang) return followLang(lang);
    // Выбранное на странице входа запоминаем за человеком. Компания могла это запретить: тогда остаётся её язык.
    api.put('/me/lang', { lang: picked }).then(() => queryClient.invalidateQueries({ queryKey: ['/me'] }), () => followLang(lang));
  }, [lang]);
  // До первой отрисовки: от списка валют зависит точность каждой суммы.
  useMemo(() => {
    if (!directory.data) return;
    setCurrencies(unpackCurrencies(directory.data), directory.data.currency);
    setZone(directory.data.timezone);
  }, [directory.data]);

  useIdle(me.data?.idleMinutes, checkMe);

  // В этой вкладке работал один человек, а вошёл другой: чужие данные и правки со страницы убираем.
  const id = me.data?.id;
  const was = useRef(id);
  useEffect(() => {
    if (was.current && id && was.current !== id) {
      forget();
      location.reload();
    }
    was.current = id ?? was.current;
  }, [id]);

  const out = me.error?.status === 401;
  const held = useRef(false);
  held.current = out && !!me.data && (held.current || unsaved());
  if (out && !held.current) return <Login />;
  if (me.error?.code === 'second_step') return <SecondGate />;
  if (me.error?.code === 'second_setup') return <SetupGate />;
  if (me.error?.code === 'outside') return <OutsideGate text={me.error.message} />;
  if (me.data?.mustChangePassword) {
    return (
      <main className="gate">
        <PasswordForm first />
      </main>
    );
  }
  // Сбой фонового обновления не стирает экран: на нём может быть несохранённая правка.
  if ((me.error && !me.data) || (directory.error && !directory.data)) return <OfflinePage />;
  if (!me.data || !directory.data) return <Loading />;
  // Сюда человека присылает программа с ИИ. Меню здесь лишнее: нужно только решить, разрешать или нет.
  if (path === '/authorize') return <Guard path={path}><Suspense fallback={<Loading />}><Authorize /></Suspense></Guard>;
  return (
    <>
    {held.current && <Suspense><LoginOver who={me.data.id} /></Suspense>}
    <Shell compact={/^\/processes\/[^/]+$/.test(path)}>
      <Tracker />
      <TimeNotice />
      <SigninReminder since={me.data.secondSince} />
      <Guard path={path}>
        <Switch>
          <Route path="/"><FirstRun><Home /></FirstRun></Route>
          <Route path="/welcome" component={Welcome} />
          <Route path="/tasks/*?" component={Tasks} />
          <Route path="/requests" component={Requests} />
          <Route path="/requests/:id" component={Request} />
          <Route path="/inbox/*?" component={Inbox} />
          <Route path="/bases/*?" component={Bases} />
          <Route path="/processes/*?" component={Processes} />
          <Route path="/watch/*?" component={Watch} />
          <Route path="/calculators/*?" component={Calculators} />
          <Route path="/papers/*?" component={Papers} />
          <Route path="/people/*?" component={People} />
          <Route path="/finance/*?" component={Finance} />
          <Route path="/motivation/*?" component={Motivation} />
          <Route path="/reports/*?" component={Reports} />
          <Route path="/s/:id" component={Section} />
          <Route path="/company/*?" component={Company} />
          <Route path="/shifts/*?" component={Shifts} />
          <Route path="/knowledge/*?" component={Knowledge} />
          <Route path="/help/*?" component={Help} />
          <Route path="/me/*?" component={Cabinet} />
          <Route path="/guard/:id" component={GuardLimit} />
          <Route path="/settings/*?">
            <SettingsFrame>
              <Switch>
                <Route path="/settings/sections/*?" component={SectionsManage} />
                <Route path="/settings/menu" component={MenuEditor} />
                <Route path="/settings/*?" component={SettingsPage} />
              </Switch>
            </SettingsFrame>
          </Route>
          <Route>
            <Empty title={tr('Такой страницы нет')} text={tr('Возможно, её удалили или ссылка неполная.')} />
          </Route>
        </Switch>
      </Guard>
    </Shell>
    </>
  );
}

function Branded({ redraw }: { redraw: () => void }) {
  useLookOnPage();
  useBrandOnPage();
  const { lang, habits } = useBrand();
  useEffect(() => followCompanyLang(lang), [lang]);
  useEffect(() => { if (followHabits(habits)) redraw(); }, [habits, redraw]);
  return null;
}

/** Окна «Подтвердите, что это вы» и «Запасные коды» нужны редко. */
function Windows() {
  const asked = useProof((s) => !!s.done);
  const codes = useCodes((s) => !!s.codes);
  return asked || codes ? <Suspense><SigninWindows /></Suspense> : null;
}

export function App() {
  const [path] = useLocation();
  const [drawn, redraw] = useReducer((n: number) => n + 1, 0);
  return (
    <QueryClientProvider client={queryClient}>
      <Branded redraw={redraw} />
      <Tooltip.Provider key={drawn} delayDuration={350}>
        {inCopy && <Suspense><CopyStrip /></Suspense>}
        {/^\/(x|start)\//.test(path) ? (
          <Suspense fallback={<Loading />}>
            <External />
          </Suspense>
        ) : path.startsWith('/agree/') ? (
          <Suspense fallback={<Loading />}>
            <Agree />
          </Suspense>
        ) : /^\/portal(\/|$)/.test(path) ? (
          <Suspense fallback={<Loading />}>
            <Portal />
          </Suspense>
        ) : path.startsWith('/embed/') ? (
          <Suspense fallback={<Loading />}>
            <Embed />
          </Suspense>
        ) : path.startsWith('/unsubscribe/') ? (
          <Suspense fallback={<Loading />}>
            <Unsubscribe />
          </Suspense>
        ) : (
          // Из правки, которую не сохранили, ни меню, ни «Назад» молча не уводят.
          <Router hook={useGuardedLocation}><Suspense fallback={<Loading />}><Inside /></Suspense><LeaveDialog /></Router>
        )}
        <Windows />
        <ToastZone />
      </Tooltip.Provider>
    </QueryClientProvider>
  );
}
