// Страница для человека без входа в CRM: ответ по ссылке из заявки или запуск процесса по ссылке.
// Здесь нет ни профиля, ни справочников, поэтому useMe и useDirectory вызывать нельзя.
import './tasks.css';
import { CircleCheck, Link2Off } from 'lucide-react';
import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { useLocation } from 'wouter';
import { isComputed, type RowData } from '@crm/shared/fields';
import { isSlot, isStay } from '@crm/shared/slots';
import { tr } from '@crm/shared/i18n';
import { setCurrencies } from '@crm/shared/money';
import type { ExternalPage } from '@crm/shared/runtime';
import { api, useGet, useSend } from '../../app/api';
import { BrandMark } from '../../app/brand';
import { FieldsForm } from '../../ui/fields';
import { RowsFrom } from '../../ui/outer';
import { CoveredValue } from '../../ui/secret';
import { SlotsFrom, SlotTime } from '../../ui/slot';
import { StayDays } from '../../ui/stay';
import { Loading } from '../../ui/kit';

export const Message = ({ icon, title, text, children }: { icon?: ReactNode; title: string; text: string; children?: ReactNode }) => (
  <div className="tk-message" role="status">
    {icon}
    <h1>{title}</h1>
    <p>{text}</p>
    {children}
  </div>
);
const Closed = ({ text }: { text: string }) => <Message icon={<Link2Off size={26} />} title={tr('Ссылка больше не действует')} text={text} />;

const HIDDEN = ['user', 'team', 'link'];
/** Скрытое, которое автор процесса разрешил открыть: каждая строка отдельно, если их несколько. */
export function Received({ list, open, hint }: { list: { n: number; name: string; row?: string | null }[]; open: (x: { n: number; row?: string }) => Promise<string>; hint?: string }) {
  const many = (n: number) => list.filter((x) => x.n === n).length > 1;
  return (
    <section className="tk-received" aria-label={tr('Ваш заказ')}>
      {list.map((x, i) => {
        const name = many(x.n) ? `${x.name}, ${list.slice(0, i + 1).filter((y) => y.n === x.n).length}` : x.name;
        return (
          <div key={`${x.n}:${x.row ?? ''}`} className="input-field">
            <span>{name}</span>
            <CoveredValue name={name} text={tr('Нажмите «Показать»')} get={() => open({ n: x.n, ...(x.row ? { row: x.row } : {}) })} />
          </div>
        );
      })}
      {hint && <small className="hint">{hint}</small>}
    </section>
  );
}

