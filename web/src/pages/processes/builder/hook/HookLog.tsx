// Журнал: последние сообщения сервиса, что с ними стало и почему, повтор.
import { ChevronRight, RotateCw } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'wouter';
import type { HookEntry, HookEntryFull, HookEntryState } from '@crm/shared/builder';
import { tr } from '@crm/shared/i18n';
import { api, useGet, useSend } from '../../../../app/api';
import { ConfirmButton, Dialog, IconButton, Loading, Select } from '../../../../ui/kit';
import { leafName, whenText } from './HookForm';

const STATE: Record<HookEntryState, () => string> = {
  taken: () => tr('Принято'), skipped: () => tr('Пропущено'), repeat: () => tr('Повтор⟨сообщение уже приходило⟩'), failed: () => tr('Не принято'), refused: () => tr('Отправитель не проверен'),
};

function Entry({ url, x, published, onSample }: { url: string; x: HookEntry; published: boolean; onSample: () => void }) {
  const [open, setOpen] = useState(false);
  const full = useGet<HookEntryFull>(open && x.kept ? `${url}/log/${x.id}` : null).data;
  const again = useSend((force: boolean) => api.post<{ state: string }>(`${url}/log/${x.id}/again`, { force, seen: x.at }), { refresh: [url], done: tr('Сообщение разобрано ещё раз') });
  const sample = useSend(() => api.put(`${url}/sample`, { from: x.id }), { refresh: [url], onDone: onSample });
  const had = x.state === 'taken' || x.state === 'repeat';
  return (
    <li className="hook-entry">
      <div className="hook-entry-head">
        <IconButton label={open ? tr('Свернуть') : tr('Показать сообщение')} aria-expanded={open} onClick={() => setOpen(!open)}><ChevronRight size={16} /></IconButton>
        <span className="hook-entry-text">
          <b>{whenText(x.at)}</b>
          {x.why && <small>{x.why}</small>}
          {x.detail && <small>{x.detail}</small>}
          {x.times > 1 && <small>{tr('Приходило {n} {n|раз|раза|раз}', { n: x.times })}</small>}
          {x.requests.length > 0 && <small>{x.requests.map((r, i) => <span key={r.id}>{i > 0 && ', '}<Link href={`/requests/${r.id}`} className="link">{tr('Заявка № {no}', { no: r.no })}</Link></span>)}</small>}
        </span>
        <span className="status" data-on={(x.state === 'taken' && !x.partly) || undefined} data-warn={x.partly || undefined} data-bad={x.state === 'failed' || x.state === 'refused' || undefined}>{x.partly ? tr('Принято не всё') : STATE[x.state]()}</span>
      </div>
      {open && (
        <div className="hook-entry-body">
          {!x.kept ? <p className="hint">{x.state === 'refused' ? tr('Содержимое не хранится: неизвестно, кто его прислал.') : tr('Содержимое уже не хранится.')}</p> : !full ? <Loading /> : (
            <>
              {!full.open && <p className="hint">{tr('Значения закрыты: их видит тот, кому открыты все заявки процесса.')}</p>}
              {full.spoiled && <p className="hint">{full.raw ? tr('Вот что пришло. Ошибка в самом сообщении, и исправить её можно только в сервисе, который его прислал.') : full.raw === '' ? tr('Сообщение пришло пустым. Проверьте в сервисе, что и в каком виде он отправляет.') : tr('Ошибка в самом сообщении, и исправить её можно только в сервисе, который его прислал.')}</p>}
              {full.raw && <pre className="hook-raw">{full.raw}</pre>}
              <dl className="hook-values">{full.leaves.map((l) => <div key={l.path}><dt>{leafName(l)}</dt><dd>{l.shut ? '•••' : l.kind === 'rows' ? tr('список, {n}', { n: l.n ?? 0 }) : l.text || tr('пусто')}</dd></div>)}</dl>
              {!full.spoiled && <div className="row wrap">
                {published && (had ? (
                  <ConfirmButton calm className="btn small" title={tr('Начать ещё одну заявку?')} text={tr('По этому сообщению заявка уже есть. Прежняя останется, появится вторая.')} confirm={tr('Начать')} disabled={again.isPending} onConfirm={() => again.mutate(true)}><RotateCw size={14} /> {tr('Повторить')}</ConfirmButton>
                ) : <button type="button" className="btn small" disabled={again.isPending} onClick={() => again.mutate(false)}><RotateCw size={14} /> {tr('Повторить')}</button>)}
                <button type="button" className="btn small" disabled={sample.isPending} onClick={() => sample.mutate()}>{tr('Взять как пример')}</button>
              </div>}
            </>
          )}
        </div>
      )}
    </li>
  );
}
function Portion({ url, state, before, last, published, onSample, onMore }: { url: string; state: string; before: number | null; last: boolean; published: boolean; onSample: () => void; onMore: (id: number) => void }) {
  const { data, error } = useGet<{ items: HookEntry[]; more: boolean }>(`${url}/log?${new URLSearchParams({ ...(state === 'all' ? {} : { state }), ...(before ? { before: String(before) } : {}) })}`);
  if (error) return <li className="form-error">{error.message}</li>;
  if (!data) return <li><Loading /></li>;
  if (!data.items.length) return before ? null : <li className="hint">{tr('Сообщений нет. Они появятся здесь, когда сервис что-нибудь пришлёт на адрес процесса.')}</li>;
  return (
    <>
      {data.items.map((x) => <Entry key={x.id} url={url} x={x} published={published} onSample={onSample} />)}
      {last && data.more && <li><button type="button" className="btn small" onClick={() => onMore(data.items.at(-1)!.id)}>{tr('Показать ещё')}</button></li>}
    </>
  );
}
export function HookLog({ url, published, onSample, onClose }: { url: string; published: boolean; onSample: () => void; onClose: () => void }) {
  const [state, setState] = useState<HookEntryState | 'all' | 'partly'>('all');
  const [cuts, setCuts] = useState<(number | null)[]>([null]);
  return (
    <Dialog open side onOpenChange={(o) => !o && onClose()} title={tr('Журнал сообщений')} about={tr('Что прислал сервис и что с этим стало. Непринятое можно повторить, когда настройка исправлена.')}>
      <div className="hook-log">
        <Select label={tr('Какие сообщения показать')} value={state} options={[{ value: 'all', label: tr('Все сообщения') }, ...(Object.keys(STATE) as HookEntryState[]).flatMap((s) => [{ value: s as HookEntryState | 'partly', label: STATE[s]() }, ...(s === 'taken' ? [{ value: 'partly' as const, label: tr('Принято не всё') }] : [])])]} onChange={(v) => { setState(v); setCuts([null]); }} />
        <ul className="hook-entries">{cuts.map((before, i) => <Portion key={`${state}${before}`} url={url} state={state} before={before} last={i === cuts.length - 1} published={published} onSample={onSample} onMore={(id) => setCuts([...cuts, id])} />)}</ul>
      </div>
    </Dialog>
  );
}
