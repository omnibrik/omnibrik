// Чаты: слева список, справа разговор. Сами сообщения рисует общее обсуждение.
import { ArrowLeft, BellOff, Building2, Eye, Lock, MessageCirclePlus, Search, Trash2, Users, Volume2, VolumeX, X, type LucideIcon } from 'lucide-react';
import { useDeferredValue, useState } from 'react';
import { Link, useLocation, useSearch } from 'wouter';
import type { ChatCard, ChatDetail, ChatHit, ChatKind, DeletedChat } from '@crm/shared/company';
import { tr } from '@crm/shared/i18n';
import type { TalkMessage } from '@crm/shared/talk';
import { api, useGet, useOne, useSend } from '../../app/api';
import { useDirectory, useMe } from '../../app/session';
import { Avatar, ConfirmButton, Dialog, Empty, IconButton, Loading, Picker, Segmented, TextField } from '../../ui/kit';
import { Discussion } from '../talk/Discussion';
import { clock } from '../talk/parts';
import { StartDialog } from '../tasks/StartDialog';
import { chatName, firstOf } from './data';

const ICONS: Record<Exclude<ChatKind, 'direct'>, LucideIcon> = { all: Building2, team: Users, group: Users };
function Face({ c }: { c: Pick<ChatCard, 'kind' | 'name' | 'userId'> }) {
  const d = useDirectory();
  if (c.kind === 'direct') return <Avatar name={chatName(c, d)} photo={d.user(c.userId)?.photo} />;
  const I = ICONS[c.kind];
  return <span className="avatar"><I size={14} aria-hidden="true" /></span>;
}
const useStaff = () => { const d = useDirectory(); const me = useMe(); return d.users.filter((u) => u.active && !u.agent && u.id !== me.id).map((u) => ({ value: u.id, label: u.name, hint: d.team(u.teamId)?.name })); };

function Item({ c, open }: { c: ChatCard; open: boolean }) {
  const d = useDirectory();
  const me = useMe();
  const who = c.lastUserId === me.id ? tr('Вы') : c.kind === 'direct' ? null : d.user(c.lastUserId)?.name;
  return (
    <Link href={`/company/chats/${c.id}`} className="inbox-item co-chat" aria-current={open ? 'true' : undefined}>
      <Face c={c} />
      <span>
        <span className="inbox-top"><b>{chatName(c, d)}</b>{c.lastAt && <time dateTime={c.lastAt}>{clock(c.lastAt)}</time>}</span>
        <span className="co-last"><span className="inbox-text">{c.lastAt ? `${who ? `${who}: ` : ''}${c.lastText}` : tr('Сообщений пока нет')}</span>{c.muted && <BellOff size={13} aria-label={tr('Без звука')} />}{c.unread > 0 && <b className="co-count" data-quiet={(c.muted && !c.called) || undefined} aria-label={tr('Непрочитанных: {n}', { n: c.unread })}>{c.called && '@ '}{c.unread > 99 ? '99+' : c.unread}</b>}</span>
      </span>
    </Link>
  );
}

function NewChat({ onClose }: { onClose: () => void }) {
  const [, go] = useLocation();
  const staff = useStaff();
  const [kind, setKind] = useState<'direct' | 'group'>('direct');
  const [ids, setIds] = useState<string[]>([]);
  const [name, setName] = useState('');
  const make = useSend(() => (kind === 'direct' ? api.post<{ id: string }>('/chats/direct', { userId: ids[0] }) : api.post<{ id: string }>('/chats', { name, userIds: ids })), { refresh: ['/chats'], onDone: (r) => { onClose(); go(`/company/chats/${r.id}`); } });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={tr('Новый разговор')}>
      <form className="form co-form" onSubmit={(e) => { e.preventDefault(); if (!make.isPending) make.mutate(); }}>
        <Segmented label={tr('Какой разговор')} value={kind} onChange={(k) => { setKind(k); setIds([]); }} options={[{ value: 'direct', label: tr('Личный') }, { value: 'group', label: tr('Группа') }]} />
        {kind === 'group' && <div className="input-field"><span>{tr('Название')}</span><TextField label={tr('Название группы')} value={name} onChange={setName} />{make.error?.fields.name && <small className="form-error" role="alert">{make.error.fields.name}</small>}</div>}
        <div className="input-field"><span>{kind === 'direct' ? tr('Кому написать') : tr('Кого позвать')}</span><Picker key={kind} multiple={kind === 'group'} label={kind === 'direct' ? tr('Кому написать') : tr('Кого позвать')} value={ids} options={staff} onChange={setIds} />
          <small className="hint">{kind === 'direct' ? tr('Личные сообщения видите только вы двое.') : tr('Позвать ещё кого-то сможет любой участник. Новый участник увидит и прошлые сообщения.')}</small></div>
        <div className="dialog-actions"><button type="button" className="btn" onClick={onClose}>{tr('Отмена')}</button><button type="submit" className="btn primary" disabled={!ids.length || (kind === 'group' && !name.trim()) || make.isPending}>{kind === 'direct' ? tr('Написать') : tr('Создать группу')}</button></div>
      </form>
    </Dialog>
  );
}

