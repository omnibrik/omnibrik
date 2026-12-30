// Что модуль делал: каждый запуск, сколько он занял, что написал автор кода и почему не вышло.
import { ChevronRight, RotateCw } from 'lucide-react';
import { useState } from 'react';
import { tr } from '@crm/shared/i18n';
import { RUN_KINDS, type PluginCard, type RunView } from '@crm/shared/plugin';
import { api, useGet, useSend } from '../../../app/api';
import { Empty, IconButton, Loading, Segmented } from '../../../ui/kit';
import { say } from '../../../ui/toast';
import { when } from '../api/parts';

interface RunsReply { items: RunView[]; more: boolean }
const AGAIN = ['event', 'schedule', 'hook', 'later'];

function State({ r }: { r: RunView }) {
  const text = { ok: tr('Готово'), failed: tr('Не вышло'), waiting: r.attempts ? tr('Повторим {when}', { when: when(r.nextAt!) }) : tr('В очереди'), running: tr('Работает') }[r.state];
  return <span className="status" data-on={r.state === 'ok' || undefined} data-bad={r.state === 'failed' || undefined}>{text}</span>;
}

function Run({ id, r }: { id: string; r: RunView }) {
  const [open, setOpen] = useState(false);
  const retry = useSend(() => api.post(`/modules/${id}/runs/${r.id}/retry`), { refresh: [`/modules/${id}`], done: tr('Поставлено в очередь') });
  const about = [when(r.at), tr(RUN_KINDS[r.kind]), r.user, r.ms !== null && tr('{n} мс', { n: r.ms }), r.calls > 0 && tr('обращений к системе: {n}', { n: r.calls }), r.attempts > 1 && tr('попыток: {n}', { n: r.attempts })].filter(Boolean).join(' · ');
  const more = r.log.length > 0 || !!r.error;
  return (
    <li className="api-delivery">
      <div className="api-delivery-row">
        <IconButton label={open ? tr('Свернуть') : tr('Подробнее')} aria-expanded={open} disabled={!more} onClick={() => setOpen(!open)}><ChevronRight size={17} /></IconButton>
        <span className="api-delivery-text"><b>{r.title}</b><small>{about}</small></span>
        <State r={r} />
        {r.state === 'failed' && AGAIN.includes(r.kind) && <button type="button" className="btn small" disabled={retry.isPending} onClick={() => retry.mutate()}><RotateCw size={14} /> {tr('Повторить')}</button>}
      </div>
      {open && (
        <div className="api-delivery-body">
          {r.error && <p className="form-error">{r.error}</p>}
          {r.log.length > 0 && <div className="api-code"><pre tabIndex={0} aria-label={tr('Записи автора')}>{r.log.join('\n')}</pre></div>}
        </div>
      )}
    </li>
  );
}

export function Runs({ m }: { m: PluginCard }) {
  const [failed, setFailed] = useState<'all' | 'failed'>('all');
  const query = failed === 'failed' ? '?failed=1' : '';
  const first = useGet<RunsReply>(`/modules/${m.id}/runs${query}`);
  const [older, setOlder] = useState<(RunsReply & { of: string }) | null>(null);
  const rest = older?.of === query ? older : null;
  if (first.error) return <Empty title={tr('Журнал не загрузился')} text={first.error.message} />;
  if (!first.data) return <Loading />;
  const items = [...first.data.items, ...(rest?.items ?? []).filter((x) => !first.data.items.some((y) => y.id === x.id))];
  const more = async () => {
    try {
      const next = await api.get<RunsReply>(`/modules/${m.id}/runs?${failed === 'failed' ? 'failed=1&' : ''}before=${items.at(-1)!.id}`);
      setOlder({ of: query, items: [...(rest?.items ?? []), ...next.items], more: next.more });
    } catch (e) {
      say((e as Error).message);
    }
  };
  return (
    <>
      <div className="api-filters"><Segmented label={tr('Что показать')} value={failed} onChange={setFailed} options={[{ value: 'all', label: tr('Все') }, { value: 'failed', label: tr('Только ошибки') }]} /></div>
      {items.length ? <ul className="panel">{items.map((r) => <Run key={r.id} id={m.id} r={r} />)}</ul> : <p className="hint">{failed === 'failed' ? tr('Ошибок не было.') : tr('Записей пока нет. Показы страниц сюда попадают, только если что-то не вышло.')}</p>}
      {(rest?.more ?? first.data.more) && <button type="button" className="btn api-more" onClick={() => void more()}>{tr('Показать раньше')}</button>}
    </>
  );
}
