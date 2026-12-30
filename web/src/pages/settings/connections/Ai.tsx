// «Настройки», «ИИ»: чей ИИ работает в процессах, сколько можно потратить и куда ушли деньги.
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { CLAUDE_MODELS, DEFAULT_MODEL, type AiSettings, type AiUsage, type AiView } from '@crm/shared/ai';
import { parseNumber } from '@crm/shared/fields';
import { locale, tr } from '@crm/shared/i18n';
import { count } from '@crm/shared/plural';
import { api, useGet, useSend } from '../../../app/api';
import { useUnsaved } from '../../../app/leave';
import { Empty, IconButton, Loading, Radios, Toggle } from '../../../ui/kit';
import '../api/api.css';
import { FieldError } from '../api/parts';
import './connections.css';
import { Permits } from './Permits';

const usd = (n: number) => n.toLocaleString(locale(), { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: n > 0 && n < 1 ? 4 : 2 });
const plain = (n: number | null) => (n === null ? '' : n.toLocaleString(locale(), { maximumFractionDigits: 4, useGrouping: false }));
const FRESH = ['/ai'];

function Usage() {
  const [back, setBack] = useState(0);
  const { data } = useGet<AiUsage>(`/ai/usage?back=${back}`, { placeholderData: (old) => old });
  if (!data) return null;
  const [y, m] = data.month.split('-').map(Number);
  return (
    <section>
      <div className="api-head">
        <h2>{tr('Расход по процессам')}</h2>
        <div className="month-pick">
          <IconButton label={tr('Предыдущий месяц')} disabled={back >= 24} onClick={() => setBack(back + 1)}><ChevronLeft size={17} /></IconButton>
          <span aria-live="polite">{new Date(y, m - 1, 1).toLocaleDateString(locale(), { month: 'long', year: 'numeric' })}</span>
          <IconButton label={tr('Следующий месяц')} disabled={!back} onClick={() => setBack(back - 1)}><ChevronRight size={17} /></IconButton>
        </div>
      </div>
      {data.items.length ? (
        <ul className="panel usage">
          {data.items.map((x) => (
            <li key={x.processId ?? ''}>
              <span><b>{x.name}</b><small>{x.failed ? tr('{calls}, из них не получилось: {failed}', { calls: count(x.calls, ['запрос', 'запроса', 'запросов']), failed: x.failed }) : count(x.calls, ['запрос', 'запроса', 'запросов'])}</small></span>
              <b>{usd(x.cost)}</b>
            </li>
          ))}
          <li><span>{tr('Всего')}</span><b>{usd(data.total)}</b></li>
        </ul>
      ) : <p className="hint">{tr('В этом месяце ИИ не работал.')}</p>}
    </section>
  );
}

