// Главная кабинета: ближайшие записи, что можно создать и заявки. Здесь же создание заявки.
import { ArrowLeft, CalendarClock, ChevronRight, Plus } from 'lucide-react';
import { useState } from 'react';
import { Link, useLocation } from 'wouter';
import { locale, tr } from '@crm/shared/i18n';
import type { PortalBooking, PortalCard, PortalMe } from '@crm/shared/portal';
import type { ExternalPage } from '@crm/shared/runtime';
import { api, refresh, useGet, useSend } from '../../app/api';
import { useBrand } from '../../app/brand';
import { ConfirmButton, Loading, Segmented } from '../../ui/kit';
import { SlotTime } from '../../ui/slot';
import { StayDays } from '../../ui/stay';
import { say } from '../../ui/toast';
import { OuterForm } from '../tasks/External';

export const day = (at: string) => new Date(at).toLocaleDateString(locale(), { day: 'numeric', month: 'long', ...(new Date(at).getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) });
/** Номер заявки и дата. Номера администратор мог не показывать. */
export const numberOf = (r: Pick<PortalCard, 'no' | 'createdAt'>) => (r.no === null ? day(r.createdAt) : tr('№ {no} от {date}', { no: r.no, date: day(r.createdAt) }));
export const State = ({ r }: { r: Pick<PortalCard, 'state' | 'tone'> }) => (r.state ? <span className="portal-state" data-tone={r.tone}>{r.state}</span> : null);
export const Back = ({ to = '/portal', children }: { to?: string; children: string }) => <Link href={to} className="link portal-back"><ArrowLeft size={15} /> {children}</Link>;

/** Записи с отменой. links: из общего списка можно перейти в заявку. */
export function Bookings({ list, zone, links }: { list: (PortalBooking & { requestId?: string })[]; zone: string; links?: boolean }) {
  const cancel = useSend((id: string) => api.post(`/portal/bookings/${id}/cancel`), { refresh: ['/portal'], done: tr('Запись отменена') });
  return (
    <ul className="panel portal-bookings">
      {list.map((b) => (
        <li key={b.id}>
          <CalendarClock size={18} aria-hidden="true" />
          <div>
            <b>{b.days ? <StayDays {...b.days} /> : <SlotTime at={b.at} zone={zone} />}</b>
            <p>{[links && b.requestId ? <Link key="l" href={`/portal/requests/${b.requestId}`}>{b.name}</Link> : b.name, ...(b.who ? [b.who] : [])].map((x, i) => <span key={i}>{i > 0 && ', '}{x}</span>)}</p>
            {b.until && <small className="hint">{tr('Отменить можно до {time}', { time: new Date(b.until).toLocaleString(locale(), { timeZone: zone, day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }) })}</small>}
          </div>
          {b.cancel && <ConfirmButton className="btn small" title={tr('Отменить запись?')} text={tr('Это время сразу освободится, и его сможет занять другой человек.')} confirm={tr('Отменить запись')} disabled={cancel.isPending} onConfirm={() => cancel.mutate(b.id)}>{tr('Отменить')}</ConfirmButton>}
        </li>
      ))}
    </ul>
  );
}

