// Журнал отправок: что ушло, что ответил получатель, повтор.
import { ChevronRight, RotateCw } from 'lucide-react';
import { useState } from 'react';
import { tr } from '@crm/shared/i18n';
import { HOOK_EVENTS, type DeliveryState, type DeliveryView, type HookView } from '@crm/shared/operations';
import { api, useGet, useSend } from '../../../app/api';
import { IconButton, Loading, Select } from '../../../ui/kit';
import { Code, when } from './parts';

const pretty = (text: string) => {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
};

function Delivery({ x, hook }: { x: DeliveryView; hook: HookView | undefined }) {
  const [open, setOpen] = useState(false);
  const retry = useSend(() => api.post(`/webhooks/deliveries/${x.id}/retry`), { refresh: ['/webhooks'], done: tr('Отправляем ещё раз') });
  const state = x.state === 'ok' ? tr('Доставлено') : x.state === 'failed' ? tr('Не доставлено') : x.attempts ? tr('Ждёт повтора') : tr('Ждёт отправки');
  const about = [
    x.attempts > 0 && tr('{n} {n|попытка|попытки|попыток}', { n: x.attempts }), x.error ?? (x.status && tr('ответ {status}', { status: String(x.status) })),
    x.state === 'waiting' && x.attempts > 0 && x.nextAt && tr('следующая попытка {when}', { when: when(x.nextAt) }), x.state === 'waiting' && !hook?.active && tr('веб-хук выключен'),
  ].filter(Boolean).join(' · ');
  return (
    <div className="api-delivery">
      <div className="api-delivery-row">
        <IconButton label={open ? tr('Свернуть') : tr('Показать, что отправлено')} aria-expanded={open} onClick={() => setOpen(!open)}><ChevronRight size={16} /></IconButton>
        <span className="api-delivery-text">
          <b>{x.event === 'test' ? tr('Пробное событие') : tr(HOOK_EVENTS[x.event].name)}</b>
          <small>{when(x.createdAt)} · {hook?.name}</small>
          {about && <small>{about}</small>}
        </span>
        <span className="status" data-on={x.state === 'ok' || undefined} data-bad={x.state === 'failed' || undefined}>{state}</span>
        <button type="button" className="btn small" disabled={!hook?.active || retry.isPending} onClick={() => retry.mutate()}><RotateCw size={14} /> {tr('Повторить')}</button>
      </div>
      {open && (
        <div className="api-delivery-body">
          <p className="hint">{tr('Номер отправки (webhook-id): {id}. При повторе он тот же, поэтому программа может узнать событие, которое уже обработала.', { id: x.id })}</p>
          {x.body ? <Code label={tr('Что отправлено')} text={pretty(x.body)} /> : <p className="hint">{tr('Содержимое скрыто: вам открыты не все данные, которые отправляет этот веб-хук.')}</p>}
        </div>
      )}
    </div>
  );
}

function Portion({ query, before, last, hooks, onMore }: { query: string; before: string | null; last: boolean; hooks: HookView[]; onMore: (before: string) => void }) {
  const { data, error } = useGet<{ items: DeliveryView[]; more: boolean }>(`/webhooks/deliveries?${query}${before ? `&before=${before}` : ''}`, {
    staleTime: 0, refetchInterval: (q) => (q.state.data?.items.some((x) => x.state === 'waiting') ? 4000 : false),
  });
  if (error) return <p className="pad form-error">{error.message}</p>;
  if (!data) return <Loading />;
  if (!data.items.length) return before ? null : <p className="pad hint">{tr('Отправок нет')}</p>;
  return (
    <>
      {data.items.map((x) => <Delivery key={x.id} x={x} hook={hooks.find((h) => h.id === x.hookId)} />)}
      {last && data.more && <button type="button" className="btn api-more" onClick={() => onMore(data.items[data.items.length - 1].id)}>{tr('Показать ещё')}</button>}
    </>
  );
}

/** Всё, что не дошло до одного получателя. Когда таких несколько, сначала выбирают кого. */
function RetryAll({ late }: { late: HookView[] }) {
  const [h] = late;
  const retry = useSend(() => api.post(`/webhooks/${h.id}/retry`), { refresh: ['/webhooks'], done: tr('Отправляем ещё раз') });
  if (!h) return null;
  if (late.length > 1) return <p className="hint api-again">{tr('Чтобы повторить сразу всё, что не дошло, выберите веб-хук.')}</p>;
  return (
    <p className="row wrap api-again">
      <button type="button" className="btn small" disabled={!h.active || retry.isPending} onClick={() => retry.mutate()}><RotateCw size={14} /> {tr('Повторить всё, что не дошло: {n}', { n: h.failed })}</button>
      <span className="hint">{h.active ? h.name : tr('Веб-хук выключен. Сначала включите его')}</span>
    </p>
  );
}

export function Deliveries({ hooks }: { hooks: HookView[] }) {
  const [hook, setHook] = useState('all');
  const [state, setState] = useState<DeliveryState | 'all'>('all');
  const [cuts, setCuts] = useState<(string | null)[]>([null]);
  const query = new URLSearchParams({ ...(hook !== 'all' ? { hook } : {}), ...(state !== 'all' ? { state } : {}) }).toString();
  return (
    <section className="api-log">
      <h2>{tr('Журнал отправок')}</h2>
      <p className="hint">{tr('Если получатель не ответил, система повторяет отправку около суток, каждый раз реже.')}</p>
      <div className="api-filters">
        <Select label={tr('Веб-хук')} value={hook} onChange={(v) => { setHook(v); setCuts([null]); }} options={[{ value: 'all', label: tr('Все веб-хуки') }, ...hooks.map((h) => ({ value: h.id, label: h.name }))]} />
        <Select label={tr('Состояние')} value={state} onChange={(v) => { setState(v); setCuts([null]); }} options={[{ value: 'all', label: tr('Любое состояние') }, { value: 'ok', label: tr('Доставлено') }, { value: 'waiting', label: tr('Ждёт отправки') }, { value: 'failed', label: tr('Не доставлено') }]} />
      </div>
      <RetryAll late={hooks.filter((h) => h.failed > 0 && (hook === 'all' || h.id === hook))} />
      <div className="panel">
        {cuts.map((before, i) => <Portion key={`${query}${before}`} query={query} before={before} last={i === cuts.length - 1} hooks={hooks} onMore={(id) => setCuts([...cuts, id])} />)}
      </div>
    </section>
  );
}
