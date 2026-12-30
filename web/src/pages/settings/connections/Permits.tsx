import { Link } from 'wouter';
import type { AiAsk } from '@crm/shared/ai';
import { tr } from '@crm/shared/i18n';
import { api, useGet, useSend } from '../../../app/api';
import { useIsAdmin } from '../../../app/session';
import { Toggle } from '../../../ui/kit';

/** Процессы, которым для работы нужно передать наружу личные данные. Без разрешения такой процесс не опубликовать. */
export function Permits({ only }: { only: 'ai' | 'services' }) {
  const admin = useIsAdmin();
  const { data } = useGet<AiAsk[]>('/connections/asks');
  const send = useSend((b: { processId: string; target: string; ref: string; allow: boolean }) => api.post('/connections/permits', b), { refresh: ['/connections/asks', '/ai/state'] });
  const list = data?.filter((a) => (a.target === 'ai') === (only === 'ai'));
  if (!list?.length) return null;
  return (
    <section className="permits">
      <h2>{tr('Личные данные наружу')}</h2>
      <p className="hint">{admin ? tr('Эти процессы хотят передать личные данные за пределы системы. Пока вы не разрешите, опубликовать их нельзя.') : tr('Эти процессы хотят передать личные данные за пределы системы. Разрешает только администратор.')}</p>
      <div className="panel">
        {list.map((a) => (
          <div key={a.processId + a.target} className="permit">
            <span><Link href={`/processes/${a.processId}`} className="link">{a.name}</Link><small>{tr('Кому: {to}', { to: a.to })}</small></span>
            <div>
              {a.fields.map((f) => admin
                ? <Toggle key={f.ref} on={f.allowed} onChange={(allow) => send.mutate({ processId: a.processId, target: a.target, ref: f.ref, allow })}>{f.name}</Toggle>
                : <span key={f.ref}>{f.name}: {f.allowed ? tr('разрешено') : tr('ждёт решения')}</span>)}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
