// Рядом с временным паролем: послать новому сотруднику адрес системы и логин.
import { useState, type FormEvent } from 'react';
import { tr } from '@crm/shared/i18n';
import type { MyMail } from '@crm/shared/mail';
import { api, useGet, useSend } from '../../../app/api';
import './mail.css';

export function Invite({ login }: { login: string }) {
  const { data } = useGet<MyMail>('/mail/mine');
  const [address, setAddress] = useState('');
  const send = useSend(() => api.post('/mail/invite', { login, address }));
  if (!data?.ready) return null;
  return (
    <form className="mail mail-invite" onSubmit={(e: FormEvent) => { e.preventDefault(); if (!send.isPending) send.mutate(); }}>
      <label className="input-field">
        <span>{tr('Отправить приглашение на почту')}</span>
        <input className="input" type="email" required placeholder="anna@example.com" value={address} onChange={(e) => { setAddress(e.target.value); send.reset(); }} aria-invalid={!!send.error || undefined} />
        <small className="hint">{tr('В письме будут адрес системы и логин. Пароля в нём нет, его передайте сами.')}</small>
      </label>
      {send.error && <p className="form-error" role="alert">{send.error.fields.address ?? send.error.message}</p>}
      {send.isSuccess ? <p role="status">{tr('Приглашение отправлено на {address}', { address })}</p> : <button className="btn" disabled={send.isPending || !address.trim()}>{send.isPending ? tr('Отправляем…') : tr('Отправить приглашение')}</button>}
    </form>
  );
}
