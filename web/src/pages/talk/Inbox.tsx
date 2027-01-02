// «Входящие»: все диалоги с клиентами из всех каналов.
import { useInfiniteQuery } from '@tanstack/react-query';
import { ArrowDown, ArrowLeft, ArrowRightLeft, Ban, BellRing, CheckCheck, CircleHelp, Info, MailOpen, MessageCircle, MessageCircleOff, MoreHorizontal, Search, Settings2, TriangleAlert, UserCheck, UserSearch, X } from 'lucide-react';
import { DropdownMenu } from 'radix-ui';
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { Link, useLocation, useSearch } from 'wouter';
import { tr } from '@crm/shared/i18n';
import type { ClientMessage, DialogCard, DialogDetail, InboxList, InboxTab } from '@crm/shared/talk';
import { netOf } from '@crm/shared/upgrade/bridges';
import { api, queryClient, refresh, steady, useGet, useSend, type ApiFail } from '../../app/api';
import { useCan, useDirectory, useMe } from '../../app/session';
import { Dialog, Empty, IconButton, Loading, Segmented } from '../../ui/kit';
import { useMedia, usePhone } from '../../ui/media';
import { say } from '../../ui/toast';
import { dropNews, useNews } from './bell';
import { BrandPill } from '../../ui/Brand';
import { useChannels } from './channels';
import { ClientChat } from './ClientChat';
import { ClientSide } from './ClientSide';
import { useDraftText } from './drafts';
import { FilterButton, FilterLine, isSifted, siftQuery, type Sift } from './Filters';
import { Forget } from './Forget';
import { HabitsDialog } from './HabitsDialog';
import { Pass } from './Pass';
import { clock, when } from './parts';
import { Lost, PullDialog, usePulls } from './Pull';
import { useTyping } from './typing';

/** Напоминаем о сроке, когда ответить осталось меньше этого. */
const HURRY = 6 * 3_600_000;

/** Найденное слово видно сразу. */
function Found({ text, word }: { text: string; word: string }) {
  const at = text.toLowerCase().indexOf(word.toLowerCase());
  return at < 0 ? text : <>{text.slice(0, at)}<mark>{text.slice(at, at + word.length)}</mark>{text.slice(at + word.length)}</>;
}
function Item({ d, open, search }: { d: DialogCard; open: boolean; search: string }) {
  const dir = useDirectory();
  const channels = useChannels();
  const me = useMe();
  const typing = useTyping(d.id);
  const draft = useDraftText(`client:${d.id}`);
  const left = d.until ? new Date(d.until).getTime() - Date.now() : null;
  const said: ReactNode = d.hit ? <Found text={d.hit.text} word={search} />
    : typing ? <i>{tr('Клиент печатает…')}</i>
      : draft && !open ? <><b className="inbox-draft">{tr('Черновик')}:</b> {draft}</>
        : <>{d.lastOut && `${d.assigneeId === me.id ? tr('Вы') : tr('Мы')}: `}{d.lastText}</>;
  return (
    <Link id={`d-${d.id}`} href={`/inbox/${d.id}${d.hit ? `?m=${d.hit.id}` : ''}`} className="inbox-item" aria-current={open ? 'true' : undefined} data-new={d.unread > 0 || d.marked || undefined}>
      <span className="inbox-top"><b>{d.name}</b><time dateTime={d.lastAt} title={clock(d.lastAt)}>{when(d.lastAt)}</time></span>
      <span className="inbox-text"><span>{said}</span>{(d.unread > 0 || d.marked) && <b className="nav-count" aria-label={d.unread ? tr('Новых сообщений: {n}', { n: d.unread }) : tr('Не прочитано')}>{d.unread ? (d.unread > 99 ? '99+' : d.unread) : ''}</b>}</span>
      <span className="inbox-foot">
        {channels.ways(d).map((w) => <span key={w.key} className="inbox-way"><BrandPill channel={w.channel} icon={channels.icon(w.channel)} name={w.name} title={w.title} /></span>)}
        <span className="inbox-whose"><span>{d.assigneeId ? (d.assigneeId === me.id ? tr('Ваш') : dir.user(d.assigneeId)?.name) : tr('Никто не взял')}</span></span>
        {d.waitingSince && !d.closed && <span className={left !== null && left <= 0 ? 'inbox-failed' : 'inbox-wait'}>{left !== null && left <= 0 ? tr('Срок ответа вышел') : left !== null && left < HURRY ? tr('Ответить до {at}', { at: clock(d.until!) }) : tr('Ждёт ответа')}</span>}
        {d.asks && <span className="inbox-ask">{tr('Запрос⟨на переписку⟩')}</span>}
        {d.failed && (d.unsure ? <span className="inbox-wait"><CircleHelp size={13} /> {tr('Не подтверждено⟨сообщение⟩')}</span> : <span className="inbox-failed"><TriangleAlert size={13} /> {tr('Не ушло')}</span>)}
        {d.closed && <span>{tr('Закрыт')}</span>}
      </span>
    </Link>
  );
}