function Members({ c, onClose }: { c: ChatDetail; onClose: () => void }) {
  const d = useDirectory();
  const me = useMe();
  const [, go] = useLocation();
  const staff = useStaff();
  const [name, setName] = useState(c.name);
  const group = c.kind === 'group';
  const rename = useSend(() => api.patch(`/chats/${c.id}`, { name }), { refresh: ['/chats'], done: tr('Сохранено') });
  const add = useSend((userId: string) => api.post(`/chats/${c.id}/members`, { userIds: [userId] }), { refresh: ['/chats'] });
  const drop = useSend((userId: string) => api.del(`/chats/${c.id}/members/${userId}`), { refresh: ['/chats', '/company/unread'], onDone: (_, id) => { if (id === me.id) go('/company/chats'); } });
  const remove = useSend(() => api.del(`/chats/${c.id}`), { refresh: ['/chats', '/company/unread'], done: tr('Группа удалена'), onDone: () => go('/company/chats') });
  return (
    <Dialog open side onOpenChange={(o) => !o && onClose()} title={tr('Участники: {n}', { n: c.members.length })} about={c.kind === 'team' ? tr('Состав меняется сам вместе с командой: кто перешёл в другую, тот здесь больше ничего не видит.') : c.kind === 'all' ? tr('Здесь все, кто работает в компании.') : undefined}>
      {group && c.manages && (
        <form className="input-field" onSubmit={(e) => { e.preventDefault(); rename.mutate(); }}>
          <span>{tr('Название группы')}</span><div className="row"><TextField label={tr('Название группы')} value={name} onChange={setName} /><button type="submit" className="btn" disabled={rename.isPending || !name.trim() || name.trim() === c.name}>{tr('Сохранить')}</button></div>
        </form>
      )}
      {group && <div className="input-field"><span>{tr('Позвать ещё')}</span><Picker label={tr('Позвать ещё')} placeholder={tr('Выберите сотрудника')} value={[]} options={staff.filter((u) => !c.members.some((m) => m.userId === u.value))} onChange={([id]) => id && add.mutate(id)} /></div>}
      <ul className="co-people">
        {c.members.map((m) => (
          <li key={m.userId}>
            <Avatar name={d.user(m.userId)?.name ?? '?'} photo={d.user(m.userId)?.photo} />
            <Link href={`/company/people/${m.userId}`}>{d.user(m.userId)?.name}{group && m.admin && <small>{tr('Ведёт группу')}</small>}</Link>
            {group && c.manages && m.userId !== me.id && <IconButton label={tr('Убрать из группы: {name}', { name: d.user(m.userId)?.name ?? '' })} onClick={() => drop.mutate(m.userId)}><X size={16} /></IconButton>}
          </li>
        ))}
      </ul>
      {group && (
        <div className="co-acts">
          <button type="button" className="btn" disabled={drop.isPending} onClick={() => drop.mutate(me.id)}>{tr('Выйти из группы')}</button>
          {c.removable !== null && (
            <ConfirmButton title={tr('Удалить группу «{name}»?', { name: c.name })} confirm={tr('Удалить у всех')} disabled={remove.isPending} onConfirm={() => remove.mutate()}
              text={tr('Группа сразу пропадёт у всех участников ({people}) вместе с перепиской и файлами. Вернуть её можно {n} {n|день|дня|дней}: внизу списка чатов появится строка «Удалённые группы». Потом переписка сотрётся насовсем.', { people: c.members.length, n: c.removable })}>{tr('Удалить группу')}</ConfirmButton>
          )}
        </div>
      )}
    </Dialog>
  );
}

