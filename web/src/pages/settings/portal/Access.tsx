// Кнопка «Кабинет клиента» в карточке строки: пригласить, скопировать ссылку, закрыть доступ. В других базах и при выключенном кабинете её нет.
import { IdCard } from 'lucide-react';
import { useState } from 'react';
import { tr } from '@crm/shared/i18n';
import type { PortalAccess } from '@crm/shared/portal';
import { api, useGet, useSend } from '../../../app/api';
import { ConfirmButton, Dialog } from '../../../ui/kit';
import { Copy, when } from '../api/parts';
import './portal.css';

export function AccessButton({ rowId, title }: { rowId: string; title: string }) {
  const { data } = useGet<PortalAccess>(`/portal-clients/${rowId}`, { staleTime: 60_000 });
  const [open, setOpen] = useState(false);
  const refresh = ['/portal-clients'];
  const invite = useSend((mail: boolean) => api.post(`/portal-clients/${rowId}/invite`, { mail }), { refresh, done: tr('Доступ открыт') });
  const look = useSend(() => api.post<{ url: string }>('/settings/portal/preview', { rowId }), { onDone: (r) => location.assign(r.url) });
  const close = useSend(() => api.post(`/portal-clients/${rowId}/close`), { refresh, done: tr('Доступ закрыт') });
  if (!data?.shown) return null;
  const busy = invite.isPending || close.isPending;
  const inside = data.state === 'active' || data.state === 'invited';
  const text = data.state === 'active' ? tr('Клиент пользуется кабинетом. Последний раз заходил {time}.', { time: when(data.seenAt!) }) : data.state === 'invited' ? tr('Клиент приглашён, но ещё не заходил.') : data.state === 'closed' ? tr('Доступ закрыт: войти этот клиент не может.') : tr('Этот клиент в кабинет ещё не заходил.');
  return (
    <>
      <button type="button" className="btn small" onClick={() => setOpen(true)}><IdCard size={14} /> {tr('Кабинет клиента')}</button>
      <Dialog open={open} onOpenChange={setOpen} title={tr('Кабинет клиента')} about={title}>
        <p>{text}</p>
        {inside && <div className="ps-url"><code>{data.link}</code><Copy text={data.link} label={tr('Скопировать ссылку')} /></div>}
        {data.look && <button type="button" className="btn fit" disabled={look.isPending} onClick={() => look.mutate()}>{tr('Посмотреть глазами клиента')}</button>}
        {inside && <p className="hint">{tr('Ссылка у всех одна. Клиент вводит свою почту или телефон, и система присылает код.')}</p>}
        {(invite.error ?? close.error) && <p className="form-error" role="alert">{(invite.error ?? close.error)!.message}</p>}
        {data.edit ? (
          <div className="dialog-actions">
            {inside && <ConfirmButton title={tr('Закрыть доступ в кабинет?')} text={tr('Клиент сразу выйдет и войти снова не сможет. Его заявки и переписка останутся.')} confirm={tr('Закрыть доступ')} disabled={busy} onConfirm={() => close.mutate()}>{tr('Закрыть доступ')}</ConfirmButton>}
            {!inside && <button type="button" className={data.email ? 'btn' : 'btn primary'} disabled={busy} onClick={() => invite.mutate(false)}>{tr('Открыть доступ без письма')}</button>}
            {data.email && data.state !== 'active' && <button type="button" className="btn primary" disabled={busy} onClick={() => invite.mutate(true)}>{data.state === 'invited' ? tr('Отправить письмо ещё раз') : tr('Пригласить письмом')}</button>}
          </div>
        ) : <p className="hint">{tr('Открывать и закрывать доступ вам не разрешено. Об этом можно попросить администратора.')}</p>}
      </Dialog>
    </>
  );
}