/** Кто написал, пока открыт список. Строка над списком нужна, только когда самого диалога в нём не видно. */
function NewsLine({ open, list }: { open?: string; list: RefObject<HTMLDivElement | null> }) {
  const news = useNews();
  const [, go] = useLocation();
  const [shown, setShown] = useState(false);
  useEffect(() => () => dropNews(), []);
  useEffect(() => {
    if (!news.length) return setShown(false);
    const look = () => {
      if (open) dropNews(open);
      const box = list.current?.getBoundingClientRect();
      for (const n of news) {
        const row = document.getElementById(`d-${n.id}`)?.getBoundingClientRect();
        if (box && row && row.height && row.top >= box.top - 4 && row.bottom <= box.bottom + 4) dropNews(n.id);
      }
      setShown(true);
    };
    // Сначала список обновится сам, потом его листают: смотрим, не показалась ли строка.
    const timer = setInterval(look, 700);
    return () => clearInterval(timer);
  }, [news, open]);
  const last = news.at(-1);
  if (!shown || !last) return null;
  return (
    <div className="inbox-news" role="status">
      <button type="button" onClick={() => go(`/inbox/${last.id}`)}><MessageCircle size={15} /><span>{news.length > 1 ? tr('Новое: {name} и ещё {n}', { name: last.name, n: news.length - 1 }) : tr('Новое: {name}', { name: last.name })}</span></button>
      <IconButton label={tr('Скрыть')} onClick={() => dropNews()}><X size={15} /></IconButton>
    </div>
  );
}
/** Стрелки ходят по диалогам, Enter открывает. Из поиска вниз: к первому найденному. */
function walk(e: KeyboardEvent, list: HTMLDivElement | null): void {
  const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
  if (!step || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || !list) return;
  const rows = [...list.querySelectorAll<HTMLElement>('.inbox-item')];
  const at = rows.indexOf(document.activeElement as HTMLElement);
  const next = rows[at + step];
  if (!next || (at < 0 && step < 0)) return;
  e.preventDefault();
  next.focus();
  next.scrollIntoView({ block: 'nearest' });
}

