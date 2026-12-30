// «Что было бы отправлено»: всё, что копия отдала бы наружу. Здесь же отвечают за сервис и за клиента.
import { useState, type FormEvent } from 'react';
import { Link } from 'wouter';
import type { Json } from '@crm/shared/fields';
import { locale, mark, tr } from '@crm/shared/i18n';
import { EXITS, type CopyInside, type ExitState, type ExitView } from '@crm/shared/sandbox';
import { api, useGet, useSend } from '../../../app/api';
import { inCopy } from '../../../app/place';
import { ConfirmButton, Icon, Loading, Segmented, Toggle } from '../../../ui/kit';

const STATES: Record<Exclude<ExitState, 'shown'>, string> = { example: mark('Ответ взят из примера'), waiting: mark('Процесс ждёт ответа'), answered: mark('Ответ вписан') };
const again = { refresh: ['/copy'] };
const toText = (v: Json | undefined): string => (v === undefined ? '' : typeof v === 'string' ? v : JSON.stringify(v));
/** Человек пишет обычный текст. Список или объект пробуем разобрать, только если такого ждал сам процесс. */
const fromText = (text: string, example: Json): Json => {
  if (typeof example === 'string') return text;
  try {
    return JSON.parse(text) as Json;
  } catch {
    return text;
  }
};

function Answer({ x, onDone }: { x: ExitView; onDone: () => void }) {
  const waits = x.state === 'waiting';
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(x.ask.map((a) => [a.id, toText(x.values?.[a.id] ?? a.example)])));
  const [way, setWay] = useState<'ok' | 'error'>(x.error === null ? 'ok' : 'error');
  const [error, setError] = useState(x.error ?? '');
  // Процесс, который уже ушёл дальше, назад не вернуть: ответ запоминается для следующих таких же запросов.
  const [keep, setKeep] = useState(!waits);
  const save = useSend(
    () => api.post(`/copy/sent/${x.id}/answer`, { values: way === 'ok' ? Object.fromEntries(x.ask.map((a) => [a.id, fromText(values[a.id], a.example)])) : {}, error: way === 'error' ? error : null, keep }),
    { ...again, done: waits ? tr('Процесс пошёл дальше') : tr('Следующие такие запросы получат этот ответ'), onDone },
  );
  return (
    <form className="copy-answer" onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }}>
      <Segmented label={tr('Что ответил сервис')} value={way} onChange={setWay} options={[{ value: 'ok', label: tr('Ответил') }, { value: 'error', label: tr('Отказал') }]} />
      {way === 'error'
        ? <label className="input-field"><span>{tr('Что сервис написал об ошибке')}</span><input className="input" value={error} maxLength={500} onChange={(e) => setError(e.target.value)} placeholder={tr('Например: счёт не найден')} /></label>
        : x.ask.length ? x.ask.map((a) => <label key={a.id} className="input-field"><span>{a.name}</span><input className="input" value={values[a.id]} onChange={(e) => setValues({ ...values, [a.id]: e.target.value })} /></label>)
        : <p className="hint">{tr('Процесс ничего не берёт из ответа, ему важно только, что запрос принят.')}</p>}
      {waits && <Toggle on={keep} onChange={setKeep}>{tr('Так же отвечать на следующие такие запросы')}</Toggle>}
      <div className="row wrap">
        <button className="btn primary" disabled={save.isPending || (way === 'error' && !error.trim())}>{waits ? tr('Ответить') : tr('Запомнить ответ')}</button>
        {!waits && <button type="button" className="btn" onClick={onDone}>{tr('Отмена')}</button>}
      </div>
    </form>
  );
}

function Reply({ id, onDone }: { id: number; onDone: () => void }) {
  const [text, setText] = useState('');
  const send = useSend(() => api.post(`/copy/sent/${id}/reply`, { text }), { ...again, done: tr('Клиент «ответил»'), onDone });
  return (
    <form className="copy-answer" onSubmit={(e: FormEvent) => { e.preventDefault(); send.mutate(); }}>
      <label className="input-field"><span>{tr('Что напишет клиент')}</span><textarea className="input" autoFocus value={text} maxLength={10_000} onChange={(e) => setText(e.target.value)} /></label>
      <div className="row wrap"><button className="btn primary" disabled={!text.trim() || send.isPending}>{tr('Ответить за клиента')}</button><button type="button" className="btn" onClick={onDone}>{tr('Отмена')}</button></div>
    </form>
  );
}