function Form({ s }: { s: AiView }) {
  const [f, setF] = useState(() => ({ provider: s.provider, url: s.url, model: s.model, key: '', dropKey: false, limit: plain(s.limit), priceIn: plain(s.priceIn), priceOut: plain(s.priceOut) }));
  const [own, setOwn] = useState(s.provider === 'claude' && !CLAUDE_MODELS.some((m) => m.id === s.model));
  const [changed, setChanged] = useState(false);
  useUnsaved(changed);
  const set = (patch: Partial<typeof f>) => { setF((old) => ({ ...old, ...patch })); setChanged(true); };
  const claude = f.provider === 'claude';
  const listed = claude && !own;
  const number = (v: string) => (v.trim() ? parseNumber(v) ?? Number.NaN : null);
  const broken = [f.limit, ...(listed ? [] : [f.priceIn, f.priceOut])].some((v) => Number.isNaN(number(v)));
  const body = () => ({
    provider: f.provider, url: claude ? '' : f.url, model: f.model, ...(f.key || f.dropKey ? { key: f.key } : {}),
    limit: number(f.limit), priceIn: listed ? null : number(f.priceIn), priceOut: listed ? null : number(f.priceOut),
  } satisfies Partial<AiSettings> & { key?: string });
  const check = useSend(() => api.post('/ai/check', body()), { done: tr('ИИ отвечает') });
  const save = useSend(() => api.put('/ai', body()), { refresh: FRESH, done: tr('Сохранено'), onDone: () => { set({ key: '', dropKey: false }); setChanged(false); check.reset(); } });
  const error = (k: string) => <FieldError fields={{ ...check.error?.fields, ...save.error?.fields }} k={k} />;
  const provide = (provider: AiSettings['provider']) => {
    if (provider === f.provider) return;
    setOwn(false);
    set({ provider, model: provider === s.provider ? s.model : provider === 'claude' ? DEFAULT_MODEL : '', key: '', dropKey: false });
  };
  // Прежний ключ годится только прежнему поставщику.
  const hasKey = s.hasKey && f.provider === s.provider && (claude || f.url === s.url) && !f.dropKey;
  const ready = f.model.trim() && (claude ? f.key || hasKey : f.url.trim()) && !broken;
  const busy = save.isPending || check.isPending;
  return (
    <form className="form" onSubmit={(e) => { e.preventDefault(); check.reset(); save.mutate(); }}>
      <div className="input-field">
        <span>{tr('Чей ИИ')}</span>
        <Radios label={tr('Чей ИИ')} value={f.provider} onChange={provide} options={[
          { value: 'claude', label: 'Claude', hint: tr('Сервис компании Anthropic. Понимает фотографии, PDF и Word') },
          { value: 'other', label: tr('Другой адрес'), hint: tr('Любой, совместимый с OpenAI, в том числе модель на вашем сервере') },
        ]} />
      </div>
      {!claude && (
        <label className="input-field">
          <span>{tr('Адрес')}</span>
          <input className="input" type="url" inputMode="url" spellCheck={false} value={f.url} onChange={(e) => set({ url: e.target.value })} placeholder="https://api.example.com/v1" />
          <small className="hint">{s.inner.length ? tr('Из внутренней сети разрешены: {list}', { list: s.inner.join(', ') }) : tr('Адрес во внутренней сети сначала разрешают в файле настроек сервера: CRM_INNER_HOSTS')}</small>
          {error('url')}
        </label>
      )}
      <div className="input-field">
        <span>{tr('Модель')}</span>
        {claude && (
          <Radios label={tr('Модель')} value={own ? 'own' : f.model} onChange={(v) => { setOwn(v === 'own'); set({ model: v === 'own' ? '' : v }); }} options={[
            ...CLAUDE_MODELS.map((m) => ({ value: m.id, label: m.name, hint: tr('{about}. За миллион токенов: {in} на входе, {out} за ответ', { about: tr(m.about), in: usd(m.in), out: usd(m.out) }) })),
            { value: 'own', label: tr('Другая модель') },
          ]} />
        )}
        {!listed && <input className="input" aria-label={tr('Модель')} spellCheck={false} value={f.model} onChange={(e) => set({ model: e.target.value })} placeholder={claude ? 'claude-…' : tr('Как она называется у поставщика')} />}
        {error('model')}
      </div>
      <label className="input-field">
        <span>{hasKey ? tr('Новый ключ') : tr('Ключ')}</span>
        <input className="input" type="password" autoComplete="new-password" value={f.key} onChange={(e) => set({ key: e.target.value, dropKey: false })} placeholder={hasKey ? tr('Ключ сохранён. Впишите новый, чтобы заменить') : ''} />
        <small className="hint">{claude ? tr('Ключ компании из консоли Anthropic. Хранится зашифрованным, посмотреть его потом нельзя') : tr('Хранится зашифрованным. Модели на своём сервере ключ может быть не нужен')}</small>
        {error('key')}
      </label>
      {s.hasKey && f.provider === s.provider && !f.key && (
        <button type="button" className="link left" onClick={() => set({ dropKey: !f.dropKey })}>{f.dropKey ? tr('Оставить прежний ключ') : tr('Стереть ключ')}</button>
      )}
      {f.dropKey && <p className="hint">{tr('Ключ сотрётся после сохранения. Шаги с ИИ перестанут работать, пока вы не впишете новый.')}</p>}
      {!listed && (
        <div className="input-field">
          <span>{tr('Цена за миллион токенов, долларов')}</span>
          <div className="price-pair">
            <label><small>{tr('На входе')}</small><input className="input num" inputMode="decimal" value={f.priceIn} onChange={(e) => set({ priceIn: e.target.value })} />{error('priceIn')}</label>
            <label><small>{tr('За ответ')}</small><input className="input num" inputMode="decimal" value={f.priceOut} onChange={(e) => set({ priceOut: e.target.value })} />{error('priceOut')}</label>
          </div>
          <small className="hint">{tr('По ней считается расход. Модель на своём сервере ничего не стоит: впишите нули')}</small>
        </div>
      )}
      <label className="input-field">
        <span>{tr('Предел расхода в месяц, долларов')}</span>
        <input className="input num" inputMode="decimal" value={f.limit} onChange={(e) => set({ limit: e.target.value })} placeholder={tr('Без предела')} />
        <small className="hint">{tr('Когда предел выбран, шаги с ИИ останавливаются, а остальная система работает')}</small>
        {error('limit')}
      </label>
      {broken && <p className="form-error" role="alert">{tr('В пределе или цене записано не число')}</p>}
      <div className="card-actions">
        <button className="btn primary" disabled={!(f.dropKey ? f.model.trim() && !broken : ready) || busy}>{tr('Сохранить')}</button>
        <button type="button" className="btn" disabled={!s.enabled || !ready || busy} onClick={() => { save.reset(); check.mutate(); }}>{check.isPending ? tr('Проверяем…') : tr('Проверить')}</button>
      </div>
      {!s.enabled && <p className="hint">{tr('Проверка отправляет запрос поставщику, поэтому сначала включите ИИ.')}</p>}
    </form>
  );
}

