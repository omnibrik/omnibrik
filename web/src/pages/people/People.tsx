import { ExternalLink, Plus } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link, useLocation, useSearch } from 'wouter';
import { locale, tr } from '@crm/shared/i18n';
import { count } from '@crm/shared/plural';
import { isAdmin } from '@crm/shared/rights';
import { api, useGet, useSend } from '../../app/api';
import { useCan, useDirectory, useMe } from '../../app/session';
import { Avatar, ConfirmButton, Dialog, Empty, Loading, PageHead, Picker, Pill, Select } from '../../ui/kit';
import { useChoices } from '../settings/Choices';
import { AwayForm, awayText } from './Away';
import { CARD_BLOCKS } from './blocks';
import { useLead } from './Lead';
import { isAway, PEOPLE, PEOPLE_WORD, useTabs, useUsers, type UserRow, type UsersReply } from './data';
import { PasswordDialog, type Fresh } from './Password';
import { SubNav } from './SubNav';

type StatusFilter = 'work' | 'active' | 'blocked' | 'dismissed' | 'all';
const STATUS: { value: StatusFilter; label: string }[] = [
  { value: 'work', label: tr('Все, кроме уволенных') }, { value: 'active', label: tr('Работают') }, { value: 'blocked', label: tr('Вход закрыт') }, { value: 'dismissed', label: tr('Уволены') }, { value: 'all', label: tr('Все') },
];
const fits = (u: UserRow, s: StatusFilter) => s === 'all' || (s === 'work' ? u.status !== 'dismissed' : u.status === s);

function State({ user }: { user: UserRow }) {
  if (user.status === 'dismissed') return <Pill>{tr('Уволен')}</Pill>;
  if (user.status === 'blocked') return <Pill color="red">{tr('Вход закрыт')}</Pill>;
  if (isAway(user)) return <Pill color="blue">{awayText(user)}</Pill>;
  if (user.newcomer) return <Pill color="gold">{user.seenAt ? tr('Не сменил пароль') : tr('Ещё не входил')}</Pill>;
  return <Pill color="green">{tr('Работает')}</Pill>;
}

function RolePills({ ids }: { ids: string[] }) {
  const d = useDirectory();
  return <span className="pills">{ids.map((id) => <Pill key={id} color={d.role(id)?.color}>{d.role(id)?.name ?? '…'}</Pill>)}</span>;
}

function RolePicker({ value, onChange, may }: { value: string[]; onChange: (v: string[]) => void; may: UsersReply['roles'] }) {
  const d = useDirectory();
  const [first] = useState(value);
  const closed = d.roles.filter((r) => may[r.id] && !first.includes(r.id));
  return (
    <>
      <Picker multiple label={tr('Роли')} placeholder={tr('Выберите роли')} value={value} onChange={onChange}
        options={d.roles.filter((r) => !closed.includes(r)).map((r) => ({ value: r.id, label: r.name, color: r.color }))} />
      {closed.length > 0 && <small className="hint">{tr('Шире ваших прав, их выдаёт администратор: {list}.', { list: closed.map((r) => r.name).join(', ') })}</small>}
    </>
  );
}
function TeamPicker({ value, onChange }: { value: string | null; onChange: (v: string | null) => void }) {
  const d = useDirectory();
  return <Picker label={tr('Команда')} placeholder={tr('Без команды')} value={value ? [value] : []} onChange={([v]) => onChange(v ?? null)} options={d.teams.map((t) => ({ value: t.id, label: t.name }))} />;
}

