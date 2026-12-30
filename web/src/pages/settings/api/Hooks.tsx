import { ChevronRight, Plus } from 'lucide-react';
import { useState } from 'react';
import { tr } from '@crm/shared/i18n';
import { HOOK_EVENTS, type HookView } from '@crm/shared/operations';
import { useGet } from '../../../app/api';
import { Empty, Loading } from '../../../ui/kit';
import { Deliveries } from './Deliveries';
import { HookDialog } from './HookDialog';
import { Once, when } from './parts';

export function HookState({ h }: { h: HookView }) {
  return <span className="status" data-on={h.active || undefined} data-bad={!!h.stopped || undefined}>{h.active ? tr('Работает') : h.stopped ? tr('Остановлен') : tr('Выключен')}</span>;
}

export function Hooks() {
  const { data, error } = useGet<HookView[]>('/webhooks', { refetchInterval: (q) => (q.state.data?.some((h) => h.active && h.waiting > 0) ? 4000 : false) });
  const [open, setOpen] = useState<string | null>(null);
  const [secret, setSecret] = useState<{ title: string; text: string; value: string } | null>(null);
  if (error) return <Empty title={tr('Веб-хуки не загрузились')} text={error.message} />;
  if (!data) return <Loading />;
  const button = <button type="button" className="btn primary" onClick={() => setOpen('new')}><Plus size={16} /> {tr('Добавить веб-хук')}</button>;
  return (
    <>
      {data.length ? (
        <>
          <div className="api-top">
            <p className="hint">{tr('Когда в системе что-то происходит, она сама сообщает об этом другой программе по её адресу.')}</p>
            {button}
          </div>
          <div className="panel">
            {data.map((h) => (
              <button key={h.id} type="button" className="plain-row api-key" onClick={() => setOpen(h.id)}>
                <span>
                  <b>{h.name}</b>
                  <small className="api-url">{h.url}</small>
                  <small>{h.events.map((e) => tr(HOOK_EVENTS[e].name)).join(', ')}</small>
                  {h.stopped && <small className="api-bad">{h.stopped}</small>}
                </span>
                <span className="api-side">
                  <HookState h={h} />
                  <small>{h.failed ? tr('Не доставлено за неделю: {n}', { n: h.failed }) : h.lastOkAt ? tr('Доставлено {when}', { when: when(h.lastOkAt) }) : tr('Пока ничего не доставлено')}</small>
                  {h.waiting > 0 && <small>{tr('Ждёт отправки: {n}', { n: h.waiting })}</small>}
                </span>
                <ChevronRight size={16} />
              </button>
            ))}
          </div>
          <Deliveries hooks={data} />
        </>
      ) : (
        <Empty title={tr('Веб-хуков пока нет')} text={tr('Когда в системе что-то происходит, она может сама сообщать об этом другой программе: новая заявка, изменённая строка, сообщение клиента.')}>{button}</Empty>
      )}
      {open && (open === 'new' || data.some((h) => h.id === open)) && (
        <HookDialog key={open} h={data.find((h) => h.id === open) ?? null} onClose={() => setOpen(null)} onSecret={(s) => { setOpen(null); setSecret(s); }} />
      )}
      {secret && <Once {...secret} onClose={() => setSecret(null)} />}
    </>
  );
}
