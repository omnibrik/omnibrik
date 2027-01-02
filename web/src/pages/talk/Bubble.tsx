// Одно сообщение переписки с клиентом: текст, файлы, судьба отправки, отклики и то, что с ним можно сделать.
import { Check, CheckCheck, CircleHelp, Clock, ExternalLink, MoreHorizontal, PhoneIncoming, PhoneMissed, PhoneOutgoing, RotateCcw, Smartphone, TriangleAlert } from 'lucide-react';
import { DropdownMenu } from 'radix-ui';
import { useEffect, useRef, useState } from 'react';
import { mark, tr } from '@crm/shared/i18n';
import { CLIENT_STATUS, USUAL_REACTIONS, type ClientMessage } from '@crm/shared/talk';
import { netOf } from '@crm/shared/upgrade/bridges';
import { api, useSend } from '../../app/api';
import { useDirectory } from '../../app/session';
import { Dialog } from '../../ui/kit';
import { LetterButton, LetterHead } from '../settings/mail/Letter';
import { Brand } from '../../ui/Brand';
import { useChannels } from './channels';
import { clock, Count, FileList, hour, isLong, MessageText, seconds } from './parts';
import { SafeLink } from './SafeLink';

const STATUS_ICON = { received: null, queued: Clock, sending: Clock, sent: Check, delivered: CheckCheck, read: CheckCheck, failed: TriangleAlert };
const WAITS = { edit: mark('Исправляем у клиента…'), remove: mark('Удаляем у клиента…'), react: mark('Ставим отклик…') };
const FAILED = { edit: mark('Исправить не получилось: {error}'), remove: mark('Удалить не получилось: {error}'), react: mark('Отклик не поставился: {error}') };
const REFRESH = { refresh: ['/inbox'] };

function Edit({ m, max, onClose }: { m: ClientMessage; /** Сколько знаков примет канал. */ max?: number; onClose: () => void }) {
  const [text, setText] = useState(m.text);
  const save = useSend(() => api.patch(`/inbox/messages/${m.id}`, { text }), { ...REFRESH, onDone: onClose });
  const form = useRef<HTMLFormElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  // Поле выше самого сообщения: без прокрутки его кнопки уходят за край. На телефоне место отнимает ещё и клавиатура.
  useEffect(() => {
    const see = () => form.current?.scrollIntoView({ block: 'nearest' });
    field.current?.focus({ preventScroll: true });
    field.current?.setSelectionRange(m.text.length, m.text.length);
    const size = new ResizeObserver(see);
    const list = form.current?.closest('.talk-list');
    if (list) size.observe(list);
    // Поле растёт вместе с текстом.
    if (form.current) size.observe(form.current);
    return () => size.disconnect();
  }, []);
  return (
    <form ref={form} className="talk-edit" onSubmit={(e) => { e.preventDefault(); if (!save.isPending) save.mutate(); }}>
      <textarea ref={field} className="input" rows={3} aria-label={tr('Новый текст для клиента')} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } }} />
      <Count text={text} max={max} />
      <div className="row wrap">
        <button type="submit" className="btn small" disabled={save.isPending || !text.trim() || text === m.text || isLong(text, max)}>{tr('Исправить у клиента')}</button>
        <button type="button" className="btn small" onClick={onClose}>{tr('Отмена')}</button>
      </div>
    </form>
  );
}

