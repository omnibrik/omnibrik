// Свои источники курсов: любая биржа или банк, которые отдают цену в JSON.
import { Archive, Pencil, Plus, RotateCcw } from 'lucide-react';
import { useState } from 'react';
import { tr } from '@crm/shared/i18n';
import { api, useGet, useSend } from '../../app/api';
import { Dialog, IconButton, Select } from '../../ui/kit';
import { say } from '../../ui/toast';
import { BOOKS, everyText, rateText, type RateSource, type SourcesReply } from './data';
import { CurrencyPick, Labeled } from './parts';

const EVERY = [1, 5, 15, 60, 360, 1440];
interface Checked { status: number; text: string; value: number | null; problem: string | null }

function SourceDialog({ source, secrets, onClose }: { source: RateSource | null; secrets: string[] | null; onClose: (created?: string) => void }) {
  const [v, setV] = useState({
    name: source?.name ?? '', base: source?.base ?? 'USDT', quote: source?.quote ?? 'USD', url: source?.url ?? '', path: source?.path ?? '', everyMinutes: source?.everyMinutes ?? 5,
    secret: source?.secret ?? null, header: source?.header ?? 'Authorization', headerValue: source?.headerValue ?? 'Bearer {{secret}}',
  });
  const set = (next: Partial<typeof v>) => setV({ ...v, ...next });
  const body = v.secret ? v : { ...v, header: null, headerValue: null };
  const save = useSend(() => (source ? api.patch(`/finance/rate-sources/${source.id}`, body) : api.post('/finance/rate-sources', body)), { refresh: BOOKS, done: source ? tr('Сохранено') : tr('Источник добавлен. Теперь включите его в наборе курсов'), onDone: () => onClose() });
  const test = useSend(() => api.post<Checked>('/finance/rate-sources/test', { url: v.url, path: v.path, header: body.header, headerValue: body.headerValue, secret: body.secret, id: source?.id }));
  const e = { ...test.error?.fields, ...save.error?.fields };
  const ready = /^https?:\/\/\S/.test(v.url.trim()) && !!v.path.trim();
  const locked = !secrets && !!source?.secret;
  const times = [...new Set([...EVERY, v.everyMinutes])].sort((a, b) => a - b);
  return (
    <Dialog open side onOpenChange={(o) => !o && onClose()} title={source ? source.name : tr('Свой источник курсов')} about={tr('Подойдёт любой сервис, который отдаёт цену в JSON: биржа или банк, с которыми у вас есть договор')}>
      <form className="form fin-dialog" onSubmit={(x) => { x.preventDefault(); save.mutate(); }}>
        <Labeled name={tr('Название')} error={e.name}><input className="input" aria-label={tr('Название')} autoFocus={!source} value={v.name} onChange={(x) => set({ name: x.target.value })} /></Labeled>
        <Labeled name={tr('Пара валют')} error={e.quote ?? e.base} hint={tr('Сколько {quote} стоит 1 {base}. В основную валюту система пересчитает сама', { base: v.base, quote: v.quote })}>
          <div className="pair"><CurrencyPick label={tr('Чья цена')} value={v.base} onChange={(base) => set({ base })} /><span>{tr('к')}</span><CurrencyPick label={tr('В какой валюте цена')} value={v.quote} onChange={(quote) => set({ quote })} /></div>
        </Labeled>
        <Labeled name={tr('Адрес')} error={e.url} hint={locked ? tr('К адресу подключён секрет, поэтому менять его может только тот, кто управляет секретами') : tr('Ключ доступа в адрес не вписывайте, для него есть секрет ниже')}>
          <input className="input" type="url" aria-label={tr('Адрес')} placeholder="https://" disabled={locked} value={v.url} onChange={(x) => set({ url: x.target.value })} />
        </Labeled>
        <Labeled name={tr('Где в ответе число')} error={e.path} hint={tr('Путь через точку, номера в списках с нуля: data.items.0.price')}><input className="input" aria-label={tr('Где в ответе число')} placeholder="data.price" autoCapitalize="off" autoCorrect="off" spellCheck={false} value={v.path} onChange={(x) => set({ path: x.target.value })} /></Labeled>
        <Labeled name={tr('Как часто спрашивать')} error={e.everyMinutes}><Select label={tr('Как часто спрашивать')} value={String(v.everyMinutes)} onChange={(x) => set({ everyMinutes: Number(x) })} options={times.map((n) => ({ value: String(n), label: everyText(n) }))} /></Labeled>
        {secrets ? (
          <>
            <Labeled name={tr('Секрет')} error={e.secret} hint={secrets.length ? tr('Уйдёт в заголовке запроса, в ответах и журнале его не видно') : tr('Если сервис просит ключ, сначала сохраните его: «Настройки», «Секреты»')}>
              <Select label={tr('Секрет')} value={v.secret ?? '-'} onChange={(x) => set({ secret: x === '-' ? null : x })} options={[{ value: '-', label: tr('Не нужен') }, ...secrets.map((s) => ({ value: s, label: s }))]} />
            </Labeled>
            {v.secret && <div className="pair-fields">
              <Labeled name={tr('Заголовок⟨http⟩')} error={e.header}><input className="input" aria-label={tr('Заголовок⟨http⟩')} value={v.header} onChange={(x) => set({ header: x.target.value })} /></Labeled>
              <Labeled name={tr('Его значение')} error={e.headerValue} hint={tr('{secret} встанет на место ключа', { secret: '{{secret}}' })}><input className="input" aria-label={tr('Его значение')} value={v.headerValue} onChange={(x) => set({ headerValue: x.target.value })} /></Labeled>
            </div>}
          </>
        ) : <p className="hint">{source?.secret ? tr('Ключ сервиса берётся из секрета «{name}».', { name: source.secret }) : tr('Если сервис просит ключ, его подключит сотрудник, который управляет секретами.')}</p>}
        <button type="button" className="btn" disabled={!ready || test.isPending} onClick={() => test.mutate()}>{test.isPending ? tr('Ждём ответ…') : tr('Проверить')}</button>
        <div aria-live="polite">
          {test.data && (
            <div className="source-reply">
              <b data-bad={test.data.value === null || undefined}>{test.data.value === null ? test.data.problem : tr('1 {base} = {rate} {quote}', { base: v.base, quote: v.quote, rate: rateText(test.data.value) })}</b>
              <small className="hint">{tr('Ответ сервиса, код {status}', { status: String(test.data.status) })}</small>
              <pre tabIndex={0} aria-label={tr('Ответ сервиса')}>{test.data.text || tr('Пустой ответ')}</pre>
            </div>
          )}
        </div>
        <div className="dialog-actions"><button className="btn primary" disabled={!v.name.trim() || !ready || save.isPending}>{source ? tr('Сохранить') : tr('Добавить источник')}</button></div>
      </form>
    </Dialog>
  );
}