function Rows({ closed, before, zone }: { closed: boolean; before: string; zone: string }) {
  const [next, setNext] = useState<string | null>(null);
  const { data, error, refetch } = useGet<{ items: PortalCard[]; more: boolean }>(`/portal/requests?closed=${closed ? 1 : 0}${before && `&before=${before}`}`, { refetchInterval: before ? false : 20_000 });
  if (error && !data) return <p className="hint">{error.message} <button type="button" className="link" onClick={() => void refetch()}>{tr('Повторить')}</button></p>;
  if (!data) return <Loading />;
  if (!data.items.length) return before ? null : <p className="portal-none">{closed ? tr('Закрытых заявок нет.') : tr('Открытых заявок нет.')}</p>;
  // То, что ждёт человека, стоит первым.
  const list = [...data.items].sort((a, b) => Number(b.tone === 'wait') - Number(a.tone === 'wait'));
  return (
    <>
      <ul className="panel portal-requests">
        {list.map((r) => (
          <li key={r.id}>
            <Link href={`/portal/requests/${r.id}`}>
              <span>
                <b>{r.name}</b>
                <small>{numberOf(r)}{r.owner && ` · ${r.owner}`}</small>
                {r.about && <small className="portal-about">{r.about}</small>}
                {r.booked && <small className="portal-about"><CalendarClock size={14} aria-hidden="true" /> {r.days ? <StayDays {...r.days} /> : <SlotTime at={r.booked} zone={zone} />}</small>}
              </span>
              {r.unread > 0 && <b className="nav-count" aria-label={tr('Новых ответов: {n}', { n: r.unread })}>{r.unread}</b>}
              <State r={r} />
              <ChevronRight size={17} aria-hidden="true" />
            </Link>
          </li>
        ))}
      </ul>
      {next ? <Rows closed={closed} before={next} zone={zone} /> : data.more && <button type="button" className="btn portal-more" onClick={() => setNext(data.items.at(-1)!.id)}>{tr('Показать ещё')}</button>}
    </>
  );
}

export function Home({ me }: { me: PortalMe }) {
  const brand = useBrand();
  const [closed, setClosed] = useState(false);
  const { data: booked = [] } = useGet<(PortalBooking & { requestId: string })[]>('/portal/bookings', { refetchInterval: 60_000 });
  const [only] = me.start;
  return (
    <>
      <header className="portal-title">
        <div>
          <h1>{me.title === brand.name ? tr('Личный кабинет') : me.title}</h1>
          {me.hello && <p className="hint portal-hello">{me.hello}</p>}
        </div>
        {me.start.length === 1 && <Link href={`/portal/new/${only.id}`} className="btn primary"><Plus size={16} /> {only.name}</Link>}
      </header>
      {me.start.length > 1 && (
        <section>
          <h2>{tr('Новая заявка')}</h2>
          <ul className="portal-start">{me.start.map((p) => <li key={p.id}><Link href={`/portal/new/${p.id}`}><Plus size={17} aria-hidden="true" /><span><b>{p.name}</b>{p.about && <small>{p.about}</small>}</span></Link></li>)}</ul>
        </section>
      )}
      {booked.length > 0 && <section><h2>{tr('Ближайшие записи')}</h2><Bookings list={booked} zone={me.timezone} links /></section>}
      <section>
        <div className="portal-bar">
          <h2>{tr('Заявки')}</h2>
          <Segmented label={tr('Какие заявки')} value={closed ? 'closed' : 'open'} options={[{ value: 'open', label: tr('Открытые') }, { value: 'closed', label: tr('Закрытые') }]} onChange={(v) => setClosed(v === 'closed')} />
        </div>
        <Rows key={String(closed)} closed={closed} before="" zone={me.timezone} />
      </section>
    </>
  );
}

export function NewRequest({ id }: { id: string }) {
  const [, go] = useLocation();
  const url = `/portal/processes/${id}`;
  // Обновлять открытую форму незачем: человек её заполняет.
  const { data: page, error } = useGet<ExternalPage>(url, { staleTime: Infinity, gcTime: 0, refetchOnWindowFocus: false, refetchOnReconnect: false });
  return (
    <div className="portal-narrow">
      <Back>{tr('Заявки')}</Back>
      {error ? <p className="portal-none">{error.message}</p> : !page ? <Loading /> : (
        <>
          <header className="portal-title"><div><h1>{page.title}</h1>{page.about && page.about !== page.title && <p className="hint portal-hello">{page.about}</p>}</div></header>
          <div className="portal-box"><OuterForm page={page} url={url} starts plain done={(r) => { void refresh('/portal'); say(tr('Заявка отправлена')); go(`/portal/requests/${(r as { id: string }).id}`, { replace: true }); }} /></div>
        </>
      )}
    </div>
  );
}
