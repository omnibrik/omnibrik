import { Plus, RotateCcw } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link, useLocation } from 'wouter';
import { locale, tr } from '@crm/shared/i18n';
import { count } from '@crm/shared/plural';
import { api, useGet, useSend } from '../../app/api';
import { useCan } from '../../app/session';
import { say } from '../../ui/toast';
import { restoredText, type RestoredBase } from './data';
import { Dialog, Empty, Icon, IconPicker, Loading, PageHead, Picker, Radios, TextField } from '../../ui/kit';

interface ListReply {
  bases: { id: string; key: string | null; name: string; icon: string; about: string; count: number | null }[];
  archived: { id: string; name: string; icon: string; archivedAt: string }[];
  /** Сколько дней удалённое лежит в корзине. */
  trashDays: number;
}

function CreateDialog({ open, onOpenChange, bases }: { open: boolean; onOpenChange: (open: boolean) => void; bases: ListReply['bases'] }) {
  const [, go] = useLocation();
  const [name, setName] = useState('');
  const [about, setAbout] = useState('');
  const [icon, setIcon] = useState('table-2');
  const [from, setFrom] = useState<'empty' | 'copy'>('empty');
  const [copyFrom, setCopyFrom] = useState<string | null>(null);
  const create = useSend(() => api.post<{ id: string }>('/bases', { name, about, icon, ...(from === 'copy' && copyFrom ? { copyFrom } : {}) }), {
    refresh: ['/bases', '/directory'],
    onDone: ({ id }) => go(`/bases/${id}/settings`),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!create.isPending) create.mutate();
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={tr('Новая база')}>
      <form onSubmit={submit}>
        <label className="input-field">
          <span>{tr('Название')}</span>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder={tr('Например, Клиенты')} autoFocus aria-invalid={!!create.error?.fields.name || undefined} />
          {create.error?.fields.name && <small className="form-error" role="alert">{create.error.fields.name}</small>}
        </label>
        <div className="input-field">
          <span>{tr('Для чего она нужна')}</span>
          <TextField long label={tr('Для чего она нужна')} value={about} onChange={setAbout} placeholder={tr('Необязательно')} />
        </div>
        <div className="input-field">
          <span>{tr('Значок')}</span>
          <IconPicker value={icon} onChange={setIcon} />
        </div>
        {bases.length > 0 && (
          <Radios
            label={tr('С чего начать')}
            value={from}
            onChange={setFrom}
            options={[{ value: 'empty', label: tr('С пустой базы') }, { value: 'copy', label: tr('С полей другой базы'), hint: tr('Скопируются только поля, без строк') }]}
            extra={{ copy: <Picker label={tr('База для копии')} placeholder={tr('Выберите базу')} value={copyFrom ? [copyFrom] : []} options={bases.map((b) => ({ value: b.id, label: b.name }))} onChange={([v]) => setCopyFrom(v ?? null)} /> }}
          />
        )}
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={() => onOpenChange(false)}>{tr('Отмена')}</button>
          <button type="submit" className="btn primary" disabled={!name.trim() || create.isPending || (from === 'copy' && !copyFrom)}>{tr('Создать базу')}</button>
        </div>
      </form>
    </Dialog>
  );
}

export function BaseList() {
  const manages = useCan('bases');
  const { data, error } = useGet<ListReply>('/bases');
  const [creating, setCreating] = useState(false);
  const restore = useSend((id: string) => api.post<RestoredBase>(`/bases/${id}/restore`), { refresh: ['/bases', '/directory'], onDone: (r) => say(restoredText(r)) });
  if (error) return <Empty title={tr('Базы не загрузились')} text={error.message} />;
  if (!data) return <Loading />;
  const button = (
    <button type="button" className="btn primary" onClick={() => setCreating(true)}>
      <Plus size={16} /> {tr('Создать базу')}
    </button>
  );
  return (
    <div className="page">
      <PageHead title={tr('Базы')} about={tr('Таблицы, с которыми работает компания')} actions={manages && button} />
      {data.bases.length ? (
        <div className="panel">
          {data.bases.map((b) => (
            <Link key={b.id} href={`/bases/${b.id}`} className="base-item">
              <span className="base-icon"><Icon name={b.icon} size={19} /></span>
              <span className="base-name">
                <b>{b.name}</b>
                {b.about && <small>{b.about}</small>}
              </span>
              <span className="base-count">{b.count === null ? tr('Только настройка') : count(b.count, ['строка', 'строки', 'строк'])}</span>
            </Link>
          ))}
        </div>
      ) : (
        <Empty title={tr('Баз пока нет')} text={manages ? tr('Создайте первую: например, «Клиенты» или «Заказы». Поля добавите на следующем шаге.') : tr('Здесь появятся базы, которые вам откроет администратор.')}>
          {manages && button}
        </Empty>
      )}
      {data.archived.length > 0 && (
        <section className="base-archive">
          <h2>{tr('Удалённые базы')}</h2>
          <p className="hint">{tr('Хранятся {n} {n|день|дня|дней}, потом стираются вместе со строками.', { n: data.trashDays })}</p>
          <div className="panel">
            {data.archived.map((b) => (
              <div key={b.id} className="base-item">
                <span className="base-icon"><Icon name={b.icon} size={19} /></span>
                <span className="base-name"><b>{b.name}</b><small>{tr('Удалена {date}', { date: new Date(b.archivedAt).toLocaleDateString(locale()) })}</small></span>
                <button type="button" className="btn small" onClick={() => restore.mutate(b.id)}><RotateCcw size={14} /> {tr('Вернуть')}</button>
              </div>
            ))}
          </div>
        </section>
      )}
      {creating && <CreateDialog open onOpenChange={setCreating} bases={data.bases} />}
    </div>
  );
}