function Actions({ m, emojis, onEdit }: { m: ClientMessage; emojis: string[]; onEdit: () => void }) {
  const [asking, setAsking] = useState(false);
  // То, что ещё не ушло, исчезает только у нас, поэтому и переспрашивать не о чем.
  const gone = m.status !== 'queued' && m.status !== 'failed';
  const drop = useSend(() => api.del(`/inbox/messages/${m.id}`), { ...REFRESH, onDone: () => setAsking(false) });
  const react = useSend((emoji: string | null) => api.put(`/inbox/messages/${m.id}/reaction`, { emoji }), REFRESH);
  return (
    <>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild><button type="button" className="icon-btn" aria-label={tr('Ещё действия')}><MoreHorizontal size={16} /></button></DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content className="menu" align="end" sideOffset={4} collisionPadding={8}>
            {m.may.includes('react') && <DropdownMenu.Group className="chat-emojis" aria-label={tr('Отклик, его увидит клиент')}>{emojis.map((e) => <DropdownMenu.Item key={e} className="menu-item" aria-label={m.reactions.ours === e ? tr('Снять отклик {emoji}', { emoji: e }) : tr('Отклик {emoji}', { emoji: e })} data-on={m.reactions.ours === e || undefined} onSelect={() => react.mutate(m.reactions.ours === e ? null : e)}>{e}</DropdownMenu.Item>)}</DropdownMenu.Group>}
            {m.may.includes('edit') && <DropdownMenu.Item className="menu-item" onSelect={onEdit}>{tr('Исправить')}</DropdownMenu.Item>}
            {m.may.includes('remove') && <DropdownMenu.Item className="menu-item" onSelect={() => (gone ? setAsking(true) : drop.mutate())}>{gone ? tr('Удалить у клиента') : m.status === 'queued' ? tr('Отменить отправку') : tr('Не отправлять')}</DropdownMenu.Item>}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      <Dialog open={asking} onOpenChange={setAsking} title={tr('Удалить сообщение у клиента?')} about={netOf(m.channel) ? tr('Оно исчезнет и у клиента, и в телефоне компании. Вернуть его будет нельзя. Здесь в переписке останется отметка, что оно удалено.') : tr('Вернуть его будет нельзя. У вас в переписке оно останется с отметкой, что удалено.')}>
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={() => setAsking(false)}>{tr('Отмена')}</button>
          <button type="button" className="btn danger" disabled={drop.isPending} onClick={() => drop.mutate()}>{tr('Удалить у клиента')}</button>
        </div>
      </Dialog>
    </>
  );
}

/** Текст сообщения. «Ответ на вашу историю» сказала система: слова клиента начинаются со следующей строки. */
function Said({ m }: { m: ClientMessage }) {
  if (!m.link?.tagged) return <MessageText text={m.text} />;
  const [tag, ...rest] = m.text.split('\n');
  return <><p className="chat-tag">{tag}</p>{rest.length > 0 && <MessageText text={rest.join('\n')} />}</>;
}

