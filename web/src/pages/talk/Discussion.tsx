// Обсуждение внутри: сообщения о заявке, строке базы, в чате и под объявлением. Клиент его не видит никогда.
import './talk.css';
import { ArrowDown, Bell, BellOff, MoreHorizontal, Reply, X } from 'lucide-react';
import { DropdownMenu } from 'radix-ui';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { tr } from '@crm/shared/i18n';
import type { MentionOptions, Talk, TalkMessage } from '@crm/shared/talk';
import { api, refresh, useGet, useSend } from '../../app/api';
import { useDirectory, useMe } from '../../app/session';
import { Avatar, IconButton, Loading } from '../../ui/kit';
import { say } from '../../ui/toast';
import { Composer } from './Composer';
import { LinkCards } from './LinkCards';
import { clock, FileList, MessageText } from './parts';
import { ReactButton, ReactionList } from './Reactions';

const missed = (names: string[]) => names.length && say(tr('Не увидят и не получат уведомление: {names}. Им это не открыто', { names: names.join(', ') }));

function Edit({ m, onClose }: { m: TalkMessage; onClose: () => void }) {
  const [text, setText] = useState(m.text);
  const save = useSend(() => api.patch<{ missed: string[] }>(`/talk/messages/${m.id}`, { text }), { refresh: ['/talk'], onDone: (r) => { missed(r.missed); onClose(); } });
  return (
    <form className="talk-edit" onSubmit={(e) => { e.preventDefault(); if (!save.isPending) save.mutate(); }}>
      <textarea className="input" rows={2} autoFocus aria-label={tr('Текст сообщения')} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } }} />
      <div className="row">
        <button type="submit" className="btn small" disabled={save.isPending || (!text.trim() && !m.files.length)}>{tr('Сохранить')}</button>
        <button type="button" className="btn small" onClick={onClose}>{tr('Отмена')}</button>
      </div>
    </form>
  );
}

/** Своё действие раздела у сообщения: например, «Сделать поручение» в чате. */
export interface MessageAction { name: string; run: (m: TalkMessage) => void }

function Message({ m, onReply, actions = [], closed, spot }: { m: TalkMessage; onReply: () => void; actions?: MessageAction[]; closed: boolean; spot?: boolean }) {
  const d = useDirectory();
  const mine = m.userId === useMe().id;
  const [editing, setEditing] = useState(false);
  const who = d.user(m.userId);
  const name = who?.name ?? tr('Неизвестно');
  const drop = useSend(() => api.del(`/talk/messages/${m.id}`), {
    refresh: ['/talk'], onDone: () => say(tr('Сообщение удалено'), () => void api.post(`/talk/messages/${m.id}/restore`).then(() => refresh('/talk'), (e: Error) => say(e.message))),
  });
  const reactions = { url: `/talk/messages/${m.id}/reactions`, list: m.reactions, refresh: ['/talk'] };
  return (
    <article className="talk-item" id={`m-${m.id}`} data-spot={spot || undefined}>
      <Avatar name={name} photo={who?.photo} />
      <div>
        <header>
          <b>{name}</b> <time dateTime={m.at}>{clock(m.at)}</time>{m.editedAt && !m.deleted && <small title={clock(m.editedAt)}>{tr('изменено')}</small>}
          {!m.deleted && (!closed || m.mayRemove || actions.length > 0) && (
            <span className="talk-acts">
              {!closed && <ReactButton {...reactions} />}
              {!closed && <IconButton label={tr('Ответить')} side="top" onClick={onReply}><Reply size={16} /></IconButton>}
              {(m.mayRemove || m.mayEdit || actions.length > 0) && (
                <DropdownMenu.Root>
                  <DropdownMenu.Trigger asChild><button type="button" className="icon-btn" aria-label={tr('Ещё действия')}><MoreHorizontal size={16} /></button></DropdownMenu.Trigger>
                  <DropdownMenu.Portal>
                    <DropdownMenu.Content className="menu" align="end" sideOffset={4}>
                      {actions.map((a) => <DropdownMenu.Item key={a.name} className="menu-item" onSelect={() => a.run(m)}>{a.name}</DropdownMenu.Item>)}
                      {m.mayEdit && <DropdownMenu.Item className="menu-item" onSelect={() => setEditing(true)}>{tr('Изменить')}</DropdownMenu.Item>}
                      {m.mayRemove && <DropdownMenu.Item className="menu-item" onSelect={() => drop.mutate()}>{mine ? tr('Удалить') : tr('Удалить чужое сообщение')}</DropdownMenu.Item>}
                    </DropdownMenu.Content>
                  </DropdownMenu.Portal>
                </DropdownMenu.Root>
              )}
            </span>
          )}
        </header>
        {m.deleted ? <p className="hint">{tr('Сообщение удалено')}</p> : (
          <>
            {m.replyTo && <blockquote><b>{d.user(m.replyTo.userId)?.name}</b> {m.replyTo.text || tr('Сообщение без текста')}</blockquote>}
            {editing ? <Edit m={m} onClose={() => setEditing(false)} /> : m.text && <MessageText text={m.text} mentions={m.mentions} />}
            <LinkCards text={m.text} />
            <FileList files={m.files} />
            <ReactionList {...reactions} disabled={closed} />
          </>
        )}
      </div>
    </article>
  );
}