function CreateDialog({ may, team, onClose, onMade }: { may: UsersReply['roles']; team: string | null; onClose: () => void; onMade: (fresh: Fresh) => void }) {
  const [f, setF] = useState({ name: '', login: '', roleIds: [] as string[], teamId: team });
  const set = (patch: Partial<typeof f>) => setF({ ...f, ...patch });
  const lead = useLead(f);
  const create = useSend(() => api.post<{ login: string; password: string }>('/users', { ...f, lead: lead.on }), { refresh: PEOPLE, onDone: (r) => { onClose(); onMade({ name: f.name, ...r }); } });
  const error = (k: string) => create.error?.fields[k] && <small className="form-error" role="alert">{create.error.fields[k]}</small>;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!create.isPending) create.mutate();
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={tr('Новый сотрудник')}>
      <form onSubmit={submit}>
        <label className="input-field"><span>{tr('Имя')}</span><input className="input" autoFocus value={f.name} onChange={(e) => set({ name: e.target.value })} placeholder={tr('Петров Иван')} />{error('name')}</label>
        <div className="input-field"><span>{tr('Роли')}</span><RolePicker value={f.roleIds} onChange={(roleIds) => set({ roleIds })} may={may} />{error('roleIds')}</div>
        <div className="input-field"><span>{tr('Команда')}</span><TeamPicker value={f.teamId} onChange={(teamId) => set({ teamId })} />{error('teamId')}</div>
        {lead.field}
        <label className="input-field">
          <span>{tr('Логин')}</span>
          <input className="input" autoCapitalize="none" spellCheck={false} value={f.login} onChange={(e) => set({ login: e.target.value })} placeholder={tr('Составим из имени')} />
          {error('login')}
        </label>
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={onClose}>{tr('Отмена')}</button>
          <button className="btn primary" disabled={!f.name.trim() || !f.roleIds.length || create.isPending}>{tr('Создать сотрудника')}</button>
        </div>
      </form>
    </Dialog>
  );
}

/** Блокировка и увольнение: сначала видно, что останется после человека. */
function LeaveDialog({ user, kind, onClose }: { user: UserRow; kind: 'block' | 'dismiss'; onClose: () => void }) {
  const d = useDirectory();
  const work = useGet<{ tasks: number; rows: number; leads: string[]; dialogs: number; shifts: number; owns: string[]; ahead: { baseId: string; name: string; n: number }[] }>(`/users/${user.id}/work`, { staleTime: 0 });
  const go = useSend(() => api.post(`/users/${user.id}/${kind}`), { refresh: PEOPLE, done: kind === 'block' ? tr('Вход закрыт') : tr('Сотрудник уволен'), onDone: onClose });
  const heir = d.user(user.substituteId);
  const w = work.data;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={kind === 'block' ? tr('Закрыть вход: {name}', { name: user.name }) : tr('Уволить: {name}', { name: user.name })}>
      {!w ? <Loading /> : (
        <ul className="facts">
          <li>{tr('Все открытые входы закроются сразу.')}</li>
          <li>{w.tasks ? heir?.active ? tr('Открытые задачи ({n}) перейдут заместителю: {name}.', { n: w.tasks, name: heir.name }) : tr('Открытые задачи ({n}) получат свободные сотрудники с той же ролью, а если таких нет, руководитель команды или администратор.', { n: w.tasks }) : tr('Открытых задач нет.')}</li>
          {w.rows > 0 && <li>{tr('Выданные строки ({rows}) перейдут вместе с задачами, остальные вернутся в базу.', { rows: w.rows })}</li>}
          {w.dialogs > 0 && <li>{heir?.active ? tr('Диалоги с клиентами ({n}) перейдут заместителю, если ему открыты «Входящие», иначе станут общими.', { n: w.dialogs }) : tr('Диалоги с клиентами ({n}) станут общими или достанутся тому, кому раздаются новые.', { n: w.dialogs })}</li>}
          {w.shifts > 0 && <li>{tr('Будущие смены в графике ({n}) останутся без человека: поставьте на них других.', { n: w.shifts })}</li>}
          {w.ahead.map((x) => <li key={x.baseId}>{tr('В базе «{name}» впереди записи: {n}. Сами они никому не перейдут.', { name: x.name, n: x.n })} <Link href={`/bases/${x.baseId}`}>{tr('Передать другому')}</Link></li>)}
          {w.owns.length > 0 && <li>{tr('Без ответственного останутся процессы: {list}. Выберите нового в настройках процесса.', { list: w.owns.map((x) => tr('«{x}»', { x })).join(', ') })}</li>}
          {kind === 'dismiss' && w.leads.length > 0 && <li>{tr('Без руководителя останется: {list}.', { list: w.leads.join(', ') })}</li>}
          {kind === 'dismiss' && <li>{user.cardId ? tr('В карточке появится статус «Уволен». Расчёт и документы оформляет процесс «Увольнение».') : tr('История действий и имя сотрудника сохранятся.')}</li>}
        </ul>
      )}
      <div className="dialog-actions">
        <button type="button" className="btn" onClick={onClose}>{tr('Отмена')}</button>
        <button type="button" className="btn danger" disabled={!w || go.isPending} onClick={() => go.mutate()}>{kind === 'block' ? tr('Закрыть вход') : tr('Уволить')}</button>
      </div>
    </Dialog>
  );
}

