// «Написать» из карточки: сообщение уходит по каналу строки, а адрес сотрудник не видит.
import '../talk/talk.css';
import { MessageCircle } from 'lucide-react';
import { useState } from 'react';
import { useLocation } from 'wouter';
import { tr } from '@crm/shared/i18n';
import type { RowContact } from '@crm/shared/talk';
import { api, useGet, useSend } from '../../app/api';
import { Dialog, Segmented, Select } from '../../ui/kit';
import { useChannels } from '../talk/channels';
import { Count, isLong } from '../talk/parts';
import { TemplateForm, type PickedTemplate } from '../talk/TemplateForm';

/** other: диалог с клиентом уже есть, и кнопка нужна, только чтобы написать ему с другого нашего номера. */
export function Contact({ rowId, title, other }: { rowId: string; title: string; other?: boolean }) {
  const [, go] = useLocation();
  const url = `/rows/${rowId}/contact`;
  const { data } = useGet<RowContact>(url);
  const channels = useChannels();
  const [open, setOpen] = useState(false);
  const [way, setWay] = useState<string | null>(null);
  const [text, setText] = useState('');
  const send = useSend((body: { text?: string; template?: PickedTemplate; channel: string; account: string }) => api.post<{ dialogId: string }>(url, body), { refresh: ['/inbox', url], onDone: (r) => { setOpen(false); setText(''); go(`/inbox/${r.dialogId}`); } });
  if (!data || (other ? !data.channels.length : !data.dialogId && !data.channels.length)) return null;
  const key = (c: RowContact['channels'][number]) => `${c.id}|${c.account}`;
  const options = data.channels.map((c) => ({ value: key(c), label: channels.place(c.id, c.accountName) }));
  // Отсюда первым сейчас не написать, а с другого номера можно: предлагаем сразу его.
  const picked = data.channels.find((c) => key(c) === way) ?? data.channels.find((c) => !c.wait) ?? data.channels[0];
  const to = picked && { channel: picked.id, account: picked.account };
  const max = picked && channels.find(picked.id)?.limits.text;
  // Диалог есть, а писать с другого номера неоткуда: выбирать не из чего.
  const pick = picked && (options.length > 3 ? <Select label={tr('С какого номера или аккаунта')} value={key(picked)} options={options} onChange={setWay} /> : <Segmented label={tr('Канал')} value={key(picked)} onChange={setWay} options={options} />);
  return (
    <>
      {other ? <button type="button" className="link" onClick={() => setOpen(true)}>{tr('Написать первыми с другого номера или аккаунта')}</button>
        : <button type="button" className="btn small" onClick={() => (data.dialogId ? go(`/inbox/${data.dialogId}`) : setOpen(true))}><MessageCircle size={14} /> {tr('Написать')}</button>}
      <Dialog open={open} onOpenChange={setOpen} title={tr('Написать клиенту')} about={title}>
        {picked?.template ? (
          <div className="form">
            {data.channels.length > 1 && pick}
            <p className="hint">{tr('Клиент ещё не писал сюда: первым уйдёт только одобренный шаблон')}</p>
            <TemplateForm key={key(picked)} query={to!} onSend={(template) => send.mutateAsync({ ...to!, template })} />
          </div>
        ) : picked && (
          <form className="form" onSubmit={(e) => { e.preventDefault(); if (text.trim() && !isLong(text, max) && !send.isPending && !picked.wait) send.mutate({ ...to!, text }); }}>
            {data.channels.length > 1 && pick}
            <label className="input-field">
              <span>{tr('Сообщение')}</span>
              <textarea className="input talk-first" rows={4} autoFocus value={text} onChange={(e) => setText(e.target.value)} />
              <Count text={text} max={max} />
              {data.channels.length === 1 && <small className="hint">{tr('Уйдёт через {channel}', { channel: options[0].label })}</small>}
              {!picked.wait && channels.find(picked.id)?.oneByOne && <small className="hint">{tr('Вы пишете первыми. Пишите только тем, кто вас ждёт: за одинаковые сообщения незнакомым людям сервис блокирует аккаунт')}</small>}
            </label>
            {picked.wait && <p className="hint" role="status">{picked.wait}</p>}
            {send.error && Object.keys(send.error.fields).length > 0 && <p className="form-error" role="alert">{send.error.message}</p>}
            <div className="dialog-actions">
              <button type="button" className="btn" onClick={() => setOpen(false)}>{tr('Отмена')}</button>
              <button type="submit" className="btn primary" disabled={!text.trim() || isLong(text, max) || send.isPending || !!picked.wait}>{tr('Отправить')}</button>
            </div>
          </form>
        )}
      </Dialog>
    </>
  );
}
