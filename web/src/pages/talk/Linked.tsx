// Карточка клиента и его сделки рядом с перепиской: открываются поверх неё, а набранный ответ остаётся на месте.
import { Plus } from 'lucide-react';
import { Suspense, useEffect, useState } from 'react';
import { tr } from '@crm/shared/i18n';
import type { RowData } from '@crm/shared/fields';
import type { LinkedBase } from '@crm/shared/talk';
import { refresh, useGet } from '../../app/api';
import { Icon, IconButton, Pill } from '../../ui/kit';
import { part } from '../../ui/part';
import { say } from '../../ui/toast';
import { useBase } from '../bases/data';

const RowCard = part(() => import('../bases/RowCard'), 'RowCard');
const CreateRowDialog = part(() => import('../bases/BasePage'), 'CreateRowDialog');

/** rowId: открыть строку, start: завести новую. */
export function RowOver({ baseId, rowId, start, onClose }: { baseId: string; rowId?: string; start?: RowData; onClose: () => void }) {
  const { data: base, error } = useBase(baseId);
  useEffect(() => { if (error) { say(error.message); onClose(); } }, [error]);
  if (!base) return null;
  const close = () => { onClose(); void refresh('/inbox'); };
  return <Suspense fallback={null}>{rowId ? <RowCard id={rowId} base={base} onClose={close} /> : <CreateRowDialog base={base} start={start ?? {}} onClose={close} />}</Suspense>;
}

export function Linked({ dialogId, rowId }: { dialogId: string; rowId: string }) {
  const { data } = useGet<LinkedBase[]>(`/inbox/${dialogId}/linked`);
  const [open, setOpen] = useState<{ baseId: string; rowId?: string; start?: RowData } | null>(null);
  return (
    <>
      {data?.map((b) => (
        <section key={`${b.baseId}:${b.field}`}>
          <div className="client-row"><h3><Icon name={b.icon} size={15} /> {b.name}</h3>{b.create && <IconButton label={tr('Добавить в «{name}»', { name: b.name })} side="left" onClick={() => setOpen({ baseId: b.baseId, start: { [b.field]: [rowId] } })}><Plus size={16} /></IconButton>}</div>
          {b.rows.length > 0 ? <ul>{b.rows.map((r) => <li key={r.id}><button type="button" className="client-open" onClick={() => setOpen({ baseId: b.baseId, rowId: r.id })}>{r.title}</button>{r.status && <Pill color={r.status.color}>{r.status.text}</Pill>}</li>)}</ul> : <p className="hint">{tr('Пока ничего нет.')}</p>}
          {b.more && <p className="hint">{tr('Здесь последние {n}. Остальные в базе.', { n: b.rows.length })}</p>}
        </section>
      ))}
      {open && <RowOver {...open} onClose={() => setOpen(null)} />}
    </>
  );
}