export function Bubble({ m, way, held, onReply, onFind }: { m: ClientMessage; /** Ждёт, потому что отправку остановили. Почему, сказано над полем ответа. */ held?: boolean; /** Каналов или номеров несколько: подписываем каждое сообщение. */ way?: string; onReply?: () => void; /** Перейти к сообщению, на которое отвечали. */ onFind?: (id: string) => void }) {
  const d = useDirectory();
  const channels = useChannels();
  const [editing, setEditing] = useState(false);
  const again = useSend(() => api.post(`/inbox/messages/${m.id}/retry`), REFRESH);
  const { call } = m;
  const channel = channels.find(m.channel);
  const CallIcon = call?.missed ? PhoneMissed : m.incoming ? PhoneIncoming : PhoneOutgoing;
  const failed = m.status === 'failed' && !m.removed;
  // Могло и дойти: повторить решает человек, а «Не отправлять» обещало бы лишнее.
  const unsure = failed && !!m.unsure;
  const I = unsure ? CircleHelp : STATUS_ICON[m.status];
  const answers = !!onReply && !call && !m.removed;
  const acts = m.may.length > 0 && !editing && !unsure;
  return (
    <article className="chat-item" id={`c-${m.id}`} data-out={!m.incoming || undefined} data-failed={(failed && !unsure) || undefined} data-removed={m.removed || undefined}>
      {m.replyTo && <blockquote>{onFind ? <button type="button" title={tr('Перейти к этому сообщению')} onClick={() => onFind(m.replyTo!.id)}>{m.replyTo.text || tr('Сообщение без текста')}</button> : <span>{m.replyTo.text || tr('Сообщение без текста')}</span>}</blockquote>}
      {call && (
        <p className="chat-call" data-missed={call.missed || undefined}>
          <CallIcon size={16} /> {call.unsure ? tr('Звонок. Чем закончился, неизвестно') : call.missed ? tr('Пропущенный звонок') : m.incoming ? tr('Входящий звонок') : tr('Исходящий звонок')}{call.seconds > 0 && `, ${seconds(call.seconds)}`}
          {call.userIds.length > 0 && <small>{call.userIds.map((id) => d.user(id)?.name).filter(Boolean).join(', ')}</small>}
          {channel?.oneByOne && m.incoming && <small>{tr('Звонили в {name}. Ответить на такой звонок можно только в телефоне', { name: channel.name })}</small>}
        </p>
      )}
      {call?.recording && <audio controls preload="metadata" src={`/api/files/${call.recording}`} aria-label={tr('Запись разговора')} />}
      {m.removed && <p className="chat-removed">{m.hidden === 'timer' ? tr('Сообщение исчезло: срок для него выбрали в мессенджере') : m.incoming ? tr('Сообщение удалено') : m.status === 'failed' ? tr('Не отправлено: отправку отменили') : tr('Удалено у клиента')}</p>}
      {m.mail && <LetterHead mail={m.mail} />}
      {editing ? <Edit m={m} max={channel?.limits.text} onClose={() => setEditing(false)} /> : m.hidden === 'phone' ? <p className="chat-hidden"><Smartphone size={15} aria-hidden="true" /> {m.text || tr('Сообщение, которое видно только в телефоне')}</p> : m.text && <Said m={m} />}
      <FileList files={m.files} />
      {m.link && !m.removed && <p className="chat-link"><SafeLink href={m.link.url}>{m.link.name}<ExternalLink size={13} aria-hidden="true" /></SafeLink>{m.link.note && <small>{m.link.note}</small>}</p>}
      {m.mail?.full && <LetterButton id={m.id} />}
      {(m.reactions.client || m.reactions.ours) && (
        <p className="chat-reacts">
          {m.reactions.client && <span role="img" title={tr('Отклик клиента')} aria-label={`${tr('Отклик клиента')}: ${m.reactions.client}`}>{m.reactions.client}</span>}
          {m.reactions.ours && <span role="img" data-ours title={tr('Ваш отклик')} aria-label={`${tr('Ваш отклик')}: ${m.reactions.ours}`}>{m.reactions.ours}</span>}
        </p>
      )}
      <footer>
        {way && <span className="chat-way"><Brand channel={m.channel} icon={channels.icon(m.channel)} size={14} /> {way}</span>}
        {!m.incoming && <span>{m.userId ? d.user(m.userId)?.name : call ? '' : m.byPhone ? tr('С телефона') : tr('Процесс')}</span>}
        <time dateTime={m.at} title={clock(m.at)}>{hour(m.at)}</time>
        {m.editedAt && !m.removed && <small title={clock(m.editedAt)}>{tr('изменено')}</small>}
        {I && !call && !m.removed && <span className="chat-status" data-status={unsure ? 'unsure' : m.status}><I size={14} aria-hidden="true" /> {unsure ? tr('Не подтверждено⟨сообщение⟩') : held ? tr('Ждёт отправки') : tr(CLIENT_STATUS[m.status])}</span>}
        {(answers || acts) && <span className="chat-acts">
          {answers && <button type="button" className="link" onClick={onReply}>{tr('Ответить')}</button>}
          {acts && <span className="chat-more"><Actions m={m} emojis={channels.find(m.channel)?.reactions ?? USUAL_REACTIONS} onEdit={() => setEditing(true)} /></span>}
        </span>}
      </footer>
      {m.act && (m.act.error === null ? <p className="hint" role="status">{tr(WAITS[m.act.kind])}</p> : <p className="form-error" role="alert">{tr(FAILED[m.act.kind], { error: m.act.error })}</p>)}
      {unsure && <p className="chat-unsure" role="alert">{m.error ?? tr('Неизвестно, дошло ли сообщение.')}</p>}
      {m.error && !m.removed && !unsure && !held && <p className="form-error" role={failed ? 'alert' : undefined}>{failed ? m.error : tr('{error}. Сообщение уйдёт само, как только получится', { error: m.error })}</p>}
      {failed && <button type="button" className="btn small" disabled={again.isPending} onClick={() => again.mutate()}><RotateCcw size={14} /> {tr('Повторить')}</button>}
    </article>
  );
}