function Deleted({ list, onClose }: { list: DeletedChat[]; onClose: () => void }) {
  const d = useDirectory();
  const [, go] = useLocation();
  const back = useSend((id: string) => api.post(`/chats/${id}/restore`), { refresh: ['/chats', '/company/unread'], done: tr('Группа вернулась ко всем участникам'), onDone: (_, id) => { onClose(); go(`/company/chats/${id}`); } });
  return (
    <Dialog open side onOpenChange={(o) => !o && onClose()} title={tr('Удалённые группы')} about={tr('Вернуть группу можно вместе со всей перепиской. После указанного дня переписка сотрётся насовсем.')}>
      <ul className="co-people">
        {list.map((c) => (
          <li key={c.id}>
            <span className="co-gone"><b>{c.name}</b><small>{tr('Кто удалил: {who}, {at}. Переписка сотрётся {until}', { who: d.user(c.deletedBy)?.name ?? tr('неизвестно'), at: clock(c.deletedAt), until: clock(c.until) })}</small></span>
            <button type="button" className="btn small" disabled={back.isPending} onClick={() => back.mutate(c.id)}>{tr('Вернуть')}</button>
          </li>
        ))}
      </ul>
    </Dialog>
  );
}

type Starting = { m: TalkMessage; processId: string | null };
/** Сообщение становится заявкой: сначала выбор процесса, потом его обычная форма запуска. */
function Start({ s, onChange }: { s: Starting; onChange: (s: Starting | null) => void }) {
  const d = useDirectory();
  const list = d.processes.filter((p) => p.published && !p.isBlock && p.startKind === 'button' && p.grant.start);
  const process = d.process(s.processId);
  if (process) return <StartDialog processId={process.id} first={firstOf(process.form, s.m)} open onOpenChange={() => onChange(null)} />;
  return (
    <Dialog open onOpenChange={(o) => !o && onChange(null)} title={tr('Начать заявку')} about={tr('Текст и файлы сообщения попадут в форму, перед запуском их можно поправить.')}>
      <Picker label={tr('Какой процесс запустить')} placeholder={tr('Какой процесс запустить')} value={[]} options={list.map((p) => ({ value: p.id, label: p.name }))} onChange={([id]) => id && onChange({ ...s, processId: id })} />
    </Dialog>
  );
}

function ChatView({ id }: { id: string }) {
  const d = useDirectory();
  const [, go] = useLocation();
  const spot = new URLSearchParams(useSearch()).get('m');
  const { data: c, error } = useOne<ChatDetail>(`/chats/${id}`);
  const [people, setPeople] = useState(false);
  const [starting, setStarting] = useState<Starting | null>(null);
  const mute = useSend((on: boolean) => api.put(`/talk/chats/${id}/follow`, { on }), { refresh: ['/chats', '/company/unread', `/talk/chats/${id}`] });
  if (error && !c) return <div className="inbox-none co-single"><Empty title={tr('Чат недоступен')} text={error.message}><Link href="/company/chats" className="btn">{tr('Ко всем чатам')}</Link></Empty></div>;
  if (!c) return <Loading />;
  const name = chatName(c, d);
  const starts = d.processes.some((p) => p.published && !p.isBlock && p.startKind === 'button' && p.grant.start);
  const task = d.process(c.taskProcessId);
  const actions = [
    ...(task?.published && task.grant.start ? [{ name: tr('Сделать поручение'), run: (m: TalkMessage) => setStarting({ m, processId: task.id }) }] : []),
    ...(starts ? [{ name: tr('Начать заявку'), run: (m: TalkMessage) => setStarting({ m, processId: null }) }] : []),
  ];
  return (
    <section className="inbox-chat" aria-label={name}>
      <header>
        <span className="inbox-back"><IconButton label={tr('Ко всем чатам')} onClick={() => go('/company/chats')}><ArrowLeft size={18} /></IconButton></span>
        <Face c={c} />
        <div>
          <h2>{c.kind === 'direct' && d.user(c.userId)?.active ? <Link href={`/company/people/${c.userId}`}>{name}</Link> : name}</h2>
          {c.kind !== 'direct' && <small className="hint">{tr('{n} {n|участник|участника|участников}', { n: c.members.length })}</small>}
        </div>
        <IconButton label={c.muted ? tr('Включить звук') : tr('Без звука: не считать новые сообщения, пока вас не позовут')} aria-pressed={c.muted} disabled={mute.isPending} onClick={() => mute.mutate(c.muted)}>{c.muted ? <VolumeX size={18} /> : <Volume2 size={18} />}</IconButton>
        {c.kind !== 'direct' && <IconButton label={tr('Участники')} onClick={() => setPeople(true)}><Users size={18} /></IconButton>}
      </header>
      <Discussion key={`${id}:${spot}`} kind="chats" id={id} spot={spot} onLatest={spot ? () => go(`/company/chats/${id}`, { replace: true }) : undefined} actions={actions} label={name}
        top={(c.kind === 'direct' || c.openSince || c.keepMonths !== null) && (
          <p className="co-private">{c.openSince ? <Eye size={14} aria-hidden="true" /> : c.kind === 'direct' && <Lock size={14} aria-hidden="true" />}<span>{c.openSince ? tr('Администратор может читать этот чат: всё, что написано с {date}. Каждое чтение остаётся в журнале.', { date: clock(c.openSince) }) : c.kind === 'direct' && tr('Эти сообщения видите только вы двое. Администратор прочитать их в системе не может.')} {c.keepMonths !== null && tr('Сообщения старше {n} {n|месяца|месяцев|месяцев} удаляются.', { n: c.keepMonths })}</span></p>
        )} />
      {people && <Members c={c} onClose={() => setPeople(false)} />}
      {starting && <Start s={starting} onChange={setStarting} />}
    </section>
  );
}

