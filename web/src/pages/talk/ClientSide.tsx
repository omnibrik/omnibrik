// Справа от переписки: кто клиент, его строка, адреса, заявки и действия с диалогом.
import { ArrowRightLeft, Link2, Unlink, UserPlus } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link, useLocation } from 'wouter';
import { isEmpty, type RowData } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import type { DialogDetail, InboxList, InboxSettings } from '@crm/shared/talk';
import { api, useGet, useSend } from '../../app/api';
import { useDirectory } from '../../app/session';
import { FieldsForm, FieldValue } from '../../ui/fields';
import { PickFrom, toSend, useInitial } from '../../ui/picks';
import { Dialog, Icon, IconButton, Picker } from '../../ui/kit';
import { StartDialog } from '../tasks/StartDialog';
import { useChannels } from './ClientChat';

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

function Pass({ d, onClose }: { d: DialogDetail; onClose: () => void }) {
  const dir = useDirectory();
  const [, go] = useLocation();
  const [to, setTo] = useState<string | null>(null);
  const pass = useSend((value: string | null) => {
    const [kind, id] = value?.split(':') ?? [];
    return api.post(`/inbox/${d.id}/pass`, { userId: kind === 'user' ? id : null, teamId: kind === 'team' ? id : null });
  }, { ...REFRESH, done: tr('Диалог передан'), onDone: () => { onClose(); go('/inbox'); } });
  const options = [
    ...dir.users.filter((u) => u.active && u.id !== d.assigneeId).map((u) => ({ value: `user:${u.id}`, label: u.name, hint: dir.team(u.teamId)?.name })),
    ...dir.teams.map((t) => ({ value: `team:${t.id}`, label: t.name, hint: tr('Команда: возьмёт любой') })),
  ];
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={tr('Передать диалог')} about={tr('Вместе с ним перейдёт вся переписка.')}>
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); if (to && !pass.isPending) pass.mutate(to); }}>
        <Picker label={tr('Кому')} placeholder={tr('Сотрудник или команда')} value={to ? [to] : []} options={options} onChange={([v]) => setTo(v ?? null)} />
        <div className="dialog-actions">
          {d.assigneeId && <button type="button" className="btn" disabled={pass.isPending} onClick={() => pass.mutate(null)}>{tr('Вернуть в общие')}</button>}
          <button type="submit" className="btn primary" disabled={!to || pass.isPending}>{tr('Передать')}</button>
        </div>
      </form>
    </Dialog>
  );
}

function Merge({ d, onClose }: { d: DialogDetail; onClose: () => void }) {
  const [text, setText] = useState('');
  const [other, setOther] = useState<string | null>(null);
  const found = useGet<InboxList>(`/inbox?tab=all&search=${encodeURIComponent(text)}`);
  const channels = useChannels();
  const merge = useSend(() => api.post(`/inbox/${d.id}/merge`, { dialogId: other }), { ...REFRESH, done: tr('Диалоги объединены'), onDone: onClose });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={tr('Это тот же человек')} about={tr('Выберите другой диалог этого клиента. Переписка станет общей, адреса потом можно разделить.')}>
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); if (other && !merge.isPending) merge.mutate(); }}>
        <Picker label={tr('Другой диалог')} placeholder={tr('Найдите диалог')} value={other ? [other] : []} onSearch={setText} loading={found.isFetching} onChange={([v]) => setOther(v ?? null)}
          options={(found.data?.items ?? []).filter((x) => x.id !== d.id).map((x) => ({ value: x.id, label: x.name, hint: x.channels.map(channels.name).join(', ') }))} />
        <div className="dialog-actions"><button type="submit" className="btn primary" disabled={!other || merge.isPending}>{tr('Объединить')}</button></div>
      </form>
    </Dialog>
  );
}

export function ClientSide({ d }: { d: DialogDetail }) {
  const dir = useDirectory();
  const channels = useChannels();
  const { data: settings } = useGet<InboxSettings>('/inbox/settings');
  const [dialog, setDialog] = useState<'link' | 'new' | 'pass' | 'merge' | null>(null);
  const [starting, setStarting] = useState<string | null>(null);
  const [, go] = useLocation();
  const make = useSend(() => api.post(`/inbox/${d.id}/row`, {}), { ...REFRESH, done: tr('Клиент создан') });
  const join = useSend((rowId: string) => api.post(`/inbox/${d.id}/row`, { rowId }), REFRESH);
  const cut = useSend(() => api.del(`/inbox/${d.id}/row`), REFRESH);
  const split = useSend((contactId: string) => api.post<{ id: string }>(`/inbox/${d.id}/split`, { contactId }), { ...REFRESH, done: tr('Адрес теперь в отдельном диалоге'), onDone: (r) => go(`/inbox/${r.id}`) });
  const processes = dir.processes.filter((p) => p.published && p.grant.start && !p.isBlock && (p.startKind === 'button' || p.startKind === 'client' || (p.startKind === 'row' && d.row)));
  const shown = d.row?.fields.filter((f) => !isEmpty(d.row!.data[f.id])).slice(0, 8) ?? [];
  const close = () => setDialog(null);
  return (
    <div className="client-side">
      <section>
        <h3>{tr('Клиент')}</h3>
        {d.row ? (
          <>
            <div className="client-row">
              {d.row.fields.length ? <Link href={`/bases/${d.row.baseId}?row=${d.row.id}`}>{d.row.title}</Link> : <span>{d.row.title}</span>}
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
              <Icon name={channels.icon(c.channel)} size={16} />
              <span>{channels.who(c) || channels.name(c.channel)}<small>{channels.name(c.channel)}{c.name && c.name !== channels.who(c) && `, ${c.name}`}</small></span>
              {d.contacts.length > 1 && <button type="button" className="link" disabled={split.isPending} onClick={() => split.mutate(c.id)}>{tr('Отделить')}</button>}
            </li>
          ))}
        </ul>
        <button type="button" className="link" onClick={() => setDialog('merge')}>{tr('Он же пишет из другого канала')}</button>
      </section>
      <section>
        <h3>{tr('Заявки')}</h3>
        {d.requests.length > 0 && <ul>{d.requests.map((r) => <li key={r.id}><Link href={`/requests/${r.id}?tab=client`}>{tr('№ {no}. {title}', { no: r.no, title: r.title })}</Link></li>)}</ul>}
        {processes.length > 0 ? <Picker label={tr('Создать заявку')} placeholder={tr('Создать заявку')} value={[]} options={processes.map((p) => ({ value: p.id, label: p.name }))} onChange={([v]) => v && setStarting(v)} /> : !d.requests.length && <p className="hint">{tr('Заявок нет, а запускать процессы ваша роль не может.')}</p>}
      </section>
      <button type="button" className="btn" onClick={() => setDialog('pass')}><ArrowRightLeft size={14} /> {tr('Передать диалог')}</button>
      {dialog === 'link' && <LinkRow d={d} baseId={settings!.baseId!} onClose={close} />}
      {dialog === 'new' && <NewClient d={d} errors={make.error?.fields ?? {}} onClose={close} />}
      {dialog === 'pass' && <Pass d={d} onClose={close} />}
      {dialog === 'merge' && <Merge d={d} onClose={close} />}
      {starting && <StartDialog processId={starting} rowId={dir.process(starting)?.startKind === 'row' ? d.row?.id : undefined} about={d.row ?? undefined} dialogId={d.id} open onOpenChange={() => setStarting(null)} />}
    </div>
  );
}
