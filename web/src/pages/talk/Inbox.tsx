// «Входящие»: все диалоги с клиентами из всех каналов.
import { ArrowLeft, Info, Search, Settings2 } from 'lucide-react';
import { useDeferredValue, useState } from 'react';
import { Link, useLocation } from 'wouter';
import { tr } from '@crm/shared/i18n';
import type { ClientMessage, DialogCard, DialogDetail, InboxList } from '@crm/shared/talk';
import { api, useGet, useSend } from '../../app/api';
import { useCan, useDirectory, useMe } from '../../app/session';
import { Dialog, Empty, Icon, IconButton, Loading, Segmented } from '../../ui/kit';
import { ClientChat, useChannels } from './ClientChat';
import { ClientSide } from './ClientSide';
import { clock } from './parts';

type Tab = 'waiting' | 'mine' | 'all' | 'closed';

function Item({ d, open }: { d: DialogCard; open: boolean }) {
  const dir = useDirectory();
  const channels = useChannels();
  const me = useMe();
  return (
    <Link href={`/inbox/${d.id}`} className="inbox-item" aria-current={open ? 'true' : undefined}>
      <span className="inbox-top"><b>{d.name}</b><time dateTime={d.lastAt}>{clock(d.lastAt)}</time></span>
      <span className="inbox-text">{d.lastOut && `${tr('Вы')}: `}{d.lastText}</span>
      <span className="inbox-foot">
        {d.channels.map((c) => <span key={c} title={channels.name(c)}><Icon name={channels.icon(c)} size={14} /> {channels.name(c)}</span>)}
        <span>{d.assigneeId ? (d.assigneeId === me.id ? tr('Ваш') : dir.user(d.assigneeId)?.name) : tr('Никто не взял')}</span>
        {d.waitingSince && !d.closed && <span className="inbox-wait">{tr('Ждёт ответа')}</span>}
      </span>
    </Link>
  );
}

function DialogView({ id }: { id: string }) {
  const [, go] = useLocation();
  const d = useDirectory();
  const me = useMe();
  const { data, error } = useGet<DialogDetail>(`/inbox/${id}`);
  const [old, setOld] = useState<{ list: ClientMessage[]; more: boolean } | null>(null);
  const [side, setSide] = useState(false);
  const refreshAll = { refresh: ['/inbox'] };
  const take = useSend(() => api.post(`/inbox/${id}/take`), { ...refreshAll, done: tr('Диалог ваш') });
  const close = useSend((path: 'close' | 'reopen') => api.post(`/inbox/${id}/${path}`), refreshAll);
  const messages = data ? [...(old?.list ?? []).filter((m) => !data.messages.some((x) => x.id === m.id)), ...data.messages] : [];
  const earlier = useSend(() => api.get<{ messages: ClientMessage[]; more: boolean }>(`/inbox/${id}/messages?before=${messages[0].id}`), { onDone: (r) => setOld((o) => ({ list: [...r.messages, ...(o?.list ?? [])], more: r.more })) });
  if (error) return <Empty title={tr('Диалог недоступен')} text={error.message}><Link href="/inbox" className="btn">{tr('Ко всем диалогам')}</Link></Empty>;
  if (!data) return <Loading />;
  const who = data.assigneeId === me.id ? tr('Ведёте вы') : data.assigneeId ? tr('Ведёт {name}', { name: d.user(data.assigneeId)?.name ?? '…' }) : data.teamId ? tr('Для команды «{name}»', { name: d.team(data.teamId)?.name ?? '…' }) : tr('Никто не взял');
  return (
    <>
      <section className="inbox-chat" aria-label={data.name}>
        <header>
          <span className="inbox-back"><IconButton label={tr('Ко всем диалогам')} onClick={() => go('/inbox')}><ArrowLeft size={18} /></IconButton></span>
          <div><h2>{data.row?.title ?? data.name}</h2><small className="hint">{data.closed ? tr('Диалог закрыт') : who}</small></div>
          <span className="inbox-acts">
            {!data.assigneeId && !data.closed && <button type="button" className="btn" disabled={take.isPending} onClick={() => take.mutate()}>{tr('Взять себе')}</button>}
            <button type="button" className="btn" disabled={close.isPending} onClick={() => close.mutate(data.closed ? 'reopen' : 'close')}>{data.closed ? tr('Открыть снова') : tr('Закрыть')}</button>
          </span>
          <span className="inbox-info"><IconButton label={tr('О клиенте')} onClick={() => setSide(true)}><Info size={18} /></IconButton></span>
        </header>
        <ClientChat id={id} url={`/inbox/${id}/messages`} target={{ dialogId: id }} contacts={data.contacts} messages={messages} replyVia={data.replyVia} canWrite main empty={tr('Сообщений ещё нет.')}
          more={(old ? old.more : data.more) && <button type="button" className="link" disabled={earlier.isPending} onClick={() => earlier.mutate()}>{tr('Показать раньше')}</button>} />
      </section>
      <aside className="inbox-side"><ClientSide d={data} /></aside>
      <Dialog side open={side} onOpenChange={setSide} title={tr('О клиенте')}><ClientSide d={data} /></Dialog>
    </>
  );
}

