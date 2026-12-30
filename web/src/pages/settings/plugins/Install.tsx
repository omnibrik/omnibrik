// Поставить модуль: выбрать файл или назвать адрес, посмотреть и согласиться.
import { FileUp } from 'lucide-react';
import { useState, type DragEvent, type FormEvent } from 'react';
import { tr } from '@crm/shared/i18n';
import { PLUGIN_MAX } from '@crm/shared/plugin';
import { Dialog } from '../../../ui/kit';
import { say } from '../../../ui/toast';
import { PreviewView, type Target } from './PreviewView';

export function Install({ start, onClose, onDone }: { start: Target | null; onClose: () => void; onDone: (id: string) => void }) {
  const [target, setTarget] = useState<Target | null>(start);
  const [url, setUrl] = useState('');
  const [over, setOver] = useState(false);
  const read = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > PLUGIN_MAX) return say(tr('Файл больше 1 МБ. Модуль столько не занимает, проверьте, тот ли это файл'));
    setTarget({ file: await file.text() });
  };
  const drop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    void read(e.dataTransfer.files[0]);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (url.trim()) setTarget({ url: url.trim() });
  };
  return (
    <Dialog open wide onOpenChange={(o) => !o && onClose()} title={target ? tr('Посмотрите, что вы разрешаете') : tr('Поставить модуль')} about={target ? undefined : tr('Сначала вы увидите, что модуль просит и что появится в системе. Без вашего согласия не поставится ничего.')}>
      {target ? (
        <PreviewView target={target} onCancel={() => (start ? onClose() : setTarget(null))} onDone={(p) => { say(p.from ? tr('Модуль «{name}» обновлён', { name: p.name }) : tr('Модуль «{name}» поставлен', { name: p.name })); onDone(p.id); }} />
      ) : (
        <div className="pm-from">
          <label className="pm-drop" data-over={over || undefined} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={drop}>
            <FileUp size={22} aria-hidden="true" />
            <b>{tr('Выбрать файл модуля')}</b>
            <small>{tr('Или перетащите его сюда. Это файл .json')}</small>
            <input type="file" accept=".json,application/json" aria-label={tr('Файл модуля')} onChange={(e) => { void read(e.target.files?.[0]); e.target.value = ''; }} />
          </label>
          <form onSubmit={submit}>
            <label className="input-field">
              <span>{tr('Или адрес файла в интернете')}</span>
              <span className="pm-url"><input className="input" type="url" inputMode="url" placeholder="https://" value={url} onChange={(e) => setUrl(e.target.value)} /><button className="btn" disabled={!url.trim()}>{tr('Посмотреть')}</button></span>
            </label>
          </form>
        </div>
      )}
    </Dialog>
  );
}