/** Сделать, когда страница действительно на экране: сейчас или как только на неё вернутся. */
function useWhenSeen(on: boolean, tell: () => void, deps: unknown[]): void {
  useEffect(() => {
    if (!on) return;
    const look = () => { if (document.visibilityState === 'visible') { document.removeEventListener('visibilitychange', look); tell(); } };
    document.addEventListener('visibilitychange', look);
    look();
    return () => document.removeEventListener('visibilitychange', look);
  }, [on, ...deps]);
}
type Page = { messages: ClientMessage[]; more: boolean; newer?: boolean };
function DialogView({ id }: { id: string }) {
  const [, go] = useLocation();
  const d = useDirectory();
  const me = useMe();
  const { data, error } = useGet<DialogDetail>(`/inbox/${id}`);
  const [old, setOld] = useState<{ list: ClientMessage[]; more: boolean } | null>(null);
  const [side, setSide] = useState(false);
  const [passing, setPassing] = useState(false);
  const [forgetting, setForgetting] = useState(false);
  const phone = usePhone();
  const refreshAll = { refresh: ['/inbox'] };
  const take = useSend(() => api.post(`/inbox/${id}/take`), { ...refreshAll, done: tr('Диалог ваш') });
  const close = useSend((path: 'close' | 'reopen') => api.post(`/inbox/${id}/${path}`), refreshAll);
  const channels = useChannels();
  // «Личное» бывает только у номера через мост, и список этот ведёт администратор.
  const forgets = useCan('settings') && !!data?.contacts.some((c) => netOf(c.channel));
  const forgo = useSend((wipe: boolean) => api.post('/messengers/personal', { dialogId: id, wipe }), { done: tr('Больше не берём'), onDone: () => { setForgetting(false); go('/inbox'); void refresh('/inbox', '/messengers'); } });
  // Клиент узнаёт, что его прочитали, только если это разрешено подключению и диалог действительно на экране.
  const news = data?.messages.findLast((m) => m.incoming)?.id;
  const reads = !!data?.contacts.some((c) => channels.find(c.channel)?.acts.read !== undefined);
  useWhenSeen(!!news && reads, () => void api.post(`/inbox/${id}/read`, { by: 'open' }).catch(() => {}), [id, news]);
  // Личная отметка «видел» клиенту не видна и нужна только там, где отвечать мне.
  const last = data?.messages.at(-1)?.id;
  const url = `/inbox/${id}`;
  useWhenSeen(!!last && !!data && (data.unread > 0 || data.marked), () => {
    // Ответ в памяти тоже становится прочитанным: иначе при возвращении в диалог он снова показался бы новым.
    void api.put(`${url}/seen`, { upTo: last }).then(() => queryClient.setQueryData<DialogDetail>([url], (now) => now && { ...now, unread: 0, marked: false, newFrom: null }), () => {});
  }, [id, last]);
  // Черта «Новые» стоит, пока диалог открыт, хотя сообщения под ней уже прочитаны. При мне она не появляется: новое сообщение я и так вижу.
  const [line, setLine] = useState<{ id: string; n: number } | null>(null);
  const [opened] = useState(Date.now);
  if (data?.newFrom && data.newFrom !== line?.id && (document.visibilityState === 'hidden' || (!line && Date.now() - opened < 3000))) setLine({ id: data.newFrom, n: data.unread });
  const seen = useSend(() => api.post<{ marked: boolean }>(`/inbox/${id}/read`), { onDone: (r) => say(r.marked ? tr('Клиент увидит, что вы прочитали') : tr('Клиент уже знает, что вы прочитали')) });
  const later = useSend(() => api.put(`/inbox/${id}/seen`, { upTo: null }), { refresh: ['/inbox?', '/inbox/unread'], done: tr('Диалог отмечен непрочитанным'), onDone: () => go('/inbox') });
  /** Давнее место переписки, до которого не дотянуться от конца: показываем только его, а к последним сообщениям возвращает кнопка. */
  const [far, setFar] = useState<{ list: ClientMessage[]; more: boolean } | null>(null);
  const near = data ? [...(old?.list ?? []).filter((m) => !data.messages.some((x) => x.id === m.id)), ...data.messages] : [];
  const messages = far?.list ?? near;
  const add = (r: Page) => (far ? setFar : setOld)((o) => ({ list: [...r.messages, ...(o?.list ?? [])], more: r.more }));
  const earlier = useSend(() => api.get<Page>(`/inbox/${id}/messages?before=${messages[0].id}`), { onDone: add });
  const further = useSend(() => api.get<Page>(`/inbox/${id}/messages?after=${messages.at(-1)!.id}`), {
    onDone: (r) => {
      const list = [...(far?.list ?? []), ...r.messages];
      // Дочитали до последних сообщений: дальше это обычная переписка.
      if (r.newer) setFar({ list, more: !!far?.more });
      else { setOld({ list, more: !!far?.more }); setFar(null); }
    },
  });

  // Ответил, пока читал давнее: своё сообщение он ищет в конце.
  const said = data?.messages.findLast((m) => m.userId === me.id)?.id;
  useEffect(() => setFar(null), [said]);

  // Перейти к сообщению: к найденному слову или к цитате. Давнее сначала загружается вместе со всем, что было после него.
  const [spot, setSpot] = useState<{ id: string; n: number } | null>(null);
  const find = async (to: string) => {
    try {
      if (near.some((m) => m.id === to)) setFar(null);
      else if (!far?.list.some((m) => m.id === to)) {
        const r = await api.get<Page>(`/inbox/${id}/messages?before=${near[0].id}&to=${to}`);
        if (r.newer) setFar({ list: r.messages, more: r.more });
        else { setFar(null); setOld((o) => ({ list: [...r.messages, ...(o?.list ?? [])], more: r.more })); }
      }
      setSpot((s) => ({ id: to, n: (s?.n ?? 0) + 1 }));
    } catch (e) {
      say((e as Error).message);
    }
  };
  const asked = new URLSearchParams(useSearch()).get('m');
  const ready = messages.length > 0;
  useEffect(() => { if (asked && ready) void find(asked); }, [asked, ready]);

  if (error) return <Empty title={tr('Диалог недоступен')} text={error.message}><Link href="/inbox" className="btn">{tr('Ко всем диалогам')}</Link></Empty>;
  if (!data) return <Loading />;
  /** Человек написал впервые, и его чат в телефоне ещё лежит в «Запросах». */
  const asks = data.contacts.find((c) => c.hint)?.hint;
  const who = data.assigneeId === me.id ? tr('Ведёте вы') : data.assigneeId ? tr('Ведёт {name}', { name: d.user(data.assigneeId)?.name ?? '…' }) : data.teamId ? tr('Для команды «{name}»', { name: d.team(data.teamId)?.name ?? '…' }) : tr('Никто не взял');
  return (
    <>
      <section className="inbox-chat" aria-label={data.name}>
        <header>
          <span className="inbox-back"><IconButton label={tr('Ко всем диалогам')} onClick={() => go('/inbox')}><ArrowLeft size={18} /></IconButton></span>
          <div><h2 title={data.name}>{data.name}</h2><small className="hint inbox-from">{asks && <span className="inbox-ask" title={asks}>{tr('Запрос⟨на переписку⟩')}</span>}{channels.ways(data).map((w) => <BrandPill key={w.key} channel={w.channel} icon={channels.icon(w.channel)} name={w.title} />)}<span>{data.closed ? tr('Диалог закрыт') : who}</span></small></div>
          {!phone && <span className="inbox-acts">
            {!data.assigneeId && !data.closed && <button type="button" className="btn" disabled={take.isPending} onClick={() => take.mutate()}>{tr('Взять себе')}</button>}
            <button type="button" className="btn" disabled={close.isPending} onClick={() => close.mutate(data.closed ? 'reopen' : 'close')}>{data.closed ? tr('Открыть снова') : tr('Закрыть')}</button>
          </span>}
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild><button type="button" className="icon-btn" aria-label={tr('Ещё действия')}><MoreHorizontal size={18} /></button></DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content className="menu" align="end" sideOffset={4} collisionPadding={8}>
                {phone && !data.assigneeId && !data.closed && <DropdownMenu.Item className="menu-item" disabled={take.isPending} onSelect={() => take.mutate()}><UserCheck size={16} /> {tr('Взять себе')}</DropdownMenu.Item>}
                {phone && <DropdownMenu.Item className="menu-item" disabled={close.isPending} onSelect={() => close.mutate(data.closed ? 'reopen' : 'close')}>{data.closed ? <MessageCircle size={16} /> : <MessageCircleOff size={16} />} {data.closed ? tr('Открыть снова') : tr('Закрыть диалог')}</DropdownMenu.Item>}
                <DropdownMenu.Item className="menu-item" onSelect={() => setPassing(true)}><ArrowRightLeft size={16} /> {tr('Передать коллеге')}</DropdownMenu.Item>
                <DropdownMenu.Item className="menu-item" onSelect={() => later.mutate()}><MailOpen size={16} /> {tr('Отметить непрочитанным')}</DropdownMenu.Item>
                {reads && data.waitingSince && !data.closed && <DropdownMenu.Item className="menu-item" disabled={seen.isPending} onSelect={() => seen.mutate()}><CheckCheck size={16} /> {tr('Показать клиенту, что прочитано')}</DropdownMenu.Item>}
                {forgets && <DropdownMenu.Item className="menu-item" onSelect={() => setForgetting(true)}><Ban size={16} /> {tr('Убрать из CRM и больше не брать')}</DropdownMenu.Item>}
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
          <span className="inbox-info"><IconButton label={tr('О клиенте')} onClick={() => setSide(true)}><Info size={18} /></IconButton></span>
        </header>
        <ClientChat id={id} url={`/inbox/${id}/messages`} target={{ dialogId: id }} dialogId={id} contacts={data.contacts} messages={messages} notes={data.notes} newFrom={line?.id} unseen={line?.n} name={data.row?.title} spot={spot} onFind={(to) => void find(to)} replyVia={data.replyVia} canWrite main empty={tr('Сообщений ещё нет.')}
          further={far && (
            <div className="chat-further">
              <button type="button" className="link" disabled={further.isPending} onClick={() => further.mutate()}>{tr('Показать дальше')}</button>
              <button type="button" className="btn small" onClick={() => setFar(null)}><ArrowDown size={14} /> {tr('К последним сообщениям')}</button>
            </div>
          )}
          more={(far ?? old ?? data).more && <button type="button" className="link" disabled={earlier.isPending} onClick={() => earlier.mutate()}>{tr('Показать раньше')}</button>} />
      </section>
      <aside className="inbox-side"><ClientSide d={data} /></aside>
      <Dialog side open={side} onOpenChange={setSide} title={tr('О клиенте')}><ClientSide d={data} /></Dialog>
      {passing && <Pass d={data} onClose={() => setPassing(false)} />}
      {forgetting && <Forget name={data.name} busy={forgo.isPending} onYes={(wipe) => forgo.mutate(wipe)} onClose={() => setForgetting(false)} />}
    </>
  );
}

