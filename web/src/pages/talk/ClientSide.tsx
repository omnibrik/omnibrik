// Справа от переписки: кто клиент, его строка, адреса, заявки и действия с диалогом.
import { ArrowRightLeft, Combine, Link2, Unlink, UserPlus } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link, useLocation } from 'wouter';
import { isEmpty, type RowData } from '@crm/shared/fields';
import { mark, tr } from '@crm/shared/i18n';
import type { DialogDetail, InboxSettings } from '@crm/shared/talk';
import { api, useGet, useSend } from '../../app/api';
import { useDirectory } from '../../app/session';
import { FieldsForm, FieldValue } from '../../ui/fields';
import { PickFrom, toSend, useInitial } from '../../ui/picks';
import { Dialog, IconButton, Picker } from '../../ui/kit';
import { Contact } from '../bases/Contact';
import { StartDialog } from '../tasks/StartDialog';
import { Brand } from '../../ui/Brand';
import { useChannels } from './channels';
import { Linked, RowOver } from './Linked';
import { Merge } from './Merge';
import { Pass } from './Pass';
import { clock } from './parts';

const REFRESH = { refresh: ['/inbox'] };

function LinkRow({ d, baseId, onClose }: { d: DialogDetail; baseId: string; onClose: () => void }) {
  const [text, setText] = useState('');
  const [rowId, setRowId] = useState<string | null>(null);
  const found = useGet<{ id: string; title: string }[]>(`/bases/${baseId}/lookup?q=${encodeURIComponent(text)}`);
  const link = useSend(() => api.post(`/inbox/${d.id}/row`, { rowId }), { ...REFRESH, done: tr('Диалог связан с клиентом'), onDone: onClose });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={tr('Связать с клиентом')} about={tr('Выберите строку этого человека в базе клиентов.')}>
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); if (rowId && !link.isPending) link.mutate(); }}>
        <Picker label={tr('Клиент')} placeholder={tr('Найдите клиента')} value={rowId ? [rowId] : []} options={(found.data ?? []).map((r) => ({ value: r.id, label: r.title }))} onSearch={setText} loading={found.isFetching} onChange={([v]) => setRowId(v ?? null)} />
        <div className="dialog-actions"><button type="submit" className="btn primary" disabled={!rowId || link.isPending}>{tr('Связать')}</button></div>
      </form>
    </Dialog>
  );
}

/** Открывается, только если имени и адреса мало: в базе есть другие обязательные поля. */
function NewClient({ d, errors, onClose }: { d: DialogDetail; errors: Record<string, string>; onClose: () => void }) {
  const base = useDirectory().base(d.newRow!.baseId);
  const [first] = useState(useInitial(base?.fields ?? []));
  const [data, setData] = useState<RowData>({ ...first, ...d.newRow!.data });
  const make = useSend(() => api.post(`/inbox/${d.id}/row`, { data: toSend(data, first) }), { ...REFRESH, done: tr('Клиент создан'), onDone: onClose });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={tr('Новый клиент')} about={tr('В базе клиентов есть ещё обязательные поля.')}>
      <form noValidate onSubmit={(e: FormEvent) => { e.preventDefault(); if (!make.isPending) make.mutate(); }}>
        <PickFrom value={{ url: `/bases/${d.newRow!.baseId}/pick` }}><FieldsForm fields={base?.fields ?? []} values={data} onChange={setData} errors={make.error?.fields ?? errors} /></PickFrom>
        <div className="dialog-actions"><button type="submit" className="btn primary" disabled={make.isPending}>{tr('Создать клиента')}</button></div>
      </form>
    </Dialog>
  );
}

/** Состояние заявки одним словом. Работающую не подписываем: их большинство. */
const STATUS: Record<string, string> = { done: mark('Закончена'), failed: mark('Отказ'), cancelled: mark('Отменена'), error: mark('Остановлена ошибкой') };
const FEW = 5;
/** Один и тот же телефон бывает записан с пробелами и без. */
const digits = (x: string) => x.replace(/\D/g, '');

