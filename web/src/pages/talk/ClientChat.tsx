// Переписка с клиентом. Выглядит иначе, чем обсуждение внутри: другой фон поля и подпись «Увидит клиент».
import './talk.css';
import { Check, CheckCheck, Clock, Eye, PhoneIncoming, PhoneMissed, PhoneOutgoing, RotateCcw, TextQuote, TriangleAlert, X } from 'lucide-react';
import { DropdownMenu } from 'radix-ui';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { tr } from '@crm/shared/i18n';
import { CLIENT_STATUS, replyLook, type ChannelView, type ClientMessage, type ContactView, type ReplyTemplate } from '@crm/shared/talk';
import { api, refresh, useGet, useSend } from '../../app/api';
import { useDirectory } from '../../app/session';
import { Icon, IconButton, Select } from '../../ui/kit';
import { LetterButton, LetterHead } from '../settings/mail/Letter';
import { say } from '../../ui/toast';
import { Composer, type ComposerHandle } from './Composer';
import { clock, FileList, MessageText, seconds } from './parts';

export function useChannels() {
  const { data } = useGet<ChannelView[]>('/inbox/channels');
  const find = (id: string) => data?.find((c) => c.id === id);
  return {
    list: data ?? [], name: (id: string) => find(id)?.name ?? id, icon: (id: string) => find(id)?.icon ?? 'message-circle', find,
    /** По чему человек узнает собеседника: телефон, почта или имя. У кабинета, сайта и Телеграма адрес это внутренний номер, его не показываем. */
    who: (c: { channel: string; address: string; name?: string | null }): string => (find(c.channel)?.address === 'id' ? '' : c.address) || c.name || '',
  };
}

const STATUS_ICON = { received: null, queued: Clock, sending: Clock, sent: Check, delivered: CheckCheck, read: CheckCheck, failed: TriangleAlert };

function Bubble({ m, many, onReply }: { m: ClientMessage; /** Каналов несколько: подписываем каждое сообщение. */ many: boolean; onReply?: () => void }) {
  const d = useDirectory();
  const channels = useChannels();
  const again = useSend(() => api.post(`/inbox/messages/${m.id}/retry`), { refresh: ['/inbox'] });
  const I = STATUS_ICON[m.status];
  const { call } = m;
  const CallIcon = call?.missed ? PhoneMissed : m.incoming ? PhoneIncoming : PhoneOutgoing;
  return (
    <article className="chat-item" data-out={!m.incoming || undefined} data-failed={m.status === 'failed' || undefined}>
      {m.replyTo && <blockquote>{m.replyTo.text || tr('Сообщение без текста')}</blockquote>}
      {call && (
        <p className="chat-call" data-missed={call.missed || undefined}>
          <CallIcon size={16} /> {call.missed ? tr('Пропущенный звонок') : m.incoming ? tr('Входящий звонок') : tr('Исходящий звонок')}{call.seconds > 0 && `, ${seconds(call.seconds)}`}
          {call.userIds.length > 0 && <small>{call.userIds.map((id) => d.user(id)?.name).filter(Boolean).join(', ')}</small>}
        </p>
      )}
      {call?.recording && <audio controls preload="none" src={`/api/files/${call.recording}`} aria-label={tr('Запись разговора')} />}
      {m.mail && <LetterHead mail={m.mail} />}
      {m.text && <MessageText text={m.text} />}
      <FileList files={m.files} />
      {m.mail?.full && <LetterButton id={m.id} />}
      <footer>
        {many && <span>{channels.name(m.channel)}</span>}
        {!m.incoming && <span>{m.userId ? d.user(m.userId)?.name : call ? '' : tr('Процесс')}</span>}
        <time dateTime={m.at}>{clock(m.at)}</time>
        {I && !call && <span className="chat-status" data-status={m.status}><I size={14} aria-hidden="true" /> {tr(CLIENT_STATUS[m.status])}</span>}
        {onReply && !call && <button type="button" className="link" onClick={onReply}>{tr('Ответить')}</button>}
      </footer>
      {m.error && <p className="form-error" role={m.status === 'failed' ? 'alert' : undefined}>{m.status === 'failed' ? m.error : tr('{error}. Попробуем ещё раз сами', { error: m.error })}</p>}
      {m.status === 'failed' && <button type="button" className="btn small" disabled={again.isPending} onClick={() => again.mutate()}><RotateCcw size={14} /> {tr('Повторить')}</button>}
    </article>
  );
}

