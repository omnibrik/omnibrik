import { Plus } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { locale, tr } from '@crm/shared/i18n';
import { api, useGet, useSend } from '../../app/api';
import { ConfirmButton, Dialog, Empty, Loading } from '../../ui/kit';

interface Secret {
  name: string;
  createdAt: string;
  author: string | null;
  usedIn: string[];
}
const FRESH = ['/secrets', '/directory'];

/** onSaved: секрет понадобился на другом экране, и имя нового ставят туда сразу. */
export function SecretDialog({ secret, onClose, onSaved }: { secret: Secret | null; onClose: () => void; onSaved?: (name: string) => void }) {
  const [name, setName] = useState(secret?.name ?? '');
  const [value, setValue] = useState('');
  const save = useSend(() => api.post('/secrets', { name, value, replace: !!secret }), { refresh: FRESH, done: tr('Секрет сохранён'), onDone: () => { onSaved?.(name.trim()); onClose(); } });
  const remove = useSend(() => api.post('/secrets/delete', { name }), { refresh: FRESH, done: tr('Секрет удалён'), onDone: onClose });
  const error = (k: string) => save.error?.fields[k] && <small className="form-error" role="alert">{save.error.fields[k]}</small>;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={secret ? secret.name : tr('Новый секрет')}>
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }}>
        {!secret && <label className="input-field"><span>{tr('Имя')}</span><input className="input" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder={tr('Например, Ключ поставщика')} /><small className="hint">{tr('По имени его выбирают в шаге «Запрос в сервис»')}</small>{error('name')}</label>}
        <label className="input-field">
          <span>{secret ? tr('Новое значение') : tr('Значение')}</span>
          <input className="input" type="password" autoComplete="new-password" autoFocus={!!secret} value={value} onChange={(e) => setValue(e.target.value)} />
          <small className="hint">{tr('Хранится зашифрованным. Посмотреть его потом не сможет никто, только заменить.')}</small>
          {error('value')}
        </label>
        <div className="dialog-actions spread">
          {secret && <ConfirmButton title={tr('Удалить «{name}»?', { name: secret.name })} text={tr('Вернуть значение будет нельзя.')} confirm={tr('Удалить')} disabled={secret.usedIn.length > 0 || remove.isPending} onConfirm={() => remove.mutate()}>{tr('Удалить')}</ConfirmButton>}
          <button className="btn primary" disabled={!name.trim() || !value || save.isPending}>{secret ? tr('Заменить значение') : tr('Сохранить секрет')}</button>
        </div>
        {!!secret?.usedIn.length && <p className="hint">{tr('Используют: {list}. Пока он там указан, удалить его нельзя.', { list: secret.usedIn.map((n) => tr('«{n}»', { n })).join(', ') })}</p>}
      </form>
    </Dialog>
  );
}

export function Secrets() {
  const { data, error } = useGet<Secret[]>('/secrets');
  const [open, setOpen] = useState<Secret | 'new' | null>(null);
  if (error) return <Empty title={tr('Секреты не загрузились')} text={error.message} />;
  if (!data) return <Loading />;
  const button = <button type="button" className="btn primary" onClick={() => setOpen('new')}><Plus size={16} /> {tr('Добавить секрет')}</button>;
  return (
    <>
      {data.length ? (
        <>
          <div className="panel">
            {data.map((s) => (
              <button key={s.name} type="button" className="plain-row" onClick={() => setOpen(s)}>
                <span><b>{s.name}</b><small>{s.usedIn.length ? tr('Используют: {list}', { list: s.usedIn.join(', ') }) : tr('Пока нигде не используется')}</small></span>
                <span className="hint secret-date">{new Date(s.createdAt).toLocaleDateString(locale())}{s.author && <small>{s.author}</small>}</span>
              </button>
            ))}
          </div>
          <div className="below">{button}</div>
        </>
      ) : <Empty title={tr('Секретов пока нет')} text={tr('Добавьте сюда ключ сервиса, чтобы процесс мог отправлять в него запросы. В самом процессе будет видно только имя.')}>{button}</Empty>}
      {open && <SecretDialog key={open === 'new' ? 'new' : open.name} secret={open === 'new' ? null : open} onClose={() => setOpen(null)} />}
    </>
  );
}