export function ClientSide({ d }: { d: DialogDetail }) {
  const dir = useDirectory();
  const channels = useChannels();
  const { data: settings } = useGet<InboxSettings>('/inbox/settings');
  const [dialog, setDialog] = useState<'link' | 'new' | 'pass' | 'merge' | 'card' | null>(null);
  /** Диалог, который система считает диалогом того же клиента. */
  const [twin, setTwin] = useState<string | undefined>();
  const [allRequests, setAllRequests] = useState(false);
  const [starting, setStarting] = useState<string | null>(null);
  const [, go] = useLocation();
  const make = useSend(() => api.post(`/inbox/${d.id}/row`, {}), { ...REFRESH, done: tr('Клиент создан') });
  const join = useSend((rowId: string) => api.post(`/inbox/${d.id}/row`, { rowId }), REFRESH);
  const cut = useSend(() => api.del(`/inbox/${d.id}/row`), REFRESH);
  const split = useSend((contactId: string) => api.post<{ id: string }>(`/inbox/${d.id}/split`, { contactId }), { ...REFRESH, done: tr('Адрес теперь в отдельном диалоге'), onDone: (r) => go(`/inbox/${r.id}`) });
  const processes = dir.processes.filter((p) => p.published && p.grant.start && !p.isBlock && (p.startKind === 'button' || p.startKind === 'client' || (p.startKind === 'row' && d.row)));
  const shown = d.row?.fields.filter((f) => !isEmpty(d.row!.data[f.id])).slice(0, 8) ?? [];
  const close = () => { setDialog(null); setTwin(undefined); };
  const requests = allRequests ? d.requests : d.requests.slice(0, FEW);
  return (
    <div className="client-side">
      <section>
        <h3>{tr('Клиент')}</h3>
        {d.row ? (
          <>
            <div className="client-row">
              {d.row.fields.length ? <button type="button" className="client-open" onClick={() => setDialog('card')}>{d.row.title}</button> : <span>{d.row.title}</span>}
              <IconButton label={tr('Отвязать от клиента')} side="left" disabled={cut.isPending} onClick={() => cut.mutate()}><Unlink size={16} /></IconButton>
            </div>
            {shown.length > 0 && <dl>{shown.map((f) => <div key={f.id}><dt>{f.name}</dt><dd><FieldValue field={f} value={d.row!.data[f.id]} labels={d.row!.labels} data={d.row!.data} /></dd></div>)}</dl>}
          </>
        ) : (
          <>
            <p className="hint">{settings && !settings.baseId ? tr('База клиентов ещё не выбрана, её выбирают в настройках «Входящих».') : tr('Этого человека ещё нет в базе или диалог с ним не связан.')}</p>
            {d.similar.map((r) => <button key={r.id} type="button" className="btn small" disabled={join.isPending} onClick={() => join.mutate(r.id)}><Link2 size={14} /> {tr('Это {name}', { name: r.title })}</button>)}
            <div className="row wrap">
              {settings?.baseId && dir.base(settings.baseId) && <button type="button" className="btn small" onClick={() => setDialog('link')}><Link2 size={14} /> {tr('Найти в базе')}</button>}
              {d.newRow && <button type="button" className="btn small" disabled={make.isPending} onClick={() => make.mutate(undefined, { onError: (e) => { if (Object.keys(e.fields).length) setDialog('new'); } })}><UserPlus size={14} /> {tr('Создать клиента')}</button>}
            </div>
          </>
        )}
      </section>
      <section>
        <h3>{tr('Откуда пишет')}</h3>
        <ul>
          {d.contacts.map((c) => (
            <li key={c.id}>
              <Brand channel={c.channel} icon={channels.icon(c.channel)} size={20} />
              <span>{channels.who(c) || channels.title(c.channel)}<small>{[channels.place(c.channel, c.account), c.name !== channels.who(c) && c.name, c.phone && !digits(channels.who(c)).includes(digits(c.phone)) && c.phone].filter(Boolean).join(', ')}</small></span>
              {d.contacts.length > 1 && <button type="button" className="link" disabled={split.isPending} onClick={() => split.mutate(c.id)}>{tr('Отделить')}</button>}
            </li>
          ))}
        </ul>
        {d.row && <Contact rowId={d.row.id} title={d.row.title} other />}
        {d.twins.map((x) => (
          <div key={x.id} className="client-twin">
            <Link href={`/inbox/${x.id}`}>{tr('Ещё диалог: {name}', { name: x.name })}<small>{[...channels.ways(x).map((w) => w.title), clock(x.lastAt)].join(', ')}</small></Link>
            {x.joins && <button type="button" className="btn small" onClick={() => { setTwin(x.id); setDialog('merge'); }}><Combine size={14} /> {tr('Объединить')}</button>}
          </div>
        ))}
        <button type="button" className="link" onClick={() => setDialog('merge')}>{tr('Он же пишет из другого канала')}</button>
      </section>
      <section>
        <h3>{tr('Заявки')}</h3>
        {requests.length > 0 && <ul>{requests.map((r) => <li key={r.id}><Link href={`/requests/${r.id}?tab=client`}>{tr('№ {no}. {title}', { no: r.no, title: r.title })}{STATUS[r.status] && <small>{tr(STATUS[r.status])}</small>}</Link></li>)}</ul>}
        {requests.length < d.requests.length && <button type="button" className="link" onClick={() => setAllRequests(true)}>{tr('Показать все: {n}', { n: d.requests.length })}</button>}
        {processes.length > 0 ? <Picker label={tr('Создать заявку')} placeholder={tr('Создать заявку')} value={[]} options={processes.map((p) => ({ value: p.id, label: p.name }))} onChange={([v]) => v && setStarting(v)} /> : !d.requests.length && <p className="hint">{tr('Заявок нет, а запускать процессы ваша роль не может.')}</p>}
      </section>
      {d.row && <Linked key={d.row.id} dialogId={d.id} rowId={d.row.id} />}
      <button type="button" className="btn" onClick={() => setDialog('pass')}><ArrowRightLeft size={14} /> {tr('Передать диалог')}</button>
      {dialog === 'link' && <LinkRow d={d} baseId={settings!.baseId!} onClose={close} />}
      {dialog === 'new' && <NewClient d={d} errors={make.error?.fields ?? {}} onClose={close} />}
      {dialog === 'pass' && <Pass d={d} onClose={close} />}
      {dialog === 'merge' && <Merge d={d} with={twin} onClose={close} />}
      {dialog === 'card' && d.row && <RowOver baseId={d.row.baseId} rowId={d.row.id} onClose={close} />}
      {starting && <StartDialog processId={starting} rowId={dir.process(starting)?.startKind === 'row' ? d.row?.id : undefined} about={d.row ?? undefined} dialogId={d.id} open onOpenChange={() => setStarting(null)} />}
    </div>
  );
}
