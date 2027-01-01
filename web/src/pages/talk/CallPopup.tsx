// Карточка звонящего: появляется у тех, кому звонят, и уходит вместе со звонком.
import './talk.css';
import { PhoneIncoming, PhoneOutgoing, X } from 'lucide-react';
import { useEffect } from 'react';
import { Link } from 'wouter';

import { isEmpty } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import type { Call, ClientRow } from '@crm/shared/talk';
import { useGet } from '../../app/api';
import { FieldValue } from '../../ui/fields';
import { IconButton } from '../../ui/kit';
import { hideCall, useCall } from './call';

interface CallView {
  id: string;
  /** null: диалог сотруднику не открыт. */
  dialogId: string | null;
  name: string;
  address: string;
  incoming: boolean;
  call: Call;
  row: ClientRow | null;
  /** Строки с таким номером, если канал не подтвердил, что звонят действительно с него. */
  similar: { id: string; title: string }[];
}

function Popup({ id }: { id: string }) {
  const { data: c, error } = useGet<CallView>(`/inbox/calls/${id}`);
  const over = !!error || c?.call.state === 'ended';
  useEffect(() => {
    if (!over) return;
    const t = setTimeout(hideCall, error ? 0 : 5000);
    return () => clearTimeout(t);
  }, [over, error]);
  if (!c) return null;
  const I = c.incoming ? PhoneIncoming : PhoneOutgoing;
  const fields = c.row?.fields.filter((f) => !isEmpty(c.row!.data[f.id])).slice(0, 4) ?? [];
  return (
    <aside className="call-pop" role="status" aria-label={tr('Звонок')}>
      <header>
        <I size={18} />
        <span>{c.call.state === 'ended' ? (c.call.unsure ? tr('Звонок. Чем закончился, неизвестно') : c.call.missed ? tr('Пропущенный звонок') : tr('Звонок закончен')) : c.call.state === 'talk' ? tr('Идёт разговор') : c.incoming ? tr('Звонит клиент') : tr('Звоним клиенту')}</span>
        <IconButton label={tr('Скрыть')} side="left" onClick={hideCall}><X size={16} /></IconButton>
      </header>
      <b>{c.row?.title ?? c.name}</b>
      {c.address !== (c.row?.title ?? c.name) && <span>{c.address}</span>}
      {fields.length > 0 && <dl>{fields.map((f) => <div key={f.id}><dt>{f.name}</dt><dd><FieldValue field={f} value={c.row!.data[f.id]} labels={c.row!.labels} data={c.row!.data} plain /></dd></div>)}</dl>}
      {!c.row && <p className="hint">{c.similar.length ? tr('Похоже, это {names}', { names: c.similar.map((r) => r.title).join(', ') }) : tr('В базе клиентов этого номера нет.')}</p>}
      {c.dialogId && <Link href={`/inbox/${c.dialogId}`} className="btn" onClick={hideCall}>{tr('Открыть клиента')}</Link>}
    </aside>
  );
}
export function CallPopup() {
  const id = useCall((s) => s.id);
  return id ? <Popup key={id} id={id} /> : null;
}