export function Sources() {
  const { data, error } = useGet<SourcesReply>('/finance/rate-sources');
  const [edit, setEdit] = useState<RateSource | 'new' | null>(null);
  const act = useSend(({ id, to }: { id: string; to: 'archive' | 'restore' }) => api.post(`/finance/rate-sources/${id}/${to}`), { refresh: BOOKS, onDone: (_, x) => (x.to === 'archive' ? say(tr('Источник в архиве'), () => act.mutate({ id: x.id, to: 'restore' })) : undefined) });
  return (
    <section className="fin-section">
      <div className="team-head"><h2>{tr('Свои источники')}</h2><button type="button" className="btn small" disabled={!data} onClick={() => setEdit('new')}><Plus size={15} /> {tr('Добавить источник')}</button></div>
      {!data ? <p className="hint">{error?.message ?? '\u00a0'}</p> : data.sources.length ? (
        <div className="panel">
          {data.sources.map((s) => (
            <div key={s.id} className="plain-row" data-off={s.archived || undefined}>
              <span><b>{s.name}</b><small>{s.base} {tr('к')} {s.quote}, {everyText(s.everyMinutes).toLowerCase()}. {s.archived ? tr('В архиве') : s.usedBy.length ? tr('Набор: {list}', { list: s.usedBy.join(', ') }) : tr('Пока не включён ни в один набор')}</small></span>
              <span className="row-tools">
                {s.archived ? <IconButton label={tr('Вернуть: {name}', { name: s.name })} onClick={() => act.mutate({ id: s.id, to: 'restore' })}><RotateCcw size={16} /></IconButton> : <>
                  <IconButton label={tr('Изменить: {name}', { name: s.name })} onClick={() => setEdit(s)}><Pencil size={16} /></IconButton>
                  {!s.usedBy.length && <IconButton label={tr('В архив: {name}', { name: s.name })} onClick={() => act.mutate({ id: s.id, to: 'archive' })}><Archive size={16} /></IconButton>}
                </>}
              </span>
            </div>
          ))}
        </div>
      ) : <p className="hint">{tr('Есть договор с биржей или банком? Подключите их цену: понадобятся адрес и место числа в ответе.')}</p>}
      {data && edit && <SourceDialog source={edit === 'new' ? null : edit} secrets={data.secrets} onClose={() => setEdit(null)} />}
    </section>
  );
}
