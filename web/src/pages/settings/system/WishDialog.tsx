// «Предложить или сообщить об ошибке»: из меню профиля, у любого сотрудника.
import './system.css';
import { ImagePlus, X } from 'lucide-react';
import { useEffect, useState, type ClipboardEvent, type FormEvent } from 'react';
import { tr } from '@crm/shared/i18n';
import { WISH_KINDS, WISH_STATES, type Wish, type WishKind } from '@crm/shared/upgrade/system';
import { api, useGet, useSend } from '../../../app/api';
import { Dialog, Segmented } from '../../../ui/kit';
import { say } from '../../../ui/toast';
import { when } from './words';

export function WishDialog({ page, onClose }: { page: string; onClose: () => void }) {
  const { data } = useGet<{ items: Wish[] }>('/wishes/mine');
  const [kind, setKind] = useState<WishKind>('idea');
  const [text, setText] = useState('');
  const [shot, setShot] = useState<{ file: File; url: string } | null>(null);
  useEffect(() => () => { if (shot) URL.revokeObjectURL(shot.url); }, [shot]);
  const take = (file: File | undefined) => {
    if (!file) return;
    if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) return say(tr('Снимок должен быть картинкой'));
    setShot({ file, url: URL.createObjectURL(file) });
  };
  const send = useSend(async () => {
    let fileId: string | null = null;
    if (shot) {
      const form = new FormData();
      form.append('file', shot.file);
      fileId = (await api.post<{ id: string }>('/files', form)).id;
    }
    await api.post('/wishes', { kind, text, page, fileId });
  }, { refresh: ['/wishes'], done: tr('Спасибо, администратор увидит это в настройках'), onDone: onClose });
  return (
    <Dialog open onOpenChange={(on) => !on && onClose()} title={tr('Предложить или сообщить об ошибке')} about={tr('Прочитает администратор вашей компании. Наружу ничего не уйдёт.')}>
      <form className="wish-form" onSubmit={(e: FormEvent) => { e.preventDefault(); if (text.trim() && !send.isPending) send.mutate(); }}
        onPaste={(e: ClipboardEvent) => { const f = [...e.clipboardData.files][0]; if (f) { e.preventDefault(); take(f); } }}>
        <Segmented label={tr('О чём это')} value={kind} onChange={setKind} options={(Object.keys(WISH_KINDS) as WishKind[]).map((k) => ({ value: k, label: tr(WISH_KINDS[k]) }))} />
        <label className="input-field"><span>{kind === 'bug' ? tr('Что вы делали и что пошло не так') : tr('Что стоит улучшить')}</span><textarea className="input" autoFocus rows={5} maxLength={5000} value={text} onChange={(e) => setText(e.target.value)} /></label>
        {shot ? <figure className="wish-shot"><img src={shot.url} alt={tr('Снимок экрана')} /><button type="button" className="icon-btn" aria-label={tr('Убрать снимок')} onClick={() => setShot(null)}><X size={16} /></button></figure>
          : <label className="btn"><ImagePlus size={16} aria-hidden="true" /> {tr('Приложить снимок экрана')}<input type="file" accept="image/png,image/jpeg,image/webp,image/gif" className="sys-file" onChange={(e) => { take(e.target.files?.[0]); e.target.value = ''; }} /></label>}
        <p className="hint">{tr('Вместе с текстом сохранятся адрес страницы ({page}) и версия системы.', { page })}</p>
        {send.error && <p className="form-error" role="alert">{send.error.message}</p>}
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={onClose}>{tr('Отмена')}</button>
          <button className="btn primary" disabled={text.trim().length < 3 || send.isPending}>{send.isPending ? tr('Отправляем…') : tr('Отправить')}</button>
        </div>
      </form>
      {!!data?.items.length && (
        <details className="wish-mine">
          <summary>{tr('Вы уже писали: {n}', { n: data.items.length })}</summary>
          <ul>{data.items.map((w) => <li key={w.id}><b>{tr(WISH_STATES[w.state])}</b> <span>{w.text}</span>{w.note && <em>{w.note}</em>}<time>{when(w.createdAt)}</time></li>)}</ul>
        </details>
      )}
    </Dialog>
  );
}