export function Inbox({ id }: { id?: string }) {
  const [tab, setTab] = useState<Tab>('waiting');
  const [text, setText] = useState('');
  const search = useDeferredValue(text.trim());
  const [more, setMore] = useState(0);
  const settings = useCan('settings');
  const channels = useChannels();
  const { data, error } = useGet<InboxList>(`/inbox?tab=${tab}&search=${encodeURIComponent(search)}`, { placeholderData: (old) => old });
  const next = useGet<InboxList>(more ? `/inbox?tab=${tab}&search=${encodeURIComponent(search)}&offset=${more}` : null);
  const items = [...(data?.items ?? []), ...(next.data?.items ?? []).filter((x) => !data?.items.some((y) => y.id === x.id))];
  const live = channels.list.some((c) => c.sends);
  return (
    <div className="inbox" data-open={id ? '' : undefined}>
      <section className="inbox-list" aria-label={tr('Диалоги')}>
        <header>
          <h1>{tr('Входящие')}</h1>
          {settings && <Link href="/inbox/settings" className="icon-btn" aria-label={tr('Настройки входящих')} title={tr('Настройки входящих')}><Settings2 size={18} /></Link>}
        </header>
        <label className="inbox-search"><Search size={16} /><input className="input" type="search" aria-label={tr('Найти диалог')} placeholder={tr('Имя, адрес или слово из переписки')} value={text} onChange={(e) => { setText(e.target.value); setMore(0); }} /></label>
        <Segmented label={tr('Какие диалоги')} value={tab} onChange={(t) => { setTab(t); setMore(0); }}
          options={[{ value: 'waiting', label: data?.waiting ? tr('Без ответа, {n}', { n: data.waiting }) : tr('Без ответа') }, { value: 'mine', label: tr('Мои') }, { value: 'all', label: tr('Все') }, { value: 'closed', label: tr('Закрытые') }]} />
        <div className="inbox-items">
          {error && <p className="hint pad">{error.message}</p>}
          {!data && !error && <Loading />}
          {data && !items.length && (
            <p className="hint pad">
              {search ? tr('Ничего не нашлось.') : tab === 'waiting' && live ? tr('Всем ответили. Новые сообщения появятся здесь сами.') : tab === 'mine' ? tr('Вы пока не ведёте ни одного диалога. Возьмите любой из вкладки «Все».') : live ? tr('Здесь пока пусто.') : tr('Каналы ещё не подключены. Когда администратор подключит почту, Телеграм или другой мессенджер, сообщения клиентов появятся здесь.')}
            </p>
          )}
          {items.map((d) => <Item key={d.id} d={d} open={d.id === id} />)}
          {(more ? next.data?.more : data?.more) && <button type="button" className="link pad" onClick={() => setMore(items.length)}>{tr('Показать ещё')}</button>}
        </div>
      </section>
      {id ? <DialogView key={id} id={id} /> : <div className="inbox-none"><Empty title={tr('Выберите диалог')} text={tr('Справа откроются переписка и то, что известно о клиенте.')} /></div>}
    </div>
  );
}