function Card({ user, reply, onFresh }: { user: UserRow; reply: UsersReply; onFresh: (fresh: Fresh) => void }) {
  const me = useMe();
  const d = useDirectory();
  const [f, setF] = useState({ name: user.name, login: user.login ?? '', roleIds: user.roleIds, teamId: user.teamId });
  const [leaving, setLeaving] = useState<'block' | 'dismiss' | null>(null);
  const set = (patch: Partial<typeof f>) => setF({ ...f, ...patch });
  const same = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));
  const patch = {
    ...(f.name.trim() !== user.name ? { name: f.name } : {}), ...(f.login !== user.login ? { login: f.login } : {}),
    ...(!same(f.roleIds, user.roleIds) ? { roleIds: f.roleIds } : {}), ...(f.teamId !== user.teamId ? { teamId: f.teamId } : {}),
  };
  const save = useSend(() => api.patch(`/users/${user.id}`, patch), { refresh: PEOPLE, done: tr('Сохранено') });
  const reset = useSend(() => api.post<{ login: string; password: string }>(`/users/${user.id}/password`), { refresh: ['/users'], onDone: (r) => onFresh({ name: user.name, ...r }) });
  const back = useSend(() => api.post(`/users/${user.id}/return`), { refresh: PEOPLE, done: tr('Вход снова открыт') });
  const card = useSend(() => api.post(`/users/${user.id}/card`), { refresh: ['/users', '/bases'], done: tr('Карточка создана') });
  const error = (k: string) => save.error?.fields[k] && <small className="form-error" role="alert">{save.error.fields[k]}</small>;
  const own = user.id === me.id;
  // Правило компании «Может ли тот, кто ведёт сотрудников, перевести в другую команду самого себя?».
  const rules = useChoices().data;
  const stays = own && !isAdmin(me.access) && rules?.values.teamSelf !== 'self';
  return (
    <>
      {user.agent && <p className="hint">{tr('Это ИИ-агент, а не человек. Пароля у него нет: он работает по ключу из «Настройки → API».')}</p>}
      <div className="row"><State user={user} />{user.seenAt && <span className="hint">{tr('Последний вход {date}', { date: new Date(user.seenAt).toLocaleString(locale(), { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }) })}</span>}</div>
      {user.mayChange ? (
        <form className="form" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
          <label className="input-field"><span>{tr('Имя')}</span><input className="input" value={f.name} onChange={(e) => set({ name: e.target.value })} />{error('name')}</label>
          <div className="input-field">
            <span>{tr('Роли')}</span>
            {user.mayGrant ? <RolePicker value={f.roleIds} onChange={(roleIds) => set({ roleIds })} may={reply.roles} /> : (
              <>
                <RolePills ids={user.roleIds} />
                <small className="hint">{own ? tr('Свои роли меняет администратор.') : tr('У этого сотрудника роли шире ваших, их меняет администратор.')}</small>
              </>
            )}
            {error('roleIds')}
          </div>
          <div className="input-field"><span>{tr('Команда')}</span>{stays ? <><div>{d.team(user.teamId)?.name ?? tr('Без команды')}</div><small className="hint">{tr('В другую команду вас переводит администратор.')}</small></> : <TeamPicker value={f.teamId} onChange={(teamId) => set({ teamId })} />}{error('teamId')}</div>
          {!user.agent && <label className="input-field"><span>{tr('Логин')}</span><input className="input" autoCapitalize="none" spellCheck={false} value={f.login} onChange={(e) => set({ login: e.target.value })} />{error('login')}</label>}
          {Object.keys(patch).length > 0 && (
            <div className="row">
              <button className="btn primary" disabled={save.isPending || !f.name.trim() || !f.roleIds.length}>{tr('Сохранить')}</button>
              <button type="button" className="btn" onClick={() => setF({ name: user.name, login: user.login ?? '', roleIds: user.roleIds, teamId: user.teamId })}>{tr('Не менять')}</button>
            </div>
          )}
        </form>
      ) : (
        <dl className="facts-list">
          <div><dt>{tr('Роли')}</dt><dd><RolePills ids={user.roleIds} /></dd></div>
          <div><dt>{tr('Команда')}</dt><dd>{d.team(user.teamId)?.name ?? tr('Без команды')}</dd></div>
          {user.admin && <p className="hint">{tr('Администратора может менять только администратор.')}</p>}
        </dl>
      )}

      {CARD_BLOCKS.map((Block, i) => <Block key={i} userId={user.id} />)}

      {(user.cardId || (reply.mayCreateCard && user.mayChange && !user.agent)) && (
        <section className="card-block">
          <h3>{tr('Личное дело')}</h3>
          {user.cardId ? (
            <Link className="link" href={`/bases/${reply.staffBaseId}?row=${user.cardId}`}>{tr('Открыть карточку в базе «{name}»', { name: d.bases.find((b) => b.key === 'staff')?.name ?? tr('Сотрудники') })} <ExternalLink size={14} /></Link>
          ) : (
            <>
              <p className="hint">{tr('Ставка, документы и личные данные хранятся в базе сотрудников. Для этого человека карточки там ещё нет.')}</p>
              <button type="button" className="btn" disabled={card.isPending} onClick={() => card.mutate()}>{tr('Создать карточку')}</button>
            </>
          )}
        </section>
      )}
      {user.status === 'active' && !user.agent && (user.mayChange || own) && (
        <section className="card-block"><h3>{tr('Отпуск')}</h3><AwayForm key={JSON.stringify([user.awayFrom, user.awayUntil, user.substituteId, user.awayLater])} user={user} quiet /></section>
      )}
      {user.mayChange && !own && (
        <section className="card-block">
          <h3>{tr('Доступ')}</h3>
          {!user.mayReset && !user.agent && <p className="hint">{tr('Права этого сотрудника шире ваших, поэтому сбросить пароль может только администратор.')}</p>}
          <div className="card-actions">
            {user.mayReset && user.status === 'active' && (
              <ConfirmButton title={tr('Сбросить пароль: {name}?', { name: user.name })} text={tr('Старый пароль перестанет действовать, все открытые входы закроются. Новый временный пароль появится на экране один раз.')} confirm={tr('Сбросить пароль')} onConfirm={() => reset.mutate()}>{tr('Сбросить пароль')}</ConfirmButton>
            )}
            {user.status === 'active' && <button type="button" className="btn" onClick={() => setLeaving('block')}>{tr('Закрыть вход')}</button>}
            {user.status === 'blocked' && <button type="button" className="btn" disabled={back.isPending} onClick={() => back.mutate()}>{tr('Открыть вход')}</button>}
            {user.status === 'dismissed' && <button type="button" className="btn" disabled={back.isPending} onClick={() => back.mutate()}>{tr('Вернуть на работу')}</button>}
            {user.status !== 'dismissed' && <button type="button" className="btn" onClick={() => setLeaving('dismiss')}>{tr('Уволить')}</button>}
          </div>
        </section>
      )}
      {leaving && <LeaveDialog user={user} kind={leaving} onClose={() => setLeaving(null)} />}
    </>
  );
}

