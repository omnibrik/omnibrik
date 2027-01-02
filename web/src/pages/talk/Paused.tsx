// Отправка через подключение остановлена: что об этом видно в переписке и как включить её обратно.
import { CirclePause } from 'lucide-react';
import { tr } from '@crm/shared/i18n';
import type { ContactView } from '@crm/shared/talk';
import { api, useSend } from '../../app/api';
import { useCan } from '../../app/session';
import { ConfirmButton } from '../../ui/kit';

/** Кнопка администратора: на карточке подключения и прямо в переписке. */
export function Resume({ id, name, waiting, className }: { id: string; name: string; waiting: number; className?: string }) {
  const on = useSend(() => api.post(`/channels/accounts/${id}/resume`), { refresh: ['/channels', '/inbox', '/messengers'], done: tr('Отправка включена') });
  return (
    <ConfirmButton calm className={className} disabled={on.isPending} title={tr('Включить отправку через «{name}»?', { name })}
      text={waiting ? tr('Уйдёт то, что ждало: {n} {n|сообщение|сообщения|сообщений}. Если их много, то не сразу, а по очереди. Убедитесь, что это не рассылка.', { n: waiting }) : tr('Убедитесь, что причина остановки устранена.')}
      confirm={tr('Включить')} onConfirm={() => on.mutate()}>{tr('Включить отправку')}</ConfirmButton>
  );
}

/** Над полем ответа: без этого человек видит только часы у сообщения и не знает, чего ждать. */
export function Paused({ p }: { p: NonNullable<ContactView['paused']> }) {
  const may = useCan('settings');
  return (
    <div className="chat-paused" role="alert">
      <CirclePause size={18} aria-hidden="true" />
      <div>
        <p><b>{tr('Отправка остановлена')}</b></p>
        <p>{[`${p.why.replace(/[.\s]+$/, '')}.`, tr('Ответы ждут и уйдут, когда её включат.'), !may && tr('Включить может администратор.')].filter(Boolean).join(' ')}</p>
        {may && <Resume id={p.id} name={p.name} waiting={p.waiting} className="btn small" />}
      </div>
    </div>
  );
}