export function Inbox({ id }: { id?: string }) {
  const [tab, setTab] = useState<Exclude<InboxTab, 'any'>>('waiting');
  const [text, setText] = useState('');
  const [search, setSearch] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setSearch(text.trim()), 250);
    return () => clearTimeout(timer);
  }, [text]);
  const [sift, setSift] = useState<Sift>({});
  const [tuning, setTuning] = useState(false);
  const settings = useCan('settings');
  const channels = useChannels();
  // Ищем везде, и в закрытых тоже: человек помнит слово, а не вкладку, на которой лежит диалог.
  // Не ушедшее тоже везде: ответ могли начать в любой вкладке, и терять его нельзя.
  const everywhere = !!search || !!sift.failed;
  const url = `/inbox?tab=${everywhere ? 'any' : tab}&search=${encodeURIComponent(search)}${siftQuery(sift)}`;
  const list = steady(useInfiniteQuery<InboxList, ApiFail, { pages: InboxList[] }, string[], number>({
    queryKey: [url, 'pages'],
    queryFn: ({ pageParam }) => api.get(`${url}&offset=${pageParam}`),
    initialPageParam: 0,
    getNextPageParam: (last, all) => (last.more ? all.reduce((n, p) => n + p.items.length, 0) : undefined),
    placeholderData: (old) => old,
  }));
  const { data, error } = list;
  // Пока листали, диалог мог подняться выше и попасть на две страницы.
  const items = [...new Map(data?.pages.flatMap((p) => p.items).map((d) => [d.id, d])).values()];
  const waiting = data?.pages[0].waiting;
  const live = !channels.list.length || channels.list.some((c) => c.sends && !c.off);
  const pulls = usePulls();
  const [pulling, setPulling] = useState(false);
  const lost = pulls.filter((x) => x.missed);
  const rows = useRef<HTMLDivElement>(null);
  /** Узкая колонка на ноутбуке: длинная подсказка в поле обрывается на полуслове. */
  const tight = useMedia('(min-width: 861px) and (max-width: 1240px)');
  return (
    <div className="inbox" data-open={id ? '' : undefined}>
      <section className="inbox-list" aria-label={tr('Диалоги')}>
        <header>
          <h1>{tr('Входящие')}</h1>
          {pulls.length > 0 && <IconButton label={tr('Забрать переписку')} onClick={() => setPulling(true)}><UserSearch size={18} /></IconButton>}
          <IconButton label={tr('Звук и клавиши')} onClick={() => setTuning(true)}><BellRing size={18} /></IconButton>
          {settings && <Link href="/inbox/settings" className="icon-btn" aria-label={tr('Настройки входящих')} title={tr('Настройки входящих')}><Settings2 size={18} /></Link>}
        </header>
        <div className="inbox-find">
          <label className="inbox-search"><Search size={16} /><input className="input" type="search" aria-label={tr('Найти диалог')} placeholder={tight ? tr('Найти') : tr('Имя или слово из переписки')} title={tr('Имя, адрес или слово из переписки')} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => walk(e, rows.current)} /></label>
          <FilterButton value={sift} onChange={setSift} />
        </div>
        {everywhere ? <p className="hint inbox-where">{search ? tr('Ищем во всех диалогах, и закрытых тоже.') : tr('Смотрим все диалоги, и закрытые тоже.')}</p> : (
          <Segmented label={tr('Какие диалоги')} value={tab} onChange={setTab}
            options={[{ value: 'waiting', label: waiting ? tr('Без ответа, {n}', { n: waiting }) : tr('Без ответа') }, { value: 'mine', label: tr('Мои') }, { value: 'all', label: tr('Все') }, { value: 'closed', label: tr('Закрытые') }]} />
        )}
        <FilterLine value={sift} onChange={setSift} />
        {!everywhere && tab === 'waiting' && items.length > 1 && <p className="hint inbox-where">{items.some((d) => d.until) ? tr('Сверху те, кто ждёт дольше и у кого раньше выйдет срок ответа.') : tr('Сверху те, кто ждёт дольше.')}</p>}
        <NewsLine open={id} list={rows} />
        <Lost places={lost} onPull={() => setPulling(true)} />
        <div className="inbox-items" ref={rows} onKeyDown={(e) => walk(e, rows.current)}>
          {error && <p className="hint pad">{error.message}</p>}
          {!data && !error && <Loading />}
          {data && !items.length && (
            <p className="hint pad">
              {search ? tr('Ничего не нашлось.') : sift.failed && !sift.channel && !sift.assignee && !sift.unread ? tr('Все сообщения ушли.') : everywhere ? tr('Таких диалогов нет.') : isSifted(sift) ? tr('Таких диалогов на этой вкладке нет.') : tab === 'waiting' && live ? tr('Всем ответили. Новые сообщения появятся здесь сами.') : tab === 'mine' ? tr('Вы пока не ведёте ни одного диалога. Возьмите любой из вкладки «Все».') : live ? tr('Здесь пока пусто.') : <>{tr('Ни один канал пока не подключён. Когда администратор подключит почту, WhatsApp, Телеграм или другой канал, сообщения клиентов появятся здесь.')} {settings && <Link className="link" href="/settings/channels">{tr('Открыть «Каналы»')}</Link>}</>}
            </p>
          )}
          {items.map((d) => <Item key={d.id} d={d} open={d.id === id} search={search} />)}
          {list.hasNextPage && <button type="button" className="link pad" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>{tr('Показать ещё')}</button>}
        </div>
      </section>
      {id ? <DialogView key={id} id={id} /> : <div className="inbox-none"><Empty title={tr('Выберите диалог')} text={tr('Здесь откроются переписка и то, что известно о клиенте.')} /></div>}
      {tuning && <HabitsDialog onClose={() => setTuning(false)} />}
      {pulling && <PullDialog places={pulls} onClose={() => setPulling(false)} />}
    </div>
  );
}
