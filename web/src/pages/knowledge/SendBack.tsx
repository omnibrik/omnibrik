// Вернуть автору: статья или объявление остаются у него черновиком, а он узнаёт, что поправить.
import { useState } from 'react';
import { tr } from '@crm/shared/i18n';
import { api, useSend } from '../../app/api';
import { Dialog } from '../../ui/kit';

export function SendBack({ url, about, refresh, onClose }: { url: string; about: string; refresh: string[]; onClose: () => void }) {
  const [comment, setComment] = useState('');
  const send = useSend(() => api.post(url, { comment }), { refresh, done: tr('Автор узнает, что поправить'), onDone: onClose });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={tr('Вернуть автору')} about={about}>
      <form className="form" onSubmit={(e) => { e.preventDefault(); if (!send.isPending && comment.trim()) send.mutate(); }}>
        <label className="input-field"><span>{tr('Что поправить')}</span><textarea className="input" rows={4} maxLength={1000} autoFocus value={comment} onChange={(e) => setComment(e.target.value)} /></label>
        <div className="dialog-actions"><button type="button" className="btn" onClick={onClose}>{tr('Отмена')}</button><button type="submit" className="btn primary" disabled={send.isPending || !comment.trim()}>{tr('Вернуть')}</button></div>
      </form>
    </Dialog>
  );
}