function Templates({ body, onPick }: { body: { dialogId: string } | { requestId: string }; onPick: (text: string) => void }) {
  const { data } = useGet<ReplyTemplate[]>('/inbox/replies');
  const fill = useSend((id: string) => api.post<{ text: string }>(`/inbox/replies/${id}/fill`, body), { onDone: (r) => onPick(r.text) });
  if (!data?.length) return null;
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild><button type="button" className="icon-btn" aria-label={tr('Вставить заготовку')} title={tr('Вставить заготовку')} disabled={fill.isPending}><TextQuote size={18} /></button></DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="menu" side="top" align="start" sideOffset={4}>
          {data.map((t) => <DropdownMenu.Item key={t.id} className="menu-item" onSelect={() => fill.mutate(t.id)}><span>{t.name}<small className="chat-preview">{replyLook(t.text)}</small></span></DropdownMenu.Item>)}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

export function ClientChat({ id, url, target, contacts, messages, replyVia, first = [], canWrite, why, more, empty, main }: {
  /** Ключ черновика. */
  id: string;
  /** Куда отправлять ответ. */
  url: string;
  target: { dialogId: string } | { requestId: string };
  contacts: ContactView[];
  messages: ClientMessage[];
  replyVia: string | null;
  first?: { channel: string; address: string }[];
  canWrite: boolean;
  /** Почему писать нельзя. */
  why?: string;
  more?: ReactNode;
  empty: string;
  main?: boolean;
}) {
  const channels = useChannels();
  const [via, setVia] = useState<string | null>(null);
  const [reply, setReply] = useState<ClientMessage | null>(null);
  const [subject, setSubject] = useState('');
  const list = useRef<HTMLDivElement>(null);
  const box = useRef<ComposerHandle>(null);
  const last = messages.at(-1)?.id;
  useEffect(() => {
    if (list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [last]);
  const open = contacts.filter((c) => c.sends);
  const contact = open.find((c) => c.id === (reply?.contactId ?? via ?? replyVia)) ?? open[0];
  const start = first.find((x) => `${x.channel}:${x.address}` === via) ?? first[0];
  const channel = channels.find(contact?.channel ?? start?.channel ?? '');
  const options = open.length
    ? open.map((c) => ({ value: c.id, label: [channels.name(c.channel), c.name || channels.who(c)].filter(Boolean).join(': ') }))
    : first.map((x) => ({ value: `${x.channel}:${x.address}`, label: `${channels.name(x.channel)}: ${x.address}` }));
  // Дальше тема продолжается сама, поэтому спрашиваем её только у первого письма.
  const asksSubject = channel?.id === 'mail' && !messages.some((m) => m.channel === 'mail' && (!contact || m.contactId === contact.id));
  const quotable = (m: ClientMessage) => canWrite && open.some((c) => c.id === m.contactId);
  return (
    <div className="talk chat">
      <div className="talk-list" ref={list} tabIndex={0} role="log" aria-label={tr('Переписка с клиентом')}>
        {more}
        {!messages.length && <p className="hint">{empty}</p>}
        {messages.map((m) => <Bubble key={m.id} m={m} many={contacts.length > 1} onReply={quotable(m) ? () => setReply(m) : undefined} />)}
      </div>
      {!canWrite || !channel ? <p className="hint chat-closed">{why ?? tr('Ответить некуда: канал этого клиента сообщений не принимает.')}</p> : (
        <Composer
          ref={box} draftKey={`client:${id}`} label={tr('Ответ клиенту')} placeholder={tr('Ответ клиенту')} button={tr('Отправить клиенту')} main={main} maxFiles={channel.limits.files}
          onSend={async (m) => {
            if (m.text.length > channel.limits.text) throw new Error(tr('Слишком длинно для канала «{name}»: {n} из {max}', { name: channel.name, n: m.text.length, max: channel.limits.text }));
            await api.post(url, { text: m.text, files: m.files.map((f) => f.id), contactId: contact?.id, replyTo: reply?.id, ...(asksSubject && subject.trim() ? { subject } : {}), ...(contact ? {} : { first: start }) });
            setReply(null);
            setSubject('');
            await refresh('/inbox');
          }}
          above={(
            <>
              <p className="chat-seen">
                <Eye size={15} /> <b>{tr('Увидит клиент')}</b>
                {options.length > 1 ? <Select label={tr('Куда ответить')} value={contact?.id ?? `${start?.channel}:${start?.address}`} options={options} onChange={(v) => { setVia(v); setReply(null); }} /> : <span><Icon name={channel.icon} size={14} /> {options[0]?.label}</span>}
              </p>
              {asksSubject && <input className="input" aria-label={tr('Тема письма')} placeholder={tr('Тема письма')} maxLength={300} value={subject} onChange={(e) => setSubject(e.target.value)} />}
              {reply && <div className="talk-quote"><span>{tr('Ответ⟨на сообщение⟩')}: {reply.text.slice(0, 80) || tr('Сообщение без текста')}</span><IconButton label={tr('Не отвечать')} side="top" onClick={() => setReply(null)}><X size={15} /></IconButton></div>}
            </>
          )}
          tools={<Templates body={target} onPick={(text) => { box.current?.insert(text); say(tr('Заготовка вставлена, проверьте её перед отправкой')); }} />}
        />
      )}
    </div>
  );
}
