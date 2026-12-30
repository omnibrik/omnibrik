// Страница клиента по личной ссылке: посмотреть документ, ввести код и ответить. Входа в CRM нет, поэтому useMe и useDirectory вызывать нельзя.
import { CircleCheck, Link2Off } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { useLocation } from 'wouter';
import { locale, tr } from '@crm/shared/i18n';
import type { ConsentPage } from '@crm/shared/papers';
import { api, useGet, useSend } from '../../app/api';
import { followCompanyLang } from '../../app/lang';
import { Loading } from '../../ui/kit';
import './papers.css';

/** Код можно попросить снова через минуту. */
const PAUSE = 60;

function Answer({ page, url, onDone }: { page: ConsentPage; url: string; onDone: () => void }) {
  const [step, setStep] = useState<'read' | 'code' | 'refuse'>('read');
  const [code, setCode] = useState('');
  const [note, setNote] = useState('');
  const [left, setLeft] = useState(0);
  useEffect(() => {
    if (!left) return;
    const timer = setTimeout(() => setLeft(left - 1), 1000);
    return () => clearTimeout(timer);
  }, [left]);
  const ask = useSend(() => api.post(`${url}/code`), { onDone: () => { setStep('code'); setLeft(PAUSE); } });
  const answer = useSend((agree: boolean) => api.post(url, agree ? { agree, code } : { agree, note }), { onDone });
  const fail = answer.error?.fields.code ? answer.error.message : null;
  // Пока человек читал, просьбу закрыли или срок вышел: показываем, что с ней теперь.
  const gone = (answer.error ?? ask.error)?.status === 409;
  useEffect(() => { if (gone) onDone(); }, [gone, onDone]);
  if (step === 'refuse') {
    return (
      <form onSubmit={(e) => { e.preventDefault(); if (!answer.isPending) answer.mutate(false); }}>
        <label className="input-field">
          <span>{tr('Что не так?')}</span>
          <textarea className="input" rows={4} autoFocus maxLength={2000} placeholder={tr('Необязательно, но так вас быстрее поймут')} value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
        <button type="submit" className="btn primary" disabled={answer.isPending}>{tr('Не согласен')}</button>
        <button type="button" className="link" onClick={() => setStep('read')}>{tr('Вернуться')}</button>
      </form>
    );
  }
  if (step === 'code') {
    return (
      <form onSubmit={(e) => { e.preventDefault(); if (/^\d{6}$/.test(code) && !answer.isPending) answer.mutate(true); }}>
        <label className="input-field">
          <span>{tr('Код из сообщения')}</span>
          <input className="input paper-code" autoFocus inputMode="numeric" autoComplete="one-time-code" maxLength={6} aria-invalid={!!fail || undefined} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
          {fail ? <small className="form-error" role="alert">{fail}</small> : <small className="hint">{tr('Мы отправили шесть цифр: {contact}', { contact: page.contact })}</small>}
        </label>
        <button type="submit" className="btn primary" disabled={code.length < 6 || answer.isPending}>{answer.isPending ? tr('Записываем ответ…') : tr('Согласен с документом')}</button>
        {left > 0 ? <p className="hint">{tr('Новый код можно попросить через {n} с', { n: left })}</p> : <button type="button" className="link" disabled={ask.isPending} onClick={() => ask.mutate()}>{tr('Прислать код ещё раз')}</button>}
        <button type="button" className="link" onClick={() => setStep('refuse')}>{tr('Не согласен')}</button>
      </form>
    );
  }
  return (
    <form onSubmit={(e) => { e.preventDefault(); if (!ask.isPending) ask.mutate(); }}>
      <p>{tr('Прочитайте документ. Если согласны, мы пришлём код: {contact}. Он подтвердит, что отвечаете вы.', { contact: page.contact })}</p>
      <button type="submit" className="btn primary" disabled={ask.isPending}>{ask.isPending ? tr('Отправляем код…') : tr('Согласен, прислать код')}</button>
      <button type="button" className="btn" onClick={() => setStep('refuse')}>{tr('Не согласен')}</button>
    </form>
  );
}

const Out = ({ title, text }: { title: string; text: string }) => <main className="gate"><div className="paper-done" role="status"><Link2Off size={26} /><h1>{title}</h1><p>{text}</p></div></main>;

export default function Agree() {
  const [path] = useLocation();
  const url = `/agree/${path.split('/')[2] ?? ''}`;
  const { data: page, error, refetch } = useGet<ConsentPage>(url, { retry: false, refetchOnWindowFocus: false });
  const again = useCallback(() => void refetch(), [refetch]);
  useEffect(() => {
    const dark = matchMedia('(prefers-color-scheme: dark)');
    const set = () => { document.documentElement.dataset.theme = dark.matches ? 'dark' : 'light'; };
    set();
    dark.addEventListener('change', set);
    return () => dark.removeEventListener('change', set);
  }, []);
  // Клиент читает на языке документа.
  useEffect(() => { if (page) followCompanyLang(page.lang); }, [page]);
  if (error && !page) return <Out title={tr('Страница не открылась')} text={error.message} />;
  if (!page) return <Loading />;
  if (!page.file) {
    return page.state === 'refused' ? <Out title={tr('Ваш ответ записан: не согласны')} text={tr('Больше ничего делать не нужно. Если передумаете, попросите новую ссылку.')} />
      : <Out title={tr('Ответить уже нельзя')} text={page.late ? tr('Срок ответа вышел. Попросите новую ссылку у того, кто её прислал.') : tr('Просьбу закрыли: возможно, документ изменился. Новую ссылку пришлёт тот, кто прислал эту.')} />;
  }
  const agreed = page.state === 'agreed';
  return (
    <main className="paper-agree">
      <div className="paper-agree-doc"><iframe src={`${page.file}#toolbar=0&navpanes=0&view=FitH`} title={page.title} /></div>
      <aside>
        <header>
          {page.company && <p className="hint">{page.company}</p>}
          <h1>{page.title}</h1>
        </header>
        <a href={page.file} target="_blank" rel="noreferrer" className="btn paper-open">{tr('Открыть документ')}</a>
        {agreed ? (
          <div className="paper-done" role="status">
            <CircleCheck size={26} />
            <b>{tr('Согласие записано')}</b>
            {page.answeredAt && <p className="hint">{new Date(page.answeredAt).toLocaleString(locale(), { dateStyle: 'long', timeStyle: 'short' })}</p>}
            {page.sheet ? <a className="link" href={page.sheet} target="_blank" rel="noreferrer">{tr('Лист с отметкой о согласии')}</a> : <button type="button" className="link" onClick={() => void refetch()}>{tr('Лист с отметкой собирается. Обновить')}</button>}
            <a className="link" href={page.file} download>{tr('Скачать документ')}</a>
          </div>
        ) : <Answer page={page} url={url} onDone={again} />}
        <p className="paper-honest">{tr('Это простое подтверждение, а не усиленная электронная подпись. Мы сохраним время ответа, адрес вашего устройства в сети, контакт и отпечаток файла: по нему видно, что документ не меняли.')}</p>
        <details className="paper-names"><summary>{tr('Отпечаток файла')}</summary><div><p className="paper-print">{page.print}</p></div></details>
      </aside>
    </main>
  );
}
