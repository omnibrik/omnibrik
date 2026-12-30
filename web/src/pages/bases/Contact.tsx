// «Написать» из карточки: сообщение уходит по каналу строки, а адрес сотрудник не видит.
import { MessageCircle } from 'lucide-react';
import { useState } from 'react';
import { useLocation } from 'wouter';
import { tr } from '@crm/shared/i18n';
import { api, useGet, useSend } from '../../app/api';
import { Dialog, Segmented } from '../../ui/kit';

interface Ways { channels: { id: string; name: string; icon: string }[]; dialogId: string | null }

export function Contact({ rowId, title }: { rowId: string; title: string }) {
  const [, go] = useLocation();
  const url = `/rows/${rowId}/contact`;
  const { data } = useGet<Ways>(url);
  const [open, setOpen] = useState(false);
  const [channel, setChannel] = useState<string | null>(null);
  const [text, setText] = useState('');
  const send = useSend((body: object) => api.post<{ dialogId: string }>(url, body), { refresh: ['/inbox', url], done: tr('Сообщение отправлено'), onDone: (r) => { setOpen(false); go(`/inbox/${r.dialogId}`); } });
  if (!data || (!data.dialogId && !data.channels.length)) return null;
  const picked = channel ?? data.channels[0]?.id;
  return (
    <>
      <button type="button" className="btn small" onClick={() => (data.dialogId ? go(`/inbox/${data.dialogId}`) : setOpen(true))}><MessageCircle size={14} /> {tr('Написать')}</button>
      <Dialog open={open} onOpenChange={setOpen} title={tr('Написать клиенту')} about={title}>
        <form className="form" onSubmit={(e) => { e.preventDefault(); if (text.trim() && !send.isPending) send.mutate({ channel: picked, text }); }}>
          {data.channels.length > 1 && <Segmented label={tr('Канал')} value={picked} onChange={setChannel} options={data.channels.map((c) => ({ value: c.id, label: c.name }))} />}
          <label className="input-field">
            <span>{tr('Сообщение')}</span>
            <textarea className="input" rows={4} autoFocus value={text} onChange={(e) => setText(e.target.value)} />
            {data.channels.length === 1 && <small className="hint">{tr('Уйдёт через {channel}', { channel: data.channels[0].name })}</small>}
          </label>
          {send.error && Object.keys(send.error.fields).length > 0 && <p className="form-error" role="alert">{send.error.message}</p>}
          <div className="dialog-actions">
            <button type="button" className="btn" onClick={() => setOpen(false)}>{tr('Отмена')}</button>
            <button type="submit" className="btn primary" disabled={!text.trim() || send.isPending}>{tr('Отправить')}</button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