/** Форма для человека снаружи: ответ на шаг или запуск процесса. Ею же пользуются кабинет клиента и форма на сайте. */
export function OuterForm({ page, url, starts, post = (body) => api.post(url, body), done, plain }: { page: ExternalPage; url: string; starts: boolean; /** Чем отправить ответ, если просто POST на url мало. */ post?: (body: object) => Promise<unknown>; /** Что сделать после отправки вместо общей страницы «Спасибо». */ done?: (reply: unknown) => void; /** Без рамки и заголовка: они уже есть на странице. */ plain?: boolean }) {
  const [values, setValues] = useState<RowData>(page.values);
  const [comment, setComment] = useState('');
  const [commentError, setCommentError] = useState('');
  const decide = page.mode === 'decide';
  const form = page.form.filter((f) => (!HIDDEN.includes(f.type) || (f.type === 'link' && !!f.outside)) && !f.pick);
  const rows = useMemo(() => ({ url, picked: page.picked }), [url, page.picked]);
  const send = useSend((ok: boolean) => post({ data: Object.fromEntries(form.filter((f) => !isComputed(f)).map((f) => [f.id, values[f.id] ?? null])), ...(decide ? { ok, comment } : {}) }), { onDone: done });
  const errors = send.error?.fields ?? {};
  const [first] = form.filter((f) => errors[f.id]);
  useEffect(() => {
    if (first) document.querySelector(`[data-field="${CSS.escape(first.id)}"]`)?.scrollIntoView({ block: 'center' });
  }, [send.failureCount, first]);

  if (send.isSuccess && !done) {
    // Человек пришёл за временем: называем его ещё раз, чтобы он мог записать.
    const times = page.zone ? form.filter((f) => isSlot(f) && typeof values[f.id] === 'string') : [];
    return <Message icon={<CircleCheck size={26} />} title={starts ? tr('Заявка отправлена') : tr('Ответ отправлен')} text={(send.data as { said?: string } | undefined)?.said ?? tr('Спасибо! Больше ничего делать не нужно, страницу можно закрыть.')}>
      {form.filter((f) => isStay(f) && typeof values[f.id] === 'string' && typeof values[f.stay!.until] === 'string').map((f) => <p key={f.id} className="tk-when">{f.name}: <b><StayDays from={String(values[f.id]).split('|')[0]} until={String(values[f.stay!.until])} /></b></p>)}
      {times.map((f) => <p key={f.id} className="tk-when">{f.name}: <b><SlotTime at={String(values[f.id]).split('|')[0]} zone={page.zone!} /></b></p>)}
    </Message>;
  }
  // Ссылки у такой формы нет, поэтому и просить новую не у кого.
  if (plain && send.error?.status === 404) return <p className="hint" role="status">{tr('Ответ уже получен, или заявку закрыли. Обновите страницу.')}</p>;
  if (!plain && (send.error?.status === 409 || send.error?.status === 404)) return <Closed text={tr('Пока вы заполняли форму, ответ уже получили или заявку закрыли. Если это ошибка, напишите тому, кто прислал ссылку.')} />;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!send.isPending) send.mutate(true);
  };
  const refuse = () => {
    if (!comment.trim()) return setCommentError(tr('Напишите, почему отказываете'));
    if (!send.isPending) send.mutate(false);
  };
  return (
    <form className="tk-outer-form" data-plain={plain || undefined} onSubmit={submit} noValidate>
      {!plain && (
        <header>
          <h1>{page.title}</h1>
          {page.about && page.about !== page.title && <p className="hint">{page.about}</p>}
        </header>
      )}
      {!!page.hidden?.length && <Received list={page.hidden} open={(x) => api.post<{ value: string }>(`${url}/reveal`, x).then((r) => r.value)} hint={done ? undefined : tr('Сохраните это до ответа: после отправки формы ссылка закроется.')} />}
      {form.length > 0 && <SlotsFrom value={`${url}/slots?`}><RowsFrom value={rows}><FieldsForm fields={form} values={values} onChange={setValues} errors={errors} uploadUrl={`${url}/files`} /></RowsFrom></SlotsFrom>}
      {decide && (
        <label className="input-field">
          <span>{tr('Комментарий')}</span>
          <textarea className="input" rows={3} aria-invalid={!!commentError || undefined} value={comment} onChange={(e) => { setComment(e.target.value); setCommentError(''); }} />
          {commentError ? <small className="form-error" role="alert">{commentError}</small> : <small className="hint">{tr('Если отказываете, напишите причину')}</small>}
        </label>
      )}
      {send.error && <p className="form-error" role="alert">{send.error.message}</p>}
      <div className="tk-outer-actions">
        <button type="submit" className="btn primary" disabled={send.isPending}>{send.isPending ? tr('Отправляем…') : decide ? tr('Подтвердить⟨решение⟩') : form.length || starts ? tr('Отправить') : tr('Готово')}</button>
        {decide && <button type="button" className="btn" disabled={send.isPending} onClick={refuse}>{tr('Отказать')}</button>}
      </div>
    </form>
  );
}

export default function External() {
  const [path] = useLocation();
  const [, kind, token = ''] = path.split('/');
  const url = `/${kind}/${encodeURIComponent(token)}`;
  // Обновлять открытую форму незачем: человек её заполняет, а закрытую ссылку покажет отправка.
  const { data: page, error, refetch, isFetching } = useGet<ExternalPage>(url, { staleTime: Infinity, refetchOnWindowFocus: false, refetchOnReconnect: false });
  // До первой отрисовки формы: от списка валют зависит точность каждой суммы.
  useMemo(() => page && setCurrencies(page.currencies, page.currency), [page]);
  useEffect(() => { document.title = page?.title ?? tr('Форма'); }, [page]);
  return (
    <main className="tk-outer">
      <BrandMark big />
      {page ? (
        page.mode === 'closed' ? <Closed text={tr('Ответ уже получен или заявка закрыта. Если вы ещё не отвечали, попросите новую ссылку у того, кто её прислал.')} /> : <OuterForm key={url} page={page} url={url} starts={kind === 'start'} />
      ) : !error ? (
        <Loading />
      ) : error.status === 404 ? (
        <Closed text={tr('Проверьте, что скопировали адрес целиком. Если он верный, попросите новую ссылку у того, кто её прислал.')} />
      ) : (
        <Message title={tr('Страница не открылась')} text={error.message}><button type="button" className="btn" disabled={isFetching} onClick={() => void refetch()}>{tr('Повторить')}</button></Message>
      )}
    </main>
  );
}