export function Chats({ id }: { id?: string }) {
  const d = useDirectory();
  const me = useMe();
  const [text, setText] = useState('');
  const q = useDeferredValue(text.trim());
  const [adding, setAdding] = useState(false);
  const { data, error } = useGet<ChatCard[]>('/chats');
  const { data: gone } = useGet<DeletedChat[]>('/chats/deleted');
  const [bin, setBin] = useState(false);
  const hits = useGet<ChatHit[]>(q.length > 1 ? `/chats/search?q=${encodeURIComponent(q)}` : null, { placeholderData: (old) => old });
  const low = q.toLowerCase();
  const chats = (data ?? []).filter((c) => !low || chatName(c, d).toLowerCase().includes(low));
  const [, go] = useLocation();
  const write = useSend((userId: string) => api.post<{ id: string }>('/chats/direct', { userId }), { refresh: ['/chats'], onDone: (r) => { setText(''); go(`/company/chats/${r.id}`); } });
  const people = low ? d.users.filter((u) => u.active && !u.agent && u.id !== me.id && u.name.toLowerCase().includes(low) && !chats.some((c) => c.userId === u.id)).slice(0, 5) : [];
  const nothing = !!low && data && !chats.length && !people.length && !hits.data?.length;
  return (
    <div className="inbox co-chats" data-chat={id ? '' : undefined}>
      <section className="inbox-list" aria-label={tr('Чаты')}>
        <header>
          <label className="inbox-search"><Search size={16} /><input className="input" type="search" aria-label={tr('Найти в чатах')} placeholder={tr('Имя, чат или слово')} value={text} onChange={(e) => setText(e.target.value)} /></label>
          <IconButton label={tr('Новый разговор')} onClick={() => setAdding(true)}><MessageCirclePlus size={19} /></IconButton>
        </header>
        <div className="inbox-items">
          {error && <p className="hint">{error.message}</p>}
          {!data && !error && <Loading />}
          {data && !data.length && !low && <p className="hint">{tr('Чатов пока нет. Напишите коллеге или соберите группу.')}</p>}
          {chats.map((c) => <Item key={c.id} c={c} open={c.id === id} />)}
          {people.length > 0 && <h3>{tr('Написать')}</h3>}
          {people.map((u) => <button key={u.id} type="button" className="inbox-item co-chat" disabled={write.isPending} onClick={() => write.mutate(u.id)}><Avatar name={u.name} photo={u.photo} /><span><b>{u.name}</b><span className="inbox-text">{d.team(u.teamId)?.name}</span></span></button>)}
          {low && !!hits.data?.length && <h3>{tr('Сообщения')}</h3>}
          {low && hits.data?.map((h) => <Link key={h.id} href={`/company/chats/${h.chatId}?m=${h.id}`} className="inbox-item"><span className="inbox-top"><b>{h.chat || tr('Вся компания')}</b><time dateTime={h.at}>{clock(h.at)}</time></span><span className="co-hit">{d.user(h.userId)?.name}: {h.text}</span></Link>)}
          {nothing && !hits.isFetching && <p className="hint">{tr('Ничего не нашлось.')}</p>}
          {!low && !!gone?.length && <button type="button" className="inbox-item co-chat" onClick={() => setBin(true)}><span className="avatar"><Trash2 size={14} aria-hidden="true" /></span><span><b>{tr('Удалённые группы')}</b><span className="inbox-text">{tr('Можно вернуть: {n}', { n: gone.length })}</span></span></button>}
        </div>
      </section>
      {id ? <ChatView key={id} id={id} /> : <div className="inbox-none"><Empty title={tr('Выберите чат')} text={tr('У каждой команды и отдела свой чат. Можно собрать группу или написать одному человеку.')} /></div>}
      {adding && <NewChat onClose={() => setAdding(false)} />}
      {bin && <Deleted list={gone ?? []} onClose={() => setBin(false)} />}
    </div>
  );
}
