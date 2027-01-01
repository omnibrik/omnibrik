// «Настройки»: система, секреты, журнал, API. Разделы меню живут в pages/sections, ИИ-агенты в ./agents.
import { Redirect, Route, Switch } from 'wouter';
import { tr } from '@crm/shared/i18n';
import { can } from '@crm/shared/rights';
import { useIsAdmin, useMe } from '../../app/session';
import { Empty, PageHead } from '../../ui/kit';
import { General } from './General';
import { inCopy } from '../../app/place';
import './settings.css';
import { Agents, settingsTabs } from './tabs';
import { part } from '../../ui/part';

const CompanySettingsPage = part(() => import('../company/Settings'), 'CompanySettingsPage');
const Setup = part(() => import('../me/Setup'), 'Setup');
const Api = part(() => import('./api'), 'default');
const Audit = part(() => import('./Audit'), 'Audit');
const OpenChats = part(() => import('./Chats'), 'OpenChats');
const Channels = part(() => import('./channels'), 'default');
const Choices = part(() => import('./Choices'), 'Choices');
const Config = part(() => import('./config'), 'default');
const Connections = part(() => import('./connections'), 'default');
const Ai = part(() => import('./connections/Ai'), 'Ai');
const Guard = part(() => import('./guard'), 'Guard');
const Look = part(() => import('./Look'), 'Look');
const Mail = part(() => import('./mail'), 'default');
const Modules = part(() => import('./plugins'), 'default');
const Portal = part(() => import('./portal'), 'default');
const Sandbox = part(() => import('./sandbox'), 'default');
const Server = part(() => import('./server'), 'default');
const Secrets = part(() => import('./Secrets'), 'Secrets');
const Signin = part(() => import('./signin'), 'default');
const Updates = part(() => import('./system'), 'default');
const Telegram = part(() => import('./telegram'), 'default');
const WatchSettingsPage = part(() => import('../watch/Settings'), 'WatchSettingsPage');

export default function Page() {
  const { access } = useMe();
  const settings = can(access, 'settings');
  const admin = useIsAdmin();
  const [first] = settingsTabs(access).filter((t) => t.show);
  if (!first) return <Empty title={tr('Настройки закрыты')} text={tr('Их меняет администратор.')} />;
  const page = (title: string, about: string, body: React.ReactNode) => (
    <div className="page">
      <PageHead title={title} about={about} />
      {body}
    </div>
  );
  const system = page(tr('Система'), tr('Название, рабочее время и связанные настройки'), <General />);
  return (
    <Switch>
      <Route path="/settings">{settings ? system : <Redirect to={first.path} replace />}</Route>
      {settings && <Route path="/settings/general">{system}</Route>}
      {settings && <Route path="/settings/look">{page(tr('Оформление'), tr('Тема и цвет, в которых систему видят сотрудники и клиенты'), <Look />)}</Route>}
      {settings && <Route path="/settings/system/*?">{page(tr('Обновления и копии'), tr('Какая версия стоит, что нового в следующей, как обновиться и как вернуться назад'), <Updates />)}</Route>}
      <Route path="/settings/choices">{page(tr('Правила'), tr('Кто что может сам и когда система вмешивается. Обычные ответы подходят большинству, меняйте то, что у вас иначе'), <Choices />)}</Route>
      {settings && <Route path="/settings/signin">{page(tr('Вход'), tr('Чем подтверждать вход, кому это обязательно, откуда и когда можно войти'), <Signin />)}</Route>}
      {settings && <Route path="/settings/profile/*?">{page(tr('Личный кабинет'), tr('Что сотрудник видит о себе, что меняет сам и ведётся ли учёт рабочего времени'), <Setup />)}</Route>}
      {settings && <Route path="/settings/watch">{page(tr('Присмотр'), tr('Когда тревожить, кому об этом писать, что видно о людях и что можно сделать с чужой заявкой'), <WatchSettingsPage />)}</Route>}
      {settings && <Route path="/settings/company">{page(tr('Жизнь компании'), tr('Что коллеги видят друг о друге, общий чат и сколько хранить переписку'), <CompanySettingsPage />)}</Route>}
      {admin && <Route path="/settings/chats/*?">{page(tr('Чаты сотрудников'), tr('Кому, кроме участников, открыта переписка и что в ней можно прочитать'), <OpenChats />)}</Route>}
      {settings && <Route path="/settings/secrets">{page(tr('Секреты'), tr('Ключи и пароли для запросов в другие сервисы'), <Secrets />)}</Route>}
      {settings && <Route path="/settings/config/*?">{page(tr('Перенос и история'), tr('Вся настройка одним файлом: перенести, сравнить, поставить шаблон, вернуть как было'), <Config />)}</Route>}
      {can(access, 'sandbox') && !inCopy && <Route path="/settings/sandbox/*?">{page(tr('Пробная копия'), tr('Копия всей системы, где можно пробовать что угодно: в работе ничего не изменится, наружу ничего не уйдёт'), <Sandbox />)}</Route>}
      {(settings || can(access, 'modules')) && <Route path="/settings/modules/*?">{page(tr('Модули'), tr('Готовые дополнения к системе: что стоит, что им разрешено и что они делали'), <Modules />)}</Route>}
      {can(access, 'audit') && <Route path="/settings/audit">{page(tr('Журнал'), tr('Кто, что и когда сделал. Изменить или удалить запись нельзя'), <Audit />)}</Route>}
      {can(access, 'audit') && <Route path="/settings/guard">{page(tr('Кто что открывал'), tr('Просмотры строк, открытые секреты, пределы и необычная активность. Просмотр этой страницы тоже записывается'), <Guard />)}</Route>}
      {settings && <Route path="/settings/server">{page(tr('Сервер и хранение'), tr('Всё ли в порядке, сколько хранить накопленное и о чём предупреждать'), <Server />)}</Route>}
      {settings && <Route path="/settings/channels">{page(tr('Каналы'), tr('Номера и аккаунты, на которые пишут клиенты, и кто из сотрудников через них отвечает'), <Channels />)}</Route>}
      {settings && <Route path="/settings/mail">{page(tr('Почта'), tr('Ящики для писем клиентам и сотрудникам, рассылки и отписка'), <Mail />)}</Route>}
      {can(access, 'telegram') && <Route path="/settings/telegram">{page(tr('Телеграм'), tr('Боты для сотрудников и клиентов, группы и что в них писать'), <Telegram />)}</Route>}
      {settings && <Route path="/settings/portal/*?">{page(tr('Кабинет клиента и сайт'), tr('Где клиент видит свои заявки и пишет вам. Пока вы это не включите, снаружи не открывается ничего'), <Portal />)}</Route>}
      {settings && <Route path="/settings/connections/*?">{page(tr('Сервисы'), tr('Чужие сервисы, которыми пользуются процессы'), <Connections />)}</Route>}
      {settings && <Route path="/settings/ai">{page(tr('ИИ внутри CRM'), tr('Чей ИИ работает в процессах и сколько на него можно тратить'), <Ai />)}</Route>}
      {(settings || can(access, 'agents')) && <Route path="/settings/api/*?">{page(tr('API и веб-хуки'), tr('Как другим программам работать с системой и узнавать о её событиях'), <Api />)}</Route>}
      {Agents && can(access, 'agents') && <Route path="/settings/agents/*?">{page(tr('ИИ-агенты'), tr('Кто может работать с системой через ИИ'), <Agents />)}</Route>}
      <Route><Empty title={tr('Такой страницы нет')} text={tr('Возможно, ссылка неполная или на неё нет прав.')} /></Route>
    </Switch>
  );
}
