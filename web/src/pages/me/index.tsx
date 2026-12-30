// Личный кабинет. Вкладки, их порядок и поля решает администратор, сервер отдаёт только разрешённое.
import { Redirect, Route, Switch, useLocation } from 'wouter';
import type { BlockId, Cabinet } from '@crm/shared/cabinet';
import { BLOCKS } from '@crm/shared/cabinet';
import { tr } from '@crm/shared/i18n';
import { useGet } from '../../app/api';
import { useDirectory, useMe } from '../../app/session';
import { Empty, Loading, Pill } from '../../ui/kit';
import { SubNav } from '../people/SubNav';
import '../settings/signin/signin.css';
import { useSeesTeam } from './data';
import './me.css';
import { Learning, Notices, Security, Vacation } from './Personal';
import { Photo, Profile } from './Profile';
import { Work } from './Work';
import { part } from '../../ui/part';

const Team = part(() => import('./Team'), 'Team');

const TABS: BlockId[] = ['profile', 'work', 'away', 'notices', 'security', 'learning'];
/** Рост и начисления живут внутри «Моей работы»: вкладка нужна, даже если часы скрыты. */
const INSIDE: BlockId[] = ['work', 'growth', 'pay'];

export default function Page() {
  const me = useMe();
  const d = useDirectory();
  const sees = useSeesTeam();
  const [path] = useLocation();
  const { data: c, error } = useGet<Cabinet>('/cabinet');
  if (error && !c) return <Empty title={tr('Кабинет не загрузился')} text={error.message} />;
  if (!c) return <Loading />;
  const shown = (id: BlockId) => c.blocks.some((b) => b.id === id);
  const order = [...new Set(c.blocks.map((b): BlockId => (INSIDE.includes(b.id) ? 'work' : b.id)))].filter((id) => TABS.includes(id));
  const tabs = [...order.map((id) => ({ path: `/me/${id}`, name: tr(BLOCKS[id].name), show: true })), { path: '/me/team', name: tr('Команда'), show: sees }];
  const page = { profile: <Profile c={c} lang={shown('lang')} look={shown('look')} />, work: <Work shown={shown} />, away: <Vacation mode={c.blocks.find((b) => b.id === 'away')?.mode ?? 'view'} />, notices: <Notices c={c} />, security: <Security />, learning: <Learning /> };
  const photo = c.fields.find((f) => f.field.id === '@photo')?.mode;
  // На странице подчинённого своя шапка: два имени подряд путают, чьи это часы.
  const other = /^\/me\/team\/(?!stats$|away$)/.test(path);
  return (
    <div className="page me">
      {!other && <header className="me-head">
        <Photo mode={photo} />
        <div>
          <h1>{me.name}</h1>
          <p className="me-roles">{me.access.roles.map((r) => d.role(r.roleId)).filter((r) => !!r).map((r) => <Pill key={r.id} color={r.color}>{r.name}</Pill>)}<span className="hint">{d.team(me.teamId)?.name}</span></p>
        </div>
      </header>}
      <SubNav label={tr('Личный кабинет')} tabs={tabs} />
      <Switch>
        <Route path="/me"><Redirect to={`/me/${order[0]}`} replace /></Route>
        {/* «Оформление» живёт в «Профиле»: туда и ведём, а раздел сам выедет под взгляд. */}
        {shown('look') && <Route path="/me/look"><Redirect to="/me/profile#look" replace /></Route>}
        {order.map((id) => <Route key={id} path={`/me/${id}`}>{page[id as keyof typeof page]}</Route>)}
        {sees && <Route path="/me/team/*?"><Team /></Route>}
        <Route><Empty title={tr('Такой страницы нет')} text={tr('Возможно, ссылка неполная или этот блок кабинета закрыл администратор.')} /></Route>
      </Switch>
    </div>
  );
}