export function People() {
  const d = useDirectory();
  const manages = useCan('users');
  const tabs = useTabs();
  const { data, error } = useUsers();
  const params = new URLSearchParams(useSearch());
  const [, go] = useLocation();
  const [search, setSearch] = useState('');
  const [role, setRole] = useState('all');
  const [status, setStatus] = useState<StatusFilter>('work');
  const [creating, setCreating] = useState(false);
  const [fresh, setFresh] = useState<Fresh | null>(null);
  const team = params.get('team') ?? 'all';
  const put = (key: string, value: string | null) => {
    if (value === null) params.delete(key);
    else params.set(key, value);
    go(`/people${params.size ? `?${params}` : ''}`, { replace: key === 'team' });
  };
  if (error) return <Empty title={tr('Сотрудники не загрузились')} text={error.message} />;
  if (!data) return <Loading />;
  const words = search.trim().toLowerCase();
  const list = data.users.filter((u) =>
    fits(u, status) && (role === 'all' || u.roleIds.includes(role)) && (team === 'all' || (team === 'none' ? !u.teamId : u.teamId === team)) && (!words || u.name.toLowerCase().includes(words) || u.login?.includes(words)));
  const open = data.users.find((u) => u.id === params.get('user'));
  return (
    <div className="page">
      <PageHead title={tr('Сотрудники')} about={tr('Работает {n}', { n: count(data.users.filter((u) => u.status === 'active' && !u.agent).length, PEOPLE_WORD) })} actions={manages && <button type="button" className="btn primary" onClick={() => setCreating(true)}><Plus size={16} /> {tr('Добавить сотрудника')}</button>} />
      <SubNav label={tr('Сотрудники')} tabs={tabs} />
      <div className="filters">
        <input type="search" className="input" aria-label={tr('Найти сотрудника')} placeholder={tr('Имя или логин')} value={search} onChange={(e) => setSearch(e.target.value)} />
        <Select label={tr('Команда')} value={team} onChange={(v) => put('team', v === 'all' ? null : v)} options={[{ value: 'all', label: tr('Все команды') }, { value: 'none', label: tr('Без команды') }, ...d.teams.map((t) => ({ value: t.id, label: t.name }))]} />
        <Select label={tr('Роль')} value={role} onChange={setRole} options={[{ value: 'all', label: tr('Все роли') }, ...d.roles.map((r) => ({ value: r.id, label: r.name, color: r.color }))]} />
        <Select label={tr('Состояние')} value={status} onChange={setStatus} options={STATUS} />
      </div>
      {list.length ? (
        <div className="panel">
          {list.map((u) => (
            <button key={u.id} type="button" className="person-row" onClick={() => put('user', u.id)}>
              <span className="person"><Avatar name={u.name} /><span><b>{u.name}</b>{u.agent ? <small>{tr('ИИ-агент')}</small> : u.login && <small>{u.login}</small>}</span></span>
              <RolePills ids={u.roleIds} />
              <span className="person-team">{d.team(u.teamId)?.name ?? tr('Без команды')}</span>
              <span className="person-state"><State user={u} /></span>
            </button>
          ))}
        </div>
      ) : (
        <Empty title={tr('Никого не нашлось')} text={tr('Измените поиск или фильтры.')} />
      )}
      <Dialog side open={!!open} onOpenChange={(o) => !o && put('user', null)} title={open?.name ?? ''}>
        {open && <Card key={open.id + JSON.stringify([open.name, open.login, open.roleIds, open.teamId])} user={open} reply={data} onFresh={setFresh} />}
      </Dialog>
      {creating && <CreateDialog may={data.roles} team={d.team(team)?.id ?? null} onClose={() => setCreating(false)} onMade={setFresh} />}
      <PasswordDialog fresh={fresh} onClose={() => setFresh(null)} />
    </div>
  );
}