function Item({ x }: { x: ExitView }) {
  const [open, setOpen] = useState<'answer' | 'reply' | null>(null);
  const forget = useSend(() => api.del(`/copy/sent/${x.id}/kept`), again);
  const kind = EXITS[x.kind];
  const name = x.request && tr('Заявка №{no}', { no: x.request.no });
  return (
    <li className="copy-exit" data-state={x.state}>
      <div className="copy-exit-head">
        <Icon name={kind.icon} />
        <div>
          <b>{tr(kind.name)}</b> <span className="copy-to">{x.to}</span>
          <small>
            {new Date(x.at).toLocaleString(locale(), { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })}
            {x.request && <> · {inCopy ? <Link href={`/requests/${x.request.id}`}>{name}</Link> : name}</>}
            {x.title && <> · {x.title}</>}
          </small>
        </div>
      </div>
      {x.body && <details><summary>{tr('Что ушло бы')}</summary><pre>{x.body}</pre></details>}
      {x.state !== 'shown' && (
        <p className="copy-state">
          {x.state === 'answered' && x.error !== null ? tr('Сервис «отказал»: {text}', { text: x.error }) : tr(STATES[x.state])}
          {x.kept && <>. {tr('Следующим таким же запросам ответит так же.')} <button type="button" className="link" disabled={forget.isPending} onClick={() => forget.mutate()}>{tr('Перестать')}</button></>}
        </p>
      )}
      {x.state === 'waiting' ? <Answer x={x} onDone={() => setOpen(null)} /> : open === 'answer' ? <Answer x={x} onDone={() => setOpen(null)} /> : open === 'reply' ? <Reply id={x.id} onDone={() => setOpen(null)} /> : (
        <div className="row wrap">
          {x.state !== 'shown' && <button type="button" className="btn" onClick={() => setOpen('answer')}>{tr('Дальше отвечать иначе')}</button>}
          {x.replies && <button type="button" className="btn" onClick={() => setOpen('reply')}>{tr('Ответить за клиента')}</button>}
        </div>
      )}
    </li>
  );
}

interface Page {
  items: ExitView[];
  more: boolean;
}
/** alone: заголовок уже есть у самой панели. */
export function Sent({ inside, alone }: { inside: CopyInside; alone?: boolean }) {
  const [before, setBefore] = useState<number[]>([]);
  // Из рабочей системы живых обновлений копии не видно, поэтому список перечитывается сам.
  const { data, error } = useGet<Page>(`/copy/sent${before.length ? `?before=${before.at(-1)}` : ''}`, inCopy ? {} : { refetchInterval: 10_000 });
  const mode = useSend((wait: boolean) => api.put<{ note: string | null }>('/copy/answers', { wait }), again);
  const clear = useSend(() => api.del('/copy/sent'), { ...again, done: tr('Список пуст') });
  return (
    <section className="copy-part">
      {!alone && <h2>{tr('Что было бы отправлено')}</h2>}
      <p className="hint">{tr('Письма, сообщения и запросы из копии не уходят никуда. Они остаются здесь.')}</p>
      <div className="input-field">
        <span>{tr('Когда процесс спрашивает чужой сервис')}</span>
        <Segmented label={tr('Когда процесс спрашивает чужой сервис')} value={inside.wait ? 'wait' : 'example'} onChange={(v) => mode.mutate(v === 'wait')} options={[{ value: 'example', label: tr('Брать пример') }, { value: 'wait', label: tr('Ждать моего ответа') }]} />
      </div>
      {error ? <p className="form-error" role="alert">{error.message}</p> : !data ? <Loading /> : !data.items.length ? (
        <p className="copy-none">{before.length ? tr('Раньше ничего не было.') : tr('Пока ничего. Запустите в копии процесс, который пишет клиенту или обращается в сервис.')}</p>
      ) : <ul className="panel copy-exits">{data.items.map((x) => <Item key={x.id} x={x} />)}</ul>}
      <div className="row wrap">
        {before.length > 0 && <button type="button" className="btn" onClick={() => setBefore(before.slice(0, -1))}>{tr('Показать новее')}</button>}
        {data?.more && <button type="button" className="btn" onClick={() => setBefore([...before, data.items.at(-1)!.id])}>{tr('Показать раньше')}</button>}
        {!!data?.items.length && <ConfirmButton title={tr('Очистить список?')} text={tr('Запросы, которые ждут ответа, останутся.')} confirm={tr('Очистить')} disabled={clear.isPending} onConfirm={() => clear.mutate()}>{tr('Очистить')}</ConfirmButton>}
      </div>
    </section>
  );
}