const EMPTY: Record<TalkPlace, () => string> = {
  requests: () => tr('Пока никто не писал. Сообщение увидят все, кому открыта заявка, а клиент его не увидит.'), rows: () => tr('Пока никто не писал. Сообщение увидят все, кому открыта эта строка.'),
  chats: () => tr('Сообщений пока нет. Напишите первыми.'), news: () => tr('Комментариев пока нет.'),
};
export type TalkPlace = 'requests' | 'rows' | 'chats' | 'news';
export function Discussion({ kind, id, spot, onLatest, actions, top, label }: {
  kind: TalkPlace; id: string;
  /** Открыть разговор на этом сообщении: сюда ведёт поиск. */
  spot?: string | null; onLatest?: () => void; actions?: MessageAction[];
  /** Строка над сообщениями: кто их видит. */
  top?: ReactNode; label?: string;
}) {
  const url = `/talk/${kind}/${id}`;
  const d = useDirectory();
  const { data, error } = useGet<Talk>(url);
  const around = useGet<Talk>(spot ? `${url}?around=${spot}` : null);
  const view = spot ? around.data : data;
  const [old, setOld] = useState<{ list: TalkMessage[]; more: boolean } | null>(null);
  const [asked, setAsked] = useState(false);
  const people = useGet<MentionOptions>(asked ? `${url}/people` : null);
  const [reply, setReply] = useState<TalkMessage | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const messages = [...(old?.list ?? []).filter((m) => !view?.messages.some((x) => x.id === m.id)), ...(view?.messages ?? [])];
  const last = view?.messages.at(-1)?.id;
  const later = !!spot && !!view?.later;
  const unread = data?.unread ?? 0;
  const here = !!view;
  useEffect(() => {
    if (!list.current || !here) return;
    // К сообщению из поиска прокручиваем один раз: дальше человек читает сам.
    const found = spot && document.getElementById(`m-${spot}`);
    if (found) found.scrollIntoView({ block: 'center' });
    else list.current.scrollTop = list.current.scrollHeight;
  }, [spot ? here : last, spot]);
  // Прочитано, когда обсуждение действительно на экране, а не просто загружено.
  useEffect(() => {
    if (!unread || !list.current || later || !here) return;
    const seen = new IntersectionObserver(([e]) => {
      if (!e.isIntersecting || document.visibilityState !== 'visible') return;
      seen.disconnect();
      void api.post(`${url}/seen`).then(() => refresh(url, '/chats', '/company/unread'), () => {});
    }, { threshold: 0.2 });
    seen.observe(list.current);
    return () => seen.disconnect();
  }, [unread, last, url, later, here]);
  const follow = useSend((on: boolean) => api.put(`${url}/follow`, { on }), { refresh: [url] });
  const earlier = useSend(() => api.get<Talk>(`${url}?before=${messages[0].id}`), { onDone: (r) => setOld((o) => ({ list: [...r.messages, ...(o?.list ?? [])], more: r.more })) });
  const wrong = error ?? around.error;
  if (wrong && !view) return <p className="hint pad">{wrong.message}</p>;
  if (!data || !view) return <Loading />;
  return (
    <div className="talk">
      <div className="talk-list" ref={list} tabIndex={0} role="log" aria-label={label ?? tr('Обсуждение')}>
        {top}
        {(old ? old.more : view.more) && <button type="button" className="link" disabled={earlier.isPending} onClick={() => earlier.mutate()}>{tr('Показать раньше')}</button>}
        {!messages.length && <p className="hint">{EMPTY[kind]()}</p>}
        {messages.map((m) => <Message key={m.id} m={m} spot={m.id === spot} actions={actions} closed={!!data.closed} onReply={() => setReply(m)} />)}
        {spot && onLatest && <button type="button" className="btn small talk-latest" onClick={onLatest}><ArrowDown size={14} /> {tr('К последним сообщениям')}</button>}
      </div>
      {data.closed ? <p className="hint chat-closed">{data.closed}</p> : (
        <Composer
          draftKey={`${kind}:${id}`} label={kind === 'news' ? tr('Комментарий') : tr('Сообщение коллегам')} placeholder={kind === 'news' ? tr('Комментарий. @ чтобы позвать') : tr('Сообщение коллегам. @ чтобы позвать')} button={tr('Отправить')} people={people.data} onAsk={() => setAsked(true)}
          onSend={async (m) => {
            const r = await api.post<{ missed: string[] }>(url, { text: m.text, files: m.files.map((f) => f.id), mentions: m.mentions, replyTo: reply?.id });
            setReply(null);
            missed(r.missed);
            await refresh(url);
            onLatest?.();
          }}
          above={reply && (
            <div className="talk-quote">
              <span>{tr('Ответ⟨на сообщение⟩')}: <b>{d.user(reply.userId)?.name}</b> {reply.text.slice(0, 80)}</span>
              <IconButton label={tr('Не отвечать')} side="top" onClick={() => setReply(null)}><X size={15} /></IconButton>
            </div>
          )}
          // Чат не подписка: его звук выключают в шапке самого чата.
          tools={kind !== 'chats' && (
            <button type="button" className="talk-follow" aria-pressed={data.follows} disabled={follow.isPending} onClick={() => follow.mutate(!data.follows)}>
              {data.follows ? <Bell size={15} /> : <BellOff size={15} />} {data.follows ? tr('Вы подписаны') : tr('Подписаться')}
            </button>
          )}
        />
      )}
    </div>
  );
}
