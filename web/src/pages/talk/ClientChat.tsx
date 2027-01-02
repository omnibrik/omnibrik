// Переписка с клиентом. Выглядит иначе, чем обсуждение внутри: другой фон поля и подпись «Увидит клиент».
import './talk.css';
import { ArrowDown, ArrowUp, Eye, MailQuestion, StickyNote, TextQuote, X } from 'lucide-react';
import { DropdownMenu } from 'radix-ui';
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { tr } from '@crm/shared/i18n';
import { textRefs } from '@crm/shared/process';
import { cutText, fileWords, replyLook, type ClientMessage, type ContactView, type DialogNote, type FirstWay, type ReplyTemplate } from '@crm/shared/talk';
import { api, refresh, useGet, useSend } from '../../app/api';
import { useDirectory } from '../../app/session';
import { IconButton, Select } from '../../ui/kit';
import { isTouch, usePhone } from '../../ui/media';
import { say } from '../../ui/toast';
import { Bubble } from './Bubble';
import { Brand } from '../../ui/Brand';
import { useChannels } from './channels';
import { Composer, type ComposerHandle } from './Composer';
import { useReply, type Saved } from './drafts';
import { clock, dayName, hour, MessageText } from './parts';
import { Paused } from './Paused';
import { TemplateForm } from './TemplateForm';
import { useTyping } from './typing';
import { isPicture, Pictures } from './Viewer';

/** Сервисы показывают «печатает» несколько секунд: чаще сообщать незачем. */
const TYPING = 4000;

