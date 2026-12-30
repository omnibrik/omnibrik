// Просьба агента: что именно будет сделано и кнопка, которую нажимает человек.
import { ArrowLeft } from 'lucide-react';
import { Link } from 'wouter';
import type { AgentAskFull } from '@crm/shared/agent';
import type { ConfigDoc } from '@crm/shared/config/doc';
import { tr } from '@crm/shared/i18n';
import { api, useGet, useSend } from '../../../app/api';
import { useCan } from '../../../app/session';
import { Empty, Loading } from '../../../ui/kit';
import { when } from '../api/parts';
import { PlanView } from '../config/PlanView';

export function Ask({ id }: { id: string }) {
  const settings = useCan('settings');
  const { data, error } = useGet<AgentAskFull>(`/agents/asks/${id}`);
  const again = { refresh: ['/agents', '/requests', '/tasks', '/notifications'] };
  const accept = useSend((history: number | null) => api.post(`/agents/asks/${id}/accept`, { history }), { ...again, done: tr('Сделано') });
  const decline = useSend(() => api.post(`/agents/asks/${id}/decline`), { ...again, done: tr('Отклонено, ничего не изменилось') });
  const back = <Link className="link agent-back" href="/settings/agents"><ArrowLeft size={15} /> {tr('Все подключения')}</Link>;
  if (error) return <Empty title={tr('Просьба не открылась')} text={error.message}>{back}</Empty>;
  if (!data) return <Loading />;
  const busy = accept.isPending || decline.isPending;
  const no = <button type="button" className="btn" disabled={busy} onClick={() => decline.mutate()}>{tr('Отклонить')}</button>;
  return (
    <div className="agent-ask">
      {back}
      <div>
        <h2>{data.title}</h2>
        <p className="hint">{tr('Просит агент «{name}», {when}', { name: data.agent, when: when(data.createdAt) })}</p>
      </div>
      {data.note && <blockquote>{data.note}</blockquote>}
      {data.state !== 'waiting' ? (
        <p><span className="status" data-on={data.state === 'done' || undefined}>{data.state === 'done' ? tr('Сделано') : tr('Отклонено')}</span></p>
      ) : data.kind === 'config' ? (
        <>
          {settings ? <PlanView target={{ doc: data.doc as ConfigDoc, label: tr('Просьба агента «{name}»', { name: data.agent }) }} action={tr('Применить')} onApplied={(r) => accept.mutate(r.historyId)} /> : <p className="hint">{tr('Применить это может тот, кто меняет настройки системы.')}</p>}
          <div>{no}</div>
        </>
      ) : (
        <>
          {data.lines.length > 0 && <dl className="facts-list">{data.lines.map((l) => <div key={l.name}><dt>{l.name}</dt><dd>{l.value}</dd></div>)}</dl>}
          {data.link && <p><Link className="link" href={data.link}>{tr('Посмотреть в CRM')}</Link></p>}
          <div className="row wrap">
            <button type="button" className="btn primary" disabled={busy} onClick={() => accept.mutate(null)}>{accept.isPending ? tr('Делаем…') : tr('Сделать')}</button>
            {no}
          </div>
          <small className="hint">{tr('Выполнится от имени подключения, с его правами.')}</small>
        </>
      )}
    </div>
  );
}
