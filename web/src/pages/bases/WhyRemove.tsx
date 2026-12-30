// Причина удаления строки. Спрашивается, только если так решила компания.
import { useState } from 'react';
import { tr } from '@crm/shared/i18n';
import { Dialog } from '../../ui/kit';

export function WhyRemove({ n, busy, onClose, onRemove }: { n: number; busy: boolean; onClose: () => void; onRemove: (reason: string) => void }) {
  const [reason, setReason] = useState('');
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={n === 1 ? tr('Удалить строку?') : tr('Удалить {n} {n|строку|строки|строк}?', { n })} about={tr('Причину увидят в истории строки и в корзине.')}>
      <form className="form" onSubmit={(e) => { e.preventDefault(); if (!busy && reason.trim()) onRemove(reason.trim()); }}>
        <label className="input-field"><span>{tr('Почему удаляете')}</span><textarea className="input" rows={3} maxLength={500} autoFocus value={reason} onChange={(e) => setReason(e.target.value)} /></label>
        <div className="dialog-actions"><button type="button" className="btn" onClick={onClose}>{tr('Отмена')}</button><button type="submit" className="btn danger" disabled={busy || !reason.trim()}>{tr('Удалить')}</button></div>
      </form>
    </Dialog>
  );
}