function Templates({ list, busy, onPick }: { list: ReplyTemplate[]; busy: boolean; onPick: (id: string) => void }) {
  if (!list.length) return null;
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild><button type="button" className="icon-btn" aria-label={tr('Вставить заготовку')} title={tr('Заготовки. Быстрее набрать «/» и слово из неё')} disabled={busy}><TextQuote size={18} /></button></DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="menu" side="top" align="start" sideOffset={4}>
          {list.map((t) => <DropdownMenu.Item key={t.id} className="menu-item" onSelect={() => onPick(t.id)}><span>{t.name}<small className="chat-preview">{replyLook(t.text)}</small></span></DropdownMenu.Item>)}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

/** Заметка коллеги при передаче. Стоит в ленте, но выглядит не как сообщение: клиент её не видит. */
function Note({ n }: { n: DialogNote }) {
  const d = useDirectory();
  const to = n.toUserId ? d.user(n.toUserId)?.name : n.toTeamId ? d.team(n.toTeamId)?.name : null;
  const who = d.user(n.userId)?.name ?? tr('Неизвестно');
  return (
    <aside className="chat-inner" aria-label={tr('Заметка для своих')}>
      <p><StickyNote size={14} aria-hidden="true" /> <b>{to ? tr('{who} передаёт: {to}', { who, to }) : tr('{who} возвращает в общие', { who })}</b> <time dateTime={n.at}>{hour(n.at)}</time></p>
      <MessageText text={n.text} />
      <small>{tr('Видят только сотрудники')}</small>
    </aside>
  );
}

/** Ближе к концу ленты, чем на столько: человек читает последнее, и новое само встаёт на место. */
const NEAR = 90;
/** Одни часы без дня обманывают: в девять утра «до 08:01» читается как «срок вышел». */
const isNextDay = (at: string): boolean => new Date(at).toDateString() === new Date(Date.now() + 86_400_000).toDateString();
const wayKey = (x: FirstWay) => `first:${x.channel}:${x.account}:${x.address}`;
export function ClientChat({ id, url, target, dialogId, contacts, messages, notes = [], newFrom, unseen, name, spot, onFind, replyVia, first = [], canWrite, why, more, further, empty, main }: {
  /** Ключ черновика. */
  id: string;
  /** Куда отправлять ответ. */
  url: string;
  target: { dialogId: string } | { requestId: string };
  /** Диалог, если он открыт сотруднику целиком: в нём видно, что клиент печатает. */
  dialogId?: string | null;
  contacts: ContactView[];
  messages: ClientMessage[];
  notes?: DialogNote[];
  /** Над этим сообщением черта «Новые». */
  newFrom?: string | null;
  /** Сколько новых было, когда диалог открыли. */
  unseen?: number;
  /** Имя клиента для приветствия в шаблоне, если его знают лучше, чем канал. */
  name?: string;
  /** Показать это сообщение. n растёт, когда просят снова. */
  spot?: { id: string; n: number } | null;
  /** Нажали на цитату: найти само сообщение. */
  onFind?: (id: string) => void;
  replyVia: string | null;
  first?: FirstWay[];
  canWrite: boolean;
  /** Почему писать нельзя. */
  why?: string;
  more?: ReactNode;
  /** Под последним показанным сообщением: открыто давнее место, и дальше есть ещё. */
  further?: ReactNode;
  empty: string;
  main?: boolean;
}) {
  const channels = useChannels();
  const phone = usePhone();
  const [via, setVia] = useState<string | null>(null);
  const { reply, subject, set } = useReply(`client:${id}`);
  const list = useRef<HTMLDivElement>(null);
  const box = useRef<ComposerHandle>(null);
  const typed = useRef(0);
  /** Метка нажатия. Нажали дважды или ответ сервера потерялся: то же сообщение с той же меткой второй раз не уйдёт. Поправили текст: это уже другое сообщение. */
  const press = useRef({ body: '', id: '' });
  const typing = useTyping(dialogId);
  const last = messages.at(-1);

  // ——— Прокрутка: пока человек читает старое, новое его не уносит ———
  const atEnd = useRef(true);
  const height = useRef(0);
  const far = useRef(false);
  const [below, setBelow] = useState(false);
  const toEnd = () => { if (list.current) list.current.scrollTop = list.current.scrollHeight; };
  const top = messages[0]?.id;
  const was = useRef<{ top?: string; last?: string }>({});
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    const old = was.current;
    was.current = { top, last: last?.id };
    if (!old.last) {
      const line = el.querySelector('.chat-new');
      if (line) line.scrollIntoView({ block: 'center' });
      else toEnd();
      atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR;
    } else if (old.top !== top && old.last === last?.id) el.scrollTop += el.scrollHeight - height.current;
    // Читают давнее место: догруженное ниже никуда не уносит.
    else if (far.current || further) {
      if (!further) toEnd();
    } else if (old.last !== last?.id) {
      if (atEnd.current || (last && !last.incoming)) toEnd();
      else setBelow(true);
    }
    far.current = !!further;
    height.current = el.scrollHeight;
  }, [top, last?.id, !!further]);
  useEffect(() => { if (typing && atEnd.current) toEnd(); }, [typing]);
  // Картинка догрузилась и сдвинула последнее сообщение за край.
  const grown = () => {
    if (atEnd.current) toEnd();
    if (list.current) height.current = list.current.scrollHeight;
  };
  const onScroll = () => {
    const el = list.current!;
    atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR;
    if (atEnd.current) setBelow(false);
  };
  useEffect(() => {
    if (!spot) return;
    const el = document.getElementById(`c-${spot.id}`);
    if (!el) return;
    el.scrollIntoView({ block: 'center' });
    el.setAttribute('data-spot', '');
    const timer = setTimeout(() => el.removeAttribute('data-spot'), 2500);
    return () => { clearTimeout(timer); el.removeAttribute('data-spot'); };
  }, [spot, spot && messages.some((m) => m.id === spot.id)]);

  // Новых больше, чем помещается в начало ленты: черта «Новые» выше того, что загружено.
  const above = !!newFrom && !!onFind && messages.length > 0 && !further && !messages.some((m) => m.id === newFrom);

  const open = contacts.filter((c) => c.sends);
  // Клиент ещё не писал сюда: выбрали наш номер, с которого напишем первыми.
  const picked = reply ? undefined : first.find((x) => wayKey(x) === via);
  const contact = picked ? undefined : (open.find((c) => c.id === (reply?.contactId ?? via ?? replyVia)) ?? open[0]);
  const start = picked ?? (contact ? undefined : first[0]);
  const channel = channels.find(contact?.channel ?? start?.channel ?? '');
  // Номеров у мессенджера несколько: без названия не понять, с какого уйдёт ответ.
  const ours = (c: ContactView) => (c.several || open.filter((x) => x.channel === c.channel).length > 1 || first.some((x) => x.channel === c.channel) ? c.account : '');
  /** Откуда это сообщение. Адрес у клиента один: подписывать каждое незачем. */
  const wayOf = (m: ClientMessage) => { const c = contacts.length > 1 ? contacts.find((x) => x.id === m.contactId) : undefined; return c && channels.place(c.channel, ours(c)); };
  const options = [
    ...open.map((c) => ({ value: c.id, label: [channels.place(c.channel, ours(c)), c.name || channels.who(c)].filter(Boolean).join(': ') })),
    ...first.map((x) => { const label = `${channels.place(x.channel, x.accountName)}: ${x.address}`; return { value: wayKey(x), label: open.length ? tr('Написать первыми. {way}', { way: label }) : label }; }),
  ];
  // Дальше тема продолжается сама, поэтому спрашиваем её только у первого письма.
  const asksSubject = channel?.id === 'mail' && !messages.some((m) => m.channel === 'mail' && (!contact || m.contactId === contact.id));
  // Открыл диалог за клавиатурой: можно сразу отвечать. На телефоне поле само не открываем, иначе клавиатура закроет переписку.
  const ready = !!main && canWrite && !!channel;
  useEffect(() => {
    if (ready && !isTouch() && !document.activeElement?.matches('input, textarea, [role="dialog"] *')) box.current?.focus();
  }, [ready]);
  // Того, что до клиента не дошло, он не видел: отвечать на это нечем. А где поля ответа нет, кнопке некуда вести.
  const quotable = (m: ClientMessage) => canWrite && m.status !== 'failed' && open.some((c) => c.id === m.contactId && !c.closed);
  const byTemplate = contact ? !!contact.closed && contact.template : !!start?.template && !start.wait;
  const put = async (body: object) => {
    const full = { ...body, contactId: contact?.id, ...(contact || !start ? {} : { first: { channel: start.channel, address: start.address, account: start.account } }) };
    const same = JSON.stringify(full);
    if (press.current.body !== same) press.current = { body: same, id: [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('') };
    await api.post(url, { ...full, press: press.current.id });
    press.current = { body: '', id: '' };
    set({ reply: null, subject: '' });
    setVia(null);
    await refresh('/inbox');
  };
  const { data: replies } = useGet<ReplyTemplate[]>(canWrite ? '/inbox/replies' : null);
  const fill = async (id: string) => {
    const { text } = await api.post<{ text: string }>(`/inbox/replies/${id}/fill`, target);
    if (textRefs(text).length) say(tr('Как зовут клиента, неизвестно. Впишите обращение вместо фигурных скобок'));
    return text;
  };
  const insert = useSend(fill, { onDone: (text) => { box.current?.insert(text); if (!textRefs(text).length) say(tr('Заготовка вставлена, проверьте её перед отправкой')); } });
  const tellTyping = () => {
    if (!dialogId || !contact || channel?.acts.typing === undefined || typed.current > Date.now() - TYPING) return;
    typed.current = Date.now();
    void api.post(`/inbox/${dialogId}/typing`, { contactId: contact.id }).catch(() => {});
  };
  // Адрес один: имя уже стоит над перепиской, и второй раз его не пишем.
  const head = channel && (
    <>
      <p className="chat-seen">
        <Eye size={15} /> <b>{tr('Увидит клиент')}</b>
        <Brand channel={channel.id} icon={channel.icon} size={20} />
        {options.length > 1 ? <Select label={tr('Куда ответить')} value={contact?.id ?? (start ? wayKey(start) : null)} options={options} onChange={(v) => { setVia(v); set({ reply: null }); }} /> : <span>{contact && channel.address === 'id' ? channels.place(contact.channel, ours(contact)) : options[0]?.label}</span>}
        {contact?.until && !contact.closed && <small title={tr('Обычным сообщением можно ответить до {at}', { at: clock(contact.until) })}>{phone ? (isNextDay(contact.until) ? tr('до завтра, {time}', { time: hour(contact.until) }) : tr('до {time}', { time: clock(contact.until) })) : tr('Ответить до {at}', { at: clock(contact.until) })}</small>}
      </p>
      {contact?.closed && <p className="chat-note" role="status">{contact.closed}</p>}
      {contact?.paused && <Paused p={contact.paused} />}
      {contact?.hint && !contact.closed && <p className="chat-note chat-ask" role="status"><MailQuestion size={15} aria-hidden="true" /> {contact.hint}</p>}
      {start?.wait ? <p className="chat-note" role="status">{start.wait}</p> : start && (start.template ? <p className="chat-note">{tr('Клиент ещё не писал сюда: первым уйдёт только одобренный шаблон')}</p> : channel.oneByOne && <p className="chat-note">{tr('Вы пишете первыми. Пишите только тем, кто вас ждёт: за одинаковые сообщения незнакомым людям сервис блокирует аккаунт')}</p>)}
    </>
  );

  /** Подписей к файлам у этого сервиса нет, и цитаты у документа тоже. Об этом нужно знать до отправки, а не увидеть потом в переписке. */
  const warn = (d: Saved) => {
    if (!channel?.apart || !d.files.length) return null;
    const bare = d.files.every((f) => !/^(image|video)\/|^audio\/mp4/.test(f.mime ?? ''));
    const text = d.text.trim() ? tr('{n|Файл|Файлы|Файлы} и текст уйдут отдельными сообщениями: подписей к файлам в {name} нет.', { n: d.files.length, name: channel.name })
      : !contact ? tr('Первым сообщением этому человеку можно отправить только текст. Напишите пару слов, а файл отправьте следом')
      : reply && bare ? tr('Цитату к такому файлу {name} не ставит. Допишите пару слов, и она будет у них.', { name: channel.name }) : null;
    return text && <p className="chat-note" role="status">{text}</p>;
  };

  const pictures = useMemo(() => messages.filter((m) => !m.removed).flatMap((m) => m.files.filter(isPicture)), [messages]);
  // Заметка старше первого показанного сообщения откроется вместе с ним.
  const line: ({ at: string; m: ClientMessage } | { at: string; n: DialogNote })[] = [...messages.map((m) => ({ at: m.at, m })), ...notes.filter((n) => !more || (messages[0] && n.at >= messages[0].at)).map((n) => ({ at: n.at, n }))];
  if (notes.length) line.sort((a, b) => a.at.localeCompare(b.at));
  return (
    <div className="talk chat" onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); }} onDrop={(e) => { if (!e.defaultPrevented && e.dataTransfer.files.length) { e.preventDefault(); box.current?.attach([...e.dataTransfer.files]); } }}>
      <div className="talk-list" ref={list} tabIndex={0} role="log" aria-label={tr('Переписка с клиентом')} onScroll={onScroll} onLoadCapture={grown} onLoadedMetadataCapture={grown}>
        {above && <button type="button" className="btn small chat-above" onClick={() => onFind!(newFrom!)}><ArrowUp size={14} /> {unseen ? tr('Новых: {n}, к первому', { n: unseen > 99 ? '99+' : unseen }) : tr('К первому новому')}</button>}
        {more}
        {!messages.length && <p className="hint">{empty}</p>}
        <Pictures value={pictures}>
          {line.map((x, i) => {
            const day = dayName(x.at);
            return (
              <Fragment key={'m' in x ? x.m.id : x.n.id}>
                {(!i || dayName(line[i - 1].at) !== day) && <p className="chat-day"><time dateTime={x.at.slice(0, 10)}>{day}</time></p>}
                {'m' in x && x.m.id === newFrom && <p className="chat-new" role="separator">{tr('Новые')}</p>}
                {'m' in x ? <Bubble m={x.m} way={wayOf(x.m)} held={x.m.status === 'queued' && contacts.some((c) => c.id === x.m.contactId && !!c.paused)} onReply={quotable(x.m) ? () => { set({ reply: { id: x.m.id, contactId: x.m.contactId, text: cutText(x.m.text, 200) || fileWords(x.m.files) } }); box.current?.focus(); } : undefined} onFind={onFind} /> : <Note n={x.n} />}
              </Fragment>
            );
          })}
        </Pictures>
        {further}
        {typing && !further && <p className="hint chat-typing" role="status">{tr('Клиент печатает…')}</p>}
        {below && !further && <button type="button" className="btn small chat-below" onClick={() => { toEnd(); setBelow(false); }}><ArrowDown size={14} /> {tr('Новые сообщения')}</button>}
      </div>
      {!canWrite || !channel ? <p className="hint chat-closed">{why ?? tr('Ответить некуда: канал этого клиента сообщений не принимает.')}</p> : contact?.closed || start?.wait || byTemplate ? (
        <div className="talk-form">
          {head}
          {byTemplate && channel.price && <p className="hint">{channel.price}</p>}
          {byTemplate && <TemplateForm key={contact?.id ?? wayKey(start!)} name={name ?? contact?.name} query={contact ? { contactId: contact.id, ...('requestId' in target ? { requestId: target.requestId } : {}) } : { channel: start!.channel, account: start!.account }} onSend={(template) => put({ template })} />}
        </div>
      ) : (
        <Composer
          ref={box} draftKey={`client:${id}`} label={tr('Ответ клиенту')} placeholder={replies?.length && !isTouch() ? tr('Ответ клиенту. «/» чтобы вставить заготовку') : tr('Ответ клиенту')} button={tr('Отправить клиенту')} main={main} maxFiles={channel.limits.files} voice={channel.voice} max={channel.limits.text} notes={warn} asFile={channel.voiceAsFile && { mimes: channel.voiceAsFile, text: tr('Этот браузер не умеет записывать голосовые для {name}: клиент получит запись обычным файлом. Голосовое можно записать в другом браузере или в телефоне.', { name: channel.name }) }} onType={tellTyping} replies={replies} onReply={fill}
          onSend={(m) => put({ text: m.text, files: m.files.map((f) => f.id), replyTo: reply?.id, ...(asksSubject && subject.trim() ? { subject } : {}) })}
          above={(
            <>
              {head}
              {asksSubject && <input className="input" aria-label={tr('Тема письма')} placeholder={tr('Тема письма')} maxLength={300} value={subject} onChange={(e) => set({ subject: e.target.value })} />}
              {reply && <div className="talk-quote"><span>{tr('Ответ⟨на сообщение⟩')}: {cutText(reply.text, 80) || tr('Сообщение без текста')}</span><IconButton label={tr('Не отвечать')} side="top" onClick={() => set({ reply: null })}><X size={15} /></IconButton></div>}
            </>
          )}
          tools={<Templates list={replies ?? []} busy={insert.isPending} onPick={(t) => insert.mutate(t)} />}
        />
      )}
    </div>
  );
}