export function Ai() {
  const { data, error } = useGet<AiView>('/ai');
  const turn = useSend((enabled: boolean) => api.put('/ai/enabled', { enabled }), { refresh: FRESH });
  if (error) return <Empty title={tr('Настройки ИИ не загрузились')} text={error.message} />;
  if (!data) return <Loading />;
  const part = data.limit ? Math.min(1, data.spent / data.limit) : 0;
  return (
    <div className="api settings-parts ai-page">
      {data.lost && <p className="form-error" role="alert">{tr('Сохранённый ключ не прочитать: на сервере уже другой файл secret.key. Верните прежний файл из резервной копии или впишите ключ заново.')}</p>}
      <section className="ai-switch">
        <Toggle on={turn.isPending ? turn.variables : data.enabled} onChange={(on) => !turn.isPending && turn.mutate(on)}><b>{tr('ИИ внутри CRM')}</b></Toggle>
        <p className="hint">{data.enabled ? tr('Шаг «ИИ» есть в конструкторе и работает в процессах. Если выключить, поставщику не уйдёт ничего, а поля на этом шаге заполнит сотрудник, которого выбрал автор процесса. Если он никого не выбрал, заявка остановится.') : tr('Шага «ИИ» нет в конструкторе, и поставщику не уходит ничего. В процессах, где он уже есть, поля заполняет сотрудник, которого выбрал автор. Если он никого не выбрал, заявка останавливается.')}</p>
        <p className="hint">{tr('На подключение ИИ-агентов к системе и на инструменты чужих сервисов выключатель не действует.')}</p>
      </section>
      <section>
        <div className="ai-now">
          <span className="status" data-on={data.ready || undefined}>{data.ready ? tr('Поставщик подключён') : tr('Поставщик не подключён')}</span>
          <span>{data.limit ? tr('Потрачено в этом месяце: {spent} из {limit}', { spent: usd(data.spent), limit: usd(data.limit) }) : tr('Потрачено в этом месяце: {spent}', { spent: usd(data.spent) })}</span>
        </div>
        {!!data.limit && <div className="ai-bar" data-full={part >= 0.9 || undefined} role="progressbar" aria-label={tr('Выбрано из предела')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(part * 100)}><i style={{ width: `${part * 100}%` }} /></div>}
        {data.enabled && !data.ready && <p className="hint">{tr('Шаги с ИИ видны в конструкторе, но опубликовать процесс с ними можно только после подключения.')}</p>}
      </section>
      <Form s={data} />
      <Permits only="ai" />
      <Usage />
    </div>
  );
}
